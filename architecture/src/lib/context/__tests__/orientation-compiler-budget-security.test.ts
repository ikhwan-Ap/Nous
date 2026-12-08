/**
 * K5 — deterministic orientation compiler, logic suite.
 *
 * Proves the pure core of the K5 compiler at its FIRST closed purpose:
 * `orientation`. The two remaining spec purposes are deliberately not
 * reachable — the vocabulary admits one member, so a caller asking for a
 * surface that does not exist is refused rather than served a substitute.
 *
 * What this suite pins:
 *
 *   - the closed purpose, priority, authority-class, inclusion-reason, and
 *     failure vocabularies, asserted BOTH ways so a silent addition fails here;
 *   - deterministic canonical ordering (priority → authority class → record id
 *     → version) that does not depend on caller input order;
 *   - a SHA-256 compiled digest over a closed field list that carries no token
 *     backend, so a host tokenizer change can never move a compiled identity;
 *   - byte-budget selection that drops optional P6→P3 before any mandatory
 *     P0→P2 record;
 *   - mandatory overflow returning `context_overflow` with NO partial success;
 *   - malformed, missing, foreign, unknown-key, and out-of-bounds input
 *     returning `context_incomplete`;
 *   - identity dedupe that retains every stable unique inclusion reason and
 *     preserves the authority class verbatim.
 *
 * No database, no clock, no worker, no route, no host call. Every input is
 * built by hand, so this exercises the compilation law and nothing else.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ORIENTATION_COMPILER_CONTRACT,
  ORIENTATION_COMPILER_VERSION,
  ORIENTATION_RENDERER_VERSION,
  ORIENTATION_PURPOSE,
  ORIENTATION_PURPOSES,
  ORIENTATION_PRIORITIES,
  ORIENTATION_MANDATORY_PRIORITIES,
  ORIENTATION_OPTIONAL_DROP_ORDER,
  ORIENTATION_AUTHORITY_CLASSES,
  ORIENTATION_INCLUSION_REASONS,
  ORIENTATION_FAILURE_CODES,
  ORIENTATION_DIGEST_FIELDS,
  ORIENTATION_INPUT_KEYS,
  ORIENTATION_RECORD_KEYS,
  ORIENTATION_LIMITS_KEYS,
  COMPILED_ORIENTATION_KEYS,
  ORIENTATION_RECORD_MAX,
  ORIENTATION_REASON_MAX,
  ORIENTATION_MIN_MAX_BYTES,
  ORIENTATION_MAX_BYTES_CEILING,
  ORIENTATION_DEFAULT_MAX_BYTES,
  compileOrientation,
  type CompiledOrientation,
  type OrientationAuthorityClass,
  type OrientationCompileInput,
  type OrientationCompileResult,
  type OrientationInclusionReason,
  type OrientationPriority,
  type OrientationRecordInput,
} from '../orientation-compiler.js';
import {
  PROJECT_ID,
  OTHER_PROJECT_ID,
  SOURCE_STATE,
  nextDigest,
  rec,
  input,
  ok,
  failure,
  incomplete,
  canonicalReasons,
  compileWithReasons,
} from './orientation-compiler.fixtures.js';

test('a single reference emits reasons in canonical order, not caller order', () => {
  const forward = compileWithReasons(['active_task', 'blocker']);
  const reverse = compileWithReasons(['blocker', 'active_task']);

  const expected = canonicalReasons(['active_task', 'blocker']);
  assert.deepEqual([...forward.records[0]!.inclusionReasons], expected);
  assert.deepEqual([...reverse.records[0]!.inclusionReasons], expected);
  // The whole point: permuting the caller's list changes nothing observable.
  assert.deepEqual(reverse.records, forward.records);
  assert.equal(reverse.digest, forward.digest);
});

test('a single reference collapses duplicate reasons', () => {
  const value = compileWithReasons(['active_task', 'blocker', 'active_task', 'blocker']);
  const reasons = [...value.records[0]!.inclusionReasons];
  assert.equal(new Set(reasons).size, reasons.length, 'reasons must be unique');
  assert.deepEqual(reasons, canonicalReasons(['active_task', 'blocker']));
  // A duplicated list and a clean list are the same record.
  assert.equal(value.digest, compileWithReasons(['active_task', 'blocker']).digest);
});

test('every permutation of one reason set yields one identical body and digest', () => {
  // Three reasons drawn from distant points in the vocabulary, so a
  // declaration-order sort is distinguishable from any incidental ordering.
  const set: OrientationInclusionReason[] = ['related_context', 'blocker', 'exact_knowledge'];
  const permutations: OrientationInclusionReason[][] = [
    ['related_context', 'blocker', 'exact_knowledge'],
    ['related_context', 'exact_knowledge', 'blocker'],
    ['blocker', 'related_context', 'exact_knowledge'],
    ['blocker', 'exact_knowledge', 'related_context'],
    ['exact_knowledge', 'related_context', 'blocker'],
    ['exact_knowledge', 'blocker', 'related_context'],
  ];
  const expected = canonicalReasons(set);
  const digests = new Set<string>();
  for (const permutation of permutations) {
    const value = compileWithReasons(permutation);
    assert.deepEqual(
      [...value.records[0]!.inclusionReasons],
      expected,
      `permutation ${permutation.join(',')} was not canonicalized`,
    );
    digests.add(value.digest);
  }
  assert.equal(digests.size, 1, 'all permutations must share one compiled identity');
});

test('the single-reference and merged paths agree on the same reason set', () => {
  // One record listing both reasons, versus two references each listing one.
  // These describe the same record and must be byte-identical.
  const digest = '2b'.repeat(32);
  const single = ok(compileOrientation(input({
    records: [rec({ recordId: 'plan_active', priority: 'P0', digest, inclusionReasons: ['blocker', 'active_task'] })],
  })));
  const mergedPair = ok(compileOrientation(input({
    records: [
      rec({ recordId: 'plan_active', priority: 'P0', digest, inclusionReasons: ['blocker'] }),
      rec({ recordId: 'plan_active', priority: 'P0', digest, inclusionReasons: ['active_task'] }),
    ],
  })));
  assert.deepEqual(
    [...mergedPair.records[0]!.inclusionReasons],
    [...single.records[0]!.inclusionReasons],
    'one law must govern both paths',
  );
  assert.deepEqual(mergedPair.records, single.records);
  assert.equal(mergedPair.digest, single.digest);
});

test('one identity referenced twice emits one record carrying both reasons', () => {
  const digest = nextDigest();
  const value = ok(compileOrientation(input({
    records: [
      rec({ recordId: 'plan_active', priority: 'P0', digest, inclusionReasons: ['active_task'] }),
      rec({ recordId: 'plan_active', priority: 'P0', digest, inclusionReasons: ['acceptance_criterion'] }),
    ],
  })));
  assert.equal(value.records.length, 1);
  assert.equal(value.uniqueCount, 1);
  assert.equal(value.consideredCount, 2);
  assert.deepEqual([...value.records[0]!.inclusionReasons], ['active_task', 'acceptance_criterion']);
});

test('repeated inclusion reasons collapse to one stable unique list', () => {
  const digest = nextDigest();
  const value = ok(compileOrientation(input({
    records: [
      rec({ recordId: 'plan_active', priority: 'P0', digest, inclusionReasons: ['blocker', 'active_task', 'blocker'] }),
      rec({ recordId: 'plan_active', priority: 'P0', digest, inclusionReasons: ['active_task', 'stop_condition'] }),
    ],
  })));
  const reasons = [...value.records[0]!.inclusionReasons];
  assert.equal(new Set(reasons).size, reasons.length, 'reasons must be unique');
  assert.deepEqual(reasons.slice().sort(), ['active_task', 'blocker', 'stop_condition']);
});

test('the merged reason list is order-independent and therefore digest-stable', () => {
  const digest = nextDigest();
  const forward = ok(compileOrientation(input({
    records: [
      rec({ recordId: 'plan_active', priority: 'P0', digest, inclusionReasons: ['blocker'] }),
      rec({ recordId: 'plan_active', priority: 'P0', digest, inclusionReasons: ['active_task'] }),
    ],
  })));
  const reverse = ok(compileOrientation(input({
    records: [
      rec({ recordId: 'plan_active', priority: 'P0', digest, inclusionReasons: ['active_task'] }),
      rec({ recordId: 'plan_active', priority: 'P0', digest, inclusionReasons: ['blocker'] }),
    ],
  })));
  assert.deepEqual(forward.records, reverse.records);
  assert.equal(forward.digest, reverse.digest);
});

test('a differing version or digest is a different record, never a dedupe', () => {
  const byVersion = ok(compileOrientation(input({
    records: [
      rec({ recordId: 'plan_active', priority: 'P0', version: 1, digest: 'a1'.repeat(32) }),
      rec({ recordId: 'plan_active', priority: 'P0', version: 2, digest: 'a1'.repeat(32) }),
    ],
  })));
  assert.equal(byVersion.records.length, 2);

  const byDigest = ok(compileOrientation(input({
    records: [
      rec({ recordId: 'plan_active', priority: 'P0', version: 1, digest: 'a2'.repeat(32) }),
      rec({ recordId: 'plan_active', priority: 'P0', version: 1, digest: 'a3'.repeat(32) }),
    ],
  })));
  assert.equal(byDigest.records.length, 2);
});

test('one identity claiming two authority classes fails closed', () => {
  const digest = nextDigest();
  incomplete(compileOrientation(input({
    records: [
      rec({ recordId: 'plan_active', priority: 'P0', digest, authorityClass: 'decision', inclusionReasons: ['governing_decision'] }),
      rec({ recordId: 'plan_active', priority: 'P0', digest, authorityClass: 'graphify_hint', inclusionReasons: ['structural_hint'] }),
    ],
  })));
});

test('a deduped identity keeps its most mandatory priority', () => {
  const digest = nextDigest();
  const value = ok(compileOrientation(input({
    records: [
      rec({ recordId: 'conflict_rec', priority: 'P6', digest, authorityClass: 'normative_knowledge', inclusionReasons: ['related_context'] }),
      rec({ recordId: 'conflict_rec', priority: 'P2', digest, authorityClass: 'normative_knowledge', inclusionReasons: ['known_conflict'] }),
      rec({ recordId: 'plan_active', priority: 'P0' }),
    ],
  })));
  const merged = value.records.find((r) => r.recordId === 'conflict_rec');
  assert.ok(merged);
  // A record that is mandatory under any reason is never demoted into a tier
  // the budget is allowed to drop.
  assert.equal(merged.priority, 'P2');
  assert.deepEqual([...merged.inclusionReasons].sort(), ['known_conflict', 'related_context']);
});

// ---------------------------------------------------------------------------
// Byte budget — optional shrinks before mandatory
// ---------------------------------------------------------------------------

/** Mandatory floor plus one record in every droppable tier. */
function budgetFixture(): {
  mandatory: OrientationRecordInput[];
  optional: OrientationRecordInput[];
} {
  const mandatory = [
    rec({ recordId: 'plan_active_0000000000000000000', priority: 'P0' }),
    rec({ recordId: 'safety_decision_00000000000000', priority: 'P1', authorityClass: 'decision', inclusionReasons: ['safety_policy'] }),
    rec({ recordId: 'known_conflict_000000000000000', priority: 'P2', authorityClass: 'normative_knowledge', inclusionReasons: ['known_conflict'] }),
  ];
  const optional = [
    rec({ recordId: 'evidence_freshness_00000000000', priority: 'P3', authorityClass: 'evidence_metadata', inclusionReasons: ['evidence_freshness'] }),
    rec({ recordId: 'checkpoint_continuity_00000000', priority: 'P4', authorityClass: 'checkpoint_continuity', inclusionReasons: ['checkpoint_continuity'] }),
    rec({ recordId: 'graphify_hint_0000000000000000', priority: 'P5', authorityClass: 'graphify_hint', inclusionReasons: ['structural_hint'] }),
    rec({ recordId: 'related_context_00000000000000', priority: 'P6', authorityClass: 'descriptive_knowledge', inclusionReasons: ['related_context'] }),
  ];
  return { mandatory, optional };
}

