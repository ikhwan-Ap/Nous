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
import { resolveRegisteredLifecycleProjectId } from './project-identity.js';
import { ID_RE, validatePointer, type EvidencePointer } from './contracts.js';

// Canonical identity resolution is shared with the sibling lifecycle read
// surfaces; re-exported here for existing importers.
export { resolveRegisteredLifecycleProjectId };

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

// Closed vocabulary. `succeeded` and `cancelled` are the wording the live
// host-control result payload actually carries (`HostControlEvent` result
// outcome: succeeded | failed | blocked | cancelled), so they are accepted
// verbatim rather than normalized onto the adjacent legacy `success` token.
const ALLOWED_OUTCOMES = new Set([
  'success',
  'succeeded',
  'failed',
  'finished',
  'completed',
  'error',
  'timeout',
  'skipped',
  'blocked',
  'cancelled',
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
  /**
   * Canonical host execution this row describes, when it describes one.
   *
   * Two kinds of row carry it: one whose subject IS a host execution, and a
   * dispatched task-started row, whose execution is read from the execution
   * table itself. Either way the value must satisfy the same identifier
   * grammar admission enforces. Anything else is null: a desktop pane binding
   * to a value the resolver would refuse would offer a control over work no
   * authority ever admitted.
   */
  executionId: string | null;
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
    } else if (eventType.endsWith(':cancelled')) {
      // The cancellation fact lives in the event type; the bounded `reason`
      // field is host detail and is never promoted into an outcome.
      result.status = 'cancelled';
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

/**
 * The execution identity, taken from durable authority rather than a claim.
 *
 * `host_execution` is the subject type the host-control ingest stamps, so such
 * a row states its own canonical execution. A dispatched task-started row does
 * not: its execution is matched against, never sourced from, the payload, so an
 * unrelated or superseded event cannot advertise work it does not describe.
 */
function extractExecutionId(row: Record<string, unknown>): string | null {
  if (row.subject_type === 'host_execution') {
    const subjectId = row.subject_id;
    return typeof subjectId === 'string' && ID_RE.test(subjectId) ? subjectId : null;
  }
  // This alias comes only from the exact active-submission join below, never
  // from payload.executionId or from treating a task identifier as an execution.
  const executionId = row.dispatch_execution_id;
  return row.subject_type === 'lifecycle_task'
    && row.event_type === 'lifecycle:task:updated'
    && row.source === 'nous-mcp'
    && typeof executionId === 'string' && ID_RE.test(executionId) ? executionId : null;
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
    executionId: extractExecutionId(row),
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
      `WITH recent AS (
         SELECT id, event_type, source, subject_type, subject_id, task_id, run_id,
                session_id, payload, occurred_at, created_at, project_id, generation
         FROM nous_events
         WHERE project_id = $1
         ORDER BY id DESC
         LIMIT $2
       )
       SELECT recent.*, dispatch.execution_id AS dispatch_execution_id
       FROM recent
       LEFT JOIN LATERAL (
         SELECT e.execution_id
         FROM orchestration_executions e
         JOIN orchestration_submissions s
           ON s.project_id = e.project_id AND s.plan_id = e.plan_id
          AND s.run_id = e.run_id AND s.generation = e.generation
         WHERE recent.event_type = 'lifecycle:task:updated'
           AND recent.source = 'nous-mcp'
           AND recent.subject_type = 'lifecycle_task'
           AND recent.subject_id = recent.task_id
           AND recent.payload->>'status' = 'started'
           AND e.project_id = recent.project_id
           AND e.plan_id = recent.payload->>'planId'
           AND s.plan_version = recent.payload->>'planVersion'
           AND e.run_id = recent.run_id AND e.task_id = recent.task_id
           AND e.generation = recent.generation AND s.status = 'active'
           AND e.state = 'dispatched'
           AND e.capsule_id = recent.payload->>'capsuleId'
           AND e.capsule_digest = recent.payload->>'capsuleDigest'
           AND to_jsonb(e.capsule_generation) = recent.payload->'capsuleGeneration'
           AND e.dependency_digest = recent.payload->>'dependencyDigest'
         -- The identity above is unique per execution today, so this bounds
         -- nothing that is currently reachable. It keeps the capped event
         -- window a property of this query rather than of a distant migration:
         -- a relaxed constraint must not fan one event into several entries.
         LIMIT 1
       ) dispatch ON true
       ORDER BY recent.id DESC`,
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
