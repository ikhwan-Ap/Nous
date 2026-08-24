import { appendNousEvent, withNousEventClient } from '../events/store.js';
import type { EventPersistResult } from '../events/types.js';
import { validStoredProjection, type LifecycleProjectionState } from '../events/subscribers/host-event-projector.js';
import { computeResumeDigest } from '../context/context-lock.js';
import { renderMainAgentResumeFullText, type MainAgentResumeInput } from '../context/resume-renderer.js';
import { ID_RE, type LifecycleEventEnvelope } from './contracts.js';
import { buildMainResumePublication, publishMainResume } from './main-resume-publication.js';

const MAX_ACTIVE_DECISIONS = 3;

/**
 * Source-digest schema version. Bump only when the semantic source shape below
 * changes; a bump republishes exactly once, then settles.
 */
const MAIN_RESUME_SOURCE_VERSION = '2' as const;

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
};

export type MainResumeWorkerInput = {
  projectId: string;
  registeredProjectSlug: string;
  databaseUrl: string;
  client?: QueryClient;
  append?: (event: LifecycleEventEnvelope) => Promise<EventPersistResult>;
};

export type MainResumeWorkerResult =
  | { ok: true; status: 'published' | 'deduped'; workUnits: number }
  | { ok: false; error: string; workUnits: 0 };

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function text(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function deriveResumeInput(
  state: LifecycleProjectionState,
  decisions: Array<Record<string, unknown>>,
  checkpoints: Array<Record<string, unknown>>,
): MainAgentResumeInput {
  const activePlans = Object.values(state.plans)
    .filter((item) => item.plan.state === 'active')
    .sort((left, right) => left.lastEventId.localeCompare(right.lastEventId, undefined, { numeric: true }));
  const activePlan = activePlans.at(-1)?.plan;
  const tasks = Object.entries(state.tasks).sort(([left], [right]) => left.localeCompare(right));
  const activeTask = tasks.find(([, item]) => item.status === 'started');
  const blockers = tasks.filter(([, item]) => item.status === 'blocked').map(([taskId]) => `task ${taskId} is blocked`);
  const checkpoint = checkpoints[0];
  const checkpointMetadata = record(checkpoint?.metadata);

  const input: MainAgentResumeInput = {
    ...(activePlan ? {
      activePlan: {
        id: activePlan.planId,
        summary: `version ${activePlan.planVersion}`,
      },
    } : {}),
    ...(activeTask ? {
      activeTask: {
        id: activeTask[0],
        summary: `plan ${activeTask[1].planId} @ ${activeTask[1].planVersion}`,
      },
    } : {}),
    ...(blockers.length ? { blockers } : {}),
    ...(decisions.length ? {
      activeDecisions: decisions.map((row) => ({
        id: text(row.decision_id, 160),
        summary: text(row.rationale),
      })),
    } : {}),
    ...(checkpoint ? {
      latestCheckpoint: {
        id: text(checkpoint.id, 160) || 'checkpoint',
        summary: text(checkpointMetadata?.title ?? checkpointMetadata?.transitionKind ?? checkpointMetadata?.milestone) || 'verified continuity checkpoint',
      },
    } : {}),
  };
  const warnings: string[] = [];
  if (!decisions.length) warnings.push('no active decision authority projected');
  if (!checkpoint) warnings.push('no continuity checkpoint projected');
  if (warnings.length) input.freshnessWarnings = warnings;
  input.nextSafeAction = activeTask
    ? `continue task ${activeTask[0]} after revalidating live repository state`
    : activePlan
      ? `continue plan ${activePlan.planId} after revalidating live repository state`
      : 'inspect live repository state before selecting work';
  return input;
}

/**
 * Bounded semantic source identity for one resume publication.
 *
 * Deliberately excludes the lifecycle projection cursor (`last_event_id`). The
 * projection consumes `lifecycle:main_resume:published`, so that cursor advances
 * as a direct result of this worker publishing. Digesting it would make every
 * publication its own next input: each `lifecycle-worker --lane all` cycle would
 * observe a "changed" source and emit another resume indefinitely, with no
 * semantic plan/task/decision/checkpoint change. A worker must never digest its
 * own publication cursor.
 *
 * Instead the digest covers the bounded semantic inputs that actually determine
 * the capsule, including the rendered source text itself. That keeps in-place
 * metadata edits (a rewritten decision rationale, a retitled checkpoint) visible
 * even when ids and event ids are unchanged, while identity-only churn is inert.
 */
function computeSourceDigest(
  resumeInput: MainAgentResumeInput,
  decisions: Array<Record<string, unknown>>,
  checkpoints: Array<Record<string, unknown>>,
): string {
  const rendered = renderMainAgentResumeFullText(resumeInput);
  return computeResumeDigest(JSON.stringify({
    sourceVersion: MAIN_RESUME_SOURCE_VERSION,
    // Rendered semantic source: covers plan/task/blockers/decision rationale/
    // checkpoint title/next action, so in-place field edits are detected.
    renderedSource: rendered.text,
    renderedDroppedDecisions: rendered.droppedDecisionCount,
    // Stable authority identities, so a same-text row swap is still a change.
    decisionIds: decisions.map((row) => text(row.decision_id, 160)).filter(Boolean),
    decisionEventIds: decisions.map((row) => text(row.event_id, 40)).filter(Boolean),
    checkpointId: checkpoints[0] ? text(checkpoints[0].id, 160) : '',
  }));
}

async function runWithClient(input: MainResumeWorkerInput, client: QueryClient): Promise<MainResumeWorkerResult> {
  let projectionRow: Record<string, unknown>;
  let decisions: Array<Record<string, unknown>>;
  let checkpoints: Array<Record<string, unknown>>;
  try {
    const projection = await client.query(
      `SELECT state, last_event_id::text AS last_event_id
       FROM lifecycle_projection_state
       WHERE project_id = $1`,
      [input.projectId],
    );
    if (!projection.rows[0]) return { ok: false, error: 'missing_lifecycle_projection', workUnits: 0 };
    projectionRow = projection.rows[0];
    if (!validStoredProjection(projectionRow.state, input.projectId, projectionRow.last_event_id)) {
      return { ok: false, error: 'corrupt_lifecycle_projection', workUnits: 0 };
    }
    decisions = (await client.query(
      `SELECT decision_id, event_id::text AS event_id, rationale
       FROM decision_authority_store
       WHERE project_id = $1
         AND state = 'active'
         AND superseded_by_decision_id IS NULL
       ORDER BY updated_at DESC, decision_id ASC
       LIMIT $2`,
      [input.projectId, MAX_ACTIVE_DECISIONS],
    )).rows;
    checkpoints = (await client.query(
      `SELECT id, metadata
       FROM memory_records
       WHERE project_slug = $1
         AND kind = 'checkpoint'
         AND forgotten_at IS NULL
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [input.registeredProjectSlug],
    )).rows;
  } catch {
    return { ok: false, error: 'main_resume_read_failed', workUnits: 0 };
  }

  const resumeInput = deriveResumeInput(projectionRow.state as LifecycleProjectionState, decisions, checkpoints);
  const built = buildMainResumePublication({
    projectId: input.projectId,
    sourceDigest: computeSourceDigest(resumeInput, decisions, checkpoints),
    resumeInput,
  });
  if (!built.ok) return { ok: false, error: built.error, workUnits: 0 };

  const append = input.append ?? ((event: LifecycleEventEnvelope) => appendNousEvent(event, {
    databaseUrl: input.databaseUrl,
    client,
  }));
  let published;
  try {
    published = await publishMainResume(built.publication, { append });
  } catch {
    return { ok: false, error: 'main_resume_append_failed', workUnits: 0 };
  }
  if (!published.ok) return { ok: false, error: 'main_resume_append_failed', workUnits: 0 };
  return {
    ok: true,
    status: published.status,
    workUnits: published.status === 'published' ? 1 : 0,
  };
}

export async function projectPendingMainResume(input: MainResumeWorkerInput): Promise<MainResumeWorkerResult> {
  if (!input.databaseUrl) return { ok: false, error: 'no_database_url', workUnits: 0 };
  if (!ID_RE.test(input.projectId)) return { ok: false, error: 'invalid_project_id', workUnits: 0 };
  if (!ID_RE.test(input.registeredProjectSlug)) return { ok: false, error: 'invalid_project_slug', workUnits: 0 };
  if (input.client) return runWithClient(input, input.client);

  const result = await withNousEventClient(
    (client) => runWithClient(input, client),
    input.databaseUrl,
  );
  return result.ok
    ? result.value
    : { ok: false, error: 'main_resume_database_unavailable', workUnits: 0 };
}