test('an ample budget selects every mandatory and optional record', () => {
  const { mandatory, optional } = budgetFixture();
  const value = ok(compileOrientation(input({
    records: [...mandatory, ...optional],
    limits: { maxBytes: ORIENTATION_MAX_BYTES_CEILING },
  })));
  assert.equal(value.selectedCount, 7);
  assert.equal(value.droppedOptionalCount, 0);
  assert.deepEqual([...value.droppedOptionalPriorities], []);
  assert.ok(value.bytes <= ORIENTATION_MAX_BYTES_CEILING);
});

test('a budget that fits only the mandatory floor drops every optional tier', () => {
  const { mandatory, optional } = budgetFixture();
  // Calibrate against the mandatory floor itself so the bound is exact rather
  // than guessed: the budget bounds the selected-record payload alone.
  const floor = ok(compileOrientation(input({
    records: mandatory,
    limits: { maxBytes: ORIENTATION_MAX_BYTES_CEILING },
  })));
  const value = ok(compileOrientation(input({
    records: [...mandatory, ...optional],
    limits: { maxBytes: Math.max(floor.bytes, ORIENTATION_MIN_MAX_BYTES) },
  })));

  assert.deepEqual(value.records.map((r) => r.priority), ['P0', 'P1', 'P2']);
  assert.equal(value.droppedOptionalCount, 4);
  assert.deepEqual([...value.droppedOptionalPriorities], ['P3', 'P4', 'P5', 'P6']);
  assert.ok(value.bytes <= Math.max(floor.bytes, ORIENTATION_MIN_MAX_BYTES));
});

