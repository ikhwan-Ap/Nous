// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

/**
 * Tests for GET /api/knowledge/overview (US-22):
 *  - Authentication & session-scope fail-closed parity (401 on live server,
 *    403 unbound_session on stale token or native credential without bound session)
 *  - Project slug validation & active-project lock (400 / 200 unknown / 403 mismatch)
 *  - Read-only enforcement (POST/PUT/DELETE unhandled)
 *  - Zero raw text, zero statement/label/path/secret leakage even under hostile DB rows
 *  - Bounded truncation & unavailable states (DB outage, missing schema, unmapped project)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { routeLifecycle, type LifecycleRouteContext } from '../lifecycle-routes.js';
import {
  buildKnowledgeK3Overview,
  K3_OVERVIEW_CONTRACT_VERSION,
  K3_OVERVIEW_HELD_LIMIT,
  readKnowledgeK3Overview,
  sanitizeHeldCandidateRow,
  type KnowledgeK3OverviewResult,
} from '../../lib/knowledge/k3-overview-read.js';
import { isDesktopReadPath } from '../../lib/integrations/host-endpoint-startup.js';

const REPO_ROOT = join(import.meta.dirname, '..', '..', '..', '..');
const SERVER_ENTRY = join(REPO_ROOT, 'architecture', 'src', 'server.ts');

function mockRequest(method: string, url: string) {
  return { method, url, headers: {} } as never;
}

function mockResponse() {
  let status = 200;
  let body = '';
  const headers: Record<string, string> = {};
  return {
    writeHead(code: number, hdrs: Record<string, string> = {}) {
      status = code;
      Object.assign(headers, hdrs);
    },
    end(chunk?: string) {
      if (chunk) body += chunk;
    },
    get status() { return status; },
    get headers() { return headers; },
    get body() { return body; },
    json<T = Record<string, unknown>>() { return JSON.parse(body) as T; },
  };
}

function baseCtx(over: Partial<LifecycleRouteContext> = {}): LifecycleRouteContext {
  return {
    allowedOrigins: ['http://localhost:4501'],
    activeProjectSlug: 'nous',
    isKnownProject: (slug) => slug === 'nous' || slug === 'other-project',
    readOverview: async () => ({ state: 'unavailable', reason: 'not_used' } as never),
    readKnowledgeOverview: async ({ projectSlug }) => ({
      state: 'ready',
      contractVersion: K3_OVERVIEW_CONTRACT_VERSION,
      projectSlug,
      projectId: '00000000-0000-4000-8000-000000000001',
      publishedCount: 3,
      publishedByTier: { A: 1, B: 2, C: 0 },
      heldCount: 1,
      discussionRequiredCount: 1,
      heldCandidates: [
        {
          knowledgeId: 'know_0123456789abcdef0123456789abcdef',
          versionNo: 2,
          knowledgeKind: 'constraint',
          tier: 'B',
          classification: 'new_concept',
          reviewKind: 'discussion_required',
          reviewReason: 'normative_choice',
          holdReason: 'discussion_required',
          recordedAt: '2026-12-08T10:00:00.000Z',
        },
      ],
      limit: K3_OVERVIEW_HELD_LIMIT,
      truncated: false,
    }),
    ...over,
  };
}

// ---------------------------------------------------------------------------
// Route contract: session lock, project lock, methods, failure safety
// ---------------------------------------------------------------------------

test('GET /api/knowledge/overview returns bounded ready overview for active project', async () => {
  let receivedSlug = '';
  const res = mockResponse();
  const handled = await routeLifecycle(
    mockRequest('GET', '/api/knowledge/overview?projectSlug=nous'),
    res as never,
    baseCtx({
      requestSession: {
        projectSlug: 'nous',
        sessionToken: 'sess-valid-1',
        boundSessionToken: 'sess-valid-1',
        source: 'session_durable',
      },
      readKnowledgeOverview: async ({ projectSlug }) => {
        receivedSlug = projectSlug;
        return baseCtx().readKnowledgeOverview!({ projectSlug });
      },
    }),
  );
  assert.equal(handled, true);
  assert.equal(res.status, 200);
  assert.equal(receivedSlug, 'nous');
  assert.equal(res.headers['Cache-Control'], 'no-store');
  const body = res.json<KnowledgeK3OverviewResult>();
  assert.equal(body.state, 'ready');
  assert.equal(body.publishedCount, 3);
  assert.equal(body.heldCount, 1);
  assert.equal(body.discussionRequiredCount, 1);
  assert.equal(body.heldCandidates.length, 1);
});

test('GET /api/knowledge/overview fails closed on stale/unbound session token and unbound native auth', async () => {
  let readerCalls = 0;
  const ctxStale = baseCtx({
    requestSession: {
      projectSlug: 'nous',
      sessionToken: 'stale-token-not-bound',
      boundSessionToken: null,
      source: 'server_default',
    },
    readKnowledgeOverview: async (input) => {
      readerCalls += 1;
      return baseCtx().readKnowledgeOverview!(input);
    },
  });
  const resStale = mockResponse();
  const handledStale = await routeLifecycle(
    mockRequest('GET', '/api/knowledge/overview?projectSlug=nous'),
    resStale as never,
    ctxStale,
  );
  assert.equal(handledStale, true);
  assert.equal(resStale.status, 403);
  assert.equal(resStale.json().reason, 'unbound_session');
  assert.equal(resStale.json().publishedCount, null);
  assert.equal(readerCalls, 0);

  const ctxNativeUnbound = baseCtx({
    nativeAuthorized: true,
    requestSession: {
      projectSlug: 'nous',
      sessionToken: null,
      boundSessionToken: null,
      source: 'server_default',
    },
    readKnowledgeOverview: async (input) => {
      readerCalls += 1;
      return baseCtx().readKnowledgeOverview!(input);
    },
  });
  const resNative = mockResponse();
  await routeLifecycle(
    mockRequest('GET', '/api/knowledge/overview?projectSlug=nous'),
    resNative as never,
    ctxNativeUnbound,
  );
  assert.equal(resNative.status, 403);
  assert.equal(resNative.json().reason, 'unbound_session');
  assert.equal(readerCalls, 0);
});

test('GET /api/knowledge/overview enforces projectSlug grammar, known-project, and active-project lock', async () => {
  let readerCalls = 0;
  const ctx = baseCtx({
    readKnowledgeOverview: async (input) => {
      readerCalls += 1;
      return baseCtx().readKnowledgeOverview!(input);
    },
  });

  // Invalid slug -> 400
  const badRes = mockResponse();
  await routeLifecycle(mockRequest('GET', '/api/knowledge/overview?projectSlug=../etc/passwd'), badRes as never, ctx);
  assert.equal(badRes.status, 400);
  assert.equal(badRes.json().reason, 'invalid_project_slug');

  // Unknown project -> 200 unavailable/unknown_project (matches other lifecycle routes)
  const unknownRes = mockResponse();
  await routeLifecycle(mockRequest('GET', '/api/knowledge/overview?projectSlug=nonexistent'), unknownRes as never, ctx);
  assert.equal(unknownRes.status, 200);
  assert.equal(unknownRes.json().state, 'unavailable');
  assert.equal(unknownRes.json().reason, 'unknown_project');

  // Known but non-active project -> 403 active_project_mismatch
  const mismatchRes = mockResponse();
  await routeLifecycle(mockRequest('GET', '/api/knowledge/overview?projectSlug=other-project'), mismatchRes as never, ctx);
  assert.equal(mismatchRes.status, 403);
  assert.equal(mismatchRes.json().reason, 'active_project_mismatch');

  assert.equal(readerCalls, 0, 'refused requests must never invoke the knowledge overview reader');
});

test('GET /api/knowledge/overview rejects non-GET methods and masks reader throws without raw error text', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const res = mockResponse();
    const handled = await routeLifecycle(mockRequest(method, '/api/knowledge/overview?projectSlug=nous'), res as never, baseCtx());
    assert.equal(handled, false, `${method} must not be handled by read-only routeLifecycle`);
  }

  const secretErr = 'INTERNAL_DB_DIAGNOSTIC_SENSITIVE_SENTINEL connection refused on 127.0.0.1:5432';
  const errRes = mockResponse();
  await routeLifecycle(
    mockRequest('GET', '/api/knowledge/overview?projectSlug=nous'),
    errRes as never,
    baseCtx({
      readKnowledgeOverview: async () => {
        throw new Error(secretErr);
      },
    }),
  );
  assert.equal(errRes.status, 503);
  assert.equal(errRes.json().reason, 'knowledge_overview_read_failed');
  assert.equal(errRes.body.includes('INTERNAL_DB_DIAGNOSTIC_SENSITIVE_SENTINEL'), false, 'raw backend errors must never leak');
  assert.equal(errRes.body.includes('127.0.0.1:5432'), false);
});

test('desktop read allow-list admits exact /api/knowledge/overview and rejects siblings', () => {
  assert.equal(isDesktopReadPath('/api/knowledge/overview'), true);
  assert.equal(isDesktopReadPath('/api/knowledge/overview?projectSlug=nous'), true);
  assert.equal(isDesktopReadPath('/api/knowledge'), false);
  assert.equal(isDesktopReadPath('/api/knowledge/overview/'), false);
  assert.equal(isDesktopReadPath('/api/knowledge/publish'), false);
});

// ---------------------------------------------------------------------------
// Pure reader & SQL sanitizer: zero raw text/secrets, strict closed enums
// ---------------------------------------------------------------------------

test('k3-overview-read exposes published counts + held candidates with zero raw text or extra columns', async () => {
  const secretStatement = 'RAW_STATEMENT_SECRET_DO_NOT_LEAK';
  const secretLabel = 'RAW_DISPLAY_LABEL_SECRET_DO_NOT_LEAK';
  const secretPath = 'C:\\Users\\secret\\private.env';
  const executedSql: string[] = [];

  const mockClient = {
    async query(sql: string) {
      executedSql.push(sql);
      if (sql.includes('GROUP BY tier')) {
        return { rows: [{ tier: 'A', cnt: 2 }, { tier: 'B', cnt: 5 }, { tier: 'C', cnt: 1 }] };
      }
      if (sql.includes('discussion_required_count')) {
        return { rows: [{ held_count: 3, discussion_required_count: 2 }] };
      }
      return {
        rows: [
          {
            knowledge_id: 'know_11111111111111111111111111111111',
            version_no: 1,
            knowledge_kind: 'constraint',
            classification: 'new_concept',
            requires_review: true,
            review_kind: 'discussion_required',
            review_reason: 'normative_choice',
            recorded_at: '2026-12-08T09:00:00.000Z',
            // Hostile unexpected columns injected by a mock row must be stripped.
            normalized_statement: secretStatement,
            display_label: secretLabel,
            normalized_local_key: secretPath,
          },
          {
            knowledge_id: 'know_22222222222222222222222222222222',
            version_no: 3,
            knowledge_kind: 'glossary_term',
            classification: 'conflict_or_ambiguous',
            requires_review: true,
            review_kind: 'review_required',
            review_reason: 'conflicting_evidence',
            recorded_at: '2026-12-08T08:30:00.000Z',
          },
          // Malformed id containing raw text must be dropped completely.
          {
            knowledge_id: `bad_${secretStatement}`,
            version_no: 1,
            knowledge_kind: 'constraint',
            classification: 'new_concept',
            requires_review: true,
            review_kind: 'discussion_required',
            review_reason: 'high_impact',
          },
        ],
      };
    },
  };

  const result = await readKnowledgeK3Overview(
    { projectSlug: 'nous' },
    {
      client: mockClient,
      resolveProjectId: () => '00000000-0000-4000-8000-000000000001',
    },
  );

  // Verify SQL itself never touches text columns or knowledge_record_versions.
  const allSql = executedSql.join('\n');
  assert.equal(/normalized_statement|display_label|normalized_local_key|knowledge_record_versions/i.test(allSql), false);

  assert.equal(result.state, 'ready');
  assert.equal(result.publishedCount, 8);
  assert.deepEqual(result.publishedByTier, { A: 2, B: 5, C: 1 });
  assert.equal(result.heldCount, 3);
  assert.equal(result.discussionRequiredCount, 2);
  assert.equal(result.truncated, true, 'heldCount (3) > sanitized heldCandidates (2)');
  assert.equal(result.heldCandidates.length, 2);
  assert.equal(result.heldCandidates[0].holdReason, 'discussion_required');
  assert.equal(result.heldCandidates[0].tier, 'B');
  assert.equal(result.heldCandidates[1].holdReason, 'conflict_or_ambiguous');
  assert.equal(result.heldCandidates[1].tier, 'B');

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(secretStatement), false);
  assert.equal(serialized.includes(secretLabel), false);
  assert.equal(serialized.includes(secretPath), false);
  assert.deepEqual(Object.keys(result.heldCandidates[0]).sort(), [
    'classification',
    'holdReason',
    'knowledgeId',
    'knowledgeKind',
    'recordedAt',
    'reviewKind',
    'reviewReason',
    'tier',
    'versionNo',
  ]);
});

test('sanitizeHeldCandidateRow drops auto-publishable rows and invalid vocabularies', () => {
  // Auto-publishable deterministic candidate is not held.
  const autoPublish = sanitizeHeldCandidateRow({
    knowledge_id: 'know_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    version_no: 1,
    knowledge_kind: 'entity',
    classification: 'exact_duplicate',
    requires_review: false,
    review_kind: null,
    review_reason: null,
  });
  assert.equal(autoPublish, null);

  // Unknown kind / raw prose in review_reason cannot leak through.
  const badKind = sanitizeHeldCandidateRow({
    knowledge_id: 'know_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    version_no: 1,
    knowledge_kind: 'arbitrary prose',
    classification: 'conflict_or_ambiguous',
    requires_review: true,
    review_kind: 'discussion_required',
    review_reason: 'arbitrary raw secret',
  });
  assert.equal(badKind, null);

  const rawReasonDropped = sanitizeHeldCandidateRow({
    knowledge_id: 'know_cccccccccccccccccccccccccccccccc',
    version_no: 2,
    knowledge_kind: 'entity',
    classification: 'conflict_or_ambiguous',
    requires_review: false,
    review_kind: null,
    review_reason: 'arbitrary raw secret prose',
  });
  assert.ok(rawReasonDropped);
  assert.equal(rawReasonDropped.reviewReason, null, 'non-enum review_reason must be stripped to null');
  assert.equal(rawReasonDropped.holdReason, 'conflict_or_ambiguous');
  assert.equal(rawReasonDropped.tier, 'A');
});

test('readKnowledgeK3Overview reports missing schema and unmapped project honestly with null counts', async () => {
  const unmapped = await readKnowledgeK3Overview(
    { projectSlug: 'nous' },
    { resolveProjectId: () => null },
  );
  assert.equal(unmapped.state, 'unavailable');
  assert.equal(unmapped.reason, 'project_identity_unmapped');
  assert.equal(unmapped.publishedCount, null);

  const missingSchema = await readKnowledgeK3Overview(
    { projectSlug: 'nous' },
    {
      resolveProjectId: () => '00000000-0000-4000-8000-000000000001',
      client: {
        async query() {
          const err = new Error('relation "knowledge_publications" does not exist') as Error & { code?: string };
          err.code = '42P01';
          throw err;
        },
      },
    },
  );
  assert.equal(missingSchema.state, 'unavailable');
  assert.equal(missingSchema.reason, 'knowledge_schema_unavailable');
  assert.equal(missingSchema.publishedCount, null);
});

test('buildKnowledgeK3Overview caps heldCandidates at limit and sets truncated accurately', () => {
  const rows = Array.from({ length: 5 }, (_, idx) => ({
    knowledge_id: `know_${String(idx).padStart(32, '0')}`,
    version_no: 1,
    knowledge_kind: 'constraint',
    classification: 'new_concept',
    requires_review: true,
    review_kind: 'discussion_required',
    review_reason: 'normative_choice',
  }));
  const capped = buildKnowledgeK3Overview({
    projectSlug: 'nous',
    projectId: '00000000-0000-4000-8000-000000000001',
    publishedTierRows: [],
    heldCountRow: { held_count: 5, discussion_required_count: 5 },
    heldRows: rows,
    limit: 2,
  });
  assert.equal(capped.state, 'ready');
  assert.equal(capped.heldCandidates.length, 2);
  assert.equal(capped.heldCount, 5);
  assert.equal(capped.truncated, true);
});

// ---------------------------------------------------------------------------
// Live HTTP auth check against real server.ts (401 without token)
// ---------------------------------------------------------------------------

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createNetServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('failed to allocate loopback port')));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function rawGet(port: number, path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, method: 'GET', path, headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.once('error', reject);
    req.end();
  });
}

test('live server.ts enforces 401 auth and 403 active_project_mismatch on GET /api/knowledge/overview', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'nous-us22-k3-http-'));
  const rootDir = join(tmp, 'root');
  const userDir = join(tmp, 'user');
  mkdirSync(rootDir, { recursive: true });
  mkdirSync(userDir, { recursive: true });
  const port = await getFreePort();
  const token = 'us22-k3-overview-test-token-0123456789abcdef';
  let child: ChildProcess | null = null;

  try {
    child = spawn(process.execPath, ['--import', 'tsx', SERVER_ENTRY], {
      cwd: REPO_ROOT,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: userDir,
        USERPROFILE: userDir,
        LOCALAPPDATA: userDir,
        NOUS_ROOT: rootDir,
        NOUS_PROJECT_SLUG: 'nous',
        NOUS_DATABASE_URL: '',
        NOUS_V2_BIND: '127.0.0.1',
        NOUS_V2_PORT: String(port),
        NOUS_V2_API_TOKEN: token,
        NOUS_V2_ALLOWED_ORIGIN: 'http://127.0.0.1:4501',
        NOUS_V2_RATE_LIMIT_PER_MINUTE: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    await new Promise<void>((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(new Error(`server did not start: ${out}`)), 15_000);
      child!.stdout?.on('data', (chunk: Buffer) => {
        out += chunk.toString('utf8');
        if (out.includes('"NOUS_V2_SERVER_RUNNING"')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child!.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`server exited early (${code}): ${out}`));
      });
    });

    // Unauthenticated -> 401
    const unauth = await rawGet(port, '/api/knowledge/overview?projectSlug=nous');
    assert.equal(unauth.status, 401);

    // Authenticated with active project -> 200 (database_unavailable since NOUS_DATABASE_URL is empty)
    const authed = await rawGet(port, '/api/knowledge/overview?projectSlug=nous', {
      Authorization: `Bearer ${token}`,
    });
    assert.equal(authed.status, 200);
    const authedBody = JSON.parse(authed.body) as Record<string, unknown>;
    assert.equal(authedBody.state, 'unavailable');
    assert.equal(authedBody.reason, 'database_unavailable');
    assert.equal(authedBody.publishedCount, null);

    // Authenticated with invalid slug -> 400
    const badSlug = await rawGet(port, '/api/knowledge/overview?projectSlug=../bad', {
      Authorization: `Bearer ${token}`,
    });
    assert.equal(badSlug.status, 400);

    // Authenticated with stale unbound session header -> 403 unbound_session
    const staleSess = await rawGet(port, '/api/knowledge/overview?projectSlug=nous', {
      Authorization: `Bearer ${token}`,
      'X-Nous-Session': 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    });
    assert.equal(staleSess.status, 403);
    assert.equal((JSON.parse(staleSess.body) as Record<string, unknown>).reason, 'unbound_session');
  } finally {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 3_000);
        child!.once('exit', () => { clearTimeout(t); resolve(); });
      });
    }
    rmSync(tmp, { recursive: true, force: true });
  }
});
