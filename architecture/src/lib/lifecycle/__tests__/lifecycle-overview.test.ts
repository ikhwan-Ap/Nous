import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { computeResumeDigest } from '../../context/context-lock.js';
import {
  OVERVIEW_SUMMARY_MAX_CHARS,
  readLifecycleOverview,
  resolveLifecycleProjectId,
} from '../overview.js';
import { routeLifecycle } from '../../../routes/lifecycle-routes.js';

class MockResponse {
  statusCode = 0;
  headers: Record<string, string> = {};
  body = '';
  writeHead(statusCode: number, headers: Record<string, string> = {}) {
    this.statusCode = statusCode;
    this.headers = headers;
  }
  end(body = '') {
    this.body += String(body);
  }
}

function mockRequest(method: string, url: string) {
  const req = new Readable({ read() { this.push(null); } });
  Object.assign(req, { method, url, headers: {} });
  return req as never;
}

const projection = {
  schemaVersion: '1',
  projectId: 'lifecycle-proj-nous',
  lastEventId: '12',
  plans: {
    'plan-1@v1': {
      plan: {
        schemaVersion: '1',
        planId: 'plan-1',
        planVersion: 'v1',
        state: 'active',
        requirements: [{ requirementId: 'req-1', title: 'Durable overview' }],
        acceptanceCriteria: [{
          acceptanceId: 'acc-1',
          requirementId: 'req-1',
          required: true,
          closureClass: 'deterministic',
          status: 'open',
          approvalStatus: 'not_required',
          blockers: [],
          evidence: [],
        }],
      },
      lastEventId: '10',
      lastGeneration: 1,
    },
    'plan-0@v1': {
      plan: {
        schemaVersion: '1',
        planId: 'plan-0',
        planVersion: 'v1',
        state: 'superseded',
        requirements: [],
        acceptanceCriteria: [],
      },
      lastEventId: '9',
      lastGeneration: 0,
    },
  },
  tasks: {
    'task-1': { planId: 'plan-1', planVersion: 'v1', status: 'started', lastEventId: '11', lastGeneration: 1 },
    'task-2': { planId: 'plan-1', planVersion: 'v1', status: 'completed', lastEventId: '11', lastGeneration: 1 },
  },
  hostSessions: {},
};

const longSummary = 'x'.repeat(OVERVIEW_SUMMARY_MAX_CHARS + 50);

function withResume(summary: string) {
  return {
    ...projection,
    mainResume: {
      publicationVersion: '1',
      rendererVersion: '1',
      summary,
      digest: computeResumeDigest(summary),
      sourceDigest: 'a'.repeat(64),
      tokens: 12,
      publishedEventId: '12',
      publishedAt: '2026-08-17T10:00:00.000Z',
    },
  };
}

function client(handlers: {
  projection?: () => { rows: unknown[] };
  submission?: () => { rows: unknown[] };
} = {}) {
  const calls: string[] = [];
  return {
    calls,
    async query(sql: string) {
      calls.push(sql);
      if (/lifecycle_projection_state/.test(sql)) return handlers.projection?.() ?? { rows: [] };
      if (/orchestration_submissions/.test(sql)) return handlers.submission?.() ?? { rows: [] };
      return { rows: [] };
    },
  };
}

test('lifecycle overview identity is canonical: unmapped slug fails closed without touching the database', async () => {
  const db = client();
  const result = await readLifecycleOverview({ projectSlug: 'other-project' }, {
    client: db,
    resolveProjectId: (slug) => (slug === 'nous' ? 'lifecycle-proj-nous' : null),
  });
  assert.deepEqual(result, { state: 'unavailable', reason: 'project_identity_unmapped' });
  assert.deepEqual(db.calls, []);
});

test('lifecycle overview identity mapping never assumes slug equals lifecycle project id', () => {
  assert.equal(resolveLifecycleProjectId('nous', { NOUS_PROJECT_SLUG: 'nous', NOUS_PROJECT_ID: 'lifecycle-proj-nous' }), 'lifecycle-proj-nous');
  assert.equal(resolveLifecycleProjectId('nous', { NOUS_PROJECT_SLUG: 'nous' }), null);
  assert.equal(resolveLifecycleProjectId('nous', { NOUS_PROJECT_ID: 'lifecycle-proj-nous' }), null);
  assert.equal(resolveLifecycleProjectId('nous', { NOUS_PROJECT_SLUG: 'other', NOUS_PROJECT_ID: 'lifecycle-proj-nous' }), null);
  assert.equal(resolveLifecycleProjectId('nous', { NOUS_PROJECT_SLUG: 'nous', NOUS_PROJECT_ID: 'bad id!' }), null);
});

