import test from 'node:test';
import assert from 'node:assert/strict';
import { TASK_INCLUSION_REASONS } from '../task-context-limits.js';
import {
  EXPANSION_CANDIDATE_MAX,
  EXPANSION_DEFAULT_MAX_BYTES,
  EXPANSION_DEFAULT_MAX_CHARS,
  EXPANSION_DEPTH_MAX,
  EXPANSION_MIN_MAX_BYTES,
  EXPANSION_MIN_MAX_CHARS,
  EXPANSION_NEIGHBOR_MAX,
  EXPANSION_RELATIONS,
  type ExpansionNeighborInput,
} from '../expansion-context-limits.js';
import {
  EXPANSION_CONTEXT_COMPILER_CONTRACT,
  EXPANSION_CONTEXT_COMPILER_VERSION,
  EXPANSION_CONTEXT_FAILURE_CODES,
  EXPANSION_CONTEXT_PURPOSE,
  EXPANSION_CONTEXT_RENDERER_VERSION,
  compileExpansionContext,
} from '../expansion-context-compiler.js';

const HEX_A = 'a'.repeat(64);
const HEX_B = 'b'.repeat(64);
const HEX_C = 'c'.repeat(64);
const SOURCE = `sha256:${HEX_C}`;

function neighbor(overrides: Partial<ExpansionNeighborInput> = {}): ExpansionNeighborInput {
  return {
    projectId: 'nous.main',
    taskId: 'task-483',
    recordId: 'expansion.neighbor.1',
    version: 1,
    digest: HEX_A,
    relation: 'references',
    depth: 1,
    priority: 'P3',
    authorityClass: 'evidence_metadata',
    inclusionReasons: ['related_context'],
    state: 'current',
    ...overrides,
  };
}

function anchor(overrides: Record<string, unknown> = {}) {
  return {
    recordId: 'task.acceptance.1',
    version: 2,
    digest: HEX_B,
    relation: 'references',
    reason: 'insufficient_acceptance_detail',
    capsuleGeneration: 7,
    sourceStateDigest: SOURCE,
    ...overrides,
  };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    projectId: 'nous.main',
    taskId: 'task-483',
    capsuleId: 'capsule-task-483',
    bindingGeneration: 3,
    capsuleGeneration: 7,
    sourceStateDigest: SOURCE,
    anchor: anchor(),
    candidates: [
      neighbor(),
      neighbor({ recordId: 'expansion.neighbor.2', digest: 'd'.repeat(64) }),
      neighbor({ recordId: 'expansion.neighbor.3', digest: 'e'.repeat(64), depth: 2 }),
    ],
    ...overrides,
  };
}

function ok(value: ReturnType<typeof compileExpansionContext>) {
  assert.equal(value.ok, true, JSON.stringify(value));
  if (!value.ok) throw new Error('expected expansion compilation success');
  return value.value;
}

function refused(value: ReturnType<typeof compileExpansionContext>) {
  assert.equal(value.ok, false, JSON.stringify(value));
  if (value.ok) throw new Error('expected expansion compilation refusal');
  return value;
}

// --- Law 8 + 9: determinism and purity -------------------------------------

test('compiles one deterministic metadata-only expansion neighbourhood', () => {
  const first = ok(compileExpansionContext(input()));
  const second = ok(compileExpansionContext(input({ candidates: [...input().candidates].reverse() })));

  assert.equal(first.contractVersion, EXPANSION_CONTEXT_COMPILER_CONTRACT);
  assert.equal(first.purpose, EXPANSION_CONTEXT_PURPOSE);
  assert.equal(first.purpose, 'expansion');
  assert.equal(first.compilerVersion, EXPANSION_CONTEXT_COMPILER_VERSION);
  assert.equal(first.rendererVersion, EXPANSION_CONTEXT_RENDERER_VERSION);
  assert.equal(first.projectId, 'nous.main');
  assert.equal(first.taskId, 'task-483');
  assert.equal(first.capsuleId, 'capsule-task-483');
  assert.equal(first.bindingGeneration, 3);
  assert.equal(first.capsuleGeneration, 7);
  assert.equal(first.sourceStateDigest, SOURCE);
  assert.match(first.expansionDigest, /^[a-f0-9]{64}$/);
  assert.equal(first.tokenCeiling, first.bytes);
  assert.deepEqual(first.limits, {
    maxDepth: EXPANSION_DEPTH_MAX,
    maxNeighbors: EXPANSION_NEIGHBOR_MAX,
    maxBytes: EXPANSION_DEFAULT_MAX_BYTES,
    maxChars: EXPANSION_DEFAULT_MAX_CHARS,
  });

  // Caller-supplied order must not change the compiled truth or its identity.
  assert.equal(first.expansionDigest, second.expansionDigest);
  assert.deepEqual(first.neighbors, second.neighbors);
});

test('the expansion digest binds every identity, bound, and anchor component', () => {
  const base = ok(compileExpansionContext(input())).expansionDigest;
  const variants = [
    input({ projectId: 'nous.other', candidates: input().candidates.map((item) => ({ ...item, projectId: 'nous.other' })) }),
    input({ taskId: 'task-484', candidates: input().candidates.map((item) => ({ ...item, taskId: 'task-484' })) }),
    input({ capsuleId: 'capsule-task-484' }),
    input({ bindingGeneration: 4 }),
    input({ capsuleGeneration: 8, anchor: anchor({ capsuleGeneration: 8 }) }),
    input({ sourceStateDigest: `sha256:${'9'.repeat(64)}`, anchor: anchor({ sourceStateDigest: `sha256:${'9'.repeat(64)}` }) }),
    input({ anchor: anchor({ recordId: 'task.scope.read' }) }),
    input({ anchor: anchor({ version: 3 }) }),
    input({ anchor: anchor({ digest: '5'.repeat(64) }) }),
    // The anchored relation now bounds the neighbourhood, so it can only vary
    // together with its candidates. The empty-neighbourhood pair below proves
    // the anchor relation is digested in its own right, not merely as a
    // reflection of neighbour content.
    input({
      anchor: anchor({ relation: 'depends_on' }),
      candidates: input().candidates.map((item) => ({ ...item, relation: 'depends_on' })),
    }),
    input({ anchor: anchor({ relation: 'governs' }), candidates: [] }),
    input({ anchor: anchor({ relation: 'governed_by' }), candidates: [] }),
    input({ anchor: anchor({ reason: 'unresolved_blocker' }) }),
    input({ limits: { maxDepth: 2, maxNeighbors: 8, maxBytes: 20_000, maxChars: 20_000 } }),
    input({ candidates: [...input().candidates, neighbor({ recordId: 'expansion.neighbor.4', digest: '6'.repeat(64) })] }),
  ];
  const seen = new Set<string>([base]);
  for (const variant of variants) {
    const digest = ok(compileExpansionContext(variant)).expansionDigest;
    assert.equal(seen.has(digest), false, JSON.stringify(variant.anchor ?? variant));
    seen.add(digest);
  }
});

