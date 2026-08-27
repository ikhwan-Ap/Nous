/**
 * Task-purpose context limits contract — logic suite.
 *
 * Freezes the measured, deterministic `task`-purpose limits profile that Task
 * #479 will consume. There is intentionally no task compiler yet: this suite
 * pins the LIMITS and the pure measurement/accounting law over canonical
 * METADATA-ONLY fixture envelopes, not any compiler behavior.
 *
 * What this suite pins:
 *
 *   - the closed task-purpose limits profile: record count, reasons per record,
 *     min/default/ceiling byte bounds, and the conservative model-neutral token
 *     estimate rule derived only from bytes;
 *   - deterministic canonical serialization and measurement for ALL required
 *     fixture families (small/typical, large, mandatory-heavy, optional-heavy,
 *     drift/conflict, scope-heavy, graphify-hint-heavy, degraded/truncated);
 *   - exact mandatory P0–P2 floor envelope measurement and explicit overflow
 *     behavior (never a silent truncation);
 *   - the optional drop law P6→P5→P4→P3, whole-tier, never sacrificing the
 *     mandatory floor;
 *   - the metadata-only field vocabulary: every record key is a bounded
 *     canonical identity/metadata field, and no raw body/prompt/transcript
 *     field exists anywhere in the vocabulary;
 *   - that the module exports no compiler: no `compileTask`, no capsule
 *     builder, no expansion compiler.
 *
 * No database, no clock, no worker, no route, no host call. Every fixture is
 * built by hand from typed metadata, so this exercises the limits law and
 * nothing else.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TASK_RECORD_MAX,
  TASK_REASON_MAX,
  TASK_MIN_MAX_BYTES,
  TASK_MIN_MAX_CHARS,
  TASK_DEFAULT_MAX_BYTES,
  TASK_DEFAULT_MAX_CHARS,
  TASK_MAX_BYTES_CEILING,
  TASK_MAX_CHARS_CEILING,
  TASK_TOKEN_BYTES_PER_TOKEN,
  TASK_OPTIONAL_DROP_ORDER,
  TASK_MANDATORY_PRIORITIES,
  TASK_PRIORITIES,
  TASK_AUTHORITY_CLASSES,
  TASK_INCLUSION_REASONS,
  TASK_RECORD_KEYS,
  TASK_STATES,
  canonicalTaskRecordBytes,
  canonicalTaskRecordChars,
  estimateTaskTokenCeiling,
  measureTaskFixture,
  type TaskAuthorityClass,
  type TaskInclusionReason,
  type TaskPriority,
  type TaskRecordInput,
  type TaskState,
} from '../task-context-limits.js';

/** Deterministic lowercase hex digest factory, identical bytes for identical n. */
function digest(n: number): string {
  return Array.from({ length: 64 }, (_, i) => '0123456789abcdef'[(n * 7 + i * 13) % 16]).join('');
}

type FixtureRecord = TaskRecordInput & {
  inclusionReasons: TaskInclusionReason[];
};

function mk(
  id: string,
  priority: TaskPriority,
  authorityClass: TaskAuthorityClass,
  reasons: TaskInclusionReason[],
  state: TaskState = 'current',
  maySupportPass?: boolean,
): FixtureRecord {
  return {
    projectId: 'nous.main',
    recordId: id,
    version: 1,
    digest: digest(1),
    priority,
    authorityClass,
    inclusionReasons: reasons,
    state,
    ...(maySupportPass === undefined ? {} : { maySupportPass }),
  };
}

const many = (n: number, f: (i: number) => FixtureRecord) => Array.from({ length: n }, (_, i) => f(i));

// ---------------------------------------------------------------------------
// Fixture families — ALL required, metadata-only.
// ---------------------------------------------------------------------------

