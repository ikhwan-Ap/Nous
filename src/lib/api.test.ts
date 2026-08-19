import test from 'node:test';
import assert from 'node:assert/strict';
import { authHeaders, describeApiFailure } from './api';

test('does not send an empty bearer header', () => {
  assert.deepEqual(authHeaders(), {});
});

test('describes unauthorized access as backend setup, not a login prompt', () => {
  assert.equal(describeApiFailure(new Error('unauthorized')), 'The local Nous service requires backend setup or is unavailable. No browser token entry is supported.');
});
