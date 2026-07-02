import pg from 'pg';

const { Pool } = pg;

export type AlertSeverity = 'low' | 'medium' | 'high' | 'critical';
export type AlertStatus = 'open' | 'acknowledged' | 'resolved' | 'dismissed';

export interface AlertRow {
  id: string;
  project_id: string | null;
  source: string;
  event_type: string | null;
  severity: AlertSeverity;
  status: AlertStatus;
  summary: string;
  detail: string | null;
  payload: unknown;
  correlation_id: string | null;
  acknowledged_at: string | null;
  acknowledged_by: string | null;
  resolved_at: string | null;
  dismissed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ListAlertsOptions {
  severity?: string;
  status?: string;
  projectSlug?: string;
  limit: number;
}

export interface CreateAlertInput {
  source: string;
  eventType?: string;
  severity: AlertSeverity;
  summary: string;
  detail?: string;
  payload?: unknown;
  projectSlug?: string;
  correlationId?: string;
}

let pool: pg.Pool | null = null;
let poolUrl = '';

function getPool(databaseUrl: string): pg.Pool {
  if (!databaseUrl) throw new Error('HERMES_DATABASE_URL is required');
  if (pool && poolUrl === databaseUrl) return pool;
  if (pool) pool.end().catch(() => undefined);
  pool = new Pool({ connectionString: databaseUrl, max: 4, idleTimeoutMillis: 30_000 });
  poolUrl = databaseUrl;
  return pool;
}

export async function closeAlertsPool(): Promise<void> {
  const current = pool;
  pool = null;
  poolUrl = '';
  if (current) await current.end().catch(() => undefined);
}

const ALERT_COLUMNS = `id, project_id, source, event_type, severity, status, summary, detail, payload,
  correlation_id, acknowledged_at, acknowledged_by, resolved_at, dismissed_at, created_at, updated_at`;

export async function listAlerts(dbUrl: string, opts: ListAlertsOptions): Promise<AlertRow[]> {
  const conditions: string[] = [];
  const values: unknown[] = [];
  const nextParam = (v: unknown): string => { values.push(v); return `$${values.length}`; };

  if (opts.severity) {
    const sev = opts.severity.split(',').map((s) => s.trim()).filter(Boolean) as AlertSeverity[];
    if (sev.length) conditions.push(`severity = ANY(${nextParam(sev)})`);
  }
  if (opts.status) {
    const st = opts.status.split(',').map((s) => s.trim()).filter(Boolean) as AlertStatus[];
    if (st.length) conditions.push(`status = ANY(${nextParam(st)})`);
  } else {
    conditions.push(`status = ANY(${nextParam(['open', 'acknowledged'])})`);
  }
  if (opts.projectSlug) {
    conditions.push(`project_id = (SELECT id FROM projects WHERE slug = ${nextParam(opts.projectSlug)})`);
  }

  const limit = Math.max(1, Math.min(opts.limit || 50, 200));
  const sql = `
    SELECT ${ALERT_COLUMNS}
    FROM alerts
    ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
    ORDER BY created_at DESC
    LIMIT ${nextParam(limit)}
  `;
  const { rows } = await getPool(dbUrl).query(sql, values);
  return rows as AlertRow[];
}

export async function createAlert(dbUrl: string, input: CreateAlertInput): Promise<AlertRow> {
  const client = await getPool(dbUrl).connect();
  try {
    let projectId: string | null = null;
    if (input.projectSlug) {
      const r = await client.query('SELECT id FROM projects WHERE slug = $1', [input.projectSlug]);
      projectId = r.rows[0]?.id ?? null;
    }
    const { rows } = await client.query(
      `INSERT INTO alerts (project_id, source, event_type, severity, summary, detail, payload, correlation_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING ${ALERT_COLUMNS}`,
      [
        projectId,
        input.source,
        input.eventType ?? null,
        input.severity,
        input.summary,
        input.detail ?? null,
        JSON.stringify(input.payload ?? {}),
        input.correlationId ?? null,
      ],
    );
    return rows[0] as AlertRow;
  } finally {
    client.release();
  }
}

export async function acknowledgeAlertById(dbUrl: string, id: string, by: string): Promise<AlertRow | null> {
  const { rows } = await getPool(dbUrl).query(
    `UPDATE alerts
     SET status = 'acknowledged',
         acknowledged_at = COALESCE(acknowledged_at, now()),
         acknowledged_by = COALESCE(acknowledged_by, $2),
         updated_at = now()
     WHERE id = $1 AND status = 'open'
     RETURNING ${ALERT_COLUMNS}`,
    [id, by],
  );
  return (rows[0] as AlertRow) ?? null;
}

export interface AcknowledgeAllOptions {
  by: string;
  fromStatus?: string;
  projectId?: string | null;
}

export async function acknowledgeAlertsBulk(dbUrl: string, opts: AcknowledgeAllOptions): Promise<number> {
  const conditions: string[] = ["status = 'open'"];
  const values: unknown[] = [opts.by];
  if (opts.fromStatus) {
    // explicit status filter (used when dashboard wants only specific source rows)
    conditions[0] = `status = $${values.length + 1}`;
    values.push(opts.fromStatus);
  }
  if (opts.projectId) {
    values.push(opts.projectId);
    conditions.push(`project_id = $${values.length}`);
  }
  const { rowCount } = await getPool(dbUrl).query(
    `UPDATE alerts
     SET status = 'acknowledged',
         acknowledged_at = now(),
         acknowledged_by = $1,
         updated_at = now()
     WHERE ${conditions.join(' AND ')}`,
    values,
  );
  return Number(rowCount || 0);
}
