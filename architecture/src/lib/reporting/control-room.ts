import pg from 'pg';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'path';
import { getTokenBurnSummary, listActiveSessions, type EventSource } from '../conversation/workspace-state.js';
import { runtimeStateSummary } from '../core/runtime-state.js';
import { storeFeedback, storeGeneralKnowledge, storeMetadataKnowledge, type MemoryDeps } from '../conversation/memory.js';

const { Pool } = pg;

let pool: pg.Pool | null = null;
let poolUrl = '';

function getPool(databaseUrl: string): pg.Pool {
  if (!databaseUrl) throw new Error('HERMES_DATABASE_URL is required');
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
  if (normalized === '_hermes') return normalized;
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

export function detectProjectStack(hermesRoot: string, projectSlug: string): ProjectStackInfo {
  return detectProjectStackAt(join(hermesRoot, '..', projectSlug));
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

export function projectsRoot(hermesRoot: string): string {
  return resolve(process.env.HERMES_PROJECTS_ROOT || resolve(hermesRoot, '..', '..'));
}

export function projectRuntimeDir(hermesRoot: string, projectSlug: string): string {
  return join(hermesRoot, 'projects', validateProjectSlug(projectSlug), 'runtime');
}

export function projectRuntimeProfilePath(hermesRoot: string, projectSlug: string): string {
  return join(projectRuntimeDir(hermesRoot, projectSlug), 'profile.json');
}

export function writeProjectRuntimeProfile(hermesRoot: string, input: { slug: string; name: string; root: string; stack: ProjectStackInfo }): string {
  const slug = validateProjectSlug(input.slug);
  const file = projectRuntimeProfilePath(hermesRoot, slug);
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

function resolveImportPath(hermesRoot: string, inputPath: string): string {
  const root = projectsRoot(hermesRoot);
  const legacyRoot = resolve(hermesRoot, '..');
  const target = isAbsolute(inputPath)
    ? resolve(inputPath)
    : (existsSync(resolve(root, inputPath)) ? resolve(root, inputPath) : resolve(legacyRoot, inputPath));
  if (!existsSync(target) || !statSync(target).isDirectory()) throw new Error('path must be an existing directory');
  const hermes = resolve(hermesRoot);
  if (relative(hermes, target).startsWith('..') === false) throw new Error('refusing to import Hermes internal path as external project');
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

export function buildProjectImportFromPath(hermesRoot: string, input: ProjectPathImportInput): ProjectImportInput & { root: string; stack: ProjectStackInfo } {
  const root = resolveImportPath(hermesRoot, input.path);
  const stack = detectProjectStackAt(root);
  return {
    slug: input.slug || slugFromPath(root),
    name: input.name || basename(root),
    topics: topicFromStack(stack),
    root,
    stack,
  };
}

export async function listProjects(databaseUrl: string, hermesRoot?: string): Promise<Array<{ slug: string; name: string; topicCount: number; stack?: string; languages?: string[]; frameworks?: string[]; markers?: string[]; rootExists?: boolean }>> {
  return withClient(databaseUrl, async (client) => {
    const res = await client.query<{ slug: string; name: string; topic_count: string }>(
      `SELECT p.slug, p.name, COUNT(t.id)::int as topic_count
       FROM projects p
       LEFT JOIN project_topic_sources t ON t.project_id = p.id
       GROUP BY p.id, p.slug, p.name
       ORDER BY p.name`,
    );
    return res.rows.map((row) => {
      const stackInfo = hermesRoot ? detectProjectStack(hermesRoot, row.slug) : null;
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

export async function tokenMetrics(databaseUrl: string, projectSlug: string | undefined, days: number): Promise<{ projectSlug?: string; days: number; summary: Awaited<ReturnType<typeof getTokenBurnSummary>>; safety: { executorCalls: number; errors: number; timeouts: number } }> {
  const clampedDays = Math.max(1, Math.min(365, Math.floor(days || 7)));
  const summary = await getTokenBurnSummary(databaseUrl, projectSlug, clampedDays);
  const executorCalls = summary.byRole.executor?.count || 0;
  return { projectSlug, days: clampedDays, summary, safety: { executorCalls, errors: 0, timeouts: 0 } };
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

export function auditLedgerPath(hermesRoot: string): string {
  return join(hermesRoot, 'audit', 'ledger.jsonl');
}

export function projectRuntimeAuditLedgerPath(hermesRoot: string, projectSlug: string): string {
  return join(hermesRoot, 'projects', validateProjectSlug(projectSlug), 'runtime', 'audit', 'ledger.jsonl');
}

function parseAuditLedger(file: string): Array<Record<string, unknown>> {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').trim().split(/\r?\n/).filter(Boolean).map((line) => {
    try { return JSON.parse(line) as Record<string, unknown>; } catch { return { malformed: true, raw: line }; }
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

export function refreshAuditAggregate(hermesRoot: string): { path: string; events: number; skipped: string[] } {
  const projectsDir = join(hermesRoot, 'projects');
  const aggregate = auditLedgerPath(hermesRoot);
  const events: Array<Record<string, unknown>> = [];
  const skipped: string[] = [];
  if (existsSync(projectsDir)) {
    for (const entry of readdirSync(projectsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (!isValidProjectSlug(entry.name)) {
        skipped.push(entry.name);
        continue;
      }
      events.push(...parseAuditLedger(projectRuntimeAuditLedgerPath(hermesRoot, entry.name)));
    }
  }
  events.sort((a, b) => String(a.ts || '').localeCompare(String(b.ts || '')));
  writeAuditLedger(aggregate, events);
  return { path: aggregate, events: events.length, skipped };
}

export function migrateLegacyAuditLedger(hermesRoot: string, fallbackProjectSlug = 'global'): { sourcePath: string; aggregatePath: string; read: number; written: number; projects: Record<string, number> } {
  const sourcePath = auditLedgerPath(hermesRoot);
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
    const count = appendUniqueAuditEvents(projectRuntimeAuditLedgerPath(hermesRoot, projectSlug), events);
    projectCounts[projectSlug] = count;
    written += count;
  }
  const aggregate = refreshAuditAggregate(hermesRoot);
  return { sourcePath, aggregatePath: aggregate.path, read: legacy.length, written, projects: projectCounts };
}

export function writeAuditEvent(hermesRoot: string, event: AuditEventInput): { accepted: true; path: string; aggregatePath: string; event: AuditEventInput & { ts: string } } {
  const projectSlug = event.projectSlug ? validateProjectSlug(event.projectSlug) : 'global';
  const file = projectRuntimeAuditLedgerPath(hermesRoot, projectSlug);
  mkdirSync(dirname(file), { recursive: true });
  const entry = { ts: new Date().toISOString(), ...event, projectSlug };
  appendFileSync(file, `${JSON.stringify(entry)}\n`, 'utf8');
  refreshAuditAggregate(hermesRoot);
  return { accepted: true, path: file, aggregatePath: auditLedgerPath(hermesRoot), event: entry };
}

export function readAuditEvents(hermesRoot: string, limit = 50, projectSlug?: string): Array<Record<string, unknown>> {
  const safeLimit = Math.max(1, Math.min(500, limit));
  const projectEvents = projectSlug ? parseAuditLedger(projectRuntimeAuditLedgerPath(hermesRoot, projectSlug)) : [];
  const aggregateEvents = projectSlug && projectEvents.length
    ? projectEvents
    : parseAuditLedger(auditLedgerPath(hermesRoot));
  const filtered = projectSlug
    ? aggregateEvents.filter((event) => !event.projectSlug || event.projectSlug === projectSlug)
    : aggregateEvents;
  return filtered.slice(-safeLimit).reverse();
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

export function controlRoomHealth(hermesRoot: string, activeProject: string, databaseUrl: string): { status: string; activeProject: string; runtime: ReturnType<typeof runtimeStateSummary>; local: Record<string, boolean>; safe: boolean } {
  const rt = runtimeStateSummary();
  const local = {
    databaseConfigured: Boolean(databaseUrl),
    auditDirectory: existsSync(join(hermesRoot, 'audit')),
    backupDirectory: existsSync(join(hermesRoot, 'backups', 'postgresql')),
    n8nWorkflowDirectory: existsSync(join(hermesRoot, 'docs', 'guides', 'n8n')),
  };
  const safe = rt.autonomousExecution === false && rt.writeAccess === false;
  return { status: safe ? 'ok' : 'blocked', activeProject, runtime: rt, local, safe };
}

export function backupStatus(hermesRoot: string): { exists: boolean; count: number; newest: string | null; newestAgeHours: number | null } {
  const dir = join(hermesRoot, 'backups', 'postgresql');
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

// ========================================
// Learning Loop: Ingest audit events into Hermes memory
// ========================================
// n8n posts audit events to /api/audit/events. Beforehand we only appended to
// audit/ledger.jsonl (file). This bridge persists those events into memory
// (assistant_feedback / assistant_knowledge) at low trust tiers so Hermes v2
// stays aware of what n8n is doing without becoming canonical truth.
//
// Trust posture (sesuai HERMES_PM_QA_CLEAN_FULL_SUMMARY paragraf 20-21):
// - metadata_index (Tier 2) for ops_metrics
// - llm_general    (Tier 1) for n8n PASS answer summaries
// - feedback only  for tier decisions (BLOCKED / PM_REVIEW / DISCUSS)
// - never canonical, never overrides curated knowledge

export interface LearningLoopOutcome {
  enabled: boolean;
  feedbackInserted: number;
  knowledgeInserted: number;
  skipped: string[];
  errors: string[];
}

function isLearningLoopEnabled(): boolean {
  const flag = (process.env.HERMES_LEARNING_LOOP_ENABLED || 'true').toLowerCase().trim();
  return flag !== 'false' && flag !== '0' && flag !== 'off';
}

function pickQuestion(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  const candidates = [p.question, p.input, p.prompt, p.summary];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim().slice(0, 1000);
  }
  return null;
}

function pickAnswer(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  const candidates = [p.answer, p.output, p.response, p.content];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim().slice(0, 4000);
  }
  // OpenAI-style chat completion shape
  const choices = p.choices;
  if (Array.isArray(choices) && choices.length > 0) {
    const first = choices[0] as Record<string, unknown> | undefined;
    const msg = first?.message as Record<string, unknown> | undefined;
    if (msg && typeof msg.content === 'string') return msg.content.trim().slice(0, 4000);
  }
  return null;
}

export async function ingestAuditEventToMemory(
  databaseUrl: string,
  projectSlug: string,
  event: AuditEventInput & { ts?: string },
): Promise<LearningLoopOutcome> {
  const outcome: LearningLoopOutcome = { enabled: true, feedbackInserted: 0, knowledgeInserted: 0, skipped: [], errors: [] };
  if (!isLearningLoopEnabled()) {
    outcome.enabled = false;
    outcome.skipped.push('flag_disabled');
    return outcome;
  }
  if (!databaseUrl) {
    outcome.skipped.push('no_database_url');
    return outcome;
  }

  const slug = (event.projectSlug || projectSlug || 'my-monorepo').trim();
  const deps: MemoryDeps = { databaseUrl, projectSlug: slug, topic: 'project' };
  const eventType = String(event.eventType || '').toLowerCase();
  const severity = event.severity;
  const summary = String(event.summary || '').slice(0, 320);
  const payload = event.payload;

  const safeFeedback = async (
    feedbackType: 'challenge' | 'correction' | 'confirmation' | 'reuse' | 'reject',
    signal: string,
    detail: string,
  ): Promise<void> => {
    try {
      await storeFeedback(deps, {
        question: `[n8n:${event.source}:${eventType}] ${summary}`,
        feedbackType,
        signal,
        detail: detail.slice(0, 2000),
      });
      outcome.feedbackInserted += 1;
    } catch (err) {
      outcome.errors.push(`feedback_${signal}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const safeMetadata = async (topic: string, question: string, answer: string, confidence: number): Promise<void> => {
    try {
      await storeMetadataKnowledge(deps, {
        question,
        answer,
        topic,
        domain: 'ops_metrics',
        confidence,
        trustLabel: 'metadata_index',
        conversationTopic: 'project',
      });
      outcome.knowledgeInserted += 1;
    } catch (err) {
      outcome.errors.push(`metadata_${topic}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const safeGeneral = async (question: string, answer: string, confidence: number): Promise<void> => {
    try {
      await storeGeneralKnowledge(deps, {
        question,
        answer,
        domain: 'n8n_workflow',
        llmModel: 'n8n_compose',
        confidence,
      });
      outcome.knowledgeInserted += 1;
    } catch (err) {
      outcome.errors.push(`general: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const detailJson = (() => {
    try { return JSON.stringify({ severity, summary, payload }).slice(0, 1800); } catch { return summary; }
  })();

  switch (eventType) {
    case 'metrics':
    case 'metrics_blocked_health': {
      await safeFeedback('reuse', `token_burn_${severity}`, detailJson);
      const question = `n8n metrics snapshot ${slug}`;
      const answer = `severity=${severity}; ${summary}`;
      await safeMetadata('ops_metrics', question, answer, 50);
      break;
    }
    case 'blocked':
    case 'blocked_health_precheck':
    case 'pm_alert_placeholder': {
      await safeFeedback('challenge', 'tier_blocked', detailJson);
      outcome.skipped.push('knowledge_blocked_tier');
      break;
    }
    case 'pm_review': {
      await safeFeedback('challenge', 'tier_pm_review', detailJson);
      outcome.skipped.push('knowledge_pm_review_tier');
      break;
    }
    case 'discuss': {
      await safeFeedback('correction', 'tier_discuss', detailJson);
      outcome.skipped.push('knowledge_discuss_tier');
      break;
    }
    case 'pass':
    case 'answer': {
      await safeFeedback('reuse', 'tier_pass', detailJson);
      const question = pickQuestion(payload);
      const answer = pickAnswer(payload);
      if (question && answer) {
        await safeGeneral(question, answer, 50);
      } else {
        outcome.skipped.push('no_question_answer_in_payload');
      }
      break;
    }
    case 'project_import': {
      await safeFeedback('reuse', 'project_import', detailJson);
      break;
    }
    default: {
      await safeFeedback('reuse', `event_${eventType || 'unknown'}`, detailJson);
      break;
    }
  }

  return outcome;
}

export async function learningLoopStatus(
  databaseUrl: string,
  hermesRoot: string,
  projectSlug?: string,
): Promise<{
  enabled: boolean;
  status: 'synced' | 'degraded' | 'db_disconnected' | 'disabled';
  auditEventsLast24h: number;
  feedbackInsertedLast24h: number;
  knowledgeInsertedLast24h: number;
  lastEventTs: Record<string, string>;
  generatedAt: string;
}> {
  const enabled = isLearningLoopEnabled();
  const generatedAt = new Date().toISOString();
  const lastEventTs: Record<string, string> = {};

  let auditEventsLast24h = 0;
  try {
    const events = readAuditEvents(hermesRoot, 500);
    const cutoff = Date.now() - 24 * 3600 * 1000;
    for (const e of events) {
      const ts = typeof e.ts === 'string' ? Date.parse(e.ts) : NaN;
      if (!Number.isNaN(ts) && ts >= cutoff) {
        auditEventsLast24h += 1;
        const et = String(e.eventType || 'unknown');
        if (!lastEventTs[et]) lastEventTs[et] = String(e.ts);
      }
    }
  } catch {
    // ignore
  }

  if (!enabled) {
    return { enabled: false, status: 'disabled', auditEventsLast24h, feedbackInsertedLast24h: 0, knowledgeInsertedLast24h: 0, lastEventTs, generatedAt };
  }
  if (!databaseUrl) {
    return { enabled, status: 'db_disconnected', auditEventsLast24h, feedbackInsertedLast24h: 0, knowledgeInsertedLast24h: 0, lastEventTs, generatedAt };
  }

  try {
    const result = await withClient(databaseUrl, async (client) => {
      const params: Array<string> = [];
      const projectFilter = projectSlug ? ` AND p.slug = $${params.push(projectSlug)}` : '';
      const fb = await client.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM assistant_feedback f
         LEFT JOIN projects p ON p.id = f.project_id
         WHERE f.created_at > now() - interval '24 hours'
           AND (f.signal LIKE 'token_burn_%' OR f.signal LIKE 'tier_%' OR f.signal LIKE 'event_%' OR f.signal = 'project_import')
           ${projectFilter}`,
        params,
      );
      const kn = await client.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM assistant_knowledge k
         LEFT JOIN projects p ON p.id = k.project_id
         WHERE k.created_at > now() - interval '24 hours'
           AND k.trust_label IN ('metadata_index', 'llm_general')
           ${projectFilter}`,
        params,
      );
      return {
        feedbackInsertedLast24h: Number(fb.rows[0]?.total || 0),
        knowledgeInsertedLast24h: Number(kn.rows[0]?.total || 0),
      };
    });
    const synced = result.feedbackInsertedLast24h >= Math.floor(auditEventsLast24h * 0.5);
    return {
      enabled,
      status: synced ? 'synced' : 'degraded',
      auditEventsLast24h,
      feedbackInsertedLast24h: result.feedbackInsertedLast24h,
      knowledgeInsertedLast24h: result.knowledgeInsertedLast24h,
      lastEventTs,
      generatedAt,
    };
  } catch {
    return { enabled, status: 'db_disconnected', auditEventsLast24h, feedbackInsertedLast24h: 0, knowledgeInsertedLast24h: 0, lastEventTs, generatedAt };
  }
}
