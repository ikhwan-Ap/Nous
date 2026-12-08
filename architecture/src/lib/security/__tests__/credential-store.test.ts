import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { inspect } from 'node:util';
import {
  ACTIVE_CREDENTIAL_SOURCES,
  isKeyringUnavailableFromEnv,
  isolateK2WorkerEnv,
  readK2Credential,
  resolveK2RuntimeActiveSource,
} from '../credential-store.js';

test('readK2Credential trims host-injected tokens, honors activeSource, and never lets blank env shadow', async () => {
  assert.deepEqual(ACTIVE_CREDENTIAL_SOURCES, ['env', 'keychain', 'cli_login', 'none']);

  const fromKeychain = await readK2Credential({
    NOUS_K2_JEV_TOKEN: '  jev-fake-token-kc-123  ',
    NOUS_K2_ACTIVE_SOURCE: 'keychain',
  }).read();
  assert.equal(fromKeychain.token, 'jev-fake-token-kc-123');
  assert.equal(fromKeychain.activeSource, 'keychain');

  // Standalone process.env without Tauri NOUS_K2_ACTIVE_SOURCE defaults to 'env'.
  const fromStandaloneEnv = await readK2Credential({
    NOUS_K2_JEV_TOKEN: '  jev-fake-token-env-456 ',
  }).read();
  assert.equal(fromStandaloneEnv.token, 'jev-fake-token-env-456');
  assert.equal(fromStandaloneEnv.activeSource, 'env');

  // Empty, whitespace, or NUL env strings collapse cleanly to undefined / 'none'.
  for (const blank of ['', '   ', '\t\n', 'bad\0token']) {
    const emptyRead = await readK2Credential({
      NOUS_K2_JEV_TOKEN: blank,
      NOUS_K2_ACTIVE_SOURCE: 'keychain',
    }).read();
    assert.equal(emptyRead.token, undefined);
    assert.equal(emptyRead.activeSource, 'none');
    assert.equal(
      resolveK2RuntimeActiveSource({
        NOUS_K2_JEV_TOKEN: blank,
        NOUS_K2_ACTIVE_SOURCE: 'keychain',
      }),
      'none',
    );
  }

  // CLI login activeSource without bearer token is preserved for runtime reporting.
  assert.equal(
    resolveK2RuntimeActiveSource({
      NOUS_K2_JEV_TOKEN: '',
      NOUS_K2_ACTIVE_SOURCE: 'cli_login',
    }),
    'cli_login',
  );
});

test('headless keyring_unavailable flag fails closed unless non-empty env override wins', () => {
  assert.equal(
    isKeyringUnavailableFromEnv({
      NOUS_K2_KEYRING_STATUS: 'keyring_unavailable',
      NOUS_K2_JEV_TOKEN: '   ',
    }),
    true,
  );
  assert.equal(
    isKeyringUnavailableFromEnv({
      NOUS_K2_KEYRING_STATUS: 'keyring_unavailable',
      NOUS_K2_JEV_TOKEN: 'jev-fake-override-token',
    }),
    false,
  );
});

test('isolateK2WorkerEnv strips unrelated harness keys and blank tokens while creating zero disk files', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'nous-cred-store-'));
  try {
    const sentinel = 'ZQX_97531_KJWPVBM';
    const isolated = isolateK2WorkerEnv({
      HOME: scratch,
      XAI_API_KEY: 'xai-fake-should-be-stripped',
      CURSOR_API_KEY: 'cur-fake-should-be-stripped',
      GEMINI_API_KEY: 'gem-fake-should-be-stripped',
      ANTHROPIC_API_KEY: 'sk-ant-fake-should-be-stripped',
      ANTHROPIC_AUTH_TOKEN: 'auth-fake-should-be-stripped',
      CLAUDE_CODE_OAUTH_TOKEN: 'oauth-fake-should-be-stripped',
      NOUS_K2_JEV_TOKEN: sentinel,
      NOUS_K2_ACTIVE_SOURCE: 'keychain',
    });

    assert.equal('XAI_API_KEY' in isolated, false);
    assert.equal('CURSOR_API_KEY' in isolated, false);
    assert.equal('GEMINI_API_KEY' in isolated, false);
    assert.equal('ANTHROPIC_API_KEY' in isolated, false);
    assert.equal('ANTHROPIC_AUTH_TOKEN' in isolated, false);
    assert.equal('CLAUDE_CODE_OAUTH_TOKEN' in isolated, false);
    assert.equal(isolated.NOUS_K2_JEV_TOKEN, sentinel);
    assert.equal(isolated.NOUS_K2_ACTIVE_SOURCE, 'keychain');

    const reader = readK2Credential(isolated);
    const handle = await reader.read();

    const inspectedReader = inspect(reader);
    const inspectedHandle = inspect(handle);
    const jsonReader = JSON.stringify(reader);
    const jsonHandle = JSON.stringify(handle);

    for (const ch of sentinel) {
      assert.equal(inspectedReader.includes(ch), false, `reader inspect leaked '${ch}'`);
      assert.equal(inspectedHandle.includes(ch), false, `handle inspect leaked '${ch}'`);
      assert.equal(jsonReader.includes(ch), false, `reader JSON leaked '${ch}'`);
      assert.equal(jsonHandle.includes(ch), false, `handle JSON leaked '${ch}'`);
    }

    assert.deepEqual(readdirSync(scratch), [], 'credential-store must create zero files on disk');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
