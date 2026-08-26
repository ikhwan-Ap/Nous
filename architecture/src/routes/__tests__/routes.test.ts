import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { routeAlerts } from '../alerts-routes.js';
import { routeExecutor } from '../executor-pool-routes.js';
import { routeProjectIntel } from '../project-intel-routes.js';
import { routeGovernance } from '../governance-routes.js';
import { routeDashboard } from '../dashboard-routes.js';
import { routeGovernanceData } from '../governance-data-routes.js';
import { routeControlRoom } from '../control-room-routes.js';
import { routeArtifacts } from '../artifact-routes.js';
import { routeBrowseDirs } from '../browse-dirs-routes.js';
import { routeProjectImport } from '../project-import-routes.js';
import { routeBrowser } from '../browser-routes.js';
import { routeBrowserTasks } from '../browser-tasks-routes.js';
import { routeEvents } from '../events-routes.js';
import { nousBus } from '../../lib/events/bus.js';
import { createSessionProjectBindingStore } from '../../lib/server/session-project-binding.js';

const sourceRoot = join(import.meta.dirname, '..');

test('routes: storage summary queries the feedbacks table', () => {
  const source = readFileSync(join(sourceRoot, 'governance-data-routes.ts'), 'utf8');
  assert.match(source, /FROM feedbacks f JOIN projects/);
  assert.doesNotMatch(source, /FROM feedback f JOIN projects/);
});

test('server initializes browser tasks schema once before reconciliation', () => {
  const source = readFileSync(join(sourceRoot, '..', 'server.ts'), 'utf8');
  assert.equal(source.match(/ensureBrowserTasksTable\(env\.NOUS_DATABASE_URL\)/g)?.length, 1);
  assert.match(source, /if \(!result\.ok\)[\s\S]*?return;[\s\S]*?reconcileStaleLocks/);
});

test('server SSE route is behind existing auth prefixes and generic 500s stay bounded', () => {
  const source = readFileSync(join(sourceRoot, '..', 'server.ts'), 'utf8');
  assert.match(source, /PROTECTED_PREFIXES = \[[^\]]*\/api\/events/);
  // Startup serves no request, so it has no session: it must scope cleanup to
  // the configured project identity and never invent one.
  assert.match(source, /cleanupOldSelections\([^)]*configuredProjectSlug/);
  assert.doesNotMatch(source, /cleanupOldSelections\([^)]*\|\| 'nous'/);
  const catchIdx = source.indexOf("})().catch((err) => {");
  assert.ok(catchIdx > 0);
  const catchBody = source.slice(catchIdx, catchIdx + 700);
  assert.match(catchBody, /HttpError/);
  assert.doesNotMatch(catchBody, /res\.end\(JSON\.stringify\(\{ error: \{ message \}\}\)\);/);
});

class MockResponse {
  statusCode = 0;
  headers: Record<string, string> = {};
  body = '';

  writeHead(statusCode: number, headers: Record<string, string> = {}) {
    this.statusCode = statusCode;
    this.headers = headers;
  }

  write(chunk = '') {
    this.body += String(chunk);
    return true;
  }

  end(body = '') {
    this.body += String(body);
  }
}

function mockRequest(method: string, url: string, body?: unknown) {
  const raw = body === undefined ? '' : JSON.stringify(body);
  let sent = false;
  const req = new Readable({
    read() {
      if (sent) return;
      sent = true;
      if (raw) this.push(Buffer.from(raw));
      this.push(null);
    },
  });
  Object.assign(req, {
    method,
    url,
    headers: raw ? {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(raw)),
    } : {},
  });
  return req as never;
}

function trackedBodyRequest(method: string, url: string, body: unknown) {
  const request = mockRequest(method, url, body) as any;
  let bodyRead = false;
  const originalOn = request.on.bind(request);
  request.on = (event: string, listener: (...args: any[]) => void) => {
    if (event === 'data' || event === 'end') bodyRead = true;
    return originalOn(event, listener);
  };
  return { request: request as never, bodyRead: () => bodyRead };
}

test('routes: events stream emits executor SSE payloads', async () => {
  const req = mockRequest('GET', '/api/events/stream') as Readable;
  const res = new MockResponse();
  // The stream is bound to the server-owned active project, and only events
  // carrying that same explicit project binding are delivered.
  const handled = await routeEvents(req as never, res as never, { allowedOrigins: [], activeProjectSlug: 'nous' });

  assert.equal(handled, true);
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['Content-Type'], /text\/event-stream/);

  nousBus.broadcast({
    eventType: 'executor:complete',
    source: 'executor-pool',
    subjectType: 'executor_job',
    subjectId: 'job-1',
    projectId: 'nous',
    payload: { jobId: 'job-1', status: 'finished' },
  } as never);

  assert.match(res.body, /data: /);
  assert.match(res.body, /executor:complete/);
  assert.match(res.body, /job-1/);
  req.destroy();
});