test('optional tiers surrender in P6, P5, P4, P3 order', () => {
  const { mandatory, optional } = budgetFixture();
  const all = [...mandatory, ...optional];
  const full = ok(compileOrientation(input({ records: all, limits: { maxBytes: ORIENTATION_MAX_BYTES_CEILING } })));
  const floor = ok(compileOrientation(input({ records: mandatory, limits: { maxBytes: ORIENTATION_MAX_BYTES_CEILING } })));

  // Walk the budget down from "everything fits" to "only mandatory fits" and
  // record which optional tiers survive at each step. A surviving set must
  // always be a prefix of P3, P4, P5 — never a hole.
  const survivorsByBudget: string[][] = [];
  for (let budget = full.bytes; budget >= Math.max(floor.bytes, ORIENTATION_MIN_MAX_BYTES); budget -= 1) {
    if (budget < ORIENTATION_MIN_MAX_BYTES) break;
    const value = ok(compileOrientation(input({ records: all, limits: { maxBytes: budget } })));
    // Mandatory never leaves.
    assert.deepEqual(
      value.records.filter((r) => (ORIENTATION_MANDATORY_PRIORITIES as readonly string[]).includes(r.priority)).map((r) => r.priority),
      ['P0', 'P1', 'P2'],
      `mandatory records dropped at budget ${budget}`,
    );
    const survivors = value.records
      .map((r) => r.priority)
      .filter((p) => !(ORIENTATION_MANDATORY_PRIORITIES as readonly string[]).includes(p));
    assert.deepEqual(survivors, ['P3', 'P4', 'P5', 'P6'].slice(0, survivors.length), `non-prefix optional survival at budget ${budget}`);
    survivorsByBudget.push(survivors);
  }
  // The walk must actually have exercised shrinking, not just the full set.
  assert.ok(survivorsByBudget.length > 1);
  assert.deepEqual(survivorsByBudget[0], ['P3', 'P4', 'P5', 'P6']);
  assert.deepEqual(survivorsByBudget[survivorsByBudget.length - 1], []);
});

