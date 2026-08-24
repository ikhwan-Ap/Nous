/**
 * Read-only recent-work provider for the approved workspace UI.
 *
 * Reads only existing project-scoped event records from nous_events.
 * Returns at most 50 newest entries for the server-selected active project.
 * Strictly sanitizes output: IDs, time, status/outcome, short label,
 * duration, runId, taskId, sessionId, optional workerId, and evidence pointers.
 * NEVER returns raw event payload, messages, commands, prompts, transcripts,
 * stdout/stderr, or source diffs.
 */
import { withNousEventClient } from '../events/store.js';
import { resolveLifecycleProjectId } from './overview.js';
import { ID_RE, validatePointer, type EvidencePointer } from './contracts.js';

export const RECENT_WORK_MAX_ENTRIES = 50;
export const RECENT_WORK_MAX_EVIDENCE_PER_ENTRY = 8;
export const RECENT_WORK_MAX_DURATION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days max duration

const ALLOWED_STATUSES = new Set([
  'pending',
  'started',
  'running',
  'blocked',
  'completed',
  'finished',
  'failed',
  'cancelled',
  'queued',
  'done',
  'active',
]);

const ALLOWED_OUTCOMES = new Set([
  'success',
  'failed',
  'finished',
  'completed',
  'error',
  'timeout',
  'skipped',
  'blocked',
]);

export type RecentWorkEntry = {
  id: string;
  time: string | null;
  label: string;
  operation?: string;
  status?: string;
  outcome?: string;
  duration?: number;
  runId: string | null;
  taskId: string | null;
  sessionId: string | null;
  workerId?: string;
  evidence?: EvidencePointer[];
};

export type RecentWorkResult =
  | {
    state: 'ready';
    projectSlug: string;
    projectId: string;
    entries: RecentWorkEntry[];
    items: RecentWorkEntry[];
    recentWork: RecentWorkEntry[];
    count: number;
  }
  | {
    state: 'unavailable';
    reason: 'project_identity_unmapped' | 'database_unavailable' | string;
    entries: RecentWorkEntry[];
  };

type QueryClient = { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> };

export type RecentWorkDeps = {
  databaseUrl?: string;
  client?: QueryClient;
  resolveProjectId?: (slug: string) => string | null;
  /** Environment pairing source. Defaults to process.env. */
  env?: { NOUS_PROJECT_SLUG?: string; NOUS_PROJECT_ID?: string };
};

/**
 * Registered project slugs are the trust anchor for cross-project identity.
 * Matches the shape enforced at the route boundary and by contracts ID_RE.
 */
const REGISTERED_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;

/**
 * Slug → lifecycle project id proven by PostgreSQL project registration.
 *
 * The env pair (NOUS_PROJECT_SLUG/NOUS_PROJECT_ID) only ever describes the one
 * startup project, so it cannot answer for the other registered projects the
 * workspace routes legitimately serve. `projects.slug` is UNIQUE and is the
 * registration authority, so a row there is the durable proof that the slug is
 * a real project rather than caller-supplied text.
 *
 * Identity is still never assumed: the slug is shape-checked before any query,
 * an unregistered slug resolves to null, and the lifecycle key is returned only
 * when it satisfies the same ID_RE the writers validate against. This mirrors
 * the `e.project_id = $3` branch that lifecycle events are stamped with by
 * lifecycle-worker for non-graphify lanes.
 *
 * ponytail: ceiling — no durable column pairs a slug with a *distinct*
 * lifecycle project id today, so a registered project can only be served under
 * the key its own events carry. Upgrade path: read an explicit
 * projects.lifecycle_project_id once such a column exists, instead of relying
 * on the registered slug being the stamped key.
 */