function smallTypical(): FixtureRecord[] {
  return [
    mk('task.480.active', 'P0', 'lifecycle_state', ['active_task']),
    ...many(3, (i) => mk(`task.480.criterion.${i}`, 'P0', 'lifecycle_state', ['acceptance_criterion'])),
    ...many(2, (i) => mk(`task.480.scope.${i}`, 'P0', 'lifecycle_state', ['scope_bound'])),
    mk('task.480.stop', 'P0', 'lifecycle_state', ['stop_condition']),
    ...many(2, (i) => mk(`decision.limit.${i}`, 'P1', 'decision', ['governing_decision'])),
    ...many(3, (i) => mk(`knowledge.compiler.${i}`, 'P2', 'normative_knowledge', ['exact_knowledge'])),
    ...many(2, (i) => mk(`evidence.run.${i}`, 'P3', 'evidence_metadata', ['evidence_freshness'])),
    mk('checkpoint.current', 'P4', 'checkpoint_continuity', ['checkpoint_continuity']),
    ...many(2, (i) => mk(`graphify.node.${i}`, 'P5', 'graphify_hint', ['structural_hint'], 'current', false)),
  ];
}

function large(): FixtureRecord[] {
  return [
    mk('task.480.active', 'P0', 'lifecycle_state', ['active_task']),
    ...many(24, (i) => mk(`task.480.criterion.${i}`, 'P0', 'lifecycle_state', ['acceptance_criterion'])),
    ...many(16, (i) => mk(`task.480.scope.${i}`, 'P0', 'lifecycle_state', ['scope_bound'])),
    ...many(8, (i) => mk(`task.480.stop.${i}`, 'P0', 'lifecycle_state', ['stop_condition'])),
    ...many(24, (i) => mk(`decision.govern.${i}`, 'P1', 'decision', ['governing_decision'])),
    ...many(48, (i) => mk(`knowledge.exact.${i}`, 'P2', 'normative_knowledge', ['exact_knowledge'])),
    ...many(48, (i) => mk(`evidence.receipt.${i}`, 'P3', 'evidence_metadata', ['evidence_freshness'])),
    ...many(24, (i) => mk(`checkpoint.cont.${i}`, 'P4', 'checkpoint_continuity', ['checkpoint_continuity'])),
    ...many(48, (i) => mk(`graphify.path.${i}`, 'P5', 'graphify_hint', ['structural_hint'], 'current', false)),
    ...many(59, (i) => mk(`related.summary.${i}`, 'P6', 'descriptive_knowledge', ['related_context'])),
  ];
}

function mandatoryHeavy(): FixtureRecord[] {
  return [
    mk('task.480.active', 'P0', 'lifecycle_state', ['active_task']),
    ...many(64, (i) => mk(`task.480.criterion.${i}`, 'P0', 'lifecycle_state', ['acceptance_criterion'])),
    ...many(32, (i) => mk(`task.480.scope.${i}`, 'P0', 'lifecycle_state', ['scope_bound'])),
    ...many(16, (i) => mk(`task.480.stop.${i}`, 'P0', 'lifecycle_state', ['stop_condition'])),
    ...many(48, (i) => mk(`decision.safety.${i}`, 'P1', 'decision', ['governing_decision'])),
    ...many(64, (i) => mk(`knowledge.exact.${i}`, 'P2', 'normative_knowledge', ['exact_knowledge', 'known_conflict'])),
    ...many(8, (i) => mk(`evidence.receipt.${i}`, 'P3', 'evidence_metadata', ['evidence_freshness'])),
  ];
}

function optionalHeavy(): FixtureRecord[] {
  return [
    mk('task.480.active', 'P0', 'lifecycle_state', ['active_task']),
    ...many(4, (i) => mk(`task.480.criterion.${i}`, 'P0', 'lifecycle_state', ['acceptance_criterion'])),
    ...many(2, (i) => mk(`task.480.scope.${i}`, 'P0', 'lifecycle_state', ['scope_bound'])),
    mk('task.480.stop', 'P0', 'lifecycle_state', ['stop_condition']),
    ...many(2, (i) => mk(`knowledge.exact.${i}`, 'P2', 'normative_knowledge', ['exact_knowledge'])),
    ...many(80, (i) => mk(`evidence.receipt.${i}`, 'P3', 'evidence_metadata', ['evidence_freshness'])),
    ...many(60, (i) => mk(`checkpoint.cont.${i}`, 'P4', 'checkpoint_continuity', ['checkpoint_continuity'])),
    ...many(90, (i) => mk(`graphify.path.${i}`, 'P5', 'graphify_hint', ['structural_hint'], 'current', false)),
    ...many(80, (i) => mk(`related.summary.${i}`, 'P6', 'descriptive_knowledge', ['related_context'])),
  ];
}

