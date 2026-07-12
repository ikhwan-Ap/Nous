import pg from 'pg';
import type { EventPersistResult, HermesEventInput, PendingEventsResult, StoredHermesEvent } from './types.js';
import { enforcePayloadCap, redactPayload } from './redact.js';
import { isHermesEventType } from './types.js';

const { Pool } = pg;

type PoolLike = { connect(): Promise<any>; end?(): Promise<void> };

let sharedPool: PoolLike | null = null;
let sharedPoolUrl: string | null = null;

export const HERMES_EVENTS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS hermes_events (
  id BIGSERIAL PRIMARY KEY,
  event_type VARCHAR(80) NOT NULL,
  source VARCHAR(80) NOT NULL,
  subject_type VARCHAR(40),
  subject_id VARCHAR(120),
  task_id UUID,
  session_id VARCHAR(100),
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  consumed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_events_unconsumed ON hermes_events (created_at) WHERE consumed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_events_type_created ON hermes_events (event_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_subject ON hermes_events (subject_type, subject_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_task ON hermes_events (task_id, created_at DESC) WHERE task_id IS NOT NULL;
`;

function getPool(databaseUrl = process.env.HERMES_DATABASE_URL || ''): PoolLike | null {
  if (!databaseUrl) return null;
  if (sharedPool && sharedPoolUrl === databaseUrl) return sharedPool;
  if (sharedPool?.end) sharedPool.end().catch(() => undefined);
  sharedPool = new Pool({ connectionString: databaseUrl, max: 4, idleTimeoutMillis: 30_000 }) as unknown as PoolLike;
  sharedPoolUrl = databaseUrl;
  return sharedPool;
}

export async function closeHermesEventPool(): Promise<void> {
  const pool = sharedPool;
  sharedPool = null;
  sharedPoolUrl = null;
  if (pool?.end) await pool.end();
}

export async function withHermesEventClient<T>(
  fn: (client: any) => Promise<T>,
  databaseUrl = process.env.HERMES_DATABASE_URL || '',
): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  const pool = getPool(databaseUrl);
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: any = null;
  try {
    client = await pool.connect();
    return { ok: true, value: await fn(client) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    if (client) client.release?.();
  }
}

export async function ensureHermesEventsTable(databaseUrl = process.env.HERMES_DATABASE_URL || ''): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await withHermesEventClient(async (client) => {
    await client.query(HERMES_EVENTS_SCHEMA_SQL);
  }, databaseUrl);
  return result.ok ? { ok: true } : { ok: false, error: result.error };
}

export function normalizeStoredHermesEvent(row: Record<string, unknown>): StoredHermesEvent {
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
  };
}

export async function appendHermesEvent<TPayload extends Record<string, unknown>>(
  event: HermesEventInput<TPayload>,
  opts: { databaseUrl?: string; ensureSchema?: boolean } = {},
): Promise<EventPersistResult> {
  if (!isHermesEventType(event.eventType)) return { ok: false, error: `event_type_not_allowed:${event.eventType}` };
  const redactedPayload = redactPayload(event.payload);
  const capped = enforcePayloadCap(redactedPayload);
  if (!capped.ok) return { ok: false, error: capped.error };
  const databaseUrl = opts.databaseUrl || process.env.HERMES_DATABASE_URL || '';
  if (opts.ensureSchema) {
    const ensured = await ensureHermesEventsTable(databaseUrl);
    if (!ensured.ok) return ensured;
  }
  const result = await withHermesEventClient(async (client) => {
    const inserted = await client.query(
      `INSERT INTO hermes_events (event_type, source, subject_type, subject_id, task_id, session_id, payload, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, COALESCE($8::timestamptz, NOW()))
       RETURNING id`,
      [
        event.eventType,
        event.source,
        event.subjectType ?? null,
        event.subjectId ?? null,
        event.taskId ?? null,
        event.sessionId ?? null,
        JSON.stringify(capped.payload),
        event.createdAt?.toISOString() ?? null,
      ],
    );
    return String(inserted.rows[0]?.id);
  }, databaseUrl);
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, eventId: result.value, event: { ...event, payload: capped.payload } };
}

export async function getPendingEvents(opts: { databaseUrl?: string; limit?: number; sessionId?: string; markConsumed?: boolean } = {}): Promise<PendingEventsResult> {
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 500));
  const markConsumed = opts.markConsumed ?? true;
  const databaseUrl = opts.databaseUrl || process.env.HERMES_DATABASE_URL || '';
  const result = await withHermesEventClient(async (client) => {
    await client.query('BEGIN');
    try {
      const params: unknown[] = [limit];
      const sessionClause = opts.sessionId ? 'AND (session_id IS NULL OR session_id = $2)' : '';
      if (opts.sessionId) params.push(opts.sessionId);
      const selected = await client.query(
        `SELECT * FROM hermes_events
         WHERE consumed_at IS NULL ${sessionClause}
         ORDER BY created_at ASC, id ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        params,
      );
      if (markConsumed && selected.rows.length > 0) {
        await client.query('UPDATE hermes_events SET consumed_at = NOW() WHERE id = ANY($1::bigint[])', [selected.rows.map((row: any) => row.id)]);
      }
      await client.query('COMMIT');
      return selected.rows.map(normalizeStoredHermesEvent);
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
  const eventTypes = (opts.eventTypes || []).filter(isHermesEventType);
  const databaseUrl = opts.databaseUrl || process.env.HERMES_DATABASE_URL || '';
  const result = await withHermesEventClient(async (client) => {
    const params: unknown[] = [afterId, limit];
    const typeClause = eventTypes.length ? 'AND event_type = ANY($3::varchar[])' : '';
    if (eventTypes.length) params.push(eventTypes);
    const selected = await client.query(
      `SELECT * FROM hermes_events
       WHERE id > $1::bigint ${typeClause}
       ORDER BY id ASC
       LIMIT $2`,
      params,
    );
    return selected.rows.map(normalizeStoredHermesEvent);
  }, databaseUrl);
  return result.ok ? { ok: true, events: result.value } : { ok: false, error: result.error };
}

export async function getEventsByTask(taskId: string, opts: { databaseUrl?: string; limit?: number } = {}): Promise<PendingEventsResult> {
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 500));
  const databaseUrl = opts.databaseUrl || process.env.HERMES_DATABASE_URL || '';
  const result = await withHermesEventClient(async (client) => {
    const selected = await client.query(
      `SELECT * FROM hermes_events
       WHERE task_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT $2`,
      [taskId, limit],
    );
    return selected.rows.map(normalizeStoredHermesEvent);
  }, databaseUrl);
  return result.ok ? { ok: true, events: result.value } : { ok: false, error: result.error };
}
