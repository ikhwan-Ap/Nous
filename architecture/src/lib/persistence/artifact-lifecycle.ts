/**
 * Artifact lifecycle persistence: promote, expire, register, knowledge bridge.
 */

import { randomUUID } from 'crypto';
import { basename, isAbsolute, join, relative, resolve } from 'path';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
} from 'fs';
import {
  getPool,
  withClient,
  resolveProjectId,
  computeFileDigest,
  getFileSizeBytes,
  computeRetentionUntil,
  type PersistResult,
} from './executor-persistence-internal.js';

// ── Plan lifecycle ──────────────────────────────────────────────

function planMovementPaths(
  hermesRoot: string,
  projectSlug: string,
  planPath: string,
): { source: string; destination: string } | null {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(projectSlug)) return null;
  const plansRoot = resolve(
    hermesRoot,
    'projects',
    projectSlug,
    'nous-workspace',
    'plans',
  );
  const source = isAbsolute(planPath)
    ? resolve(planPath)
    : resolve(hermesRoot, planPath);
  const rel = relative(plansRoot, source);
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.includes('/') || rel.includes('\\')) {
    return null;
  }
  return {
    source,
    destination: resolve(
      hermesRoot,
      'projects',
      projectSlug,
      'nous-workspace',
      'achieved',
      rel,
    ),
  };
}