test('lifecycle overview reports a missing projection row as unavailable, never as empty success', async () => {
  const result = await readLifecycleOverview({ projectSlug: 'nous' }, {
    client: client({ projection: () => ({ rows: [] }) }),
    resolveProjectId: () => 'lifecycle-proj-nous',
  });
  assert.deepEqual(result, { state: 'unavailable', reason: 'projection_missing' });
});

test('lifecycle overview rejects a corrupt stored projection', async () => {
  const corrupt = { ...projection, lastEventId: '99' };
  const result = await readLifecycleOverview({ projectSlug: 'nous' }, {
    client: client({ projection: () => ({ rows: [{ state: corrupt, last_event_id: '12', updated_at: '2026-08-17T10:00:00.000Z' }] }) }),
    resolveProjectId: () => 'lifecycle-proj-nous',
  });
  assert.deepEqual(result, { state: 'unavailable', reason: 'projection_corrupt' });
});

test('lifecycle overview reports database failure as unavailable', async () => {
  const result = await readLifecycleOverview({ projectSlug: 'nous' }, {
    databaseUrl: '',
    resolveProjectId: () => 'lifecycle-proj-nous',
  });
  assert.deepEqual(result, { state: 'unavailable', reason: 'database_unavailable' });
});

test('lifecycle overview exposes bounded current plans, task statuses, cursor, and honest capability gaps', async () => {
  const result = await readLifecycleOverview({ projectSlug: 'nous' }, {
    client: client({ projection: () => ({ rows: [{ state: projection, last_event_id: '12', updated_at: '2026-08-17T10:00:00.000Z' }] }) }),
    resolveProjectId: () => 'lifecycle-proj-nous',
  });
  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  const overview = result.overview;
  assert.equal(overview.projectSlug, 'nous');
  assert.equal(overview.projectId, 'lifecycle-proj-nous');
  assert.deepEqual(overview.cursor, { lastEventId: '12', updatedAt: '2026-08-17T10:00:00.000Z' });
  assert.equal(overview.planCount, 2);
  assert.deepEqual(overview.plans, [{
    planId: 'plan-1',
    planVersion: 'v1',
    state: 'active',
    requirementCount: 1,
    acceptance: { total: 1, verified: 0, open: 1 },
  }]);
  assert.equal(overview.tasks.total, 2);
  assert.equal(overview.tasks.byStatus.started, 1);
  assert.equal(overview.tasks.byStatus.completed, 1);
  assert.deepEqual(overview.tasks.open, [{ taskId: 'task-1', planId: 'plan-1', planVersion: 'v1', status: 'started' }]);
  assert.equal(overview.mainResume, null);
  assert.deepEqual(overview.coordinator, { status: 'none' });
  assert.deepEqual(overview.capabilities, {
    ratifiedDecisions: 'unavailable',
    evidenceVerification: 'unavailable',
    workerLastRun: 'unavailable',
  });
});

test('lifecycle overview bounds the mainResume summary and keeps only publication metadata', async () => {
  const result = await readLifecycleOverview({ projectSlug: 'nous' }, {
    client: client({ projection: () => ({ rows: [{ state: withResume(longSummary), last_event_id: '12', updated_at: null }] }) }),
    resolveProjectId: () => 'lifecycle-proj-nous',
  });
  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  const resume = result.overview.mainResume;
  assert.ok(resume);
  assert.equal(resume.summary.length, OVERVIEW_SUMMARY_MAX_CHARS);
  assert.equal(resume.summaryTruncated, true);
  assert.equal(resume.tokens, 12);
  assert.equal(resume.publishedEventId, '12');
  assert.equal(resume.digest, computeResumeDigest(longSummary));
  assert.deepEqual(Object.keys(resume).sort(), [
    'digest', 'publishedAt', 'publishedEventId', 'rendererVersion', 'sourceDigest', 'summary', 'summaryTruncated', 'tokens',
  ]);
});

