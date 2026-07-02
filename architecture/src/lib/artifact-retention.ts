/**
 * Artifact retention: batch expire, cleanup, retention policy.
 * Includes CLI-facing expireStaleArtifacts + expireOrphanedPatchBackups.
 */

import * as fs from 'fs';
import { randomUUID } from 'crypto';
import {
  getPool,
  withClient,
  computeRetentionUntil,
  type PersistResult,
} from './executor-persistence-internal.js';

// ── Batch expiry (retention_until-based) ─────────────────────

/**
 * Batch expire artifacts past their retention date.
 * Updates lifecycle_state from 'generated'/'promoted' → 'expired'.
 */
export async function batchExpireArtifacts(): Promise<PersistResult & { expiredCount?: number }> {
  return withClient(async (client) => {
    const { rows } = await client.query(
      `SELECT id, job_id FROM artifact_registry
       WHERE lifecycle_state IN ('generated', 'promoted')
         AND retention_until IS NOT NULL
         AND retention_until < now()`,
    );
    let count = 0;
    for (const row of rows) {
      await client.query(
        `UPDATE artifact_registry SET lifecycle_state='expired', updated_at=now() WHERE id=$1`,
        [row.id],
      );
      await client.query(
        `INSERT INTO artifact_events (id, artifact_id, job_id, event_type, metadata) VALUES ($1, $2, $3, 'expired', $4::jsonb)`,
        [`artevt_${randomUUID()}`, row.id, row.job_id, JSON.stringify({ reason: 'retention_expired', expired_at: new Date().toISOString() })],
      );
      count++;
    }
    if (count > 0) {
      console.info(`[executor-persistence] batch expired ${count} artifacts`);
    }
    return { ok: true, expiredCount: count };
  });
}

// ── Purge archived ───────────────────────────────────────────

/**
 * Delete archived artifacts older than N days from disk and DB.
 */
export async function purgeArchivedArtifacts(olderThanDays: number = 30): Promise<PersistResult & { purgedCount?: number }> {
  return withClient(async (client) => {
    const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000);
    const { rows } = await client.query(
      `SELECT id FROM artifact_registry
       WHERE lifecycle_state = 'archived'
         AND created_at < $1`,
      [cutoff],
    );
    let count = 0;
    for (const row of rows) {
      await client.query(`DELETE FROM artifact_events WHERE artifact_id = $1`, [row.id]);
      await client.query(`DELETE FROM artifact_registry WHERE id = $1`, [row.id]);
      count++;
    }
    if (count > 0) {
      console.info(`[executor-persistence] purged ${count} archived artifacts`);
    }
    return { ok: true, purgedCount: count };
  });
}

// ── Retention backfill ───────────────────────────────────────

export async function backfillRetention(artifactType: string): Promise<PersistResult & { updatedCount?: number }> {
  const retentionUntil = computeRetentionUntil(artifactType);
  return withClient(async (client) => {
    const result = await client.query(
      `UPDATE artifact_registry
       SET retention_until = $1, updated_at = now()
       WHERE artifact_type = $2 AND retention_until IS NULL`,
      [retentionUntil, artifactType],
    );
    const count = result.rowCount ?? 0;
    if (count > 0) {
      console.info(`[executor-persistence] backfilled retention for ${count} ${artifactType} artifacts`);
    }
    return { ok: true, updatedCount: count };
  });
}

// ── CLI-facing: expire stale artifacts ───────────────────────

export interface ExpireStaleArtifactsOptions {
  retentionDays: number;
  deleteFiles: boolean;
  artifactTypes: string[];
}

