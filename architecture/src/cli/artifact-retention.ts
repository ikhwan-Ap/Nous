#!/usr/bin/env npx tsx
/**
 * Artifact retention script — Gap 4 (Phase 5)
 * 
 * Run as cron/scheduled task to expire stale artifacts and delete payload files.
 * 
 * Usage:
 *   npx tsx architecture/scripts/hermes/artifact-retention.ts [--dry-run] [--days 14] [--types executor,advisor]
 * 
 * Options:
 *   --dry-run      Report what would be cleaned without actually doing it
 *   --days N       Retention period in days (default: 14)
 *   --types A,B,C  Comma-separated artifact types (default: executor,advisor,patch_backup)
 *   --delete       Delete filesystem payloads (default: false, only mark DB state)
 *   --orphans      Also clean orphaned patch backups for finished jobs (default: true)
 *   --orphan-days  Retention for orphaned backups (default: 7)
 */

import 'dotenv/config';

async function main() {
  const args = process.argv.slice(2);

  const dryRun = args.includes('--dry-run');
  const deleteFiles = args.includes('--delete');
  const skipOrphans = args.includes('--no-orphans');

  const daysIdx = args.indexOf('--days');
  const retentionDays = daysIdx >= 0 ? parseInt(args[daysIdx + 1] || '14', 10) : 14;

  const typesIdx = args.indexOf('--types');
  const artifactTypes = typesIdx >= 0
    ? (args[typesIdx + 1] || '').split(',').map(s => s.trim()).filter(Boolean)
    : ['executor', 'advisor', 'patch_backup'];

  const orphanDaysIdx = args.indexOf('--orphan-days');
  const orphanDays = orphanDaysIdx >= 0 ? parseInt(args[orphanDaysIdx + 1] || '7', 10) : 7;

  console.log('=== Hermes Artifact Retention ===');
  console.log(`Mode: ${dryRun ? 'DRY RUN' : 'LIVE'}`);
  console.log(`Retention: ${retentionDays} days`);
  console.log(`Types: ${artifactTypes.join(', ')}`);
  console.log(`Delete files: ${deleteFiles}`);
  console.log(`Orphans: ${!skipOrphans}`);
  console.log('');

  const databaseUrl = process.env.HERMES_DATABASE_URL;
  if (!databaseUrl) {
    console.error('ERROR: HERMES_DATABASE_URL not set.');
    process.exit(1);
  }

  // Dynamic import — only load persistence module now
  const {
    expireStaleArtifacts,
    expireOrphanedPatchBackups,
  } = await import('../lib/persistence/executor-persistence.js');

  if (dryRun) {
    // Dry run: query only, no mutations
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: databaseUrl, max: 1, idleTimeoutMillis: 10_000 });
    const client = await pool.connect();
    try {
      const typePlaceholders = artifactTypes.map((_, i) => `$${i + 1}`).join(', ');

      // Stale artifacts count — prefer retention_until, fallback to created_at + days
      const stale = await client.query(
        `SELECT COUNT(*) AS cnt, COALESCE(SUM(size_bytes), 0) AS total_bytes
         FROM artifact_registry
         WHERE lifecycle_state = 'generated'
           AND artifact_type IN (${typePlaceholders})
           AND (
             (retention_until IS NOT NULL AND retention_until < now())
             OR (retention_until IS NULL AND created_at < now() - make_interval(days => $${artifactTypes.length + 1}))
           )`,
        [...artifactTypes, retentionDays],
      );
      const staleCount = parseInt(stale.rows[0]?.cnt || '0', 10);
      const totalBytes = parseInt(stale.rows[0]?.total_bytes || '0', 10);

      console.log(`Stale artifacts: ${staleCount} (~${(totalBytes / 1024).toFixed(1)} KB total payload)`);

      if (!skipOrphans) {
        // UNION ALL: executor_jobs + advisor_jobs orphaned patch backups
        const orphaned = await client.query(
          `SELECT COUNT(*) AS cnt FROM (
             SELECT a.id FROM artifact_registry a
             JOIN executor_jobs j ON j.id = a.job_id AND a.job_type = 'executor_jobs'
             WHERE a.artifact_type = 'patch_backup'
               AND a.lifecycle_state = 'generated'
               AND j.status IN ('finished', 'failed')
               AND j.finished_at < now() - make_interval(days => $1)
             UNION ALL
             SELECT a.id FROM artifact_registry a
             JOIN advisor_jobs adv ON adv.id = a.job_id AND a.job_type = 'advisor_jobs'
             WHERE a.artifact_type = 'patch_backup'
               AND a.lifecycle_state = 'generated'
               AND adv.status IN ('finished', 'failed')
               AND adv.finished_at < now() - make_interval(days => $1)
           ) sub`,
          [orphanDays],
        );
        console.log(`Orphaned patch backups: ${orphaned.rows[0]?.cnt || 0}`);
      }

      console.log('\nDry run complete. No changes made.');
      console.log('Run without --dry-run --delete to execute cleanup.');
    } finally {
      client.release();
      await pool.end();
    }
    return;
  }

  // LIVE mode
  console.log('Expiring stale artifacts...');
  const staleResult = await expireStaleArtifacts({
    retentionDays,
    deleteFiles,
    artifactTypes,
  });

  if (!staleResult.ok) {
    console.error(`Stale expiry failed: ${staleResult.error}`);
  } else {
    console.log(`Expired: ${staleResult.expired}, Deleted: ${staleResult.deleted}`);
  }

  if (!skipOrphans) {
    console.log('Cleaning orphaned patch backups...');
    const orphanResult = await expireOrphanedPatchBackups({
      retentionDays: orphanDays,
      deleteFiles,
    });

    if (!orphanResult.ok) {
      console.error(`Orphan cleanup failed: ${orphanResult.error}`);
    } else {
      console.log(`Orphans expired: ${orphanResult.expired}, Deleted: ${orphanResult.deleted}`);
    }
  }

  // Close pool
  const { closeExecutorPersistencePool } = await import('../lib/persistence/executor-persistence.js');
  await closeExecutorPersistencePool();

  console.log('\nRetention run complete.');
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});