test('routes: browser mutations reject caller-minted approvals before reading the body', async () => {
  const ctx = { allowedOrigins: [], databaseUrl: '', nousRoot: process.cwd(), projectSlug: 'nous', maxBodyBytes: 4096 };
  const attempts = [
    ['/api/browser/navigate', { sessionId: 'forged-session', targetId: 'forged-target', url: 'http://localhost:3000/forged', approvalId: 'caller-minted' }],
    ['/api/browser/select-mode', { sessionId: 'forged-session', targetId: 'forged-target', approvalId: 'caller-minted' }],
    ['/api/browser/tasks', { selectionId: 'forged-selection', instruction: 'persist this unapproved task', approvalId: 'caller-minted' }],
  ] as const;

  for (const [url, body] of attempts) {
    const tracked = trackedBodyRequest('POST', url, body);
    const res = new MockResponse();
    const handled = await routeBrowser(tracked.request, res as never, ctx);

    assert.equal(handled, true, url);
    assert.equal(res.statusCode, 403, url);
    assert.match(res.body, /MUTATION_APPROVAL_UNAVAILABLE/, url);
    assert.equal(tracked.bodyRead(), false, `${url} must reject before reading caller fields`);
  }
});

test('routes: browser status and connect reject legacy attach args', async () => {
  const ctx = { allowedOrigins: [], databaseUrl: '', nousRoot: process.cwd(), projectSlug: 'nous', maxBodyBytes: 4096 };

  const statusRes = new MockResponse();
  const statusHandled = await routeBrowser(mockRequest('GET', '/api/browser/status'), statusRes as never, ctx);
  assert.equal(statusHandled, true);
  assert.equal(statusRes.statusCode, 200);
  assert.match(statusRes.body, /"sessions"/);

  const connectRes = new MockResponse();
  const connectHandled = await routeBrowser(mockRequest('POST', '/api/browser/connect', {
    controlledMarker: 'testmarkr123456',
    wsEndpoint: 'http://example.com:9222',
  }), connectRes as never, ctx);
  assert.equal(connectHandled, true);
  assert.equal(connectRes.statusCode, 400);
  assert.match(connectRes.body, /BROWSER_INVALID_ARGUMENT/);

  const portRes = new MockResponse();
  const portHandled = await routeBrowser(mockRequest('POST', '/api/browser/connect', {
    port: 70000,
  }), portRes as never, ctx);
  assert.equal(portHandled, true);
  assert.equal(portRes.statusCode, 400);
  assert.match(portRes.body, /BROWSER_INVALID_ARGUMENT/);

  const screenshotRes = new MockResponse();
  const screenshotHandled = await routeBrowser(mockRequest('POST', '/api/browser/screenshot', {}), screenshotRes as never, ctx);
  assert.equal(screenshotHandled, true);
  assert.equal(screenshotRes.statusCode, 410);
  assert.match(screenshotRes.body, /FEATURE_REMOVED/);

  const selectModeRes = new MockResponse();
  const selectModeHandled = await routeBrowser(mockRequest('POST', '/api/browser/select-mode', {}), selectModeRes as never, ctx);
  assert.equal(selectModeHandled, true);
  assert.equal(selectModeRes.statusCode, 403);
  assert.match(selectModeRes.body, /MUTATION_APPROVAL_UNAVAILABLE/);
});

test('routes: browser-task actions reject caller-supplied PM approval', async () => {
  const res = new MockResponse();
  const handled = await routeBrowserTasks(mockRequest('POST', '/api/browser-tasks/task-1/actions', {
    action: 'claim',
    pmApproved: true,
    agentId: 'agent-1',
    agentName: 'agent',
    sessionId: 'session-1',
  }), res as never, {
    allowedOrigins: [],
    databaseUrl: 'db',
    maxBodyBytes: 4096,
    projectSlug: 'nous',
  });

  assert.equal(handled, true);
  assert.equal(res.statusCode, 403);
  assert.match(res.body, /MUTATION_APPROVAL_UNAVAILABLE/);
});

test('routes: executor pool mutation is disabled regardless of caller PM approval', async () => {
  let runCalls = 0;
  const res = new MockResponse();
  const handled = await routeExecutor(mockRequest('POST', '/api/executor-pool/run', {
    task: 'mutate',
    pmApproved: true,
    approvalScope: 'anything',
  }), res as never, {
    allowedOrigins: [],
    listPersistedExecutorJobs: async () => [],
    getPersistedExecutorJob: async () => null,
    runExecutorPool: async () => { runCalls++; throw new Error('must not run'); },
    persistExecutorPoolRun: async () => { throw new Error('must not persist'); },
  });

  assert.equal(handled, true);
  assert.equal(res.statusCode, 403);
  assert.match(res.body, /MUTATION_APPROVAL_UNAVAILABLE/);
  assert.equal(runCalls, 0);
});

