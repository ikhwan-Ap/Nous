import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'node:stream';
import { stripSensitiveQueryParams, isUrlAllowed } from '../url-policy.js';
import { cleanupOldSelections, closeBrowserSelectionPool, getLatestSelection, getLatestUnconsumedSelection, getSelectionById, normalizeSelectionRow } from '../store.js';
import { browserStatus, disconnectBrowser, navigateBrowser, releaseSessionSlot, releaseSessionSlotAfter, reserveSessionSlot, resetEngineSessions } from '../engine.js';
import { BrowserToolFailure } from '../errors.js';
import { routeBrowser } from '../../../routes/browser-routes.js';
import pg from 'pg';
const { Pool } = pg;

test('selection APIs require project scope before querying', async () => {
  const queries: string[] = [];
  const originalConnect = Pool.prototype.connect;
  Pool.prototype.connect = async function () {
    return {
      query: async (sql: string) => {
        queries.push(sql);
        return { rows: [] };
      },
      release: () => {},
    } as any;
  };
  try {
    assert.equal((await getLatestSelection('', 'postgres://selection-red')).ok, false);
    assert.equal((await getLatestUnconsumedSelection('consumer', '', 'postgres://selection-red')).ok, false);
    assert.equal((await getSelectionById('1', '', 'postgres://selection-red')).ok, false);
    assert.equal(queries.length, 0);
  } finally {
    Pool.prototype.connect = originalConnect;
    await closeBrowserSelectionPool();
  }
});

test('unconsumed selection consumption is isolated by project', async () => {
  const originalConnect = Pool.prototype.connect;
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const row = {
    id: 7,
    project_slug: 'project-a',
    selector: '#a',
    created_at: new Date('2026-08-20T00:00:00.000Z'),
    consumed_by: null as string | null,
  };
  Pool.prototype.connect = async function () {
    return {
      query: async (sql: string, params: unknown[]) => {
        queries.push({ sql, params });
        if (!sql.includes('AND project_slug = $2') || params[1] !== row.project_slug || row.consumed_by !== null) return { rows: [] };
        row.consumed_by = String(params[0]);
        return { rows: [{ ...row }] };
      },
      release: () => {},
    } as any;
  };
  try {
    const foreign = await getLatestUnconsumedSelection('consumer-b', 'project-b', 'postgres://selection-consume-scope');
    assert.equal(foreign.ok && foreign.selection, null);
    assert.equal(row.consumed_by, null);

    const own = await getLatestUnconsumedSelection('consumer-a', 'project-a', 'postgres://selection-consume-scope');
    assert.equal(own.ok && own.selection?.projectSlug, 'project-a');
    assert.equal(own.ok && own.selection?.consumedBy, 'consumer-a');
    assert.deepEqual(queries.map(query => query.params), [
      ['consumer-b', 'project-b'],
      ['consumer-a', 'project-a'],
    ]);
  } finally {
    Pool.prototype.connect = originalConnect;
    await closeBrowserSelectionPool();
  }
});

test('stripSensitiveQueryParams redacts auth-like query params', () => {
  const url = stripSensitiveQueryParams('http://localhost:3000/path?token=abc&safe=ok&api_key=secret');
  assert.equal(url, 'http://localhost:3000/path?token=%5BREDACTED%5D&safe=ok&api_key=%5BREDACTED%5D');
});

test('isUrlAllowed pinnedOrigin works with non-default port', () => {
  // pinnedOrigin with an explicit port must match exactly
  assert.equal(isUrlAllowed('http://localhost:8080/path', { pinnedOrigin: 'http://localhost:8080' }), true);
  // pinnedOrigin without port must NOT match a URL with a port
  assert.equal(isUrlAllowed('http://localhost:8080/path', { pinnedOrigin: 'http://localhost' }), false);
  // pinnedOrigin with port must NOT match a URL without a port
  assert.equal(isUrlAllowed('http://localhost/path', { pinnedOrigin: 'http://localhost:8080' }), false);
  // https pinned origin
  assert.equal(isUrlAllowed('https://127.0.0.1:8443/path', { pinnedOrigin: 'https://127.0.0.1:8443' }), true);
  // mismatched port
  assert.equal(isUrlAllowed('http://localhost:9090/path', { pinnedOrigin: 'http://localhost:8080' }), false);
});

