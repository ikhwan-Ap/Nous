/**
 * K4 bounded knowledge overview — logic suite.
 *
 * Proves the pure projection that turns already-resolved K4 truth answers into
 * a bounded orientation overview: authoritative answered items carried as
 * identity/provenance metadata only, every degraded outcome collapsed to
 * grouped counts and an attention state, explicit item and byte caps with
 * declared truncation, and no raw body, statement, prompt, source text, or path
 * anywhere in the surface.
 *
 * No database, no clock, no worker, no route. The inputs are `TruthAnswer`
 * values built by hand — the same shape `resolveProjectTruth` returns — so this
 * suite exercises the projection law and nothing else.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  K4_KNOWLEDGE_OVERVIEW_CONTRACT,
  OVERVIEW_ITEM_MAX,
  OVERVIEW_MAX_BYTES,
  OVERVIEW_ATTENTION_STATES,
  OVERVIEW_TRUNCATION_REASONS,
  OVERVIEW_ANSWER_MAX,
  KNOWLEDGE_OVERVIEW_KEYS,
  OVERVIEW_ITEM_KEYS,
  OVERVIEW_DEGRADED_GROUP_KEYS,
  buildKnowledgeOverview,
  overviewAttentionForOutcome,
  type KnowledgeOverview,
  type OverviewAttentionState,
} from '../knowledge-overview.js';
import { TRUTH_OUTCOMES, type TruthAnswer, type TruthOutcome } from '../truth-resolution.js';
import { NEXT_ACTIONS, type NextAction, type UsableState } from '../freshness.js';
import { KNOWLEDGE_KINDS, type KnowledgeKind } from '../contracts.js';

const PROJECT_ID = '11111111-2222-3333-4444-555555555555';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

let seq = 0;

/** A `TruthAnswer` in the exact shape `resolveProjectTruth` returns. */
function answer(overrides: {
  outcome?: TruthOutcome;
  localKey?: string;
  knowledgeKind?: KnowledgeKind;
  assertionClass?: 'explicit_fact' | 'inference' | 'unknown';
  governingDecisionId?: string | null;
  contextId?: string;
  freshnessState?: UsableState | null;
  nextAction?: NextAction;
  versionNo?: number;
  projectId?: string;
  target?: TruthAnswer['target'];
  provenance?: TruthAnswer['provenance'];
  refusal?: TruthAnswer['refusal'];
} = {}): TruthAnswer {
  const outcome = overrides.outcome ?? 'answered';
  const n = ++seq;
  const key = overrides.localKey ?? `record-${n}`;
  const projectId = overrides.projectId ?? PROJECT_ID;
  const target = overrides.target !== undefined ? overrides.target : {
    projectId,
    knowledgeId: `know_${String(n).padStart(32, '0')}`,
    contextId: overrides.contextId ?? 'procurement',
    knowledgeKind: overrides.knowledgeKind ?? 'glossary_term',
    normalizedLocalKey: key,
    displayLabel: key,
    normalizedStatement: `the project states ${key}`,
    assertionClass: overrides.assertionClass ?? 'explicit_fact',
  };
  const provenance = overrides.provenance !== undefined ? overrides.provenance : {
    publicationId: `kpub_${String(n).padStart(32, '0')}`,
    versionNo: overrides.versionNo ?? 3,
    tier: 'B' as const,
    reviewerId: 'reviewer-1',
    reviewerClearance: 'user' as const,
    durableAuthority: true,
    governingDecisionId: overrides.governingDecisionId ?? null,
    batchId: 'batch-1',
    statementDigest: 'a'.repeat(64),
    sourceDigest: 'b'.repeat(64),
    unpublishedVersionsAhead: 0,
    conflictRelationsDeclared: 0,
  };
  return {
    contractVersion: 'knowledge_truth_resolution/v1',
    outcome,
    target,
    provenance,
    freshnessState: overrides.freshnessState !== undefined
      ? overrides.freshnessState
      : (outcome === 'answered' ? 'current' : 'stale'),
    resolverReason: 'publication_authority_active',
    nextAction: overrides.nextAction ?? (outcome === 'answered' ? 'none' : 'schedule_review'),
    blocksAcceptance: outcome !== 'answered',
    refusal: overrides.refusal ?? null,
  };
}

