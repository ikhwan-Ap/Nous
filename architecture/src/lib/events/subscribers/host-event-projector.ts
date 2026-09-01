import { computeResumeDigest } from '../../context/context-lock.js';
import { MAIN_RESUME_CAPSULE_MAX_TOKENS } from '../../context/resume-renderer.js';
import { countTokens } from '../../context/tokenizer.js';
import { validateLifecyclePlan, type LifecyclePlan } from '../../lifecycle/contracts.js';
import {
  planWatermarkConsumption,
  watermarkDrained,
  WATERMARK_CURSOR_SELECT_SQL,
  WATERMARK_PROBE_SELECT_SQL,
} from '../../lifecycle/ledger-watermark.js';
import { normalizeStoredNousEvent, withNousEventClient } from '../store.js';
import type { StoredNousEvent } from '../types.js';

/**
 * The lane key for this worker's commit-visibility watermark.
 *
 * This lane reads the ledger ACROSS projects in one batch and splits by
 * project_id afterwards, so a per-project watermark could not bound the
 * select. The watermark is therefore a single row keyed by a constant — the
 * primary key makes forking it impossible, and the advisory lock this worker
 * already takes serializes writers to it.
 */
export const LIFECYCLE_PROJECTION_WATERMARK_LANE = 'lifecycle_projection' as const;