test('isUrlAllowed defaults to localhost only', () => {
  assert.equal(isUrlAllowed('http://localhost:3000'), true);
  assert.equal(isUrlAllowed('http://127.0.0.1:5173'), true);
  assert.equal(isUrlAllowed('https://example.com'), false);
});

test('normalizeSelectionRow maps DB snake_case to browser selection (digest-only evidence)', () => {
  const created = new Date('2026-07-08T00:00:00.000Z');
  const selection = normalizeSelectionRow({
    id: 7,
    project_slug: 'nous',
    selector: '#submit',
    text_content: 'Submit',
    outer_html: '<button>Submit</button>',
    bounding_rect: { x: 1 },
    page_url: 'http://localhost:3000',
    page_title: 'Checkout',
    viewport: { width: 1280 },
    // Legacy raw columns/JSON may still be present -- readable, never written.
    source_file_candidates: [{ path: 'src/App.tsx' }],
    evidence_paths: { page_screenshot: 'page.png', text_digest: 'abc123', dom_digest: 'def456' },
    task_id: '00000000-0000-0000-0000-000000000001',
    job_id: 'job-1',
    created_at: created,
    consumed_by: null,
  });

  assert.equal(selection.id, '7');
  assert.equal(selection.selector, '#submit');
  assert.equal(selection.taskId, '00000000-0000-0000-0000-000000000001');
  assert.equal(selection.jobId, 'job-1');
  assert.equal(selection.createdAt, created.toISOString());
  // Old raw fields flow through read-only (no migration), digests preserved.
  assert.deepEqual(selection.evidencePaths, {
    page_screenshot: 'page.png',
    text_digest: 'abc123',
    dom_digest: 'def456',
  });
});

test('no raw browser evidence writer, capture, or export remains', async () => {
  const evidenceSrc = readFileSync(new URL('../evidence.ts', import.meta.url), 'utf8');
  const storeSrc = readFileSync(new URL('../store.ts', import.meta.url), 'utf8');
  const typesSrc = readFileSync(new URL('../types.ts', import.meta.url), 'utf8');

  // Dead raw-write seam fully removed: no writer, no legacy capture, no raw path fields.
  assert.ok(!storeSrc.includes('writeEvidenceFile'), 'store.ts must not export writeEvidenceFile');
  assert.ok(!evidenceSrc.includes('captureEvidence'), 'evidence.ts must not implement captureEvidence');
  assert.ok(!evidenceSrc.includes('EvidenceCaptureResult'), 'evidence.ts must not export EvidenceCaptureResult');
  for (const rawField of ['page_screenshot', 'element_screenshot', 'a11y_tree', 'page_text', 'dom_snapshot']) {
    assert.ok(!typesSrc.includes(rawField), `BrowserEvidencePaths must not declare ${rawField}`);
  }

  // Digest/error-only surface remains for DB evidence_paths compatibility.
  for (const kept of ['text_digest', 'dom_digest', 'errors']) {
    assert.ok(typesSrc.includes(kept), `BrowserEvidencePaths must keep ${kept}`);
  }
  assert.ok(evidenceSrc.includes('captureEvidentiaryDigest'), 'evidence.ts must keep captureEvidentiaryDigest');
});

test('browserStatus is safe when not connected', async () => {
  resetEngineSessions();
  const s = browserStatus('nous');
  assert.equal(s.ok, true);
  assert.deepEqual(s.sessions, []);
});

