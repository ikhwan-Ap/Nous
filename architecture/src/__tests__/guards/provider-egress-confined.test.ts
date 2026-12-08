import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize, relative, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * G2 — Provider egress confinement guard.
 *
 * Outbound inference egress is permitted only through the single declared K2
 * Jev adapter under `architecture/src/lib/knowledge/k2-jev-adapter.ts` (DoD B1 /
 * D10 2.3), alongside the explicitly allowlisted local runtime callers.
 */
const REPO_ROOT = normalize(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..'));
const ARCH_SRC = join(REPO_ROOT, 'architecture', 'src');

const ALLOWED_NETWORK_CALLERS = new Set([
  'routes/control-room-routes.ts',
  'lib/browser/engine.ts',
  'lib/integrations/session-start-task-context.ts',
  'lib/knowledge/k2-jev-adapter.ts',
]);

const RUNTIME_EGRESS_RE =
  /\bfetch\s*\(|from\s+['"](?:node:)?https['"]|from\s+['"]undici['"]|\bXMLHttpRequest\b|\bWebSocket\b|import\s*\{[^}]*\b(?:request|get)\b[^}]*\}\s*from\s*['"](?:node:)?http['"]/;

const KNOWLEDGE_NETWORK_RE = /\bfetch\s*\(|(?:node:)?https?\b|from\s+['"]undici['"]|\bXMLHttpRequest\b/;
const PROVIDER_URL_CONSTANT_RE = /https?:\/\/(?!(?:127\.0\.0\.1|localhost|example\.(?:com|org|net|invalid)\b))/i;

function walkTsNonTest(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '__tests__') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTsNonTest(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

function relFromArchSrc(absPath: string): string {
  return relative(ARCH_SRC, absPath).split(sep).join('/');
}

function stripTypeOnlyImports(source: string): string {
  return source.replace(/^\s*import\s+type\b[\s\S]*?;/gm, '');
}

const NON_TEST_FILES = walkTsNonTest(ARCH_SRC).sort();

test('provider egress scan covers a populated architecture source tree and valid allowlist', () => {
  assert.ok(NON_TEST_FILES.length > 50, `expected > 50 non-test files, got ${NON_TEST_FILES.length}`);
  for (const rel of ALLOWED_NETWORK_CALLERS) {
    const abs = join(ARCH_SRC, rel);
    assert.equal(existsSync(abs), true, `allowlisted caller missing: ${rel}`);
    const runtimeSource = stripTypeOnlyImports(readFileSync(abs, 'utf8'));
    assert.match(runtimeSource, RUNTIME_EGRESS_RE, `stale allowlist entry performs no egress: ${rel}`);
  }
});

test('only the allowlisted files perform runtime network egress', () => {
  const offenders: string[] = [];
  for (const abs of NON_TEST_FILES) {
    const rel = relFromArchSrc(abs);
    if (ALLOWED_NETWORK_CALLERS.has(rel)) continue;
    const runtimeSource = stripTypeOnlyImports(readFileSync(abs, 'utf8'));
    if (RUNTIME_EGRESS_RE.test(runtimeSource)) {
      offenders.push(rel);
    }
  }
  assert.deepEqual(offenders, [], 'unallowlisted modules must not initiate outbound network I/O');
});

test('under lib/knowledge only k2-jev-adapter performs network I/O and no file embeds a provider URL constant', () => {
  const knowledgeDir = join(ARCH_SRC, 'lib', 'knowledge');
  const knowledgeFiles = walkTsNonTest(knowledgeDir).sort();
  assert.ok(knowledgeFiles.length > 15, `expected populated lib/knowledge, got ${knowledgeFiles.length}`);

  const networkOffenders: string[] = [];
  const urlOffenders: string[] = [];
  for (const abs of knowledgeFiles) {
    const rel = relFromArchSrc(abs);
    const runtimeSource = stripTypeOnlyImports(readFileSync(abs, 'utf8'));
    if (rel !== 'lib/knowledge/k2-jev-adapter.ts' && KNOWLEDGE_NETWORK_RE.test(runtimeSource)) {
      networkOffenders.push(rel);
    }
    if (PROVIDER_URL_CONSTANT_RE.test(readFileSync(abs, 'utf8'))) {
      urlOffenders.push(rel);
    }
  }
  assert.deepEqual(networkOffenders, [], 'only lib/knowledge/k2-jev-adapter.ts may perform network I/O');
  assert.deepEqual(urlOffenders, [], 'knowledge modules must not hardcode external provider URLs');
});

test('DoD D10 marks superseded blanket exclusion and confines direct inference to one knowledge module', () => {
  const dod = readFileSync(join(REPO_ROOT, 'docs', 'product', 'NOUS_DEFINITION_OF_DONE.md'), 'utf8');
  assert.match(dod, /\*\*Superseded 2\.3\b/);
  assert.match(dod, /architecture\/src\/lib\/knowledge\//);
});
