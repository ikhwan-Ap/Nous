import pg from 'pg';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'path';
import { listActiveSessions, type EventSource } from '../conversation/workspace-state.js';
import { runtimeStateSummary } from '../core/runtime-state.js';

const { Pool } = pg;

let pool: pg.Pool | null = null;
let poolUrl = '';

function getPool(databaseUrl: string): pg.Pool {
  if (!databaseUrl) throw new Error('NOUS_DATABASE_URL is required');
  if (pool && poolUrl === databaseUrl) return pool;
  if (pool) pool.end().catch(() => undefined);
  pool = new Pool({ connectionString: databaseUrl, max: 4, idleTimeoutMillis: 30_000 });
  poolUrl = databaseUrl;
  return pool;
}

async function withClient<T>(databaseUrl: string, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool(databaseUrl).connect();
  try { return await fn(client); } finally { client.release(); }
}

export async function closeControlRoomPool(): Promise<void> {
  const current = pool;
  pool = null;
  poolUrl = '';
  if (current) await current.end();
}

export function validateProjectSlug(slug: string): string {
  const normalized = slug.trim().toLowerCase();
  if (normalized === '_nous') return normalized;
  if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(normalized)) {
    throw new Error('slug must match ^[a-z0-9][a-z0-9_-]{1,63}$');
  }
  return normalized;
}

export function isValidProjectSlug(slug: string): boolean {
  try {
    validateProjectSlug(slug);
    return true;
  } catch {
    return false;
  }
}

export interface TopicImportInput {
  topic: string;
  label?: string;
  authority?: string[];
  conflicts?: string[];
  nextAction?: string;
  bootAllowlist?: string[];
}

export interface ProjectImportInput {
  slug: string;
  name: string;
  topics: TopicImportInput[];
}

export interface ProjectPathImportInput {
  path: string;
  slug?: string;
  name?: string;
}

export type ProjectStackInfo = {
  stack: string;
  languages: string[];
  frameworks: string[];
  markers: string[];
  rootExists: boolean;
};