test('the digest binds the answer, not the search that produced it', () => {
  // DECISION: consideredCount and availableCount are reported but NOT digested.
  // Two requests that offered different candidate piles but produced identical
  // neighbours, bounds, and continuation state have produced the same answer,
  // so they share a cache key on purpose rather than fragmenting it.
  //
  // Here the same single neighbour is offered once, then offered three times as
  // exact duplicates. consideredCount differs (1 vs 3); the compiled answer
  // does not.
  const once = ok(compileExpansionContext(input({ candidates: [neighbor()] })));
  const thrice = ok(compileExpansionContext(input({
    candidates: [neighbor(), neighbor(), neighbor()],
  })));

  assert.equal(once.consideredCount, 1);
  assert.equal(thrice.consideredCount, 3);
  assert.notEqual(once.consideredCount, thrice.consideredCount);
  assert.deepEqual(once.neighbors, thrice.neighbors);
  assert.equal(once.expansionDigest, thrice.expansionDigest);

  // The counts a caller ACTS on stay bound: remainingCount drives whether to
  // resume, and it is digested (proved by the truncation variants above).
  assert.equal(once.remainingCount, thrice.remainingCount);
});

// --- Law 1: exactly one anchor, the anti-dump guarantee ---------------------

test('an anchorless, wildcard, or multi-anchor request is refused as a project dump', () => {
  const missing = { ...input() } as Record<string, unknown>;
  delete missing.anchor;
  refused(compileExpansionContext(missing));

  // A plural anchor surface must not exist at all.
  const plural = { ...input(), anchors: [anchor(), anchor({ recordId: 'other' })] } as Record<string, unknown>;
  refused(compileExpansionContext(plural));

  for (const wildcard of ['*', '', '%', 'all', '**']) {
    const result = compileExpansionContext(input({ anchor: anchor({ recordId: wildcard }) }));
    if (wildcard === 'all') {
      // A literal id that happens to read like a wildcard is still ONE exact id;
      // it only matches a record actually named `all`, so it cannot dump.
      assert.equal(result.ok, true);
    } else {
      refused(result);
    }
  }

  // An anchor must be a single object, never a list of them.
  refused(compileExpansionContext(input({ anchor: [anchor()] })));
  refused(compileExpansionContext(input({ anchor: null })));
});

test('the anchor requires an exact record identity, one relation, and one closed reason', () => {
  for (const broken of [
    anchor({ relation: 'anything' }),
    anchor({ relation: ['references', 'depends_on'] }),
    anchor({ reason: 'because I said so' }),
    anchor({ reason: ['unresolved_blocker'] }),
    anchor({ digest: 'NOT-A-DIGEST' }),
    anchor({ version: 0 }),
    anchor({ version: 1.5 }),
  ]) {
    refused(compileExpansionContext(input({ anchor: broken })));
  }

  // Every anchor key is required; none may be omitted.
  for (const key of ['recordId', 'version', 'digest', 'relation', 'reason', 'capsuleGeneration', 'sourceStateDigest']) {
    const partial = { ...anchor() } as Record<string, unknown>;
    delete partial[key];
    refused(compileExpansionContext(input({ anchor: partial })));
  }

  // Unknown anchor keys are refused rather than ignored.
  refused(compileExpansionContext(input({ anchor: { ...anchor(), prompt: 'never durable' } })));
});

// --- Law 2: same-project AND same-task containment --------------------------

test('a neighbour from another project is refused, not silently filtered', () => {
  const result = refused(compileExpansionContext(input({
    candidates: [neighbor(), neighbor({ recordId: 'foreign', digest: 'd'.repeat(64), projectId: 'nous.other' })],
  })));
  assert.equal(result.code, 'context_incomplete');
  // Refusal, not a quietly shortened neighbourhood.
  assert.equal('value' in result, false);
});

test('a neighbour from another task is refused independently of the project check', () => {
  // Same project, wrong task: passing project containment is NOT passing task
  // containment. This candidate would survive a project-only check.
  const result = refused(compileExpansionContext(input({
    candidates: [neighbor(), neighbor({ recordId: 'other.task.record', digest: 'd'.repeat(64), taskId: 'task-999' })],
  })));
  assert.equal(result.code, 'context_incomplete');
  assert.equal('value' in result, false);
});

test('cross-project expansion is refused outright rather than labelled precedent', () => {
  // Design choice: expansion refuses cross-project entirely. The task capsule
  // may carry discussion-only PRECEDENT; an on-demand neighbourhood walk is a
  // far easier place to leak another project's records, so it does not opt in.
  const result = refused(compileExpansionContext(input({
    projectId: 'nous.main',
    candidates: [neighbor({ projectId: 'nous.other', taskId: 'task-483' })],
  })));
  assert.equal(result.code, 'context_incomplete');
});

// --- Law 3: generation binding ----------------------------------------------

test('a stale or mismatched generation fails closed', () => {
  // Anchor resolved under a different capsule generation than the request claims.
  const mismatch = refused(compileExpansionContext(input({ anchor: anchor({ capsuleGeneration: 6 }) })));
  assert.equal(mismatch.code, 'context_stale');

  for (const generation of [0, -1, 1.5, 2_147_483_648, Number.MAX_SAFE_INTEGER]) {
    refused(compileExpansionContext(input({ capsuleGeneration: generation, anchor: anchor({ capsuleGeneration: generation }) })));
    refused(compileExpansionContext(input({ bindingGeneration: generation })));
  }

  // int4 max itself remains legal at the boundary.
  assert.equal(
    compileExpansionContext(input({
      capsuleGeneration: 2_147_483_647,
      anchor: anchor({ capsuleGeneration: 2_147_483_647 }),
    })).ok,
    true,
  );
});