function build(answers: readonly TruthAnswer[], projectId = PROJECT_ID) {
  return buildKnowledgeOverview({ projectId, answers });
}

function okOverview(answers: readonly TruthAnswer[], projectId = PROJECT_ID): KnowledgeOverview {
  const result = build(answers, projectId);
  assert.ok(result.ok, `expected an overview, got ${JSON.stringify((result as any).errors)}`);
  return result.value;
}

// ---------------------------------------------------------------------------
// Contract surface
// ---------------------------------------------------------------------------

test('the contract version and ceilings are frozen constants', () => {
  assert.equal(K4_KNOWLEDGE_OVERVIEW_CONTRACT, 'knowledge_overview/v2');
  assert.ok(Number.isSafeInteger(OVERVIEW_ITEM_MAX) && OVERVIEW_ITEM_MAX > 0);
  assert.ok(Number.isSafeInteger(OVERVIEW_MAX_BYTES) && OVERVIEW_MAX_BYTES > 0);
});

test('the serialized overview surface is exactly the frozen key list', () => {
  const overview = okOverview([answer()]);
  assert.deepEqual(Object.keys(overview).sort(), [...KNOWLEDGE_OVERVIEW_KEYS].sort());
  for (const key of KNOWLEDGE_OVERVIEW_KEYS) {
    assert.ok(Object.hasOwn(overview, key), `missing overview key ${key}`);
  }
});

test('an overview item carries exactly the frozen metadata keys', () => {
  const overview = okOverview([answer()]);
  assert.equal(overview.items.length, 1);
  assert.deepEqual(Object.keys(overview.items[0]!).sort(), [...OVERVIEW_ITEM_KEYS].sort());
});

test('a degraded group carries exactly the frozen count keys', () => {
  const overview = okOverview([answer({ outcome: 'drift' })]);
  assert.equal(overview.degraded.length, 1);
  assert.deepEqual(Object.keys(overview.degraded[0]!).sort(), [...OVERVIEW_DEGRADED_GROUP_KEYS].sort());
});

// ---------------------------------------------------------------------------
// Authoritative items only
// ---------------------------------------------------------------------------

test('only answered outcomes become items; every other outcome is grouped', () => {
  const answers = TRUTH_OUTCOMES.map((outcome) => answer({ outcome }));
  const overview = okOverview(answers);
  assert.equal(overview.items.length, 1);
  assert.equal(overview.items[0]!.outcome, 'answered');
  assert.equal(overview.degraded.reduce((n, g) => n + g.count, 0), TRUTH_OUTCOMES.length - 1);
});

test('an answered outcome that is not durably current is refused entry as an item', () => {
  // `answered` is only reachable from K3 `current`. A hand-built answer that
  // claims `answered` with a degraded freshness state is a broken upstream and
  // must not be promoted into authoritative metadata.
  const overview = okOverview([answer({ outcome: 'answered', freshnessState: 'stale' })]);
  assert.equal(overview.items.length, 0);
  assert.equal(overview.degraded.reduce((n, g) => n + g.count, 0), 1);
});

test('an answered outcome missing its target or provenance never becomes an item', () => {
  for (const broken of [
    answer({ outcome: 'answered', target: null }),
    answer({ outcome: 'answered', provenance: null }),
  ]) {
    const overview = okOverview([broken]);
    assert.equal(overview.items.length, 0, 'a record without identity became an item');
    assert.equal(overview.attention !== 'none', true);
  }
});

test('an item carries identity, provenance, and exact-publication authority but no statement', () => {
  const overview = okOverview([answer({ localKey: 'purchase order' })]);
  const item = overview.items[0]!;
  assert.equal(item.normalizedLocalKey, 'purchase order');
  assert.equal(item.knowledgeKind, 'glossary_term');
  assert.equal(item.versionNo, 3);
  assert.equal(item.statementDigest, 'a'.repeat(64));
  assert.equal(item.authorityClass, 'descriptive_knowledge');
  assert.equal((item as Record<string, unknown>).normalizedStatement, undefined);
  assert.equal((item as Record<string, unknown>).displayLabel, undefined);
});