function driftConflict(): FixtureRecord[] {
  return [
    mk('task.480.active', 'P0', 'lifecycle_state', ['active_task']),
    ...many(6, (i) => mk(`task.480.criterion.${i}`, 'P0', 'lifecycle_state', ['acceptance_criterion'])),
    ...many(3, (i) => mk(`task.480.scope.${i}`, 'P0', 'lifecycle_state', ['scope_bound'])),
    ...many(2, (i) => mk(`task.480.stop.${i}`, 'P0', 'lifecycle_state', ['stop_condition'])),
    ...many(4, (i) => mk(`task.480.blocker.${i}`, 'P0', 'lifecycle_state', ['blocker'])),
    ...many(12, (i) => mk(`knowledge.conflict.${i}`, 'P2', 'normative_knowledge', ['known_conflict'], 'conflicted')),
    ...many(12, (i) => mk(`observation.drift.${i}`, 'P2', 'implementation_observation', ['implementation_drift'], 'stale')),
    ...many(6, (i) => mk(`evidence.stale.${i}`, 'P3', 'evidence_metadata', ['evidence_freshness', 'live_verification'], 'stale')),
  ];
}

function scopeHeavy(): FixtureRecord[] {
  return [
    mk('task.480.active', 'P0', 'lifecycle_state', ['active_task']),
    ...many(48, (i) => mk(`task.480.scope.read.${i}`, 'P0', 'lifecycle_state', ['scope_bound'])),
    ...many(48, (i) => mk(`task.480.scope.write.${i}`, 'P0', 'lifecycle_state', ['scope_bound'])),
    ...many(24, (i) => mk(`task.480.stop.${i}`, 'P0', 'lifecycle_state', ['stop_condition'])),
    ...many(8, (i) => mk(`task.480.criterion.${i}`, 'P0', 'lifecycle_state', ['acceptance_criterion'])),
    ...many(8, (i) => mk(`decision.safety.${i}`, 'P1', 'decision', ['safety_policy'])),
  ];
}

function graphifyHintHeavy(): FixtureRecord[] {
  return [
    mk('task.480.active', 'P0', 'lifecycle_state', ['active_task']),
    ...many(4, (i) => mk(`task.480.criterion.${i}`, 'P0', 'lifecycle_state', ['acceptance_criterion'])),
    ...many(2, (i) => mk(`task.480.scope.${i}`, 'P0', 'lifecycle_state', ['scope_bound'])),
    mk('task.480.stop', 'P0', 'lifecycle_state', ['stop_condition']),
    ...many(200, (i) => mk(`graphify.path.${i}`, 'P5', 'graphify_hint', ['structural_hint'], 'current', false)),
  ];
}

function degradedTruncated(): FixtureRecord[] {
  return [
    mk('task.480.active', 'P0', 'lifecycle_state', ['active_task']),
    ...many(6, (i) => mk(`task.480.criterion.${i}`, 'P0', 'lifecycle_state', ['acceptance_criterion'])),
    ...many(2, (i) => mk(`task.480.scope.${i}`, 'P0', 'lifecycle_state', ['scope_bound'])),
    mk('task.480.stop', 'P0', 'lifecycle_state', ['stop_condition']),
    ...many(10, (i) => mk(`knowledge.exact.${i}`, 'P2', 'normative_knowledge', ['exact_knowledge'], 'unavailable')),
    ...many(20, (i) => mk(`evidence.gone.${i}`, 'P3', 'evidence_metadata', ['evidence_freshness'], 'unavailable')),
    ...many(20, (i) => mk(`related.summary.${i}`, 'P6', 'descriptive_knowledge', ['related_context'], 'stale')),
  ];
}