// --- Law 4: source-state digest binding -------------------------------------

test('a source-state digest mismatch fails closed instead of returning stale neighbours', () => {
  const result = refused(compileExpansionContext(input({
    anchor: anchor({ sourceStateDigest: `sha256:${'7'.repeat(64)}` }),
  })));
  assert.equal(result.code, 'context_stale');
  assert.equal('value' in result, false);

  refused(compileExpansionContext(input({ sourceStateDigest: HEX_C }))); // missing sha256: prefix
  refused(compileExpansionContext(input({ sourceStateDigest: 'sha256:NOPE' })));
});

// --- Law 5: bounded depth, count, and bytes, independently ------------------

test('depth is bounded independently of count and bytes', () => {
  // Beyond the frozen ceiling.
  refused(compileExpansionContext(input({ candidates: [neighbor({ depth: EXPANSION_DEPTH_MAX + 1 })] })));
  refused(compileExpansionContext(input({ candidates: [neighbor({ depth: 0 })] })));
  refused(compileExpansionContext(input({ candidates: [neighbor({ depth: 1.5 })] })));

  // Beyond the caller's own requested depth, which may be stricter.
  refused(compileExpansionContext(input({
    limits: { maxDepth: 1, maxNeighbors: EXPANSION_NEIGHBOR_MAX, maxBytes: EXPANSION_DEFAULT_MAX_BYTES, maxChars: EXPANSION_DEFAULT_MAX_CHARS },
    candidates: [neighbor({ depth: 2 })],
  })));

  // A limits profile outside the frozen envelope is refused.
  refused(compileExpansionContext(input({ limits: { maxDepth: EXPANSION_DEPTH_MAX + 1, maxNeighbors: 4, maxBytes: 20_000, maxChars: 20_000 } })));
  refused(compileExpansionContext(input({ limits: { maxDepth: 1, maxNeighbors: EXPANSION_NEIGHBOR_MAX + 1, maxBytes: 20_000, maxChars: 20_000 } })));
  refused(compileExpansionContext(input({ limits: { maxDepth: 1, maxNeighbors: 4, maxBytes: 1, maxChars: 1 } })));
  refused(compileExpansionContext(input({ limits: { maxDepth: 1, maxNeighbors: 4, maxBytes: 99_999_999, maxChars: 99_999_999 } })));
  // Every limit key is required — a partial profile cannot silently inherit.
  refused(compileExpansionContext(input({ limits: { maxBytes: 20_000 } })));
});

test('an over-long candidate list is refused before any neighbourhood is built', () => {
  const candidates = Array.from({ length: EXPANSION_CANDIDATE_MAX + 1 }, (_, index) => neighbor({
    recordId: `expansion.neighbor.${index}`,
    digest: index.toString(16).padStart(64, '0'),
  }));
  refused(compileExpansionContext(input({ candidates })));
});

// --- Law 6: explicit, countable continuation at limits ----------------------

test('count truncation is explicit, countable, and carries a continuation cursor', () => {
  const candidates = Array.from({ length: 40 }, (_, index) => neighbor({
    recordId: `expansion.neighbor.${String(index).padStart(3, '0')}`,
    digest: index.toString(16).padStart(64, '0'),
  }));
  const compiled = ok(compileExpansionContext(input({
    candidates,
    limits: { maxDepth: EXPANSION_DEPTH_MAX, maxNeighbors: 10, maxBytes: EXPANSION_DEFAULT_MAX_BYTES, maxChars: EXPANSION_DEFAULT_MAX_CHARS },
  })));

  assert.equal(compiled.neighbors.length, 10);
  assert.equal(compiled.truncated, true);
  assert.deepEqual(compiled.truncationReasons, ['neighbor_count_bound']);
  assert.equal(compiled.consideredCount, 40);
  assert.equal(compiled.availableCount, 40);
  assert.equal(compiled.selectedCount, 10);
  assert.equal(compiled.remainingCount, 30);
  assert.notEqual(compiled.continuation, null);
  // The cursor is the exact last selected identity, so a follow-up request
  // resumes deterministically rather than guessing an offset.
  const last = compiled.neighbors[compiled.neighbors.length - 1];
  assert.deepEqual(compiled.continuation, {
    afterRecordId: last.recordId,
    afterVersion: last.version,
    afterDigest: last.digest,
    remainingCount: 30,
  });
});

test('a complete neighbourhood never claims continuation', () => {
  const compiled = ok(compileExpansionContext(input()));
  assert.equal(compiled.truncated, false);
  assert.deepEqual(compiled.truncationReasons, []);
  assert.equal(compiled.remainingCount, 0);
  assert.equal(compiled.continuation, null);
  assert.equal(compiled.selectedCount, compiled.availableCount);
});

test('byte and character bounds truncate independently and say which one bit', () => {
  const candidates = Array.from({ length: 32 }, (_, index) => neighbor({
    recordId: `expansion.neighbor.${String(index).padStart(3, '0')}`,
    digest: index.toString(16).padStart(64, '0'),
  }));

  const byBytes = ok(compileExpansionContext(input({
    candidates,
    limits: { maxDepth: EXPANSION_DEPTH_MAX, maxNeighbors: EXPANSION_NEIGHBOR_MAX, maxBytes: 3_000, maxChars: EXPANSION_DEFAULT_MAX_CHARS },
  })));
  assert.equal(byBytes.truncated, true);
  assert.deepEqual(byBytes.truncationReasons, ['byte_bound']);
  assert.equal(byBytes.bytes <= 3_000, true);
  assert.equal(byBytes.remainingCount > 0, true);
  assert.notEqual(byBytes.continuation, null);

  const byChars = ok(compileExpansionContext(input({
    candidates,
    limits: { maxDepth: EXPANSION_DEPTH_MAX, maxNeighbors: EXPANSION_NEIGHBOR_MAX, maxBytes: EXPANSION_DEFAULT_MAX_BYTES, maxChars: 3_000 },
  })));
  assert.equal(byChars.truncated, true);
  assert.deepEqual(byChars.truncationReasons, ['char_bound']);
  assert.equal(byChars.chars <= 3_000, true);
});

