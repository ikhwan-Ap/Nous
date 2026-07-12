import pg from 'pg';
import { existsSync, mkdirSync, writeFileSync, rmSync, readdirSync, statSync as fsStatSync } from 'fs';
import { join, resolve } from 'path';
import { stripSensitiveQueryParams } from './url-policy.js';
import { browserError } from './errors.js';
import type { BrowserEvidencePaths, BrowserSelection, BrowserSelectionInput } from './types.js';

const { Pool } = pg;

type PoolLike = { connect(): Promise<any>; end?(): Promise<void> };

let sharedPool: PoolLike | null = null;
let sharedPoolUrl: string | null = null;

export const BROWSER_SELECTIONS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS browser_selections (
  id SERIAL PRIMARY KEY,
  selector TEXT NOT NULL,
  text_content TEXT,
  outer_html TEXT,
  bounding_rect JSONB,
  page_url TEXT,
  page_title TEXT,
  viewport JSONB,
  source_file_candidates JSONB DEFAULT '[]',
  evidence_paths JSONB DEFAULT '{}',
  task_id UUID,
  job_id VARCHAR(120),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  consumed_by VARCHAR(100)
);
CREATE INDEX IF NOT EXISTS idx_browser_selections_unconsumed
  ON browser_selections (created_at DESC)
  WHERE consumed_by IS NULL;
CREATE INDEX IF NOT EXISTS idx_browser_selections_task
  ON browser_selections (task_id, created_at DESC)
  WHERE task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_browser_selections_job
  ON browser_selections (job_id, created_at DESC)
  WHERE job_id IS NOT NULL;
