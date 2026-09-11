import assert from 'node:assert/strict';
import test from 'node:test';
import { createStartReadiness, START_READINESS_MAX } from '../native-start-readiness.js';

/**
 * The readiness signal the host polls.
 *
 * `startup_ready` had no producer: every `set_state(…, Ready)` in the Rust host
 * lived behind `#[cfg(test)]`, so a launched process could only ever reach the
 * 30-second `startup_timeout` — a healthy CLI and a hung one looked identical.
 *
 * The honest evidence is the start-context pickup: only a CLI this host spawned
 * reaches it, so a delivery proves that process launched and ran its
 * SessionStart hook. This holds that observation just long enough for the host
 * to read it once, and nothing more: no context bytes, no capsule, no
 * credential — an execution id and the fact that delivery happened.
 */
test('a delivery is readable exactly once, and never invented', () => {
  const readiness = createStartReadiness();
  assert.equal(readiness.take('e1'), false, 'nothing was delivered, so nothing is ready');
  readiness.record('e1');
  assert.equal(readiness.take('e1'), true);
  assert.equal(readiness.take('e1'), false,
    'a consumed signal must not re-arm; the host would emit startup_ready twice');
});

test('signals are per-execution and never leak across work', () => {
  const readiness = createStartReadiness();
  readiness.record('e1');
  assert.equal(readiness.take('e2'), false, 'another execution is not this one');
  assert.equal(readiness.take('e1'), true);
});

test('a repeated delivery before any read still yields one signal', () => {
  // A CLI that re-runs its hook (a resumed or restarted session within the same
  // launch) must not queue up several readiness events for one process.
  const readiness = createStartReadiness();
  readiness.record('e1');
  readiness.record('e1');
  assert.equal(readiness.take('e1'), true);
  assert.equal(readiness.take('e1'), false);
});

test('the store is bounded, dropping the oldest rather than growing forever', () => {
  // It is fed by an authenticated local route, but it is still a process-
  // lifetime structure. An unbounded set would grow with every launch that was
  // never polled — a host that crashed before reading leaves its entry behind.
  const readiness = createStartReadiness();
  for (let i = 0; i <= START_READINESS_MAX; i += 1) readiness.record(`e${i}`);
  assert.equal(readiness.take('e0'), false, 'the oldest entry was evicted');
  assert.equal(readiness.take(`e${START_READINESS_MAX}`), true, 'the newest survives');
});

test('an unusable execution id records nothing', () => {
  // The id reaching here is already validated by the route, so this is a second
  // wall rather than the first: an empty or absurd key must not become an entry
  // that a later read could match.
  const readiness = createStartReadiness();
  readiness.record('');
  assert.equal(readiness.take(''), false);
});