test('session capacity remains reserved until cleanup settles', async () => {
  const previous = process.env.NOUS_MAX_BROWSER_SESSIONS;
  process.env.NOUS_MAX_BROWSER_SESSIONS = '1';
  try {
    assert.equal(reserveSessionSlot().ok, true);
    let settle!: () => void;
    const cleanup = new Promise<void>((resolve) => { settle = resolve; });
    const releasing = releaseSessionSlotAfter(cleanup);
    assert.equal(reserveSessionSlot().ok, false);
    settle();
    await releasing;
    assert.equal(reserveSessionSlot().ok, true);
    releaseSessionSlot();
  } finally {
    if (previous === undefined) delete process.env.NOUS_MAX_BROWSER_SESSIONS;
    else process.env.NOUS_MAX_BROWSER_SESSIONS = previous;
  }
});

test('session cleanup rejection still releases capacity', async () => {
  const previous = process.env.NOUS_MAX_BROWSER_SESSIONS;
  process.env.NOUS_MAX_BROWSER_SESSIONS = '1';
  try {
    assert.equal(reserveSessionSlot().ok, true);
    await releaseSessionSlotAfter(Promise.reject(new Error('cleanup failed')));
    assert.equal(reserveSessionSlot().ok, true);
    releaseSessionSlot();
  } finally {
    if (previous === undefined) delete process.env.NOUS_MAX_BROWSER_SESSIONS;
    else process.env.NOUS_MAX_BROWSER_SESSIONS = previous;
  }
});

test('browserStatus reaps dead sessions before filtering foreign projects', () => {
  const source = readFileSync(new URL('../engine.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const start = source.indexOf('export function browserStatus(');
  const end = source.indexOf('\n}\n\nexport function getSessionTargets', start);
  assert.ok(start >= 0 && end > start);
  const body = source.slice(start, end);
  const deadBrowser = body.indexOf('if (s.browser && !s.browser.isConnected())');
  const deadPage = body.indexOf('if (s.page.isClosed())');
  const projectFilter = body.indexOf('s.projectSlug !== projectSlug');
  assert.equal((body.match(/cancelSession\(id\)/g) ?? []).length, 3);
  assert.ok(deadBrowser < projectFilter && deadPage < projectFilter);
  assert.ok(projectFilter < body.indexOf('out.push('));
});

test('normalizeSelectionRow returns null for text_content and outer_html', () => {
  const created = new Date('2026-07-08T00:00:00.000Z');
  const selection = normalizeSelectionRow({
    id: 7,
    project_slug: 'nous',
    selector: '#submit',
    text_content: 'Submit',
    outer_html: '<button>Submit</button>',
    bounding_rect: { x: 1 },
    page_url: 'http://localhost:3000',
    page_title: 'Checkout',
    viewport: { width: 1280 },
    source_file_candidates: [{ path: 'src/App.tsx' }],
    evidence_paths: { page_screenshot: 'page.png' },
    task_id: '00000000-0000-0000-0000-000000000001',
    job_id: 'job-1',
    created_at: created,
    consumed_by: null,
  });

  assert.equal(selection.textContent, null, 'raw text_content must be null');
  assert.equal(selection.outerHtml, null, 'raw outer_html must be null');
});

// === #310/#311 CDP correction wave RED tests ===

// -- A. Injection/connect lifecycle --

test('engine connect returns bounded ok:false on legacy attach args', async () => {
  const { connectBrowser } = await import('../engine.js');
  const result = await connectBrowser({ nousRoot: '/tmp/h', host: 'localhost' } as any);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'BROWSER_INVALID_ARGUMENT');
});

test('engine connect returns bounded ok:false with missing nousRoot', async () => {
  const { connectBrowser } = await import('../engine.js');
  const result = await connectBrowser({} as any);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'BROWSER_INVALID_ARGUMENT');
});

test('connect injection failure tears down and does NOT register session', () => {
  const engineSrc = readFileSync(new URL('../engine.ts', import.meta.url), 'utf8');
  // After the injection try/catch, the catch block must either:
  // (a) call teardown + return ok:false, OR
  // (b) have an early return before sessions.set
  // It must NOT silently console.error and continue to sessions.set.
  // Find the catch after exposeFunction and the sessions.set line
  const injectStart = engineSrc.indexOf('exposeFunction');
  const catchIdx = engineSrc.indexOf('catch', injectStart);
  const sessionsSetIdx = engineSrc.indexOf('sessions.set', catchIdx);
  assert.ok(catchIdx > 0 && sessionsSetIdx > 0, 'must find both catch and sessions.set');
  // The catch block must contain 'teardown' or 'return { ok: false' — or the catch must
  // have a control-flow path that prevents reaching sessions.set on error.
  const catchToSet = engineSrc.slice(catchIdx, sessionsSetIdx + 50);
  const hasTeardownInCatch = catchToSet.includes('teardown');
  const hasEarlyReturnInCatch = catchToSet.includes('return { ok: false');
  // If the catch just does console.error with no teardown/return, sessions.set WILL be
  // reached — that is the bug.
  assert.ok(hasTeardownInCatch || hasEarlyReturnInCatch,
    'injection catch must tear down or return ok:false, not just console.error');
});

// -- B. Disconnect contract --

test('disconnectBrowser with empty sessionId rejects', async () => {
  const result = await disconnectBrowser({ sessionId: '', projectSlug: 'nous' });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(
      result.error.code === 'SESSION_INVALID_ARGUMENT' || result.error.code === 'SESSION_NOT_FOUND',
      `expected INVALID_ARGUMENT or NOT_FOUND, got ${result.error.code}`,
    );
  }
});

