import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isAuthorized } from '../auth.js';
import { resolveBackendPort } from '../../../../../vite.config.js';

test('isAuthorized: valid Bearer token authorizes', () => {
  assert.equal(isAuthorized('Bearer my-secure-token-at-least-32-chars-long!', 'my-secure-token-at-least-32-chars-long!'), true);
});

test('isAuthorized: valid bare token authorizes (no Bearer prefix)', () => {
  assert.equal(isAuthorized('my-secure-token-at-least-32-chars-long!', 'my-secure-token-at-least-32-chars-long!'), true);
});

test('isAuthorized: wrong token fails closed', () => {
  assert.equal(isAuthorized('Bearer wrong-token', 'my-secure-token-at-least-32-chars-long!'), false);
});

test('isAuthorized: empty auth header fails closed', () => {
  assert.equal(isAuthorized('', 'my-secure-token-at-least-32-chars-long!'), false);
});

test('isAuthorized: null/undefined auth header fails closed', () => {
  assert.equal(isAuthorized(null, 'my-secure-token-at-least-32-chars-long!'), false);
  assert.equal(isAuthorized(undefined, 'my-secure-token-at-least-32-chars-long!'), false);
});

test('isAuthorized: empty API token fails closed (no token configured)', () => {
  assert.equal(isAuthorized('Bearer anything', ''), false);
});

test('isAuthorized: mismatched token with correct prefix format fails closed', () => {
  assert.equal(isAuthorized('Bearer almost-correct-token-but-not-quite!', 'correct-token-at-least-32-chars-long!!'), false);
});

test('isAuthorized: token is never compared case-insensitively', () => {
  assert.equal(isAuthorized('Bearer MY-SECURE-TOKEN-AT-LEAST-32-CHARS-LONG!', 'my-secure-token-at-least-32-chars-long!'), false);
});

test('isAuthorized: localhost has no special bypass (removed)', () => {
  // This is the critical regression test: localhost must NOT bypass auth.
  // Previously, authorizing localhost with NODE_ENV=development returned true unconditionally.
  assert.equal(isAuthorized('', 'my-secure-token-at-least-32-chars-long!'), false);
  assert.equal(isAuthorized('Bearer wrong', 'my-secure-token-at-least-32-chars-long!'), false);
});

test('runtime-config: local server defaults to loopback port 4500', async () => {
  const { DEFAULTS } = await import('../../core/runtime-config.js');
  assert.equal(DEFAULTS.V2_BIND, '127.0.0.1');
  assert.equal(DEFAULTS.V2_PORT, '4500');
});

test('runtime-config: serverEnvSchema rejects token shorter than 32 characters', async () => {
  const { serverEnvSchema } = await import('../../core/runtime-config.js');
  const result = serverEnvSchema.safeParse({ NOUS_V2_API_TOKEN: 'short' });
  assert.equal(result.success, false);
});

test('runtime-config: server and Vite accept the same canonical port range', async () => {
  const { serverEnvSchema } = await import('../../core/runtime-config.js');
  const base = { NOUS_PROJECT_SLUG: 'nous', NOUS_V2_API_TOKEN: 'x'.repeat(32) };
  for (const port of ['4500', '65535']) {
    const result = serverEnvSchema.safeParse({ ...base, NOUS_V2_PORT: port });
    assert.equal(result.success, true, port);
    if (result.success) assert.equal(result.data.NOUS_V2_PORT, resolveBackendPort(port));
  }
  for (const port of ['0', '65536', '-1', '1e3', '4500.0', '4500@evil.example:8080']) {
    assert.equal(serverEnvSchema.safeParse({ ...base, NOUS_V2_PORT: port }).success, false, port);
  }
});

test('Vite proxy accepts only a numeric backend port', () => {
  assert.equal(resolveBackendPort('4500'), '4500');
  assert.equal(resolveBackendPort('65535'), '65535');
  assert.equal(resolveBackendPort('4500@evil.example:8080'), '4500');
  assert.equal(resolveBackendPort('0'), '4500');
  assert.equal(resolveBackendPort('65536'), '4500');
});

test('Vite development proxy keeps backend configuration server-side', () => {
  const source = readFileSync(new URL('../../../../../vite.config.ts', import.meta.url), 'utf8');
  assert.match(source, /loadEnv\(mode,\s*process\.cwd\(\),\s*['"]['"]\)/);
  assert.match(source, /host:\s*['"]127\.0\.0\.1['"]/);
  assert.match(source, /port:\s*4501/);
  assert.match(source, /strictPort:\s*true/);
  assert.match(source, /NOUS_V2_PORT/);
  assert.match(source, /target:\s*`http:\/\/127\.0\.0\.1:\$\{backendPort\}`/);
  assert.match(source, /ignored:\s*\[[^\]]*['"]\*\*\/\.claude\/worktrees\/\*\*['"]/s);
  assert.match(source, /setHeader\(['"]Authorization['"],\s*`Bearer \$\{apiToken\}`\)/);
  assert.doesNotMatch(source, /VITE_.*TOKEN|import\.meta\.env.*TOKEN/i);
});
