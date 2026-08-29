/**
 * Browser capture-actions contract (product workspace mockup).
 *
 * The approved mockup gives the Browser surface two capture choices:
 *
 *   Pen       — "Capture text"      · selector, bounds, digest
 *   Lightning — "Flash screenshot"  · disabled with a truthful reason
 *
 * The screenshot boundary is the point of this module. `/api/browser/screenshot`
 * was REMOVED and answers 410 FEATURE_REMOVED, and `GET /api/browser/status`
 * carries no screenshot-capability field at all — its sessions carry only
 * `sessionId`, `connected`, `connectedAt` and `targets`. So the action is
 * disabled unless a live capability explicitly says otherwise, and the
 * unavailable reason is stated rather than implied.
 *
 * Pure projection: nothing here fetches, mutates or dispatches.
 *
 * Source-text assertions follow the established convention (node:test +
 * readFileSync), because the repo runner has no DOM library.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { describe } from 'node:test';
import {
  BROWSER_CAPTURE_ACTIONS,
  CAPTURE_TEXT_REASON,
  NO_SESSION_REASON,
  NO_TARGET_REASON,
  SCREENSHOT_UNAVAILABLE_REASON,
  describeBrowserSurface,
  describeCaptureActions,
  readBrowserStatus,
  readBrowserTextCapture,
} from './browser-capture';

const root = process.cwd();
const readSrc = (...parts: string[]) => readFileSync(join(root, 'src', ...parts), 'utf8');

/** A well-formed status body carrying one connected session. */
const connected = (targets: Array<{ targetId: string; url: string | null }> = []) => ({
  ok: true,
  sessions: [{ sessionId: 's1', connected: true, connectedAt: '2026-01-01T00:00:00.000Z', targets }],
});

describe('the two capture choices are offered in the approved order', () => {
  test('Pen "Capture text" comes first, Lightning "Flash screenshot" second', () => {
    assert.deepEqual(BROWSER_CAPTURE_ACTIONS.map((a) => a.key), ['text', 'screenshot']);
  });

  test('each action carries the mockup title and its instrument name', () => {
    const [text, shot] = BROWSER_CAPTURE_ACTIONS;
    assert.equal(text.title, 'Capture text');
    assert.equal(text.instrument, 'Pen');
    assert.equal(shot.title, 'Flash screenshot');
    assert.equal(shot.instrument, 'Lightning');
  });
});

describe('screenshot stays disabled without a live capability', () => {
  test('an absent status read disables screenshot with a truthful reason', () => {
    const [, shot] = describeCaptureActions(readBrowserStatus(undefined));
    assert.equal(shot.enabled, false);
    assert.equal(shot.reason, SCREENSHOT_UNAVAILABLE_REASON);
    assert.match(shot.reason, /unavailable/i, 'the reason names the state plainly');
  });

  test('a connected session alone does NOT enable screenshot', () => {
    // RED: treating "a browser is connected" as "screenshots work" would
    // revive a 410 endpoint from a field the contract never carried.
    const [, shot] = describeCaptureActions(readBrowserStatus(connected()));
    assert.equal(shot.enabled, false, 'connection is not a screenshot capability');
    assert.equal(shot.reason, SCREENSHOT_UNAVAILABLE_REASON);
  });

  test('the reason never promises a future unlock', () => {
    assert.doesNotMatch(SCREENSHOT_UNAVAILABLE_REASON, /soon|coming|will be|temporar/i);
  });
});

describe('capture text follows the live session contract', () => {
  test('it is disabled while no browser session is connected', () => {
    const [text] = describeCaptureActions(readBrowserStatus({ ok: true, sessions: [] }));
    assert.equal(text.enabled, false);
    assert.equal(text.reason, NO_SESSION_REASON);
  });

  test('it is offered once a connected session has a bound target', () => {
    const [text] = describeCaptureActions(readBrowserStatus(connected([{ targetId: 't1', url: null }])));
    assert.equal(text.enabled, true);
    assert.equal(text.reason, CAPTURE_TEXT_REASON);
  });

  test('it stays disabled when a connected session has no target to read', () => {
    const [text] = describeCaptureActions(readBrowserStatus(connected()));
    assert.equal(text.enabled, false);
    assert.equal(text.reason, NO_TARGET_REASON);
  });

  test('an unavailable read disables it rather than offering a dead control', () => {
    const [text] = describeCaptureActions(readBrowserStatus(undefined));
    assert.equal(text.enabled, false);
  });
});

