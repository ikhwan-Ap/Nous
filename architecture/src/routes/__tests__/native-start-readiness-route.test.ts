import assert from 'node:assert/strict';
import test from 'node:test';
import { createStartReadiness } from '../../lib/integrations/native-start-readiness.js';
import { NATIVE_START_READINESS_PATH, routeNativeStartReadiness } from '../native-start-readiness-route.js';

/**
 * The host's read of the correlated startup signal.
 *
 * It exists so the Rust host can promote an owned process from `starting` to
 * `ready` on evidence rather than on a guess. The route reports one bit for one
 * execution and carries nothing else — no context, no capsule, no credential,
 * no terminal text.
 */
function call(url: string, readiness = createStartReadiness()) {
  const req = { method: 'GET', url, headers: {} };
  let status = 0;
  let headers: Record<string, string> = {};
  let text = '';
  const res = {
    writeHead(code: number, h: Record<string, string>) { status = code; headers = h; },
    end(value: string) { text = value; },
  };
  const handled = routeNativeStartReadiness(req as never, res as never, { readiness });
  return { handled, status, headers, body: text ? JSON.parse(text) : null };
}

test('a delivered pickup reads ready exactly once', () => {
  const readiness = createStartReadiness();
  readiness.record('e1');
  const first = call(`${NATIVE_START_READINESS_PATH}?executionId=e1`, readiness);
  assert.equal(first.handled, true);
  assert.equal(first.status, 200);
  assert.equal(first.body.status, 'ready');
  assert.equal(first.body.contractVersion, 'nous_local_host/v1');
  assert.equal(first.headers['Cache-Control'], 'no-store');
  assert.equal(Number(first.headers['Content-Length']) > 0, true);
  // Consumed: a signal that stayed readable would have the host emit
  // startup_ready on every poll for the life of the process.
  assert.equal(call(`${NATIVE_START_READINESS_PATH}?executionId=e1`, readiness).body.status, 'not_observed');
});

test('nothing observed is reported as nothing observed, never as a failure', () => {
  // The distinction the startup work established: silence is not a fault. A
  // launch still inside its deadline reads not_observed, which is not an error
  // and must not be surfaced as one.
  const reply = call(`${NATIVE_START_READINESS_PATH}?executionId=e1`);
  assert.equal(reply.status, 200);
  assert.equal(reply.body.status, 'not_observed');
});

test('the route answers only its own exact GET', () => {
  // A POST here is not a read. A prefix neighbour is not this route.
  const post = { method: 'POST', url: `${NATIVE_START_READINESS_PATH}?executionId=e1`, headers: {} };
  const res = { writeHead() {}, end() {} };
  assert.equal(routeNativeStartReadiness(post as never, res as never, { readiness: createStartReadiness() }), false);
  const other = { method: 'GET', url: '/api/host-control/start-context?executionId=e1', headers: {} };
  assert.equal(routeNativeStartReadiness(other as never, res as never, { readiness: createStartReadiness() }), false);
});

test('a malformed or ambiguous identity is refused without consuming anything', () => {
  const readiness = createStartReadiness();
  readiness.record('e1');
  for (const query of ['', '?executionId=', '?executionId=%0D%0A', '?executionId=e1&executionId=e2']) {
    const reply = call(`${NATIVE_START_READINESS_PATH}${query}`, readiness);
    assert.equal(reply.body.status, 'not_observed', query);
  }
  assert.equal(call(`${NATIVE_START_READINESS_PATH}?executionId=e1`, readiness).body.status, 'ready',
    'a refused read must not have consumed the real signal');
});
