import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { routeAlerts } from '../../routes/alerts-routes.js';
import { routeExecutor } from '../../routes/executor-pool-routes.js';
import { routeNineRouter } from '../../routes/nine-router-routes.js';
import { routeProjectIntel } from '../../routes/project-intel-routes.js';
import { routeAdvisor } from '../../routes/advisor-routes.js';
import { routeChat } from '../../routes/chat-routes.js';
import { routeGovernance } from '../../routes/governance-routes.js';
import { routeDashboard } from '../../routes/dashboard-routes.js';
import { routeExternalWorker } from '../../routes/external-worker-routes.js';
import { routeGovernanceData } from '../../routes/governance-data-routes.js';
import { routeControlRoom } from '../../routes/control-room-routes.js';
import { routeArtifacts } from '../../routes/artifact-routes.js';
import { routeCompose } from '../../routes/compose-routes.js';
import { routeBrowseDirs } from '../../routes/browse-dirs-routes.js';
import { routeProjectImport } from '../../routes/project-import-routes.js';
import { routeBrowser } from '../../routes/browser-routes.js';
import { routeEvents } from '../../routes/events-routes.js';
import { nousBus } from '../events/bus.js';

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

test('routes: events stream emits composer and executor SSE payloads', async () => {
  const req = mockRequest('GET', '/api/events/stream') as Readable;
  const res = new MockResponse();
  const handled = await routeEvents(req as never, res as never, { allowedOrigins: [] });

  assert.equal(handled, true);
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['Content-Type'], /text\/event-stream/);

  nousBus.broadcast({
    eventType: 'executor:complete',
    source: 'executor-pool',
    subjectType: 'executor_job',
    subjectId: 'job-1',
    payload: { jobId: 'job-1', status: 'finished' },
  });

  assert.match(res.body, /data: /);
  assert.match(res.body, /executor:complete/);
  assert.match(res.body, /job-1/);
  req.destroy();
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
  assert.equal(selectModeRes.statusCode, 400);
  assert.match(selectModeRes.body, /sessionId/);
});

test('routes: executor pool list, get, and run handlers preserve responses', async () => {
  const listRes = new MockResponse();
  const listHandled = await routeExecutor(mockRequest('GET', '/api/executor-pool/jobs'), listRes as never, {
    allowedOrigins: [],
    listPersistedExecutorJobs: async () => [{ id: 'job-1' }],
    getPersistedExecutorJob: async () => null,
  });
  assert.equal(listHandled, true);
  assert.equal(listRes.statusCode, 200);
  assert.match(listRes.body, /job-1/);

  const getRes = new MockResponse();
  const getHandled = await routeExecutor(mockRequest('GET', '/api/executor-pool/jobs/job-1'), getRes as never, {
    allowedOrigins: [],
    listPersistedExecutorJobs: async () => [],
    getPersistedExecutorJob: async (id) => ({ id }),
  });
  assert.equal(getHandled, true);
  assert.equal(getRes.statusCode, 200);
  assert.match(getRes.body, /job-1/);

  let runInput: any;
  let persistInput: any;
  const runRes = new MockResponse();
  const runHandled = await routeExecutor(mockRequest('POST', '/api/executor-pool/run', {
    task: 'please <secret> do it',
    patches: [{ path: 'src/a.ts', oldString: 'a', newString: 'b' }, { path: '', oldString: 'x' }],
    allowedFiles: ['src\\a.ts', '../bad.ts', '/bad.ts', 'C:/bad.ts'],
    pmApproved: true,
    approvalScope: 'scope',
    commands: ['npm test'],
    workerTools: ['opencode', 'bad'],
  }), runRes as never, {
    allowedOrigins: [],
    maxBodyBytes: 4096,
    nousRoot: 'repo',
    databaseUrl: 'db',
    listPersistedExecutorJobs: async () => [],
    getPersistedExecutorJob: async () => null,
    composeRateLimited: () => false,
    resolveSession: async (_req, _body, opts) => {
      assert.deepEqual(opts, { autoInit: true });
      return { projectSlug: 'nous' };
    },
    sanitizePromptInjection: (input) => ({ sanitized: input.replace('<secret>', '[redacted]') }),
    randomId: () => 'exec_test',
    runExecutorPool: (input: any) => {
      runInput = input;
      return { status: 'needs_pm_review', patchesApplied: [], commandsRun: [], judge: { verdict: 'needs_pm_review', conflicts: [], clean: false, summary: 'review', appliedPatches: [], rejectedPatches: [], commands: [] }, gate: { verdict: 'needs_pm_review', input: 'x' }, artifacts: [] } as any;
    },
    persistExecutorPoolRun: async (input: any) => {
      persistInput = input;
      return { persisted: true };
    },
  });
  assert.equal(runHandled, true);
  assert.equal(runRes.statusCode, 202);
  assert.match(runRes.body, /exec_test/);
  assert.equal(runInput.task, 'please [redacted] do it');
  assert.deepEqual(runInput.allowedFiles, ['src/a.ts']);
  assert.equal(runInput.patches.length, 1);
  assert.deepEqual(runInput.workerTools, ['opencode']);
  assert.equal(persistInput.jobId, 'exec_test');
  assert.equal(persistInput.projectSlug, 'nous');

  const rateRes = new MockResponse();
  const rateHandled = await routeExecutor(mockRequest('POST', '/api/executor-pool/run', { task: 'x' }), rateRes as never, {
    allowedOrigins: [],
    listPersistedExecutorJobs: async () => [],
    getPersistedExecutorJob: async () => null,
    composeRateLimited: () => true,
    resolveSession: async () => ({ projectSlug: 'nous' }),
    sanitizePromptInjection: (input) => ({ sanitized: input }),
    runExecutorPool: (() => { throw new Error('should not run'); }) as never,
    persistExecutorPoolRun: async () => ({}),
    nousRoot: 'repo',
  });
  assert.equal(rateHandled, true);
  assert.equal(rateRes.statusCode, 429);
});