test('only ungoverned explicit facts emit descriptive authority', () => {
  const descriptive = okOverview([answer({ governingDecisionId: null })]);
  assert.equal(descriptive.items[0]!.authorityClass, 'descriptive_knowledge');

  for (const [assertionClass, governingDecisionId] of [
    ['explicit_fact', 'dec-1'],
    ['inference', null],
    ['inference', 'dec-1'],
    ['unknown', null],
    ['unknown', 'dec-1'],
  ] as const) {
    const overview = okOverview([answer({ assertionClass, governingDecisionId })]);
    assert.equal(overview.items.length, 0);
    assert.equal(overview.degradedCount, 1);
  }
});

test('blocksAcceptance is preserved from the answer, never recomputed', () => {
  const overview = okOverview([answer()]);
  assert.equal(overview.items[0]!.blocksAcceptance, false);
});

// ---------------------------------------------------------------------------
// Degraded outcomes are counts and attention only
// ---------------------------------------------------------------------------

test('degraded groups expose counts and never per-record identity', () => {
  const overview = okOverview([
    answer({ outcome: 'drift', localKey: 'alpha' }),
    answer({ outcome: 'drift', localKey: 'beta' }),
  ]);
  const group = overview.degraded.find((g) => g.outcome === 'drift');
  assert.ok(group);
  assert.equal(group.count, 2);
  const serialized = JSON.stringify(overview);
  assert.ok(!serialized.includes('alpha'), 'a degraded record key leaked');
  assert.ok(!serialized.includes('beta'), 'a degraded record key leaked');
});

test('degraded groups aggregate by outcome and next action', () => {
  const overview = okOverview([
    answer({ outcome: 'unknown', nextAction: 'schedule_review' }),
    answer({ outcome: 'unknown', nextAction: 'schedule_review' }),
    answer({ outcome: 'unknown', nextAction: 'review_revocation' }),
  ]);
  const groups = overview.degraded.filter((g) => g.outcome === 'unknown');
  assert.equal(groups.length, 2);
  assert.equal(groups.reduce((n, g) => n + g.count, 0), 3);
});

test('every next action in a group belongs to the K3 closed vocabulary', () => {
  const overview = okOverview(TRUTH_OUTCOMES.map((outcome) => answer({ outcome })));
  for (const group of overview.degraded) {
    assert.ok((NEXT_ACTIONS as readonly string[]).includes(group.nextAction), group.nextAction);
  }
});

// ---------------------------------------------------------------------------
// Attention state
// ---------------------------------------------------------------------------

test('attention is a member of the closed vocabulary and is none when all answered', () => {
  const overview = okOverview([answer(), answer()]);
  assert.ok((OVERVIEW_ATTENTION_STATES as readonly string[]).includes(overview.attention));
  assert.equal(overview.attention, 'none');
});

test('attention escalates to the worst outcome present, never better', () => {
  const conflict = okOverview([answer(), answer({ outcome: 'conflict' })]);
  assert.equal(conflict.attention, overviewAttentionForOutcome('conflict'));

  const mixed = okOverview([
    answer({ outcome: 'qualified' }),
    answer({ outcome: 'conflict' }),
    answer({ outcome: 'unknown' }),
  ]);
  assert.equal(mixed.attention, overviewAttentionForOutcome('conflict'));
});

test('every outcome maps to an attention state and answered alone is none', () => {
  for (const outcome of TRUTH_OUTCOMES) {
    const state = overviewAttentionForOutcome(outcome);
    assert.ok((OVERVIEW_ATTENTION_STATES as readonly string[]).includes(state), outcome);
    if (outcome !== 'answered') assert.notEqual(state, 'none', `${outcome} must draw attention`);
  }
  assert.equal(overviewAttentionForOutcome('answered'), 'none');
});

test('an off-vocabulary outcome falls back to attention rather than none', () => {
  const state = overviewAttentionForOutcome('constructor' as OverviewAttentionState as never);
  assert.ok((OVERVIEW_ATTENTION_STATES as readonly string[]).includes(state));
  assert.notEqual(state, 'none');
});