test('routes: former external-worker paths have no direct handler', async () => {
  for (const [method, url] of [
    ['GET', '/api/external-workers/status'],
    ['POST', '/api/external-workers/wiring-update'],
  ]) {
    const res = new MockResponse();
    assert.equal(await routeExecutor(mockRequest(method, url), res as never, { allowedOrigins: [] }), false, url);
    assert.equal(res.statusCode, 0, url);
  }
});

test('routes: executor pool GET surface is disabled', async () => {
  const listRes = new MockResponse();
  const listHandled = await routeExecutor(mockRequest('GET', '/api/executor-pool/jobs'), listRes as never, {
    allowedOrigins: [],
    listPersistedExecutorJobs: async () => [{ id: 'job-1' }],
    getPersistedExecutorJob: async () => null,
  });
  assert.equal(listHandled, false);
  assert.equal(listRes.statusCode, 0);
  assert.equal(listRes.body, '');

  const getRes = new MockResponse();
  const getHandled = await routeExecutor(mockRequest('GET', '/api/executor-pool/jobs/job-1'), getRes as never, {
    allowedOrigins: [],
    listPersistedExecutorJobs: async () => [],
    getPersistedExecutorJob: async (id: string) => ({ id }),
  });
  assert.equal(getHandled, false);
  assert.equal(getRes.statusCode, 0);
  assert.equal(getRes.body, '');
});

test('routes: project intel graphify status and build preserve responses', async () => {
  const baseCtx = {
    allowedOrigins: [],
    maxBodyBytes: 1024,
    nousRoot: 'root',
    nousRepoRoot: 'repo',
    databaseUrl: '',
    activeProjectSlug: 'app',
    mutationRateLimited: () => false,
    projectRoot: (slug: string) => slug === 'known' ? 'known-root' : null,
    defaultProjectRepoRoot: () => 'repo',
    projectProfile: () => null,
    checkGraphifyStatus: async () => ({ available: true, version: 'test', installHint: '' }),
    graphifyOutputDir: () => 'missing',
    graphifyViewDto: () => ({ ok: false as const, reason: 'graphify_view_invalid_project' as const }),
    runGraphifyQuery: async () => ({ question: 'q', answer: 'a', nodes: [], graphPath: 'g' }),
    generateGraphifyNotes: () => ({ projectSlug: 'app', notesDir: 'n', files: [], counts: { modules: 0, routes: 0, components: 0, services: 0, callflows: 0 } }),
    runGraphifyBuild: async () => ({ slug: 'app', nodes: 0, edges: 0 }),
    buildProjectImportFromPath: () => ({ slug: 'app', name: 'app', topics: [] }),
    importProject: async () => ({ slug: 'app', topics: [] }),
    writeAuditEvent: (_root: string, event: any) => ({ accepted: true, event }),
  };

  const statusRes = new MockResponse();
  const statusHandled = await routeProjectIntel(mockRequest('GET', '/api/graphify/status?projectSlug=app'), statusRes as never, baseCtx);
  assert.equal(statusHandled, true);
  assert.equal(statusRes.statusCode, 200);
  assert.match(statusRes.body, /available/);

  let imported = false;
  const buildRes = new MockResponse();
  const buildHandled = await routeProjectIntel(mockRequest('POST', '/api/projects/build-graphify', { projectSlug: 'new-app', path: 'repo' }), buildRes as never, {
    ...baseCtx,
    importProject: async () => { imported = true; return { slug: 'new-app', topics: [] }; },
  });
  assert.equal(buildHandled, true);
  assert.equal(buildRes.statusCode, 200);
  assert.equal(imported, true);
  assert.match(buildRes.body, /"imported":true/);
});