test('routes: chat models and ask handlers preserve responses', async () => {
  const ctx = {
    allowedOrigins: [],
    nousRoot: 'root',
    databaseUrl: '',
    activeProjectSlug: 'app',
    maxMessageChars: 1000,
    openaiModelId: 'nous-test',
    streamChunkSize: 100,
    streamDelayMs: 0,
    composeRateLimited: () => false,
    validateMessages: (value: unknown) => Array.isArray(value) ? value as any[] : [],
    lastUserMessage: (messages: any[] = []) => String([...messages].reverse().find((m: any) => m.role === 'user')?.content || ''),
    resolveSession: async () => ({ projectSlug: 'app', sessionToken: 's', reason: 'test', source: 'test', session: {} }),
    meteredLlm: (llm: any) => llm,
    llm: {},
    detectProjectStack: () => ({ stack: 'nodejs-generic', languages: [], frameworks: [], markers: [] }),
    answerWithNousV2: async () => ({ memoryHit: false, llmUsed: false, iterations: 0, confidence: 100, sourceType: 'test', awareness: 'GENERAL_KNOWLEDGE', posture: 'answer', hits: [] }),
    runNous: async () => ({ answer: 'ok', memoryHit: false, llmUsed: false, iterations: 0, confidence: 100, sourceType: 'test', awareness: 'GENERAL_KNOWLEDGE', posture: 'answer', hits: [] }),
    presentAnswer: (result: any) => ({ answer: result.answer || 'ok', footer: null, debug: false }),
    maybeAdvisorEnrich: async () => null,
    chunkText: (text: string) => [text],
    sleep: async () => {},
  };

  const modelsRes = new MockResponse();
  const modelsHandled = await routeChat(mockRequest('GET', '/api/models'), modelsRes as never, ctx);
  assert.equal(modelsHandled, true);
  assert.equal(modelsRes.statusCode, 200);
  assert.match(modelsRes.body, /nous-test/);

  const askRes = new MockResponse();
  const askHandled = await routeChat(mockRequest('POST', '/api/ask', { question: 'hi' }), askRes as never, ctx);
  assert.equal(askHandled, true);
  assert.equal(askRes.statusCode, 200);
  assert.match(askRes.body, /ok/);
});