// ---------------------------------------------------------------------------
// Deterministic ordering
// ---------------------------------------------------------------------------

test('items are ordered deterministically regardless of input order', () => {
  const a = answer({ localKey: 'zulu', knowledgeKind: 'entity', contextId: 'ctx-b' });
  const b = answer({ localKey: 'alpha', knowledgeKind: 'entity', contextId: 'ctx-a' });
  const c = answer({ localKey: 'mike', knowledgeKind: 'glossary_term', contextId: 'ctx-a' });

  const forward = okOverview([a, b, c]).items.map((i) => i.knowledgeId);
  const reverse = okOverview([c, b, a]).items.map((i) => i.knowledgeId);
  assert.deepEqual(forward, reverse);
  assert.equal(new Set(forward).size, 3);
});

test('degraded groups are ordered deterministically regardless of input order', () => {
  const set = [
    answer({ outcome: 'unknown' }),
    answer({ outcome: 'conflict' }),
    answer({ outcome: 'drift' }),
    answer({ outcome: 'qualified' }),
  ];
  const forward = okOverview(set).degraded.map((g) => `${g.outcome}|${g.nextAction}`);
  const reverse = okOverview([...set].reverse()).degraded.map((g) => `${g.outcome}|${g.nextAction}`);
  assert.deepEqual(forward, reverse);
});

test('the same input produces a byte-identical projection', () => {
  const answers = [answer({ localKey: 'one' }), answer({ outcome: 'drift' }), answer({ localKey: 'two' })];
  assert.equal(JSON.stringify(okOverview(answers)), JSON.stringify(okOverview(answers)));
});

// ---------------------------------------------------------------------------
// Caps and truncation
// ---------------------------------------------------------------------------

test('32 realistic v2 items reach the declared item ceiling before truncation', () => {
  const answers = Array.from({ length: OVERVIEW_ITEM_MAX + 5 }, (_, i) =>
    answer({
      contextId: 'ordering-domain',
      knowledgeKind: 'glossary_term',
      localKey: `candidate ${String(i).padStart(3, '0')}`,
    }));
  const overview = okOverview(answers);
  assert.equal(overview.items.length, OVERVIEW_ITEM_MAX);
  assert.equal(overview.truncated, true);
  assert.equal(overview.truncationReason, 'item_cap');
  assert.ok(Buffer.byteLength(JSON.stringify(overview), 'utf8') <= OVERVIEW_MAX_BYTES);
  assert.equal(overview.consideredCount, OVERVIEW_ITEM_MAX + 5);
});

test('an untruncated overview declares no truncation reason', () => {
  const overview = okOverview([answer(), answer()]);
  assert.equal(overview.truncated, false);
  assert.equal(overview.truncationReason, null);
});

test('the serialized projection never exceeds the byte ceiling', () => {
  const long = 'k'.repeat(900);
  const answers = Array.from({ length: OVERVIEW_ITEM_MAX + 20 }, (_, i) =>
    answer({ localKey: `${long}-${String(i).padStart(4, '0')}` }));
  const overview = okOverview(answers);
  assert.ok(
    Buffer.byteLength(JSON.stringify(overview), 'utf8') <= OVERVIEW_MAX_BYTES,
    'the projection exceeded its byte ceiling',
  );
  assert.equal(overview.truncated, true);
});

test('dropping items for bytes still reports the full considered count', () => {
  const long = 'k'.repeat(900);
  const answers = Array.from({ length: 40 }, (_, i) =>
    answer({ localKey: `${long}-${String(i).padStart(4, '0')}` }));
  const overview = okOverview(answers);
  assert.equal(overview.consideredCount, 40);
  assert.ok(overview.items.length < 40);
});

test('degraded counts survive item truncation', () => {
  const answers = [
    ...Array.from({ length: OVERVIEW_ITEM_MAX + 3 }, (_, i) => answer({ localKey: `k${i}` })),
    answer({ outcome: 'conflict' }),
  ];
  const overview = okOverview(answers);
  assert.equal(overview.degraded.reduce((n, g) => n + g.count, 0), 1);
  assert.equal(overview.attention, overviewAttentionForOutcome('conflict'));
});

