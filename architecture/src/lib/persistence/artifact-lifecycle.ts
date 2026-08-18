/**
 * Artifact lifecycle persistence: promote, expire, register, knowledge bridge.
 */

import { createHash, randomUUID } from 'crypto';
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

// ── Deterministic artifact identity (idempotent registration) ───

/** Internal signal for "the stable id maps to a different artifact identity". */
class ArtifactIdentityConflictError extends Error {
  constructor() {
    super('artifact_identity_conflict');
    this.name = 'ArtifactIdentityConflictError';
  }
}

type ArtifactIdentityInput = {
  projectSlug: string;
  jobId: string;
  jobType: string;
  artifactType: string;
  path: string;
  digest: string | null;
  /** Source role: patch_backup for backups, stage.role for advisor artifacts. */
  role: string;
};

/**
 * Bounded canonical identity key. Length-prefixed parts prevent ambiguity
 * between concatenated segments, and hashing bounds the key length regardless
 * of caller-supplied path/job strings. A null digest is encoded as the
 * literal 'null' so missing files hash deterministically.
 */
function canonicalArtifactIdentityKey(input: ArtifactIdentityInput): string {
  const part = (value: string): string => `${value.length}:${value}`;
  return [
    part(input.projectSlug),
    part(input.jobId),
    part(input.jobType),
    part(input.artifactType),
    part(input.role),
    part(input.path),
    part(input.digest ?? 'null'),
  ].join('|');
}

