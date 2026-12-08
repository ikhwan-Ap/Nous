import pg from 'pg';
import { validateEventEnvelope } from '../lifecycle/contracts.js';
import type { EventPersistResult, NousEventInput, PendingEventsResult, PersistableNousEvent, StoredNousEvent } from './types.js';
import { enforcePayloadCap, redactPayload } from './redact.js';
import { isNousEventType, isLifecycleEvent, toTrustedProjectBinding } from './types.js';

const { Pool } = pg;

type QueryClient = { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>; release?(): void };
type PoolLike = { connect(): Promise<QueryClient>; end?(): Promise<void>; on?(event: 'error', listener: (error: Error) => void): void };

export const MAX_SHARED_POOLS = 4;

const sharedPools = new Map<string, PoolLike>();
const sharedPoolInFlight = new WeakMap<PoolLike, number>();

function getPoolInFlight(pool: PoolLike): number {
  return sharedPoolInFlight.get(pool) ?? 0;
}

function incrementPoolInFlight(pool: PoolLike): void {
  sharedPoolInFlight.set(pool, getPoolInFlight(pool) + 1);
}

function decrementPoolInFlight(pool: PoolLike): void {
  const next = getPoolInFlight(pool) - 1;
  if (next <= 0) sharedPoolInFlight.delete(pool);
  else sharedPoolInFlight.set(pool, next);
}

export const NOUS_EVENTS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS nous_events (
  id BIGSERIAL PRIMARY KEY,
  idempotency_key VARCHAR(200),
  host_event_id VARCHAR(160),
  project_id TEXT,
  event_type VARCHAR(80) NOT NULL,
  event_class VARCHAR(40),
  source VARCHAR(80) NOT NULL,
  subject_type VARCHAR(40),
  subject_id VARCHAR(160),
  task_id TEXT,
  run_id VARCHAR(160),
  session_id VARCHAR(160),
  causation_id VARCHAR(160),
  correlation_id VARCHAR(160),
  generation INTEGER NOT NULL DEFAULT 0,
  trust_level VARCHAR(20),
  payload JSONB NOT NULL,
  occurred_at TIMESTAMPTZ DEFAULT NOW(),
  received_at TIMESTAMPTZ DEFAULT NOW(),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  consumed_at TIMESTAMPTZ
);
ALTER TABLE nous_events
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(200),
  ADD COLUMN IF NOT EXISTS host_event_id VARCHAR(160),
  ADD COLUMN IF NOT EXISTS project_id TEXT,
  ADD COLUMN IF NOT EXISTS event_class VARCHAR(40),
  ADD COLUMN IF NOT EXISTS run_id VARCHAR(160),
  ADD COLUMN IF NOT EXISTS causation_id VARCHAR(160),
  ADD COLUMN IF NOT EXISTS correlation_id VARCHAR(160),
  ADD COLUMN IF NOT EXISTS generation INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS trust_level VARCHAR(20),
  ADD COLUMN IF NOT EXISTS occurred_at TIMESTAMPTZ DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ DEFAULT NOW();
DO $$
DECLARE
  v_schema TEXT;
