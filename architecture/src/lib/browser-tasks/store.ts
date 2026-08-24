import pg from 'pg';
import { randomUUID } from 'node:crypto';
import type {
  BrowserTask,
  ClaimTaskInput,
  CreateTaskInput,
  UpdateTaskStatusInput,
  TaskStoreError,
  TaskStatus,
} from './types.js';
import { DEFAULT_LOCK_TTL_MS } from './types.js';
import { emitNousEvent } from '../events/emit.js';

const { Pool } = pg;

type PoolLike = { connect(): Promise<any>; end?(): Promise<void> };

let sharedPool: PoolLike | null = null;
let sharedPoolUrl: string | null = null;

export const BROWSER_TASKS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS browser_tasks (
  id UUID PRIMARY KEY,
  selection_id TEXT NOT NULL,
  instruction TEXT NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'pending',
  priority VARCHAR(16) DEFAULT 'normal',
  assigned_agent_id TEXT,
  assigned_agent_name TEXT,
  owner_session_id TEXT,
  lock_status VARCHAR(16) DEFAULT 'unclaimed',
  lock_expires_at TIMESTAMPTZ,
  aggregator_case_id TEXT,
  executor_job_id TEXT,
  current_step TEXT,
  step_index INT,
  step_total INT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  project_id UUID REFERENCES projects(id)
);
CREATE INDEX IF NOT EXISTS idx_browser_tasks_status ON browser_tasks (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_browser_tasks_lock ON browser_tasks (lock_status) WHERE lock_status = 'claimed';
CREATE INDEX IF NOT EXISTS idx_browser_tasks_project_id ON browser_tasks (project_id);
`;

function getPool(databaseUrl = process.env.NOUS_DATABASE_URL || ''): PoolLike | null {
  if (!databaseUrl) return null;
  if (sharedPool && sharedPoolUrl === databaseUrl) return sharedPool;
  if (sharedPool?.end) sharedPool.end().catch(() => undefined);
  sharedPool = new Pool({ connectionString: databaseUrl, max: 4, idleTimeoutMillis: 30_000 }) as unknown as PoolLike;
  sharedPoolUrl = databaseUrl;
  return sharedPool;
}

export async function closeBrowserTaskPool(): Promise<void> {
  const pool = sharedPool;
  sharedPool = null;
  sharedPoolUrl = null;
  if (pool?.end) await pool.end();
}

export async function ensureBrowserTasksTable(databaseUrl = process.env.NOUS_DATABASE_URL || ''): Promise<{ ok: true } | { ok: false; error: string }> {
  const pool = getPool(databaseUrl);
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: any = null;
  try {
    client = await pool.connect();
    await client.query(BROWSER_TASKS_SCHEMA_SQL);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    client?.release?.();
  }
}

function normalizeTaskRow(row: Record<string, unknown>): BrowserTask {
  return {
    id: String(row.id),
    selectionId: String(row.selection_id),
    instruction: String(row.instruction),
    status: String(row.status) as BrowserTask['status'],
    priority: (row.priority as BrowserTask['priority']) ?? 'normal',
    assignedAgentId: (row.assigned_agent_id as string) ?? null,
    assignedAgentName: (row.assigned_agent_name as string) ?? null,
    ownerSessionId: (row.owner_session_id as string) ?? null,
    lockStatus: (row.lock_status as BrowserTask['lockStatus']) ?? 'unclaimed',
    lockExpiresAt: row.lock_expires_at instanceof Date ? row.lock_expires_at.toISOString() : (row.lock_expires_at as string) ?? null,
    aggregatorCaseId: (row.aggregator_case_id as string) ?? null,
    executorJobId: (row.executor_job_id as string) ?? null,
    currentStep: (row.current_step as string) ?? null,
    stepIndex: (row.step_index as number) ?? null,
    stepTotal: (row.step_total as number) ?? null,
    createdBy: String(row.created_by),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
    projectId: (row.project_id as string) ?? null,
  };
}

/** Subquery fragment for resolving project slug to UUID atomically in SQL. */
const PROJECT_SLUG_SELECT = `(SELECT id FROM projects WHERE slug = `;

/**
 * The project scope to stamp on an event emitted for `task`.
 *
 * Every mutating statement here constrains `project_id` to the slug's registered
 * row, so a returned row is the database's own proof that this slug owns the
 * task — the argument alone never is. The stamp is the slug rather than the row
 * UUID because that is what `nous_events.project_id` carries and what an SSE
 * stream compares against; returns undefined when the row carries no project,
 * leaving the event undeliverable instead of guessing a scope.
 */
function eventProjectBinding(task: BrowserTask, provenSlug: string): string | undefined {
  return task.projectId ? provenSlug : undefined;
}

function dbError(message: string, where: string, code = 'TASK_STORE_FAILED'): TaskStoreError {
  return { ok: false, error: { code, message, where } };
}

export async function createTask(
  input: CreateTaskInput,
  databaseUrl = process.env.NOUS_DATABASE_URL || '',
): Promise<{ ok: true; task: BrowserTask } | TaskStoreError> {
  if (!input.selectionId.trim()) return dbError('selectionId is required', 'createTask', 'TASK_INVALID_ARGUMENT');
  if (!input.instruction.trim()) return dbError('instruction is required', 'createTask', 'TASK_INVALID_ARGUMENT');
  if (!input.createdBy.trim()) return dbError('createdBy is required', 'createTask', 'TASK_INVALID_ARGUMENT');
  if (!input.projectSlug) return dbError('projectSlug is required', 'createTask', 'TASK_INVALID_ARGUMENT');
  const pool = getPool(databaseUrl);
  if (!pool) return dbError('NOUS_DATABASE_URL not set', 'createTask', 'TASK_DB_UNAVAILABLE');
  const id = randomUUID();
  let client: any = null;
  try {
    client = await pool.connect();
    const result = await client.query(
      `INSERT INTO browser_tasks (id, selection_id, instruction, status, priority, created_by, aggregator_case_id, executor_job_id, project_id)
       VALUES ($1, $2, $3, 'pending', $4, $5, $6, $7, ${PROJECT_SLUG_SELECT}$8))
       RETURNING *`,
      [id, input.selectionId, input.instruction, input.priority ?? 'normal', input.createdBy, input.aggregatorCaseId ?? null, input.executorJobId ?? null, input.projectSlug],
    );
    if (!result.rows?.[0]) return dbError('No row returned from INSERT', 'createTask');
    const task = normalizeTaskRow(result.rows[0]);
    await emitNousEvent({
      eventType: 'browser:task:created',
      source: 'dashboard',
      subjectType: 'browser_task',
      subjectId: task.id,
      taskId: task.id,
      projectId: eventProjectBinding(task, input.projectSlug),
      payload: { taskId: task.id, selectionId: task.selectionId, instruction: task.instruction.slice(0, 500) },
    }).catch((err) => {
      console.error('task created event emit failed', err instanceof Error ? err.message : String(err));
    });
    return { ok: true, task };
  } catch (err) {
    return dbError(err instanceof Error ? err.message : String(err), 'createTask');
  } finally {
    client?.release?.();
  }
}

export async function claimTask(
  input: ClaimTaskInput,
  databaseUrl = process.env.NOUS_DATABASE_URL || '',
): Promise<{ ok: true; task: BrowserTask } | TaskStoreError> {
  const pool = getPool(databaseUrl);
  if (!pool) return dbError('NOUS_DATABASE_URL not set', 'claimTask', 'TASK_DB_UNAVAILABLE');
  if (!input.projectSlug) return dbError('projectSlug is required', 'claimTask', 'TASK_INVALID_ARGUMENT');
  const ttl = input.lockTtlMs ?? DEFAULT_LOCK_TTL_MS;
  const lockExpiresAt = new Date(Date.now() + ttl).toISOString();
  let client: any = null;
  try {
    client = await pool.connect();
    const result = await client.query(
      `UPDATE browser_tasks
       SET status = 'in_progress',
           assigned_agent_id = $1,
           assigned_agent_name = $2,
           owner_session_id = $3,
           lock_status = 'claimed',
           lock_expires_at = $4,
           updated_at = NOW()
       WHERE id = $5
         AND project_id = ${PROJECT_SLUG_SELECT}$6)
         AND status = 'pending'
         AND (lock_status = 'unclaimed' OR lock_expires_at < NOW())
       RETURNING *`,
      [input.agentId, input.agentName, input.sessionId, lockExpiresAt, input.taskId, input.projectSlug],
    );
    if (!result.rows?.[0]) return dbError('Task not found or already locked', 'claimTask', 'TASK_LOCK_CONTENTION');
    const task = normalizeTaskRow(result.rows[0]);
    await emitNousEvent({
      eventType: 'agent:task:claimed',
      source: 'agent',
      subjectType: 'browser_task',
      subjectId: task.id,
      taskId: task.id,
      projectId: eventProjectBinding(task, input.projectSlug),
      payload: { taskId: task.id, agentId: input.agentId, agentName: input.agentName, sessionId: input.sessionId, lockExpiresAt },
    }).catch((err) => {
      console.error('task claimed event emit failed', err instanceof Error ? err.message : String(err));
    });
    return { ok: true, task };
  } catch (err) {
    return dbError(err instanceof Error ? err.message : String(err), 'claimTask');
  } finally {
    client?.release?.();
  }
}

export async function releaseTask(
  taskId: string,
  sessionId: string,
  projectSlug: string,
  databaseUrl = process.env.NOUS_DATABASE_URL || '',
): Promise<{ ok: true; task: BrowserTask | null } | TaskStoreError> {
  const pool = getPool(databaseUrl);
  if (!pool) return dbError('NOUS_DATABASE_URL not set', 'releaseTask', 'TASK_DB_UNAVAILABLE');
  if (!projectSlug) return dbError('projectSlug is required', 'releaseTask', 'TASK_INVALID_ARGUMENT');
  let client: any = null;
  try {
    client = await pool.connect();
    const result = await client.query(
      `UPDATE browser_tasks
       SET lock_status = 'released',
           lock_expires_at = NULL,
           status = CASE WHEN status = 'in_progress' THEN 'pending' ELSE status END,
           updated_at = NOW()
       WHERE id = $1 AND owner_session_id = $2 AND project_id = ${PROJECT_SLUG_SELECT}$3)
       RETURNING *`,
      [taskId, sessionId, projectSlug],
    );
    return { ok: true, task: result.rows?.[0] ? normalizeTaskRow(result.rows[0]) : null };
  } catch (err) {
    return dbError(err instanceof Error ? err.message : String(err), 'releaseTask');
  } finally {
    client?.release?.();
  }
}

export async function updateTaskStatus(
  input: UpdateTaskStatusInput,
  databaseUrl = process.env.NOUS_DATABASE_URL || '',
): Promise<{ ok: true; task: BrowserTask | null } | TaskStoreError> {
  const pool = getPool(databaseUrl);
  if (!pool) return dbError('NOUS_DATABASE_URL not set', 'updateTaskStatus', 'TASK_DB_UNAVAILABLE');
  if (!input.projectSlug) return dbError('projectSlug is required', 'updateTaskStatus', 'TASK_INVALID_ARGUMENT');
  const isTerminal = ['done', 'problem', 'blocked', 'cancelled'].includes(input.status);
  let client: any = null;
  try {
    client = await pool.connect();
    const result = await client.query(
      `UPDATE browser_tasks
       SET status = $1,
           current_step = $2,
           step_index = $3,
           step_total = $4,
           ${isTerminal ? 'lock_status = \'released\', lock_expires_at = NULL, owner_session_id = NULL,' : ''}
           updated_at = NOW()
       WHERE id = $5 AND owner_session_id = $6 AND project_id = ${PROJECT_SLUG_SELECT}$7)
       RETURNING *`,
      [input.status, input.currentStep ?? null, input.stepIndex ?? null, input.stepTotal ?? null, input.taskId, input.sessionId, input.projectSlug],
    );
    return { ok: true, task: result.rows?.[0] ? normalizeTaskRow(result.rows[0]) : null };
  } catch (err) {
    return dbError(err instanceof Error ? err.message : String(err), 'updateTaskStatus');
  } finally {
    client?.release?.();
  }
}

export async function heartbeat(
  taskId: string,
  sessionId: string,
  projectSlug: string,
  databaseUrl = process.env.NOUS_DATABASE_URL || '',
): Promise<{ ok: true; task: BrowserTask | null } | TaskStoreError> {
  const pool = getPool(databaseUrl);
  if (!pool) return dbError('NOUS_DATABASE_URL not set', 'heartbeat', 'TASK_DB_UNAVAILABLE');
  if (!projectSlug) return dbError('projectSlug is required', 'heartbeat', 'TASK_INVALID_ARGUMENT');
  const ttl = DEFAULT_LOCK_TTL_MS;
  const lockExpiresAt = new Date(Date.now() + ttl).toISOString();
  let client: any = null;
  try {
    client = await pool.connect();
    const result = await client.query(
      `UPDATE browser_tasks
       SET lock_expires_at = $1,
           updated_at = NOW()
       WHERE id = $2 AND owner_session_id = $3
         AND project_id = ${PROJECT_SLUG_SELECT}$4)
         AND lock_status = 'claimed'
         AND lock_expires_at >= NOW()
       RETURNING *`,
      [lockExpiresAt, taskId, sessionId, projectSlug],
    );
    return { ok: true, task: result.rows?.[0] ? normalizeTaskRow(result.rows[0]) : null };
  } catch (err) {
    return dbError(err instanceof Error ? err.message : String(err), 'heartbeat');
  } finally {
    client?.release?.();
  }
}

export async function listTasks(
  filter?: { status?: TaskStatus; limit?: number; projectSlug?: string },
  databaseUrl = process.env.NOUS_DATABASE_URL || '',
): Promise<{ ok: true; tasks: BrowserTask[] } | TaskStoreError> {
  const pool = getPool(databaseUrl);
  if (!pool) return dbError('NOUS_DATABASE_URL not set', 'listTasks', 'TASK_DB_UNAVAILABLE');
  if (!filter?.projectSlug) return dbError('projectSlug is required', 'listTasks', 'TASK_INVALID_ARGUMENT');
  let client: any = null;
  try {
    client = await pool.connect();
    const limit = Math.min(filter?.limit ?? 50, 200);
    const result = filter?.status
      ? await client.query(`SELECT * FROM browser_tasks WHERE status = $1 AND project_id = ${PROJECT_SLUG_SELECT}$2) ORDER BY updated_at DESC LIMIT $3`, [filter.status, filter.projectSlug, limit])
      : await client.query(`SELECT * FROM browser_tasks WHERE project_id = ${PROJECT_SLUG_SELECT}$1) ORDER BY updated_at DESC LIMIT $2`, [filter.projectSlug, limit]);
    return { ok: true, tasks: (result.rows ?? []).map(normalizeTaskRow) };
  } catch (err) {
    return dbError(err instanceof Error ? err.message : String(err), 'listTasks');
  } finally {
    client?.release?.();
  }
}

export async function getTask(
  taskId: string,
  projectSlug: string,
  databaseUrl = process.env.NOUS_DATABASE_URL || '',
): Promise<{ ok: true; task: BrowserTask | null } | TaskStoreError> {
  const pool = getPool(databaseUrl);
  if (!pool) return dbError('NOUS_DATABASE_URL not set', 'getTask', 'TASK_DB_UNAVAILABLE');
  if (!projectSlug) return dbError('projectSlug is required', 'getTask', 'TASK_INVALID_ARGUMENT');
  let client: any = null;
  try {
    client = await pool.connect();
    const result = await client.query(
      `SELECT * FROM browser_tasks WHERE id = $1 AND project_id = ${PROJECT_SLUG_SELECT}$2)`,
      [taskId, projectSlug],
    );
    return { ok: true, task: result.rows?.[0] ? normalizeTaskRow(result.rows[0]) : null };
  } catch (err) {
    return dbError(err instanceof Error ? err.message : String(err), 'getTask');
  } finally {
    client?.release?.();
  }
}

export async function reconcileStaleLocks(
  databaseUrl = process.env.NOUS_DATABASE_URL || '',
): Promise<{ ok: true; resetCount: number } | TaskStoreError> {
  const pool = getPool(databaseUrl);
  if (!pool) return dbError('NOUS_DATABASE_URL not set', 'reconcileStaleLocks', 'TASK_DB_UNAVAILABLE');
  let client: any = null;
  try {
    client = await pool.connect();
    const result = await client.query(
      `UPDATE browser_tasks
       SET status = 'pending',
           lock_status = 'unclaimed',
           lock_expires_at = NULL,
           owner_session_id = NULL,
           updated_at = NOW()
       WHERE lock_status = 'claimed' AND lock_expires_at < NOW()
       RETURNING id`,
    );
    return { ok: true, resetCount: result.rowCount ?? 0 };
  } catch (err) {
    return dbError(err instanceof Error ? err.message : String(err), 'reconcileStaleLocks');
  } finally {
    client?.release?.();
  }
}