test('routes: graphify build uses one canonical slug across project lookup, profile, build, and import', async () => {
  const seen: Array<[string, string]> = [];
  const res = new MockResponse();
  const handled = await routeProjectIntel(mockRequest('POST', '/api/projects/build-graphify', {
    projectSlug: '  sample-project  ',
    path: 'sample-root',
  }), res as never, {
    allowedOrigins: [],
    maxBodyBytes: 1024,
    nousRoot: 'root',
    nousRepoRoot: 'repo',
    databaseUrl: 'db',
    activeProjectSlug: 'app',
    mutationRateLimited: () => false,
    projectRoot: (slug: string) => { seen.push(['projectRoot', slug]); return null; },
    defaultProjectRepoRoot: () => 'repo',
    projectProfile: (slug: string) => { seen.push(['projectProfile', slug]); return null; },
    checkGraphifyStatus: async () => ({ available: true, version: 'test' }),
    graphifyOutputDir: () => 'missing',
    graphifyViewDto: () => ({ ok: false as const, reason: 'graphify_view_invalid_project' as const }),
    runGraphifyQuery: async () => ({ question: 'q', answer: 'a', nodes: [], graphPath: 'g' }),
    generateGraphifyNotes: () => ({ projectSlug: 'app', notesDir: 'n', files: [], counts: { modules: 0, routes: 0, components: 0, services: 0, callflows: 0 } }),
    runGraphifyBuild: async (_root: string, _path: string, slug: string) => { seen.push(['runGraphifyBuild', slug]); return { slug, nodes: 0, edges: 0 }; },
    buildProjectImportFromPath: (_root: string, input: { path: string; slug: string; name: string }) => { seen.push(['buildProjectImportFromPath', input.slug]); return { slug: input.slug, name: input.name, topics: [] }; },
    importProject: async (_db: string, input: any) => { seen.push(['importProject', input.slug]); return { slug: input.slug, topics: [] }; },
    writeAuditEvent: (_root: string, event: any) => ({ accepted: true, event }),
  });

  assert.equal(handled, true);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(seen, [
    ['projectRoot', 'sample-project'],
    ['projectProfile', 'sample-project'],
    ['runGraphifyBuild', 'sample-project'],
    ['buildProjectImportFromPath', 'sample-project'],
    ['importProject', 'sample-project'],
  ]);
});

test('routes: graphify build rejects invalid slug before project or Graphify side effects', async () => {
  const calls: string[] = [];
  const mark = (name: string) => { calls.push(name); };
  const res = new MockResponse();
  const handled = await routeProjectIntel(mockRequest('POST', '/api/projects/build-graphify', {
    projectSlug: 'invalid slug',
    path: 'sample-root',
  }), res as never, {
    allowedOrigins: [],
    maxBodyBytes: 1024,
    nousRoot: 'root',
    nousRepoRoot: 'repo',
    databaseUrl: 'db',
    activeProjectSlug: 'app',
    mutationRateLimited: () => false,
    projectRoot: () => { mark('projectRoot'); return null; },
    defaultProjectRepoRoot: () => { mark('defaultProjectRepoRoot'); return 'repo'; },
    projectProfile: () => { mark('projectProfile'); return null; },
    checkGraphifyStatus: async () => ({ available: true, version: 'test' }),
    graphifyOutputDir: () => 'missing',
    graphifyViewDto: () => ({ ok: false as const, reason: 'graphify_view_invalid_project' as const }),
    runGraphifyQuery: async () => ({ question: 'q', answer: 'a', nodes: [], graphPath: 'g' }),
    generateGraphifyNotes: () => ({ projectSlug: 'app', notesDir: 'n', files: [], counts: { modules: 0, routes: 0, components: 0, services: 0, callflows: 0 } }),
    runGraphifyBuild: async () => { mark('runGraphifyBuild'); return {}; },
    buildProjectImportFromPath: () => { mark('buildProjectImportFromPath'); return { slug: 'app', name: 'app', topics: [] }; },
    importProject: async () => { mark('importProject'); return { slug: 'app' }; },
    writeAuditEvent: (_root: string, event: any) => { mark('writeAuditEvent'); return { accepted: true, event }; },
  });

  assert.equal(handled, true);
  assert.equal(res.statusCode, 400);
  assert.match(res.body, /invalid slug/);
  assert.deepEqual(calls, []);
});