export const LIFECYCLE_PROJECTION_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS lifecycle_projection_state (
  project_id TEXT PRIMARY KEY,
  schema_version VARCHAR(20) NOT NULL,
  last_event_id BIGINT NOT NULL DEFAULT 0,
  state JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS lifecycle_projection_watermark (
  lane TEXT PRIMARY KEY,
  watermark_event_id BIGINT NOT NULL DEFAULT 0,
  watermark_snapshot_xmax xid8,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

type ProjectedPlan = {
  plan: LifecyclePlan;
  lastEventId: string;
  lastGeneration: number;
};

type ProjectedTask = {
  planId: string;
  planVersion: string;
  status: 'pending' | 'started' | 'blocked' | 'completed' | 'failed' | 'cancelled';
  lastEventId: string;
  lastGeneration: number;
};

type ProjectedHostSession = {
  status: 'active' | 'ended';
  lastEventId: string;
  lastEventType: string;
};

export type ProjectedMainResume = {
  publicationVersion: '1';
  rendererVersion: string;
  summary: string;
  digest: string;
  sourceDigest: string;
  tokens: number;
  publishedEventId: string;
  publishedAt: string;
};

export type LifecycleProjectionState = {
  schemaVersion: '1';
  projectId: string;
  lastEventId: string;
  plans: Record<string, ProjectedPlan>;
  tasks: Record<string, ProjectedTask>;
  hostSessions: Record<string, ProjectedHostSession>;
  mainResume?: ProjectedMainResume;
};

export type LifecycleProjectionResult =
  | { ok: true; state: LifecycleProjectionState; applied: number }
  | { ok: false; error: string };

export function emptyLifecycleProjection(projectId: string): LifecycleProjectionState {
  return { schemaVersion: '1', projectId, lastEventId: '0', plans: {}, tasks: {}, hostSessions: {} };
}

function compareEventIds(left: string, right: string): number {
  const a = BigInt(left);
  const b = BigInt(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function cloneState(state: LifecycleProjectionState): LifecycleProjectionState {
  return structuredClone(state);
}

function validEventId(value: unknown): value is string {
  return typeof value === 'string' && /^\d+$/.test(value);
}

export function validStoredProjection(
  value: unknown,
  projectId: string,
  relationalCursor: unknown,
): value is LifecycleProjectionState {
  const state = asRecord(value);
  if (
    !state
    || state.schemaVersion !== '1'
    || state.projectId !== projectId
    || !validEventId(state.lastEventId)
    || state.lastEventId !== relationalCursor
  ) return false;

  const plans = asRecord(state.plans);
  const tasks = asRecord(state.tasks);
  const sessions = asRecord(state.hostSessions);
  if (!plans || !tasks || !sessions) return false;

  for (const item of Object.values(plans)) {
    const record = asRecord(item);
    const plan = asRecord(record?.plan);
    if (
      !record
      || !validEventId(record.lastEventId)
      || compareEventIds(record.lastEventId, state.lastEventId as string) > 0
      || !Number.isSafeInteger(record.lastGeneration)
      || (record.lastGeneration as number) < 0
      || !plan
      || !Array.isArray(plan.requirements)
      || !Array.isArray(plan.acceptanceCriteria)
      || !validateLifecyclePlan(plan as LifecyclePlan).ok
    ) return false;
  }
  for (const item of Object.values(tasks)) {
    const record = asRecord(item);
    if (
      !record
      || typeof record.planId !== 'string'
      || typeof record.planVersion !== 'string'
      || !['pending', 'started', 'blocked', 'completed', 'failed', 'cancelled'].includes(String(record.status))
      || !validEventId(record.lastEventId)
      || compareEventIds(record.lastEventId, state.lastEventId as string) > 0
      || !Number.isSafeInteger(record.lastGeneration)
      || (record.lastGeneration as number) < 0
    ) return false;
  }
  for (const item of Object.values(sessions)) {
    const record = asRecord(item);
    if (
      !record
      || !['active', 'ended'].includes(String(record.status))
      || !validEventId(record.lastEventId)
      || compareEventIds(record.lastEventId, state.lastEventId as string) > 0
      || typeof record.lastEventType !== 'string'
    ) return false;
  }
  if (state.mainResume !== undefined && !validProjectedMainResume(state.mainResume)) return false;
  return true;
}

const DIGEST_RE = /^[0-9a-f]{64}$/;

export function validProjectedMainResume(value: unknown): value is ProjectedMainResume {
  const record = asRecord(value);
  return Boolean(
    record
    && record.publicationVersion === '1'
    && typeof record.rendererVersion === 'string'
    && /^[1-9][0-9]{0,9}$/.test(record.rendererVersion)
    && typeof record.summary === 'string'
    && record.summary.length > 0
    && DIGEST_RE.test(String(record.digest))
    && DIGEST_RE.test(String(record.sourceDigest))
    && Number.isSafeInteger(record.tokens)
    && (record.tokens as number) >= 0
    && (record.tokens as number) <= MAIN_RESUME_CAPSULE_MAX_TOKENS
    && validEventId(record.publishedEventId)
    && typeof record.publishedAt === 'string'
    && Number.isFinite(Date.parse(record.publishedAt))
    && computeResumeDigest(record.summary) === record.digest
  );
}

/**
 * `lifecycle:`-prefixed types whose authority is owned by ANOTHER lane, and
 * which this projector therefore acknowledges without projecting.
 *
 * Membership means exactly one thing: the cursor advances past the event and no
 * projected state changes. That is not "ignore" — an event listed here has
 * already committed its authority elsewhere, atomically, so there is nothing
 * left for the projection state machine to derive:
 *   - `lifecycle:decision:ratified` — `decision_authority_store`, written by
 *     `../../lifecycle/decision-invalidation-worker.ts`. NOTE: that worker is a
 *     consumer; the tree currently has NO production emitter of this type, so
 *     membership here describes where the authority WOULD commit, not a path
 *     any live event has taken. The 13 rows in the ledger are all `*-test`
 *     sources against fixture projects.
 *   - `lifecycle:evidence:verified` — no owner. This entry was written as
 *     though the evidence/binding lane committed it, but `lib/evidence/` does
 *     not reference `nous_events` anywhere and emits nothing; the type has
 *     never been written by anything, in tests or otherwise. It stays listed
 *     so a hand-written event cannot fail a batch closed, but do not read this
 *     line as evidence that a lane exists.
 *   - `lifecycle:artifact:promoted` — `artifact_registry`
 *     (`lifecycle_state='promoted'`), the run receipt, and the evidence binding,
 *     all written in the same transaction as the event by
 *     `promoteVerifiedArtifact` in `../../persistence/artifact-lifecycle.ts`.
 *     Its envelope carries `taskId: null` and a pointer/digest/class payload
 *     with no `planId`, `planVersion`, or task status, so there is no
 *     plan/task/session transition to apply; projecting one would make this
 *     table a SECOND authority for a fact `artifact_registry` already holds.
 *
 * This set is deliberately NOT a catch-all. Anything `lifecycle:`-prefixed and
 * absent here still fails the batch closed with `unsupported_lifecycle_event`,
 * which is the invariant `../../knowledge/eligible-event.ts` and
 * `../../lifecycle/graphify-rebuild-request.ts` both cite in their headers as
 * the reason they avoid the `lifecycle:` prefix entirely. Adding a type here is
 * an assertion that its authority is committed elsewhere — never a way to quiet
 * a lane that is stalling.
 */
const WORKER_OWNED_LIFECYCLE_EVENTS = new Set([
  'lifecycle:decision:ratified',
  'lifecycle:evidence:verified',
  'lifecycle:artifact:promoted',
]);

function applyEvent(state: LifecycleProjectionState, event: StoredNousEvent): { applied: boolean; error?: string } {
  if (compareEventIds(event.id, state.lastEventId) <= 0) return { applied: false };
  if (
    event.eventType.startsWith('lifecycle:')
    && event.eventType !== 'lifecycle:plan:upserted'
    && event.eventType !== 'lifecycle:task:updated'
    && event.eventType !== 'lifecycle:main_resume:published'
    && !WORKER_OWNED_LIFECYCLE_EVENTS.has(event.eventType)
  ) return { applied: false, error: 'unsupported_lifecycle_event' };

  state.lastEventId = event.id;

  if (event.eventType === 'lifecycle:plan:upserted') {
    const payload = asRecord(event.payload);
    const candidate = payload?.plan as LifecyclePlan | undefined;
    if (!candidate) return { applied: false, error: 'missing_lifecycle_plan' };
    const validation = validateLifecyclePlan(candidate);
    if (!validation.ok) return { applied: false, error: validation.errors.map((item) => item.code).join(',') };
    const key = `${candidate.planId}@${candidate.planVersion}`;
    const current = state.plans[key];
    if (current && event.generation < current.lastGeneration) return { applied: false };
    state.plans[key] = { plan: structuredClone(candidate), lastEventId: event.id, lastGeneration: event.generation };
    return { applied: true };
  }

  if (event.eventType === 'lifecycle:task:updated') {
    const payload = asRecord(event.payload);
    const status = payload?.status;
    const taskId = event.taskId ?? event.subjectId;
    const allowed = ['pending', 'started', 'blocked', 'completed', 'failed', 'cancelled'];
    if (!taskId || typeof payload?.planId !== 'string' || typeof payload.planVersion !== 'string' || typeof status !== 'string' || !allowed.includes(status)) {
      return { applied: false, error: 'invalid_lifecycle_task' };
    }
    const current = state.tasks[taskId];
    if (current && event.generation < current.lastGeneration) return { applied: false };
    state.tasks[taskId] = {
      planId: payload.planId,
      planVersion: payload.planVersion,
      status: status as ProjectedTask['status'],
      lastEventId: event.id,
      lastGeneration: event.generation,
    };
    return { applied: true };
  }

  if (event.eventType === 'host:session:started' || event.eventType === 'host:session:ended') {
    if (!event.sessionId) return { applied: false, error: 'missing_session_id' };
    const current = state.hostSessions[event.sessionId];
    if (current?.status === 'ended' && event.eventType === 'host:session:started') return { applied: false };
    state.hostSessions[event.sessionId] = {
      status: event.eventType === 'host:session:started' ? 'active' : 'ended',
      lastEventId: event.id,
      lastEventType: event.eventType,
    };
    return { applied: true };
  }

  if (event.eventType === 'lifecycle:main_resume:published') {
    const payload = asRecord(event.payload);
    if (!payload || typeof payload.summary !== 'string') return { applied: false, error: 'invalid_main_resume_payload' };
    if (computeResumeDigest(payload.summary) !== payload.digest) return { applied: false, error: 'main_resume_digest_mismatch' };
    if (countTokens(payload.summary) !== payload.summaryUnits) return { applied: false, error: 'main_resume_token_mismatch' };
    const candidate = {
      publicationVersion: payload.publicationVersion,
      rendererVersion: payload.rendererVersion,
      summary: payload.summary,
      digest: payload.digest,
      sourceDigest: payload.sourceDigest,
      tokens: payload.summaryUnits,
      publishedEventId: event.id,
      publishedAt: event.receivedAt ?? event.createdAt,
    };
    if (!validProjectedMainResume(candidate)) return { applied: false, error: 'invalid_main_resume_payload' };
    if (state.mainResume?.digest === candidate.digest && state.mainResume.sourceDigest === candidate.sourceDigest) {
      return { applied: false };
    }
    state.mainResume = candidate;
    return { applied: true };
  }

  return { applied: false };
}

export function projectLifecycleEvents(
  events: StoredNousEvent[],
  initial?: LifecycleProjectionState,
): LifecycleProjectionResult {
  const projectId = initial?.projectId ?? events.find((event) => event.projectId)?.projectId;
  if (!projectId) return { ok: false, error: 'missing_project_id' };
  const state = initial ? cloneState(initial) : emptyLifecycleProjection(projectId);
  let applied = 0;
  for (const event of [...events].sort((a, b) => compareEventIds(a.id, b.id))) {
    if (event.projectId !== projectId) return { ok: false, error: 'mixed_project_ids' };
    const result = applyEvent(state, event);
    if (result.error) return { ok: false, error: result.error };
    if (result.applied) applied++;
  }
  return { ok: true, state, applied };
}

type QueryClient = { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> };

export async function rebuildLifecycleProjection(
  projectId: string,
  opts: { databaseUrl?: string; limit?: number; client?: QueryClient } = {},
): Promise<
  | { ok: true; eventsProcessed: number; lastEventId: string }
  | { ok: false; error: string }
> {
  if (!projectId) return { ok: false, error: 'missing_project_id' };
  const limit = Math.max(1, Math.min(opts.limit ?? 10_000, 100_000));
  const databaseUrl = opts.databaseUrl ?? process.env.NOUS_WORKER_DATABASE_URL ?? '';
  const result = await withNousEventClient(async (client) => {
    await client.query('BEGIN');
    try {
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('nous:lifecycle-projector:v1'))");
      const selected = await client.query(
        `SELECT e.* FROM nous_events e
         WHERE e.project_id = $1
           AND e.event_class IS NOT NULL
         ORDER BY e.id ASC
         LIMIT $2`,
        [projectId, limit + 1],
      );
      if (selected.rows.length === 0) throw new Error('missing_project_events');
      if (selected.rows.length > limit) throw new Error('rebuild_limit_exceeded');
      const projected = projectLifecycleEvents(
        selected.rows.map(normalizeStoredNousEvent),
      );
      if (!projected.ok) throw new Error(projected.error);
      await client.query(
        `INSERT INTO lifecycle_projection_state (project_id, schema_version, last_event_id, state, updated_at)
         VALUES ($1, $2, $3::bigint, $4::jsonb, NOW())
         ON CONFLICT (project_id) DO UPDATE SET
           schema_version = EXCLUDED.schema_version,
           last_event_id = EXCLUDED.last_event_id,
           state = EXCLUDED.state,
           updated_at = NOW()`,
        [projectId, projected.state.schemaVersion, projected.state.lastEventId, JSON.stringify(projected.state)],
      );
      await client.query('COMMIT');
      return {
        eventsProcessed: selected.rows.length,
        lastEventId: projected.state.lastEventId,
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }, databaseUrl, opts.client);
  return result.ok ? { ok: true, ...result.value } : { ok: false, error: result.error };
}

/**
 * Consume the next cross-project batch of lifecycle events.
 *
 * Bounded by a SETTLED commit-visibility watermark (see
 * `../../lifecycle/ledger-watermark.ts`): without it, a batch that sees id 11
 * while id 10 is still in flight advances the project cursor past 10, and 10 is
 * excluded from lifecycle authority forever once it commits. Because this lane
 * projects plan/task/session state, that loss is silent authority corruption,
 * not merely a missing convenience row.
 *
 * `halted` reports "events are waiting but none were provably safe to consume".
 * Zero work is otherwise indistinguishable from an idle lane.
 */
export async function projectPendingLifecycleEvents(opts: {
  databaseUrl?: string;
  limit?: number;
  client?: QueryClient;
} = {}): Promise<
  | { ok: true; eventsProcessed: number; projectsUpdated: number; halted: boolean }
  | { ok: false; error: string }
> {
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 500));
  const databaseUrl = opts.databaseUrl ?? process.env.NOUS_WORKER_DATABASE_URL ?? '';
  const result = await withNousEventClient(async (client) => {
    await client.query('BEGIN');
    try {
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('nous:lifecycle-projector:v1'))");

      const watermarkRows = await client.query(
        `SELECT ${WATERMARK_CURSOR_SELECT_SQL}
         FROM lifecycle_projection_watermark WHERE lane = $1 FOR UPDATE`,
        [LIFECYCLE_PROJECTION_WATERMARK_LANE],
      );
      const storedWatermark = watermarkRows.rows[0]?.watermark_event_id ?? '0';
      const observed = watermarkRows.rows[0]?.watermark_snapshot_xmax != null;
      const settled = watermarkRows.rows[0]?.settled === true;

      // An observed-but-unsettled watermark bounds events that are known to be
      // waiting. Re-observing it here would reset the settle clock on every run
      // and starve the lane under a steady write stream, so this returns
      // without probing — visibly waiting rather than idle.
      if (observed && !settled) {
        await client.query('COMMIT');
        return { eventsProcessed: 0, projectsUpdated: 0, halted: true };
      }

      // This lane's per-project cursors live in lifecycle_projection_state, so
      // "drained" cannot be read off one cursor value — it is exactly "the
      // bounded select returned no rows", evaluated below.
      const selected = await client.query(
        `SELECT e.* FROM nous_events e
         LEFT JOIN lifecycle_projection_state p ON p.project_id = e.project_id
         WHERE e.event_class IS NOT NULL
           AND e.project_id IS NOT NULL
           AND e.id > COALESCE(p.last_event_id, 0)
           AND e.id <= $1::bigint
         ORDER BY e.id ASC
         LIMIT $2
         FOR UPDATE OF e`,
        [storedWatermark, limit],
      );

      if (selected.rows.length === 0) {
        // The settled range is drained, so a fresh watermark may be observed.
        const probe = await client.query(
          `SELECT ${WATERMARK_PROBE_SELECT_SQL}
           FROM nous_events e
           WHERE e.event_class IS NOT NULL AND e.project_id IS NOT NULL`,
        );
        const probedMax = String(probe.rows[0]?.max_id ?? '0');
        // Once drained, the shared watermark IS this lane's position, so it is
        // both the regression floor and the "anything above?" comparison point.
        const plan = planWatermarkConsumption({
          cursor: storedWatermark, storedWatermark, settled: true, probedMax,
        });
        if (plan.persist) {
          await client.query(
            `INSERT INTO lifecycle_projection_watermark
               (lane, watermark_event_id, watermark_snapshot_xmax, updated_at)
             VALUES ($1, $2::bigint, $3, NOW())
             ON CONFLICT (lane) DO UPDATE SET
               watermark_event_id = EXCLUDED.watermark_event_id,
               watermark_snapshot_xmax = EXCLUDED.watermark_snapshot_xmax,
               updated_at = NOW()`,
            [LIFECYCLE_PROJECTION_WATERMARK_LANE, probedMax, probe.rows[0]?.xmax ?? null],
          );
        }
        await client.query('COMMIT');
        return { eventsProcessed: 0, projectsUpdated: 0, halted: plan.pendingAbove };
      }

      const events = selected.rows.map(normalizeStoredNousEvent);
      const byProject = new Map<string, StoredNousEvent[]>();
      for (const event of events) {
        if (!event.projectId) throw new Error('missing_project_id');
        const projectEvents = byProject.get(event.projectId) ?? [];
        projectEvents.push(event);
        byProject.set(event.projectId, projectEvents);
      }

      for (const [projectId, projectEvents] of byProject) {
        const stored = await client.query(
          'SELECT state, last_event_id::text AS last_event_id FROM lifecycle_projection_state WHERE project_id = $1 FOR UPDATE',
          [projectId],
        );
        const row = stored.rows[0];
        if (row && !validStoredProjection(row.state, projectId, row.last_event_id)) {
          throw new Error('corrupt_lifecycle_projection');
        }
        const projected = projectLifecycleEvents(projectEvents, row?.state as LifecycleProjectionState | undefined);
        if (!projected.ok) throw new Error(projected.error);
        await client.query(
          `INSERT INTO lifecycle_projection_state (project_id, schema_version, last_event_id, state, updated_at)
           VALUES ($1, $2, $3::bigint, $4::jsonb, NOW())
           ON CONFLICT (project_id) DO UPDATE SET
             schema_version = EXCLUDED.schema_version,
             last_event_id = EXCLUDED.last_event_id,
             state = EXCLUDED.state,
             updated_at = NOW()`,
          [projectId, projected.state.schemaVersion, projected.state.lastEventId, JSON.stringify(projected.state)],
        );
      }

      await client.query('COMMIT');
      // A batch capped by `limit` leaves the rest of the settled range for the
      // next run: still work waiting, so not idle.
      return {
        eventsProcessed: events.length,
        projectsUpdated: byProject.size,
        halted: selected.rows.length >= limit,
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }, databaseUrl, opts.client);
  return result.ok ? { ok: true, ...result.value } : { ok: false, error: result.error };
}