function hasPath(root: string, path: string): boolean {
  return existsSync(join(root, path));
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

export function detectProjectStack(nousRoot: string, projectSlug: string): ProjectStackInfo {
  return detectProjectStackAt(join(nousRoot, '..', projectSlug));
}

export function detectProjectStackAt(root: string): ProjectStackInfo {
  const rootExists = existsSync(root);
  const markers: string[] = [];
  const languages: string[] = [];
  const frameworks: string[] = [];
  if (!rootExists) return { stack: 'unknown', languages, frameworks, markers, rootExists: false };

  if (hasPath(root, 'composer.json')) { markers.push('composer.json'); languages.push('php'); }
  if (hasPath(root, 'artisan')) { markers.push('artisan'); frameworks.push('laravel'); }
  if (hasPath(root, 'app/Http')) { markers.push('app/Http'); frameworks.push('laravel'); }
  if (hasPath(root, 'routes/web.php')) { markers.push('routes/web.php'); frameworks.push('laravel'); }
  if (hasPath(root, 'routes/api.php')) { markers.push('routes/api.php'); frameworks.push('laravel'); }
  if (hasPath(root, 'Modules')) { markers.push('Modules'); frameworks.push('laravel-modules'); }
  if (hasPath(root, 'package.json')) { markers.push('package.json'); languages.push('javascript'); }
  if (hasPath(root, 'tsconfig.json')) { markers.push('tsconfig.json'); languages.push('typescript'); }
  if (hasPath(root, 'apps/backend/prisma/schema.prisma') || hasPath(root, 'prisma/schema.prisma')) { markers.push('prisma'); frameworks.push('prisma'); }

  const stack = frameworks.includes('laravel')
    ? 'laravel'
    : languages.includes('php')
      ? 'php'
      : languages.includes('typescript')
        ? 'typescript'
        : languages.includes('javascript')
          ? 'javascript'
          : 'unknown';
  return { stack, languages: unique(languages), frameworks: unique(frameworks), markers: unique(markers), rootExists };
}

function cleanText(value: unknown, field: string, max = 160): string {
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  const text = value.trim();
  if (!text) throw new Error(`${field} must be non-empty`);
  if (text.length > max) throw new Error(`${field} too long`);
  return text;
}

function cleanStringArray(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${field} must be an array`);
  if (value.length > 32) throw new Error(`${field} max length is 32`);
  return value.map((item, index) => cleanText(item, `${field}[${index}]`, 240));
}

export function validateProjectImport(input: unknown): ProjectImportInput {
  if (!input || typeof input !== 'object') throw new Error('payload must be an object');
  const raw = input as Record<string, unknown>;
  const slug = validateProjectSlug(cleanText(raw.slug, 'slug', 64));
  const name = cleanText(raw.name, 'name', 120);
  if (!Array.isArray(raw.topics)) throw new Error('topics must be an array');
  if (raw.topics.length === 0 || raw.topics.length > 50) throw new Error('topics length must be 1..50');
  const topics = raw.topics.map((topicRaw, index) => {
    if (!topicRaw || typeof topicRaw !== 'object') throw new Error(`topics[${index}] must be an object`);
    const topic = topicRaw as Record<string, unknown>;
    return {
      topic: validateProjectSlug(cleanText(topic.topic, `topics[${index}].topic`, 64)),
      label: topic.label === undefined ? undefined : cleanText(topic.label, `topics[${index}].label`, 120),
      authority: cleanStringArray(topic.authority, `topics[${index}].authority`),
      conflicts: cleanStringArray(topic.conflicts, `topics[${index}].conflicts`),
      nextAction: topic.nextAction === undefined ? undefined : cleanText(topic.nextAction, `topics[${index}].nextAction`, 240),
      bootAllowlist: cleanStringArray(topic.bootAllowlist, `topics[${index}].bootAllowlist`),
    };
  });
  return { slug, name, topics };
}

export function validateProjectPathImport(input: unknown): ProjectPathImportInput {
  if (!input || typeof input !== 'object') throw new Error('payload must be an object');
  const raw = input as Record<string, unknown>;
  const path = cleanText(raw.path, 'path', 600);
  const slug = raw.slug === undefined || raw.slug === '' ? undefined : validateProjectSlug(cleanText(raw.slug, 'slug', 64));
  const name = raw.name === undefined || raw.name === '' ? undefined : cleanText(raw.name, 'name', 120);
  return { path, slug, name };
}

function slugFromPath(path: string): string {
  return validateProjectSlug(basename(path).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'project');
}

export function projectsRoot(nousRoot: string): string {
  return resolve(process.env.NOUS_PROJECTS_ROOT || resolve(nousRoot, '..', '..'));
}

export function projectRuntimeDir(nousRoot: string, projectSlug: string): string {
  return join(nousRoot, 'projects', validateProjectSlug(projectSlug), 'runtime');
}

export function projectRuntimeProfilePath(nousRoot: string, projectSlug: string): string {
  return join(projectRuntimeDir(nousRoot, projectSlug), 'profile.json');
}

export function writeProjectRuntimeProfile(nousRoot: string, input: { slug: string; name: string; root: string; stack: ProjectStackInfo }): string {
  const slug = validateProjectSlug(input.slug);
  const file = projectRuntimeProfilePath(nousRoot, slug);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({
    slug,
    name: input.name,
    root: input.root.replace(/\\/g, '/'),
    rootMode: 'external-readonly',
    stack: input.stack.stack,
    languages: input.stack.languages,
    frameworks: input.stack.frameworks,
    markers: input.stack.markers,
    updatedAt: new Date().toISOString(),
  }, null, 2) + '\n', 'utf8');
  return file;
}

function resolveImportPath(nousRoot: string, inputPath: string): string {
  const root = projectsRoot(nousRoot);
  const legacyRoot = resolve(nousRoot, '..');
  const target = isAbsolute(inputPath)
    ? resolve(inputPath)
    : (existsSync(resolve(root, inputPath)) ? resolve(root, inputPath) : resolve(legacyRoot, inputPath));
  if (!existsSync(target) || !statSync(target).isDirectory()) throw new Error('path must be an existing directory');
  const nous = resolve(nousRoot);
  if (relative(nous, target).startsWith('..') === false) throw new Error('refusing to import Nous internal path as external project');
  return target;
}

function topicFromStack(info: ProjectStackInfo): TopicImportInput[] {
  const byTopic = new Map<string, TopicImportInput>();
  const add = (topic: string, label: string) => byTopic.set(topic, { topic, label, authority: info.markers, conflicts: [], nextAction: 'review', bootAllowlist: info.markers });
  add('project', 'Project Overview');
  if (info.stack !== 'unknown') add(info.stack, `${info.stack} Stack`);
  for (const framework of info.frameworks) add(framework, `${framework} Framework`);
  return [...byTopic.values()].slice(0, 20);
}

export function buildProjectImportFromPath(nousRoot: string, input: ProjectPathImportInput): ProjectImportInput & { root: string; stack: ProjectStackInfo } {
  const root = resolveImportPath(nousRoot, input.path);
  const stack = detectProjectStackAt(root);
  return {
    slug: input.slug || slugFromPath(root),
    name: input.name || basename(root),
    topics: topicFromStack(stack),
    root,
    stack,
  };
}

export async function listProjects(databaseUrl: string, nousRoot?: string): Promise<Array<{ slug: string; name: string; topicCount: number; stack?: string; languages?: string[]; frameworks?: string[]; markers?: string[]; rootExists?: boolean }>> {
  return withClient(databaseUrl, async (client) => {
    const res = await client.query<{ slug: string; name: string; topic_count: string }>(
      `SELECT p.slug, p.name, COUNT(t.id)::int as topic_count
       FROM projects p
       LEFT JOIN project_topic_sources t ON t.project_id = p.id
       GROUP BY p.id, p.slug, p.name
       ORDER BY p.name`,
    );
    return res.rows.map((row) => {
      const stackInfo = nousRoot ? detectProjectStack(nousRoot, row.slug) : null;
      return {
        slug: row.slug,
        name: row.name,
        topicCount: Number(row.topic_count) || 0,
        ...(stackInfo ? stackInfo : {}),
      };
    });
  });
}

export async function importProject(databaseUrl: string, input: ProjectImportInput): Promise<{ slug: string; name: string; topicCount: number; topics: string[] }> {
  return withClient(databaseUrl, async (client) => {
    await client.query('BEGIN');
    try {
      const project = await client.query<{ id: string }>(
        `INSERT INTO projects (slug, name, type, lifecycle_stage)
         VALUES ($1, $2, 'control_room', 'local')
         ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, updated_at = now()
         RETURNING id`,
        [input.slug, input.name],
      );
      const projectId = project.rows[0].id;
      for (const topic of input.topics) {
        await client.query(
          `INSERT INTO project_topic_sources (project_id, topic, label, authority, conflicts, next_action, boot_allowlist, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, now())
           ON CONFLICT (project_id, topic) DO UPDATE SET
             label = EXCLUDED.label,
             authority = EXCLUDED.authority,
             conflicts = EXCLUDED.conflicts,
             next_action = EXCLUDED.next_action,
             boot_allowlist = EXCLUDED.boot_allowlist,
             updated_at = now()`,
          [projectId, topic.topic, topic.label || topic.topic, topic.authority || [], topic.conflicts || [], topic.nextAction || 'review', topic.bootAllowlist || []],
        );
      }
      await client.query('COMMIT');
      return { slug: input.slug, name: input.name, topicCount: input.topics.length, topics: input.topics.map((topic) => topic.topic) };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  });
}

export async function sessions(databaseUrl: string, projectSlug?: string): Promise<Array<{ sessionToken: string; activeProject: string; eventSource: EventSource; expiresAt: string; redactedToken: string }>> {
  const rows = await listActiveSessions(databaseUrl, projectSlug);
  return rows.map((row) => ({ ...row, redactedToken: redactToken(row.sessionToken) }));
}

export interface AuditEventInput {
  source: string;
  eventType: string;
  projectSlug?: string;
  sessionToken?: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  summary: string;
  payload?: unknown;
}

const SEVERITIES = new Set(['low', 'medium', 'high', 'critical']);

export function validateAuditEvent(input: unknown): AuditEventInput {
  if (!input || typeof input !== 'object') throw new Error('audit event must be an object');
  const raw = input as Record<string, unknown>;
  const severity = cleanText(raw.severity, 'severity', 16) as AuditEventInput['severity'];
  if (!SEVERITIES.has(severity)) throw new Error('severity must be low|medium|high|critical');
  const event: AuditEventInput = {
    source: cleanText(raw.source, 'source', 32),
    eventType: cleanText(raw.eventType, 'eventType', 64),
    severity,
    summary: cleanText(raw.summary, 'summary', 320),
    payload: raw.payload ?? {},
  };
  if (raw.projectSlug !== undefined) event.projectSlug = validateProjectSlug(cleanText(raw.projectSlug, 'projectSlug', 64));
  if (raw.sessionToken !== undefined) event.sessionToken = redactToken(cleanText(raw.sessionToken, 'sessionToken', 256));
  return event;
}

export function auditLedgerPath(nousRoot: string): string {
  return join(nousRoot, 'audit', 'ledger.jsonl');
}

export function projectRuntimeAuditLedgerPath(nousRoot: string, projectSlug: string): string {
  return join(nousRoot, 'projects', validateProjectSlug(projectSlug), 'runtime', 'audit', 'ledger.jsonl');
}

function parseAuditLedger(file: string): Array<Record<string, unknown>> {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').trim().split(/\r?\n/).filter(Boolean).map((line) => {
    // Never echo the raw line: a malformed ledger entry may still contain secrets.
    try {
      // Older versions persisted `raw`; drop it on read so no API output or aggregate rewrite retains it.
      const { raw: _legacyRaw, ...entry } = JSON.parse(line) as Record<string, unknown>;
      return entry;
    } catch { return { malformed: true }; }
  });
}

function auditEventKey(event: Record<string, unknown>): string {
  return [event.ts, event.projectSlug, event.source, event.eventType, event.summary].map((v) => String(v ?? '')).join('\u001f');
}

function auditEventProjectSlug(event: Record<string, unknown>, fallback: string): string {
  const raw = typeof event.projectSlug === 'string' && event.projectSlug.trim() ? event.projectSlug : fallback;
  try { return validateProjectSlug(raw); } catch { return fallback; }
}

function writeAuditLedger(file: string, events: Array<Record<string, unknown>>): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, events.map((event) => JSON.stringify(event)).join('\n') + (events.length ? '\n' : ''), 'utf8');
}

function appendUniqueAuditEvents(file: string, events: Array<Record<string, unknown>>): number {
  const existing = parseAuditLedger(file);
  const seen = new Set(existing.map(auditEventKey));
  const next = [...existing];
  let written = 0;
  for (const event of events) {
    const key = auditEventKey(event);
    if (seen.has(key)) continue;
    seen.add(key);
    next.push(event);
    written += 1;
  }
  if (written > 0) writeAuditLedger(file, next);
  return written;
}

export function refreshAuditAggregate(nousRoot: string): { path: string; events: number; skipped: string[] } {
  const projectsDir = join(nousRoot, 'projects');
  const aggregate = auditLedgerPath(nousRoot);
  const events: Array<Record<string, unknown>> = [];
  const skipped: string[] = [];
  if (existsSync(projectsDir)) {
    for (const entry of readdirSync(projectsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (!isValidProjectSlug(entry.name)) {
        skipped.push(entry.name);
        continue;
      }
      events.push(...parseAuditLedger(projectRuntimeAuditLedgerPath(nousRoot, entry.name)));
    }
  }
  events.sort((a, b) => String(a.ts || '').localeCompare(String(b.ts || '')));
  writeAuditLedger(aggregate, events);
  return { path: aggregate, events: events.length, skipped };
}

export function migrateLegacyAuditLedger(nousRoot: string, fallbackProjectSlug = 'global'): { sourcePath: string; aggregatePath: string; read: number; written: number; projects: Record<string, number> } {
  const sourcePath = auditLedgerPath(nousRoot);
  const legacy = parseAuditLedger(sourcePath).filter((event) => !event.malformed);
  const projects: Record<string, Array<Record<string, unknown>>> = {};
  for (const raw of legacy) {
    const projectSlug = auditEventProjectSlug(raw, fallbackProjectSlug);
    const event = { ...raw, projectSlug };
    projects[projectSlug] = projects[projectSlug] || [];
    projects[projectSlug].push(event);
  }
  let written = 0;
  const projectCounts: Record<string, number> = {};
  for (const [projectSlug, events] of Object.entries(projects)) {
    const count = appendUniqueAuditEvents(projectRuntimeAuditLedgerPath(nousRoot, projectSlug), events);
    projectCounts[projectSlug] = count;
    written += count;
  }
  const aggregate = refreshAuditAggregate(nousRoot);
  return { sourcePath, aggregatePath: aggregate.path, read: legacy.length, written, projects: projectCounts };
}

export function writeAuditEvent(nousRoot: string, event: AuditEventInput): { accepted: true; path: string; aggregatePath: string; event: AuditEventInput & { ts: string } } {
  const projectSlug = event.projectSlug ? validateProjectSlug(event.projectSlug) : 'global';
  const file = projectRuntimeAuditLedgerPath(nousRoot, projectSlug);
  mkdirSync(dirname(file), { recursive: true });
  const entry = { ts: new Date().toISOString(), ...event, projectSlug };
  appendFileSync(file, `${JSON.stringify(entry)}\n`, 'utf8');
  refreshAuditAggregate(nousRoot);
  return { accepted: true, path: file, aggregatePath: auditLedgerPath(nousRoot), event: entry };
}

export function readAuditEvents(nousRoot: string, limit = 50, projectSlug?: string): Array<Record<string, unknown>> {
  const safeLimit = Math.max(1, Math.min(500, limit));
  const projectEvents = projectSlug ? parseAuditLedger(projectRuntimeAuditLedgerPath(nousRoot, projectSlug)) : [];
  const aggregateEvents = projectSlug && projectEvents.length
    ? projectEvents
    : parseAuditLedger(auditLedgerPath(nousRoot));
  const filtered = projectSlug
    ? aggregateEvents.filter((event) => !event.projectSlug || event.projectSlug === projectSlug)
    : aggregateEvents;
  return filtered.slice(-safeLimit).reverse();
}

export type AuditLedgerState = 'ready' | 'absent' | 'unreadable';

/**
 * Availability-truthful audit read. An absent ledger is a legitimate empty state;
 * an unreadable one is never flattened into "no events".
 */
export function readAuditEventsResult(nousRoot: string, limit = 50, projectSlug?: string): { state: AuditLedgerState; events: Array<Record<string, unknown>> } {
  try {
    // The read attempt is authoritative: only a real ENOENT is a legitimately absent ledger,
    // so a broken parent or unreadable file can never be reported as "no events".
    // A ledger can only be legitimately absent under a root that is itself an existing
    // directory; a missing, file, or invalid root is unreadable rather than empty.
    if (!statSync(nousRoot).isDirectory()) return { state: 'unreadable', events: [] };
    const files = [...(projectSlug ? [projectRuntimeAuditLedgerPath(nousRoot, projectSlug)] : []), auditLedgerPath(nousRoot)];
    const states = files.map((file) => {
      try { readFileSync(file, 'utf8'); return 'ready'; } catch (err) {
        // ENOENT means absent only under a real directory; a file where a directory
        // belongs also reports ENOENT on Windows and must stay unreadable.
        const parent = dirname(file);
        if ((err as NodeJS.ErrnoException).code === 'ENOENT' && (!existsSync(parent) || statSync(parent).isDirectory())) return 'absent';
        throw err;
      }
    });
    if (states.every((state) => state === 'absent')) return { state: 'absent', events: [] };
    return { state: 'ready', events: readAuditEvents(nousRoot, limit, projectSlug) };
  } catch {
    // Stable state only: never surface filesystem paths or driver text.
    return { state: 'unreadable', events: [] };
  }
}

export async function riskLogs(databaseUrl: string, projectSlug?: string, limit = 50): Promise<Array<Record<string, unknown>>> {
  return withClient(databaseUrl, async (client) => {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit || 50)));
    const params: Array<string | number> = [safeLimit];
    const filter = projectSlug ? `WHERE p.slug = $${params.push(projectSlug)}` : '';
    const res = await client.query(
      `SELECT l.path, l.matched_domain as "matchedDomain", l.risk_level as "riskLevel", l.policy_gate as "policyGate", l.reason, l.created_at as "createdAt", p.slug as "projectSlug"
       FROM risk_heuristic_logs l
       LEFT JOIN projects p ON p.id = l.project_id
       ${filter}
       ORDER BY l.created_at DESC
       LIMIT $1`,
      params,
    );
    return res.rows;
  });
}

export function controlRoomHealth(nousRoot: string, activeProject: string, databaseUrl: string): { status: string; activeProject: string; runtime: ReturnType<typeof runtimeStateSummary>; local: Record<string, boolean>; database: { configured: boolean; state: 'unprobed' | 'unconfigured' }; safe: boolean } {
  const rt = runtimeStateSummary();
  const configured = Boolean(databaseUrl);
  const local = {
    databaseConfigured: configured,
    auditDirectory: existsSync(join(nousRoot, 'audit')),
    backupDirectory: existsSync(join(nousRoot, 'backups', 'postgresql')),
    n8nWorkflowDirectory: existsSync(join(nousRoot, 'docs', 'guides', 'n8n')),
  };
  const safe = rt.autonomousExecution === false && rt.writeAccess === false;
  // A configured URL is not a reachability probe: never label the database healthy here.
  return { status: safe ? 'ok' : 'blocked', activeProject, runtime: rt, local, database: { configured, state: configured ? 'unprobed' : 'unconfigured' }, safe };
}

export function backupStatus(nousRoot: string): { exists: boolean; count: number; newest: string | null; newestAgeHours: number | null } {
  const dir = join(nousRoot, 'backups', 'postgresql');
  if (!existsSync(dir)) return { exists: false, count: 0, newest: null, newestAgeHours: null };
  const files = readdirSorted(dir).filter((file) => file.endsWith('.sql') || file.endsWith('.sql.gz'));
  if (files.length === 0) return { exists: true, count: 0, newest: null, newestAgeHours: null };
  const newest = files[0];
  const mtime = statSync(join(dir, newest)).mtimeMs;
  return { exists: true, count: files.length, newest, newestAgeHours: (Date.now() - mtime) / 3600000 };
}

function readdirSorted(dir: string): string[] {
  return readdirSync(dir).sort((a, b) => statSync(join(dir, b)).mtimeMs - statSync(join(dir, a)).mtimeMs);
}

function redactToken(token: string): string {
  if (token.length <= 10) return 'redacted';
  return `${token.slice(0, 4)}...${token.slice(-4)}`;
}