const FAMILIES: Record<string, () => FixtureRecord[]> = {
  small_typical: smallTypical,
  large: large,
  mandatory_heavy: mandatoryHeavy,
  optional_heavy: optionalHeavy,
  drift_conflict: driftConflict,
  scope_heavy: scopeHeavy,
  graphify_hint_heavy: graphifyHintHeavy,
  degraded_truncated: degradedTruncated,
};

// ---------------------------------------------------------------------------
// 1–6. The closed limits profile.
// ---------------------------------------------------------------------------

test('task limits profile is closed and internally consistent', () => {
  // 1. Max input record/item count, derived with headroom above the measured
  //    peak (optional_heavy 320) rather than copied from orientation's 256.
  assert.equal(TASK_RECORD_MAX, 384);
  assert.ok(TASK_RECORD_MAX > 320, 'record cap must exceed the measured family peak');

  // 2. Max inclusion reasons per record.
  assert.equal(TASK_REASON_MAX, 16);
  assert.ok(TASK_REASON_MAX >= TASK_INCLUSION_REASONS.length);

  // 3. Min configurable byte bound — floor for meaningful mandatory floors.
  assert.equal(TASK_MIN_MAX_BYTES, 4_096);
  assert.equal(TASK_MIN_MAX_CHARS, 4_096);

  // 4. Default max serialized bytes and characters.
  assert.equal(TASK_DEFAULT_MAX_BYTES, 100_000);
  assert.equal(TASK_DEFAULT_MAX_CHARS, 100_000);

  // 5. Absolute ceilings.
  assert.equal(TASK_MAX_BYTES_CEILING, 262_144);
  assert.equal(TASK_MAX_CHARS_CEILING, 262_144);

  assert.ok(TASK_MIN_MAX_BYTES <= TASK_DEFAULT_MAX_BYTES);
  assert.ok(TASK_DEFAULT_MAX_BYTES <= TASK_MAX_BYTES_CEILING);
  assert.ok(TASK_MIN_MAX_CHARS <= TASK_DEFAULT_MAX_CHARS);
  assert.ok(TASK_DEFAULT_MAX_CHARS <= TASK_MAX_CHARS_CEILING);
});

test('task limits are independently justified, not orientation copies', () => {
  // Orientation freezes 256 / 1_024 / 16KiB / 64KiB. The task purpose carries a
  // heavier mandatory envelope (scope bounds + stop conditions + drift), so the
  // profile is larger by measurement, and each difference is asserted.
  const orientation = {
    recordMax: 256, min: 1_024, def: 16 * 1024, ceil: 64 * 1024,
  };
  assert.notEqual(TASK_RECORD_MAX, orientation.recordMax);
  assert.notEqual(TASK_MIN_MAX_BYTES, orientation.min);
  assert.notEqual(TASK_DEFAULT_MAX_BYTES, orientation.def);
  assert.notEqual(TASK_MAX_BYTES_CEILING, orientation.ceil);
  assert.ok(TASK_DEFAULT_MAX_BYTES > orientation.def, 'task default must cover the heavier measured floor');
});

test('byte and character limits independently constrain non-ASCII metadata', () => {
  const records = [mk('tâsk.unicode', 'P0', 'lifecycle_state', ['active_task'])];
  const bytes = canonicalTaskRecordBytes(records);
  const chars = canonicalTaskRecordChars(records);
  assert.ok(bytes > chars, 'UTF-8 bytes must expose multibyte identities');

  const byteOverflow = measureTaskFixture(records, {
    maxBytes: bytes - 1,
    maxChars: chars,
  });
  assert.equal(byteOverflow.exceedsByteBound, true);

  const charOverflow = measureTaskFixture(records, {
    maxBytes: bytes,
    maxChars: chars - 1,
  });
  assert.equal(charOverflow.exceedsByteBound, true);
});