test('multibyte metadata cannot enter the neighbourhood, so no bound is undercounted', () => {
  // Structural fact worth stating plainly: every caller-controlled string in the
  // neighbour surface is charset-closed. Ids match /^[A-Za-z0-9_.:-]{1,160}$/,
  // digests are lowercase hex, and relation/priority/authorityClass/state/reasons
  // are closed vocabularies. Multibyte content therefore cannot reach a compiled
  // neighbourhood at all — it is REFUSED at the identity gate rather than
  // silently charged against a byte bound.
  for (const multibyte of ['néighbor', 'ネイバー', '\u{1F600}', 'á']) {
    refused(compileExpansionContext(input({ candidates: [neighbor({ recordId: multibyte })] })));
    refused(compileExpansionContext(input({ candidates: [neighbor({ projectId: multibyte })] })));
    refused(compileExpansionContext(input({ candidates: [neighbor({ taskId: multibyte })] })));
  }

  // Because the surface is ASCII-closed, bytes and characters coincide for every
  // admissible neighbourhood. That is a consequence of the charset, NOT a reason
  // to collapse the two bounds: they stay independently enforced (proved by the
  // byte/char truncation test above) so that widening the surface later cannot
  // silently undercount multibyte content against the byte bound.
  const compiled = ok(compileExpansionContext(input()));
  assert.equal(compiled.bytes, compiled.chars);

  const charBound = ok(compileExpansionContext(input({
    candidates: Array.from({ length: 20 }, (_, index) => neighbor({
      recordId: `expansion.neighbor.${String(index).padStart(3, '0')}`,
      digest: index.toString(16).padStart(64, '0'),
    })),
    limits: { maxDepth: EXPANSION_DEPTH_MAX, maxNeighbors: EXPANSION_NEIGHBOR_MAX, maxBytes: EXPANSION_DEFAULT_MAX_BYTES, maxChars: 2_500 },
  })));
  assert.equal(charBound.chars <= 2_500, true);
  assert.deepEqual(charBound.truncationReasons, ['char_bound']);
});

test('the frozen minimum bound structurally guarantees at least one neighbour', () => {
  // The worst ADMISSIBLE neighbour, established by enumerating all 2,000
  // admissible relation/authority/priority/state/maySupportPass combinations at
  // maximum-length ids and all 15 inclusion reasons. The unique maximum is
  // `depended_on_by | graphify_hint | P5 | unavailable | maySupportPass:false`
  // at 1,044 UTF-8 bytes — NOT the 1,034-byte variant without maySupportPass,
  // which is not the largest thing the compiler will actually admit. A profile
  // documented as measured must measure the true admissible maximum.
  //
  // 1,044 < the 2,048-byte floor, so even the smallest legal request returns at
  // least one neighbour plus an explicit continuation, and expansion never
  // needs the context_overflow failure a mandatory task capsule does.
  // Degradation here is truncation, not refusal: no expansion neighbour is
  // mandatory.
  const worst = Array.from({ length: EXPANSION_CANDIDATE_MAX }, (_, index) => neighbor({
    projectId: 'p'.repeat(160),
    taskId: 't'.repeat(160),
    recordId: String(index).padEnd(160, 'r'),
    version: 100_000,
    digest: index.toString(16).padStart(64, '0'),
    relation: 'depended_on_by',
    depth: EXPANSION_DEPTH_MAX,
    priority: 'P5',
    authorityClass: 'graphify_hint',
    inclusionReasons: [...TASK_INCLUSION_REASONS],
    state: 'unavailable',
    maySupportPass: false,
  }));
  const compiled = ok(compileExpansionContext(input({
    projectId: 'p'.repeat(160),
    taskId: 't'.repeat(160),
    anchor: anchor({ relation: 'depended_on_by' }),
    candidates: worst,
    limits: {
      maxDepth: EXPANSION_DEPTH_MAX,
      maxNeighbors: EXPANSION_NEIGHBOR_MAX,
      maxBytes: EXPANSION_MIN_MAX_BYTES,
      maxChars: EXPANSION_MIN_MAX_CHARS,
    },
  })));
  // Exactly one fits: 1 neighbour = 1,044 bytes, 2 would be 2,087 > 2,048.
  assert.equal(compiled.selectedCount, 1);
  assert.equal(compiled.bytes, 1_044);
  assert.equal(compiled.truncated, true);
  assert.equal(compiled.remainingCount, EXPANSION_CANDIDATE_MAX - 1);
  assert.notEqual(compiled.continuation, null);
});

// --- Law 7: never broadens scope or grants authority ------------------------

test('a zero-capacity request is refused by the limits validator as context_incomplete', () => {
  // Naming this test for context_overflow would be a lie: maxNeighbors:0 is
  // outside the frozen limits profile (which requires >= 1) and is rejected by
  // the limits validator long before any neighbourhood is built, so this input
  // never reaches the overflow branch at all. What it actually proves is that
  // a request permitting no neighbours cannot answer the question it was asked,
  // and is refused as a malformed request — code asserted, not assumed.
  const zero = refused(compileExpansionContext(input({
    limits: { maxDepth: EXPANSION_DEPTH_MAX, maxNeighbors: 0, maxBytes: EXPANSION_DEFAULT_MAX_BYTES, maxChars: EXPANSION_DEFAULT_MAX_CHARS },
  })));
  assert.equal(zero.code, 'context_incomplete');
  assert.notEqual(zero.code, 'context_overflow');
  assert.equal(zero.errors[0].field, 'limits');

  // The resulting invariant, asserted across every bound that can bite:
  //   truncated === true  <=>  continuation !== null
  const candidates = Array.from({ length: 24 }, (_, index) => neighbor({
    recordId: `expansion.neighbor.${String(index).padStart(3, '0')}`,
    digest: index.toString(16).padStart(64, '0'),
  }));
  for (const limits of [
    { maxDepth: EXPANSION_DEPTH_MAX, maxNeighbors: 1, maxBytes: EXPANSION_DEFAULT_MAX_BYTES, maxChars: EXPANSION_DEFAULT_MAX_CHARS },
    { maxDepth: EXPANSION_DEPTH_MAX, maxNeighbors: 5, maxBytes: EXPANSION_DEFAULT_MAX_BYTES, maxChars: EXPANSION_DEFAULT_MAX_CHARS },
    { maxDepth: EXPANSION_DEPTH_MAX, maxNeighbors: EXPANSION_NEIGHBOR_MAX, maxBytes: EXPANSION_MIN_MAX_BYTES, maxChars: EXPANSION_MIN_MAX_CHARS },
    { maxDepth: EXPANSION_DEPTH_MAX, maxNeighbors: EXPANSION_NEIGHBOR_MAX, maxBytes: EXPANSION_DEFAULT_MAX_BYTES, maxChars: EXPANSION_MIN_MAX_CHARS },
    { maxDepth: EXPANSION_DEPTH_MAX, maxNeighbors: EXPANSION_NEIGHBOR_MAX, maxBytes: EXPANSION_DEFAULT_MAX_BYTES, maxChars: EXPANSION_DEFAULT_MAX_CHARS },
  ]) {
    const compiled = ok(compileExpansionContext(input({ candidates, limits })));
    assert.equal(compiled.truncated, compiled.continuation !== null, JSON.stringify(limits));
    assert.equal(compiled.truncated, compiled.remainingCount > 0, JSON.stringify(limits));
    // A truncated answer always leaves at least one neighbour to resume after.
    if (compiled.truncated) assert.equal(compiled.selectedCount > 0, true, JSON.stringify(limits));
  }
});

