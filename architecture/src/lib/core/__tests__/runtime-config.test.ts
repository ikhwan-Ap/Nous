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

test('serverEnvSchema: refuses wildcard credentialed CORS configuration', () => {
  for (const configured of ['*', 'http://127.0.0.1:4501,*', ' *, http://127.0.0.1:4501 ']) {
    const result = serverEnvSchema.safeParse({
      NOUS_PROJECT_SLUG: 'my-project',
      NOUS_V2_API_TOKEN: 'a'.repeat(32),
      NOUS_V2_ALLOWED_ORIGIN: configured,
    });
    assert.equal(result.success, false, configured);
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

/**
 * The lifecycle project id must survive env parsing.
 *
 * `lifecycle-worker` reads `NOUS_PROJECT_ID` straight off `process.env` and
 * stamps lifecycle events with it. The server parses env through this schema,
 * so if the key is not declared here Zod strips it: every server-side caller of
 * `resolveRegisteredLifecycleProjectId` then silently misses the authoritative
 * env pair and falls back to the slug. Events would be written under a
 * different project key than the worker uses for the same project.
 */
test('serverEnvSchema: preserves NOUS_PROJECT_ID so it is not stripped from server env', () => {
  const result = serverEnvSchema.safeParse({
    NOUS_PROJECT_SLUG: 'nous',
    NOUS_PROJECT_ID: 'lifecycle-proj-nous',
    NOUS_V2_API_TOKEN: 'a'.repeat(32),
  });
  assert.equal(result.success, true);
  if (result.success) {
    assert.equal(result.data.NOUS_PROJECT_ID, 'lifecycle-proj-nous');
  }
});

test('sharedEnvSchema: preserves NOUS_PROJECT_ID for shared consumers too', () => {
  const result = sharedEnvSchema.safeParse({
    NOUS_PROJECT_SLUG: 'nous',
    NOUS_PROJECT_ID: 'lifecycle-proj-nous',
  });
  assert.equal(result.success, true);
  if (result.success) {
    assert.equal(result.data.NOUS_PROJECT_ID, 'lifecycle-proj-nous');
  }
});

test('serverEnvSchema: NOUS_PROJECT_ID stays optional, absent means unmapped not empty', () => {
  // It must not become required (most deployments never set it) and must not
  // gain a default that would invent an identity.
  const result = serverEnvSchema.safeParse({
    NOUS_PROJECT_SLUG: 'nous',
    NOUS_V2_API_TOKEN: 'a'.repeat(32),
  });
  assert.equal(result.success, true);
  if (result.success) {
    assert.equal(result.data.NOUS_PROJECT_ID, undefined, 'absent id must not be defaulted into existence');
  }
});