test('token estimate ceiling is conservative, byte-derived, and model-neutral', () => {
  // One token per UTF-8 byte is intentionally loose but cannot undercount a
  // byte-level tokenization. Any larger divisor would only be an average-case
  // heuristic for a particular vocabulary, not a model-neutral ceiling.
  assert.equal(TASK_TOKEN_BYTES_PER_TOKEN, 1);
  assert.equal(estimateTaskTokenCeiling(0), 0);
  assert.equal(estimateTaskTokenCeiling(1), 1);
  assert.equal(estimateTaskTokenCeiling(3), 3);
  assert.equal(estimateTaskTokenCeiling(4), 4);
  assert.equal(estimateTaskTokenCeiling(300), 300);
  // Byte-for-byte determinism: no tokenizer, model, provider, clock, or env.
  assert.equal(estimateTaskTokenCeiling(92600), 92600);
  assert.equal(estimateTaskTokenCeiling(92600), 92600);
});

// ---------------------------------------------------------------------------
// 7–9. Deterministic measurement/accounting for all fixture families.
// ---------------------------------------------------------------------------

test('every required fixture family measures deterministically', () => {
  const required = [
    'small_typical', 'large', 'mandatory_heavy', 'optional_heavy',
    'drift_conflict', 'scope_heavy', 'graphify_hint_heavy', 'degraded_truncated',
  ];
  assert.deepEqual(Object.keys(FAMILIES).sort(), [...required].sort());

  for (const name of required) {
    const records = FAMILIES[name]();
    const a = measureTaskFixture(records, { maxBytes: TASK_MAX_BYTES_CEILING });
    const b = measureTaskFixture(records, { maxBytes: TASK_MAX_BYTES_CEILING });
    assert.equal(a.totalBytes, b.totalBytes, `${name} must be byte-stable`);
    assert.equal(a.mandatoryBytes, b.mandatoryBytes, `${name} mandatory floor must be byte-stable`);
    assert.equal(a.tokenCeiling, b.tokenCeiling, `${name} token ceiling must be stable`);
    assert.equal(a.considered, records.length, `${name} considered must equal input length`);
    assert.equal(a.mandatory + a.optional, a.considered, `${name} counts must partition exactly`);
  }
});

test('measured family envelopes match the frozen derivation numbers', () => {
  const m = (name: string) => measureTaskFixture(FAMILIES[name](), { maxBytes: TASK_MAX_BYTES_CEILING });

  const small = m('small_typical');
  assert.equal(small.considered, 17);
  assert.equal(small.mandatory, 12);
  assert.equal(small.totalBytes, 4371);
  assert.equal(small.totalChars, 4371);
  assert.equal(small.tokenCeiling, 4371);
  assert.equal(small.fitsDefaultProfile, true);

  const big = m('large');
  assert.equal(big.considered, 300);
  assert.equal(big.mandatory, 121);
  assert.equal(big.totalBytes, 78132);
  assert.equal(big.tokenCeiling, 78132);
  assert.equal(big.fitsDefaultProfile, true);
  assert.equal(big.fitsMaxProfile, true);

  const heavy = m('mandatory_heavy');
  assert.equal(heavy.mandatory, 225);
  assert.ok(heavy.mandatoryBytes > 58_000, 'mandatory-heavy floor must exceed 58KB by measurement');
  assert.equal(heavy.mandatoryBytes, 58550);

  const opt = m('optional_heavy');
  assert.equal(opt.mandatory, 10);
  assert.equal(opt.optional, 310);
  assert.equal(opt.mandatoryBytes, 2550);
  assert.equal(opt.totalBytes, 84640);
  assert.equal(opt.tokenCeiling, 84640);

  const drift = m('drift_conflict');
  assert.equal(drift.considered, 46);
  assert.equal(drift.mandatory, 40);
  assert.equal(drift.conflictedCount, 12);
  assert.equal(drift.staleCount, 18);

  const scope = m('scope_heavy');
  assert.equal(scope.considered, 137);
  assert.equal(scope.mandatory, 137);
  assert.equal(scope.optional, 0);
  assert.equal(scope.mandatoryBytes, 34714);

  const hints = m('graphify_hint_heavy');
  assert.equal(hints.considered, 208);
  assert.equal(hints.graphifyHintWithMaySupportPassFalse, 200);

  const degraded = m('degraded_truncated');
  assert.equal(degraded.considered, 60);
  assert.equal(degraded.mandatory, 20);
  assert.equal(degraded.optional, 40);
  assert.equal(degraded.staleCount, 20);
  assert.equal(degraded.unavailableCount, 30);
});