BEGIN
  SELECT n.nspname INTO v_schema
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE c.oid = to_regclass('nous_events');

  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = v_schema
      AND table_name = 'nous_events'
      AND column_name = 'task_id'
      AND data_type <> 'text'
  ) THEN
    ALTER TABLE nous_events ALTER COLUMN task_id TYPE TEXT USING task_id::text;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = v_schema
      AND table_name = 'nous_events'
      AND column_name = 'subject_id'
      AND (data_type <> 'character varying' OR character_maximum_length IS DISTINCT FROM 160)
  ) THEN
    ALTER TABLE nous_events ALTER COLUMN subject_id TYPE VARCHAR(160);
  END IF;

  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = v_schema
      AND table_name = 'nous_events'
      AND column_name = 'session_id'
      AND (data_type <> 'character varying' OR character_maximum_length IS DISTINCT FROM 160)
  ) THEN
    ALTER TABLE nous_events ALTER COLUMN session_id TYPE VARCHAR(160);
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS idx_nous_events_idempotency ON nous_events (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_events_unconsumed ON nous_events (created_at) WHERE consumed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_events_type_created ON nous_events (event_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_subject ON nous_events (subject_type, subject_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_task ON nous_events (task_id, created_at DESC) WHERE task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_events_correlation ON nous_events (correlation_id) WHERE correlation_id IS NOT NULL;
`;

export function createNousEventPool(
  databaseUrl: string,
  create: (options: Record<string, unknown>) => PoolLike = (options) => new Pool(options) as unknown as PoolLike,
): PoolLike | null {
  if (!databaseUrl) return null;
  const pool = create({ connectionString: databaseUrl, max: 4, idleTimeoutMillis: 30_000, allowExitOnIdle: true });
  pool.on?.('error', () => undefined);
  return pool;
}

type SharedPoolAcquireResult =
  | { ok: true; pool: PoolLike }
  | { ok: false; error: 'no_database_url' | 'shared_pool_capacity_exhausted' };

function acquireSharedPool(databaseUrl: string): SharedPoolAcquireResult {
  if (!databaseUrl) return { ok: false, error: 'no_database_url' };

  const existing = sharedPools.get(databaseUrl);
  if (existing) {
    // Refresh recency so least-recently-used idle pools are evicted first.
    sharedPools.delete(databaseUrl);
    sharedPools.set(databaseUrl, existing);
    incrementPoolInFlight(existing);
    return { ok: true, pool: existing };
  }

  if (sharedPools.size >= MAX_SHARED_POOLS) {
    let evictUrl: string | null = null;
    let evictPool: PoolLike | null = null;
    for (const [candidateUrl, candidatePool] of sharedPools.entries()) {
      if (getPoolInFlight(candidatePool) === 0) {
        evictUrl = candidateUrl;
        evictPool = candidatePool;
        break;
      }
    }
    if (!evictUrl || !evictPool) {
      return { ok: false, error: 'shared_pool_capacity_exhausted' };
    }
    sharedPools.delete(evictUrl);
    if (evictPool.end) evictPool.end().catch(() => undefined);
  }

  const created = createNousEventPool(databaseUrl);
  if (!created) return { ok: false, error: 'no_database_url' };
  sharedPools.set(databaseUrl, created);
  incrementPoolInFlight(created);
  return { ok: true, pool: created };
}

export async function closeNousEventPool(url?: string): Promise<void> {
  if (url !== undefined) {
    const pool = sharedPools.get(url);
    if (!pool) return;
    sharedPools.delete(url);
    if (pool.end) await pool.end();
    return;
  }

  const pools = [...sharedPools.values()];
  sharedPools.clear();
  if (pools.length === 0) return;

  const results = await Promise.allSettled(
    pools.map((pool) => (pool.end ? pool.end() : Promise.resolve())),
  );
  const rejected = results.find((entry): entry is PromiseRejectedResult => entry.status === 'rejected');
  if (rejected) throw rejected.reason;
}

export async function withNousEventClient<T>(
  fn: (client: QueryClient) => Promise<T>,
  databaseUrl = process.env.NOUS_DATABASE_URL || '',
  injectedClient?: QueryClient,
): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  if (injectedClient) {
    try {
      return { ok: true, value: await fn(injectedClient) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
  const acquired = acquireSharedPool(databaseUrl);
  if (!acquired.ok) return acquired;
  const { pool } = acquired;
  let client: QueryClient | null = null;
  try {
    client = await pool.connect();
    return { ok: true, value: await fn(client) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    try {
      client?.release?.();
    } finally {
      decrementPoolInFlight(pool);
    }
  }
}

export async function ensureNousEventsTable(databaseUrl = process.env.NOUS_DATABASE_URL || '', client?: QueryClient): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await withNousEventClient(async (current) => {
    await current.query(NOUS_EVENTS_SCHEMA_SQL);
  }, databaseUrl, client);
  return result.ok ? { ok: true } : { ok: false, error: result.error };
}

export function normalizeStoredNousEvent(row: Record<string, unknown>): StoredNousEvent {
  return {
    id: String(row.id),
    eventType: String(row.event_type),
    source: String(row.source),
    subjectType: row.subject_type ? String(row.subject_type) : null,
    subjectId: row.subject_id ? String(row.subject_id) : null,
    taskId: row.task_id ? String(row.task_id) : null,
    sessionId: row.session_id ? String(row.session_id) : null,
    payload: row.payload,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    consumedAt: row.consumed_at ? (row.consumed_at instanceof Date ? row.consumed_at.toISOString() : String(row.consumed_at)) : null,
    idempotencyKey: row.idempotency_key ? String(row.idempotency_key) : null,
    hostEventId: row.host_event_id ? String(row.host_event_id) : null,
    projectId: row.project_id ? String(row.project_id) : null,
    runId: row.run_id ? String(row.run_id) : null,
    eventClass: row.event_class ? String(row.event_class) : null,
    causationId: row.causation_id ? String(row.causation_id) : null,
    correlationId: row.correlation_id ? String(row.correlation_id) : null,
    generation: Number(row.generation ?? 0),
    trustLevel: row.trust_level ? String(row.trust_level) : null,
    receivedAt: row.received_at ? (row.received_at instanceof Date ? row.received_at.toISOString() : String(row.received_at)) : null,
  };
}

type AppendOptions = { databaseUrl?: string; ensureSchema?: boolean; client?: QueryClient };

export async function appendNousEvent(
  event: PersistableNousEvent,
  opts: AppendOptions = {},
): Promise<EventPersistResult> {
  const lifecycle = isLifecycleEvent(event);
  if (lifecycle) {
    const validation = validateEventEnvelope(event);
    if (!validation.ok) return { ok: false, status: 'failed', error: validation.errors.map((item) => item.code).join(',') };
  } else if (!isNousEventType(event.eventType)) {
    return { ok: false, status: 'failed', error: `event_type_not_allowed:${event.eventType}` };
  }

  let redactedPayload: Record<string, unknown>;
  try {
    redactedPayload = redactPayload(event.payload);
  } catch (error) {
    return {
      ok: false,
      status: 'failed',
      error: error instanceof Error && error.message === 'payload_too_deep'
        ? error.message
        : 'payload_redaction_failed',
    };
  }
  const capped = enforcePayloadCap(redactedPayload);
  if (!capped.ok) return { ok: false, status: 'failed', error: capped.error };
  const databaseUrl = opts.databaseUrl ?? process.env.NOUS_DATABASE_URL ?? '';
  if (opts.ensureSchema) {
    const ensured = await ensureNousEventsTable(databaseUrl, opts.client);
    if (!ensured.ok) return { ok: false, status: 'degraded', error: ensured.error };
  }

  const fields = lifecycle ? {
    idempotencyKey: event.idempotencyKey,
    hostEventId: event.hostEventId,
    projectId: event.projectId,
    eventType: event.type,
    eventClass: event.eventClass,
    source: event.source,
    subjectType: event.subject.type,
    subjectId: event.subject.id,
    taskId: event.taskId ?? null,
    runId: event.runId ?? null,
    sessionId: event.sessionId,
    causationId: event.causationId ?? null,
    correlationId: event.correlationId,
    generation: event.generation,
    trustLevel: event.trustLevel,
    occurredAt: event.occurredAt,
    receivedAt: event.receivedAt,
  } : {
    idempotencyKey: null,
    hostEventId: null,
    // Validated, never taken on faith: an unusable binding is stored as NULL so
    // the event stays undeliverable instead of landing in someone else's scope.
    projectId: toTrustedProjectBinding(event.projectId) ?? null,
    eventType: event.eventType,
    eventClass: null,
    source: event.source,
    subjectType: event.subjectType ?? null,
    subjectId: event.subjectId ?? null,
    taskId: event.taskId ?? null,
    runId: null,
    sessionId: event.sessionId ?? null,
    causationId: null,
    correlationId: null,
    generation: 0,
    trustLevel: null,
    occurredAt: event.createdAt?.toISOString() ?? null,
    receivedAt: null,
  };

  const result = await withNousEventClient(async (client) => {
    const params = [
      fields.idempotencyKey, fields.hostEventId, fields.projectId, fields.eventType, fields.eventClass,
      fields.source, fields.subjectType, fields.subjectId, fields.taskId, fields.runId, fields.sessionId,
      fields.causationId, fields.correlationId, fields.generation, fields.trustLevel,
      JSON.stringify(capped.payload), fields.occurredAt, fields.receivedAt,
    ];
    const inserted = await client.query(
      `INSERT INTO nous_events (
         idempotency_key, host_event_id, project_id, event_type, event_class, source, subject_type, subject_id,
         task_id, run_id, session_id, causation_id, correlation_id, generation, trust_level, payload, occurred_at, received_at, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,COALESCE($17::timestamptz,NOW()),COALESCE($18::timestamptz,NOW()),COALESCE($18::timestamptz,NOW()))
       ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
       RETURNING id`,
      params,
    );
    if (inserted.rows[0]?.id) return { id: String(inserted.rows[0].id), status: 'success' as const };
    if (!fields.idempotencyKey) throw new Error('insert_returned_no_id');
    const existing = await client.query('SELECT id FROM nous_events WHERE idempotency_key = $1', [fields.idempotencyKey]);
    if (!existing.rows[0]?.id) throw new Error('deduped_event_not_found');
    return { id: String(existing.rows[0].id), status: 'deduped' as const };
  }, databaseUrl, opts.client);
  if (!result.ok) return { ok: false, status: 'degraded', error: result.error };
  if (result.value.status === 'deduped') return { ok: true, status: 'deduped', eventId: result.value.id };
  return { ok: true, status: 'success', eventId: result.value.id, event: { ...event, payload: capped.payload } as PersistableNousEvent };
}

export async function getPendingEvents(opts: { databaseUrl?: string; limit?: number; sessionId?: string; markConsumed?: boolean } = {}): Promise<PendingEventsResult> {
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 500));
  const markConsumed = opts.markConsumed ?? true;
  const databaseUrl = opts.databaseUrl ?? process.env.NOUS_DATABASE_URL ?? '';
  const result = await withNousEventClient(async (client) => {
    await client.query('BEGIN');
    try {
      const params: unknown[] = [limit];
      const sessionClause = opts.sessionId ? 'AND (session_id IS NULL OR session_id = $2)' : '';
      if (opts.sessionId) params.push(opts.sessionId);
      const selected = await client.query(
        `SELECT * FROM nous_events
         WHERE consumed_at IS NULL ${sessionClause}
         ORDER BY created_at ASC, id ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        params,
      );
      if (markConsumed && selected.rows.length > 0) {
        await client.query('UPDATE nous_events SET consumed_at = NOW() WHERE id = ANY($1::bigint[])', [selected.rows.map((row: any) => row.id)]);
      }
      await client.query('COMMIT');
      return selected.rows.map(normalizeStoredNousEvent);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    }
  }, databaseUrl);
  return result.ok ? { ok: true, events: result.value } : { ok: false, error: result.error };
}