test('an over-large answer batch is refused rather than silently scanned', () => {
  const answers = Array.from({ length: 100_000 }, () => answer());
  const result = build(answers);
  assert.equal(result.ok, false);
});

/**
 * The bounded-work boundary, not merely the bounded-output one.
 *
 * `Array.isArray` returns TRUE for a Proxy whose target is an array, and a
 * `get` trap may return a different `length` on each read. A cap that reads
 * `.length` once to validate and then lets `for...of` re-read it as a loop
 * bound is therefore not a bound at all: the first read passes the check and
 * the second admits an unbounded scan. These tests pin the invariant that the
 * work performed is bounded by what was VALIDATED, not by what the input
 * claims at iteration time.
 */
test('a length-lying Proxy cannot induce work beyond the validated cap', () => {
  const HUGE = 50_000;
  const filler = answer({ outcome: 'drift' });
  const backing = new Array(HUGE).fill(filler);
  let lengthReads = 0;
  let indexReads = 0;
  const lying = new Proxy(backing, {
    get(target, key, receiver) {
      if (key === 'length') {
        lengthReads += 1;
        // Small on the first read (passes the cap), huge on every read after.
        return lengthReads === 1 ? 1 : HUGE;
      }
      if (typeof key === 'string' && /^\d+$/.test(key)) indexReads += 1;
      return Reflect.get(target, key, receiver);
    },
  });

  // Precondition: the hostile value still looks like an array to a naive check.
  assert.equal(Array.isArray(lying), true);

  const result = buildKnowledgeOverview({ projectId: PROJECT_ID, answers: lying as never });

  assert.ok(
    indexReads <= OVERVIEW_ANSWER_MAX,
    `scanned ${indexReads} elements, exceeding the ${OVERVIEW_ANSWER_MAX} cap`,
  );
  if (result.ok) {
    assert.ok(result.value.consideredCount <= OVERVIEW_ANSWER_MAX);
    assert.ok(result.value.degradedCount <= OVERVIEW_ANSWER_MAX);
  }
});

test('an accessor length can never be forged past the descriptor snapshot', () => {
  // A real Array's `length` is non-configurable, which is exactly what makes
  // the descriptor snapshot trustworthy. Two consequences, both asserted:
  //
  //   1. It cannot be redefined as an accessor at all.
  //   2. A Proxy claiming an accessor descriptor for it violates a Proxy
  //      invariant, so the ENGINE throws before the value can be believed.
  //
  // Either way the lie is unrepresentable. The module never sees a forged
  // accessor length, and the guard that rejects one is defence in depth.
  const real: unknown[] = [];
  assert.throws(() => Object.defineProperty(real, 'length', { get: () => 1 }));

  const lying = new Proxy([answer()], {
    getOwnPropertyDescriptor(target, key) {
      if (key === 'length') return { get: () => 1, configurable: true, enumerable: false };
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  });
  // Fails closed: either the module refuses it, or the engine refuses the trap.
  let refused = false;
  try {
    refused = build(lying as never).ok === false;
  } catch {
    refused = true;
  }
  assert.equal(refused, true);
});

test('a length that grows mid-scan cannot enlarge the collected count', () => {
  // Mutation during iteration: the descriptor snapshot is taken once, so a
  // length that grows while elements are being read must not extend the loop.
  const backing = [answer({ outcome: 'drift' }), answer({ outcome: 'drift' })];
  let reads = 0;
  const growing = new Proxy(backing, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) {
        reads += 1;
        if (reads === 1) backing.push(answer({ outcome: 'conflict' }), answer({ outcome: 'conflict' }));
      }
      return Reflect.get(target, key, receiver);
    },
  });
  const result = buildKnowledgeOverview({ projectId: PROJECT_ID, answers: growing as never });
  if (result.ok) {
    assert.equal(result.value.consideredCount, 2, 'a growing length extended the scan');
    assert.equal(result.value.degradedCount, 2);
  }
});

test('a subclassed array is refused rather than trusted', () => {
  class Sneaky extends Array {}
  const sneaky = Sneaky.from([answer()]);
  assert.equal(Array.isArray(sneaky), true);
  assert.equal(build(sneaky as never).ok, false);
});

