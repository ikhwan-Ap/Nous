/**
 * Shared internals for executor-persistence module family.
 * Pool management, DB helpers, file helpers, and exported types.
 * NOT part of the public API — consumed by domain split modules only.
 */

import { randomUUID, createHash } from 'crypto';
import { existsSync, readFileSync, statSync } from 'fs';

export type ExecutorJobStatus = 'queued' | 'running' | 'finished' | 'failed';
export type ArtifactLifecycleState = 'generated' | 'promoted' | 'expired' | 'archived';
export type ArtifactEventType = 'generated' | 'promoted' | 'expired' | 'archived' | 'reviewed';

export type PersistResult = { ok: true } | { ok: false; error: string };

export type PersistedExecutorJobSummary = {
  id: string;
  status: string;
  projectSlug: string;
  taskPreview: string;
  pmApproved: boolean;
  approvalScope: string | null;
  artifactCount: number;
  workerJudgeVerdict: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
};

export type PersistedExecutorJobDetail = PersistedExecutorJobSummary & {
  task: string;
  allowedFiles: string[];
  workerJudge: unknown;
  result: unknown;
  artifacts: Array<{
    id: string;
    artifactType: string;
    lifecycleState: string;
    path: string;
    digest: string | null;
    sizeBytes: number | null;
    retentionUntil: string | null;
    createdAt: string;
  }>;
};

export type ArtifactListItem = {
  id: string;
  artifactType: string;
  lifecycleState: string;
  path: string;
  digest: string | null;
  sizeBytes: number | null;
  projectSlug: string;
  jobId: string | null;
  jobType: string | null;
  metadata: Record<string, unknown>;
  retentionUntil: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ArtifactDetail = ArtifactListItem & {
  /** API-compatible stable nulls: no `url`/`promoted_at` column exists. */
  url: string | null;
  sourceCommit: string | null;
  sourceBranch: string | null;
  generatedBy: string | null;
  promotedAt: string | null;
  events: Array<{
    id: string;
    eventType: string;
    fromState: string | null;
    toState: string | null;
    actor: string | null;
    reason: string | null;
    metadata: Record<string, unknown>;
    createdAt: string;
  }>;
};

type Pool = { connect(): Promise<any>; end(): Promise<void> };
let _pool: Pool | null = null;
let _poolPromise: Promise<Pool | null> | null = null;

export async function getPool(): Promise<Pool | null> {
  if (_testPool !== undefined) return _testPool;
  const databaseUrl = process.env.HERMES_DATABASE_URL || '';
  if (!databaseUrl) return null;
  if (_pool) return _pool;
  if (_poolPromise) return _poolPromise;
  _poolPromise = import('pg').then(({ Pool }) => {
    _pool = new Pool({ connectionString: databaseUrl, max: 2, idleTimeoutMillis: 30_000 }) as unknown as Pool;
    return _pool;
  }).catch((err) => {
    console.error('[executor-persistence] pg import failed:', err);
    _poolPromise = null;
    return null;
  });
  return _poolPromise;
}

/**
 * Test-only pool seam. When set (even to null), getPool() short-circuits
 * without touching HERMES_DATABASE_URL or importing pg. Not part of the
 * public persistence API — imported directly from this internal module.
 */
let _testPool: Pool | null | undefined;
export function __setPoolForTesting(pool: Pool | null | undefined): void {
  _testPool = pool;
  _pool = null;
  _poolPromise = null;
}

export async function withClient<T>(fn: (client: any) => Promise<T>): Promise<PersistResult> {
  const pool = await getPool();
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: any = null;
  try {
    client = await (pool as any).connect();
    await fn(client);
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[executor-persistence] DB error:', msg);
    return { ok: false, error: msg };
  } finally {
    if (client) try { client.release(); } catch { /* */ }
  }
}

export async function resolveProjectId(client: any, projectSlug: string): Promise<string | null> {
  const found = await client.query(
    'SELECT id FROM projects WHERE slug = $1 LIMIT 1',
    [projectSlug],
  );
  if (found.rows[0]?.id) return found.rows[0].id;
  const created = await client.query(
    'INSERT INTO projects (slug, name, type, lifecycle_stage) VALUES ($1, $1, $2, $3) RETURNING id',
    [projectSlug, 'hermes_v2', 'runtime_assistant'],
  );
  return created.rows[0]?.id ?? null;
}

export function computeFileDigest(filePath: string): string | null {
  try {
    if (!existsSync(filePath)) return null;
    const content = readFileSync(filePath, 'utf8');
    return createHash('sha256').update(content).digest('hex');
  } catch {
    return null;
  }
}

export function getFileSizeBytes(filePath: string): number | null {
  try {
    if (!existsSync(filePath)) return null;
    const stat = statSync(filePath);
    return stat.size;
  } catch {
    return null;
  }
}

export function toIso(value: unknown): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

export function extractJudgeVerdict(workerJudge: unknown): string | null {
  if (!workerJudge || typeof workerJudge !== 'object') return null;
  return (workerJudge as Record<string, unknown>)?.verdict as string ?? null;
}

export function computeRetentionUntil(artifactType: string): string {
  const days = artifactType === 'patch_backup' ? 7 : 14;
  const retentionDate = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return retentionDate.toISOString();
}

export async function closePool(): Promise<void> {
  if (_pool) {
    try { await _pool.end(); } catch { /* */ }
    _pool = null;
    _poolPromise = null;
  }
}