test('mandatory overflow returns context_overflow with no partial success', () => {
  const { mandatory, optional } = budgetFixture();
  const many = Array.from({ length: 40 }, (_, index) =>
    rec({ recordId: `mandatory_overflow_record_${String(index).padStart(4, '0')}`, priority: 'P0' }));
  const result = compileOrientation(input({
    records: [...mandatory, ...optional, ...many],
    limits: { maxBytes: ORIENTATION_MIN_MAX_BYTES },
  }));
  const refusal = failure(result);
  assert.equal(refusal.code, 'context_overflow');
  // No truncated contract may escape: not a body, not a record list, not a digest.
  assert.equal(JSON.stringify(result).includes('mandatory_overflow_record_'), false);
  assert.ok(Array.isArray(refusal.errors) && refusal.errors.length > 0);
});

test('a mandatory tier is never sacrificed to fit the budget', () => {
  // A fixture sized so the P0+P1 floor alone already clears the minimum bound,
  // leaving room for a budget that sits strictly between it and the full
  // P0+P1+P2 floor. Sacrificing the P2 tier would fit inside that budget;
  // refusing is the ratified answer.
  const base = [
    ...Array.from({ length: 4 }, (_, index) =>
      rec({ recordId: `plan_active_record_${String(index).padStart(3, '0')}`, priority: 'P0' })),
    ...Array.from({ length: 4 }, (_, index) =>
      rec({
        recordId: `safety_decision_record_${String(index).padStart(3, '0')}`,
        priority: 'P1',
        authorityClass: 'decision',
        inclusionReasons: ['safety_policy'],
      })),
  ];
  const conflicts = Array.from({ length: 4 }, (_, index) =>
    rec({
      recordId: `known_conflict_record_${String(index).padStart(3, '0')}`,
      priority: 'P2',
      authorityClass: 'normative_knowledge',
      inclusionReasons: ['known_conflict'],
    }));

  const partial = ok(compileOrientation(input({ records: base, limits: { maxBytes: ORIENTATION_MAX_BYTES_CEILING } })));
  const floor = ok(compileOrientation(input({
    records: [...base, ...conflicts],
    limits: { maxBytes: ORIENTATION_MAX_BYTES_CEILING },
  })));
  assert.ok(partial.bytes < floor.bytes, 'fixture must make the P2 tier materially sized');
  assert.ok(partial.bytes >= ORIENTATION_MIN_MAX_BYTES, 'fixture floor must clear the minimum bound');

  // Fits the P0+P1 records but not the full mandatory floor.
  const budget = floor.bytes - 1;
  assert.ok(budget >= partial.bytes, 'budget must be large enough that dropping P2 would have fit');

  const result = compileOrientation(input({
    records: [...base, ...conflicts],
    limits: { maxBytes: budget },
  }));
  assert.equal(failure(result).code, 'context_overflow');
  // The refusal must not leak the mandatory record it declined to truncate.
  assert.equal(JSON.stringify(result).includes('known_conflict_record_'), false);
});

test('overflow is decided by the mandatory floor, not by optional pressure', () => {
  const { mandatory } = budgetFixture();
  const heavyOptional = Array.from({ length: 60 }, (_, index) =>
    rec({
      recordId: `related_context_record_${String(index).padStart(4, '0')}`,
      priority: 'P6',
      authorityClass: 'descriptive_knowledge',
      inclusionReasons: ['related_context'],
    }));
  const floor = ok(compileOrientation(input({ records: mandatory, limits: { maxBytes: ORIENTATION_MAX_BYTES_CEILING } })));
  const budget = Math.max(floor.bytes, ORIENTATION_MIN_MAX_BYTES);
  // The same budget that overflows under a mandatory-only excess succeeds here,
  // because everything above the floor is droppable.
  const value = ok(compileOrientation(input({
    records: [...mandatory, ...heavyOptional],
    limits: { maxBytes: budget },
  })));
  assert.equal(value.selectedCount, 3);
  assert.equal(value.droppedOptionalCount, 60);
});