describe('the status read fails closed', () => {
  test('a malformed body is unavailable, never an empty session list', () => {
    for (const bad of [undefined, null, 42, 'ok', {}, { ok: true }, { ok: true, sessions: 'x' }]) {
      assert.equal(readBrowserStatus(bad).state, 'unavailable',
        `${JSON.stringify(bad)} must not read as "no sessions"`);
    }
  });

  test('a well-formed empty list is ready, not unavailable', () => {
    const read = readBrowserStatus({ ok: true, sessions: [] });
    assert.equal(read.state, 'ready');
    assert.equal(read.state === 'ready' && read.sessions.length, 0);
  });

  test('session rows keep only contract fields', () => {
    const read = readBrowserStatus({
      ok: true,
      sessions: [{
        sessionId: 's1',
        connected: true,
        connectedAt: '2026-01-01T00:00:00.000Z',
        targets: [{ targetId: 't1', url: 'http://127.0.0.1:4501/work' }],
        secret: 'must-not-survive',
      }],
    });
    assert.equal(read.state, 'ready');
    if (read.state !== 'ready') return;
    assert.equal(Object.hasOwn(read.sessions[0], 'secret'), false, 'unknown fields are dropped');
    assert.equal(read.sessions[0].targets[0].targetId, 't1');
  });

  test('a disconnected session is not counted as connected', () => {
    const read = readBrowserStatus({
      ok: true,
      sessions: [{ sessionId: 's1', connected: false, connectedAt: null, targets: [] }],
    });
    const [text] = describeCaptureActions(read);
    assert.equal(text.enabled, false, 'only a connected session can be captured from');
  });
});

describe('the text capture response fails closed', () => {
  test('it accepts only the bounded digest response from the live read route', () => {
    assert.deepEqual(readBrowserTextCapture({
      ok: true,
      textDigest: 'a'.repeat(64),
      url: 'http://127.0.0.1/work',
      title: 'Nous',
      rawText: 'must-not-survive',
    }), {
      state: 'ready',
      textDigest: 'a'.repeat(64),
      url: 'http://127.0.0.1/work',
      title: 'Nous',
    });
  });

  test('it rejects malformed or error-shaped responses', () => {
    for (const body of [
      undefined,
      {},
      { ok: false },
      { ok: true, textDigest: 'short', url: 'http://x', title: 'x' },
      { ok: true, textDigest: 'g'.repeat(64), url: 'http://x', title: 'x' },
    ]) {
      assert.deepEqual(readBrowserTextCapture(body), { state: 'unavailable' });
    }
  });
});

describe('the surface states its own boundary', () => {
  test('an unavailable read is never rendered as a working browser', () => {
    const surface = describeBrowserSurface(readBrowserStatus(undefined));
    assert.equal(surface.available, false);
    assert.match(surface.notice, /unavailable/i);
  });

  test('no connected session reports that plainly', () => {
    const surface = describeBrowserSurface(readBrowserStatus({ ok: true, sessions: [] }));
    assert.equal(surface.available, false);
    assert.equal(surface.notice, NO_SESSION_REASON);
  });

  test('a connected session names the target it is bound to', () => {
    const surface = describeBrowserSurface(
      readBrowserStatus(connected([{ targetId: 't1', url: 'http://127.0.0.1:4501/work' }])),
    );
    assert.equal(surface.available, true);
    assert.equal(surface.targetId, 't1');
    assert.equal(surface.url, 'http://127.0.0.1:4501/work');
  });

  test('a connected session with no target claims no target', () => {
    const surface = describeBrowserSurface(readBrowserStatus(connected()));
    assert.equal(surface.targetId, null);
    assert.equal(surface.url, null);
  });
});

describe('the removed endpoint stays removed', () => {
  test('no source in this module names the 410 screenshot route', () => {
    assert.equal(readSrc('lib', 'browser-capture.ts').includes('/api/browser/screenshot'), false,
      'the route answers 410 FEATURE_REMOVED; nothing may call it');
  });

  test('the module issues no mutation and no fetch', () => {
    assert.doesNotMatch(readSrc('lib', 'browser-capture.ts'),
      /fetch\(|method:\s*['"](?:POST|PUT|PATCH|DELETE)['"]/, 'this is a pure projection');
  });
});
