import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Documentation boundary: prose is a product claim, so it must not advertise a
 * runtime that does not exist or an attribution that no longer has a subject.
 *
 * `legacy-experiment-runtime-removed.test.ts` guards executable source. This
 * guard covers the other half — `docs/`, `skills/`, and the root Markdown
 * surface — where a deleted experiment can survive as present-tense prose long
 * after its code is gone.
 *
 * Two brands, two different verdicts, for two different reasons:
 *
 *  - **Omni** keeps a bounded allowlist. The runtime is deleted (`64bcdc5`),
 *    but compatibility and history are real: the `omni-rewind://` pointer
 *    scheme must still parse and still fail closed, the frozen v1 contract is
 *    a historical record, and the governance files state the negative boundary
 *    that keeps it deleted. Those files may name Omni; nothing else may.
 *
 *  - **Nakama** keeps no allowlist at all. The attribution was written for a
 *    design reference, not for copied material: the amber token palette landed
 *    at `f36769c` (2026-08-18), one day *before* the notice was authored at
 *    `89dc450` (2026-08-19), and the only Nakama-titled commit (`0248e97`)
 *    added no color token whatsoever — it deleted dead overrides and themed a
 *    scrollbar from `--border`. No Nakama-specific identifier survives in this
 *    tree: not `--color-surface-*`, not `--color-accent-*`, not `text-2xs`,
 *    not `no-scrollbar`, not one shimmer keyframe. Upstream is Tailwind v4
 *    `@theme` on Bun; this tree is Tailwind v3 `@tailwind` directives with
 *    shadcn HSL tokens. The shell the notice described is also gone — the
 *    route header it named was deleted in the later shell recomposition.
 *
 *    Attribution for material that is not distributed is not a legal
 *    obligation; it is a false provenance claim about our own work. MIT §1
 *    binds copies or substantial portions of the Software, and none remain.
 */
const ROOT = process.cwd();

/** Every tracked Markdown/skill surface a reader could take as current truth. */
const DOC_GLOBS = /^(?:docs\/|skills\/|[^/]+\.md$)/;

/**
 * Files permitted to name Omni, each for a stated non-runtime reason. A new
 * entry here is how a deleted product returns as live prose, so each one must
 * name a compatibility, historical, or negative-boundary justification.
 */
const ALLOWED_OMNI_DOCS: Record<string, string> = {
  // Frozen historical contract. Preserved verbatim; never edited.
  'docs/plans/contracts/OMNI_EXPERIMENT_CONTRACT_V1.md': 'frozen v1 historical contract',
  // Compatibility: `omni-rewind://` must still parse and still fail closed.
  'docs/plans/contracts/NOUS_ARTIFACT_POINTER_V1.md': 'omni-rewind:// pointer compatibility',
  'docs/plans/contracts/NOUS_LIFECYCLE_CONTRACT_V1.md': 'contract cross-reference',
  // Indexes the frozen contract, whose own filename carries the brand.
  'docs/README.md': 'frozen contract index entry, filed under history',
  // Negative boundary: these state that Omni is deleted and must stay deleted.
  'AGENTS.md': 'governance rule 10 negative boundary',
  'docs/plans/NOUS_MASTER_PLAN.md': 'O1 disposition and exclusion record',
  'docs/product/NOUS_LIVING_PRD.md': 'historical-only product boundary',
  'docs/product/NOUS_DEFINITION_OF_DONE.md': 'D9 historical disposition criterion',
};

/**
 * Tracked files only. Untracked scratch, worktree probes, and build output are
 * not the documentation surface this guard governs, and scanning them would
 * make the guard fail on unrelated local debris.
 */
function trackedFiles(): string[] {
  return execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
}

const DOC_FILES = trackedFiles().filter((rel) => DOC_GLOBS.test(rel) && rel.endsWith('.md'));
const SELF = 'architecture/src/__tests__/guards/legacy-branding-docs-removed.test.ts';

test('the documentation guard scans a real population', () => {
  // A scan that walks nothing would make every assertion below vacuous.
  assert.ok(DOC_FILES.length > 10, `expected a populated docs scan, got ${DOC_FILES.length}`);
  assert.ok(DOC_FILES.includes('README.md'), 'the root README must be in scope');
  assert.ok(DOC_FILES.includes('docs/README.md'), 'the docs index must be in scope');
  assert.ok(
    DOC_FILES.includes('skills/governance/nous-lifecycle/SKILL.md'),
    'governance skills must be in scope',
  );
});

test('every Omni allowlist entry exists and is justified', () => {
  for (const [rel, reason] of Object.entries(ALLOWED_OMNI_DOCS)) {
    assert.equal(existsSync(join(ROOT, rel)), true, `${rel} is allowlisted but does not exist`);
    assert.ok(reason.length > 10, `${rel} needs a stated justification`);
  }
});

test('only justified historical and compatibility documents name Omni', () => {
  const offenders = DOC_FILES.filter((rel) => /omni/i.test(readFileSync(join(ROOT, rel), 'utf8')))
    .filter((rel) => !(rel in ALLOWED_OMNI_DOCS))
    .sort();
  assert.deepEqual(
    offenders,
    [],
    'Omni branding must not appear outside the justified historical/compatibility allowlist',
  );
});