test('routes: graphify import uses one canonical slug across project lookup, profile, build, and import', async () => {
  const seen: Array<[string, string]> = [];
  const res = new MockResponse();
  const handled = await routeProjectIntel(mockRequest('POST', '/api/projects/import-graphify', {
    projectSlug: '  sample-project  ',
  }), res as never, {
    allowedOrigins: [],
    maxBodyBytes: 1024,
    nousRoot: 'root',
    nousRepoRoot: 'repo',
    databaseUrl: 'db',
    activeProjectSlug: 'app',
    mutationRateLimited: () => false,
    projectRoot: (slug: string) => { seen.push(['projectRoot', slug]); return 'sample-root'; },
    defaultProjectRepoRoot: () => 'repo',
    projectProfile: (slug: string) => { seen.push(['projectProfile', slug]); return null; },
    checkGraphifyStatus: async () => ({ available: true, version: 'test' }),
    graphifyOutputDir: () => 'missing',
    graphifyViewDto: () => ({ ok: false as const, reason: 'graphify_view_invalid_project' as const }),
    runGraphifyQuery: async () => ({ question: 'q', answer: 'a', nodes: [], graphPath: 'g' }),
    generateGraphifyNotes: () => ({ projectSlug: 'app', notesDir: 'n', files: [], counts: { modules: 0, routes: 0, components: 0, services: 0, callflows: 0 } }),
    runGraphifyBuild: async (_root: string, _path: string, slug: string) => { seen.push(['runGraphifyBuild', slug]); return { slug, nodes: 0, edges: 0 }; },
    buildProjectImportFromPath: (_root: string, input: { path: string; slug: string; name: string }) => { seen.push(['buildProjectImportFromPath', input.slug]); return { slug: input.slug, name: input.name, topics: [] }; },
    importProject: async (_db: string, input: any) => { seen.push(['importProject', input.slug]); return { slug: input.slug, topics: [] }; },
    writeAuditEvent: (_root: string, event: any) => ({ accepted: true, event }),
  });

  assert.equal(handled, true);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(seen, [
    ['projectRoot', 'sample-project'],
    ['projectProfile', 'sample-project'],
    ['runGraphifyBuild', 'sample-project'],
    ['buildProjectImportFromPath', 'sample-project'],
    ['importProject', 'sample-project'],
  ]);
});

test('routes: graphify import rejects invalid slug before project or Graphify side effects', async () => {
  const calls: string[] = [];
  const mark = (name: string) => { calls.push(name); };
  const res = new MockResponse();
  const handled = await routeProjectIntel(mockRequest('POST', '/api/projects/import-graphify', {
    projectSlug: 'invalid slug',
  }), res as never, {
    allowedOrigins: [],
    maxBodyBytes: 1024,
    nousRoot: 'root',
    nousRepoRoot: 'repo',
    databaseUrl: 'db',
    activeProjectSlug: 'app',
    mutationRateLimited: () => false,
    projectRoot: () => { mark('projectRoot'); return 'sample-root'; },
    defaultProjectRepoRoot: () => { mark('defaultProjectRepoRoot'); return 'repo'; },
    projectProfile: () => { mark('projectProfile'); return null; },
    checkGraphifyStatus: async () => ({ available: true, version: 'test' }),
    graphifyOutputDir: () => 'missing',
    graphifyViewDto: () => ({ ok: false as const, reason: 'graphify_view_invalid_project' as const }),
    runGraphifyQuery: async () => ({ question: 'q', answer: 'a', nodes: [], graphPath: 'g' }),
    generateGraphifyNotes: () => ({ projectSlug: 'app', notesDir: 'n', files: [], counts: { modules: 0, routes: 0, components: 0, services: 0, callflows: 0 } }),
    runGraphifyBuild: async () => { mark('runGraphifyBuild'); return {}; },
    buildProjectImportFromPath: () => { mark('buildProjectImportFromPath'); return { slug: 'app', name: 'app', topics: [] }; },
    importProject: async () => { mark('importProject'); return { slug: 'app' }; },
    writeAuditEvent: (_root: string, event: any) => { mark('writeAuditEvent'); return { accepted: true, event }; },
  });

  assert.equal(handled, true);
  assert.equal(res.statusCode, 400);
  assert.match(res.body, /invalid slug/);
  assert.deepEqual(calls, []);
});

test('routes: governance health and project handlers preserve responses', async () => {
  // The active project is bound per session, not per process: this context
  // carries the same bounded store the server wires in.
  const sessionBindings = createSessionProjectBindingStore();
  const ctx = {
    allowedOrigins: [],
    databaseUrl: '',
    nousRoot: 'root',
    defaultProjectSlug: 'nous',
    maxBodyBytes: 1024,
    sessionBindings,
    projectProfile: () => ({ gates: [{ name: 'Runtime', status: 'NOT_ENABLED', level: 'r' as const, dynamic: 'runtime' }] }),
    runtimeStateSummary: () => ({ runtime: 'NOT_ENABLED', mode: 'READ_ONLY', autonomousExecution: false, writeAccess: false }),
    runtimeLabel: () => 'NOT_ENABLED',
    runtimeMode: () => 'READ_ONLY',
    projectLabel: (slug: string) => slug.toUpperCase(),
    listKnownProjects: () => [{ slug: 'nous' }, { slug: 'sample-project' }],
    isKnownProject: (slug: string) => ['nous', 'sample-project'].includes(slug),
    resolveSession: async () => ({ sessionToken: 's', projectSlug: 'nous', source: 'test', reason: 'test', session: null }),
    switchWorkspaceProject: async (_token: string, slug: string) => ({ activeProject: slug, activeBranch: null, eventSource: 'test' }),
    extractSessionToken: () => 's',
  };
  const activeProjectFor = (token: string) => sessionBindings.get(token) ?? 'nous';

  const healthRes = new MockResponse();
  const healthHandled = await routeGovernance(mockRequest('GET', '/api/health'), healthRes as never, ctx);
  assert.equal(healthHandled, true);
  assert.equal(healthRes.statusCode, 200);
  assert.match(healthRes.body, /NOT_ENABLED/);
  assert.equal('llm' in JSON.parse(healthRes.body), false);

  const switchRes = new MockResponse();
  const switchHandled = await routeGovernance(mockRequest('POST', '/api/project', { slug: 'sample-project', confirm: true }), switchRes as never, ctx);
  assert.equal(switchHandled, true);
  assert.equal(switchRes.statusCode, 200);
  // The switch lands on the requesting session's binding, not a shared global.
  assert.equal(activeProjectFor('s'), 'sample-project');
});