test('routes: advisor list and get handlers preserve responses', async () => {
  const jobs = new Map<string, any>([['job-1', { id: 'job-1', status: 'complete', createdAt: '2026-01-01', updatedAt: '2026-01-01', stages: [1], input: 'hello' }]]);
  const listRes = new MockResponse();
  const listHandled = await routeAdvisor(mockRequest('GET', '/api/advisor/jobs'), listRes as never, {
    allowedOrigins: [],
    advisorJobs: jobs,
    listPersistedAdvisorJobs: async () => [],
    getPersistedAdvisorJob: async () => null,
  });
  assert.equal(listHandled, true);
  assert.equal(listRes.statusCode, 200);
  assert.match(listRes.body, /job-1/);

  const getRes = new MockResponse();
  const getHandled = await routeAdvisor(mockRequest('GET', '/api/advisor/jobs/job-1'), getRes as never, {
    allowedOrigins: [],
    advisorJobs: jobs,
    listPersistedAdvisorJobs: async () => [],
    getPersistedAdvisorJob: async () => null,
  });
  assert.equal(getHandled, true);
  assert.equal(getRes.statusCode, 200);
  assert.match(getRes.body, /job-1/);

  let enqueued = false;
  const runRes = new MockResponse();
  const runHandled = await routeAdvisor(mockRequest('POST', '/api/advisor/run', { input: 'review this', roles: ['reviewer'] }), runRes as never, {
    allowedOrigins: [],
    maxBodyBytes: 1024,
    maxMessageChars: 1000,
    advisorJobs: jobs,
    listPersistedAdvisorJobs: async () => [],
    getPersistedAdvisorJob: async () => null,
    composeRateLimited: () => false,
    resolveSession: async () => ({ projectSlug: 'nous', source: 'test' }),
    sanitizePromptInjection: (input: string) => ({ sanitized: input }),
    advisorRolesFromBody: () => ({ mode: 'custom' as const, roles: ['reviewer'] }),
    enqueueAdvisorJob: () => { enqueued = true; },
    runtimeStateSummary: () => ({ runtime: 'test' }),
  });
  assert.equal(runHandled, true);
  assert.equal(runRes.statusCode, 202);
  assert.equal(enqueued, true);
  assert.match(runRes.body, /jobId/);
});

