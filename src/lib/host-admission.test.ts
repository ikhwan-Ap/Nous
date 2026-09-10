import assert from 'node:assert/strict';
import test from 'node:test';
import { readAdmissionStatus } from './host-admission';

const identity = { projectId: 'nous', sessionId: 's1', executionId: 'e1' };

test('an admitted answer carries the identity the server resolved', () => {
  const read = readAdmissionStatus({ admitted: true, identity, reason: null });
  assert.deepEqual(read, { admitted: true, identity, reason: null });
});

test('a refusal carries its reason and no bindable identity', () => {
  const read = readAdmissionStatus({ admitted: false, identity: null, reason: 'unknown_execution' });
  assert.deepEqual(read, { admitted: false, identity: null, reason: 'unknown_execution' });
});

test('an identity is never accepted alongside a negative admission', () => {
  // A body claiming "not admitted" while still naming an execution would let
  // the pane bind to work the authority just declined to vouch for.
  const read = readAdmissionStatus({ admitted: false, identity, reason: 'unknown_execution' });
  assert.equal(read.identity, null);
  assert.equal(read.admitted, false);
});

test('a malformed body binds nothing rather than half a session', () => {
  for (const body of [
    null,
    undefined,
    'admitted',
    [],
    {},
    { admitted: true, identity: null, reason: null },
    { admitted: true, identity: { projectId: 'nous' }, reason: null },
    { admitted: true, identity: { ...identity, executionId: 42 }, reason: null },
    { admitted: 'yes', identity, reason: null },
  ]) {
    const read = readAdmissionStatus(body);
    assert.equal(read.identity, null, `${JSON.stringify(body)} is not a bindable answer`);
    assert.equal(read.admitted, false);
  }
});

test('an unreadable answer is reported as unreadable, not as a refusal it never gave', () => {
  const read = readAdmissionStatus({ nonsense: true });
  assert.equal(read.reason, 'unreadable_response');
});