test('lifecycle overview exposes coordinator lease status without capsule, result, or secret payloads', async () => {
  const result = await readLifecycleOverview({ projectSlug: 'nous' }, {
    client: client({
      projection: () => ({ rows: [{ state: projection, last_event_id: '12', updated_at: null }] }),
      submission: () => ({
        rows: [{
          plan_id: 'plan-1',
          plan_version: 'v1',
          run_id: 'run-1',
          generation: 2,
          lease_epoch: 3,
          lease_live: true,
          lease_expires_at: '2026-08-17T11:00:00.000Z',
          plan_digest: 'b'.repeat(64),
          task_graph: [{ taskId: 'task-1', prompt: 'secret prompt' }],
          review_policy: { secret: 'do-not-leak' },
        }],
      }),
    }),
    resolveProjectId: () => 'lifecycle-proj-nous',
  });
  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.deepEqual(result.overview.coordinator, {
    status: 'active',
    planId: 'plan-1',
    planVersion: 'v1',
    runId: 'run-1',
    generation: 2,
    leaseEpoch: 3,
    leaseLive: true,
    leaseExpiresAt: '2026-08-17T11:00:00.000Z',
    planDigest: 'b'.repeat(64),
  });
  const serialized = JSON.stringify(result.overview);
  assert.equal(/secret prompt|do-not-leak|task_graph|review_policy/.test(serialized), false);
});

test('lifecycle route serves a bounded overview and rejects unknown slugs with a stable code', async () => {
  const ctx = {
    allowedOrigins: [],
    activeProjectSlug: 'nous',
    isKnownProject: (slug: string) => slug === 'nous',
    readOverview: async (input: { projectSlug: string }) => (input.projectSlug === 'nous'
      ? { state: 'ready' as const, overview: { projectSlug: 'nous', projectId: 'lifecycle-proj-nous' } as never }
      : { state: 'unavailable' as const, reason: 'project_identity_unmapped' as const }),
  };

  const okRes = new MockResponse();
  const okHandled = await routeLifecycle(mockRequest('GET', '/api/lifecycle/overview?projectSlug=nous'), okRes as never, ctx);
  assert.equal(okHandled, true);
  assert.equal(okRes.statusCode, 200);
  assert.deepEqual(JSON.parse(okRes.body), { state: 'ready', overview: { projectSlug: 'nous', projectId: 'lifecycle-proj-nous' } });

  const unknownRes = new MockResponse();
  await routeLifecycle(mockRequest('GET', '/api/lifecycle/overview?projectSlug=nope'), unknownRes as never, ctx);
  assert.equal(unknownRes.statusCode, 200);
  assert.deepEqual(JSON.parse(unknownRes.body), { state: 'unavailable', reason: 'unknown_project' });

  const badRes = new MockResponse();
  await routeLifecycle(mockRequest('GET', '/api/lifecycle/overview?projectSlug=' + encodeURIComponent('bad slug!')), badRes as never, ctx);
  assert.equal(badRes.statusCode, 400);
  assert.deepEqual(JSON.parse(badRes.body), { state: 'unavailable', reason: 'invalid_project_slug' });

  let mismatchedReads = 0;
  const mismatchRes = new MockResponse();
  await routeLifecycle(mockRequest('GET', '/api/lifecycle/overview?projectSlug=hermes'), mismatchRes as never, {
    ...ctx,
    isKnownProject: (slug: string) => slug === 'nous' || slug === 'hermes',
    readOverview: async () => {
      mismatchedReads += 1;
      return { state: 'unavailable' as const, reason: 'projection_missing' as const };
    },
  });
  assert.equal(mismatchRes.statusCode, 403);
  assert.deepEqual(JSON.parse(mismatchRes.body), { state: 'unavailable', reason: 'active_project_mismatch' });
  assert.equal(mismatchedReads, 0, 'a caller slug outside the bound session must never reach the provider');

  const missRes = new MockResponse();
  assert.equal(await routeLifecycle(mockRequest('POST', '/api/lifecycle/overview'), missRes as never, ctx), false);
  assert.equal(await routeLifecycle(mockRequest('GET', '/api/other'), missRes as never, ctx), false);
});

test('lifecycle route reports provider failure as unavailable, never a 500 leak', async () => {
  const res = new MockResponse();
  await routeLifecycle(mockRequest('GET', '/api/lifecycle/overview'), res as never, {
    allowedOrigins: [],
    activeProjectSlug: 'nous',
    isKnownProject: () => true,
    readOverview: async () => { throw new Error('postgres://user:pass@host down'); },
  });
  assert.equal(res.statusCode, 503);
  assert.deepEqual(JSON.parse(res.body), { state: 'unavailable', reason: 'overview_read_failed' });
});
