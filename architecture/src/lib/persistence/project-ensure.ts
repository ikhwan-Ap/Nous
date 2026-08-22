/**
 * Project bootstrap for agents.
 * Upsert DB row (soft-fail) + lazy minimal filesystem scaffold + playbook JSON.
 *
 * Contract: project_ensure/v1
 * - Create only nous-workspace/README.md and INDEX.md when absent
 * - Lazy directory scaffolding (no eager plans/achieved/runtime/test folders)
 * - Never delete or overwrite existing canonical documents
 * - Second call → created=false, inert, still returns playbook
 */

import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { getPool } from './executor-persistence-internal.js';

export const PROJECT_ENSURE_CONTRACT = 'project_ensure/v1' as const;

export const PROJECT_ENSURE_NEXT_TOOLS = [
  'detect_signal',
  'classify_project_context',
  'project_brief',
  'governance_memory_search',
  'evidence_inspect',
  'job_status',
] as const;

export const PROJECT_ENSURE_DO_NOT = [
  'browser_* default',
  'task_* default',
  'executor without pmApproved',
  'treat memory/evidence as live PASS without repo_*',
  'dump memory/chat into runtime/graphify (graph scan only)',
] as const;

/** Relative dirs under projects/<slug>/ scaffolded at bootstrap (minimal/lazy). */
export const PROJECT_ENSURE_DIRS = [
  'nous-workspace',
] as const;

export type ProjectEnsureInput = {
  slug: string;
  displayName?: string;
  sourceRoot?: string;
  manualOverride?: string;
};

export type ProjectEnsureDbStatus = 'upserted' | 'skipped' | 'error';

export type ProjectEnsureDbResult = {
  status: ProjectEnsureDbStatus;
  note: string;
};

export type ProjectEnsurePaths = {
  workspace: string;
  evidence: string;
  plans: string;
  achieved: string;
  test: string;
  projectRoot: string;
};

export type ProjectEnsureResult = {
  ok: true;
  slug: string;
  created: boolean;
  displayName: string;
  paths: ProjectEnsurePaths;
  nextTools: readonly string[];
  doNot: readonly string[];
  contract: typeof PROJECT_ENSURE_CONTRACT;
  db: ProjectEnsureDbResult;
  notes: string[];
};

export type ProjectEnsureDeps = {
  nousRoot: string;
  /** Inject for tests; default uses NOUS_DATABASE_URL via getPool. */
  upsertDb?: (args: {
    slug: string;
    displayName: string;
    nameExplicit?: boolean;
    sourceRoot?: string;
    manualOverride?: string;
  }) => Promise<ProjectEnsureDbResult>;
};

const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;

export function normalizeProjectSlug(raw: unknown): string {
  const slug = typeof raw === 'string' ? raw.trim() : '';
  if (!slug) throw new Error('slug is required');
  if (!SLUG_RE.test(slug)) {
    throw new Error('invalid slug: use 1–80 chars [a-zA-Z0-9_-], starting with alphanumeric');
  }
  return slug;
}

export function buildWorkspaceReadmeTemplate(opts: {
  slug: string;
  displayName: string;
  sourceRoot?: string;
  manualOverride?: string;
  seededAt?: string;
}): string {
  const lines: string[] = [
    `# Nous Workspace — ${opts.displayName}`,
    '',
    'Root governance: **`AGENTS.md` at repo root is followed first.**',
    '',
    '## Active',
    '',
    '_(none)_',
    '',
    '## Blocked',
    '',
    '_(none)_',
    '',
    '## Notes',
    '',
    `- Bootstrapped by \`project_ensure\` (\`${PROJECT_ENSURE_CONTRACT}\`).`,
    '- Do not treat memory/evidence as live PASS without `repo_*`.',
    `- Seeded: ${opts.seededAt ?? new Date().toISOString().slice(0, 10)}`,
  ];

  if (opts.sourceRoot?.trim()) {
    lines.push('', '## Source Root', '', `\`${opts.sourceRoot.trim()}\``);
  }

  if (opts.manualOverride?.trim()) {
    lines.push('', '## Scope Override', '', `- manualOverride: \`${opts.manualOverride.trim()}\``);
  }

  lines.push('');
  return lines.join('\n');
}

export function buildWorkspaceIndexTemplate(opts: {
  slug: string;
  displayName: string;
  sourceRoot?: string;
}): string {
  const lines: string[] = [
    `# Index — ${opts.displayName}`,
    '',
    'Human navigation index for project workspace state.',
    '',
    '- [`README.md`](./README.md) — Workspace overview and governance boundary',
    '- Root governance: `AGENTS.md`',
  ];

  if (opts.sourceRoot?.trim()) {
    lines.push(`- Source root: \`${opts.sourceRoot.trim()}\``);
  }

  lines.push('');
  return lines.join('\n');
}

function relProjectPath(slug: string, ...parts: string[]): string {
  return ['projects', slug, ...parts].join('/');
}

export function projectEnsurePaths(slug: string): ProjectEnsurePaths {
  return {
    projectRoot: relProjectPath(slug),
    workspace: relProjectPath(slug, 'nous-workspace'),
    evidence: relProjectPath(slug, 'runtime', 'evidence'),
    plans: relProjectPath(slug, 'nous-workspace', 'plans'),
    achieved: relProjectPath(slug, 'nous-workspace', 'achieved'),
    test: relProjectPath(slug, 'test'),
  };
}

