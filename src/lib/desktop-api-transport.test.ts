import assert from 'node:assert/strict';
import test from 'node:test';

import { readDesktopApiReply, type DesktopApiReply } from './desktop-api-transport';

/**
 * The packaged desktop reads through Rust, not through `fetch`.
 *
 * The window is served from `tauri.localhost` with no development proxy, so it
 * holds no API token and every direct read answers 401. The host makes the
 * request with the credential it already owns and hands back the service's
 * literal answer — so this boundary's whole job is to decide what that answer
 * was, without ever inventing one.
 */
test('a 2xx reply yields the parsed body', () => {
  const reply = readDesktopApiReply({ status: 200, body: '{"activeProject":"nous"}' });
  assert.deepEqual(reply, { ok: true, data: { activeProject: 'nous' } });
});

test('the service\'s own refusal is reported as itself, never as an outage', () => {
  // These are different facts and the UI says different things about them: a
  // 401 means the credential was wrong, a failure to reach the host means the
  // service may not be running at all.
  assert.deepEqual(readDesktopApiReply({ status: 401, body: '{}' }), { ok: false, status: 401 });
  assert.deepEqual(readDesktopApiReply({ status: 404, body: '{}' }), { ok: false, status: 404 });
  assert.deepEqual(readDesktopApiReply({ status: 500, body: '' }), { ok: false, status: 500 });
});

test('a 2xx carrying an unreadable body is a failure, not an empty success', () => {
  // Returning `{}` here would let a truncated or malformed answer look like a
  // service that legitimately had nothing to say.
  for (const body of ['not json', '', '{"unterminated":']) {
    assert.deepEqual(readDesktopApiReply({ status: 200, body }), { ok: false, status: 200 },
      JSON.stringify(body));
  }
});

test('a reply that is not the host\'s shape is refused rather than coerced', () => {
  // The reply crosses an IPC boundary. Anything that does not match the shape
  // this host produces is treated as no answer at all.
  for (const hostile of [null, undefined, 'ok', 42, [], { status: '200', body: '{}' },
    { status: 200 }, { body: '{}' }, { status: 200, body: 7 }]) {
    assert.deepEqual(readDesktopApiReply(hostile as unknown as DesktopApiReply), { ok: false, status: 0 },
      JSON.stringify(hostile ?? null));
  }
});
