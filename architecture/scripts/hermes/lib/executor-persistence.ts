import pg from 'pg';
import { randomUUID } from 'crypto';

const { Pool } = pg;

let pool: pg.Pool | null = null;
let poolUrl: string | null = null;
let schemaReady = false;

function getPool(databaseUrl: string): pg.Pool {
  if (pool && poolUrl === databaseUrl) return pool;
  if (pool) pool.end().catch(() => undefined);
  pool = new Pool({ connectionString: databaseUrl, max: 2, idleTimeoutMillis: 30_000 });
  poolUrl = databaseUrl;
  schemaReady = false;
  return pool;
}

async function projectId(client: pg.PoolClient, slug: string): Promise<string> {
  const found = await client.query<{ id: string }>('SELECT id FROM projects WHERE slug = $1 LIMIT 1', [slug]);
  if (found.rows[0]?.id) return found.rows[0].id;
  const created = await client.query<{ id: string }>('INSERT INTO projects (slug, name, type, lifecycle_stage) VALUES ($1, $1, $2, $3) RETURNING id', [slug, 'hermes_v2', 'runtime_assistant']);
  if (!created.rows[0]?.id) throw new Error('Failed to insert project ' + slug);
  return created.rows[0].id;
}

async function ensureSchema(client: pg.PoolClient): Promise<void> {
  if (schemaReady) return;
  await client.query(`
    CREATE TABLE IF NOT EXISTS executor_jobs (
      id text PRIMARY KEY,
      project_id uuid REFERENCES projects(id) ON DELETE SET NULL,
      project_slug text NOT NULL,
      task text NOT NULL DEFAULT '',
      status text NOT NULL,
      pm_approved boolean NOT NULL DEFAULT false,
      approval_scope text,
      allowed_files jsonb NOT NULL DEFAULT '[]'::jsonb,
      worker_judge jsonb NOT NULL DEFAULT '{}'::jsonb,
      result jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      finished_at timestamptz
    )
  `);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_executor_jobs_project_updated ON executor_jobs(project_slug, updated_at DESC)`);
  await client.query(`
    CREATE TABLE IF NOT EXISTS artifact_registry (
      id text PRIMARY KEY,
      project_id uuid REFERENCES projects(id) ON DELETE SET NULL,
      project_slug text NOT NULL,
      job_id text REFERENCES executor_jobs(id) ON DELETE CASCADE,
      artifact_type text NOT NULL,
      lifecycle_state text NOT NULL DEFAULT 'generated',
      path text NOT NULL,
      digest text,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_artifact_registry_job ON artifact_registry(job_id, created_at DESC)`);
  await client.query(`
    CREATE TABLE IF NOT EXISTS artifact_events (
      id text PRIMARY KEY,
      artifact_id text REFERENCES artifact_registry(id) ON DELETE CASCADE,
      job_id text REFERENCES executor_jobs(id) ON DELETE CASCADE,
      event_type text NOT NULL,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  schemaReady = true;
}

export async function persistExecutorPoolRun(input: {
  databaseUrl: string;
  jobId: string;
  projectSlug: string;
  task: string;
  pmApproved: boolean;
  approvalScope?: string;
  allowedFiles: string[];
  result: { status: string; artifacts?: string[]; workerJudge?: unknown; judge?: unknown } & Record<string, unknown>;
}): Promise<{ persisted: boolean; reason?: string }> {
  if (!input.databaseUrl) return { persisted: false, reason: 'database_url_missing' };
  try {
    const client = await getPool(input.databaseUrl).connect();
    try {
      await ensureSchema(client);
      const pid = await projectId(client, input.projectSlug);
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO executor_jobs (id, project_id, project_slug, task, status, pm_approved, approval_scope, allowed_files, worker_judge, result, finished_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::jsonb, now())
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, worker_judge = EXCLUDED.worker_judge, result = EXCLUDED.result, updated_at = now(), finished_at = now()`,
        [input.jobId, pid, input.projectSlug, input.task.slice(0, 4000), input.result.status, input.pmApproved, input.approvalScope ?? null, JSON.stringify(input.allowedFiles), JSON.stringify(input.result.workerJudge ?? input.result.judge ?? {}), JSON.stringify(input.result)],
      );
      for (const path of input.result.artifacts ?? []) {
        const artifactId = `art_${randomUUID()}`;
        await client.query(
          `INSERT INTO artifact_registry (id, project_id, project_slug, job_id, artifact_type, lifecycle_state, path, metadata)
           VALUES ($1, $2, $3, $4, $5, 'generated', $6, $7::jsonb)`,
          [artifactId, pid, input.projectSlug, input.jobId, 'executor', path, JSON.stringify({ source: 'executor_pool' })],
        );
        await client.query(
          `INSERT INTO artifact_events (id, artifact_id, job_id, event_type, metadata) VALUES ($1, $2, $3, 'generated', $4::jsonb)`,
          [`artevt_${randomUUID()}`, artifactId, input.jobId, JSON.stringify({ path })],
        );
      }
      await client.query('COMMIT');
      return { persisted: true };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return { persisted: false, reason: err instanceof Error ? err.message : String(err) };
    } finally {
      client.release();
    }
  } catch (err) {
    return { persisted: false, reason: err instanceof Error ? err.message : String(err) };
  }
}
