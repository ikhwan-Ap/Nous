import pg from 'pg';
import { execFileSync } from 'child_process';
import { randomBytes } from 'crypto';
import { existsSync } from 'fs';
import { join } from 'path';

const { Pool } = pg;

let sharedPool: pg.Pool | null = null;
let sharedPoolUrl: string | null = null;

function getPool(databaseUrl: string): pg.Pool {
  if (sharedPool && sharedPoolUrl === databaseUrl) return sharedPool;
  if (sharedPool) sharedPool.end().catch(() => undefined);
  sharedPool = new Pool({ connectionString: databaseUrl, max: 4, idleTimeoutMillis: 30_000 });
  sharedPoolUrl = databaseUrl;
  return sharedPool;
}

export async function closeWorkspaceStatePool(): Promise<void> {
  const pool = sharedPool;
  sharedPool = null;
  sharedPoolUrl = null;
  if (pool) await pool.end();
}

export async function withClient<T>(databaseUrl: string, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const pool = getPool(databaseUrl);
  const client = await pool.connect();
  try { return await fn(client); } finally { client.release(); }
}

// ========================================
// Types
// ========================================
export type EventSource = 'openwebui' | 'n8n' | 'cli' | 'unknown';

export interface WorkspaceState {
  sessionId: string;
  sessionToken: string;
  projectId: string | null;
  activeProject: string;
  activeRepoRoot: string;
  activeBranch: string;
  repoMapVersion: string;
  lastRepoScan: string;
  recentTouchedFiles: string[];
  activeFile: string | null;
  eventSource: EventSource;
}

export interface SessionInit {
  source: EventSource;
  projectSlug?: string;
  userId?: string;
  databaseUrl: string;
  nousRoot: string;
}

// ========================================
// Internal: resolve project to repo root
// ========================================
function resolveRepoRoot(nousRoot: string, projectSlug: string): string {
  const candidate = join(nousRoot, 'projects', projectSlug);
  if (existsSync(candidate)) return candidate;
  const parent = join(nousRoot, '..', projectSlug);
  if (existsSync(parent)) return parent;
  return nousRoot;
}

function gitBranch(repoRoot: string): string {
  try {
    const out = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.trim() || 'unknown';
  } catch (err) {
    if (process.env.NOUS_DEBUG) console.warn('Nous workspace gitBranch failed', repoRoot, err instanceof Error ? err.message : String(err));
    return 'unknown';
  }
}

