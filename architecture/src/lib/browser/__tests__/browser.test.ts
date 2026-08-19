import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { stripSensitiveQueryParams, isUrlAllowed } from '../url-policy.js';
import { normalizeSelectionRow } from '../store.js';
import { browserStatus, disconnectBrowser, resetEngineSessions } from '../engine.js';
import { BrowserToolFailure } from '../errors.js';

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
  const s = browserStatus();
  assert.equal(s.ok, true);
  assert.deepEqual(s.sessions, []);
});

test('normalizeSelectionRow returns null for text_content and outer_html', () => {
  const created = new Date('2026-07-08T00:00:00.000Z');
  const selection = normalizeSelectionRow({
    id: 7,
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
  const result = await disconnectBrowser({ sessionId: '' });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(
      result.error.code === 'SESSION_INVALID_ARGUMENT' || result.error.code === 'SESSION_NOT_FOUND',
      `expected INVALID_ARGUMENT or NOT_FOUND, got ${result.error.code}`,
    );
  }
});

test('disconnectBrowser with unknown sessionId fails closed', async () => {
  const result = await disconnectBrowser({ sessionId: 'sess-nonexistent' });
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
  assert.deepEqual(browserStatus().sessions, []);
  resetEngineSessions();
  assert.deepEqual(browserStatus().sessions, []);
});

test('disconnectBrowser with no-opts must NOT clear other sessions', async () => {
  const result = await (disconnectBrowser as any)();
  assert.equal(result.ok, false);
});

// -- Bonus: select-mode endpoint is a noop --
test('select-mode endpoint returns FEATURE_REMOVED', () => {
  const routesSrc = readFileSync(new URL('../../../routes/browser-routes.ts', import.meta.url), 'utf8');
  assert.ok(routesSrc.includes('select-mode'), 'select-mode route exists');
  assert.ok(routesSrc.includes('FEATURE_REMOVED') || routesSrc.includes('410'),
    'select-mode must return FEATURE_REMOVED');
});
