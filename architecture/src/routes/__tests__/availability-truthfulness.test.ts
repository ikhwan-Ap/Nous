import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { routeGovernanceData } from '../governance-data-routes.js';
import { routeControlRoom } from '../control-room-routes.js';
import { routeProjectImport } from '../project-import-routes.js';

/**
 * Availability truthfulness: an unavailable dependency must never be reported as a
 * legitimate empty/zero result, and raw driver/log/path text must never reach a client.
 * Stable-code shape mirrors /api/lifecycle/overview: { state: 'unavailable', reason }.
 */

class MockResponse {
  statusCode = 0;
  headers: Record<string, string> = {};
  body = '';
  writeHead(statusCode: number, headers: Record<string, string> = {}) {
    this.statusCode = statusCode;
    this.headers = headers;
  }
  write(chunk = '') { this.body += String(chunk); return true; }
  end(body = '') { this.body += String(body); }
}

function mockRequest(method: string, url: string) {
  const req = new Readable({ read() { this.push(null); } });
  Object.assign(req, { method, url, headers: {} });
  return req as never;
}

const DRIVER_LEAK = /postgres:\/\/|ECONNREFUSED|password authentication|does not exist|EISDIR|ENOENT|C:\\|\/tmp\//i;

function governanceCtx(overrides: Record<string, unknown> = {}) {
  return {
    allowedOrigins: [],
    maxBodyBytes: 1024,
    nousRoot: 'root',
    databaseUrl: 'postgres://local',
    activeProjectSlug: 'nous',
    defaultProjectSlug: 'nous',
    mutationRateLimited: () => false,
    controlRoomDbUnavailable: () => false,
    wantsDebug: () => false,
    listControlRoomSessions: async () => [],
    validateAuditEvent: (body: any) => body,
    writeAuditEvent: (_root: string, event: any) => ({ accepted: true, event: { ...event, ts: 'now' } }),
    readAuditEvents: () => [],
    resolveProjectRoot: () => 'project-root',
    buildMdIndex: () => ({ files: [] }),
    recordImplementationEvent: () => ({ id: 'impl-1' }),
    readImplementationEvents: () => [],
    riskLogs: async () => [],
    getCodeIndex: () => ({ fileCount: 0, symbols: [], byKind: new Map(), loadedFrom: '' }),
    searchSourcesForTopic: () => [],
    searchSources: () => [],
    reconcileHighRisk: () => ({}),
    sanitizePromptInjection: (input: string) => ({ sanitized: input }),
    ...overrides,
  } as never;
}

async function callGovernance(url: string, overrides: Record<string, unknown> = {}) {
  const res = new MockResponse();
  const handled = await routeGovernanceData(mockRequest('GET', url), res as never, governanceCtx(overrides));
  assert.equal(handled, true);
  return res;
}

test('sessions: schema-missing database is 503 unavailable, never a legitimate empty list', async () => {
  const res = await callGovernance('/api/sessions', {
    controlRoomDbUnavailable: () => true,
    listControlRoomSessions: async () => { throw new Error('relation "workspace_sessions" does not exist'); },
  });
  assert.equal(res.statusCode, 503);
  const body = JSON.parse(res.body);
  assert.equal(body.state, 'unavailable');
  assert.equal(body.reason, 'sessions_schema_unavailable');
  assert.equal(body.schemaReady, undefined);
  assert.equal(body.warning, undefined);
  assert.doesNotMatch(res.body, DRIVER_LEAK);
});

test('sessions: unreachable database is 503 unavailable with no driver text', async () => {
  const res = await callGovernance('/api/sessions', {
    listControlRoomSessions: async () => { throw new Error('connect ECONNREFUSED postgres://user:pass@127.0.0.1:5432'); },
  });
  assert.equal(res.statusCode, 503);
  assert.deepEqual(JSON.parse(res.body), { state: 'unavailable', reason: 'sessions_read_failed', sessions: [] });
  assert.doesNotMatch(res.body, DRIVER_LEAK);
});

test('risk logs: unavailable database is 503 unavailable, never zero risk', async () => {
  const schema = await callGovernance('/api/risk/logs', {
    controlRoomDbUnavailable: () => true,
    riskLogs: async () => { throw new Error('relation "risk_heuristic_logs" does not exist'); },
  });
  assert.equal(schema.statusCode, 503);
  assert.equal(JSON.parse(schema.body).reason, 'risk_schema_unavailable');
  assert.doesNotMatch(schema.body, DRIVER_LEAK);

  const failed = await callGovernance('/api/risk/logs', {
    riskLogs: async () => { throw new Error('connect ECONNREFUSED postgres://user:pass@127.0.0.1:5432'); },
  });
  assert.equal(failed.statusCode, 503);
  assert.deepEqual(JSON.parse(failed.body), { state: 'unavailable', reason: 'risk_read_failed', logs: [] });
  assert.doesNotMatch(failed.body, DRIVER_LEAK);
});

