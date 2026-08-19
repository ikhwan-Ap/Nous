/**
 * runtime-config.test.ts — guards against silent defaults that create phantom state.
 *
 * Key invariant: NOUS_PROJECT_SLUG must be explicit at runtime boundaries
 * that operate on a project. No silent sample-project phantom.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { sharedEnvSchema, serverEnvSchema } from '../runtime-config.js';

test('sharedEnvSchema: NOUS_PROJECT_SLUG is required, no silent default', () => {
  const result = sharedEnvSchema.safeParse({});
  assert.equal(result.success, false);
  if (!result.success) {
    const issues = result.error.issues.map((i) => i.path.join('.'));
    assert.ok(issues.includes('NOUS_PROJECT_SLUG'), 'error must identify NOUS_PROJECT_SLUG');
  }
});

test('sharedEnvSchema: accepts explicit NOUS_PROJECT_SLUG', () => {
  const result = sharedEnvSchema.safeParse({ NOUS_PROJECT_SLUG: 'my-project' });
  assert.equal(result.success, true);
  if (result.success) {
    assert.equal(result.data.NOUS_PROJECT_SLUG, 'my-project');
  }
});

test('serverEnvSchema: NOUS_PROJECT_SLUG is required (no inherited silent default)', () => {
  const result = serverEnvSchema.safeParse({
    NOUS_V2_API_TOKEN: 'a'.repeat(32),
  });
  assert.equal(result.success, false);
  if (!result.success) {
    const issues = result.error.issues.map((i) => i.path.join('.'));
    assert.ok(issues.includes('NOUS_PROJECT_SLUG'), 'error must identify NOUS_PROJECT_SLUG');
  }
});

test('serverEnvSchema: accepts explicit NOUS_PROJECT_SLUG', () => {
  const result = serverEnvSchema.safeParse({
    NOUS_PROJECT_SLUG: 'my-project',
    NOUS_V2_API_TOKEN: 'a'.repeat(32),
  });
  assert.equal(result.success, true);
  if (result.success) {
    assert.equal(result.data.NOUS_PROJECT_SLUG, 'my-project');
  }
});

// Safety caps must stay: non-project env vars with restrictive defaults remain untouched
test('serverEnvSchema: MAX_BODY_BYTES default is unchanged and restrictive', () => {
  const result = serverEnvSchema.safeParse({
    NOUS_PROJECT_SLUG: 'test',
    NOUS_V2_API_TOKEN: 'a'.repeat(32),
  });
  assert.equal(result.success, true);
  if (result.success) {
    assert.equal(result.data.NOUS_V2_MAX_BODY_BYTES, '262144');
    assert.equal(result.data.NOUS_V2_MAX_MESSAGE_CHARS, '16000');
  }
});