test('routes: dashboard smoke, shell, static, and settings handlers preserve responses', async () => {
  const ctx = {
    allowedOrigins: [],
    maxBodyBytes: 1024,
    activeProjectSlug: 'nous',
    defaultProjectSlug: 'nous',
    landingHtml: () => '<html>landing</html>',
    smokeSummaryPayload: (slug: string) => ({ slug, ok: true }),
    smokeChecklistSummary: (slug: string) => ({ slug, checklist: [] }),
    smokeChecklistV2Payload: (slug: string) => ({ slug, sections: [] }),
    toggleSmokeChecklistItem: () => ({ updated: true }),
    updateSmokeChecklistNotes: () => ({ updated: true }),
    updateSmokeChecklistSignoff: () => ({ updated: true }),
    dashboardPlansPayload: () => ({ plans: [] }),
    dashboardEvidencePayload: () => ({ items: [] }),
    dashboardSettingsPayload: () => ({ runtime: 'test' }),
  };

  const landingRes = new MockResponse();
  const landingHandled = await routeDashboard(mockRequest('GET', '/'), landingRes as never, ctx);
  assert.equal(landingHandled, true);
  assert.equal(landingRes.statusCode, 200);
  assert.match(landingRes.body, /landing/);

  // Legacy static /dashboard paths NOT handled
  const dashboardRes = new MockResponse();
  const dashboardHandled = await routeDashboard(mockRequest('GET', '/dashboard'), dashboardRes as never, ctx);
  assert.equal(dashboardHandled, false);
  assert.equal(dashboardRes.statusCode, 0);

  const dashboardSlashRes = new MockResponse();
  const dashboardSlashHandled = await routeDashboard(mockRequest('GET', '/dashboard/'), dashboardSlashRes as never, ctx);
  assert.equal(dashboardSlashHandled, false);
  assert.equal(dashboardSlashRes.statusCode, 0);

  const staticRes = new MockResponse();
  const staticHandled = await routeDashboard(mockRequest('GET', '/dashboard/dashboard.css'), staticRes as never, ctx);
  assert.equal(staticHandled, false);
  assert.equal(staticRes.statusCode, 0);

  const summaryRes = new MockResponse();
  const summaryHandled = await routeDashboard(mockRequest('GET', '/api/smoke/summary?projectSlug=sample-project'), summaryRes as never, ctx);
  assert.equal(summaryHandled, true);
  assert.equal(summaryRes.statusCode, 200);
  assert.match(summaryRes.body, /sample-project/);

  const toggleRes = new MockResponse();
  const toggleHandled = await routeDashboard(mockRequest('POST', '/api/smoke/checklist/toggle', { sectionId: 's', groupLabel: 'g', itemIndex: 0, checked: true }), toggleRes as never, ctx);
  assert.equal(toggleHandled, true);
  assert.equal(toggleRes.statusCode, 200);
  assert.match(toggleRes.body, /updated/);

  const settingsRes = new MockResponse();
  const settingsHandled = await routeDashboard(mockRequest('GET', '/api/dashboard/settings'), settingsRes as never, ctx);
  assert.equal(settingsHandled, true);
  assert.equal(settingsRes.statusCode, 200);
  assert.match(settingsRes.body, /runtime/);
});