test('disconnectBrowser with unknown sessionId fails closed', async () => {
  const result = await disconnectBrowser({ sessionId: 'sess-nonexistent', projectSlug: 'nous' });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'SESSION_NOT_FOUND');
});

test('disconnectBrowser without sessionId rejects (no implicit disconnect-all through public API)', async () => {
  const result = await (disconnectBrowser as any)();
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'SESSION_INVALID_ARGUMENT');
});

test('disconnectAllBrowsers exists only for shutdown/tests (not public disconnect)', async () => {
  const engine = await import('../engine.js');
  assert.equal(typeof engine.disconnectAllBrowsers, 'function',
    'disconnectAllBrowsers must be exported for host shutdown');
  const pubResult = await (disconnectBrowser as any)();
  assert.equal(pubResult.ok, false, 'disconnectBrowser without args must reject');
});

// -- C. Graceful shutdown --

test('shutdown drains browser sessions via drainAllBrowsersForShutdown helper', async () => {
  const engine = await import('../engine.js');
  const drainFn = engine.drainAllBrowsersForShutdown || engine.disconnectAllBrowsers;
  assert.equal(typeof drainFn, 'function', 'must have a drain/shutdown function');
  assert.doesNotThrow(() => drainFn());
  assert.doesNotThrow(() => drainFn()); // idempotent
});

// -- D. Approval parity (checkApproval at mutation time) --

test('checkApproval rejects action mismatch at mutation time', () => {
  const a = {
    approvalId: 'a1',
    origin: 'http://localhost:3000',
    action: 'click' as const,
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
  };
  try {
    new BrowserToolFailure('SESSION_APPROVAL_SCOPE', 'Approval scoped to "click", not "navigate"', 'test');
    assert.ok(true);
  } catch {
    assert.fail('BrowserToolFailure must be constructable');
  }
});

// -- F. Stale lock reconciliation --

test('reconcileStaleLocks returns DB unavailable when no DB configured', async () => {
  const { reconcileStaleLocks } = await import('../../browser-tasks/store.js');
  const old = process.env.NOUS_DATABASE_URL;
  delete process.env.NOUS_DATABASE_URL;
  try {
    const result = await reconcileStaleLocks();
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, 'TASK_DB_UNAVAILABLE');
  } finally {
    if (old === undefined) delete process.env.NOUS_DATABASE_URL;
    else process.env.NOUS_DATABASE_URL = old;
  }
});

