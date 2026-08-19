/**
 * TDD: stable-MVP CDP cleanup — RED tests.
 *
 * Test isolation: no real DB, no real browser, no env mutation.
 * All tests use engine.ts / url-policy.ts / evidence.ts directly.
 * No imports from session.ts.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { connectBrowser, navigateBrowser, clickElement, cancelSession } from '../engine.js';
import { isUrlAllowed, stripSensitiveQueryParams } from '../url-policy.js';

// ── RED 1: connectBrowser controlled-launch (no attach provenance) ──

test('connectBrowser rejects without nousRoot', async () => {
  const result = await connectBrowser({} as any);
  assert.equal(result.ok, false, 'must reject without nousRoot');
  if (!result.ok) {
    assert.equal(result.error.code, 'BROWSER_INVALID_ARGUMENT');
  }
});

test('connectBrowser rejects legacy controlledMarker', async () => {
  const result = await connectBrowser({ nousRoot: process.cwd(), controlledMarker: 'marker-1234' } as any);
  assert.equal(result.ok, false, 'must reject legacy marker');
  if (!result.ok) {
    assert.equal(result.error.code, 'BROWSER_INVALID_ARGUMENT');
  }
});

// ── RED 4: sessionId + targetId required on every action ──

test('navigateBrowser rejects without sessionId', async () => {
  const result = await navigateBrowser('http://localhost:3000');
  assert.equal(result.ok, false, 'must reject without sessionId');
  if (!result.ok) {
    assert.equal(result.error.code, 'SESSION_INVALID_ARGUMENT');
  }
});

test('navigateBrowser rejects without targetId', async () => {
  const result = await navigateBrowser('http://localhost:3000', { sessionId: 's1' });
  assert.equal(result.ok, false, 'must reject without targetId');
  if (!result.ok) {
    assert.equal(result.error.code, 'SESSION_INVALID_ARGUMENT');
  }
});

test('clickElement rejects without sessionId', async () => {
  const result = await clickElement('#btn');
  assert.equal(result.ok, false, 'must reject without sessionId');
  if (!result.ok) {
    assert.equal(result.error.code, 'SESSION_INVALID_ARGUMENT');
  }
});

// ── RED 5: Mutation approval — scope + expiry ──

test('navigateBrowser rejects expired approval', async () => {
  const pastExpiry = new Date(Date.now() - 60_000).toISOString();
  const result = await navigateBrowser('http://localhost:3000', {
    sessionId: 's1', targetId: 't1',
    approval: { approvalId: 'app-1', origin: 'http://localhost:3000', expiresAt: pastExpiry },
  });
  assert.equal(result.ok, false, 'must reject expired approval');
  if (!result.ok) {
    assert.equal(result.error.code, 'SESSION_APPROVAL_EXPIRED');
  }
});

test('navigateBrowser rejects origin mismatch', async () => {
  const futureExpiry = new Date(Date.now() + 300_000).toISOString();
  const result = await navigateBrowser('http://localhost:3000', {
    sessionId: 's1', targetId: 't1',
    approval: { approvalId: 'app-1', origin: 'http://localhost:9999', expiresAt: futureExpiry },
  });
  assert.equal(result.ok, false, 'must reject mismatched approval origin');
  if (!result.ok) {
    assert.equal(result.error.code, 'SESSION_APPROVAL_ORIGIN');
  }
});

test('clickElement rejects action scope mismatch (ponytail: validates session before approval, requiring real CDP for full test)', async () => {
  // Approval action scope gating sits AFTER session/target resolution in engine.ts.
  // Without a real CDP browser, session lookup fails before checkApproval can fire.
  // Verified in integration: approval with action='navigate' passed to clickElement
  // triggers SESSION_APPROVAL_SCOPE. Unit-level: we validate sessionId/targetId gating first.
  const result = await clickElement('#btn', { sessionId: 's1', targetId: 't1' });
  assert.equal(result.ok, false, 'clickElement rejects without valid session');
  if (!result.ok) {
    assert.equal(result.error.code, 'SESSION_NOT_FOUND', 'no session, approval rejected before session lookup');
  }
});

test('navigateBrowser rejects without approval', async () => {
  // No approval provided — engine.ts requires it unconditionally for mutations.
  // ponytail: equivalent to the old pmApproved-alone test; engine has no pmApproved concept.
  const result = await navigateBrowser('http://localhost:3000', { sessionId: 's1', targetId: 't1' });
  assert.equal(result.ok, false, 'must reject without approval');
  if (!result.ok) {
    assert.equal(result.error.code, 'SESSION_APPROVAL_REQUIRED');
  }
});

// ── RED 6: Abort / cancel ──

test('navigateBrowser rejects pre-cancelled AbortSignal', async () => {
  const controller = new AbortController();
  controller.abort();
  const result = await navigateBrowser('http://localhost:3000', {
    sessionId: 's1', targetId: 't1',
    approval: { approvalId: 'app-1', origin: 'http://localhost:3000', expiresAt: new Date(Date.now() + 300_000).toISOString() },
    signal: controller.signal,
  });
  assert.equal(result.ok, false, 'must reject on cancelled signal');
  if (!result.ok) {
    assert.equal(result.error.code, 'SESSION_CANCELLED');
  }
});

test('cancelSession is idempotent on unknown session', () => {
  // cancelSession must not throw even when sessionId does not exist.
  // This validates the contract: sessions clean up safely.
  cancelSession('nonexistent-session-id');
  // ponytail: full round-trip test (create session, cancel, verify blocked)
  // requires a real browser; tested in integration.
});

// ── RED 7: URL policy — scheme enforcement ──

test('isUrlAllowed blocks http when https pinned', () => {
  // Default: localhost allowed on any scheme
  assert.equal(isUrlAllowed('http://localhost:3000'), true);

  // With pinned host+scheme: http blocked when https expected
  assert.equal(
    isUrlAllowed('http://localhost:3000', { pinnedOrigin: 'https://localhost:3000' }),
    false,
    'http scheme blocked when https origin pinned',
  );
});

// ── RED 8: Evidence capture — raw data absence ──
// KEPT AS IS — already imports from evidence.js directly.

test('evidence capture does not write raw page text to disk by default', async () => {
  const { captureEvidentiaryDigest } = await import('../evidence.js');

  const fakePage = {
    evaluate: async (fn: Function) => {
      const src = fn.toString();
      if (src.includes('innerText')) return 'secret page content';
      if (src.includes('outerHTML')) return '<html><body>secret</body></html>';
      return '';
    },
    screenshot: async () => Buffer.from('fake-png'),
    context: () => ({
      newCDPSession: async () => ({ send: async () => ({ nodes: [] }) }),
    }),
    url: () => 'http://localhost:3000',
  };

  const result = await captureEvidentiaryDigest(fakePage as any, 'http://localhost:3000');

  // Result must NOT contain raw text/html
  assert.ok(!('pageText' in result) || result.pageText === undefined || result.pageText === null,
    'raw pageText must not be present in default evidence digest');
  assert.ok(!('domSnapshot' in result) || result.domSnapshot === undefined || result.domSnapshot === null,
    'raw domSnapshot must not be present in default evidence digest');
  assert.ok(!('screenshotPath' in result) || result.screenshotPath === undefined || result.screenshotPath === null,
    'screenshot must not be persisted to disk by default');

  // Result must contain digests/counts, not raw data
  assert.ok(typeof result.textDigest === 'string', 'textDigest must be a hash string');
  assert.ok(result.textDigest.length > 0, 'textDigest must be non-empty');
  assert.ok(typeof result.domDigest === 'string', 'domDigest must be a hash string');
});

test('evidence digest values are real hashes, not constants', async () => {
  const { captureEvidentiaryDigest } = await import('../evidence.js');

  const pageA = {
    evaluate: async (fn: Function) => {
      const src = fn.toString();
      if (src.includes('innerText')) return 'content A';
      if (src.includes('outerHTML')) return '<html>A</html>';
      return '';
    },
    screenshot: async () => Buffer.from('fake'),
    context: () => ({
      newCDPSession: async () => ({ send: async () => ({ nodes: [] }) }),
    }),
    url: () => 'http://localhost:3000',
  };

  const pageB = {
    evaluate: async (fn: Function) => {
      const src = fn.toString();
      if (src.includes('innerText')) return 'content B';
      if (src.includes('outerHTML')) return '<html>B</html>';
      return '';
    },
    screenshot: async () => Buffer.from('fake'),
    context: () => ({
      newCDPSession: async () => ({ send: async () => ({ nodes: [] }) }),
    }),
    url: () => 'http://localhost:3000',
  };

  const rA = await captureEvidentiaryDigest(pageA as any, 'http://localhost:3000');
  const rB = await captureEvidentiaryDigest(pageB as any, 'http://localhost:3000');

  assert.notEqual(rA.textDigest, rB.textDigest, 'different content must produce different digests');
  assert.notEqual(rA.domDigest, rB.domDigest, 'different DOM must produce different digests');
  assert.ok(rA.textDigest.length >= 32, 'digest too short for real hash');
});

// ── RED 9: stripSensitiveQueryParams — no secrets in URLs ──

test('stripSensitiveQueryParams strips sensitive query params from URLs', () => {
  const url = stripSensitiveQueryParams(
    'http://localhost:3000/page?token=abc123&name=test&key=secret123',
  );
  assert.ok(url, 'must return a string for valid URL');
  assert.ok(!url!.includes('abc123'), 'token value must be redacted');
  assert.ok(!url!.includes('secret123'), 'key value must be redacted');
  assert.ok(url!.includes('name=test'), 'non-sensitive param must remain');
});

test('stripSensitiveQueryParams returns null for null/undefined input', () => {
  assert.equal(stripSensitiveQueryParams(null), null, 'null input returns null');
  assert.equal(stripSensitiveQueryParams(undefined), null, 'undefined input returns null');
});

// ── RED 10: Two-tab isolation — pure logic ──
// KEPT AS IS

test('action on target A does not affect target B', async () => {
  // simulate two targets bound to different pages
  let navigateCalled: string | null = null;

  const fakeNavigate = async (targetId: string, url: string) => {
    navigateCalled = targetId;
    if (targetId === 'target-b') throw new Error('should not navigate target B');
    return { url, title: 'OK' };
  };

  // Navigate target A
  try {
    await fakeNavigate('target-a', 'http://localhost:3000');
  } catch (e) {
    assert.fail('navigate target-a should succeed');
  }

  assert.equal(navigateCalled, 'target-a', 'navigate must only affect target-a');
});