test('audit events: an absent ledger is an explicit legitimate state, not a silent empty list', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-audit-absent-'));
  const res = await callGovernance('/api/audit/events?limit=5', { nousRoot: root });
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.deepEqual(body.events, []);
  assert.equal(body.ledger, 'absent');
});

test('audit events: a present ledger reports ready and keeps existing event shape', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-audit-ready-'));
  mkdirSync(join(root, 'audit'), { recursive: true });
  writeFileSync(join(root, 'audit', 'ledger.jsonl'), `${JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', source: 'test', eventType: 'a', severity: 'low', summary: 'one' })}\n`);
  const res = await callGovernance('/api/audit/events?limit=5', { nousRoot: root });
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.ledger, 'ready');
  assert.equal(body.events.length, 1);
  assert.equal(body.events[0].summary, 'one');
});

test('audit events: an unreadable ledger is 503 unavailable, never an empty ledger', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-audit-unreadable-'));
  mkdirSync(join(root, 'audit', 'ledger.jsonl'), { recursive: true });
  const res = await callGovernance('/api/audit/events?limit=5', { nousRoot: root });
  assert.equal(res.statusCode, 503);
  assert.deepEqual(JSON.parse(res.body), { state: 'unavailable', reason: 'audit_read_failed', events: [] });
  assert.doesNotMatch(res.body, DRIVER_LEAK);
});

test('audit events: malformed ledger lines expose no raw body', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-audit-malformed-'));
  mkdirSync(join(root, 'audit'), { recursive: true });
  writeFileSync(join(root, 'audit', 'ledger.jsonl'), '{"secretToken":"sk-live-should-never-surface"\n');
  const res = await callGovernance('/api/audit/events?limit=5', { nousRoot: root });
  assert.equal(res.statusCode, 200);
  assert.doesNotMatch(res.body, /sk-live-should-never-surface/);
  assert.doesNotMatch(res.body, /"raw"/);
  assert.equal(JSON.parse(res.body).events[0].malformed, true);
});

test('audit events: a case-variant project slug still finds its events', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-audit-slugcase-'));
  mkdirSync(join(root, 'audit'), { recursive: true });
  writeFileSync(join(root, 'audit', 'ledger.jsonl'), `${JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', projectSlug: 'demo', source: 'test', eventType: 'a', severity: 'low', summary: 'real event' })}\n`);
  const res = await callGovernance('/api/audit/events?projectSlug=DEMO', { nousRoot: root });
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.projectSlug, 'demo');
  assert.equal(body.events.length, 1);
});

test('audit events: a non-finite limit is a stable 400 and cannot bypass the cap', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-audit-limit-'));
  mkdirSync(join(root, 'audit'), { recursive: true });
  const line = (n: number) => JSON.stringify({ ts: `2026-01-01T00:00:0${n}.000Z`, source: 'test', eventType: 'a', severity: 'low', summary: `e${n}` });
  writeFileSync(join(root, 'audit', 'ledger.jsonl'), `${[0, 1, 2].map(line).join('\n')}\n`);

  // Number('abc') is NaN, which slips past Math.min(500, ...) and returns every event.
  for (const bad of ['abc', 'Infinity', '-Infinity']) {
    const res = await callGovernance(`/api/audit/events?limit=${bad}`, { nousRoot: root });
    assert.equal(res.statusCode, 400, `limit=${bad} must be rejected`);
    assert.deepEqual(JSON.parse(res.body), { state: 'unavailable', reason: 'invalid_limit', events: [] });
  }

  // A legitimate limit still reads normally.
  const ok = await callGovernance('/api/audit/events?limit=2', { nousRoot: root });
  assert.equal(ok.statusCode, 200);
  assert.equal(JSON.parse(ok.body).events.length, 2);

  // An omitted limit keeps the existing default.
  const omitted = await callGovernance('/api/audit/events', { nousRoot: root });
  assert.equal(omitted.statusCode, 200);
  assert.equal(JSON.parse(omitted.body).events.length, 3);
});

test('audit events: an invalid project slug is a stable 400, not a path-derived failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-audit-slug-'));
  const res = await callGovernance('/api/audit/events?projectSlug=..%2F..%2Fetc', { nousRoot: root });
  assert.equal(res.statusCode, 400);
  assert.deepEqual(JSON.parse(res.body), { state: 'unavailable', reason: 'invalid_project_slug', events: [] });
});