export async function expireStaleArtifacts(
  opts: ExpireStaleArtifactsOptions,
): Promise<PersistResult & { expired?: number; deleted?: number }> {
  const pool = await getPool();
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: any = null;
  try {
    client = await (pool as any).connect();
    const typePlaceholders = opts.artifactTypes.map((_, i) => `$${i + 1}`).join(', ');
    const { rows } = await client.query(
      `SELECT id, path, size_bytes FROM artifact_registry
       WHERE lifecycle_state = 'generated'
         AND artifact_type IN (${typePlaceholders})
         AND (
           (retention_until IS NOT NULL AND retention_until < now())
           OR (retention_until IS NULL AND created_at < now() - make_interval(days => $${opts.artifactTypes.length + 1}))
         )`,
      [...opts.artifactTypes, opts.retentionDays],
    );
    let expired = 0;
    let deleted = 0;
    for (const row of rows) {
      await client.query(
        `UPDATE artifact_registry SET lifecycle_state='expired', updated_at=now() WHERE id=$1`,
        [row.id],
      );
      await client.query(
        `INSERT INTO artifact_events (id, artifact_id, event_type, metadata) VALUES ($1, $2, 'expired', $3::jsonb)`,
        [`artevt_${randomUUID()}`, row.id, JSON.stringify({ reason: 'retention_stale', expired_at: new Date().toISOString() })],
      );
      expired++;
      if (opts.deleteFiles && row.path) {
        try {
          fs.unlinkSync(row.path);
          deleted++;
        } catch { /* file already gone */ }
      }
    }
    if (expired > 0) {
      console.info(`[executor-persistence] expireStaleArtifacts: ${expired} expired, ${deleted} deleted`);
    }
    return { ok: true, expired, deleted };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[executor-persistence] expireStaleArtifacts error:', msg);
    return { ok: false, error: msg };
  } finally {
    if (client) try { client.release(); } catch { /* */ }
  }
}

// ── CLI-facing: expire orphaned patch backups ────────────────

export interface ExpireOrphanedPatchBackupsOptions {
  retentionDays: number;
  deleteFiles: boolean;
}

export async function expireOrphanedPatchBackups(
  opts: ExpireOrphanedPatchBackupsOptions,
): Promise<PersistResult & { expired?: number; deleted?: number }> {
  const pool = await getPool();
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: any = null;
  try {
    client = await (pool as any).connect();
    const { rows } = await client.query(
      `SELECT a.id, a.path FROM artifact_registry a
       JOIN executor_jobs j ON j.id = a.job_id AND a.job_type = 'executor_jobs'
       WHERE a.artifact_type = 'patch_backup'
         AND a.lifecycle_state = 'generated'
         AND j.status IN ('finished', 'failed')
         AND j.finished_at < now() - make_interval(days => $1)
       UNION ALL
       SELECT a.id, a.path FROM artifact_registry a
       JOIN advisor_jobs adv ON adv.id = a.job_id AND a.job_type = 'advisor_jobs'
       WHERE a.artifact_type = 'patch_backup'
         AND a.lifecycle_state = 'generated'
         AND adv.status IN ('finished', 'failed')
         AND adv.finished_at < now() - make_interval(days => $1)`,
      [opts.retentionDays],
    );
    let expired = 0;
    let deleted = 0;
    for (const row of rows) {
      await client.query(
        `UPDATE artifact_registry SET lifecycle_state='expired', updated_at=now() WHERE id=$1`,
        [row.id],
      );
      await client.query(
        `INSERT INTO artifact_events (id, artifact_id, event_type, metadata) VALUES ($1, $2, 'expired', $3::jsonb)`,
        [`artevt_${randomUUID()}`, row.id, JSON.stringify({ reason: 'orphan_expired', expired_at: new Date().toISOString() })],
      );
      expired++;
      if (opts.deleteFiles && row.path) {
        try {
          fs.unlinkSync(row.path);
          deleted++;
        } catch { /* already gone */ }
      }
    }
    if (expired > 0) {
      console.info(`[executor-persistence] expireOrphanedPatchBackups: ${expired} expired, ${deleted} deleted`);
    }
    return { ok: true, expired, deleted };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[executor-persistence] expireOrphanedPatchBackups error:', msg);
    return { ok: false, error: msg };
  } finally {
    if (client) try { client.release(); } catch { /* */ }
  }
}