test('budgeted selection is deterministic across caller permutations', () => {
  const { mandatory, optional } = budgetFixture();
  const all = [...mandatory, ...optional];
  const floor = ok(compileOrientation(input({ records: mandatory, limits: { maxBytes: ORIENTATION_MAX_BYTES_CEILING } })));
  const full = ok(compileOrientation(input({ records: all, limits: { maxBytes: ORIENTATION_MAX_BYTES_CEILING } })));
  const budget = Math.max(Math.floor((floor.bytes + full.bytes) / 2), ORIENTATION_MIN_MAX_BYTES);

  const forward = ok(compileOrientation(input({ records: all, limits: { maxBytes: budget } })));
  const reverse = ok(compileOrientation(input({ records: [...all].reverse(), limits: { maxBytes: budget } })));
  assert.deepEqual(reverse.records, forward.records);
  assert.equal(reverse.digest, forward.digest);
  assert.equal(reverse.droppedOptionalCount, forward.droppedOptionalCount);
});

test('accounting reconciles: unique equals selected plus dropped optional', () => {
  const { mandatory, optional } = budgetFixture();
  const all = [...mandatory, ...optional];
  const floor = ok(compileOrientation(input({ records: mandatory, limits: { maxBytes: ORIENTATION_MAX_BYTES_CEILING } })));
  for (const budget of [ORIENTATION_MAX_BYTES_CEILING, Math.max(floor.bytes, ORIENTATION_MIN_MAX_BYTES)]) {
    const value = ok(compileOrientation(input({ records: all, limits: { maxBytes: budget } })));
    assert.equal(value.consideredCount, all.length);
    assert.equal(value.uniqueCount, value.selectedCount + value.droppedOptionalCount);
    assert.equal(value.records.length, value.selectedCount);
  }
});

test('a dropped optional record leaves the compiled identity, not just the body', () => {
  const { mandatory, optional } = budgetFixture();
  const all = [...mandatory, ...optional];
  const floor = ok(compileOrientation(input({ records: mandatory, limits: { maxBytes: ORIENTATION_MAX_BYTES_CEILING } })));
  const budget = Math.max(floor.bytes, ORIENTATION_MIN_MAX_BYTES);
  const shrunk = ok(compileOrientation(input({ records: all, limits: { maxBytes: budget } })));
  const mandatoryOnly = ok(compileOrientation(input({ records: mandatory, limits: { maxBytes: budget } })));
  // Both compile under the SAME limits profile; the only difference is that one
  // request also offered optional records that the budget then dropped. The
  // digests agree because the identity is over what was SELECTED, so a record
  // that lost its place leaves the compiled identity rather than lingering in
  // it — a dropped record is genuinely absent, not merely hidden from the body.
  assert.equal(shrunk.limits.maxBytes, mandatoryOnly.limits.maxBytes);
  assert.ok(shrunk.droppedOptionalCount > 0, 'the shrunk compile must actually have dropped records');
  assert.equal(mandatoryOnly.droppedOptionalCount, 0);
  assert.deepEqual(shrunk.records, mandatoryOnly.records);
  assert.equal(shrunk.digest, mandatoryOnly.digest);
});

// ---------------------------------------------------------------------------
// Purity — the core owns no I/O, no host, and no token backend
// ---------------------------------------------------------------------------

