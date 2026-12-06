import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize, relative, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * G3 / G9 — Credential custody and plaintext keyfile confinement guard.
 *
 * Rust (the Tauri host) owns OS keychain access; Node never imports OS keyring
 * native bindings outside a single future credential wrapper, no plaintext key
 * files ever exist, credential env vars stay confined, and `.env.example` stays
 * free of real secrets.
 */
const REPO_ROOT = normalize(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..'));
const ARCH_SRC = join(REPO_ROOT, 'architecture', 'src');
const TAURI_SRC = join(REPO_ROOT, 'src-tauri', 'src');

const NODE_KEYRING_IMPORT_RE = /@napi-rs\/keyring|\bkeytar\b|from\s+['"]keyring['"]/;
const PLAINTEXT_KEYFILE_RE =
  /providers?\.secrets?\b|secrets?\.json\b|credentials?\.json\b|api[-_]?keys?\.(?:json|txt|env|toml|yaml|yml)\b/i;

const JEV_TOKEN_ENV_RE = /\bNOUS_K2_JEV_TOKEN\b|\bNOUS_K2_ACTIVE_SOURCE\b/;
const ALLOWED_JEV_TOKEN_TS = new Set([
  'lib/security/credential-store.ts',
  'lib/knowledge/k2-adapter-config.ts',
]);

const HARNESS_KEY_ENV_RE = /\bXAI_API_KEY\b|\bCURSOR_API_KEY\b|\bGEMINI_API_KEY\b/;
const ALLOWED_HARNESS_KEY_TS = new Set([
  'lib/security/credential-store.ts',
  'lib/knowledge/k2-adapter-config.ts',
  'lib/knowledge/k2-grok-stand-in.ts',
  'lib/knowledge/k2-acp-adapter.ts',
]);
const ALLOWED_HARNESS_KEY_RUST = new Set([
  'acp/harnesses/grok.rs',
  'acp/harnesses/cursor.rs',
  'acp/harnesses/agy.rs',
  'acp/provider_env.rs',
]);

function walkNonTestFiles(dir: string, ext: '.ts' | '.rs', out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '__tests__' || entry.name === 'target') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkNonTestFiles(full, ext, out);
    } else if (entry.isFile() && entry.name.endsWith(ext) && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

function stripRustCfgTest(source: string): string {
  const marker = source.search(/#\[cfg\(test\)\]/);
  return marker >= 0 ? source.slice(0, marker) : source;
}

export function findUnredactedEnvAssignments(envExampleText: string): string[] {
  const offenders: string[] = [];
  for (const [idx, rawLine] of envExampleText.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([A-Z0-9_]*(?:API_KEY|TOKEN|SECRET|PASSWORD)[A-Z0-9_]*)\s*=\s*(\S+)$/i.exec(line);
    if (!match) continue;
    const [, name, value] = match;
    if (name === 'NOUS_V2_API_TOKEN' && value === 'PASTE_YOUR_SECURE_TOKEN_HERE_MIN_32_CHARS') {
      continue;
    }
    if (/^<[^>\s]+>$/.test(value)) continue;
    offenders.push(`line ${idx + 1}: ${name}`);
  }
  return offenders;
}

const TS_FILES = walkNonTestFiles(ARCH_SRC, '.ts').sort();
const RS_FILES = walkNonTestFiles(TAURI_SRC, '.rs').sort();

test('credential confinement scan inspects populated TS and Rust trees', () => {
  assert.ok(TS_FILES.length > 50, `expected > 50 TS files, got ${TS_FILES.length}`);
  assert.ok(RS_FILES.length > 15, `expected > 15 Rust files, got ${RS_FILES.length}`);
});

test('keyring native packages are confined away from TypeScript services', () => {
  const offenders: string[] = [];
  for (const abs of TS_FILES) {
    const rel = relative(ARCH_SRC, abs).split(sep).join('/');
    if (rel === 'lib/security/credential-store.ts') continue;
    if (NODE_KEYRING_IMPORT_RE.test(readFileSync(abs, 'utf8'))) offenders.push(rel);
  }
  assert.deepEqual(offenders, [], 'Node runtime must not import OS keyring libraries outside credential-store.ts');
});

test('no TS or Rust source references plaintext keyfile storage', () => {
  for (const sample of ['providers.secrets.json', 'secrets.json', 'credentials.json', 'api-keys.json']) {
    assert.match(sample, PLAINTEXT_KEYFILE_RE);
  }
  const offenders: string[] = [];
  for (const abs of TS_FILES) {
    const rel = `architecture/src/${relative(ARCH_SRC, abs).split(sep).join('/')}`;
    if (PLAINTEXT_KEYFILE_RE.test(readFileSync(abs, 'utf8'))) offenders.push(rel);
  }
  for (const abs of RS_FILES) {
    const rel = `src-tauri/src/${relative(TAURI_SRC, abs).split(sep).join('/')}`;
    const body = stripRustCfgTest(readFileSync(abs, 'utf8'));
    if (PLAINTEXT_KEYFILE_RE.test(body)) offenders.push(rel);
  }
  assert.deepEqual(offenders, [], 'plaintext credential files are forbidden across TS and Rust');
});

test('credential env var names remain confined to declared modules', () => {
  const tsJevOffenders: string[] = [];
  const tsHarnessOffenders: string[] = [];
  for (const abs of TS_FILES) {
    const rel = relative(ARCH_SRC, abs).split(sep).join('/');
    const text = readFileSync(abs, 'utf8');
    if (JEV_TOKEN_ENV_RE.test(text) && !ALLOWED_JEV_TOKEN_TS.has(rel)) {
      tsJevOffenders.push(rel);
    }
    if (HARNESS_KEY_ENV_RE.test(text) && !ALLOWED_HARNESS_KEY_TS.has(rel)) {
      tsHarnessOffenders.push(rel);
    }
  }
  assert.deepEqual(tsJevOffenders, [], 'NOUS_K2_JEV_TOKEN / NOUS_K2_ACTIVE_SOURCE must stay confined');
  assert.deepEqual(tsHarnessOffenders, [], 'harness API key env names must stay confined in TS');

  const rsHarnessOffenders: string[] = [];
  for (const abs of RS_FILES) {
    const rel = relative(TAURI_SRC, abs).split(sep).join('/');
    const body = stripRustCfgTest(readFileSync(abs, 'utf8'));
    if (HARNESS_KEY_ENV_RE.test(body) && !ALLOWED_HARNESS_KEY_RUST.has(rel)) {
      rsHarnessOffenders.push(rel);
    }
  }
  assert.deepEqual(rsHarnessOffenders, [], 'harness API key env names must stay confined in Rust');
});

test('G9: .env.example keeps secret variables empty or explicitly placeholdered', () => {
  assert.deepEqual(
    findUnredactedEnvAssignments('NOUS_K2_JEV_TOKEN=live-literal-value\nNOUS_V2_API_TOKEN=PASTE_YOUR_SECURE_TOKEN_HERE_MIN_32_CHARS\n'),
    ['line 1: NOUS_K2_JEV_TOKEN'],
  );
  const envExample = readFileSync(join(REPO_ROOT, '.env.example'), 'utf8');
  assert.deepEqual(findUnredactedEnvAssignments(envExample), []);
});

test('DoD B1 and README codify Rust keychain ownership, Tauri-spawned K2 scope, env-wins precedence, headless env-only, and UNPROVEN OS backends', () => {
  const dod = readFileSync(join(REPO_ROOT, 'docs', 'product', 'NOUS_DEFINITION_OF_DONE.md'), 'utf8');
  const readme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8');

  assert.match(dod, /Tauri host.*OS keychain|Rust.*OS credential store/is);
  assert.match(dod, /Tauri-spawned/);
  assert.match(dod, /mcp-server\.ts/);
  assert.match(dod, /env(?:ironment)?\s+wins/i);
  assert.match(dod, /headless Linux/i);
  assert.match(dod, /providers\.secrets\.json/);
  assert.match(dod, /UNPROVEN/);

  assert.match(readme, /OS credential store|OS keychain/i);
  assert.match(readme, /non-empty.*env.*wins/is);
  assert.match(readme, /mcp-server\.ts/);
});