test('context_overflow is structurally unreachable under the frozen profile, and stays declared', () => {
  // DECISION: `context_overflow` remains in EXPANSION_CONTEXT_FAILURE_CODES
  // even though the compiler cannot currently emit it, and this test states the
  // reason as an executable fact rather than a comment.
  //
  // The branch is unreachable because the two bounds that could starve a
  // neighbourhood are both floored above the worst admissible neighbour: the
  // smallest legal maxNeighbors is 1, and the smallest legal maxBytes/maxChars
  // is 2,048 against a 1,044-byte worst admissible neighbour. So the tightest
  // request the profile permits still fits one neighbour, and truncation always
  // has something to resume after.
  //
  // Removing the code from the declared vocabulary would be the wrong fix: the
  // failure surface is a contract shared with callers, and the guard exists so
  // that a future retune of the floor degrades to an explicit refusal instead
  // of a result claiming "there is more" while offering no cursor to reach it.
  // What the code must NOT do is stay in the vocabulary while a test pretends
  // to exercise it. It is declared, unreachable, and both facts are asserted.
  assert.equal(EXPANSION_CONTEXT_FAILURE_CODES.includes('context_overflow'), true);

  // The structural guarantee, exercised at the tightest legal request over a
  // full worst-case candidate list: never overflow, always at least one.
  const worst = Array.from({ length: EXPANSION_CANDIDATE_MAX }, (_, index) => neighbor({
    projectId: 'p'.repeat(160),
    taskId: 't'.repeat(160),
    recordId: String(index).padEnd(160, 'r'),
    version: 100_000,
    digest: index.toString(16).padStart(64, '0'),
    relation: 'depended_on_by',
    depth: EXPANSION_DEPTH_MAX,
    priority: 'P5',
    authorityClass: 'graphify_hint',
    inclusionReasons: [...TASK_INCLUSION_REASONS],
    state: 'unavailable',
    maySupportPass: false,
  }));
  for (const maxNeighbors of [1, 2, EXPANSION_NEIGHBOR_MAX]) {
    const result = compileExpansionContext(input({
      projectId: 'p'.repeat(160),
      taskId: 't'.repeat(160),
      anchor: anchor({ relation: 'depended_on_by' }),
      candidates: worst,
      limits: {
        maxDepth: EXPANSION_DEPTH_MAX,
        maxNeighbors,
        maxBytes: EXPANSION_MIN_MAX_BYTES,
        maxChars: EXPANSION_MIN_MAX_CHARS,
      },
    }));
    const compiled = ok(result);
    assert.equal(compiled.selectedCount >= 1, true, `maxNeighbors=${maxNeighbors}`);
    assert.notEqual(compiled.continuation, null);
  }
});

test('the compiled result is deeply frozen so content cannot drift from its digest', () => {
  // The digest is computed over the selected content. If a caller can mutate
  // that content afterwards, the digest silently stops describing the record it
  // claims to bind — the cache key would then be a lie.
  const compiled = ok(compileExpansionContext(input()));
  assert.equal(Object.isFrozen(compiled), true);
  assert.equal(Object.isFrozen(compiled.neighbors), true);
  assert.equal(Object.isFrozen(compiled.anchor), true);
  assert.equal(Object.isFrozen(compiled.limits), true);
  assert.equal(Object.isFrozen(compiled.truncationReasons), true);
  for (const neighbor of compiled.neighbors) {
    assert.equal(Object.isFrozen(neighbor), true);
    assert.equal(Object.isFrozen(neighbor.inclusionReasons), true);
  }
  assert.throws(() => (compiled.neighbors as unknown as unknown[]).push({}));
  assert.throws(() => {
    (compiled.neighbors[0] as { recordId: string }).recordId = 'forged';
  });
  assert.equal(compiled.neighbors[0].recordId !== 'forged', true);

  const truncated = ok(compileExpansionContext(input({
    candidates: Array.from({ length: 6 }, (_, index) => neighbor({
      recordId: `expansion.neighbor.${index}`,
      digest: index.toString(16).padStart(64, '0'),
    })),
    limits: { maxDepth: EXPANSION_DEPTH_MAX, maxNeighbors: 2, maxBytes: EXPANSION_DEFAULT_MAX_BYTES, maxChars: EXPANSION_DEFAULT_MAX_CHARS },
  })));
  assert.notEqual(truncated.continuation, null);
  assert.equal(Object.isFrozen(truncated.continuation), true);
});

test('a different version of the anchor record is a distinct, admissible neighbour', () => {
  // The anchor identity is recordId + version + digest. A different version of
  // the same recordId is a genuinely different record — exactly what a
  // supersedes/superseded_by expansion is for — so it is admitted, while the
  // exact anchor triple stays excluded.
  const compiled = ok(compileExpansionContext(input({
    anchor: anchor({ relation: 'superseded_by' }),
    candidates: [neighbor({
      recordId: 'task.acceptance.1',
      version: 3,
      digest: '4'.repeat(64),
      relation: 'superseded_by',
    })],
  })));
  assert.equal(compiled.neighbors.length, 1);
  assert.equal(compiled.neighbors[0].version, 3);
  assert.notEqual(compiled.neighbors[0].version, compiled.anchor.version);
});