test('an array with a custom iterator is refused', () => {
  const hostile: unknown[] = [answer()];
  Object.defineProperty(hostile, Symbol.iterator, {
    value: function* () { for (let i = 0; i < 50_000; i += 1) yield answer({ outcome: 'drift' }); },
  });
  assert.equal(build(hostile as never).ok, false);
});

test('a sparse array with holes is refused rather than read as undefined', () => {
  const holed = new Array(3);
  holed[0] = answer();
  assert.equal(build(holed as never).ok, false);
});

// ---------------------------------------------------------------------------
// Raw-field and identity guards
// ---------------------------------------------------------------------------

test('no statement, label, prompt, or source text reaches the projection', () => {
  const overview = okOverview([
    answer({ localKey: 'invoice' }),
    answer({ outcome: 'drift', localKey: 'ledger' }),
  ]);
  const serialized = JSON.stringify(overview);
  assert.ok(!serialized.includes('the project states'), 'a normalized statement leaked');
  assert.ok(!/normalizedStatement|displayLabel|statement"\s*:/.test(serialized));
});

test('a forbidden path or secret in a local key keeps that record out of items', () => {
  for (const hostile of ['C:\\Users\\me\\secret.txt', '/home/me/.env', 'api_key: sk-abcdefgh']) {
    const overview = okOverview([answer({ localKey: hostile })]);
    assert.equal(overview.items.length, 0, `admitted a forbidden key: ${hostile}`);
    assert.ok(!JSON.stringify(overview).includes(hostile), 'a forbidden value leaked');
  }
});

test('an answer from a different project is excluded from the overview', () => {
  const foreign = answer({ projectId: '99999999-8888-7777-6666-555555555555' });
  const overview = okOverview([answer(), foreign]);
  assert.equal(overview.items.length, 1);
  assert.equal(overview.items[0]!.projectId, PROJECT_ID);
  assert.equal(overview.projectId, PROJECT_ID);
});

test('every item knowledge kind is a member of the closed K3 vocabulary', () => {
  const overview = okOverview(KNOWLEDGE_KINDS.map((kind) => answer({ knowledgeKind: kind })));
  for (const item of overview.items) {
    assert.ok((KNOWLEDGE_KINDS as readonly string[]).includes(item.knowledgeKind));
  }
});

// ---------------------------------------------------------------------------
// Hostile and prototype-shaped input
// ---------------------------------------------------------------------------

test('a malformed request is refused rather than throwing', () => {
  for (const input of [null, undefined, 42, 'overview', [], { projectId: PROJECT_ID }]) {
    const result = buildKnowledgeOverview(input as never);
    assert.equal(result.ok, false, `admitted ${JSON.stringify(input)}`);
  }
});

test('a non-uuid project identity is refused', () => {
  assert.equal(build([answer()], 'not-a-uuid').ok, false);
});

test('prototype-shaped keys never become items or groups', () => {
  const hostile = [
    answer({ localKey: '__proto__' }),
    answer({ localKey: 'constructor' }),
    answer({ localKey: 'toString' }),
    answer({ outcome: 'constructor' as TruthOutcome }),
    answer({ outcome: '__proto__' as TruthOutcome }),
  ];
  const overview = okOverview(hostile);
  for (const group of overview.degraded) {
    assert.ok((TRUTH_OUTCOMES as readonly string[]).includes(group.outcome), group.outcome);
  }
  assert.notEqual(overview.attention, 'none');
  assert.equal(Object.getPrototypeOf(overview.degraded), Array.prototype);
});

test('a prototype-polluted answer object cannot inject an item', () => {
  const polluted = Object.create({ outcome: 'answered', target: {}, provenance: {} }) as TruthAnswer;
  const overview = okOverview([polluted]);
  assert.equal(overview.items.length, 0);
});

test('an answer whose getter throws fails closed rather than propagating', () => {
  const hostile: Record<string, unknown> = { ...answer() };
  Object.defineProperty(hostile, 'outcome', {
    enumerable: true,
    get() { throw new Error('getter boom'); },
  });
  const result = build([hostile as TruthAnswer]);
  if (result.ok) {
    assert.equal(result.value.items.length, 0);
  }
});

test('non-object entries in the answer list are skipped, not thrown on', () => {
  const overview = okOverview([answer(), null as never, 7 as never, 'x' as never]);
  assert.equal(overview.items.length, 1);
});

// ---------------------------------------------------------------------------
// Boundaries — no second authority, no runtime coupling
// ---------------------------------------------------------------------------

const SOURCE = readFileSync(
  fileURLToPath(new URL('../knowledge-overview.ts', import.meta.url)),
  'utf8',
);

/**
 * The source with comments removed.
 *
 * The authority-ladder guard is about what the module DOES, not what it
 * documents. The module's prose legitimately says an overview "is not a PASS
 * and closes no obligation" — asserting against that sentence would forbid
 * explaining the boundary, which is the opposite of the intent. Stripping
 * comments makes the guard test the executable surface, where a `PASS` token or
 * a competing verdict name would be a real second ladder.
 */
const CODE = SOURCE.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

test('the module holds no SQL, no client, and no write path', () => {
  assert.ok(!/\b(INSERT|UPDATE|DELETE|SELECT|CREATE|ALTER|DROP)\b/i.test(CODE));
  assert.ok(!/client\.query|pg\b|Pool\b/.test(CODE));
});

test('the module reads no clock, no randomness, and no filesystem', () => {
  assert.ok(!/Date\.now|new Date\(|Math\.random|process\.hrtime/.test(CODE));
  assert.ok(!/node:fs|readFileSync|node:child_process/.test(CODE));
});

test('the module declares no worker lane, route, schema, or activation', () => {
  assert.ok(!/lifecycle-worker|registerRoute|app\.(get|post)|CREATE TABLE|migration/i.test(CODE));
  assert.ok(!/default-on|activate\(/i.test(CODE));
});

test('the module introduces no second authority ladder', () => {
  // Severity is K3's. This projection may reuse the K4 outcome vocabulary, but
  // must not define its own competing PASS ladder in executable code.
  assert.ok(!/\bPASS\b|usableVerdict|answer-guard|answerGuard/.test(CODE));
  // It also must not re-derive a usable state of its own: the only verdicts it
  // holds are the K4 outcome and the four display-only attention words.
  assert.ok(!/USABLE_STATES|computeKnowledgeFreshness|resolveCurrentKnowledge/.test(CODE));
});

test('the module is a pure projection over supplied records', () => {
  assert.ok(!/\bawait\b|async function|Promise\./.test(CODE));
});

/**
 * The module source is plain text with no control characters.
 *
 * A literal NUL byte once reached this file inside the degraded-group key
 * delimiter. It compiled and every behavioural test passed, because a NUL is a
 * perfectly good string separator at runtime — but `git` and `grep` both
 * classify a file containing one as BINARY, so the module stopped appearing in
 * source scans and read as absent to tooling that lists tracked text.
 *
 * The behaviour suite cannot catch this: the bug is invisible to the program and
 * visible only to the tools that inspect it. This guard asserts the property
 * directly, on raw bytes, before any decoding normalizes it away.
 */
test('the module source contains no NUL or stray control characters', () => {
  const bytes = readFileSync(fileURLToPath(new URL('../knowledge-overview.ts', import.meta.url)));
  assert.equal(bytes.includes(0x00), false, 'a NUL byte would make git and grep treat the module as binary');
  const stray = [...bytes].filter((b) => b < 0x09 || (b > 0x0d && b < 0x20));
  assert.deepEqual(stray, [], 'stray control characters in module source');
});

test('the degraded group key delimiter cannot collide across vocabularies', () => {
  // The grouping key joins an outcome and a next action. Both are closed
  // lowercase/underscore vocabularies, so any delimiter outside that charset is
  // unambiguous — but only if no member could ever contain it.
  for (const outcome of TRUTH_OUTCOMES) assert.match(outcome, /^[a-z_]+$/);
  for (const action of NEXT_ACTIONS) assert.match(action, /^[a-z_]+$/);
});