test('routes: governance data sessions and audit handlers preserve responses', async () => {
  const byKind = new Map<string, Set<string>>([['permission', new Set(['records.read'])]]);
  const ctx = {
    allowedOrigins: [],
    maxBodyBytes: 1024,
    nousRoot: 'root',
    databaseUrl: 'postgres://local',
    activeProjectSlug: 'nous',
    defaultProjectSlug: 'nous',
    mutationRateLimited: () => false,
    controlRoomDbUnavailable: () => false,
    wantsDebug: () => false,
    listControlRoomSessions: async () => [{ sessionToken: 'secret', redactedToken: 'redacted', activeProject: 'nous', eventSource: 'test', expiresAt: 'later' }],
    validateAuditEvent: (body: any) => body,
    writeAuditEvent: (_root: string, event: any) => ({ accepted: true, event: { ...event, ts: 'now' } }),
    readAuditEvents: () => [{ id: 'event-1' }],
    resolveProjectRoot: () => 'project-root',
    buildMdIndex: () => ({ files: [] }),
    recordImplementationEvent: () => ({ id: 'impl-1' }),
    readImplementationEvents: () => [{ id: 'impl-1' }],
    riskLogs: async () => [{ id: 'risk-1' }],
    getCodeIndex: () => ({ fileCount: 1, symbols: [1], byKind, loadedFrom: 'cache' }),
    searchSourcesForTopic: () => [],
    searchSources: () => [],
    reconcileHighRisk: () => ({ oneLine: 'ok' }),
    sanitizePromptInjection: (input: string) => ({ sanitized: input }),
  };

  const sessionsRes = new MockResponse();
  const sessionsHandled = await routeGovernanceData(mockRequest('GET', '/api/sessions'), sessionsRes as never, ctx);
  assert.equal(sessionsHandled, true);
  assert.equal(sessionsRes.statusCode, 200);
  assert.match(sessionsRes.body, /redacted/);

  const auditRes = new MockResponse();
  const auditHandled = await routeGovernanceData(mockRequest('POST', '/api/audit/events', { projectSlug: 'nous' }), auditRes as never, ctx);
  assert.equal(auditHandled, true);
  assert.equal(auditRes.statusCode, 200);
  assert.match(auditRes.body, /accepted/);
});

test('routes: control-room health handler preserves response', async () => {
  const ctx = {
    allowedOrigins: [],
    nousRoot: 'root',
    databaseUrl: 'postgres://local',
    activeProjectSlug: 'nous',
    n8nBaseUrl: 'http://127.0.0.1:1',
    n8nApiKey: '',
    n8nStatusCache: { at: 0, ttlMs: 10_000, value: null },
    controlRoomHealth: () => ({ ok: true }),
    backupStatus: () => ({ ok: true }),
    controlRoomDbUnavailable: () => false,
  };

  const healthRes = new MockResponse();
  const healthHandled = await routeControlRoom(mockRequest('GET', '/api/control-room/health'), healthRes as never, ctx);
  assert.equal(healthHandled, true);
  assert.equal(healthRes.statusCode, 200);
  assert.match(healthRes.body, /backup/);
});

test('routes: project import handlers preserve list and preview responses', async () => {
  const ctx = {
    allowedOrigins: [],
    maxBodyBytes: 1024,
    nousRoot: 'root',
    databaseUrl: 'postgres://local',
    activeProjectSlug: 'nous',
    mutationRateLimited: () => false,
    controlRoomDbUnavailable: () => false,
    projectLabel: (slug: string) => slug,
    detectProjectStack: () => ({ stack: 'nodejs' }),
    listControlRoomProjects: async () => [{ slug: 'nous' }],
    validateProjectImport: (body: any) => body,
    validateProjectPathImport: (body: any) => body,
    buildProjectImportFromPath: () => ({ slug: 'app', root: 'root/app', stack: { stack: 'nodejs' }, topics: [] }),
    importProject: async (_db: string, input: any) => ({ slug: input.slug || 'app', topicCount: 0, topics: [] }),
    writeAuditEvent: () => ({ accepted: true }),
  };

  const listRes = new MockResponse();
  const listHandled = await routeProjectImport(mockRequest('GET', '/api/projects'), listRes as never, ctx);
  assert.equal(listHandled, true);
  assert.equal(listRes.statusCode, 200);
  assert.match(listRes.body, /nous/);

  const previewRes = new MockResponse();
  const previewHandled = await routeProjectImport(mockRequest('POST', '/api/projects/preview-path', { root: 'root/app' }), previewRes as never, ctx);
  assert.equal(previewHandled, true);
  assert.equal(previewRes.statusCode, 200);
  assert.match(previewRes.body, /preview/);
});

