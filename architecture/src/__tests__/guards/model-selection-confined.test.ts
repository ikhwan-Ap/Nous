import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize, relative, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * G7 — Model selection confinement guard.
 *
 * K2 model selection belongs exclusively to confined adapter/selection modules
 * (`k2-adapter-config.ts` / `k2-model-selection.ts`), using operator-declared or
 * checked-in IDs with zero live `/models` network discovery anywhere in Nous.
 */
const REPO_ROOT = normalize(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..'));
const ARCH_SRC = join(REPO_ROOT, 'architecture', 'src');
const KNOWLEDGE_DIR = join(ARCH_SRC, 'lib', 'knowledge');

const ALLOWED_MODEL_CHOICE_FILES = new Set(['k2-adapter-config.ts', 'k2-model-selection.ts']);
const MODEL_SELECTION_TOKEN_RE =
  /\bNOUS_K2_MODEL\b|\bgrok-[0-9][\w.-]*|\bgpt-[0-9][\w.-]*|\bclaude-(?!code\b|cli\b|mcp\b)[\w.-]+|\bgemini-[0-9][\w.-]*/i;
const LIVE_MODEL_DISCOVERY_RE = /\/v1\/models\b|\/api\/models\b|\blistModels\b|\bdiscoverModels\b/;
const NETWORK_CALL_RE = /\bfetch\s*\(|(?:node:)?https?\b/;

function walkNonTestTs(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '__tests__') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkNonTestTs(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

const ARCH_FILES = walkNonTestTs(ARCH_SRC).sort();
const KNOWLEDGE_FILES = walkNonTestTs(KNOWLEDGE_DIR).sort();

test('K2 model-id selection remains confined to designated knowledge config/selection modules', () => {
  assert.ok(KNOWLEDGE_FILES.length > 15, `expected populated lib/knowledge, got ${KNOWLEDGE_FILES.length}`);
  const offenders: string[] = [];
  for (const abs of KNOWLEDGE_FILES) {
    const rel = relative(KNOWLEDGE_DIR, abs).split(sep).join('/');
    if (ALLOWED_MODEL_CHOICE_FILES.has(rel)) continue;
    if (MODEL_SELECTION_TOKEN_RE.test(readFileSync(abs, 'utf8'))) {
      offenders.push(rel);
    }
  }
  assert.deepEqual(offenders, [], 'K2 model selection tokens must stay confined to k2-adapter-config/k2-model-selection');
});

test('model selection modules and architecture runtime never perform network model discovery', () => {
  const discoveryOffenders: string[] = [];
  for (const abs of ARCH_FILES) {
    const rel = relative(ARCH_SRC, abs).split(sep).join('/');
    if (LIVE_MODEL_DISCOVERY_RE.test(readFileSync(abs, 'utf8'))) {
      discoveryOffenders.push(rel);
    }
  }
  assert.deepEqual(discoveryOffenders, [], 'live network /models discovery is forbidden in Nous');

  for (const fname of ALLOWED_MODEL_CHOICE_FILES) {
    const abs = join(KNOWLEDGE_DIR, fname);
    if (!existsSync(abs)) continue;
    const body = readFileSync(abs, 'utf8').replace(/^\s*import\s+type\b[\s\S]*?;/gm, '');
    assert.doesNotMatch(body, NETWORK_CALL_RE, `${fname} must not make network calls`);
  }
});

test('PRD R15 and DoD D10/B1 confine model selection cleanly without live network discovery', () => {
  const prd = readFileSync(join(REPO_ROOT, 'docs', 'product', 'NOUS_LIVING_PRD.md'), 'utf8');
  const dod = readFileSync(join(REPO_ROOT, 'docs', 'product', 'NOUS_DEFINITION_OF_DONE.md'), 'utf8');

  assert.match(prd, /Nous is a caller, never a gateway/);
  assert.match(prd, /confined module/);
  assert.match(dod, /confined module/);
  assert.match(dod, /no network discovery/i);
});