/**
 * Default DB upsert: projects + general project_topic_sources row.
 * Soft-fails when no pool / no URL / query error.
 */
export async function upsertProjectDb(args: {
  slug: string;
  displayName: string;
  /** When false, conflict keeps existing projects.name (avoid slug-default clobber). */
  nameExplicit?: boolean;
  sourceRoot?: string;
  manualOverride?: string;
}): Promise<ProjectEnsureDbResult> {
  const pool = await getPool();
  if (!pool) {
    return {
      status: 'skipped',
      note: 'db: skipped — NOUS_DATABASE_URL not set or pool unavailable; filesystem scaffold still applied',
    };
  }

  let client: { query: (sql: string, params?: unknown[]) => Promise<unknown>; release: () => void } | null = null;
  try {
    client = await (pool as { connect: () => Promise<typeof client> }).connect();
    if (!client) {
      return { status: 'error', note: 'db: error — pool.connect returned null; filesystem scaffold still applied' };
    }

    const nameExplicit = args.nameExplicit === true;
    await client.query(
      `INSERT INTO projects (slug, name, type, lifecycle_stage)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (slug) DO UPDATE SET
         name = CASE WHEN $5::boolean THEN EXCLUDED.name ELSE projects.name END,
         updated_at = now()`,
      [args.slug, args.displayName, 'agent_bootstrap', 'local', nameExplicit],
    );

    await client.query(
      `INSERT INTO project_topic_sources (project_id, topic, label, authority, conflicts, next_action)
       SELECT id, 'general', 'General', $2::text[], $3::text[], 'Read-only analysis via project_ensure'
       FROM projects WHERE slug = $1
       ON CONFLICT (project_id, topic) DO NOTHING`,
      [args.slug, [], []],
    );

    const extras: string[] = [];
    if (args.sourceRoot?.trim()) extras.push(`sourceRoot=${args.sourceRoot.trim()}`);
    if (args.manualOverride?.trim()) extras.push(`manualOverride=${args.manualOverride.trim()}`);
    const extraNote = extras.length ? ` (${extras.join(', ')})` : '';

    return {
      status: 'upserted',
      note: `db: upserted — projects + project_topic_sources(general)${extraNote}`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      status: 'error',
      note: `db: error — ${msg}; filesystem scaffold still applied`,
    };
  } finally {
    if (client) {
      try {
        client.release();
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * Ensure project FS tree + optional DB row. Idempotent; never deletes existing canonical documents.
 */
export async function ensureProject(
  input: ProjectEnsureInput,
  deps: ProjectEnsureDeps,
): Promise<ProjectEnsureResult> {
  const slug = normalizeProjectSlug(input.slug);
  const nameExplicit = typeof input.displayName === 'string' && Boolean(input.displayName.trim());
  const displayName = nameExplicit
    ? input.displayName!.trim().slice(0, 200)
    : slug;
  const sourceRoot =
    typeof input.sourceRoot === 'string' && input.sourceRoot.trim()
      ? input.sourceRoot.trim().slice(0, 1000)
      : undefined;
  const manualOverride =
    typeof input.manualOverride === 'string' && input.manualOverride.trim()
      ? input.manualOverride.trim().slice(0, 80)
      : undefined;

  const absRoot = join(deps.nousRoot, 'projects', slug);
  const notes: string[] = [];
  let created = false;

  for (const rel of PROJECT_ENSURE_DIRS) {
    const abs = join(absRoot, ...rel.split('/'));
    if (!existsSync(abs)) {
      mkdirSync(abs, { recursive: true });
      created = true;
    }
  }

  const readmeMd = join(absRoot, 'nous-workspace', 'README.md');
  if (!existsSync(readmeMd)) {
    writeFileSync(
      readmeMd,
      buildWorkspaceReadmeTemplate({ slug, displayName, sourceRoot, manualOverride }),
      'utf8',
    );
    created = true;
    notes.push('seeded README.md from template');
  } else {
    notes.push('README.md already present — left unchanged');
  }

  const indexMd = join(absRoot, 'nous-workspace', 'INDEX.md');
  if (!existsSync(indexMd)) {
    writeFileSync(
      indexMd,
      buildWorkspaceIndexTemplate({ slug, displayName, sourceRoot }),
      'utf8',
    );
    created = true;
    notes.push('seeded INDEX.md from template');
  } else {
    notes.push('INDEX.md already present — left unchanged');
  }

  const upsertDb = deps.upsertDb ?? upsertProjectDb;
  const db = await upsertDb({ slug, displayName, nameExplicit, sourceRoot, manualOverride });
  notes.push(db.note);

  const paths = projectEnsurePaths(slug);

  return {
    ok: true,
    slug,
    created,
    displayName,
    paths,
    nextTools: [...PROJECT_ENSURE_NEXT_TOOLS],
    doNot: [...PROJECT_ENSURE_DO_NOT],
    contract: PROJECT_ENSURE_CONTRACT,
    db,
    notes,
  };
}