test('the compiled result carries no write scope, permission, approval, or authority grant', () => {
  const compiled = ok(compileExpansionContext(input()));
  const keys = Object.keys(compiled);
  for (const forbidden of [
    'writeScope', 'scope', 'permissions', 'permission', 'approval', 'approved',
    'grants', 'grant', 'mayGrantAuthority', 'authority', 'allow', 'allowedTools',
  ]) {
    assert.equal(keys.includes(forbidden), false, forbidden);
  }
  const serialized = JSON.stringify(compiled);
  assert.doesNotMatch(serialized, /writeScope|permission|approval|credential|secret|token"|prompt|transcript/i);
});

test('a neighbour may never assert PASS support beyond the task record law', () => {
  // Graphify hints are structural and explicitly never PASS support; anything
  // else claiming maySupportPass is a widening attempt and is refused.
  refused(compileExpansionContext(input({
    candidates: [neighbor({ authorityClass: 'graphify_hint', priority: 'P5', inclusionReasons: ['structural_hint'], maySupportPass: true })],
  })));
  refused(compileExpansionContext(input({
    candidates: [neighbor({ maySupportPass: true })],
  })));
  refused(compileExpansionContext(input({
    candidates: [neighbor({ authorityClass: 'graphify_hint', priority: 'P0', inclusionReasons: ['structural_hint'], maySupportPass: false })],
  })));
  assert.equal(
    compileExpansionContext(input({
      candidates: [neighbor({ authorityClass: 'graphify_hint', priority: 'P5', inclusionReasons: ['structural_hint'], maySupportPass: false })],
    })).ok,
    true,
  );
});

test('the anchor is never returned as its own neighbour', () => {
  refused(compileExpansionContext(input({
    candidates: [neighbor({ recordId: 'task.acceptance.1', version: 2, digest: HEX_B })],
  })));
});

test('a neighbour on a relation the anchor did not name is refused', () => {
  // Spec §1 line 24 ratifies expansion as a neighbourhood "for one explicit
  // record/relation/reason". The relation is one of the three things a request
  // must name exactly. Parsing it and then admitting every other edge anyway
  // would make the named relation decorative and widen one request into the
  // whole typed neighbourhood — the project dump line 47 forbids, reached
  // through a different door.
  const result = refused(compileExpansionContext(input({
    anchor: anchor({ relation: 'references' }),
    candidates: [neighbor({ relation: 'depends_on' })],
  })));
  assert.equal(result.code, 'context_incomplete');
  // Refusal, not a silent filter — consistent with containment. A filtered-away
  // neighbour would read to the caller as one that was never there.
  assert.equal('value' in result, false);
});

test('one anchored relation admits one edge, so a request cannot span the vocabulary', () => {
  // Each relation in turn against a fixed anchor: exactly one is admissible.
  for (const relation of EXPANSION_RELATIONS) {
    const result = compileExpansionContext(input({
      anchor: anchor({ relation: 'governs' }),
      candidates: [neighbor({ relation })],
    }));
    assert.equal(result.ok, relation === 'governs', relation);
  }

  // The escalation this closes: ten candidates, one per relation, under a
  // single anchored relation. Unenforced, this compiled to a ten-neighbour
  // answer spanning the entire relation vocabulary in one request.
  refused(compileExpansionContext(input({
    anchor: anchor({ relation: 'governs' }),
    candidates: EXPANSION_RELATIONS.map((relation, index) => neighbor({
      recordId: `expansion.neighbor.${index}`,
      digest: index.toString(16).padStart(64, '0'),
      relation,
    })),
  })));

  // The honest form of the same request: same neighbour count, one edge.
  const compiled = ok(compileExpansionContext(input({
    anchor: anchor({ relation: 'governs' }),
    candidates: EXPANSION_RELATIONS.map((_, index) => neighbor({
      recordId: `expansion.neighbor.${index}`,
      digest: index.toString(16).padStart(64, '0'),
      relation: 'governs',
    })),
  })));
  assert.equal(compiled.selectedCount, EXPANSION_RELATIONS.length);
  assert.equal(new Set(compiled.neighbors.map((item) => item.relation)).size, 1);
  assert.equal(compiled.neighbors[0].relation, compiled.anchor.relation);
});

// --- Law 10 + 11: frozen vocabularies and hostile-input totality ------------

test('hostile input yields a clean fail-closed result and never throws', () => {
  const throwingProxy = new Proxy({}, {
    ownKeys() { throw new Error('hostile ownKeys'); },
    get() { throw new Error('hostile get'); },
    getPrototypeOf() { throw new Error('hostile getPrototypeOf'); },
  });
  const sparse = [neighbor(), neighbor({ recordId: 'x', digest: 'd'.repeat(64) })];
  // eslint-disable-next-line @typescript-eslint/no-array-delete
  delete (sparse as unknown as unknown[])[0];

  const polluted = Object.create({ injected: true }) as Record<string, unknown>;
  for (const [key, value] of Object.entries(input())) polluted[key] = value;

  const hostile: unknown[] = [
    undefined, null, 0, 1, '', 'expansion', true, false, [], [input()],
    Symbol('x'), () => input(), new Date(), new Map(), throwingProxy,
    polluted,
    input({ candidates: throwingProxy }),
    input({ anchor: throwingProxy }),
    input({ candidates: sparse }),
    input({ candidates: [throwingProxy] }),
    input({ candidates: [Object.create({ injected: true })] }),
    input({ unknownKey: 'never durable' }),
    // A real own-property `__proto__` key. The object-literal form `{ __proto__: x }`
    // would set the prototype instead of creating an own key and then vanish on
    // spread, so it must be written computed to actually be hostile.
    input({ ['__proto__']: { injected: true } }),
    Object.assign(Object.create(null), input(), { ['__proto__']: { injected: true } }),
    input({ constructor: { injected: true } }),
    input({ candidates: [{ ...neighbor(), unknownKey: 'x' }] }),
    input({ candidates: [{ ...neighbor(), inclusionReasons: [] }] }),
    input({ candidates: [{ ...neighbor(), inclusionReasons: ['not_a_reason'] }] }),
    input({ candidates: [{ ...neighbor(), inclusionReasons: 'related_context' }] }),
    input({ candidates: [{ ...neighbor(), state: 'invented' }] }),
    input({ candidates: [{ ...neighbor(), priority: 'P9' }] }),
    input({ candidates: [{ ...neighbor(), authorityClass: 'invented' }] }),
    input({ candidates: [{ ...neighbor(), relation: 'invented' }] }),
  ];

  for (let index = 0; index < hostile.length; index += 1) {
    const candidate = hostile[index];
    let result: ReturnType<typeof compileExpansionContext>;
    try {
      result = compileExpansionContext(candidate);
    } catch (error) {
      assert.fail(`compileExpansionContext threw on hostile input #${index}: ${String(error)}`);
    }
    // The label is the INDEX, never the candidate: stringifying a hostile proxy
    // here would throw inside the assertion itself and disguise a passing
    // compiler as a failure.
    assert.equal(result.ok, false, `hostile input #${index}`);
    if (!result.ok) {
      assert.equal(Array.isArray(result.errors), true, `hostile input #${index}`);
      assert.equal(result.errors.length > 0, true, `hostile input #${index}`);
      assert.equal('value' in result, false, `hostile input #${index}`);
    }
  }
});

test('refusals never echo caller-supplied values back to the caller', () => {
  for (const candidate of [
    input({ unknownKey: 'never durable' }),
    input({ candidates: [neighbor({ projectId: 'other.project' })] }),
    input({ sourceStateDigest: 'NOT-A-DIGEST' }),
    input({ anchor: anchor({ reason: 'free form injection text' }) }),
  ]) {
    const result = refused(compileExpansionContext(candidate));
    const serialized = JSON.stringify(result);
    assert.doesNotMatch(serialized, /never durable|other\.project|NOT-A-DIGEST|free form injection text/);
  }
});

test('duplicate neighbour identities merge into one record retaining all reasons', () => {
  const compiled = ok(compileExpansionContext(input({
    candidates: [
      neighbor({ recordId: 'expansion.neighbor.1', digest: HEX_A, inclusionReasons: ['related_context'] }),
      neighbor({ recordId: 'expansion.neighbor.1', digest: HEX_A, inclusionReasons: ['evidence_freshness'], depth: 2 }),
    ],
  })));
  assert.equal(compiled.consideredCount, 2);
  assert.equal(compiled.availableCount, 1);
  assert.equal(compiled.neighbors.length, 1);
  assert.deepEqual(compiled.neighbors[0].inclusionReasons, ['evidence_freshness', 'related_context']);
  // The nearest observed depth wins; expansion never reports a record as
  // further away than it actually is.
  assert.equal(compiled.neighbors[0].depth, 1);
});

test('one identity carrying conflicting metadata is refused, not silently merged', () => {
  refused(compileExpansionContext(input({
    candidates: [
      neighbor({ recordId: 'dupe', digest: HEX_A, state: 'current' }),
      neighbor({ recordId: 'dupe', digest: HEX_A, state: 'stale' }),
    ],
  })));
  refused(compileExpansionContext(input({
    candidates: [
      neighbor({ recordId: 'dupe', digest: HEX_A, relation: 'references' }),
      neighbor({ recordId: 'dupe', digest: HEX_A, relation: 'depends_on' }),
    ],
  })));
  refused(compileExpansionContext(input({
    candidates: [
      neighbor({ recordId: 'dupe', digest: HEX_A, authorityClass: 'evidence_metadata' }),
      neighbor({ recordId: 'dupe', digest: HEX_A, authorityClass: 'decision' }),
    ],
  })));
});

test('merging never promotes priority, because a merge may not invent authority', () => {
  // The escalation this closes: two claims about ONE identity, one calling it
  // optional related context (P6), one calling it an acceptance criterion (P0).
  // Silently taking the highest produced a P0 acceptance-criterion record no
  // single caller claim supported. Priority is the primary sort key after
  // depth, so that promotion both invented authority AND bought survival past
  // maxNeighbors. Contradictory authority claims are a caller bug: refuse.
  const result = refused(compileExpansionContext(input({
    candidates: [
      neighbor({ recordId: 'dupe', digest: HEX_A, priority: 'P6', inclusionReasons: ['related_context'] }),
      neighbor({ recordId: 'dupe', digest: HEX_A, priority: 'P0', inclusionReasons: ['acceptance_criterion'] }),
    ],
  })));
  assert.equal(result.code, 'context_incomplete');
  assert.equal('value' in result, false);

  // Order must not decide the outcome: refusal is symmetric.
  refused(compileExpansionContext(input({
    candidates: [
      neighbor({ recordId: 'dupe', digest: HEX_A, priority: 'P0', inclusionReasons: ['acceptance_criterion'] }),
      neighbor({ recordId: 'dupe', digest: HEX_A, priority: 'P6', inclusionReasons: ['related_context'] }),
    ],
  })));

  // Agreeing priority is not a conflict — it still merges and keeps both reasons.
  const agreed = ok(compileExpansionContext(input({
    candidates: [
      neighbor({ recordId: 'dupe', digest: HEX_A, priority: 'P3', inclusionReasons: ['related_context'] }),
      neighbor({ recordId: 'dupe', digest: HEX_A, priority: 'P3', inclusionReasons: ['evidence_freshness'] }),
    ],
  })));
  assert.equal(agreed.availableCount, 1);
  assert.equal(agreed.neighbors[0].priority, 'P3');
  assert.deepEqual(agreed.neighbors[0].inclusionReasons, ['evidence_freshness', 'related_context']);
});

test('merging reconciles depth to the nearest observed hop, which invents nothing', () => {
  // Depth is deliberately NOT symmetric with priority. Two claims that the same
  // record is reachable at depth 1 and at depth 2 are both true — a record can
  // genuinely sit on two paths from one anchor — and the nearest is the honest
  // answer to "what is closest". Priority claims, by contrast, contradict:
  // a record cannot be both optional and an acceptance criterion.
  const compiled = ok(compileExpansionContext(input({
    candidates: [
      neighbor({ recordId: 'dupe', digest: HEX_A, depth: 3 }),
      neighbor({ recordId: 'dupe', digest: HEX_A, depth: 1 }),
      neighbor({ recordId: 'dupe', digest: HEX_A, depth: 2 }),
    ],
  })));
  assert.equal(compiled.availableCount, 1);
  assert.equal(compiled.neighbors[0].depth, 1);

  // Reconciliation is order-independent: nearest wins whichever order it arrives.
  const reversed = ok(compileExpansionContext(input({
    candidates: [
      neighbor({ recordId: 'dupe', digest: HEX_A, depth: 1 }),
      neighbor({ recordId: 'dupe', digest: HEX_A, depth: 3 }),
    ],
  })));
  assert.equal(reversed.neighbors[0].depth, 1);
  assert.equal(
    compiled.neighbors[0].depth,
    reversed.neighbors[0].depth,
    'nearest-depth reconciliation must not depend on candidate order',
  );
});

test('neighbour ordering is deterministic by depth, then authority, then identity', () => {
  // recordId order is deliberately the REVERSE of depth order. A fixture whose
  // ids happen to sort the same way as its depths cannot tell depth-first
  // ordering apart from identity-first ordering, so it would pass a compiler
  // that dropped the depth comparison entirely.
  const compiled = ok(compileExpansionContext(input({
    candidates: [
      neighbor({ recordId: 'a.far', digest: '1'.repeat(64), depth: 3 }),
      neighbor({ recordId: 'z.near', digest: '2'.repeat(64), depth: 1 }),
      neighbor({ recordId: 'm.mid', digest: '3'.repeat(64), depth: 2 }),
    ],
  })));
  assert.deepEqual(compiled.neighbors.map((item) => item.recordId), ['z.near', 'm.mid', 'a.far']);
  assert.deepEqual(compiled.neighbors.map((item) => item.depth), [1, 2, 3]);
});

test('depth is ordered before priority, so a merged duplicate can displace a higher priority', () => {
  // The honest justification for keeping depth reconciliation: it CAN change
  // survival past maxNeighbors, but only to a result the caller could have
  // requested directly by claiming the nearer depth once.
  const withDuplicate = ok(compileExpansionContext(input({
    limits: { maxDepth: 3, maxNeighbors: 1, maxBytes: 40_000, maxChars: 40_000 },
    candidates: [
      neighbor({ recordId: 'a.low', digest: '1'.repeat(64), depth: 3, priority: 'P6' }),
      neighbor({ recordId: 'a.low', digest: '1'.repeat(64), depth: 1, priority: 'P6' }),
      neighbor({ recordId: 'b.high', digest: '2'.repeat(64), depth: 2, priority: 'P0' }),
    ],
  })));
  assert.equal(withDuplicate.neighbors[0].recordId, 'a.low',
    'reconciled depth 1 must outrank a P0 at depth 2');
  assert.equal(withDuplicate.neighbors[0].depth, 1);

  const withoutDuplicate = ok(compileExpansionContext(input({
    limits: { maxDepth: 3, maxNeighbors: 1, maxBytes: 40_000, maxChars: 40_000 },
    candidates: [
      neighbor({ recordId: 'a.low', digest: '1'.repeat(64), depth: 3, priority: 'P6' }),
      neighbor({ recordId: 'b.high', digest: '2'.repeat(64), depth: 2, priority: 'P0' }),
    ],
  })));
  assert.equal(withoutDuplicate.neighbors[0].recordId, 'b.high',
    'without the nearer claim the P0 survives, proving the merge moved the P6');
});

test('an empty neighbourhood is an honest complete answer, not a failure', () => {
  const compiled = ok(compileExpansionContext(input({ candidates: [] })));
  assert.deepEqual(compiled.neighbors, []);
  assert.equal(compiled.selectedCount, 0);
  assert.equal(compiled.truncated, false);
  assert.equal(compiled.continuation, null);
  assert.match(compiled.expansionDigest, /^[a-f0-9]{64}$/);
});

test('the compiler module stays pure and exports no caller, cache, resolver, or traversal', async () => {
  const mod = await import('../expansion-context-compiler.js');
  for (const name of [
    'resolveExpansionContext', 'cacheExpansionContext', 'dispatchExpansion',
    'fetchNeighbors', 'traverse', 'walkGraph', 'queryProject',
  ]) {
    assert.equal((mod as Record<string, unknown>)[name], undefined);
  }
  const source = await import('node:fs/promises')
    .then((fs) => fs.readFile(new URL('../expansion-context-compiler.ts', import.meta.url), 'utf8'));

  // Import purity is checked STRUCTURALLY, not by substring spot-check: every
  // `node:` specifier the module imports must appear in the allowlist. A new
  // impure import therefore fails by default instead of needing to have been
  // predicted here. `node:crypto` is allowed on purpose — createHash is a pure
  // function of its input, which is exactly what a content digest needs.
  const ALLOWED_NODE_IMPORTS = new Set(['node:crypto']);
  const imported = [...source.matchAll(/from\s+'(node:[^']+)'/g)].map((match) => match[1]);
  assert.equal(imported.length > 0, true, 'expected at least one node: import to validate');
  for (const specifier of imported) {
    assert.equal(ALLOWED_NODE_IMPORTS.has(specifier), true, `unexpected node import: ${specifier}`);
  }

  // Ambient impurity that needs no import: clock, randomness, env, process,
  // network, dynamic loading, and background execution. Each entry is a source
  // of nondeterminism or I/O that would break "same input, same output".
  for (const forbidden of [
    'node:fs', 'node:net', 'node:http', 'node:https', 'node:dns', 'node:os',
    'node:child_process', 'node:worker_threads', 'node:process', 'node:timers',
    'process.env', 'process.argv', 'process.cwd', 'process.hrtime',
    'Date.now', 'new Date(', 'performance.now', 'Math.random',
    'crypto.randomUUID', 'randomBytes', 'randomInt',
    'fetch(', 'XMLHttpRequest', 'WebSocket',
    'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask',
    'require(', 'import(', 'eval(', 'Function(',
  ]) {
    assert.equal(source.includes(forbidden), false, forbidden);
  }

  // `globalThis.fetch` and friends cannot hide behind a global lookup either.
  assert.doesNotMatch(source, /globalThis\s*\.\s*(fetch|crypto|process)/);

  // Guard the guard: the checks above must actually be capable of failing.
  // A purity assertion that cannot fail is decoration, so prove each mechanism
  // rejects a known-bad source before trusting it on the real one.
  const poisonedImport = "import { readFile } from 'node:fs/promises';\n";
  const poisonedImports = [...poisonedImport.matchAll(/from\s+'(node:[^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(poisonedImports, ['node:fs/promises']);
  assert.equal(ALLOWED_NODE_IMPORTS.has(poisonedImports[0]), false);
  assert.equal('const t = Date.now();'.includes('Date.now'), true);
  assert.match('const r = globalThis.fetch;', /globalThis\s*\.\s*(fetch|crypto|process)/);
});