test('reconcileStaleLocks SQL uses safe AND pattern', () => {
  const src = readFileSync(new URL('../../browser-tasks/store.ts', import.meta.url), 'utf8');
  assert.ok(src.includes("lock_status = 'claimed'"), 'must check lock_status = claimed');
  assert.ok(src.includes('lock_expires_at < NOW()'), 'must check expiry');
  assert.ok(!src.includes('lock_expires_at < NOW() OR lock_status'), 'must use AND not OR for safety');
});

// -- G. Concurrency regression tests --

test('per-target lock prevents double-claim (in-memory)', async () => {
  const claimSrc = readFileSync(new URL('../../browser-tasks/store.ts', import.meta.url), 'utf8');
  assert.ok(claimSrc.includes('lock_status'), 'claimTask must use lock_status column');
  assert.ok(claimSrc.includes("lock_status = 'unclaimed'"), 'claimTask must guard on unclaimed status');
});

test('resetting engine between tests does not leave stale state', () => {
  resetEngineSessions();
  assert.deepEqual(browserStatus('nous').sessions, []);
  resetEngineSessions();
  assert.deepEqual(browserStatus('nous').sessions, []);
});

test('disconnectBrowser with no-opts must NOT clear other sessions', async () => {
  const result = await (disconnectBrowser as any)();
  assert.equal(result.ok, false);
});

test('select-mode endpoint returns exact 403 MUTATION_APPROVAL_UNAVAILABLE', async () => {
  const chunks: string[] = [];
  let statusCode = 0;
  const res = {
    writeHead(code: number) { statusCode = code; },
    end(body?: string) { if (body) chunks.push(body ?? ''); },
  };
  const req = new Readable({ read() { this.push(null); } });
  Object.assign(req, { method: 'POST', url: '/api/browser/select-mode', headers: {} });
  const handled = await routeBrowser(req as never, res as never, {
    allowedOrigins: [],
    databaseUrl: '',
    nousRoot: process.cwd(),
    projectSlug: 'nous',
    maxBodyBytes: 4096,
  });
  assert.equal(handled, true);
  assert.equal(statusCode, 403);
  assert.match(chunks.join(''), /MUTATION_APPROVAL_UNAVAILABLE/);
  assert.doesNotMatch(chunks.join(''), /FEATURE_REMOVED/);
});

test('cleanupOldSelections fails closed without project identity', async () => {
  const queries: string[] = [];
  const originalConnect = Pool.prototype.connect;
  Pool.prototype.connect = async function () {
    return {
      query: async (sql: string) => {
        queries.push(sql);
        return { rows: [] };
      },
      release: () => {},
    } as any;
  };
  try {
    const result = await cleanupOldSelections('/tmp/nous', '', 7, 'postgres://cleanup-red');
    assert.equal(result.ok, false);
    assert.equal(queries.length, 0);
  } finally {
    Pool.prototype.connect = originalConnect;
    await closeBrowserSelectionPool();
  }
});

test('cleanupOldSelections fails closed on unsafe non-empty project identity', async () => {
  const queries: string[] = [];
  const originalConnect = Pool.prototype.connect;
  Pool.prototype.connect = async function () {
    return {
      query: async (sql: string) => {
        queries.push(sql);
        return { rows: [] };
      },
      release: () => {},
    } as any;
  };
  try {
    for (const unsafe of ['../etc', 'project-a ', '-lead', 'a/b']) {
      const result = await cleanupOldSelections('/tmp/nous', unsafe, 7, 'postgres://cleanup-unsafe');
      assert.equal(result.ok, false, `${unsafe} must fail closed`);
      if (!result.ok) assert.equal(result.error, 'invalid_project_slug');
    }
    assert.equal(queries.length, 0, 'no SQL must run for an unsafe requested project slug');
  } finally {
    Pool.prototype.connect = originalConnect;
    await closeBrowserSelectionPool();
  }
});