/** Stable artifact registry id derived solely from bounded canonical inputs. */
function artifactIdentityId(input: ArtifactIdentityInput): string {
  const key = canonicalArtifactIdentityKey(input);
  return `art_${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
}

/** Stable generated-event id derived from the artifact id (not randomness). */
function generatedEventId(artifactId: string): string {
  return `artevt_${createHash('sha256').update(`generated:${artifactId}`).digest('hex').slice(0, 32)}`;
}

/**
 * Public return boundary is deliberately bounded: raw driver errors may embed
 * connection strings, filesystem paths, or tokens. Callers only ever receive
 * stable codes.
 */
function boundedRegistrationError(error: unknown): string {
  if (error instanceof ArtifactIdentityConflictError) return 'artifact_identity_conflict';
  return 'artifact_registration_failed';
}

/**
 * Verify an existing row with our stable id actually carries the identity we
 * derived it from. Exact retries pass through; a tampered/conflicting row is
 * surfaced instead of being silently overwritten.
 */
async function assertArtifactIdentityUnchanged(
  client: any,
  artifactId: string,
  identity: ArtifactIdentityInput,
): Promise<void> {
  const found = await client.query(
    `SELECT project_slug, job_id, job_type, artifact_type, path, digest
       FROM artifact_registry WHERE id = $1`,
    [artifactId],
  );
  const row = found.rows[0];
  if (!row) return; // Nothing persisted under this id — treat as no-op.
  if (
    row.project_slug !== identity.projectSlug ||
    row.job_id !== identity.jobId ||
    row.job_type !== identity.jobType ||
    row.artifact_type !== identity.artifactType ||
    row.path !== identity.path ||
    (row.digest ?? null) !== (identity.digest ?? null)
  ) {
    throw new ArtifactIdentityConflictError();
  }
}

/** Count of newly inserted rows, tolerant of both pg (rowCount) and fake clients (rows). */
function insertedCountOf(result: any): number {
  return Number(result?.rowCount ?? result?.rows?.length ?? 0);
}

// ── Plan lifecycle ──────────────────────────────────────────────

function planMovementPaths(
  nousRoot: string,
  projectSlug: string,
  planPath: string,
): { source: string; destination: string } | null {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(projectSlug)) return null;
  const plansRoot = resolve(
    nousRoot,
    'projects',
    projectSlug,
    'nous-workspace',
    'plans',
  );
  const source = isAbsolute(planPath)
    ? resolve(planPath)
    : resolve(nousRoot, planPath);
  const rel = relative(plansRoot, source);
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.includes('/') || rel.includes('\\')) {
    return null;
  }
  return {
    source,
    destination: resolve(
      nousRoot,
      'projects',
      projectSlug,
      'nous-workspace',
      'achieved',
      rel,
    ),
  };
}

export function movePlanToAchieved(
  nousRoot: string,
  projectSlug: string,
  planPath: string,
):
  | { ok: true; status: 'moved' | 'already_moved'; destination: string }
  | { ok: false; error: string } {
  const paths = planMovementPaths(nousRoot, projectSlug, planPath);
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
  nousRoot: string,
  projectSlug: string,
  planPath: string,
): { ok: true } | { ok: false; error: string } {
  const paths = planMovementPaths(nousRoot, projectSlug, planPath);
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

export type ArtifactPointerInput = {
  projectSlug: string;
  pointer: string;
  digest: string;
  byteSize: number;
  artifactClass: string;
  freshness: 'current' | 'stale_risk';
};

function isCanonicalProjectPointer(pointer: string, projectSlug: string): boolean {
  if (pointer.length > 2048 || /[\x00-\x1f\x7f]/.test(pointer)) return false;
  const prefix = `nous://project/${projectSlug}/`;
  if (!pointer.startsWith(prefix)) return false;
  const match = /^(runtime|nous-workspace)\/([^?#]+)$/.exec(pointer.slice(prefix.length));
  if (!match) return false;
  try {
    const relativePath = decodeURIComponent(match[2]);
    if (
      !relativePath
      || relativePath.startsWith('/')
      || relativePath.startsWith('\\')
      || /[\x00-\x1f\x7f]/.test(relativePath)
      || relativePath.split(/[\\/]/).some((segment) => !segment || segment === '.' || segment === '..')
    ) return false;
    return encodeURIComponent(relativePath) === match[2];
  } catch {
    return false;
  }
}

function pointerMetadata(input: ArtifactPointerInput): Record<string, unknown> {
  return {
    artifactClass: input.artifactClass,
    freshness: input.freshness,
    boundedSummary: `${input.artifactClass}; freshness=${input.freshness}; bytes=${input.byteSize}`,
    trustLabel: 'inspected_pointer',
  };
}

export async function registerArtifactPointer(
  input: ArtifactPointerInput,
  poolOverride?: { connect(): Promise<any> },
): Promise<
  | { ok: true; artifactId: string; status: 'registered' | 'deduped' }
  | { ok: false; error: string }
> {
  if (
    !/^[A-Za-z0-9_-]{1,80}$/.test(input.projectSlug)
    || !isCanonicalProjectPointer(input.pointer, input.projectSlug)
    || !/^[0-9a-f]{64}$/.test(input.digest)
    || !Number.isSafeInteger(input.byteSize)
    || input.byteSize < 0
    || input.byteSize > 256 * 1024
    || !/^[a-z_]{1,40}$/.test(input.artifactClass)
  ) return { ok: false, error: 'invalid_artifact_pointer' };

  const pool = poolOverride ?? await getPool();
  if (!pool) return { ok: false, error: 'no_database_url' };
  const artifactId = `art_${createHash('sha256').update(`${input.projectSlug}\0${input.pointer}\0${input.digest}`).digest('hex').slice(0, 32)}`;
  let client: any = null;
  try {
    client = await (pool as any).connect();
    await client.query('BEGIN');
    const project = await client.query('SELECT id FROM projects WHERE slug = $1 LIMIT 1', [input.projectSlug]);
    const projectId = project.rows[0]?.id;
    if (!projectId) throw new Error('project_not_registered');
    const metadata = pointerMetadata(input);
    const inserted = await client.query(
      `INSERT INTO artifact_registry (
         id, project_id, project_slug, job_id, job_type, artifact_type,
         lifecycle_state, path, digest, size_bytes, retention_until, metadata
       ) VALUES ($1,$2,$3,$1,'lifecycle','canonical_pointer','promoted',$4,$5,$6,NULL,$7::jsonb)
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [artifactId, projectId, input.projectSlug, input.pointer, input.digest, input.byteSize, JSON.stringify(metadata)],
    );
    const persisted = await client.query(
      `SELECT project_slug, job_id, job_type, artifact_type, lifecycle_state,
              path, digest, size_bytes, retention_until, metadata
       FROM artifact_registry WHERE id = $1`,
      [artifactId],
    );
    const row = persisted.rows[0];
    const storedMetadata = typeof row?.metadata === 'string' ? JSON.parse(row.metadata) : row?.metadata;
    if (
      !row
      || row.project_slug !== input.projectSlug
      || row.job_id !== artifactId
      || row.job_type !== 'lifecycle'
      || row.artifact_type !== 'canonical_pointer'
      || row.lifecycle_state !== 'promoted'
      || row.path !== input.pointer
      || row.digest !== input.digest
      || Number(row.size_bytes) !== input.byteSize
      || row.retention_until !== null
      || storedMetadata?.artifactClass !== metadata.artifactClass
      || storedMetadata?.freshness !== metadata.freshness
      || storedMetadata?.boundedSummary !== metadata.boundedSummary
      || storedMetadata?.trustLabel !== metadata.trustLabel
      || Object.keys(storedMetadata ?? {}).length !== Object.keys(metadata).length
    ) throw new ArtifactIdentityConflictError();
    await client.query('COMMIT');
    return { ok: true, artifactId, status: insertedCountOf(inserted) ? 'registered' : 'deduped' };
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => undefined);
    return { ok: false, error: boundedRegistrationError(error) };
  } finally {
    if (client) client.release();
  }
}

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
    await client.query('BEGIN');
    const projectId = await resolveProjectId(client, projectSlug);
    let count = 0;
    for (const pr of patchResults) {
      if (!pr.applied || !pr.reason?.startsWith('backup:')) continue;
      const backupPath = pr.reason.slice('backup:'.length);
      const digest = computeFileDigest(backupPath);
      const sizeBytes = getFileSizeBytes(backupPath);
      const retentionUntil = computeRetentionUntil('patch_backup');
      const identity: ArtifactIdentityInput = {
        projectSlug,
        jobId,
        jobType: jobTable,
        artifactType: 'patch_backup',
        path: backupPath,
        digest,
        role: 'patch_backup',
      };
      const artifactId = artifactIdentityId(identity);

      await assertArtifactIdentityUnchanged(client, artifactId, identity);

      const inserted = await client.query(
        `INSERT INTO artifact_registry (id, project_id, project_slug, job_id, job_type, artifact_type, lifecycle_state, path, digest, size_bytes, retention_until, metadata)
         VALUES ($1, $2, $3, $4, $5, 'patch_backup', 'generated', $6, $7, $8, $9, $10::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [artifactId, projectId, projectSlug, jobId, jobTable, backupPath, digest, sizeBytes, retentionUntil, JSON.stringify({ source_file: pr.path, job_table: jobTable })],
      );
      if (insertedCountOf(inserted) === 0) continue; // Exact retry — registry row already present.

      await client.query(
        `INSERT INTO artifact_events (id, artifact_id, job_id, job_type, event_type, metadata) VALUES ($1, $2, $3, $4, 'generated', $5::jsonb)`,
        [generatedEventId(artifactId), artifactId, jobId, jobTable, JSON.stringify({ path: backupPath, source_file: pr.path, digest, size_bytes: sizeBytes })],
      );
      count++;
    }
    await client.query('COMMIT');
    if (count > 0) {
      console.info(`[executor-persistence] registered ${count} patch backups for job ${jobId}`);
    }
    return { ok: true, count };
  } catch (err) {
    try { await client?.query('ROLLBACK'); } catch { /* already ended */ }
    const bounded = boundedRegistrationError(err);
    console.error(`[executor-persistence] registerPatchBackups error: ${bounded}`);
    return { ok: false, error: bounded };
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
  nousRoot?: string,
  caseId?: string,
): Promise<PersistResult & { count?: number }> {
  const pool = await getPool();
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: any = null;
  try {
    client = await (pool as any).connect();
    await client.query('BEGIN');
    const projectId = await resolveProjectId(client, projectSlug);
    let count = 0;

    // Check if this advisor job also has an executor_jobs row (executor_pool stages)
    const executorJob = await client.query('SELECT id FROM executor_jobs WHERE id = $1', [advisorJobId]);
    const hasExecutorJob = Boolean(executorJob.rows[0]);

    // Normalize advisor artifacts to runtime/evidence/advisor/{jobId}/
    const slug = (projectSlug || 'nous').replace(/[^a-z0-9_-]/gi, '_');
    const advisorDir = nousRoot ? join(nousRoot, 'projects', slug, 'runtime', 'evidence', 'advisor', advisorJobId) : null;
    if (advisorDir && !existsSync(advisorDir)) mkdirSync(advisorDir, { recursive: true });

    for (const stage of stages) {
      if (!stage.artifactPath) continue;
      // Normalize: copy to advisor/{jobId}/{role}_{basename} if nousRoot provided.
      // Exact retry must not recopy or mutate an existing normalized file:
      // an existing destination is reused as-is (its digest drives identity).
      let normalizedPath = stage.artifactPath;
      if (advisorDir) {
        const destName = `${stage.role}_${basename(stage.artifactPath)}`;
        const destPath = join(advisorDir, destName);
        if (existsSync(destPath)) {
          normalizedPath = destPath;
        } else if (existsSync(stage.artifactPath)) {
          try {
            copyFileSync(stage.artifactPath, destPath);
            normalizedPath = destPath;
          } catch { /* non-blocking, keep original path */ }
        }
      }
      const digest = computeFileDigest(normalizedPath);
      const sizeBytes = getFileSizeBytes(normalizedPath);
      const retentionUntil = computeRetentionUntil('advisor');

      const jobType = hasExecutorJob ? 'executor_jobs' : 'advisor_jobs';
      const identity: ArtifactIdentityInput = {
        projectSlug,
        jobId: advisorJobId,
        jobType,
        artifactType: 'advisor',
        path: normalizedPath,
        digest,
        role: stage.role,
      };
      const artifactId = artifactIdentityId(identity);

      await assertArtifactIdentityUnchanged(client, artifactId, identity);

      const meta: Record<string, unknown> = { role: stage.role, advisor_job_id: advisorJobId };
      if (caseId) meta.case_id = caseId;
      const inserted = await client.query(
        `INSERT INTO artifact_registry (id, project_id, project_slug, job_id, job_type, artifact_type, lifecycle_state, path, digest, size_bytes, retention_until, metadata)
         VALUES ($1, $2, $3, $4, $5, 'advisor', 'generated', $6, $7, $8, $9, $10::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [artifactId, projectId, projectSlug, advisorJobId, jobType, normalizedPath, digest, sizeBytes, retentionUntil, JSON.stringify(meta)],
      );
      if (insertedCountOf(inserted) === 0) continue; // Exact retry — registry row already present.

      await client.query(
        `INSERT INTO artifact_events (id, artifact_id, job_id, job_type, event_type, metadata) VALUES ($1, $2, $3, $4, 'generated', $5::jsonb)`,
        [generatedEventId(artifactId), artifactId, advisorJobId, jobType, JSON.stringify({ path: normalizedPath, digest, size_bytes: sizeBytes, role: stage.role, case_id: caseId || null })],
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
        const backupDigest = computeFileDigest(backupPath);
        const backupSizeBytes = getFileSizeBytes(backupPath);
        const backupRetentionUntil = computeRetentionUntil('patch_backup');
        const identity: ArtifactIdentityInput = {
          projectSlug,
          jobId: advisorJobId,
          jobType: 'advisor_jobs',
          artifactType: 'patch_backup',
          path: backupPath,
          digest: backupDigest,
          role: stage.role,
        };
        const backupId = artifactIdentityId(identity);

        await assertArtifactIdentityUnchanged(client, backupId, identity);

        const inserted = await client.query(
          `INSERT INTO artifact_registry (id, project_id, project_slug, job_id, job_type, artifact_type, lifecycle_state, path, digest, size_bytes, retention_until, metadata)
           VALUES ($1, $2, $3, $4, 'advisor_jobs', 'patch_backup', 'generated', $5, $6, $7, $8, $9::jsonb)
           ON CONFLICT (id) DO NOTHING`,
          [backupId, projectId, projectSlug, advisorJobId, backupPath, backupDigest, backupSizeBytes, backupRetentionUntil, JSON.stringify({ source_file: p.path, role: stage.role, advisor_job_id: advisorJobId })],
        );
        if (insertedCountOf(inserted) === 0) continue; // Exact retry.

        await client.query(
          `INSERT INTO artifact_events (id, artifact_id, job_id, job_type, event_type, metadata) VALUES ($1, $2, $3, 'advisor_jobs', 'generated', $4::jsonb)`,
          [generatedEventId(backupId), backupId, advisorJobId, JSON.stringify({ path: backupPath, source_file: p.path, digest: backupDigest, size_bytes: backupSizeBytes })],
        );
        count++;
      }
    }

    await client.query('COMMIT');
    if (count > 0) {
      console.info(`[executor-persistence] registered ${count} advisor artifacts for job ${advisorJobId}`);
    }
    return { ok: true, count };
  } catch (err) {
    try { await client?.query('ROLLBACK'); } catch { /* already ended */ }
    const bounded = boundedRegistrationError(err);
    console.error(`[executor-persistence] registerAdvisorArtifacts error: ${bounded}`);
    return { ok: false, error: bounded };
  } finally {
    if (client) try { client.release(); } catch { /* */ }
  }
}

// ── Knowledge promotion ────────────────────────────────────────
//
// Canonical promotion for composer/case evidence is the neutral
// `promote_to_evidence` MCP path, which writes via
// storePromotedEvidenceKnowledge in lib/conversation/memory.ts using the
// real assistant_knowledge schema. There is intentionally NO HTTP
// artifact→assistant_knowledge bridge here anymore; the legacy one wrote
// phantom columns (source_artifact_id / lifecycle_state) that the real
// schema does not have.