test('md index: an invalid project slug is rejected before filesystem resolution or writes', async () => {
  const calls: string[] = [];
  const res = await callGovernance('/api/md-index?projectSlug=..%2F..%2Fetc', {
    resolveProjectRoot: () => { calls.push('resolveProjectRoot'); return 'outside'; },
    buildMdIndex: () => { calls.push('buildMdIndex'); return { files: [] }; },
  });

  assert.equal(res.statusCode, 400);
  assert.deepEqual(JSON.parse(res.body), { state: 'unavailable', reason: 'invalid_project_slug' });
  assert.deepEqual(calls, []);
});

test('md index: an omitted project slug keeps the active project behavior', async () => {
  const seen: string[] = [];
  const res = await callGovernance('/api/md-index?refresh=1', {
    activeProjectSlug: 'nous',
    resolveProjectRoot: (_root: string, slug: string) => { seen.push(`resolve:${slug}`); return 'project-root'; },
    buildMdIndex: (input: { projectSlug: string }) => { seen.push(`build:${input.projectSlug}`); return { files: [] }; },
  });

  assert.equal(res.statusCode, 200);
  assert.deepEqual(seen, ['resolve:nous', 'build:nous']);
});

test('md index: validation and filesystem use the same normalized project slug', async () => {
  const seen: string[] = [];
  const res = await callGovernance('/api/md-index?projectSlug=%20DEMO%20&refresh=1', {
    resolveProjectRoot: (_root: string, slug: string) => { seen.push(`resolve:${slug}`); return 'project-root'; },
    buildMdIndex: (input: { projectSlug: string }) => { seen.push(`build:${input.projectSlug}`); return { files: [] }; },
  });

  assert.equal(res.statusCode, 200);
  assert.deepEqual(seen, ['resolve:demo', 'build:demo']);
});

test('md index: a valid cache is returned without rebuilding', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-md-index-ready-'));
  const registry = join(root, 'Nous', 'registry');
  mkdirSync(registry, { recursive: true });
  const cached = { projectSlug: 'nous', files: [{ path: 'README.md' }] };
  writeFileSync(join(registry, 'md-index.nous.json'), JSON.stringify(cached));
  let builds = 0;

  const res = await callGovernance('/api/md-index', {
    nousRoot: root,
    buildMdIndex: () => { builds += 1; return { files: [] }; },
  });

  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), cached);
  assert.equal(builds, 0);
});

test('md index: a corrupt cache is unavailable without leaking parser or local path text', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-md-index-corrupt-'));
  const registry = join(root, 'Nous', 'registry');
  mkdirSync(registry, { recursive: true });
  writeFileSync(join(registry, 'md-index.nous.json'), '{"secretToken":"sk-live-never-surface"');

  const res = await callGovernance('/api/md-index', { nousRoot: root });

  assert.equal(res.statusCode, 503);
  assert.deepEqual(JSON.parse(res.body), { state: 'unavailable', reason: 'md_index_read_failed' });
  assert.doesNotMatch(res.body, DRIVER_LEAK);
  assert.doesNotMatch(res.body, /secretToken|sk-live-never-surface|JSON|position/i);
});

test('md index: an unreadable cache is unavailable without leaking its local path', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-md-index-unreadable-'));
  mkdirSync(join(root, 'Nous', 'registry', 'md-index.nous.json'), { recursive: true });

  const res = await callGovernance('/api/md-index', { nousRoot: root });

  assert.equal(res.statusCode, 503);
  assert.deepEqual(JSON.parse(res.body), { state: 'unavailable', reason: 'md_index_read_failed' });
  assert.doesNotMatch(res.body, DRIVER_LEAK);
});

function projectCtx(overrides: Record<string, unknown> = {}) {
  return {
    allowedOrigins: [],
    maxBodyBytes: 1024,
    nousRoot: 'root',
    databaseUrl: 'postgres://local',
    activeProjectSlug: 'nous',
    mutationRateLimited: () => false,
    controlRoomDbUnavailable: () => false,
    projectLabel: (slug: string) => slug,
    detectProjectStack: () => ({ stack: 'typescript', rootExists: true }),
    listControlRoomProjects: async () => [{ slug: 'nous', name: 'Nous', topicCount: 3 }],
    projectsRoot: () => 'projects-root',
    validateProjectImport: (body: any) => body,
    validateProjectPathImport: (body: any) => body,
    buildProjectImportFromPath: () => ({}),
    importProject: async () => ({}),
    writeAuditEvent: () => ({ accepted: true }),
    ...overrides,
  } as never;
}