test('canonical measurement is deterministic and property-insertion independent', () => {
  const records = smallTypical();
  const forward = canonicalTaskRecordBytes(records);
  assert.equal(forward, canonicalTaskRecordBytes(smallTypical()));

  const single = records[0];
  const reordered: Record<string, unknown> = {
    state: single.state,
    inclusionReasons: single.inclusionReasons,
    authorityClass: single.authorityClass,
    priority: single.priority,
    digest: single.digest,
    version: single.version,
    recordId: single.recordId,
    projectId: single.projectId,
  };
  assert.equal(canonicalTaskRecordBytes([reordered as never]), canonicalTaskRecordBytes([single as never]));
});

// ---------------------------------------------------------------------------
// 7. Mandatory P0–P2 floor envelope and explicit overflow.
// ---------------------------------------------------------------------------

test('mandatory floor envelope fits default profile across all families', () => {
  for (const name of Object.keys(FAMILIES)) {
    const m = measureTaskFixture(FAMILIES[name](), { maxBytes: TASK_DEFAULT_MAX_BYTES });
    assert.ok(
      m.mandatoryBytes < TASK_DEFAULT_MAX_BYTES,
      `${name} mandatory floor (${m.mandatoryBytes}) must fit the default profile`,
    );
  }
});

test('overflow is explicit and never a silent truncation', () => {
  const m = measureTaskFixture(mandatoryHeavy(), { maxBytes: 100 });
  assert.equal(m.exceedsByteBound, true);
  // Profile fit describes the original measured envelope, independently from
  // whether this deliberately tiny caller-provided bound overflows.
  assert.equal(m.fitsDefaultProfile, true);
  assert.equal(m.fitsMaxProfile, true);
  // This family contains only optional P3 records. They surrender first, but
  // the mandatory floor remains intact and still exceeds the provided bound.
  assert.equal(m.droppedOptionalCount, m.optional);
  assert.deepEqual(m.droppedPriorities, ['P3']);
  assert.equal(m.mandatoryBytes, 58550);
  assert.equal(m.finalBytes, m.mandatoryBytes);
});

// ---------------------------------------------------------------------------
// 8. Optional drop law P6→P5→P4→P3, whole-tier, mandatory never sacrificed.
// ---------------------------------------------------------------------------

test('drop law is whole-tier, least authoritative first, mandatory untouched', () => {
  assert.deepEqual([...TASK_OPTIONAL_DROP_ORDER], ['P6', 'P5', 'P4', 'P3']);
  assert.deepEqual([...TASK_MANDATORY_PRIORITIES], ['P0', 'P1', 'P2']);
  const optionalPriorities = new Set<TaskPriority>(TASK_OPTIONAL_DROP_ORDER);
  for (const priority of TASK_MANDATORY_PRIORITIES) {
    assert.ok(!optionalPriorities.has(priority));
  }
});

test('tight bound drops P6 then P5 before P4/P3, never mandatory', () => {
  const records = optionalHeavy();
  const p0ThroughP4 = records.filter((record) => !['P5', 'P6'].includes(record.priority));
  const measuredSurvivorBound = canonicalTaskRecordBytes(p0ThroughP4);
  const m = measureTaskFixture(records, {
    maxBytes: measuredSurvivorBound,
    maxChars: measuredSurvivorBound,
  });
  assert.deepEqual(m.droppedPriorities, ['P6', 'P5']);
  assert.ok(m.finalBytes <= measuredSurvivorBound);
  assert.ok(m.finalChars <= measuredSurvivorBound);
  assert.equal(m.droppedOptionalCount, 170);
  for (const priority of TASK_MANDATORY_PRIORITIES) {
    assert.ok(!m.droppedPriorities.includes(priority));
  }
});