export async function resolveRegisteredLifecycleProjectId(
  slug: string,
  client: QueryClient,
  env: { NOUS_PROJECT_SLUG?: string; NOUS_PROJECT_ID?: string } = process.env,
): Promise<string | null> {
  // Env pairing stays authoritative for the startup project, which is the only
  // case where the lifecycle id may legitimately differ from the slug.
  const envMapped = resolveLifecycleProjectId(slug, env);
  if (envMapped) return envMapped;

  const candidate = slug.trim();
  if (!REGISTERED_SLUG_RE.test(candidate)) return null;

  const registered = await client.query(
    `SELECT slug AS project_id FROM projects WHERE slug = $1 LIMIT 1`,
    [candidate],
  );
  const projectId = registered.rows?.[0]?.project_id;
  if (typeof projectId !== 'string' || !ID_RE.test(projectId)) return null;
  return projectId;
}

function toIso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function deriveShortLabel(eventType: string, payload: Record<string, unknown> | null): string {
  if (payload) {
    if (typeof payload.toolName === 'string' && payload.toolName.trim()) {
      return `tool:${payload.toolName.trim().slice(0, 40)}`;
    }
    if (typeof payload.label === 'string' && payload.label.trim()) {
      return payload.label.trim().slice(0, 60);
    }
    if (typeof payload.operation === 'string' && payload.operation.trim()) {
      return payload.operation.trim().slice(0, 60);
    }
    if (typeof payload.action === 'string' && payload.action.trim()) {
      return payload.action.trim().slice(0, 60);
    }
    if (typeof payload.agentType === 'string' && payload.agentType.trim()) {
      return `agent:${payload.agentType.trim().slice(0, 40)}`;
    }
  }
  return eventType.slice(0, 60);
}

function deriveOutcomeOrStatus(eventType: string, payload: Record<string, unknown> | null): { status?: string; outcome?: string } {
  const result: { status?: string; outcome?: string } = {};
  if (payload) {
    if (typeof payload.outcome === 'string') {
      const trimmed = payload.outcome.trim().toLowerCase();
      if (ALLOWED_OUTCOMES.has(trimmed)) {
        result.outcome = trimmed;
      }
    }
    if (typeof payload.status === 'string') {
      const trimmed = payload.status.trim().toLowerCase();
      if (ALLOWED_STATUSES.has(trimmed)) {
        result.status = trimmed;
      }
    }
  }
  if (!result.status && !result.outcome) {
    if (eventType.endsWith(':completed') || eventType.endsWith(':complete') || eventType.endsWith(':done')) {
      result.status = 'completed';
    } else if (eventType.endsWith(':failed') || eventType.endsWith(':problem')) {
      result.status = 'failed';
    } else if (eventType.endsWith(':started') || eventType.endsWith(':claimed')) {
      result.status = 'started';
    } else if (eventType.endsWith(':queued')) {
      result.status = 'queued';
    } else if (eventType.endsWith(':blocked')) {
      result.status = 'blocked';
    }
  }
  return result;
}

function extractDuration(payload: Record<string, unknown> | null): number | undefined {
  if (!payload) return undefined;
  const raw = payload.durationMs ?? payload.duration_ms ?? payload.duration;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= RECENT_WORK_MAX_DURATION_MS) {
    return raw;
  }
  return undefined;
}

function extractWorkerId(payload: Record<string, unknown> | null, row: Record<string, unknown>): string | undefined {
  if (payload) {
    const raw = payload.workerId ?? payload.worker_id;
    if (typeof raw === 'string' && raw.trim()) return raw.trim().slice(0, 80);
    if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  }
  if (row.worker_id) {
    return String(row.worker_id).slice(0, 80);
  }
  return undefined;
}