`;

function getPool(databaseUrl = process.env.HERMES_DATABASE_URL || ''): PoolLike | null {
  if (!databaseUrl) return null;
  if (sharedPool && sharedPoolUrl === databaseUrl) return sharedPool;
  if (sharedPool?.end) sharedPool.end().catch(() => undefined);
  sharedPool = new Pool({ connectionString: databaseUrl, max: 4, idleTimeoutMillis: 30_000 }) as unknown as PoolLike;
  sharedPoolUrl = databaseUrl;
  return sharedPool;
}

export async function closeBrowserSelectionPool(): Promise<void> {
  const pool = sharedPool;
  sharedPool = null;
  sharedPoolUrl = null;
  if (pool?.end) await pool.end();
}

export async function ensureBrowserSelectionsTable(databaseUrl = process.env.HERMES_DATABASE_URL || ''): Promise<{ ok: true } | { ok: false; error: string }> {
  const pool = getPool(databaseUrl);
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: any = null;
  try {
    client = await pool.connect();
    await client.query(BROWSER_SELECTIONS_SCHEMA_SQL);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    client?.release?.();
  }
}

export function normalizeSelectionRow(row: Record<string, unknown>): BrowserSelection {
  return {
    id: String(row.id),
    selector: String(row.selector),
    textContent: (row.text_content as string) ?? null,
    outerHtml: (row.outer_html as string) ?? null,
    boundingRect: (row.bounding_rect as Record<string, unknown>) ?? null,
    pageUrl: (row.page_url as string) ?? null,
    pageTitle: (row.page_title as string) ?? null,
    viewport: (row.viewport as Record<string, unknown>) ?? null,
    sourceFileCandidates: Array.isArray(row.source_file_candidates) ? row.source_file_candidates : [],
    evidencePaths: (row.evidence_paths as BrowserEvidencePaths) ?? {},
    taskId: row.task_id ? String(row.task_id) : null,
    jobId: row.job_id ? String(row.job_id) : null,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    consumedBy: (row.consumed_by as string) ?? null,
  };
}

export async function insertSelection(
  input: BrowserSelectionInput,
  databaseUrl = process.env.HERMES_DATABASE_URL || '',
): Promise<{ ok: true; selection: BrowserSelection } | { ok: false; error: ReturnType<typeof browserError> }> {
  const pool = getPool(databaseUrl);
  if (!pool) return { ok: false, error: browserError('BROWSER_DB_UNAVAILABLE', 'HERMES_DATABASE_URL not set', 'insertSelection') };
  let client: any = null;
  try {
    client = await pool.connect();
    const result = await client.query(
      `INSERT INTO browser_selections
        (selector, text_content, outer_html, bounding_rect, page_url, page_title, viewport,
         source_file_candidates, evidence_paths, task_id, job_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING *`,
      [
        input.selector,
        input.textContent?.slice(0, 2000) ?? null,
        input.outerHtml?.slice(0, 2000) ?? null,
        JSON.stringify(input.boundingRect ?? {}),
        stripSensitiveQueryParams(input.pageUrl),
        input.pageTitle ?? null,
        JSON.stringify(input.viewport ?? {}),
        JSON.stringify(input.sourceFileCandidates ?? []),
        JSON.stringify(input.evidencePaths ?? {}),
        input.taskId ?? null,
        input.jobId ?? null,
      ],
    );
    if (!result.rows?.[0]) return { ok: false, error: browserError('BROWSER_SELECTION_STORE_FAILED', 'No row returned from INSERT', 'insertSelection') };
    return { ok: true, selection: normalizeSelectionRow(result.rows[0]) };
  } catch (err) {
    return { ok: false, error: browserError('BROWSER_SELECTION_STORE_FAILED', err instanceof Error ? err.message : String(err), 'insertSelection') };
  } finally {
    client?.release?.();
  }
}

export async function updateSelectionEvidence(
  id: string,
  evidencePaths: BrowserEvidencePaths,
  databaseUrl = process.env.HERMES_DATABASE_URL || '',
): Promise<{ ok: true; selection: BrowserSelection } | { ok: false; error: ReturnType<typeof browserError> }> {
  const pool = getPool(databaseUrl);
  if (!pool) return { ok: false, error: browserError('BROWSER_DB_UNAVAILABLE', 'HERMES_DATABASE_URL not set', 'updateSelectionEvidence') };
  let client: any = null;
  try {
    client = await pool.connect();
    const result = await client.query(
      `UPDATE browser_selections SET evidence_paths = $2 WHERE id = $1 RETURNING *`,
      [id, JSON.stringify(evidencePaths)],
    );
    if (!result.rows?.[0]) return { ok: false, error: browserError('BROWSER_SELECTION_NOT_FOUND', `Selection ${id} not found`, 'updateSelectionEvidence') };
    return { ok: true, selection: normalizeSelectionRow(result.rows[0]) };
  } catch (err) {
    return { ok: false, error: browserError('BROWSER_SELECTION_STORE_FAILED', err instanceof Error ? err.message : String(err), 'updateSelectionEvidence') };
  } finally {
    client?.release?.();
  }
}

export async function getLatestUnconsumedSelection(
  consumerSession: string,
  databaseUrl = process.env.HERMES_DATABASE_URL || '',
): Promise<{ ok: true; selection: BrowserSelection | null } | { ok: false; error: ReturnType<typeof browserError> }> {
  const pool = getPool(databaseUrl);
  if (!pool) return { ok: false, error: browserError('BROWSER_DB_UNAVAILABLE', 'HERMES_DATABASE_URL not set', 'getLatestUnconsumedSelection') };
  let client: any = null;
  try {
    client = await pool.connect();
    const result = await client.query(
      `UPDATE browser_selections
       SET consumed_by = $1
       WHERE id = (
         SELECT id FROM browser_selections
         WHERE consumed_by IS NULL
         ORDER BY created_at DESC
         LIMIT 1
         FOR UPDATE SKIP LOCKED
       )
       RETURNING *`,
      [consumerSession],
    );
    return { ok: true, selection: result.rows?.[0] ? normalizeSelectionRow(result.rows[0]) : null };
  } catch (err) {
    return { ok: false, error: browserError('BROWSER_SELECTION_STORE_FAILED', err instanceof Error ? err.message : String(err), 'getLatestUnconsumedSelection') };
  } finally {
    client?.release?.();
  }
}

export async function getLatestSelection(
  databaseUrl = process.env.HERMES_DATABASE_URL || '',
): Promise<{ ok: true; selection: BrowserSelection | null } | { ok: false; error: ReturnType<typeof browserError> }> {
  const pool = getPool(databaseUrl);
  if (!pool) return { ok: false, error: browserError('BROWSER_DB_UNAVAILABLE', 'HERMES_DATABASE_URL not set', 'getLatestSelection') };
  let client: any = null;
  try {
    client = await pool.connect();
    const result = await client.query(`SELECT * FROM browser_selections ORDER BY created_at DESC LIMIT 1`);
    return { ok: true, selection: result.rows?.[0] ? normalizeSelectionRow(result.rows[0]) : null };
  } catch (err) {
    return { ok: false, error: browserError('BROWSER_SELECTION_STORE_FAILED', err instanceof Error ? err.message : String(err), 'getLatestSelection') };
  } finally {
    client?.release?.();
  }
}

export async function getSelectionById(
  id: string,
  databaseUrl = process.env.HERMES_DATABASE_URL || '',
): Promise<{ ok: true; selection: BrowserSelection | null } | { ok: false; error: ReturnType<typeof browserError> }> {
  const pool = getPool(databaseUrl);
  if (!pool) return { ok: false, error: browserError('BROWSER_DB_UNAVAILABLE', 'HERMES_DATABASE_URL not set', 'getSelectionById') };
  let client: any = null;
  try {
    client = await pool.connect();
    const result = await client.query(`SELECT * FROM browser_selections WHERE id = $1`, [id]);
    return { ok: true, selection: result.rows?.[0] ? normalizeSelectionRow(result.rows[0]) : null };
  } catch (err) {
    return { ok: false, error: browserError('BROWSER_SELECTION_STORE_FAILED', err instanceof Error ? err.message : String(err), 'getSelectionById') };
  } finally {
    client?.release?.();
  }
}

export async function attachSelectionToTask(
  id: string,
  taskId: string,
  databaseUrl = process.env.HERMES_DATABASE_URL || '',
): Promise<{ ok: true; selection: BrowserSelection } | { ok: false; error: ReturnType<typeof browserError> }> {
  const pool = getPool(databaseUrl);
  if (!pool) return { ok: false, error: browserError('BROWSER_DB_UNAVAILABLE', 'HERMES_DATABASE_URL not set', 'attachSelectionToTask') };
  let client: any = null;
  try {
    client = await pool.connect();
    const result = await client.query(`UPDATE browser_selections SET task_id = $2 WHERE id = $1 RETURNING *`, [id, taskId]);
    if (!result.rows?.[0]) return { ok: false, error: browserError('BROWSER_SELECTION_NOT_FOUND', `Selection ${id} not found`, 'attachSelectionToTask') };
    return { ok: true, selection: normalizeSelectionRow(result.rows[0]) };
  } catch (err) {
    return { ok: false, error: browserError('BROWSER_SELECTION_STORE_FAILED', err instanceof Error ? err.message : String(err), 'attachSelectionToTask') };
  } finally {
    client?.release?.();
  }
}

export async function getSelectionsByTask(
  taskId: string,
  databaseUrl = process.env.HERMES_DATABASE_URL || '',
): Promise<{ ok: true; selections: BrowserSelection[] } | { ok: false; error: ReturnType<typeof browserError> }> {
  const pool = getPool(databaseUrl);
  if (!pool) return { ok: false, error: browserError('BROWSER_DB_UNAVAILABLE', 'HERMES_DATABASE_URL not set', 'getSelectionsByTask') };
  let client: any = null;
  try {
    client = await pool.connect();
    const result = await client.query(`SELECT * FROM browser_selections WHERE task_id = $1 ORDER BY created_at DESC`, [taskId]);
    return { ok: true, selections: (result.rows ?? []).map(normalizeSelectionRow) };
  } catch (err) {
    return { ok: false, error: browserError('BROWSER_SELECTION_STORE_FAILED', err instanceof Error ? err.message : String(err), 'getSelectionsByTask') };
  } finally {
    client?.release?.();
  }
}

export async function getSelectionsByJob(
  jobId: string,
  databaseUrl = process.env.HERMES_DATABASE_URL || '',
): Promise<{ ok: true; selections: BrowserSelection[] } | { ok: false; error: ReturnType<typeof browserError> }> {
  const pool = getPool(databaseUrl);
  if (!pool) return { ok: false, error: browserError('BROWSER_DB_UNAVAILABLE', 'HERMES_DATABASE_URL not set', 'getSelectionsByJob') };
  let client: any = null;
  try {
    client = await pool.connect();
    const result = await client.query(`SELECT * FROM browser_selections WHERE job_id = $1 ORDER BY created_at DESC`, [jobId]);
    return { ok: true, selections: (result.rows ?? []).map(normalizeSelectionRow) };
  } catch (err) {
    return { ok: false, error: browserError('BROWSER_SELECTION_STORE_FAILED', err instanceof Error ? err.message : String(err), 'getSelectionsByJob') };
  } finally {
    client?.release?.();
  }
}

export async function cleanupOldSelections(
  hermesRoot: string,
  projectSlug: string,
  maxAgeDays = 7,
  databaseUrl = process.env.HERMES_DATABASE_URL || '',
): Promise<{ ok: true; deleted: number } | { ok: false; error: string }> {
  const pool = getPool(databaseUrl);
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: any = null;
  try {
    client = await pool.connect();
    const result = await client.query(
      `DELETE FROM browser_selections WHERE created_at < NOW() - INTERVAL '1 day' * $1 RETURNING id`,
      [maxAgeDays],
    );
    const deletedIds: string[] = (result.rows ?? []).map((r: any) => String(r.id));
    const evidenceDir = resolve(hermesRoot, 'projects', projectSlug, 'runtime', 'evidence', 'browser');
    for (const id of deletedIds) {
      const dir = join(evidenceDir, id);
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
    // Also clean orphan evidence dirs older than maxAgeDays
    if (existsSync(evidenceDir)) {
      const now = Date.now();
      const maxAgeMs = maxAgeDays * 86400000;
      for (const entry of readdirSync(evidenceDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const dirPath = join(evidenceDir, entry.name);
        try {
          const { mtimeMs } = fsStatSync(dirPath);
          if (now - mtimeMs > maxAgeMs) rmSync(dirPath, { recursive: true, force: true });
        } catch { /* skip */ }
      }
    }
    return { ok: true, deleted: deletedIds.length };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    client?.release?.();
  }
}

export function writeEvidenceFile(
  hermesRoot: string,
  projectSlug: string,
  selectionId: string,
  filename: string,
  data: Buffer | string,
): string {
  const safeId = selectionId.replace(/[^a-zA-Z0-9_-]/g, '');
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '');
  if (!safeId || !safeName || safeId.includes('..') || safeName.includes('..')) {
    throw new Error('Invalid selectionId or filename');
  }
  const dir = resolve(hermesRoot, 'projects', projectSlug, 'runtime', 'evidence', 'browser', safeId);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const filePath = join(dir, safeName);
  writeFileSync(filePath, data);
  return filePath;
}