export async function getEventsAfterId(afterId: string, opts: { databaseUrl?: string; limit?: number; eventTypes?: string[] } = {}): Promise<PendingEventsResult> {
  if (!/^\d+$/.test(afterId)) return { ok: false, error: 'invalid_event_id' };
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 500));
  const eventTypes = (opts.eventTypes || []).filter(isNousEventType);
  const databaseUrl = opts.databaseUrl ?? process.env.NOUS_DATABASE_URL ?? '';
  const result = await withNousEventClient(async (client) => {
    const params: unknown[] = [afterId, limit];
    const typeClause = eventTypes.length ? 'AND event_type = ANY($3::varchar[])' : '';
    if (eventTypes.length) params.push(eventTypes);
    const selected = await client.query(
      `SELECT * FROM nous_events
       WHERE id > $1::bigint ${typeClause}
       ORDER BY id ASC
       LIMIT $2`,
      params,
    );
    return selected.rows.map(normalizeStoredNousEvent);
  }, databaseUrl);
  return result.ok ? { ok: true, events: result.value } : { ok: false, error: result.error };
}

export async function getEventsByTask(taskId: string, opts: { databaseUrl?: string; limit?: number; projectSlug?: string } = {}): Promise<PendingEventsResult> {
  const projectSlug = opts.projectSlug?.trim() ?? '';
  if (!projectSlug) return { ok: false, error: 'project_scope_required' };
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 500));
  const databaseUrl = opts.databaseUrl ?? process.env.NOUS_DATABASE_URL ?? '';
  const result = await withNousEventClient(async (client) => {
    const selected = await client.query(
      `SELECT e.* FROM nous_events e
       WHERE e.task_id = $1
         AND (
           e.project_id = $3
           OR e.project_id = (SELECT id::text FROM projects WHERE slug = $3)
           OR EXISTS (
             SELECT 1 FROM browser_tasks bt
             JOIN projects p ON p.id = bt.project_id
             WHERE bt.id::text = e.task_id AND p.slug = $3
           )
         )
       ORDER BY e.created_at DESC, e.id DESC
       LIMIT $2`,
      [taskId, limit, projectSlug],
    );
    return selected.rows.map(normalizeStoredNousEvent);
  }, databaseUrl);
  return result.ok ? { ok: true, events: result.value } : { ok: false, error: result.error };
}