test('the docs index names Omni only as a frozen-contract filename under history', () => {
  // Narrower than the allowlist: the index earns its entry by pointing at the
  // frozen file, so any Omni mention there that is not the filename or its
  // history framing is prose that slipped back into the current surface.
  const source = readFileSync(join(ROOT, 'docs/README.md'), 'utf8');
  const mentions = source.split('\n').filter((line) => /omni/i.test(line));
  for (const line of mentions) {
    assert.match(
      line,
      /OMNI_EXPERIMENT_CONTRACT_V1\.md/,
      `docs/README.md may name Omni only via the frozen contract filename: ${line.trim()}`,
    );
  }
  assert.match(source, /Frozen history/, 'the frozen contract must be filed under a history heading');
});

test('the frozen Omni experiment contract is preserved, not cleaned', () => {
  const frozen = 'docs/plans/contracts/OMNI_EXPERIMENT_CONTRACT_V1.md';
  const source = readFileSync(join(ROOT, frozen), 'utf8');
  assert.match(source, /omni/i, 'the frozen contract keeps its historical subject verbatim');
});

test('retained Omni prose states a deleted runtime, never a live optional worker', () => {
  // The exact failure this guard exists to prevent: a reader being told the
  // runtime is merely "disabled" or "default-off" and could be switched on.
  const LIVE_RUNTIME_CLAIMS = [
    /Omni\s+is\s+an?\s+optional\s+(?:disabled\s+)?(?:leaf-)?worker/i,
    /\bdefault-off\s+experiment\b/i,
    /Omni\s+remains\s+disabled/i,
    /Isolated shadow output distillation/i,
    /Non-blocking shadow evaluation/i,
    /pending\s+safe\s+cleanup/i,
  ];
  const offenders: string[] = [];
  for (const rel of DOC_FILES) {
    const source = readFileSync(join(ROOT, rel), 'utf8');
    for (const pattern of LIVE_RUNTIME_CLAIMS) {
      if (pattern.test(source)) offenders.push(`${rel}: ${pattern.source}`);
    }
  }
  assert.deepEqual(offenders, [], 'Omni must be described as deleted, not as an activatable worker');
});

test('documentation names no Omni runtime module path or entrypoint', () => {
  const offenders: string[] = [];
  for (const rel of DOC_FILES) {
    if (rel === 'docs/plans/contracts/OMNI_EXPERIMENT_CONTRACT_V1.md') continue;
    const source = readFileSync(join(ROOT, rel), 'utf8');
    // A deleted module path in prose reads as a live file to any reader.
    if (/lib\/integrations\/omni/i.test(source)) offenders.push(`${rel}: omni module path`);
  }
  assert.deepEqual(offenders, [], 'deleted Omni module paths must not be documented as current');
});

test('the omni-rewind compatibility scheme stays documented as fail-closed', () => {
  const pointer = readFileSync(join(ROOT, 'docs/plans/contracts/NOUS_ARTIFACT_POINTER_V1.md'), 'utf8');
  assert.match(pointer, /omni-rewind:\/\//, 'the compatibility pointer scheme stays specified');
  assert.match(pointer, /durable:\s*false/, 'omni-rewind pointers stay non-durable');
});

/**
 * Docs this guard owns. Plan history and frozen specs are deliberately out of
 * scope: `NOUS_MASTER_PLAN.md` records which commit integrated which slice, and
 * that is ancestry, not a version badge on the current product.
 */
const VERSION_LABEL_SCOPE = [
  'README.md',
  'docs/README.md',
  'docs/architecture/NOUS_LIVING_ARCHITECTURE.md',
  'docs/architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md',
  'docs/plans/contracts/CLAUDE_CODE_HOST_ADAPTER_V1.md',
  'docs/product/NOUS_DEFINITION_OF_DONE.md',
  'skills/governance/nous-lifecycle/SKILL.md',
  'skills/governance/nous-memory/SKILL.md',
];

test('owned docs carry no obsolete workspace version label as current identity', () => {
  // `v14`/`v15` were review-checkpoint names, not releases. On the current
  // surface they read as a product version that no longer means anything.
  // Dated change-log rows are exempt: they record what was true on their date,
  // and rewriting them would falsify the history they exist to preserve.
  const offenders: string[] = [];
  for (const rel of VERSION_LABEL_SCOPE) {
    const lines = readFileSync(join(ROOT, rel), 'utf8').split('\n');
    let inChangeLog = false;
    for (const [index, line] of lines.entries()) {
      if (/^##\s+\d*\.?\s*Change log/i.test(line)) inChangeLog = true;
      else if (/^##\s/.test(line)) inChangeLog = false;
      if (inChangeLog) continue;
      if (/\bv1[45]\b/i.test(line)) offenders.push(`${rel}:${index + 1}`);
    }
  }
  assert.deepEqual(offenders, [], 'obsolete v14/v15 labels must not present as current version identity');
});

test('no Nakama branding or attribution survives anywhere in the current tree', () => {
  // Deliberately no allowlist. The design reference produced no distributed
  // material, so a surviving mention is a false provenance claim, not a
  // license obligation. Git history retains the record; the tree does not.
  const tracked = trackedFiles().filter((rel) => rel !== SELF);

  const offenders: string[] = [];
  for (const rel of tracked) {
    const abs = join(ROOT, rel);
    if (!existsSync(abs)) continue;
    let source: string;
    try {
      source = readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    if (/nakama/i.test(source)) offenders.push(rel);
  }
  assert.deepEqual(offenders, [], 'Nakama branding must not remain in the current tree');
});

test('no tracked path is Nakama-named', () => {
  const offenders = trackedFiles().filter((rel) => /nakama/i.test(rel));
  assert.deepEqual(offenders, [], 'Nakama-named files must not exist');
});