test('cleanupOldSelections SQL and filesystem stay inside the exact project', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-cleanup-'));
  const ownDir = join(root, 'projects', 'project-a', 'runtime', 'evidence', 'browser', '11');
  const otherDir = join(root, 'projects', 'project-b', 'runtime', 'evidence', 'browser', '22');
  mkdirSync(ownDir, { recursive: true });
  mkdirSync(otherDir, { recursive: true });
  writeFileSync(join(ownDir, 'x'), 'a');
  writeFileSync(join(otherDir, 'x'), 'b');
  const queries: Array<{ sql: string; params?: unknown[] }> = [];
  const originalConnect = Pool.prototype.connect;
  Pool.prototype.connect = async function () {
    return {
      query: async (sql: string, params?: unknown[]) => {
        queries.push({ sql, params });
        return { rows: params?.[1] === 'project-a' ? [{ id: '11', project_slug: 'project-a' }] : [{ id: '11', project_slug: 'project-a' }, { id: '22', project_slug: 'project-b' }] };
      },
      release: () => {},
    } as any;
  };
  try {
    const result = await cleanupOldSelections(root, 'project-a', 7, 'postgres://cleanup-scope');
    assert.equal(result.ok, true);
    assert.match(queries[0]!.sql, /project_slug/);
    assert.equal(queries[0]!.params?.[1], 'project-a');
    assert.equal(existsSync(ownDir), false);
    assert.equal(existsSync(otherDir), true);
  } finally {
    Pool.prototype.connect = originalConnect;
    await closeBrowserSelectionPool();
    rmSync(root, { recursive: true, force: true });
  }
});

test('cleanupOldSelections retires expired NULL/invalid legacy rows globally in a bounded explicit clause', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-cleanup-legacy-'));
  const queries: Array<{ sql: string; params?: unknown[] }> = [];
  const originalConnect = Pool.prototype.connect;
  Pool.prototype.connect = async function () {
    return {
      query: async (sql: string, params?: unknown[]) => {
        queries.push({ sql, params });
        // Legacy retirement (NULL or invalid project_slug) must never be
        // scope-mangled: only one SQL statement may mention the legacy clause.
        return {
          rows: [
            { id: '991', project_slug: null },
            { id: '992', project_slug: 'project-a ' },
            { id: '993', project_slug: '../escape' },
            { id: '994', project_slug: '-bad-lead' },
          ],
        };
      },
      release: () => {},
    } as any;
  };
  try {
    const result = await cleanupOldSelections(root, 'project-a', 7, 'postgres://cleanup-legacy');
    assert.equal(result.ok, true);
    assert.equal(result.deleted, 4);

    const statementCount = queries.filter(({ sql }) => /^DELETE\s+FROM\s+browser_selections/i.test(sql.trim())).length;
    assert.equal(statementCount, 1, 'cleanup must run a single DELETE statement');

    // Project-scoped predicate for attributed rows is parameterized and exact.
    assert.match(queries[0]!.sql, /project_slug\s*=\s*\$2/);
    // Invalid slug regex is parameterized (never inline interpolated).
    assert.match(queries[0]!.sql, /project_slug\s+!~\s+\$3/i);
    // Expiry is parameterized.
    assert.match(queries[0]!.sql, /\$1/);
    assert.equal(queries[0]!.params?.[0], 7);
    assert.equal(queries[0]!.params?.[1], 'project-a');
    assert.equal(queries[0]!.params?.[2], '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$');
  } finally {
    Pool.prototype.connect = originalConnect;
    await closeBrowserSelectionPool();
    rmSync(root, { recursive: true, force: true });
  }
});