export function movePlanToAchieved(
  hermesRoot: string,
  projectSlug: string,
  planPath: string,
):
  | { ok: true; status: 'moved' | 'already_moved'; destination: string }
  | { ok: false; error: string } {
  const paths = planMovementPaths(hermesRoot, projectSlug, planPath);
  if (!paths) return { ok: false, error: 'plan_path_outside_active_workspace' };
  if (!existsSync(paths.source)) {
    return existsSync(paths.destination)
      ? { ok: true, status: 'already_moved', destination: paths.destination }
      : { ok: false, error: 'active_plan_missing' };
  }
  if (existsSync(paths.destination)) {
    try {
      if (readFileSync(paths.source).equals(readFileSync(paths.destination))) {
        unlinkSync(paths.source);
        return { ok: true, status: 'already_moved', destination: paths.destination };
      }
    } catch {
      return { ok: false, error: 'achievement_destination_unreadable' };
    }
    return { ok: false, error: 'achievement_destination_conflict' };
  }
  mkdirSync(resolve(paths.destination, '..'), { recursive: true });
  try {
    renameSync(paths.source, paths.destination);
    return { ok: true, status: 'moved', destination: paths.destination };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function rollbackAchievedPlan(
  hermesRoot: string,
  projectSlug: string,
  planPath: string,
): { ok: true } | { ok: false; error: string } {
  const paths = planMovementPaths(hermesRoot, projectSlug, planPath);
  if (!paths) return { ok: false, error: 'plan_path_outside_active_workspace' };
  if (existsSync(paths.source)) return { ok: true };
  if (!existsSync(paths.destination)) {
    return { ok: false, error: 'achieved_plan_missing' };
  }
  mkdirSync(resolve(paths.source, '..'), { recursive: true });
  try {
    renameSync(paths.destination, paths.source);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// ── Artifact lifecycle ──────────────────────────────────────────

/**
 * Promote artifact from 'generated' → 'promoted'. Call when artifact is accepted to evidence/knowledge.
 */
export async function promoteArtifact(artifactId: string, jobId: string, metadata?: Record<string, unknown>): Promise<PersistResult> {
  return withClient(async (client) => {
    await client.query(
      `UPDATE artifact_registry SET lifecycle_state='promoted', updated_at=now() WHERE id=$1`,
      [artifactId],
    );
    await client.query(
      `INSERT INTO artifact_events (id, artifact_id, job_id, event_type, metadata) VALUES ($1, $2, $3, 'promoted', $4::jsonb)`,
      [`artevt_${randomUUID()}`, artifactId, jobId, JSON.stringify(metadata ?? {})],
    );
  });
}

/**
 * Expire artifact from 'generated'/'promoted' → 'expired'. Call when artifact is stale or cleaned up.
 */
export async function expireArtifact(artifactId: string, jobId: string, metadata?: Record<string, unknown>): Promise<PersistResult> {
  return withClient(async (client) => {
    await client.query(
      `UPDATE artifact_registry SET lifecycle_state='expired', updated_at=now() WHERE id=$1`,
      [artifactId],
    );
    await client.query(
      `INSERT INTO artifact_events (id, artifact_id, job_id, event_type, metadata) VALUES ($1, $2, $3, 'expired', $4::jsonb)`,
      [`artevt_${randomUUID()}`, artifactId, jobId, JSON.stringify(metadata ?? {})],
    );
  });
}

// ── Artifact registration helpers (Gap 1 + Gap 2) ────────────

/**
 * Register patch backup files into artifact_registry.
 * Called after applyWorkerPatches() succeeds — each PatchApplyResult with
 * `applied: true` has a `reason` field like `backup:/path/to/backup`.
 *
 * Now writes size_bytes + retention_until columns.
 * Returns count of registered backups.
 */
export async function registerPatchBackups(
  jobId: string,
  projectSlug: string,
  patchResults: Array<{ path: string; applied: boolean; reason?: string }>,
  jobTable: 'executor_jobs' | 'advisor_jobs' = 'executor_jobs',
): Promise<PersistResult & { count?: number }> {
  const pool = await getPool();
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: any = null;
  try {
    client = await (pool as any).connect();
    const projectId = await resolveProjectId(client, projectSlug);
    let count = 0;
    for (const pr of patchResults) {
      if (!pr.applied || !pr.reason?.startsWith('backup:')) continue;
      const backupPath = pr.reason.slice('backup:'.length);
      const artifactId = `art_${randomUUID()}`;
      const digest = computeFileDigest(backupPath);
      const sizeBytes = getFileSizeBytes(backupPath);
      const retentionUntil = computeRetentionUntil('patch_backup');
      await client.query(
        `INSERT INTO artifact_registry (id, project_id, project_slug, job_id, job_type, artifact_type, lifecycle_state, path, digest, size_bytes, retention_until, metadata)
         VALUES ($1, $2, $3, $4, $5, 'patch_backup', 'generated', $6, $7, $8, $9, $10::jsonb)`,
        [artifactId, projectId, projectSlug, jobId, jobTable, backupPath, digest, sizeBytes, retentionUntil, JSON.stringify({ source_file: pr.path, job_table: jobTable })],
      );
      await client.query(
        `INSERT INTO artifact_events (id, artifact_id, job_id, job_type, event_type, metadata) VALUES ($1, $2, $3, $4, 'generated', $5::jsonb)`,
        [`artevt_${randomUUID()}`, artifactId, jobId, jobTable, JSON.stringify({ path: backupPath, source_file: pr.path, digest, size_bytes: sizeBytes })],
      );
      count++;
    }
    if (count > 0) {
      console.info(`[executor-persistence] registered ${count} patch backups for job ${jobId}`);
    }
    return { ok: true, count };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[executor-persistence] registerPatchBackups error:', msg);
    return { ok: false, error: msg };
  } finally {
    if (client) try { client.release(); } catch { /* */ }
  }
}

/**
 * Register advisor stage artifacts into artifact_registry.
 * Each stage with a non-null artifactPath gets an 'advisor' type entry.
 * Now writes size_bytes + retention_until.
 */
export async function registerAdvisorArtifacts(
  advisorJobId: string,
  projectSlug: string,
  stages: Array<{ role: string; artifactPath: string | null; patchResults?: unknown[] }>,
  hermesRoot?: string,
  caseId?: string,
): Promise<PersistResult & { count?: number }> {
  const pool = await getPool();
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: any = null;
  try {
    client = await (pool as any).connect();
    const projectId = await resolveProjectId(client, projectSlug);
    let count = 0;

    // Check if this advisor job also has an executor_jobs row (executor_pool stages)
    const executorJob = await client.query('SELECT id FROM executor_jobs WHERE id = $1', [advisorJobId]);
    const hasExecutorJob = Boolean(executorJob.rows[0]);

    // Normalize advisor artifacts to runtime/evidence/advisor/{jobId}/
    const slug = (projectSlug || 'hermes').replace(/[^a-z0-9_-]/gi, '_');
    const advisorDir = hermesRoot ? join(hermesRoot, 'projects', slug, 'runtime', 'evidence', 'advisor', advisorJobId) : null;
    if (advisorDir && !existsSync(advisorDir)) mkdirSync(advisorDir, { recursive: true });

    for (const stage of stages) {
      if (!stage.artifactPath) continue;
      const artifactId = `art_${randomUUID()}`;
      // Normalize: copy to advisor/{jobId}/{role}_{basename} if hermesRoot provided
      let normalizedPath = stage.artifactPath;
      if (advisorDir) {
        const destName = `${stage.role}_${basename(stage.artifactPath)}`;
        const destPath = join(advisorDir, destName);
        try {
          if (existsSync(stage.artifactPath)) {
            copyFileSync(stage.artifactPath, destPath);
            normalizedPath = destPath;
          }
        } catch { /* non-blocking, keep original path */ }
      }
      const digest = computeFileDigest(normalizedPath);
      const sizeBytes = getFileSizeBytes(normalizedPath);
      const retentionUntil = computeRetentionUntil('advisor');

      const jobType = hasExecutorJob ? 'executor_jobs' : 'advisor_jobs';
      const meta: Record<string, unknown> = { role: stage.role, advisor_job_id: advisorJobId };
      if (caseId) meta.case_id = caseId;
      await client.query(
        `INSERT INTO artifact_registry (id, project_id, project_slug, job_id, job_type, artifact_type, lifecycle_state, path, digest, size_bytes, retention_until, metadata)
         VALUES ($1, $2, $3, $4, $9, 'advisor', 'generated', $5, $6, $7, $8, $10::jsonb)`,
        [artifactId, projectId, projectSlug, advisorJobId, normalizedPath, digest, sizeBytes, retentionUntil, jobType, JSON.stringify(meta)],
      );
      await client.query(
        `INSERT INTO artifact_events (id, artifact_id, job_id, job_type, event_type, metadata) VALUES ($1, $2, $3, $4, 'generated', $5::jsonb)`,
        [`artevt_${randomUUID()}`, artifactId, advisorJobId, jobType, JSON.stringify({ path: normalizedPath, digest, size_bytes: sizeBytes, role: stage.role, case_id: caseId || null })],
      );
      count++;
    }

    // Also register any patch backups from advisor stages
    for (const stage of stages) {
      if (!stage.patchResults || !Array.isArray(stage.patchResults)) continue;
      for (const pr of stage.patchResults) {
        if (!pr || typeof pr !== 'object') continue;
        const p = pr as { path?: string; applied?: boolean; reason?: string };
        if (!p.applied || !p.reason?.startsWith('backup:')) continue;
        const backupPath = p.reason.slice('backup:'.length);
        const backupId = `art_${randomUUID()}`;
        const backupDigest = computeFileDigest(backupPath);
        const backupSizeBytes = getFileSizeBytes(backupPath);
        const backupRetentionUntil = computeRetentionUntil('patch_backup');
        await client.query(
          `INSERT INTO artifact_registry (id, project_id, project_slug, job_id, job_type, artifact_type, lifecycle_state, path, digest, size_bytes, retention_until, metadata)
           VALUES ($1, $2, $3, $4, 'advisor_jobs', 'patch_backup', 'generated', $5, $6, $7, $8, $9::jsonb)`,
          [backupId, projectId, projectSlug, advisorJobId, backupPath, backupDigest, backupSizeBytes, backupRetentionUntil, JSON.stringify({ source_file: p.path, role: stage.role, advisor_job_id: advisorJobId })],
        );
        await client.query(
          `INSERT INTO artifact_events (id, artifact_id, job_id, job_type, event_type, metadata) VALUES ($1, $2, $3, 'advisor_jobs', 'generated', $4::jsonb)`,
          [`artevt_${randomUUID()}`, backupId, advisorJobId, JSON.stringify({ path: backupPath, source_file: p.path, digest: backupDigest, size_bytes: backupSizeBytes })],
        );
        count++;
      }
    }

    if (count > 0) {
      console.info(`[executor-persistence] registered ${count} advisor artifacts for job ${advisorJobId}`);
    }
    return { ok: true, count };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[executor-persistence] registerAdvisorArtifacts error:', msg);
    return { ok: false, error: msg };
  } finally {
    if (client) try { client.release(); } catch { /* */ }
  }
}

// ── Knowledge Bridge (Batch C) ─────────────────────────────────

/** Promote artifact → assistant_knowledge. Expiry + state gate. */
export async function promoteToKnowledge(
  artifactId: string,
  projectId: string,
): Promise<{ ok: boolean; knowledgeId?: string; reason?: string }> {
  const pool = await getPool();
  if (!pool) return { ok: false, reason: 'no_database_url' };
  let client: any = null;
  try {
    client = await (pool as any).connect();
    await client.query('BEGIN');

    // Gate: only 'promoted' artifacts may be promoted to knowledge
    const artRes = await client.query(
      `SELECT id, lifecycle_state, path, artifact_type FROM artifact_registry WHERE id = $1`,
      [artifactId],
    );
    if (!artRes.rows[0]) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'artifact_not_found' };
    }
    const art = artRes.rows[0];
    if (art.lifecycle_state === 'expired') {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'artifact_expired' };
    }

    // Upsert into assistant_knowledge
    const knowledgeId = `kn_${randomUUID()}`;
    await client.query(
      `INSERT INTO assistant_knowledge (id, project_id, source_artifact_id, content_path, source_type, confidence, lifecycle_state)
       VALUES ($1, $2, $3, $4, $5, 0.7, 'active')
       ON CONFLICT (source_artifact_id) DO UPDATE SET content_path = EXCLUDED.content_path, updated_at = now()`,
      [knowledgeId, projectId, artifactId, art.path, art.artifact_type],
    );

    // Update artifact state to 'promoted' if not already
    if (art.lifecycle_state !== 'promoted') {
      await client.query(
        `UPDATE artifact_registry SET lifecycle_state = 'promoted', updated_at = now() WHERE id = $1`,
        [artifactId],
      );
    }

    // Record event
    await client.query(
      `INSERT INTO artifact_events (id, artifact_id, event_type, metadata) VALUES ($1, $2, 'promoted', $3::jsonb)`,
      [`artevt_${randomUUID()}`, artifactId, JSON.stringify({ target: 'assistant_knowledge', knowledge_id: knowledgeId })],
    );

    await client.query('COMMIT');
    return { ok: true, knowledgeId };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[executor-persistence] promoteToKnowledge error:', msg);
    return { ok: false, reason: msg };
  } finally {
    if (client) try { client.release(); } catch { /* */ }
  }
}

/** Read-only gate — check if artifact can be promoted. */
export async function canPromoteToKnowledge(
  artifactId: string,
): Promise<{ promotable: boolean; reason?: string; state?: string; expiresAt?: string }> {
  const pool = await getPool();
  if (!pool) return { promotable: false, reason: 'no_database_url' };
  let client: any = null;
  try {
    client = await (pool as any).connect();
    const artRes = await client.query(
      `SELECT lifecycle_state, retention_until FROM artifact_registry WHERE id = $1`,
      [artifactId],
    );
    if (!artRes.rows[0]) return { promotable: false, reason: 'artifact_not_found' };
    const art = artRes.rows[0];
    if (art.retention_until && new Date(art.retention_until) < new Date()) {
      return { promotable: false, reason: 'artifact_expired', state: art.lifecycle_state, expiresAt: art.retention_until };
    }
    const promotable = ['verified', 'active', 'unverified', 'generated', 'promoted'];
    if (!promotable.includes(art.lifecycle_state)) {
      return { promotable: false, reason: `state_${art.lifecycle_state}_not_promotable`, state: art.lifecycle_state };
    }
    return { promotable: true, state: art.lifecycle_state, expiresAt: art.retention_until };
  } catch (err) {
    return { promotable: false, reason: err instanceof Error ? err.message : String(err) };
  } finally {
    if (client) try { client.release(); } catch { /* */ }
  }
}