test('routes: browse dirs handler preserves folder picker response', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-browse-routes-'));
  try {
    const nousRoot = join(root, 'nous');
    mkdirSync(nousRoot);
    mkdirSync(join(root, 'app'));
    const res = new MockResponse();
    const handled = await routeBrowseDirs(mockRequest('GET', '/api/browse-dirs'), res as never, { allowedOrigins: [], nousRoot });
    assert.equal(handled, true);
    assert.equal(res.statusCode, 200);
    assert.match(res.body, /app/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('routes: artifacts list and get handlers preserve responses', async () => {
  let filters: Record<string, unknown> | undefined;
  const ctx = {
    allowedOrigins: [],
    activeProjectSlug: 'nous',
    listArtifacts: async (input: Record<string, unknown>) => {
      filters = input;
      return [{ id: 'artifact-1' }];
    },
    getArtifactDetail: async (id: string) => ({ id }),
  };

  const listRes = new MockResponse();
  const listHandled = await routeArtifacts(mockRequest('GET', '/api/artifacts?projectSlug=nous'), listRes as never, ctx);
  assert.equal(listHandled, true);
  assert.equal(listRes.statusCode, 200);
  assert.equal(filters?.projectSlug, 'nous');
  assert.match(listRes.body, /artifact-1/);

  const getRes = new MockResponse();
  const getHandled = await routeArtifacts(mockRequest('GET', '/api/artifacts/artifact-1'), getRes as never, ctx);
  assert.equal(getHandled, true);
  assert.equal(getRes.statusCode, 200);
  assert.match(getRes.body, /artifact-1/);
});

test('routes: artifact detail is scoped by the active project, not by the request', async () => {
  const seen: Array<{ id: string; projectSlug: string }> = [];
  const ctx = {
    allowedOrigins: [],
    activeProjectSlug: 'nous',
    listArtifacts: async () => [],
    getArtifactDetail: async (id: string, projectSlug: string) => {
      seen.push({ id, projectSlug });
      return projectSlug === 'nous' ? { id } : null;
    },
  };

  // A caller-supplied projectSlug must not select the scope of a detail read.
  const res = new MockResponse();
  await routeArtifacts(
    mockRequest('GET', '/api/artifacts/artifact-1?projectSlug=other-project'),
    res as never,
    ctx,
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(seen, [{ id: 'artifact-1', projectSlug: 'nous' }]);

  // Out-of-scope ids are indistinguishable from missing ones: 404, no leak.
  const missRes = new MockResponse();
  await routeArtifacts(
    mockRequest('GET', '/api/artifacts/artifact-2'),
    missRes as never,
    { ...ctx, activeProjectSlug: 'other-project' },
  );
  assert.equal(missRes.statusCode, 404);
  assert.match(missRes.body, /artifact not found/);
});

test('routes: obsolete POST /api/artifacts/:id/promote is not handled', async () => {
  let canPromoteCalls = 0;
  let promoteCalls = 0;
  let resolveProjectCalls = 0;
  const ctx = {
    allowedOrigins: [],
    activeProjectSlug: 'nous',
    listArtifacts: async () => [],
    getArtifactDetail: async () => null,
    canPromoteToKnowledge: async () => {
      canPromoteCalls++;
      return { promotable: true };
    },
    promoteToKnowledge: async () => {
      promoteCalls++;
      return { ok: true, knowledgeId: 'knowledge-1' };
    },
    resolveProjectIdForArtifact: async () => {
      resolveProjectCalls++;
      return 'project-1';
    },
  };

  const res = new MockResponse();
  const handled = await routeArtifacts(mockRequest('POST', '/api/artifacts/artifact-1/promote'), res as never, ctx);
  assert.equal(handled, false);
  assert.equal(res.statusCode, 0);
  assert.equal(canPromoteCalls, 0);
  assert.equal(promoteCalls, 0);
  assert.equal(resolveProjectCalls, 0);
});

test('routes: alerts list and create handlers preserve responses', async () => {
  const listRes = new MockResponse();
  const listHandled = await routeAlerts(mockRequest('GET', '/api/alerts?limit=1'), listRes as never, {
    databaseUrl: 'postgres://local',
    activeProjectSlug: 'nous',
    maxBodyBytes: 1024,
    allowedOrigins: [],
    listAlerts: async () => [{ id: 'alert-1' } as never],
    createAlert: async () => ({ id: 'alert-created' } as never),
    acknowledgeAlertById: async () => null,
    acknowledgeAlertsBulk: async () => 0,
  });
  assert.equal(listHandled, true);
  assert.equal(listRes.statusCode, 200);
  assert.match(listRes.body, /alert-1/);

  const createRes = new MockResponse();
  const createHandled = await routeAlerts(mockRequest('POST', '/api/alerts', { source: 'smoke', summary: 'ok' }), createRes as never, {
    databaseUrl: 'postgres://local',
    activeProjectSlug: 'nous',
    maxBodyBytes: 1024,
    allowedOrigins: [],
    listAlerts: async () => [],
    createAlert: async () => ({ id: 'alert-created' } as never),
    acknowledgeAlertById: async () => null,
    acknowledgeAlertsBulk: async () => 0,
  });
  assert.equal(createHandled, true);
  assert.equal(createRes.statusCode, 201);
  assert.match(createRes.body, /alert-created/);
});