async function callProjects(overrides: Record<string, unknown> = {}) {
  const res = new MockResponse();
  const handled = await routeProjectImport(mockRequest('GET', '/api/projects'), res as never, projectCtx(overrides));
  assert.equal(handled, true);
  return res;
}

test('projects: a readable database reports counted topic counts', async () => {
  const res = await callProjects();
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.topicCounts, 'available');
  assert.equal(body.projects[0].topicCount, 3);
});

test('projects: an unavailable database keeps the project list but never claims zero topics', async () => {
  const res = await callProjects({
    controlRoomDbUnavailable: () => true,
    listControlRoomProjects: async () => { throw new Error('relation "projects" does not exist'); },
  });
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.projects.length, 1);
  assert.equal(body.projects[0].slug, 'nous');
  assert.equal(body.projects[0].topicCount, null);
  assert.equal(body.topicCounts, 'unavailable');
  assert.equal(body.degraded, 'project_topics_unavailable');
  assert.equal(body.warning, undefined);
  assert.doesNotMatch(res.body, DRIVER_LEAK);
});

test('projects: null topic counts from the merged provider are reported as unavailable', async () => {
  const res = await callProjects({ listControlRoomProjects: async () => [{ slug: 'nous', topicCount: null }] });
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).topicCounts, 'unavailable');
});

test('projects: an empty list never vacuously claims topic counts are available', async () => {
  // An empty array satisfies every() vacuously; only the provider knows DB availability.
  const res = await callProjects({ listControlRoomProjects: async () => ({ projects: [], topicCountsAvailable: false }) });
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.deepEqual(body.projects, []);
  assert.equal(body.topicCounts, 'unavailable');
  assert.equal(body.degraded, 'project_topics_unavailable');
});

test('projects: a static-only listing stays legitimate when the database is unavailable', async () => {
  const res = await callProjects({
    listControlRoomProjects: async () => ({ projects: [{ slug: 'nous', name: 'Nous', topicCount: null }], topicCountsAvailable: false }),
  });
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.projects.length, 1);
  assert.equal(body.projects[0].slug, 'nous');
  assert.equal(body.topicCounts, 'unavailable');
});

test('projects: a hard provider failure is 503 unavailable with no driver text', async () => {
  const res = await callProjects({ listControlRoomProjects: async () => { throw new Error('connect ECONNREFUSED postgres://user:pass@127.0.0.1:5432'); } });
  assert.equal(res.statusCode, 503);
  assert.deepEqual(JSON.parse(res.body), { state: 'unavailable', reason: 'projects_read_failed', projects: [] });
  assert.doesNotMatch(res.body, DRIVER_LEAK);
});

function controlRoomCtx(overrides: Record<string, unknown> = {}) {
  return {
    allowedOrigins: [],
    nousRoot: 'root',
    databaseUrl: 'postgres://local',
    activeProjectSlug: 'nous',
    n8nBaseUrl: 'http://127.0.0.1:1',
    n8nApiKey: '',
    n8nStatusCache: { at: 0, ttlMs: 10_000, value: null },
    controlRoomHealth: () => ({ status: 'ok', database: { configured: true, state: 'unprobed' } }),
    backupStatus: () => ({ exists: false, count: 0 }),
    controlRoomDbUnavailable: () => false,
    ...overrides,
  } as never;
}

test('control-room health: an inspection failure is 503 unavailable, never a healthy report', async () => {
  const res = new MockResponse();
  const handled = await routeControlRoom(mockRequest('GET', '/api/control-room/health'), res as never, controlRoomCtx({
    backupStatus: () => { throw new Error('EACCES: permission denied, scandir C:\\nous\\backups'); },
  }));
  assert.equal(handled, true);
  assert.equal(res.statusCode, 503);
  assert.deepEqual(JSON.parse(res.body), { state: 'unavailable', reason: 'health_read_failed' });
  assert.doesNotMatch(res.body, DRIVER_LEAK);
});

test('control-room health: a successful probe still carries the database availability label', async () => {
  const res = new MockResponse();
  await routeControlRoom(mockRequest('GET', '/api/control-room/health'), res as never, controlRoomCtx());
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).database.state, 'unprobed');
});

test('server: merged project listing withholds topic counts when the database is unavailable', () => {
  const source = readFileSync(join(import.meta.dirname, '..', '..', 'server.ts'), 'utf8');
  const start = source.indexOf('async function listProjectsWithProfiles');
  assert.ok(start > 0);
  const body = source.slice(start, source.indexOf('\n}', start));
  assert.match(body, /topicCount: dbAvailable \? 0 : null/);
  assert.doesNotMatch(body, /topicCount: 0,/);
});
