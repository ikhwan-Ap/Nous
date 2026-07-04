import { existsSync, readFileSync, readdirSync, statSync } from 'fs';
import { join, extname, relative } from 'path';
import { projectProfile, projectRoot } from '../core/domain.js';
import { DEFAULTS } from '../core/runtime-config.js';
import { runtimeStateSummary } from '../core/runtime-state.js';
import { smokeChecklistSummary } from './smoke-checklist.js';

export type DashboardPlanSummary = {
  id: string;
  title: string;
  status: string;
  relativePath: string;
  updatedAt: string;
  sizeBytes: number;
  excerpt: string;
  tags: string[];
};

export type DashboardEvidenceSummary = {
  id: string;
  name: string;
  relativePath: string;
  ext: string;
  sizeBytes: number;
  updatedAt: string;
  preview: string;
};

function resolveProjectRootSafe(slug: string, hermesRepoRoot: string): string {
  const root = projectRoot(slug);
  if (root) return root;
  if (slug === DEFAULTS.PROJECT_SLUG) return join(hermesRepoRoot, '..', DEFAULTS.PROJECT_SLUG);
  return join(hermesRepoRoot, '..', slug);
}

function readJsonFileSafe(path: string): unknown | null {
  try {
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

function latestReportFile(dir: string, prefix: string): string | null {
  try {
    if (!existsSync(dir)) return null;
    const files = readdirSync(dir)
      .filter((name) => name.startsWith(prefix) && name.endsWith('.json'))
      .map((name) => join(dir, name))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    return files[0] || null;
  } catch {
    return null;
  }
}

function inferPlanStatus(content: string): string {
  const status = content.match(/^Status:\s*(.+)$/im)?.[1]?.trim();
  if (status) return status;
  if (/\b(DRAFT|PM review required)\b/i.test(content)) return 'draft';
  if (/\b(BLOCKED|blocker)\b/i.test(content)) return 'needs_review';
  if (/\b(PASS|completed|done)\b/i.test(content)) return 'active';
  return 'unknown';
}

export function smokeSummaryPayload(slug: string, hermesRepoRoot: string) {
  const profile = projectProfile(slug);
  const repo = resolveProjectRootSafe(slug, hermesRepoRoot);
  const runtimeRel = profile?.runtimeProbe ?? null;
  const runtimePath = runtimeRel ? join(repo, runtimeRel) : null;
  const juryPath = latestReportFile(join(repo, 'scripts', 'reports'), 'smoke-jury-');
  const runtime = runtimePath ? readJsonFileSafe(runtimePath) : null;
  const jury = juryPath ? readJsonFileSafe(juryPath) : null;
  return {
    projectSlug: slug,
    generatedAt: new Date().toISOString(),
    runtimeProbe: {
      path: runtimePath,
      exists: runtimePath ? existsSync(runtimePath) : false,
      mtime: runtimePath && existsSync(runtimePath) ? statSync(runtimePath).mtime.toISOString() : null,
      data: runtime,
    },
    judge: {
      path: juryPath,
      exists: Boolean(juryPath),
      mtime: juryPath && existsSync(juryPath) ? statSync(juryPath).mtime.toISOString() : null,
      data: jury,
    },
    checklist: smokeChecklistSummary(slug),
  };
}

export function dashboardPlansPayload(hermesRepoRoot: string) {
  const plansDir = join(hermesRepoRoot, 'docs', 'plans');
  if (!existsSync(plansDir)) {
    return { generatedAt: new Date().toISOString(), root: plansDir, exists: false, count: 0, plans: [] as DashboardPlanSummary[] };
  }
  const plans = readdirSync(plansDir)
    .filter((name) => name.endsWith('.md'))
    .map((name) => {
      const fullPath = join(plansDir, name);
      const stat = statSync(fullPath);
      const content = readFileSync(fullPath, 'utf8');
      const title = content.match(/^#\s+(.+)$/m)?.[1]?.trim() || name.replace(/\.md$/, '').replace(/[_-]+/g, ' ');
      const excerpt = content
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#') && !/^Status:/i.test(line) && !/^Date:/i.test(line) && !/^Owner:/i.test(line))
        .slice(0, 2)
        .join(' ')
        .slice(0, 240);
      const tags = [
        /dashboard/i.test(name + content) ? 'dashboard' : '',
        /smoke/i.test(name + content) ? 'smoke' : '',
        /composer|advisor/i.test(name + content) ? 'composer' : '',
        /security|gate|policy/i.test(name + content) ? 'governance' : '',
      ].filter(Boolean);
      return {
        id: name.replace(/\.md$/, ''),
        title,
        status: inferPlanStatus(content),
        relativePath: `docs/plans/${name}`,
        updatedAt: stat.mtime.toISOString(),
        sizeBytes: stat.size,
        excerpt,
        tags,
      };
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { generatedAt: new Date().toISOString(), root: plansDir, exists: true, count: plans.length, plans };
}

function collectEvidenceFiles(dir: string, depth = 0): string[] {
  if (!existsSync(dir) || depth > 4) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const fullPath = join(dir, name);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) out.push(...collectEvidenceFiles(fullPath, depth + 1));
    else if (/\.(md|json|txt|log)$/i.test(name)) out.push(fullPath);
  }
  return out;
}

export function dashboardEvidencePayload(hermesRepoRoot: string) {
  const evidenceDir = join(hermesRepoRoot, 'projects', 'hermes', 'runtime', 'evidence');
  if (!existsSync(evidenceDir)) {
    return { generatedAt: new Date().toISOString(), root: evidenceDir, exists: false, count: 0, items: [] as DashboardEvidenceSummary[] };
  }
  const items = collectEvidenceFiles(evidenceDir)
    .map((fullPath): DashboardEvidenceSummary => {
      const name = relative(evidenceDir, fullPath).replace(/\\/g, '/');
      const stat = statSync(fullPath);
      const ext = extname(name).slice(1).toLowerCase();
      let preview = '';
      try {
        const raw = readFileSync(fullPath, 'utf8').slice(0, 4096);
        preview = raw
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line && !line.startsWith('#') && !/^---$/.test(line))
          .slice(0, 2)
          .join(' ')
          .slice(0, 220);
      } catch { preview = ''; }
      return {
        id: name,
        name,
        relativePath: `projects/hermes/runtime/evidence/${name}`,
        ext,
        sizeBytes: stat.size,
        updatedAt: stat.mtime.toISOString(),
        preview,
      };
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { generatedAt: new Date().toISOString(), root: evidenceDir, exists: true, count: items.length, items };
}

export interface DashboardSettingsInput {
  bind: string;
  port: string | number;
  maxBodyBytes: number;
  maxMessageChars: number;
  trustProxy: boolean;
  protectedPrefixes: string[];
  activeProjectSlug: string;
  knownProjects: string[];
}

export function dashboardSettingsPayload(input: DashboardSettingsInput) {
  const safeBindings = {
    bind: input.bind || '127.0.0.1',
    port: input.port,
    maxBodyBytes: input.maxBodyBytes,
    maxMessageChars: input.maxMessageChars,
    trustProxy: input.trustProxy,
  };
  const runtime = runtimeStateSummary();
  return {
    generatedAt: new Date().toISOString(),
    runtime,
    server: safeBindings,
    protectedRoutes: input.protectedPrefixes.slice(),
    activeProject: input.activeProjectSlug,
    knownProjects: input.knownProjects,
    notes: [
      'Read-only settings projection.',
      'Tokens never leave the server. Rotate via .env (HERMES_V2_API_TOKEN).',
      'PM gate still required for every write/run action.',
    ],
  };
}