// ---------------------------------------------------------------------------
// Metadata-only boundary.
// ---------------------------------------------------------------------------

test('task record vocabulary is metadata-only', () => {
  const forbidden = [
    'body', 'prompt', 'transcript', 'stdout', 'stderr', 'source', 'path',
    'content', 'text', 'message', 'secret', 'token', 'model', 'provider',
  ];
  for (const key of TASK_RECORD_KEYS) {
    assert.equal(typeof key, 'string');
    assert.ok(key.length <= 32, `record key ${key} must stay bounded`);
    for (const f of forbidden) {
      assert.ok(!key.toLowerCase().includes(f), `forbidden field ${f} leaked into ${key}`);
    }
  }
  // The full closed vocabulary, asserted BOTH ways.
  assert.deepEqual([...TASK_RECORD_KEYS], [
    'projectId', 'recordId', 'version', 'digest', 'priority',
    'authorityClass', 'inclusionReasons', 'state', 'maySupportPass',
  ]);
});

test('task vocabularies are closed and shared with the ladder', () => {
  assert.deepEqual([...TASK_PRIORITIES], ['P0', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6']);
  assert.deepEqual([...TASK_AUTHORITY_CLASSES], [
    'lifecycle_state', 'decision', 'normative_knowledge', 'descriptive_knowledge',
    'evidence_metadata', 'implementation_observation', 'checkpoint_continuity', 'graphify_hint',
  ]);
  assert.deepEqual([...TASK_STATES], ['current', 'stale', 'unavailable', 'conflicted']);
  assert.ok(TASK_INCLUSION_REASONS.length === 15);
  assert.deepEqual([...TASK_INCLUSION_REASONS], [
    'active_task', 'acceptance_criterion', 'blocker', 'stop_condition', 'scope_bound',
    'safety_policy', 'governing_decision', 'exact_knowledge', 'known_conflict',
    'implementation_drift', 'evidence_freshness', 'live_verification',
    'checkpoint_continuity', 'structural_hint', 'related_context',
  ]);
});

test('maySupportPass=false is represented for P5 graphify hints', () => {
  const m = measureTaskFixture(graphifyHintHeavy(), { maxBytes: TASK_MAX_BYTES_CEILING });
  assert.equal(m.graphifyHintWithMaySupportPassFalse, 200);
  // Graphify hints can never be part of the mandatory floor.
  assert.ok(!TASK_MANDATORY_PRIORITIES.includes('P5' as never));
});

test('degraded families carry explicit warnings, never silent truncation', () => {
  const m = measureTaskFixture(degradedTruncated(), { maxBytes: TASK_DEFAULT_MAX_BYTES });
  assert.ok(m.warnings.length > 0, 'degraded input must surface explicit warnings');
  assert.ok(m.warnings.some((w) => w.includes('stale')));
  assert.ok(m.warnings.some((w) => w.includes('unavailable')));
  // No record identity ever appears in a warning.
  for (const w of m.warnings) {
    assert.ok(!w.includes('knowledge.exact'), 'warnings must not name record identities');
    assert.ok(!w.includes('evidence.gone'), 'warnings must not name record identities');
  }
});

test('module exports no compiler or capsule builder', async () => {
  // ESM namespace import: assert the forbidden names are genuinely absent.
  const mod = await import('../task-context-limits.js');
  const forbidden = ['compileTask', 'buildTaskCapsule', 'compile', 'buildCapsule', 'expand'];
  for (const name of forbidden) {
    assert.equal((mod as Record<string, unknown>)[name], undefined, `${name} must not exist`);
  }
});