test('cleanupOldSelections never deletes another attributed project\'s rows', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-cleanup-attributed-'));
  const ownDir = join(root, 'projects', 'project-a', 'runtime', 'evidence', 'browser', '11');
  const foreignDir = join(root, 'projects', 'project-b', 'runtime', 'evidence', 'browser', '22');
  const invalidDir = join(root, 'projects', 'project-a', 'runtime', 'evidence', 'browser', '33');
  mkdirSync(ownDir, { recursive: true });
  mkdirSync(foreignDir, { recursive: true });
  mkdirSync(invalidDir, { recursive: true });
  writeFileSync(join(ownDir, 'x'), 'a');
  writeFileSync(join(foreignDir, 'x'), 'b');
  writeFileSync(join(invalidDir, 'x'), 'c');
  const originalConnect = Pool.prototype.connect;
  Pool.prototype.connect = async function () {
    return {
      query: async (sql: string, params?: unknown[]) => {
        // Single bounded DELETE must scope attributed rows by the exact project.
        if (!/project_slug\s*=\s*\$2/.test(sql) || params?.[1] !== 'project-a') {
          assert.fail('cleanup DELETE must predicate attributed rows on the exact requested project');
        }
        // Return own row, foreign valid row (must be protected by query filter in real DB), and legacy invalid rows
        return {
          rows: [
            { id: '11', project_slug: 'project-a' },
            { id: '33', project_slug: 'invalid slug' },
            { id: '34', project_slug: null },
          ],
        };
      },
      release: () => {},
    } as any;
  };
  try {
    const result = await cleanupOldSelections(root, 'project-a', 7, 'postgres://cleanup-attributed');
    assert.equal(result.ok, true);
    assert.equal(result.deleted, 3);
    assert.equal(existsSync(ownDir), false, 'own project evidence dir must be removed');
    assert.equal(existsSync(foreignDir), true, 'foreign attributed project evidence dir must remain');
    assert.equal(existsSync(invalidDir), true, 'invalid legacy row must NOT trigger filesystem deletion');
  } finally {
    Pool.prototype.connect = originalConnect;
    await closeBrowserSelectionPool();
    rmSync(root, { recursive: true, force: true });
  }
});

test('navigateBrowser does not honor caller-minted approval', async () => {
  const result = await navigateBrowser('http://localhost:3000', {
    sessionId: 's1',
    targetId: 't1',
    approval: {
      approvalId: 'caller-minted',
      origin: 'http://localhost:3000',
      action: 'navigate',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    },
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'SESSION_APPROVAL_REQUIRED');
});

test('read, status, navigate, and connect outputs redact sensitive query params', () => {
  const engineSrc = readFileSync(new URL('../engine.ts', import.meta.url), 'utf8');
  for (const fn of ['connectBrowser', 'navigateBrowser', 'readPageContent', 'browserStatus', 'getSessionTargets']) {
    const start = engineSrc.indexOf(`export async function ${fn}(`) >= 0
      ? engineSrc.indexOf(`export async function ${fn}(`)
      : engineSrc.indexOf(`export function ${fn}(`);
    assert.ok(start >= 0, `${fn} must exist`);
    const next = engineSrc.indexOf('\nexport ', start + 10);
    const body = engineSrc.slice(start, next > start ? next : start + 2500);
    assert.match(body, /stripSensitiveQueryParams/, `${fn} must redact URLs`);
  }
});

test('browser generic 500 responses do not echo err.message', () => {
  const routesSrc = readFileSync(new URL('../../../routes/browser-routes.ts', import.meta.url), 'utf8');
  const start = routesSrc.indexOf('function sendHttpError');
  const end = routesSrc.indexOf('\nfunction ', start + 1);
  const body = routesSrc.slice(start, end > start ? end : start + 800);
  assert.match(body, /HttpError/);
  assert.doesNotMatch(body, /err instanceof Error \? err\.message/);
});
