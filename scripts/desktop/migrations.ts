// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
/**
 * Idempotent migration runner and project bootstrap for the Nous desktop supervisor.
 *
 * Extracted from scripts/nous-desktop.ts (PR-M1).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { verifyAppliedSchema, type AppliedSchemaResult } from '../acceptance/applied-schema.js';
import { orderMigrations } from '../acceptance/run-acceptance.js';
import { isValidProjectSlug, resolveProjectSlug } from '../project-bootstrap.js';
import { DEFAULTS } from '../../architecture/src/lib/core/runtime-config.js';
import { NOUS_EVENTS_SCHEMA_SQL } from '../../architecture/src/lib/events/index.js';
import { ensureProject } from '../../architecture/src/lib/persistence/project-ensure.js';
import type { DesktopLogger } from './logger.js';

const { Client } = pg;

export const MIGRATIONS_TABLE = 'nous_schema_migrations';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIGRATIONS_LOCK_KEY = 'nous:desktop-migrations:v1';

// ── Idempotent Migration Runner ─────────────────────────────────────────

export type MigrationQueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
};

export type DesktopMigrationsResult = {
  total: number;
  applied: string[];
  skipped: number;
  files: string[];
  schema: AppliedSchemaResult;
};

export function planPendingMigrations(
  orderedFiles: readonly string[],
  appliedFilenames: ReadonlySet<string>,
): string[] {
  return orderedFiles.filter((file) => !appliedFilenames.has(file));
}

export async function runDesktopMigrations(opts: {
  databaseUrl: string;
  repoRoot?: string;
  migrationsDir?: string;
  baseSchemaSqlPath?: string;
  client?: MigrationQueryClient;
  log?: DesktopLogger;
}): Promise<DesktopMigrationsResult> {
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const migrationsDir = opts.migrationsDir ?? join(repoRoot, 'architecture', 'db', 'migrations');
  const baseSchemaSqlPath = opts.baseSchemaSqlPath ?? join(repoRoot, 'architecture', 'db', 'schema.sql');

  if (!existsSync(migrationsDir)) {
    throw new Error(`migrations directory not found: ${migrationsDir}`);
  }
  const orderedFiles = orderMigrations(
    readdirSync(migrationsDir).filter((file) => file.endsWith('.sql')),
  );
  if (orderedFiles.length === 0) {
    throw new Error(`no .sql migration files found in ${migrationsDir}`);
  }

  let ownClient: pg.Client | null = null;
  let client: MigrationQueryClient;
  if (opts.client) {
    client = opts.client;
  } else {
    ownClient = new Client({ connectionString: opts.databaseUrl });
    await ownClient.connect();
    client = ownClient;
  }

  let lockHeld = false;
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [MIGRATIONS_LOCK_KEY]);
    lockHeld = true;

    await client.query(`
      CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
        filename TEXT PRIMARY KEY,
        sha256 TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const appliedRows = await client.query(
      `SELECT filename, sha256 FROM ${MIGRATIONS_TABLE} ORDER BY filename ASC`,
    );
    const appliedSet = new Set<string>(
      appliedRows.rows.map((row) => String(row.filename)),
    );
    const pending = planPendingMigrations(orderedFiles, appliedSet);

    if (pending.length > 0) {
      const projectsCheck = await client.query(
        "SELECT to_regclass('public.projects') IS NOT NULL AS present",
      );
      if (!projectsCheck.rows[0]?.present) {
        if (!existsSync(baseSchemaSqlPath)) {
          throw new Error(`base schema file missing: ${baseSchemaSqlPath}`);
        }
        opts.log?.info('migrate', 'applying base schema (architecture/db/schema.sql)');
        await client.query('BEGIN');
        try {
          await client.query(readFileSync(baseSchemaSqlPath, 'utf8'));
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw new Error(`base schema failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      await client.query('BEGIN');
      try {
        await client.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw new Error(`uuid-ossp extension bootstrap failed: ${err instanceof Error ? err.message : String(err)}`);
      }

      // Guard NOUS_EVENTS_SCHEMA_SQL: it runs `ALTER TABLE nous_events ALTER COLUMN
      // task_id TYPE TEXT`, which PostgreSQL rejects once migration #48 has created
      // the `lifecycle_events` view referencing `nous_events`.
      const eventsCheck = await client.query(
        "SELECT to_regclass('public.nous_events') IS NOT NULL AS events_present, to_regclass('public.lifecycle_events') IS NOT NULL AS view_present",
      );
      const eventsPresent = Boolean(eventsCheck.rows[0]?.events_present);
      const viewPresent = Boolean(eventsCheck.rows[0]?.view_present);
      if (!eventsPresent && !viewPresent) {
        await client.query('BEGIN');
        try {
          await client.query(NOUS_EVENTS_SCHEMA_SQL);
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw new Error(`nous_events bootstrap failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    const applied: string[] = [];
    for (const file of pending) {
      const sql = readFileSync(join(migrationsDir, file), 'utf8');
      const digest = createHash('sha256').update(sql, 'utf8').digest('hex');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          `INSERT INTO ${MIGRATIONS_TABLE} (filename, sha256) VALUES ($1, $2)`,
          [file, digest],
        );
        await client.query('COMMIT');
        applied.push(file);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw new Error(
          `migration ${file} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const schema = await verifyAppliedSchema(client);
    if (!schema.ok) {
      const missing = [...schema.missingTables, ...schema.missingColumns].join(', ');
      throw new Error(`applied-schema verification failed; missing: ${missing}`);
    }

    const skipped = orderedFiles.length - applied.length;
    opts.log?.info(
      'migrate',
      `applied ${applied.length}/${orderedFiles.length} migrations (${skipped} already applied); schema verified`,
    );
    return {
      total: orderedFiles.length,
      applied,
      skipped,
      files: orderedFiles,
      schema,
    };
  } finally {
    if (lockHeld) {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [MIGRATIONS_LOCK_KEY]).catch(() => undefined);
    }
    if (ownClient) {
      await ownClient.end().catch(() => undefined);
    }
  }
}

// ── Project Bootstrap (reusing scripts/project-bootstrap.ts) ────────────

export function resolveDesktopProjectSlug(
  projectArg: string | undefined,
  env: Readonly<NodeJS.ProcessEnv>,
): string {
  if (projectArg !== undefined) {
    const resolved = resolveProjectSlug([projectArg], {});
    if (!resolved) {
      throw new Error(`invalid project slug: ${JSON.stringify(projectArg)}`);
    }
    return resolved;
  }
  if (env.NOUS_PROJECT_SLUG !== undefined) {
    const resolved = resolveProjectSlug([], env as Record<string, string | undefined>);
    if (!resolved) {
      throw new Error(`invalid NOUS_PROJECT_SLUG: ${JSON.stringify(env.NOUS_PROJECT_SLUG)}`);
    }
    return resolved;
  }
  return DEFAULTS.PROJECT_SLUG;
}

export async function bootstrapDesktopProject(opts: {
  repoRoot?: string;
  nousRoot: string;
  slug: string;
  databaseUrl: string;
  env?: Readonly<NodeJS.ProcessEnv>;
  log?: DesktopLogger;
}): Promise<void> {
  if (!isValidProjectSlug(opts.slug)) {
    throw new Error(`invalid project slug: ${JSON.stringify(opts.slug)}`);
  }
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const bootstrapScript = join(repoRoot, 'scripts', 'project-bootstrap.ts');

  opts.log?.info('bootstrap', `bootstrapping project '${opts.slug}'`);
  const proc = spawnSync(
    process.execPath,
    ['--import', 'tsx', bootstrapScript, opts.slug],
    {
      cwd: repoRoot,
      env: {
        ...(opts.env ?? process.env),
        NOUS_ROOT: opts.nousRoot,
        NOUS_PROJECT_SLUG: opts.slug,
      },
      encoding: 'utf8',
    },
  );
  if (proc.error) throw proc.error;
  if (proc.status !== 0) {
    const detail = `${proc.stderr || proc.stdout || ''}`.trim();
    throw new Error(`project-bootstrap failed (exit ${proc.status})${detail ? `: ${detail}` : ''}`);
  }
  if (proc.stdout?.trim()) {
    for (const line of proc.stdout.trim().split(/\r?\n/)) {
      if (line.trim()) opts.log?.info('bootstrap', line.trim());
    }
  }

  // Ensure durable PostgreSQL registration + lazy nous-workspace scaffold so
  // native session bootstrap and lifecycle reads find the project immediately.
  await ensureProject(
    { slug: opts.slug },
    {
      nousRoot: opts.nousRoot,
      upsertDb: async (args) => {
        const client = new Client({ connectionString: opts.databaseUrl });
        await client.connect();
        try {
          await client.query(
            `INSERT INTO projects (slug, name, type, lifecycle_stage)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (slug) DO UPDATE SET
               name = CASE WHEN $5::boolean THEN EXCLUDED.name ELSE projects.name END,
               updated_at = now()`,
            [args.slug, args.displayName, 'desktop_bootstrap', 'local', args.nameExplicit === true],
          );
          await client.query(
            `INSERT INTO project_topic_sources (project_id, topic, label, authority, conflicts, next_action)
             SELECT id, 'general', 'General', $2::text[], $3::text[], 'Desktop bootstrap registration'
             FROM projects WHERE slug = $1
             ON CONFLICT (project_id, topic) DO NOTHING`,
            [args.slug, [], []],
          );
          return { status: 'upserted', note: 'db: upserted projects + project_topic_sources(general)' };
        } finally {
          await client.end().catch(() => undefined);
        }
      },
    },
  );
  opts.log?.info('bootstrap', `project '${opts.slug}' registered and ready`);
}