const SOURCE = [
  '../orientation-compiler.ts',
  '../orientation-compiler-types.ts',
  '../orientation-renderer.ts',
]
  .map((rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8'))
  .join('\n');

/**
 * The source with comments removed.
 *
 * These guards are about what the module DOES, not what it documents. The
 * module's prose legitimately quotes the specification's own sentence that Nous
 * "does not depend on a selected model tokenizer or context window" — asserting
 * against that sentence would forbid explaining the boundary, which is the
 * opposite of the intent. Stripping comments points the guard at the executable
 * surface, where an actual tokenizer import or token-derived digest field would
 * be the real violation.
 */
const CODE = SOURCE.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const SQL_STATEMENT_RE = /\bSELECT\b[\s\S]{0,200}?\bFROM\b|\bINSERT\s+INTO\b|(?<!\.)\bUPDATE\b[\s\S]{0,80}?\bSET\b|\bDELETE\s+FROM\b|\b(CREATE|ALTER|DROP)\s+TABLE\b/i;

test('the compiler core performs no I/O and holds no host or database dependency', () => {
  assert.doesNotMatch(CODE, /node:fs|from 'fs'|readFileSync|writeFileSync/);
  assert.doesNotMatch(CODE, /node:child_process|execFile|spawnSync/);
  assert.doesNotMatch(CODE, /node:net|node:http|fetch\(/);
  assert.doesNotMatch(CODE, /withNousEventClient|client\.query|\bPool\b/);
  assert.doesNotMatch(CODE, SQL_STATEMENT_RE);
  assert.doesNotMatch(CODE, /Date\.now|new Date\(|Math\.random|process\.hrtime/);
  assert.doesNotMatch(CODE, /process\.env/);
});

test('crypto digest update method is not misclassified as a SQL UPDATE statement', () => {
  // Keep a nearby Set token: this is the exact shape that made the old broad
  // UPDATE...SET regex capable of false-positive classification.
  const cryptoCode = "createHash('sha256').update(canonical, 'utf8').digest('hex'); const seen = new Set();";
  assert.doesNotMatch(cryptoCode, SQL_STATEMENT_RE);
  // A real statement shape remains detectable, proving the exclusion did not
  // turn the SQL guard into a vacuous assertion.
  assert.match('UPDATE compiled_context SET digest = $1', SQL_STATEMENT_RE);
});

test('no token backend, tokenizer, model, or provider reaches the compiled identity', () => {
  assert.doesNotMatch(CODE, /tokenizer/i);
  assert.doesNotMatch(CODE, /getTokenBackend|TokenBackend|countTokens|estimateContextSize/);
  assert.doesNotMatch(CODE, /maxTokens|contextWindow/);
  assert.doesNotMatch(CODE, /anthropic|openai|claude-3|gpt-/i);
  // The digest walks a closed field list; none of its members may be token-derived.
  for (const field of ORIENTATION_DIGEST_FIELDS) {
    assert.doesNotMatch(field, /token|model|provider|backend/i);
  }
});

test('the compiler carries no raw body, prompt, transcript, or secret field', () => {
  for (const key of [...COMPILED_ORIENTATION_KEYS, ...ORIENTATION_RECORD_KEYS]) {
    assert.doesNotMatch(key, /body|prompt|transcript|stdout|stderr|secret|token|content|text/i);
  }
});

test('the compiler is synchronous and total: no promise, no throw path', () => {
  assert.doesNotMatch(CODE, /async function|await |Promise</);
  const result = compileOrientation(input());
  assert.equal(typeof (result as unknown as { then?: unknown }).then, 'undefined');
});

test('hostile accessors and prototype-polluted inputs are refused, never thrown through', () => {
  const hostile = {
    ...input(),
    get records(): never { throw new Error('hostile accessor'); },
  };
  assert.doesNotThrow(() => compileOrientation(hostile as never));
  incomplete(compileOrientation(hostile as never));

  const nullProto = Object.assign(Object.create(null), input());
  ok(compileOrientation(nullProto as OrientationCompileInput));

  const classInstance = new (class {
    projectId = PROJECT_ID;
    purpose = 'orientation' as const;
    sourceStateDigest = SOURCE_STATE;
    records = [rec({ recordId: 'plan_active', priority: 'P0' })];
  })();
  incomplete(compileOrientation(classInstance as never));
});

// ---------------------------------------------------------------------------
// Totality under hostile Proxy traps
//
// `compileOrientation` promises to be TOTAL: every input yields a result, and
// no input yields an exception. A Proxy can make that promise fail in places an
// accessor cannot reach, because the reflection operations the validators
// themselves perform are trappable. `Object.getPrototypeOf` triggers
// `getPrototypeOf`, `Object.keys` triggers `ownKeys` AND
// `getOwnPropertyDescriptor` (it filters to enumerable own keys), and
// `Object.hasOwn` triggers `getOwnPropertyDescriptor`. A throwing trap on any
// of those is an exception raised by the GUARD, not by reading caller data.
//
// A crash here is worse than a wrong answer: this core is meant to be callable
// from a startup path, so an uncaught throw takes down the caller instead of
// declining one malformed request.
// ---------------------------------------------------------------------------

/** The trap names whose invocation the validators can actually provoke. */
const HOSTILE_TRAPS = ['getPrototypeOf', 'ownKeys', 'getOwnPropertyDescriptor', 'get'] as const;

function hostile<T extends object>(target: T, trap: (typeof HOSTILE_TRAPS)[number]): T {
  return new Proxy(target, {
    [trap]: () => { throw new Error(`hostile ${trap} trap`); },
  } as ProxyHandler<T>);
}

/** A plain record fixture with a fixed digest, safe to wrap per case. */
function proxyRecord(): OrientationRecordInput {
  return rec({ recordId: 'plan_active', priority: 'P0', digest: 'f'.repeat(64) });
}

test('a hostile Proxy at the top-level request is refused, never thrown through', () => {
  for (const trap of HOSTILE_TRAPS) {
    const request = hostile({ ...input() }, trap);
    assert.doesNotThrow(
      () => compileOrientation(request as never),
      `top-level ${trap} trap escaped as an exception`,
    );
    const result = compileOrientation(request as never);
    // `get`/`ownKeys`/`getOwnPropertyDescriptor` traps are provoked by
    // validation, so those must refuse. A `getPrototypeOf` trap must not throw.
    assert.equal(typeof result.ok, 'boolean');
    if (!result.ok) assert.equal(result.code, 'context_incomplete');
  }
});

test('a hostile Proxy on the limits profile is refused, never thrown through', () => {
  for (const trap of HOSTILE_TRAPS) {
    const request = { ...input(), limits: hostile({ maxBytes: ORIENTATION_DEFAULT_MAX_BYTES }, trap) };
    assert.doesNotThrow(
      () => compileOrientation(request as never),
      `limits ${trap} trap escaped as an exception`,
    );
    incomplete(compileOrientation(request as never));
  }
});

test('a hostile Proxy on the records array is refused, never thrown through', () => {
  for (const trap of HOSTILE_TRAPS) {
    const request = { ...input(), records: hostile([proxyRecord()], trap) };
    assert.doesNotThrow(
      () => compileOrientation(request as never),
      `records array ${trap} trap escaped as an exception`,
    );
    const result = compileOrientation(request as never);
    assert.equal(typeof result.ok, 'boolean');
    if (!result.ok) assert.equal(result.code, 'context_incomplete');
  }
});

test('a hostile Proxy on a single record object is refused, never thrown through', () => {
  for (const trap of HOSTILE_TRAPS) {
    const request = { ...input(), records: [hostile({ ...proxyRecord() }, trap)] };
    assert.doesNotThrow(
      () => compileOrientation(request as never),
      `record object ${trap} trap escaped as an exception`,
    );
    incomplete(compileOrientation(request as never));
  }
});

test('a hostile Proxy on an inclusion-reasons array is refused, never thrown through', () => {
  for (const trap of HOSTILE_TRAPS) {
    const request = {
      ...input(),
      records: [{ ...proxyRecord(), inclusionReasons: hostile(['active_task'], trap) }],
    };
    assert.doesNotThrow(
      () => compileOrientation(request as never),
      `inclusion reasons ${trap} trap escaped as an exception`,
    );
    incomplete(compileOrientation(request as never));
  }
});

test('no hostile Proxy shape anywhere in the request can raise an exception', () => {
  // The exhaustive sweep: every provokable trap at every nesting position the
  // validators walk. This is the property the module actually promises, and it
  // holds regardless of whether a given trap is reached on a given path.
  const positions: Array<[string, (trap: (typeof HOSTILE_TRAPS)[number]) => unknown]> = [
    ['top-level request', (trap) => hostile({ ...input() }, trap)],
    ['limits profile', (trap) => ({ ...input(), limits: hostile({ maxBytes: ORIENTATION_DEFAULT_MAX_BYTES }, trap) })],
    ['records array', (trap) => ({ ...input(), records: hostile([proxyRecord()], trap) })],
    ['record object', (trap) => ({ ...input(), records: [hostile({ ...proxyRecord() }, trap)] })],
    ['reasons array', (trap) => ({
      ...input(),
      records: [{ ...proxyRecord(), inclusionReasons: hostile(['active_task'], trap) }],
    })],
  ];

  const escaped: string[] = [];
  for (const [where, build] of positions) {
    for (const trap of HOSTILE_TRAPS) {
      try {
        const result = compileOrientation(build(trap) as never);
        // Whatever it decides, it must be a well-formed result.
        assert.equal(typeof result.ok, 'boolean');
        if (!result.ok) {
          assert.ok((ORIENTATION_FAILURE_CODES as readonly string[]).includes(result.code));
          // A hostile shape is uninterpretable input, never a budget overflow.
          assert.equal(result.code, 'context_incomplete');
        }
      } catch (error) {
        escaped.push(`${where} / ${trap}: ${(error as Error).message}`);
      }
    }
  }
  assert.deepEqual(escaped, [], `hostile Proxy traps escaped as exceptions:\n${escaped.join('\n')}`);
});

// ---------------------------------------------------------------------------
// Totality under REVOKED Proxies
//
// A revoked Proxy is a harder case than a throwing trap. Once revoked, EVERY
// essential internal method raises `TypeError`, including the ones that carry
// no user handler at all — `Array.isArray` performs `IsArray`, which unwraps a
// proxy to reach its target and therefore throws on a revoked one. A guard
// that calls `Array.isArray` before any protective wrapper is itself the
// throw site, which is exactly the totality hole a trap-only sweep misses.
// ---------------------------------------------------------------------------

/** A proxy that has already been revoked: every internal method now throws. */
function revoked<T extends object>(target: T): T {
  const { proxy, revoke } = Proxy.revocable(target, {});
  revoke();
  return proxy;
}

test('a revoked Proxy at every request position is refused, never thrown through', () => {
  const positions: Array<[string, () => unknown]> = [
    ['top-level request', () => revoked({ ...input() })],
    ['limits profile', () => ({ ...input(), limits: revoked({ maxBytes: ORIENTATION_DEFAULT_MAX_BYTES }) })],
    ['records array', () => ({ ...input(), records: revoked([proxyRecord()]) })],
    ['record object', () => ({ ...input(), records: [revoked({ ...proxyRecord() })] })],
    ['reasons array', () => ({
      ...input(),
      records: [{ ...proxyRecord(), inclusionReasons: revoked(['active_task' as OrientationInclusionReason]) }],
    })],
  ];

  const escaped: string[] = [];
  for (const [where, build] of positions) {
    try {
      const result = compileOrientation(build() as never);
      assert.equal(result.ok, false, `${where}: a revoked proxy must never compile`);
      assert.ok(!result.ok);
      assert.equal(result.code, 'context_incomplete', `${where}: wrong refusal code`);
    } catch (error) {
      escaped.push(`${where}: ${(error as Error).message}`);
    }
  }
  assert.deepEqual(escaped, [], `revoked Proxy escaped as an exception:\n${escaped.join('\n')}`);
});

test('a revoked Proxy is refused even when it is the only record supplied', () => {
  // The array itself is a genuine array; only its single entry is revoked, so
  // the record-level guard is what must hold rather than the array check.
  const request = { ...input(), records: [revoked({ ...proxyRecord() })] };
  assert.doesNotThrow(() => compileOrientation(request as never));
  incomplete(compileOrientation(request as never));
});

test('a hostile Proxy never compiles into a body carrying its own values', () => {
  // Totality is not enough: a refusal must also not have absorbed anything the
  // hostile object supplied. If a trap-bearing shape ever compiles, its values
  // must not appear in a selected record.
  const request = {
    ...input(),
    records: [hostile({ ...proxyRecord(), recordId: 'smuggled_record' }, 'getPrototypeOf')],
  };
  const result = compileOrientation(request as never);
  assert.equal(JSON.stringify(result).includes('smuggled_record'), false);
});

test('an authority class is never inferred from a priority', () => {
  // P5 is the Graphify tier by convention, but the class is caller-declared
  // data and the compiler must not overwrite it with a tier assumption.
  const value = ok(compileOrientation(input({
    records: [
      rec({ recordId: 'plan_active', priority: 'P0' }),
      rec({ recordId: 'p5_decision', priority: 'P5', authorityClass: 'decision', inclusionReasons: ['governing_decision'] }),
    ],
    limits: { maxBytes: ORIENTATION_MAX_BYTES_CEILING },
  })));
  const p5 = value.records.find((r) => r.recordId === 'p5_decision');
  assert.ok(p5);
  assert.equal(p5.authorityClass, 'decision' satisfies OrientationAuthorityClass);
});

// ---------------------------------------------------------------------------
// RED/GREEN: P0 graphify_hint pairing refuses — Graphify can NEVER satisfy mandatory P0
// ---------------------------------------------------------------------------

test('P0 priority combined with graphify_hint authorityClass refuses with context_incomplete', () => {
  // Graphify produces structural hints (P3–P6), never decision/acceptance/blocker authority (P0–P2).
  // A P0 record must never carry graphify_hint as its authority class.
  incomplete(compileOrientation(input({
    records: [
      rec({ recordId: 'plan_active', priority: 'P0' }),
      rec({ recordId: 'hint_p0', priority: 'P0', authorityClass: 'graphify_hint', inclusionReasons: ['structural_hint'] }),
    ],
  })));
});

test('P0 graphify_hint refusal carries stable error message referencing both fields', () => {
  const result = compileOrientation(input({
    records: [
      rec({ recordId: 'plan_active', priority: 'P0' }),
      rec({ recordId: 'hint_p0', priority: 'P0', authorityClass: 'graphify_hint', inclusionReasons: ['structural_hint'] }),
    ],
  }));
  if (result.ok) throw new Error('expected context_incomplete, got compiled orientation');
  assert.equal(result.code, 'context_incomplete');
  assert.ok(result.errors.length > 0);
  assert.ok(result.errors.some((err) => err.message.includes('P0') && err.message.includes('graphify_hint')),
    'error message must reference both P0 and graphify_hint fields');
});

test('only P0 graphify_hint rejects; lower-priority graphify_hint succeeds', () => {
  const value = ok(compileOrientation(input({
    records: [
      rec({ recordId: 'plan_active', priority: 'P0' }),
      rec({ recordId: 'hint_p5', priority: 'P5', authorityClass: 'graphify_hint', inclusionReasons: ['structural_hint'] }),
    ],
    limits: { maxBytes: ORIENTATION_MAX_BYTES_CEILING },
  })));
  assert.equal(value.selectedCount, 2);
  const p5Hint = value.records.find((r) => r.recordId === 'hint_p5');
  assert.ok(p5Hint);
  assert.equal(p5Hint.priority, 'P5');
  assert.equal(p5Hint.authorityClass, 'graphify_hint');
});