function extractEvidencePointers(payload: Record<string, unknown> | null): EvidencePointer[] | undefined {
  if (!payload) return undefined;
  const raw = payload.evidence ?? payload.evidenceReferences;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const pointers: EvidencePointer[] = [];
  for (const item of raw) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const candidate: EvidencePointer = {
        uri: typeof (item as any).uri === 'string' ? (item as any).uri : '',
        trust: (item as any).trust,
        freshness: (item as any).freshness,
        durable: (item as any).durable === true,
        maySupportCurrentState: (item as any).maySupportCurrentState === true,
      };
      if (validatePointer(candidate).ok) {
        pointers.push({
          uri: candidate.uri,
          trust: candidate.trust,
          freshness: candidate.freshness,
          durable: candidate.durable,
          maySupportCurrentState: candidate.maySupportCurrentState,
        });
      }
      if (pointers.length >= RECENT_WORK_MAX_EVIDENCE_PER_ENTRY) break;
    }
  }
  return pointers.length > 0 ? pointers : undefined;
}

export function sanitizeRecentWorkRow(row: Record<string, unknown>): RecentWorkEntry {
  const payload = row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
    ? row.payload as Record<string, unknown>
    : null;

  const eventType = String(row.event_type || '');
  const label = deriveShortLabel(eventType, payload);
  const { status, outcome } = deriveOutcomeOrStatus(eventType, payload);
  const duration = extractDuration(payload);
  const workerId = extractWorkerId(payload, row);
  const evidence = extractEvidencePointers(payload);

  const entry: RecentWorkEntry = {
    id: String(row.id),
    time: toIso(row.created_at ?? row.occurred_at),
    label,
    operation: label,
    ...(status ? { status } : {}),
    ...(outcome ? { outcome } : {}),
    ...(duration !== undefined ? { duration } : {}),
    runId: row.run_id ? String(row.run_id) : (payload?.runId ? String(payload.runId) : null),
    taskId: row.task_id ? String(row.task_id) : (payload?.taskId ? String(payload.taskId) : null),
    sessionId: row.session_id ? String(row.session_id) : (payload?.sessionId ? String(payload.sessionId) : null),
    ...(workerId !== undefined ? { workerId } : {}),
    ...(evidence !== undefined ? { evidence } : {}),
  };

  return entry;
}

export async function readRecentWork(
  input: { projectSlug: string; limit?: number },
  deps: RecentWorkDeps = {},
): Promise<RecentWorkResult> {
  // An explicitly injected resolver stays fully authoritative and is applied
  // before any connection is opened, so an unmapped project never touches the DB.
  if (deps.resolveProjectId) {
    const injected = deps.resolveProjectId(input.projectSlug);
    if (!injected) {
      return { state: 'unavailable', reason: 'project_identity_unmapped', entries: [] };
    }
  }
  const limit = Math.max(1, Math.min(Number(input.limit) || RECENT_WORK_MAX_ENTRIES, RECENT_WORK_MAX_ENTRIES));

  const result = await withNousEventClient(async (client): Promise<RecentWorkResult> => {
    // Identity must be proven against the registration authority, not assumed
    // from the requested slug, so cross-project reads stay impossible.
    const projectId = deps.resolveProjectId
      ? deps.resolveProjectId(input.projectSlug)
      : await resolveRegisteredLifecycleProjectId(input.projectSlug, client, deps.env ?? process.env);
    if (!projectId) {
      return { state: 'unavailable', reason: 'project_identity_unmapped', entries: [] };
    }

    const queryResult = await client.query(
      `SELECT id, event_type, source, subject_type, subject_id, task_id, run_id, session_id,
              payload, occurred_at, created_at, project_id
       FROM nous_events
       WHERE project_id = $1
       ORDER BY id DESC
       LIMIT $2`,
      [projectId, limit],
    );

    const entries = (queryResult.rows || []).map(sanitizeRecentWorkRow);

    return {
      state: 'ready',
      projectSlug: input.projectSlug,
      projectId,
      entries,
      items: entries,
      recentWork: entries,
      count: entries.length,
    };
  }, deps.databaseUrl, deps.client);

  if (!result.ok) {
    return { state: 'unavailable', reason: 'database_unavailable', entries: [] };
  }
  return result.value;
}
