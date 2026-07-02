import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProviderData, previewApiKey } from '../integrations/nine-router-helpers.js';

test('nine-router helpers: parseProviderData falls back to empty object', () => {
  assert.deepEqual(parseProviderData('{"apiKey":"abc"}'), { apiKey: 'abc' });
  assert.deepEqual(parseProviderData('{bad'), {});
});

test('nine-router helpers: previewApiKey masks keys', () => {
  assert.equal(previewApiKey(undefined), '');
  assert.equal(previewApiKey('short'), '***');
  assert.equal(previewApiKey('sk-1234567890abcdef'), 'sk-123...cdef');
});
