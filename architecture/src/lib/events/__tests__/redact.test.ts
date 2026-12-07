import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { redactPayload } from '../redact.js';
import { isSecretKey, SECRET_KEY_RE } from '../../security/redaction.js';

test('redactPayload keeps benign token metrics/tokenizer keys and redacts apiToken and db_pass', () => {
  const result = redactPayload({
    maxTokens: 512,
    tokenCount: 4,
    tokenizer: 'bpe',
    apiToken: 'xyz',
    db_pass: 'secret',
  });

  assert.deepEqual(result, {
    maxTokens: 512,
    tokenCount: 4,
    tokenizer: 'bpe',
    apiToken: '[REDACTED]',
    db_pass: '[REDACTED]',
  });
});

test('redactPayload redacts standard secret keys across naming styles and nested structures', () => {
  const result = redactPayload({
    password: 'p1',
    secret: 's1',
    authorization: 'Bearer raw',
    api_key: 'k1',
    privateKey: 'pk1',
    nested: {
      passwd: 'p2',
      passphrase: 'p3',
      token: 't1',
      bearer: 'b1',
      apiKey: 'k2',
      accessToken: 't2',
      refreshToken: 't3',
      sessionToken: 't4',
      dbPassword: 'p4',
      client_secret: 'cs1',
      clientSecret: 'cs2',
      access_key: 'ak1',
      accessKey: 'ak2',
      aws_secret: 'as1',
      awsSecret: 'as2',
      connection_string: 'pg://example',
      connectionString: 'pg://example2',
      NOUS_V2_API_TOKEN: 't5',
      'X-Api-Key': 'k3',
      'X-Auth-Token': 't6',
      Authorization: 'Bearer raw2',
      secretValue: 'sv1',
      passwordHash: 'ph1',
      authorizationHeader: 'ah1',
      HTTPAuthToken: 'ht1',
    },
    items: [
      { apiToken: 'a1', tokenizer: 'o200k_base', maxTokens: 4096 },
      { db_pass: 'a2', tokenCount: 128 },
    ],
  });

  assert.equal(result.password, '[REDACTED]');
  assert.equal(result.secret, '[REDACTED]');
  assert.equal(result.authorization, '[REDACTED]');
  assert.equal(result.api_key, '[REDACTED]');
  assert.equal(result.privateKey, '[REDACTED]');

  for (const [key, value] of Object.entries(result.nested)) {
    assert.equal(value, '[REDACTED]', `expected nested.${key} to be redacted`);
  }

  assert.deepEqual(result.items, [
    { apiToken: '[REDACTED]', tokenizer: 'o200k_base', maxTokens: 4096 },
    { db_pass: '[REDACTED]', tokenCount: 128 },
  ]);
});

test('segment-aware edge cases: tokenizer, maxTokens, tokenCount, and passwordless_hint stay intact while standalone secret segments redact', () => {
  // Documented benign keys:
  // - `tokenizer` / `tokenizerModel`: word `tokenizer` is not a standalone `token` segment.
  // - `maxTokens` / `promptTokens` / `input_tokens`: plural `tokens` is not `token`.
  // - `tokenCount` / `token_count` / `tokenBudget` / `tokenLimit` / `tokenUsage`:
  //   LLM token-measurement keys where `token` pairs exclusively with a metric noun.
  // - `passwordless_hint` / `passwordlessAuth`: word `passwordless` is not `password`.
  // - `secretary` / `authorized` / `author` / `bypass` / `cacheKey`: unrelated words/keys.
  const benignPayload = {
    tokenizer: 'bpe',
    tokenizerModel: 'cl100k_base',
    maxTokens: 8192,
    promptTokens: 320,
    input_tokens: 150,
    tokenCount: 42,
    token_count: 42,
    tokenBudget: 16000,
    tokenLimit: 4096,
    tokenUsage: 0.25,
    passwordless_hint: 'Use passkey or magic link',
    passwordlessAuth: true,
    secretary: 'desk-1',
    authorized: true,
    author: 'alice',
    bypass: false,
    cacheKey: 'ctx:v2:abc',
  };

  assert.deepEqual(redactPayload(benignPayload), benignPayload);

  // Documented conservative boundary:
  // Unlike `passwordless_hint`, `password_hint` contains `password` as a standalone
  // segment bounded by `_`, so it is intentionally redacted (fail-closed).
  assert.equal(isSecretKey('passwordless_hint'), false);
  assert.equal(isSecretKey('password_hint'), true);
  assert.equal(redactPayload({ password_hint: 'first pet' }).password_hint, '[REDACTED]');
});

test('adversarial smuggling: combining token-metric suffixes with secret segments or bare secret values still redacts', () => {
  const smuggledKeys = [
    'apiToken_tokenCount',
    'tokenCount_apiToken',
    'token_tokenCount',
    'tokenCountSecret',
    'api_key_token_count',
    'tokenCountPassword',
  ];
  for (const key of smuggledKeys) {
    assert.equal(isSecretKey(key), true, `smuggled key ${key} must still be classified as secret`);
    const redacted = redactPayload({ [key]: 'sensitive' });
    assert.equal(redacted[key], '[REDACTED]', `smuggled key ${key} must be redacted`);
  }

  // Even under a benign key name, bare secret string values still pass through redactSecrets().
  const fakeGh = ['ghp', 'K9xR2mQ7vP4wL8nB3cH6jF1yD5zA0e'].join('_');
  const fakeDb = ['postgres', '://user:s3cretpass@localhost/db'].join('');
  const result = redactPayload({
    tokenizer: `saw ${fakeGh}`,
    passwordless_hint: `connect ${fakeDb}`,
  });
  assert.equal(result.tokenizer.includes(fakeGh), false);
  assert.equal(result.passwordless_hint.includes('s3cretpass'), false);
});

test('events/redact.ts delegates to shared isSecretKey from security/redaction.ts without duplicate regex', () => {
  const redactPath = join(import.meta.dirname, '..', 'redact.ts');
  const source = readFileSync(redactPath, 'utf8');
  assert.match(source, /import\s*\{[^}]*\bisSecretKey\b[^}]*\}\s*from\s*'\.\.\/security\/redaction\.js';/);
  assert.doesNotMatch(source, /\bconst\s+SECRET_KEY_RE\b/);
  assert.match(SECRET_KEY_RE.source, /\(\?:(?:\^|\\b)\|\[\^a-z0-9\]\)/);

  // Linear-time guard on long uppercase input (no catastrophic regex backtracking).
  const start = performance.now();
  assert.equal(isSecretKey('A'.repeat(25_000)), false);
  assert.ok(performance.now() - start < 200, 'isSecretKey must run in linear time');
});
