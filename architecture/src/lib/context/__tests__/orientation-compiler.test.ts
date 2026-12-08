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
} from './orientation-compiler.fixtures.js';

// ---------------------------------------------------------------------------
// Closed vocabularies
// ---------------------------------------------------------------------------

test('the compiled purpose vocabulary admits orientation and nothing else', () => {
  assert.deepEqual([...ORIENTATION_PURPOSES], ['orientation']);
  assert.equal(ORIENTATION_PURPOSE, 'orientation');
  assert.equal(ORIENTATION_COMPILER_CONTRACT, 'context_orientation/v1');
  assert.equal(typeof ORIENTATION_COMPILER_VERSION, 'string');
  assert.equal(typeof ORIENTATION_RENDERER_VERSION, 'string');
});

test('the priority ladder is P0..P6 with P0..P2 mandatory', () => {
  assert.deepEqual([...ORIENTATION_PRIORITIES], ['P0', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6']);
  assert.deepEqual([...ORIENTATION_MANDATORY_PRIORITIES], ['P0', 'P1', 'P2']);
  for (const priority of ORIENTATION_MANDATORY_PRIORITIES) {
    assert.ok((ORIENTATION_PRIORITIES as readonly string[]).includes(priority));
  }
});

test('optional tiers drop from the least authoritative end, P6 before P3', () => {
  assert.deepEqual([...ORIENTATION_OPTIONAL_DROP_ORDER], ['P6', 'P5', 'P4', 'P3']);
  // Drop order and mandatory set partition the ladder exactly: no priority is
  // both droppable and mandatory, and none is neither.
  const droppable = new Set<string>(ORIENTATION_OPTIONAL_DROP_ORDER);
  const mandatory = new Set<string>(ORIENTATION_MANDATORY_PRIORITIES);
  for (const priority of ORIENTATION_PRIORITIES) {
    assert.equal(droppable.has(priority) !== mandatory.has(priority), true, `${priority} must be exactly one of droppable/mandatory`);
  }
  assert.equal(droppable.size + mandatory.size, ORIENTATION_PRIORITIES.length);
});

test('the authority-class vocabulary is closed and free of duplicates', () => {
  assert.deepEqual([...ORIENTATION_AUTHORITY_CLASSES], [
    'lifecycle_state',
    'decision',
    'normative_knowledge',
    'descriptive_knowledge',
    'evidence_metadata',
    'implementation_observation',
    'checkpoint_continuity',
    'graphify_hint',
  ]);
  assert.equal(new Set(ORIENTATION_AUTHORITY_CLASSES).size, ORIENTATION_AUTHORITY_CLASSES.length);
});

test('the inclusion-reason vocabulary is closed and free of duplicates', () => {
  assert.equal(new Set(ORIENTATION_INCLUSION_REASONS).size, ORIENTATION_INCLUSION_REASONS.length);
  for (const reason of ORIENTATION_INCLUSION_REASONS) {
    assert.match(reason, /^[a-z][a-z_]*$/, 'reasons are closed identifiers, never free-form text');
  }
});

test('the failure vocabulary is exactly the two ratified codes', () => {
  assert.deepEqual([...ORIENTATION_FAILURE_CODES], ['context_overflow', 'context_incomplete']);
});

test('the bounds are ordered and usable', () => {
  assert.ok(ORIENTATION_MIN_MAX_BYTES < ORIENTATION_DEFAULT_MAX_BYTES);
  assert.ok(ORIENTATION_DEFAULT_MAX_BYTES < ORIENTATION_MAX_BYTES_CEILING);
  assert.ok(Number.isSafeInteger(ORIENTATION_RECORD_MAX) && ORIENTATION_RECORD_MAX > 0);
  assert.ok(ORIENTATION_REASON_MAX >= ORIENTATION_INCLUSION_REASONS.length);
});

// ---------------------------------------------------------------------------
// Closed serialized surfaces, asserted both ways
// ---------------------------------------------------------------------------

test('the compiled body exposes exactly the declared key set', () => {
  const value = ok(compileOrientation(input()));
  assert.deepEqual(Object.keys(value).sort(), [...COMPILED_ORIENTATION_KEYS].sort());
  for (const key of COMPILED_ORIENTATION_KEYS) {
    assert.equal(Object.hasOwn(value, key), true, `compiled body must carry ${key}`);
  }
});

test('a selected record exposes exactly the declared key set', () => {
  const value = ok(compileOrientation(input()));
  const record = value.records[0];
  assert.ok(record);
  assert.deepEqual(Object.keys(record).sort(), [...ORIENTATION_RECORD_KEYS].sort());
});

test('the digest field list is closed and carries no token backend', () => {
  assert.deepEqual([...ORIENTATION_DIGEST_FIELDS], [
    'contract',
    'projectId',
    'purpose',
    'sourceStateDigest',
    'compilerVersion',
    'rendererVersion',
    'limits',
    'records',
  ]);
  for (const field of ORIENTATION_DIGEST_FIELDS) {
    assert.doesNotMatch(field, /token/i, 'no token-backed field may enter the compiled identity');
  }
});

test('the input and limits key sets are closed', () => {
  assert.deepEqual([...ORIENTATION_INPUT_KEYS].sort(), [
    'limits', 'projectId', 'purpose', 'records', 'sourceStateDigest',
  ]);
  assert.deepEqual([...ORIENTATION_LIMITS_KEYS], ['maxBytes']);
});

// ---------------------------------------------------------------------------
// Happy path and determinism
// ---------------------------------------------------------------------------

test('a minimal mandatory input compiles', () => {
  const value = ok(compileOrientation(input()));
  assert.equal(value.contractVersion, ORIENTATION_COMPILER_CONTRACT);
  assert.equal(value.purpose, 'orientation');
  assert.equal(value.projectId, PROJECT_ID);
  assert.equal(value.sourceStateDigest, SOURCE_STATE);
  assert.equal(value.compilerVersion, ORIENTATION_COMPILER_VERSION);
  assert.equal(value.rendererVersion, ORIENTATION_RENDERER_VERSION);
  assert.equal(value.selectedCount, 1);
  assert.equal(value.droppedOptionalCount, 0);
  assert.deepEqual([...value.droppedOptionalPriorities], []);
});

test('the compiled digest is lowercase full sha256 hex', () => {
  const value = ok(compileOrientation(input()));
  assert.match(value.digest, /^[0-9a-f]{64}$/);
});

test('the same validated input compiles to the same records and digest', () => {
  const records = [
    rec({ recordId: 'plan_active', priority: 'P0' }),
    rec({ recordId: 'decision_auth', priority: 'P1', authorityClass: 'decision', inclusionReasons: ['governing_decision'] }),
  ];
  const first = ok(compileOrientation(input({ records })));
  const second = ok(compileOrientation(input({ records })));
  assert.equal(first.digest, second.digest);
  assert.deepEqual(first.records, second.records);
  assert.equal(first.bytes, second.bytes);
});

test('caller input order changes neither the selection order nor the digest', () => {
  const a = rec({ recordId: 'aaa', priority: 'P0' });
  const b = rec({ recordId: 'bbb', priority: 'P1', authorityClass: 'decision', inclusionReasons: ['governing_decision'] });
  const c = rec({ recordId: 'ccc', priority: 'P2', authorityClass: 'normative_knowledge', inclusionReasons: ['exact_knowledge'] });

  const forward = ok(compileOrientation(input({ records: [a, b, c] })));
  const reverse = ok(compileOrientation(input({ records: [c, b, a] })));
  const shuffled = ok(compileOrientation(input({ records: [b, a, c] })));

  assert.deepEqual(forward.records.map((r) => r.recordId), ['aaa', 'bbb', 'ccc']);
  assert.deepEqual(reverse.records, forward.records);
  assert.deepEqual(shuffled.records, forward.records);
  assert.equal(reverse.digest, forward.digest);
  assert.equal(shuffled.digest, forward.digest);
});

test('canonical order is priority, then authority class, then record id, then version', () => {
  const digest = nextDigest();
  const records: OrientationRecordInput[] = [
    // Same priority, later authority class, earlier id: authority class wins.
    rec({ recordId: 'aaa', priority: 'P2', authorityClass: 'graphify_hint', inclusionReasons: ['structural_hint'] }),
    rec({ recordId: 'zzz', priority: 'P2', authorityClass: 'decision', inclusionReasons: ['governing_decision'] }),
    // Same identity prefix, distinct versions: lower version first.
    rec({ recordId: 'mmm', priority: 'P2', version: 3, digest, authorityClass: 'decision', inclusionReasons: ['governing_decision'] }),
    rec({ recordId: 'mmm', priority: 'P2', version: 2, digest, authorityClass: 'decision', inclusionReasons: ['governing_decision'] }),
    // Lowest priority number sorts first regardless of anything else.
    rec({ recordId: 'zzzz_last_alphabetically', priority: 'P0' }),
  ];
  const value = ok(compileOrientation(input({ records })));
  assert.deepEqual(
    value.records.map((r) => `${r.priority}:${r.authorityClass}:${r.recordId}:${r.version}`),
    [
      'P0:lifecycle_state:zzzz_last_alphabetically:1',
      'P2:decision:mmm:2',
      'P2:decision:mmm:3',
      'P2:decision:zzz:1',
      'P2:graphify_hint:aaa:1',
    ],
  );
});

test('the authority class of every record survives compilation verbatim', () => {
  // Every class is exercised, but `graphify_hint` is carried at an optional tier:
  // a P0 record may never claim it, so pinning it at P0 here would assert the
  // opposite of the mandatory-floor rule rather than the preservation rule.
  const records = ORIENTATION_AUTHORITY_CLASSES.map((authorityClass, index) =>
    rec({
      recordId: `rec_${index}`,
      priority: authorityClass === 'graphify_hint' ? 'P5' : 'P0',
      authorityClass,
      inclusionReasons: authorityClass === 'graphify_hint' ? ['structural_hint'] : ['active_task'],
    }));
  const value = ok(compileOrientation(input({
    records,
    limits: { maxBytes: ORIENTATION_MAX_BYTES_CEILING },
  })));
  assert.deepEqual(
    [...value.records].map((r) => r.authorityClass).sort(),
    [...ORIENTATION_AUTHORITY_CLASSES].sort(),
  );
});

// ---------------------------------------------------------------------------
// Digest sensitivity — every ratified ingredient moves the compiled identity
// ---------------------------------------------------------------------------

const BASE_RECORDS: readonly OrientationRecordInput[] = Object.freeze([
  Object.freeze(rec({ recordId: 'plan_active', priority: 'P0', digest: 'b'.repeat(64) }, PROJECT_ID)),
]);

function digestOf(overrides: Partial<OrientationCompileInput>): string {
  return ok(compileOrientation(input({ records: [...BASE_RECORDS], ...overrides }))).digest;
}

test('the project identity participates in the compiled identity', () => {
  const firstId = 'first-project';
  const secondId = 'second-project';
  const digest = 'b'.repeat(64);
  const withFirst = ok(compileOrientation(input({
    projectId: firstId,
    records: [rec({ recordId: 'plan_active', priority: 'P0', digest }, firstId)],
  }))).digest;
  const withSecond = ok(compileOrientation(input({
    projectId: secondId,
    records: [rec({ recordId: 'plan_active', priority: 'P0', digest }, secondId)],
  }))).digest;
  assert.notEqual(withFirst, withSecond);
});

test('the source-state digest participates in the compiled identity', () => {
  assert.notEqual(digestOf({ sourceStateDigest: SOURCE_STATE }), digestOf({ sourceStateDigest: 'sha256:' + 'c'.repeat(64) }));
});

test('the limits profile participates in the compiled identity', () => {
  assert.notEqual(
    digestOf({ limits: { maxBytes: ORIENTATION_DEFAULT_MAX_BYTES } }),
    digestOf({ limits: { maxBytes: ORIENTATION_DEFAULT_MAX_BYTES - 1 } }),
  );
});

test('record version, digest, and inclusion reasons each move the compiled identity', () => {
  const base = rec({ recordId: 'plan_active', priority: 'P0', digest: 'd'.repeat(64) });
  const baseline = ok(compileOrientation(input({ records: [base] }))).digest;
  const byVersion = ok(compileOrientation(input({ records: [{ ...base, version: 2 }] }))).digest;
  const byDigest = ok(compileOrientation(input({ records: [{ ...base, digest: 'e'.repeat(64) }] }))).digest;
  const byReason = ok(compileOrientation(input({
    records: [{ ...base, inclusionReasons: ['active_task', 'blocker'] }],
  }))).digest;

  assert.notEqual(baseline, byVersion);
  assert.notEqual(baseline, byDigest);
  assert.notEqual(baseline, byReason);
  assert.equal(new Set([baseline, byVersion, byDigest, byReason]).size, 4);
});

// ---------------------------------------------------------------------------
// Closed purpose — the unbuilt purposes are refused, never substituted
// ---------------------------------------------------------------------------

test('the unbuilt task and expansion purposes are refused', () => {
  for (const purpose of ['task', 'expansion', 'Orientation', 'ORIENTATION', '']) {
    incomplete(compileOrientation(input({ purpose: purpose as never })));
  }
});

test('a missing purpose is refused rather than defaulted to orientation', () => {
  const bad = input();
  delete (bad as Partial<OrientationCompileInput>).purpose;
  incomplete(compileOrientation(bad));
});

// ---------------------------------------------------------------------------
// RED/GREEN: lifecycle TEXT identity
// ---------------------------------------------------------------------------

test('TEXT identities accepted: representative slugs', () => {
  const validIds = [
    'project-lifecycle-id',
    'my_project',
    'task-001',
    'nous',
    'project_v2',
    'project.with.dots',
    'project:with:colons',
  ];
  for (const id of validIds) {
    const value = ok(compileOrientation(input({
      projectId: id,
      records: [rec({ recordId: 'plan_active', priority: 'P0' }, id)],
    })));
    assert.equal(value.projectId, id);
  }
});

test('TEXT identities rejected: characters or lengths outside worker ID_RE', () => {
  const invalidIds = [
    undefined, '',
    'has spaces',
    'slash/is/forbidden',
    'x'.repeat(161),
    123,
  ];
  for (const id of invalidIds) {
    incomplete(compileOrientation(input({ projectId: id as never })));
  }
});

test('TEXT identity accepts the complete worker character class, including UUID text', () => {
  const validIds = [
    '.', '-starts-with-hyphen', '.starts-with-dot',
    '11111111-2222-3333-4444-555555555555',
    'x'.repeat(160),
  ];
  for (const projectId of validIds) {
    ok(compileOrientation(input({
      projectId,
      records: [rec({ recordId: 'plan_active', priority: 'P0' }, projectId)],
    })));
  }
});

// ---------------------------------------------------------------------------
// RED/GREEN: sha256:<64 hex> source state digest
// ---------------------------------------------------------------------------

test('sourceStateDigest accepted with sha256:<64 hex> prefix', () => {
  const validDigests = [
    'sha256:' + 'a'.repeat(64),
    'sha256:' + '0'.repeat(64),
    'sha256:' + 'f'.repeat(64),
    // A realistic mixed-hex digest, exactly 64 characters.
    'sha256:' + 'abc123def456'.repeat(5) + '0123',
  ];
  for (const digest of validDigests) {
    const value = ok(compileOrientation(input({ sourceStateDigest: digest })));
    assert.equal(value.sourceStateDigest, digest);
  }
});

test('sourceStateDigest rejected: missing prefix, uppercase, wrong length', () => {
  const invalidDigests = [
    undefined, '',
    'a'.repeat(64),               // no sha256: prefix
    'SHA256:' + 'a'.repeat(64),   // uppercase prefix
    'sha256:' + 'A'.repeat(64),   // uppercase hex
    'sha256:' + 'a'.repeat(63),   // too short
    'sha256:' + 'a'.repeat(65),   // too long
    'sha256:' + 'gh'.repeat(32),  // invalid hex chars
    'prefix:' + 'a'.repeat(64),   // wrong prefix
    64,
    {},
  ];
  for (const digest of invalidDigests) {
    incomplete(compileOrientation(input({ sourceStateDigest: digest as never })));
  }
});

// ---------------------------------------------------------------------------
// bindingGeneration and anchorId removed from input/output
// ---------------------------------------------------------------------------

test('bindingGeneration field absent from input keys', () => {
  assert.equal((ORIENTATION_INPUT_KEYS as readonly string[]).includes('bindingGeneration'), false);
});

test('anchorId field absent from input keys', () => {
  assert.equal((ORIENTATION_INPUT_KEYS as readonly string[]).includes('anchorId'), false);
});

test('bindingGeneration field absent from digest fields', () => {
  assert.equal((ORIENTATION_DIGEST_FIELDS as readonly string[]).includes('bindingGeneration'), false);
});

test('anchorId field absent from digest fields', () => {
  assert.equal((ORIENTATION_DIGEST_FIELDS as readonly string[]).includes('anchorId'), false);
});

test('bindingGeneration field absent from compiled output keys', () => {
  assert.equal((COMPILED_ORIENTATION_KEYS as readonly string[]).includes('bindingGeneration'), false);
});

test('anchorId field absent from compiled output keys', () => {
  assert.equal((COMPILED_ORIENTATION_KEYS as readonly string[]).includes('anchorId'), false);
});

test('input without bindingGeneration or anchorId compiles successfully', () => {
  const minimal = {
    projectId: 'project-x',
    purpose: 'orientation' as const,
    sourceStateDigest: 'sha256:' + 'b'.repeat(64),
    records: [rec({ recordId: 'plan_x', priority: 'P0' }, 'project-x')],
  };
  const value = ok(compileOrientation(minimal));
  assert.equal(value.contractVersion, ORIENTATION_COMPILER_CONTRACT);
  // Compiled output should NOT have bindingGeneration or anchorId.
  assert.equal(Object.hasOwn(value, 'bindingGeneration'), false);
  assert.equal(Object.hasOwn(value, 'anchorId'), false);
});

test('an unknown bindingGeneration or anchorId key fails closed', () => {
  // Both fields had no production producer, so they are not merely optional
  // here — they are unknown keys, and an unknown key is refused rather than
  // ignored. A caller that still sets one learns it did nothing.
  incomplete(compileOrientation({
    projectId: 'project-x',
    purpose: 'orientation' as const,
    sourceStateDigest: 'sha256:' + 'b'.repeat(64),
    records: [rec({ recordId: 'plan_x', priority: 'P0' }, 'project-x')],
    bindingGeneration: 7,
  } as never));
  incomplete(compileOrientation({
    projectId: 'project-x',
    purpose: 'orientation' as const,
    sourceStateDigest: 'sha256:' + 'b'.repeat(64),
    records: [rec({ recordId: 'plan_x', priority: 'P0' }, 'project-x')],
    anchorId: 'task_anchor',
  } as never));
});

// ---------------------------------------------------------------------------
// Redefinition of context_incomplete — foreign, unknown-key, out of bounds
// ---------------------------------------------------------------------------

test('a non-object request is refused', () => {
  for (const bad of [null, undefined, 'orientation', 42, true, [], () => {}]) {
    incomplete(compileOrientation(bad as never));
  }
});

test('a missing project identity is refused', () => {
  const bad = input();
  delete (bad as Partial<OrientationCompileInput>).projectId;
  incomplete(compileOrientation(bad));
});

test('a missing source-state digest is refused', () => {
  const bad = input();
  delete (bad as Partial<OrientationCompileInput>).sourceStateDigest;
  incomplete(compileOrientation(bad));
});

test('records must be a plain, dense array of plain objects', () => {
  incomplete(compileOrientation(input({ records: undefined as never })));
  incomplete(compileOrientation(input({ records: 'plan' as never })));
  incomplete(compileOrientation(input({ records: { 0: rec({ recordId: 'a', priority: 'P0' }) } as never })));
  incomplete(compileOrientation(input({ records: [null] as never })));
  incomplete(compileOrientation(input({ records: [42] as never })));
  // A hole must be refused, never read as an absent record.
  const sparse: unknown[] = [rec({ recordId: 'a', priority: 'P0' })];
  sparse.length = 3;
  incomplete(compileOrientation(input({ records: sparse as never })));
});

test('an unknown key anywhere in the request fails closed', () => {
  incomplete(compileOrientation({ ...input(), tokenBackend: 'bpe' } as never));
  incomplete(compileOrientation({ ...input(), maxTokens: 8000 } as never));
  incomplete(compileOrientation(input({
    records: [{ ...rec({ recordId: 'a', priority: 'P0' }), body: 'raw source text' } as never],
  })));
  incomplete(compileOrientation(input({
    limits: { maxBytes: ORIENTATION_DEFAULT_MAX_BYTES, maxTokens: 100 } as never,
  })));
});

test('an off-vocabulary priority, authority class, or inclusion reason fails closed', () => {
  incomplete(compileOrientation(input({ records: [rec({ recordId: 'a', priority: 'P7' as never })] })));
  incomplete(compileOrientation(input({ records: [rec({ recordId: 'a', priority: 'p0' as never })] })));
  incomplete(compileOrientation(input({
    records: [rec({ recordId: 'a', priority: 'P0', authorityClass: 'certain_truth' as never })],
  })));
  incomplete(compileOrientation(input({
    records: [rec({ recordId: 'a', priority: 'P0', inclusionReasons: ['because_i_said_so' as never] })],
  })));
  // Prototype members must not resolve as vocabulary members.
  incomplete(compileOrientation(input({
    records: [rec({ recordId: 'a', priority: 'constructor' as never })],
  })));
  incomplete(compileOrientation(input({
    records: [rec({ recordId: 'a', priority: 'P0', authorityClass: 'toString' as never })],
  })));
});

test('inclusion reasons must be a non-empty bounded plain array', () => {
  incomplete(compileOrientation(input({ records: [rec({ recordId: 'a', priority: 'P0', inclusionReasons: [] })] })));
  incomplete(compileOrientation(input({
    records: [rec({ recordId: 'a', priority: 'P0', inclusionReasons: 'active_task' as never })],
  })));
  incomplete(compileOrientation(input({
    records: [rec({
      recordId: 'a',
      priority: 'P0',
      inclusionReasons: Array.from({ length: ORIENTATION_REASON_MAX + 1 }, () => 'active_task' as OrientationInclusionReason),
    })],
  })));
});

test('a malformed record identity, version, or digest is refused', () => {
  incomplete(compileOrientation(input({ records: [rec({ recordId: '' as never, priority: 'P0' })] })));
  incomplete(compileOrientation(input({ records: [rec({ recordId: 'has spaces', priority: 'P0' })] })));
  incomplete(compileOrientation(input({ records: [rec({ recordId: 'a', priority: 'P0', version: 0 })] })));
  incomplete(compileOrientation(input({ records: [rec({ recordId: 'a', priority: 'P0', version: 1.5 })] })));
  incomplete(compileOrientation(input({ records: [rec({ recordId: 'a', priority: 'P0', version: '1' as never })] })));
  incomplete(compileOrientation(input({ records: [rec({ recordId: 'a', priority: 'P0', digest: 'A'.repeat(64) })] })));
  incomplete(compileOrientation(input({ records: [rec({ recordId: 'a', priority: 'P0', digest: 'short' })] })));
});

test('a record count past the cap is refused rather than silently trimmed', () => {
  const records = Array.from({ length: ORIENTATION_RECORD_MAX + 1 }, (_, index) =>
    rec({ recordId: `rec_${index}`, priority: 'P0' }));
  incomplete(compileOrientation(input({ records })));
});

test('a byte bound outside the ratified range is refused', () => {
  for (const maxBytes of [0, -1, 1.5, ORIENTATION_MIN_MAX_BYTES - 1, ORIENTATION_MAX_BYTES_CEILING + 1, '4096', Number.NaN]) {
    incomplete(compileOrientation(input({ limits: { maxBytes: maxBytes as never } })));
  }
  // The exact endpoints are inside the range.
  ok(compileOrientation(input({ limits: { maxBytes: ORIENTATION_MIN_MAX_BYTES } })));
  ok(compileOrientation(input({ limits: { maxBytes: ORIENTATION_MAX_BYTES_CEILING } })));
});

test('an absent limits profile compiles against the declared default', () => {
  const value = ok(compileOrientation(input()));
  assert.equal(value.limits.maxBytes, ORIENTATION_DEFAULT_MAX_BYTES);
});

test('a request carrying no mandatory record cannot compile execution context', () => {
  // Optional tiers alone are not orientation: without P0 there is no project,
  // task, acceptance, or stop condition to be oriented against.
  incomplete(compileOrientation(input({ records: [] })));
  incomplete(compileOrientation(input({
    records: [rec({ recordId: 'hint', priority: 'P5', authorityClass: 'graphify_hint', inclusionReasons: ['structural_hint'] })],
  })));
  incomplete(compileOrientation(input({
    records: [rec({ recordId: 'evidence', priority: 'P3', authorityClass: 'evidence_metadata', inclusionReasons: ['evidence_freshness'] })],
  })));
});

test('a record belonging to another project is rejected, never compiled as precedent', () => {
  incomplete(compileOrientation(input({
    records: [
      rec({ recordId: 'plan_active', priority: 'P0' }),
      rec({ recordId: 'foreign', priority: 'P2', projectId: OTHER_PROJECT_ID, authorityClass: 'normative_knowledge', inclusionReasons: ['exact_knowledge'] }),
    ],
  })));
  // Even a foreign record in a droppable tier is refused: exclusion by budget
  // is not the same act as rejecting an identity that is not ours.
  incomplete(compileOrientation(input({
    records: [
      rec({ recordId: 'plan_active', priority: 'P0' }),
      rec({ recordId: 'foreign_hint', priority: 'P6', projectId: OTHER_PROJECT_ID, authorityClass: 'graphify_hint', inclusionReasons: ['related_context'] }),
    ],
  })));
});