function gitTouchedFiles(repoRoot: string, max = 20): string[] {
  try {
    const out = execFileSync('git', ['status', '--porcelain=v1'], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out
      .split('\n')
      .filter((line) => line.length > 3)
      .map((line) => line.slice(3).trim())
      .filter((p) => p.length > 0)
      .slice(0, max);
  } catch (err) {
    if (process.env.NOUS_DEBUG) console.warn('Nous workspace gitTouchedFiles failed', repoRoot, err instanceof Error ? err.message : String(err));
    return [];
  }
}

export function generateSessionToken(source: EventSource, userId?: string): string {
  const ts = Date.now().toString(36);
  const rand = randomBytes(16).toString('hex');
  const uid = userId ? `-${userId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64)}` : '';
  return `${source}${uid}-${ts}-${rand}`;
}

// ========================================
// CRUD Operations
// ========================================

export async function initWorkspaceSession(init: SessionInit): Promise<WorkspaceState> {
  const { databaseUrl, source, projectSlug, userId, nousRoot } = init;
  if (!projectSlug) throw new Error('projectSlug is required');
  const token = generateSessionToken(source, userId);
  const repoRoot = resolveRepoRoot(nousRoot, projectSlug);
  const branch = gitBranch(repoRoot);
  const touched = gitTouchedFiles(repoRoot);
  const scanTime = new Date().toISOString();
  const mapVersion = `${projectSlug}@${branch}@${scanTime}`;

  return withClient(databaseUrl, async (client) => {
    // Get or create project
    let projectRes = await client.query<{ id: string }>(
      'SELECT id FROM projects WHERE slug = $1',
      [projectSlug]
    );
    let projectId: string | null = null;
    if (projectRes.rows.length > 0) {
      projectId = projectRes.rows[0].id;
    }

    const res = await client.query<WorkspaceState & { id: string }>(
      `INSERT INTO workspace_sessions
       (project_id, session_token, active_repo_root, active_branch, repo_map_version, last_repo_scan, recent_touched_files, active_file, event_source, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() + interval '24 hours')
       RETURNING id as "sessionId", project_id as "projectId", session_token as "sessionToken",
                 active_repo_root as "activeRepoRoot", active_branch as "activeBranch",
                 repo_map_version as "repoMapVersion", last_repo_scan as "lastRepoScan",
                 recent_touched_files as "recentTouchedFiles", active_file as "activeFile",
                 event_source as "eventSource"`,
      [projectId, token, repoRoot, branch, mapVersion, scanTime, touched, touched[0] || null, source]
    );

    const row = res.rows[0];
    return {
      sessionId: row.sessionId,
      sessionToken: token,
      projectId: row.projectId,
      activeProject: projectSlug,
      activeRepoRoot: row.activeRepoRoot,
      activeBranch: row.activeBranch,
      repoMapVersion: row.repoMapVersion,
      lastRepoScan: row.lastRepoScan,
      recentTouchedFiles: row.recentTouchedFiles || [],
      activeFile: row.activeFile,
      eventSource: row.eventSource as EventSource,
    };
  });
}

export async function getWorkspaceSession(sessionToken: string, databaseUrl: string): Promise<WorkspaceState | null> {
  return withClient(databaseUrl, async (client) => {
    const res = await client.query<WorkspaceState & { session_token: string; project_slug: string }>(
      `SELECT s.id as "sessionId", s.session_token as "sessionToken", s.project_id as "projectId", p.slug as "projectSlug",
              s.active_repo_root as "activeRepoRoot", s.active_branch as "activeBranch",
              s.repo_map_version as "repoMapVersion", s.last_repo_scan as "lastRepoScan",
              s.recent_touched_files as "recentTouchedFiles", s.active_file as "activeFile",
              s.event_source as "eventSource"
       FROM workspace_sessions s
       LEFT JOIN projects p ON p.id = s.project_id
       WHERE s.session_token = $1 AND s.expires_at > now()`,
      [sessionToken]
    );
    if (res.rows.length === 0) return null;
    const row = res.rows[0];
    return {
      sessionId: row.sessionId,
      sessionToken: row.sessionToken,
      projectId: row.projectId,
      activeProject: (row as any).projectSlug || 'unknown',
      activeRepoRoot: row.activeRepoRoot,
      activeBranch: row.activeBranch,
      repoMapVersion: row.repoMapVersion,
      lastRepoScan: row.lastRepoScan,
      recentTouchedFiles: row.recentTouchedFiles || [],
      activeFile: row.activeFile,
      eventSource: row.eventSource as EventSource,
    };
  });
}

export async function switchProject(sessionToken: string, projectSlug: string, databaseUrl: string, nousRoot: string): Promise<WorkspaceState> {
  const repoRoot = resolveRepoRoot(nousRoot, projectSlug);
  const branch = gitBranch(repoRoot);
  const touched = gitTouchedFiles(repoRoot);
  const scanTime = new Date().toISOString();
  const mapVersion = `${projectSlug}@${branch}@${scanTime}`;

  return withClient(databaseUrl, async (client) => {
    let projectRes = await client.query<{ id: string }>(
      'SELECT id FROM projects WHERE slug = $1',
      [projectSlug]
    );
    let projectId: string | null = null;
    if (projectRes.rows.length > 0) {
      projectId = projectRes.rows[0].id;
    }

    await client.query(
      `UPDATE workspace_sessions
       SET project_id = $1, active_repo_root = $2, active_branch = $3, repo_map_version = $4,
           last_repo_scan = $5, recent_touched_files = $6, active_file = $7, updated_at = now(), expires_at = now() + interval '24 hours'
       WHERE session_token = $8`,
      [projectId, repoRoot, branch, mapVersion, scanTime, touched, touched[0] || null, sessionToken]
    );

    return getWorkspaceSession(sessionToken, databaseUrl) as Promise<WorkspaceState>;
  });
}

export async function updateSessionActivity(sessionToken: string, patch: Partial<Pick<WorkspaceState, 'activeFile' | 'recentTouchedFiles'>>, databaseUrl: string): Promise<WorkspaceState | null> {
  return withClient(databaseUrl, async (client) => {
    const sets: string[] = [];
    const vals: (string | string[] | null)[] = [];
    let idx = 1;

    if (patch.activeFile !== undefined) {
      sets.push(`active_file = $${idx++}`);
      vals.push(patch.activeFile);
    }
    if (patch.recentTouchedFiles !== undefined) {
      sets.push(`recent_touched_files = $${idx++}`);
      vals.push(patch.recentTouchedFiles);
    }
    if (sets.length === 0) return getWorkspaceSession(sessionToken, databaseUrl);

    sets.push(`updated_at = now()`);
    vals.push(sessionToken);

    await client.query(
      `UPDATE workspace_sessions SET ${sets.join(', ')} WHERE session_token = $${idx}`,
      vals
    );

    return getWorkspaceSession(sessionToken, databaseUrl);
  });
}

export async function scanRepo(sessionToken: string, databaseUrl: string, nousRoot: string): Promise<{ mapVersion: string; touchedFiles: string[]; branch: string }> {
  const session = await getWorkspaceSession(sessionToken, databaseUrl);
  if (!session) throw new Error('Session not found');

  const repoRoot = session.activeRepoRoot || resolveRepoRoot(nousRoot, session.activeProject);
  const branch = gitBranch(repoRoot);
  const touched = gitTouchedFiles(repoRoot);
  const scanTime = new Date().toISOString();
  const mapVersion = `${session.activeProject}@${branch}@${scanTime}`;

  await withClient(databaseUrl, async (client) => {
    await client.query(
      `UPDATE workspace_sessions
       SET active_branch = $1, repo_map_version = $2, last_repo_scan = $3, recent_touched_files = $4, active_file = $5, updated_at = now()
       WHERE session_token = $6`,
      [branch, mapVersion, scanTime, touched, touched[0] || null, sessionToken]
    );
  });

  return { mapVersion, touchedFiles: touched, branch };
}

export async function expireSessions(databaseUrl: string, olderThanHours = 24): Promise<number> {
  return withClient(databaseUrl, async (client) => {
    const res = await client.query(
      "DELETE FROM workspace_sessions WHERE expires_at < now() - ($1::int * interval '1 hour')",
      [olderThanHours]
    );
    return res.rowCount || 0;
  });
}

export async function listActiveSessions(databaseUrl: string, projectSlug?: string): Promise<Array<{ sessionToken: string; activeProject: string; eventSource: EventSource; expiresAt: string }>> {
  return withClient(databaseUrl, async (client) => {
    const query = projectSlug
      ? `SELECT s.session_token, p.slug as "activeProject", s.event_source as "eventSource", s.expires_at as "expiresAt"
         FROM workspace_sessions s
         JOIN projects p ON p.id = s.project_id
         WHERE s.expires_at > now() AND p.slug = $1`
      : `SELECT s.session_token, p.slug as "activeProject", s.event_source as "eventSource", s.expires_at as "expiresAt"
         FROM workspace_sessions s
         JOIN projects p ON p.id = s.project_id
         WHERE s.expires_at > now()`;
    const params = projectSlug ? [projectSlug] : [];
    const res = await client.query(query, params);
    return res.rows.map((r) => ({
      sessionToken: r.session_token,
      activeProject: r.activeProject,
      eventSource: r.eventSource as EventSource,
      expiresAt: r.expiresAt,
    }));
  });
}