test('routes: project intel graphify status and scanners preserve responses', async () => {
  const baseCtx = {
    allowedOrigins: [],
    maxBodyBytes: 1024,
    nousRoot: 'root',
    nousRepoRoot: 'repo',
    databaseUrl: '',
    activeProjectSlug: 'app',
    composeRateLimited: () => false,
    projectRoot: (slug: string) => slug === 'known' ? 'known-root' : null,
    smartposRepoRoot: () => 'repo',
    projectProfile: () => null,
    checkGraphifyStatus: async () => ({ available: true, version: 'test', installHint: '' }),
    graphifyOutputDir: () => 'missing',
    runGraphifyQuery: async () => ({ question: 'q', answer: 'a', nodes: [], graphPath: 'g' }),
    generateGraphifyNotes: () => ({ projectSlug: 'app', notesDir: 'n', files: [], counts: { modules: 0, routes: 0, components: 0, services: 0, callflows: 0 } }),
    runGraphifyBuild: async () => ({ slug: 'app', nodes: 0, edges: 0 }),
    buildProjectImportFromPath: () => ({ slug: 'app', name: 'app', topics: [] }),
    importProject: async () => ({ slug: 'app', topics: [] }),
    writeAuditEvent: (_root: string, event: any) => ({ accepted: true, event }),
    ingestAuditEventToMemory: async () => null,
    listScannerReports: () => [{ id: 'scan-1', name: 'scan 1', reportPath: 'scan.json', builtAt: 'now', ageHours: 0, shape: 'unknown' as const, totals: { findings: 0, critical: 0, high: 0, medium: 0, low: 0, info: 0 } }],
    readScannerDetail: () => null,
  };

  const statusRes = new MockResponse();
  const statusHandled = await routeProjectIntel(mockRequest('GET', '/api/graphify/status?projectSlug=app'), statusRes as never, baseCtx);
  assert.equal(statusHandled, true);
  assert.equal(statusRes.statusCode, 200);
  assert.match(statusRes.body, /available/);

  const scannersRes = new MockResponse();
  const scannersHandled = await routeProjectIntel(mockRequest('GET', '/api/scanners?projectSlug=app'), scannersRes as never, baseCtx);
  assert.equal(scannersHandled, true);
  assert.equal(scannersRes.statusCode, 200);
  assert.match(scannersRes.body, /scan-1/);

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

test('routes: 9router read and validation handlers preserve responses', async () => {
  const providersRes = new MockResponse();
  const providersHandled = await routeNineRouter(mockRequest('GET', '/api/9router/providers'), providersRes as never, {
    allowedOrigins: [],
    maxBodyBytes: 1024,
  });
  assert.equal(providersHandled, true);
  assert.equal(providersRes.statusCode, 200);
  assert.match(providersRes.body, /groups|providers/);

  const statsRes = new MockResponse();
  const statsHandled = await routeNineRouter(mockRequest('GET', '/api/9router/proxies/stats'), statsRes as never, {
    allowedOrigins: [],
    maxBodyBytes: 1024,
  });
  assert.equal(statsHandled, true);
  assert.equal(statsRes.statusCode, 200);

  const invalidRes = new MockResponse();
  const invalidHandled = await routeNineRouter(mockRequest('POST', '/api/9router/providers/fetch-models', { baseUrl: 'https://example.test' }), invalidRes as never, {
    allowedOrigins: [],
    maxBodyBytes: 1024,
  });
  assert.equal(invalidHandled, true);
  assert.equal(invalidRes.statusCode, 400);
  assert.match(invalidRes.body, /baseUrl and apiKey are required/);
});

test('routes: governance health and project handlers preserve responses', async () => {
  let activeProjectSlug = 'nous';
  const ctx = {
    allowedOrigins: [],
    databaseUrl: 'postgres://local',
    nousRoot: 'root',
    defaultProjectSlug: 'nous',
    maxBodyBytes: 1024,
    getActiveProjectSlug: () => activeProjectSlug,
    setActiveProjectSlug: (slug: string) => { activeProjectSlug = slug; },
    projectProfile: () => ({ gates: [{ name: 'Runtime', status: 'NOT_ENABLED', level: 'r' as const, dynamic: 'runtime' }] }),
    runtimeStateSummary: () => ({ runtime: 'NOT_ENABLED', mode: 'READ_ONLY', autonomousExecution: false, writeAccess: false }),
    runtimeLabel: () => 'NOT_ENABLED',
    runtimeMode: () => 'READ_ONLY',
    llmHasConfig: () => false,
    projectLabel: (slug: string) => slug.toUpperCase(),
    listKnownProjects: () => [{ slug: 'nous' }, { slug: 'sample-project' }],
    isKnownProject: (slug: string) => ['nous', 'sample-project'].includes(slug),
    resolveSession: async () => ({ sessionToken: 's', projectSlug: 'nous', source: 'test', reason: 'test', session: null }),
    switchWorkspaceProject: async (_token: string, slug: string) => ({ activeProject: slug, activeBranch: null, eventSource: 'test' }),
    extractSessionToken: () => 's',
    memoryStats: async () => ({ count: 1 }),
    memoryGraph: async () => ({ nodes: [] }),
    memoryAnalytics: async () => ({ total: 1 }),
    getLlmMetricsSummary: () => ({ total: 0 }),
  };

  const healthRes = new MockResponse();
  const healthHandled = await routeGovernance(mockRequest('GET', '/api/health'), healthRes as never, ctx);
  assert.equal(healthHandled, true);
  assert.equal(healthRes.statusCode, 200);
  assert.match(healthRes.body, /NOT_ENABLED/);

  const switchRes = new MockResponse();
  const switchHandled = await routeGovernance(mockRequest('POST', '/api/project', { slug: 'sample-project', confirm: true }), switchRes as never, ctx);
  assert.equal(switchHandled, true);
  assert.equal(switchRes.statusCode, 200);
  assert.equal(activeProjectSlug, 'sample-project');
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

test('routes: external-worker status and preview handlers preserve responses', async () => {
  const ctx = {
    allowedOrigins: [],
    maxBodyBytes: 1024,
    maxMessageChars: 1000,
    nousRoot: 'root',
    externalWorkerStatusPayload: () => ({ enabled: true }),
    sanitizeExternalWorkerRole: (value: unknown) => typeof value === 'string' ? value : 'executor',
    sanitizeExternalWorkerTools: () => ['opencode' as const],
    planExternalWorkerBatches: () => [{ id: 'batch-1', role: 'executor', tool: 'opencode' as const, model: 'm', source: 'primary', batchIndex: 0 }],
    inferExternalWorkerLane: () => 'opencode_generic',
    inferExternalWorkerCraftRole: () => 'diff_surgeon',
    getAllRoles: () => ['executor'],
    modelDiscoverySnapshot: async () => ({ role: 'executor' }),
    clearDiscoveryCache: () => {},
  };

  const statusRes = new MockResponse();
  const statusHandled = await routeExternalWorker(mockRequest('GET', '/api/external-workers/status'), statusRes as never, ctx);
  assert.equal(statusHandled, true);
  assert.equal(statusRes.statusCode, 200);
  assert.match(statusRes.body, /enabled/);

  const previewRes = new MockResponse();
  const previewHandled = await routeExternalWorker(mockRequest('POST', '/api/external-workers/preview', { role: 'executor', task: 'do it' }), previewRes as never, ctx);
  assert.equal(previewHandled, true);
  assert.equal(previewRes.statusCode, 200);
  assert.match(previewRes.body, /batch-1/);
});

test('routes: governance data sessions and audit handlers preserve responses', async () => {
  const byKind = new Map<string, Set<string>>([['role_slug', new Set(['admin'])]]);
  const ctx = {
    allowedOrigins: [],
    maxBodyBytes: 1024,
    nousRoot: 'root',
    databaseUrl: 'postgres://local',
    activeProjectSlug: 'nous',
    defaultProjectSlug: 'nous',
    composeRateLimited: () => false,
    controlRoomDbUnavailable: () => false,
    emptyTokenMetrics: () => ({ total: 0 }),
    wantsDebug: () => false,
    listControlRoomSessions: async () => [{ sessionToken: 'secret', redactedToken: 'redacted', activeProject: 'nous', eventSource: 'test', expiresAt: 'later' }],
    tokenMetrics: async () => ({ total: 1 }),
    validateAuditEvent: (body: any) => body,
    writeAuditEvent: (_root: string, event: any) => ({ accepted: true, event: { ...event, ts: 'now' } }),
    ingestAuditEventToMemory: async () => null,
    readAuditEvents: () => [{ id: 'event-1' }],
    resolveProjectRoot: () => 'project-root',
    buildMdIndex: () => ({ files: [] }),
    recordImplementationEvent: () => ({ id: 'impl-1' }),
    readImplementationEvents: () => [{ id: 'impl-1' }],
    riskLogs: async () => [{ id: 'risk-1' }],
    storeFeedback: async () => null,
    getCodeIndex: () => ({ fileCount: 1, symbols: [1], byKind, byDomain: new Map(), loadedFrom: 'cache' }),
    searchSourcesForTopic: () => [],
    getRegistryIndex: () => null,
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

test('routes: control-room health and learning-loop handlers preserve responses', async () => {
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
    learningLoopStatus: async () => ({ status: 'ok' }),
    controlRoomDbUnavailable: () => false,
    emptyTokenMetrics: () => ({ total: 0 }),
  };

  const healthRes = new MockResponse();
  const healthHandled = await routeControlRoom(mockRequest('GET', '/api/control-room/health'), healthRes as never, ctx);
  assert.equal(healthHandled, true);
  assert.equal(healthRes.statusCode, 200);
  assert.match(healthRes.body, /backup/);

  const learningRes = new MockResponse();
  const learningHandled = await routeControlRoom(mockRequest('GET', '/api/control-room/learning-loop?projectSlug=nous'), learningRes as never, ctx);
  assert.equal(learningHandled, true);
  assert.equal(learningRes.statusCode, 200);
  assert.match(learningRes.body, /ok/);
});

test('routes: project import handlers preserve list and preview responses', async () => {
  const ctx = {
    allowedOrigins: [],
    maxBodyBytes: 1024,
    nousRoot: 'root',
    databaseUrl: 'postgres://local',
    activeProjectSlug: 'nous',
    composeRateLimited: () => false,
    controlRoomDbUnavailable: () => false,
    projectLabel: (slug: string) => slug,
    detectProjectStack: () => ({ stack: 'nodejs' }),
    listControlRoomProjects: async () => [{ slug: 'nous' }],
    validateProjectImport: (body: any) => body,
    validateProjectPathImport: (body: any) => body,
    buildProjectImportFromPath: () => ({ slug: 'app', root: 'root/app', stack: { stack: 'nodejs' }, topics: [] }),
    importProject: async (_db: string, input: any) => ({ slug: input.slug || 'app', topicCount: 0, topics: [] }),
    writeAuditEvent: () => ({ accepted: true }),
    ingestAuditEventToMemory: async () => null,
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

test('routes: compose handler preserves context response', async () => {
  const pack = {
    mission: { classification: { responsePosture: 'answer' } },
    authority: { ok: true },
    evidence: { hits: [] },
  };
  const route = { complexity: 'light', primaryRole: 'planner', escalateTo: [], maxIterations: 1, verdict: 'ok', reason: 'test' };
  const composeRes = new MockResponse();
  const handled = await routeCompose(mockRequest('POST', '/api/compose', { input: 'hi' }), composeRes as never, {
    allowedOrigins: [],
    activeProjectSlug: 'nous',
    nousRoot: 'root',
    maxMessageChars: 1000,
    maxBodyBytes: 1024,
    composeRateLimited: () => false,
    buildContextPack: () => pack,
    summarizeContextPack: () => ({ summary: 'ok' }),
    routeTask: () => route,
    runAdvisorLoop: async () => null,
    runtimeStateSummary: () => ({ runtime: 'test' }),
    llm: {},
  });
  assert.equal(handled, true);
  assert.equal(composeRes.statusCode, 200);
  assert.match(composeRes.body, /evidenceCount/);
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
