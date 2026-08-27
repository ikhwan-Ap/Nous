import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TASK_AUTHORITY_CLASSES,
  TASK_DEFAULT_MAX_BYTES,
  TASK_DEFAULT_MAX_CHARS,
  TASK_INCLUSION_REASONS,
  TASK_MANDATORY_PRIORITIES,
  TASK_MIN_MAX_BYTES,
  TASK_MIN_MAX_CHARS,
  TASK_OPTIONAL_DROP_ORDER,
  TASK_PRIORITIES,
  TASK_STATES,
} from '../task-context-limits.js';
import {
  TASK_CORPUS_ACTIVATION_BLOCKED_REASONS,
  TASK_CORPUS_CONTRACT,
  TASK_CORPUS_DROP_ORDER,
  TASK_CORPUS_SHAPES,
  buildTaskCorpusShape,
  evaluateTaskCorpus,
  evaluateTaskCorpusShape,
} from '../task-corpus-evaluation.js';

const COMPILING_SHAPES = TASK_CORPUS_SHAPES.filter(
  (shape) => shape !== 'mandatory_overflow_stress',
);

const PRIORITIES = new Set<string>(TASK_PRIORITIES);
const AUTHORITIES = new Set<string>(TASK_AUTHORITY_CLASSES);
const REASONS = new Set<string>(TASK_INCLUSION_REASONS);
const STATES = new Set<string>(TASK_STATES);

test('the corpus is exactly the six contract-derived project shapes', () => {
  assert.deepEqual([...TASK_CORPUS_SHAPES], [
    'minimal_viable_task',
    'standard_governed_task',
    'optional_heavy_graphify',
    'graphify_hints_retained',
    'degraded_conflict_drift',
    'mandatory_overflow_stress',
  ]);
  assert.equal(Object.isFrozen(TASK_CORPUS_SHAPES), true);
});

test('the exported contract and drop order are the frozen values the corpus measures', () => {
  assert.equal(TASK_CORPUS_CONTRACT, 'context_task_corpus/v1');
  // The corpus re-exports the drop order it measures against; it must be the
  // frozen limits value itself, not a hand-copied duplicate that could drift.
  assert.equal(TASK_CORPUS_DROP_ORDER, TASK_OPTIONAL_DROP_ORDER);
  assert.deepEqual([...TASK_CORPUS_DROP_ORDER], ['P6', 'P5', 'P4', 'P3']);
  // Every evaluation stamps that contract, so a consumer can route on it.
  for (const item of evaluateTaskCorpus().shapes) {
    assert.equal(item.contract, TASK_CORPUS_CONTRACT, item.shape);
  }
  assert.equal(evaluateTaskCorpus().contract, TASK_CORPUS_CONTRACT);
});

test('every shape is built only from the frozen closed vocabularies', () => {
  for (const shape of TASK_CORPUS_SHAPES) {
    const built = buildTaskCorpusShape(shape);
    assert.equal(built.records.length > 0, true, shape);
    for (const record of built.records) {
      assert.equal(PRIORITIES.has(record.priority), true, `${shape}:${record.recordId}`);
      assert.equal(AUTHORITIES.has(record.authorityClass), true, `${shape}:${record.recordId}`);
      assert.equal(STATES.has(record.state), true, `${shape}:${record.recordId}`);
      assert.equal(record.inclusionReasons.length > 0, true, `${shape}:${record.recordId}`);
      for (const reason of record.inclusionReasons) {
        assert.equal(REASONS.has(reason), true, `${shape}:${record.recordId}:${reason}`);
      }
    }
  }
});

// Every number asserted below was OBSERVED by running the frozen compiler over
// the shape, never chosen first and then engineered into the fixture.
test('each shape reports the observed compiler accounting', () => {
  const byShape = new Map(evaluateTaskCorpus().shapes.map((item) => [item.shape, item.measured]));

  const minimal = byShape.get('minimal_viable_task')!;
  assert.deepEqual(
    {
      considered: minimal.consideredCount,
      unique: minimal.uniqueCount,
      selected: minimal.selectedCount,
      bytes: minimal.bytes,
      chars: minimal.chars,
      tokenCeiling: minimal.tokenCeiling,
      floorCount: minimal.mandatoryFloorCount,
      floorBytes: minimal.mandatoryFloorBytes,
      dropped: minimal.droppedOptionalCount,
      droppedPriorities: [...minimal.droppedOptionalPriorities],
    },
    {
      considered: 5, unique: 5, selected: 5,
      bytes: 1_266, chars: 1_266, tokenCeiling: 1_266,
      floorCount: 5, floorBytes: 1_266,
      dropped: 0, droppedPriorities: [],
    },
  );

  const standard = byShape.get('standard_governed_task')!;
  assert.deepEqual(
    {
      considered: standard.consideredCount,
      unique: standard.uniqueCount,
      selected: standard.selectedCount,
      bytes: standard.bytes,
      tokenCeiling: standard.tokenCeiling,
      floorCount: standard.mandatoryFloorCount,
      floorBytes: standard.mandatoryFloorBytes,
      dropped: standard.droppedOptionalCount,
      droppedPriorities: [...standard.droppedOptionalPriorities],
    },
    {
      considered: 22, unique: 22, selected: 22,
      bytes: 5_610, tokenCeiling: 5_610,
      floorCount: 19, floorBytes: 4_830,
      dropped: 0, droppedPriorities: [],
    },
  );

  const heavy = byShape.get('optional_heavy_graphify')!;
  assert.deepEqual(
    {
      considered: heavy.consideredCount,
      unique: heavy.uniqueCount,
      selected: heavy.selectedCount,
      bytes: heavy.bytes,
      tokenCeiling: heavy.tokenCeiling,
      floorCount: heavy.mandatoryFloorCount,
      floorBytes: heavy.mandatoryFloorBytes,
      dropped: heavy.droppedOptionalCount,
      droppedPriorities: [...heavy.droppedOptionalPriorities],
      graphifyHints: heavy.graphifyHintCount,
      // 60 hints go in under pressure; none survive. Pinning BOTH numbers is
      // what makes input-vs-output confusion detectable here.
      compiledGraphifyHints: heavy.compiledGraphifyHintCount,
    },
    {
      considered: 116, unique: 116, selected: 12,
      bytes: 3_084, tokenCeiling: 3_084,
      floorCount: 8, floorBytes: 2_045,
      dropped: 104, droppedPriorities: ['P6', 'P5', 'P4'],
      graphifyHints: 60,
      compiledGraphifyHints: 0,
    },
  );

  const retained = byShape.get('graphify_hints_retained')!;
  assert.deepEqual(
    {
      considered: retained.consideredCount,
      unique: retained.uniqueCount,
      selected: retained.selectedCount,
      bytes: retained.bytes,
      tokenCeiling: retained.tokenCeiling,
      floorCount: retained.mandatoryFloorCount,
      floorBytes: retained.mandatoryFloorBytes,
      dropped: retained.droppedOptionalCount,
      droppedPriorities: [...retained.droppedOptionalPriorities],
      inputHints: retained.graphifyHintCount,
      compiledHints: retained.compiledGraphifyHintCount,
    },
    {
      considered: 20, unique: 20, selected: 20,
      bytes: 5_394, tokenCeiling: 5_394,
      floorCount: 8, floorBytes: 2_045,
      dropped: 0, droppedPriorities: [],
      inputHints: 12, compiledHints: 12,
    },
  );

  const degraded = byShape.get('degraded_conflict_drift')!;
  assert.deepEqual(
    {
      considered: degraded.consideredCount,
      unique: degraded.uniqueCount,
      selected: degraded.selectedCount,
      bytes: degraded.bytes,
      tokenCeiling: degraded.tokenCeiling,
      floorCount: degraded.mandatoryFloorCount,
      floorBytes: degraded.mandatoryFloorBytes,
      dropped: degraded.droppedOptionalCount,
      droppedPriorities: [...degraded.droppedOptionalPriorities],
      stale: degraded.droppedStaleCount,
      unavailable: degraded.droppedUnavailableCount,
      conflicted: degraded.droppedConflictedCount,
    },
    {
      considered: 37, unique: 37, selected: 14,
      bytes: 3_763, tokenCeiling: 3_763,
      floorCount: 14, floorBytes: 3_763,
      dropped: 23, droppedPriorities: ['P6', 'P5', 'P4', 'P3'],
      stale: 9, unavailable: 7, conflicted: 7,
    },
  );

  const overflow = byShape.get('mandatory_overflow_stress')!;
  assert.deepEqual(
    {
      compiled: overflow.compiled,
      floorCount: overflow.mandatoryFloorCount,
      floorBytes: overflow.mandatoryFloorBytes,
      bound: overflow.limits.maxBytes,
    },
    { compiled: false, floorCount: 44, floorBytes: 12_014, bound: 4_096 },
  );
  // The stress shape is only honest if its floor genuinely cannot fit.
  assert.equal(overflow.mandatoryFloorBytes > overflow.limits.maxBytes, true);
});

// M4: `optional_heavy_graphify` sits close to the P4 drop boundary - retaining
// P4 would exceed the 4,096-byte bound by only ~40 bytes. That tightness is
// deliberate (it is what makes the shape drop exactly three tiers), but it means
// a small fixture edit could silently flip the drop set and quietly change what
// the corpus proves. This test pins the margin explicitly so such an edit fails
// HERE, with a message naming the cause, instead of surfacing as a confusing
// golden mismatch elsewhere.
test('the P4 drop boundary in optional_heavy_graphify is tight and deliberate', async () => {
  const { canonicalTaskRecordBytes } = await import('../task-context-limits.js');
  const built = buildTaskCorpusShape('optional_heavy_graphify');
  const { measured } = evaluateTaskCorpusShape('optional_heavy_graphify');

  // Observed: dropping P6+P5 alone leaves the selection just OVER the bound,
  // which is precisely why P4 must also surrender.
  const withP4Retained = built.records.filter(
    (record) => record.priority !== 'P6' && record.priority !== 'P5',
  );
  const bytesWithP4 = canonicalTaskRecordBytes(withP4Retained);
  assert.equal(
    bytesWithP4 > built.limits.maxBytes,
    true,
    'P4 no longer needs to drop - the shape stopped exercising a three-tier drop',
  );
  // The margin is small by construction; if it grows large the shape has drifted
  // away from the boundary case it was built to probe.
  const overshoot = bytesWithP4 - built.limits.maxBytes;
  assert.equal(overshoot, 40, 'the measured P4 overshoot changed - re-derive the goldens');
  assert.deepEqual([...measured.droppedOptionalPriorities], ['P6', 'P5', 'P4']);
});

// M2, stated honestly: because TASK_OPTIONAL_DROP_ORDER (P6..P3) and
// TASK_MANDATORY_PRIORITIES (P0..P2) are disjoint, the drop law ALONE cannot pull
// recall below 1. So this test is not a strong probe of the drop law. What it
// does still catch is the compiler failing to emit a mandatory record for some
// other reason - a merge collapsing two identities, a witness renamed out of the
// selection, or a refusal where a compile was expected.
test('every shape that compiles retains its full mandatory floor', () => {
  // The disjointness this test depends on, asserted rather than assumed.
  const droppable = new Set<string>(TASK_OPTIONAL_DROP_ORDER);
  assert.equal(
    TASK_MANDATORY_PRIORITIES.some((priority) => droppable.has(priority)),
    false,
    'a mandatory tier became droppable - the recall guarantee no longer holds',
  );

  for (const shape of COMPILING_SHAPES) {
    const { measured } = evaluateTaskCorpusShape(shape);
    assert.equal(measured.compiled, true, shape);
    assert.equal(measured.p0WitnessRecall, 1, `${shape} dropped a mandatory P0 witness`);
    assert.equal(measured.mandatoryRecall, 1, `${shape} dropped a mandatory record`);
    // Selection must at least cover the whole mandatory floor.
    assert.equal((measured.selectedCount ?? 0) >= measured.mandatoryFloorCount, true, shape);
    // Recall is only meaningful over a non-empty floor.
    assert.equal(measured.mandatoryFloorCount > 0, true, shape);
  }
});

test('optional tiers surrender whole and only in P6 -> P5 -> P4 -> P3 order', () => {
  // Driven by the exported drop order, not a hand-copied literal, so the corpus
  // and the frozen contract cannot silently disagree.
  const order = [...TASK_CORPUS_DROP_ORDER];
  for (const shape of COMPILING_SHAPES) {
    const { measured } = evaluateTaskCorpusShape(shape);
    const dropped = [...measured.droppedOptionalPriorities];
    // Dropped tiers are a prefix of the frozen drop order - no P3 before P6.
    assert.deepEqual(dropped, order.slice(0, dropped.length), shape);
    // Whole tiers only: the dropped count equals every input record in those tiers.
    const built = buildTaskCorpusShape(shape);
    const droppedSet = new Set<string>(dropped);
    const expectedDropped = built.records.filter((record) => droppedSet.has(record.priority));
    assert.equal(measured.droppedOptionalCount, expectedDropped.length, shape);
  }
});

test('degradation is always visible as counts, never silent', () => {
  const { measured } = evaluateTaskCorpusShape('degraded_conflict_drift');
  assert.equal(measured.droppedStaleCount! > 0, true);
  assert.equal(measured.droppedUnavailableCount! > 0, true);
  assert.equal(measured.droppedConflictedCount! > 0, true);
  const total = measured.droppedStaleCount!
    + measured.droppedUnavailableCount!
    + measured.droppedConflictedCount!;

  // The property is: every non-current record that LEFT is accounted for in a
  // named bucket. Scope the expectation to the tiers that actually surrendered,
  // rather than to every non-current record in the fixture - a non-current
  // record in a RETAINED tier is correctly absent from these counts, and the
  // old `total === allNonCurrent` form would fail that correct behavior.
  const built = buildTaskCorpusShape('degraded_conflict_drift');
  const droppedTiers = new Set<string>(measured.droppedOptionalPriorities);
  const degradedThatLeft = built.records.filter(
    (record) => record.state !== 'current' && droppedTiers.has(record.priority),
  ).length;
  assert.equal(total, degradedThatLeft);
  assert.equal(total <= measured.droppedOptionalCount!, true);
  // Guard the guard: this shape must genuinely put degraded records in the
  // dropped tiers, or the equality above is trivially 0 === 0.
  assert.equal(degradedThatLeft > 0, true);
});

// The binding constraint is that a Graphify hint stays P5 and never supports
// PASS *through compilation*. Asserting that over the INPUT fixture is a
// tautology - the builder writes those exact values - so the real assertion has
// to read `compiled.records`. A corpus in which every hint is dropped cannot
// observe the constraint at all: `every([])` is vacuously true.
test('at least one compiled capsule actually retains Graphify hints', async () => {
  const { compileTaskContext } = await import('../task-context-compiler.js');
  const retainedPerShape = new Map<string, number>();
  for (const shape of TASK_CORPUS_SHAPES) {
    const { shape: _shape, ...request } = buildTaskCorpusShape(shape);
    const result = compileTaskContext(request);
    retainedPerShape.set(shape, result.ok
      ? result.value.records.filter((record) => record.authorityClass === 'graphify_hint').length
      : 0);
  }
  const totalRetained = [...retainedPerShape.values()].reduce((sum, count) => sum + count, 0);
  assert.equal(
    totalRetained > 0,
    true,
    `no Graphify hint survives compilation anywhere in the corpus, so the P5/never-PASS invariant is never observed: ${JSON.stringify([...retainedPerShape])}`,
  );
});

test('every compiled Graphify hint stays P5 and never supports PASS', () => {
  let observedHints = 0;
  for (const shape of TASK_CORPUS_SHAPES) {
    const { measured } = evaluateTaskCorpusShape(shape);

    // Read the OUTPUT of compilation, not the fixture we just wrote.
    if (measured.compiledGraphifyHintCount === null) {
      // Shape did not compile at all - nothing to observe, and the module says
      // so with null rather than reporting a vacuous `true`.
      assert.equal(measured.compiled, false, shape);
      assert.equal(measured.compiledGraphifyHintsAllP5NeverPass, null, shape);
      continue;
    }
    if (measured.compiledGraphifyHintCount === 0) {
      // No hint survived selection. That is an honest outcome, but it must NOT
      // masquerade as a verified invariant.
      assert.equal(
        measured.compiledGraphifyHintsAllP5NeverPass,
        null,
        `${shape} reported a verdict over zero compiled hints`,
      );
      continue;
    }
    assert.equal(
      measured.compiledGraphifyHintsAllP5NeverPass,
      true,
      `${shape} compiled a Graphify hint that broke P5/never-PASS`,
    );
    observedHints += measured.compiledGraphifyHintCount;
  }
  // The suite fails if the corpus ever stops exercising the invariant for real.
  assert.equal(observedHints > 0, true, 'the P5/never-PASS invariant was never actually observed');
});

test('the retained-hint shape carries surviving hints into the compiled capsule', async () => {
  const { compileTaskContext } = await import('../task-context-compiler.js');
  const { shape: _shape, ...request } = buildTaskCorpusShape('graphify_hints_retained');
  const result = compileTaskContext(request);
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('expected graphify_hints_retained to compile');

  const compiledHints = result.value.records.filter(
    (record) => record.authorityClass === 'graphify_hint',
  );
  // Non-empty precondition stated before the property, so an empty set can
  // never read as a pass.
  assert.equal(compiledHints.length, 12);
  assert.equal(result.value.droppedOptionalCount, 0, 'nothing may be dropped at the default bound');
  for (const record of compiledHints) {
    assert.equal(record.priority, 'P5', record.recordId);
    assert.equal(record.maySupportPass, false, record.recordId);
  }
  // Every input hint survived: this shape is the retention counterpart to
  // optional_heavy_graphify, where the same hints are dropped under pressure.
  const { measured } = evaluateTaskCorpusShape('graphify_hints_retained');
  assert.equal(measured.graphifyHintCount, 12);
  assert.equal(measured.compiledGraphifyHintCount, 12);
  assert.equal(measured.compiledGraphifyHintsAllP5NeverPass, true);

  // The pressure counterpart still drops every hint, and reports no verdict.
  const heavy = evaluateTaskCorpusShape('optional_heavy_graphify').measured;
  assert.equal(heavy.graphifyHintCount, 60);
  assert.equal(heavy.compiledGraphifyHintCount, 0);
  assert.equal(heavy.compiledGraphifyHintsAllP5NeverPass, null);
});

test('the built fixtures only ever attach maySupportPass to a P5 Graphify hint', () => {
  for (const shape of TASK_CORPUS_SHAPES) {
    const built = buildTaskCorpusShape(shape);
    for (const record of built.records) {
      if (record.authorityClass !== 'graphify_hint') {
        assert.equal(record.maySupportPass, undefined, `${shape}:${record.recordId}`);
        continue;
      }
      assert.equal(record.priority, 'P5', `${shape}:${record.recordId}`);
      assert.equal(record.maySupportPass, false, `${shape}:${record.recordId}`);
    }
  }
});

test('mandatory overflow returns context_overflow with no partial body', () => {
  const { measured } = evaluateTaskCorpusShape('mandatory_overflow_stress');
  assert.equal(measured.compiled, false);
  assert.equal(measured.failureCode, 'context_overflow');
  assert.equal(measured.hasExecutableBody, false);
  // No truncated remnant may leak through any measured field.
  for (const value of [
    measured.selectedCount, measured.bytes, measured.chars, measured.tokenCeiling,
    measured.capsuleDigest, measured.droppedOptionalCount, measured.p0WitnessRecall,
    measured.mandatoryRecall, measured.uniqueCount, measured.consideredCount,
  ]) {
    assert.equal(value, null);
  }
  assert.deepEqual([...measured.droppedOptionalPriorities], []);
});

test('evaluation is byte-identical and digest-stable across repeated runs', () => {
  const first = evaluateTaskCorpus();
  const second = evaluateTaskCorpus();
  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  for (const shape of COMPILING_SHAPES) {
    const a = evaluateTaskCorpusShape(shape).measured.capsuleDigest;
    const b = evaluateTaskCorpusShape(shape).measured.capsuleDigest;
    assert.match(a!, /^[a-f0-9]{64}$/);
    assert.equal(a, b, shape);
  }
});

// The determinism test above proves the digest is STABLE. Stability alone is
// satisfied by a constant, so it is only half the claim. This test proves the
// other half: the digest DISCRIMINATES. Every assertion here fails against a
// `digestFor` that ignores its input, which is the mutation stability cannot see.
//
// Deliberately no literal hex goldens: a legitimate compiler-version bump would
// rotate every digest while leaving the property intact. We pin the property.
test('the capsule digest discriminates - it is not a constant', async () => {
  const { compileTaskContext } = await import('../task-context-compiler.js');

  // 1. Every distinct corpus must get a distinct digest - no collapsing.
  const digests = COMPILING_SHAPES.map(
    (shape) => evaluateTaskCorpusShape(shape).measured.capsuleDigest!,
  );
  // Non-empty precondition: distinctness over 0 or 1 digest proves nothing.
  assert.equal(digests.length, COMPILING_SHAPES.length);
  assert.equal(digests.length > 1, true, 'need at least two corpora to prove discrimination');
  assert.equal(
    new Set(digests).size,
    digests.length,
    'distinct corpora collapsed onto the same capsule digest',
  );

  // 2. The digest must respond to a change that reaches SELECTED content.
  // A version bump on a record that survives selection is the smallest such change.
  {
    const { shape: _shape, records, ...rest } = buildTaskCorpusShape('minimal_viable_task');
    const target = records[records.length - 1];
    const bumped = records.map(
      (record) => (record.recordId === target.recordId
        ? { ...record, version: record.version + 1 }
        : record),
    );
    const before = compileTaskContext({ ...rest, records: [...records] });
    const after = compileTaskContext({ ...rest, records: bumped });
    assert.equal(before.ok, true);
    assert.equal(after.ok, true);
    if (!before.ok || !after.ok) throw new Error('expected both variants to compile');
    // The mutated record must genuinely survive into the selection, otherwise
    // this proves nothing about the selected payload.
    assert.equal(
      after.value.records.some(
        (record) => record.recordId === target.recordId && record.version === target.version + 1,
      ),
      true,
      'the mutated record never reached the compiled selection',
    );
    assert.notEqual(
      before.value.capsuleDigest,
      after.value.capsuleDigest,
      'digest ignored a change to the selected records',
    );
  }

  // 3. The digest must cover the LIMITS even when the selection is byte-identical.
  // Both bounds admit the whole minimal shape, so records are identical and the
  // limits are the only difference - a digest over records alone would collide.
  {
    const { shape: _shape, limits: _limits, records, ...rest } = buildTaskCorpusShape('minimal_viable_task');
    const wide = compileTaskContext({
      ...rest,
      records: [...records],
      limits: { maxBytes: TASK_DEFAULT_MAX_BYTES, maxChars: TASK_DEFAULT_MAX_CHARS },
    });
    const tight = compileTaskContext({
      ...rest,
      records: [...records],
      limits: { maxBytes: TASK_MIN_MAX_BYTES, maxChars: TASK_MIN_MAX_CHARS },
    });
    assert.equal(wide.ok, true);
    assert.equal(tight.ok, true);
    if (!wide.ok || !tight.ok) throw new Error('expected both bounds to compile');
    assert.deepEqual(
      wide.value.records,
      tight.value.records,
      'precondition: both bounds must select exactly the same records',
    );
    assert.notEqual(
      wide.value.capsuleDigest,
      tight.value.capsuleDigest,
      'digest ignored the limits profile',
    );
  }

  // 4. The digest must cover capsule IDENTITY, not just payload.
  {
    const { shape: _shape, capsuleId, ...rest } = buildTaskCorpusShape('minimal_viable_task');
    const original = compileTaskContext({ ...rest, capsuleId });
    const renamed = compileTaskContext({ ...rest, capsuleId: `${capsuleId}-alt` });
    assert.equal(original.ok, true);
    assert.equal(renamed.ok, true);
    if (!original.ok || !renamed.ok) throw new Error('expected both identities to compile');
    assert.notEqual(
      original.value.capsuleDigest,
      renamed.value.capsuleDigest,
      'digest ignored the capsule identity',
    );
  }

  // 5. The request-only identity fields must each be digest-covered.
  //
  // Assertions 1-4 leave a gap: shape-to-shape comparison varies several fields
  // at once, so it cannot attribute discrimination to any single one. Under it, a
  // `digestFor` omitting `capsuleGeneration`, `dependencyDigest`, or
  // `sourceStateDigest` still passed. Perturbing one field at a time, holding
  // every other input byte-identical, makes each omission attributable.
  //
  // `projectId` and `taskId` are deliberately NOT covered here, and cannot be:
  // both are cross-checked against the records (`projectId` is stamped on every
  // record; `taskId` must equal the `active_task` witness's recordId), so
  // perturbing the request alone is refused before any digest is computed, and
  // perturbing the records too changes the record payload -- which is itself
  // digested. Either way the assertion is masked, so a loop entry for them would
  // LOOK like coverage while proving nothing. Verified: with `input.projectId`
  // removed from `digestFor`, the digests still differ, purely via the records.
  // Closing that gap needs a compiler-level test, not a corpus fixture.
  {
    const perturbations: ReadonlyArray<readonly [string, (value: never) => unknown]> = [
      ['capsuleGeneration', (value: number) => value + 1],
      ['dependencyDigest', () => 'b'.repeat(64)],
      ['sourceStateDigest', () => `sha256:${'e'.repeat(64)}`],
    ] as ReadonlyArray<readonly [string, (value: never) => unknown]>;

    for (const [field, perturb] of perturbations) {
      const { shape: _shape, records, ...rest } = buildTaskCorpusShape('minimal_viable_task');
      const next = perturb(rest[field as keyof typeof rest] as never);
      const base = compileTaskContext({ ...rest, records: [...records] });
      // Records are byte-identical across both compiles, so the digest has no
      // route to change other than the perturbed identity field itself.
      const altered = compileTaskContext({ ...rest, records: [...records], [field]: next });
      assert.equal(base.ok, true, `precondition: base must compile for ${field}`);
      assert.equal(altered.ok, true, `precondition: perturbed ${field} must still be valid input`);
      if (!base.ok || !altered.ok) throw new Error(`expected both ${field} variants to compile`);
      // Precondition: the perturbation must actually have changed the identity,
      // otherwise an unchanged digest would prove nothing.
      assert.notDeepEqual(
        base.value[field as keyof typeof base.value],
        altered.value[field as keyof typeof altered.value],
        `precondition: perturbation of ${field} did not change the compiled identity`,
      );
      assert.notEqual(
        base.value.capsuleDigest,
        altered.value.capsuleDigest,
        `digest ignored the identity field ${field}`,
      );
    }
  }
});

test('caller-supplied record order does not change the capsule digest', async () => {
  const { compileTaskContext } = await import('../task-context-compiler.js');
  for (const shape of COMPILING_SHAPES) {
    const { shape: _shape, records, ...rest } = buildTaskCorpusShape(shape);
    const forward = compileTaskContext({ ...rest, records: [...records] });
    const reversed = compileTaskContext({ ...rest, records: [...records].reverse() });
    assert.equal(forward.ok, true, shape);
    assert.equal(reversed.ok, true, shape);
    if (!forward.ok || !reversed.ok) throw new Error(`expected ${shape} to compile`);
    assert.equal(forward.value.capsuleDigest, reversed.value.capsuleDigest, shape);
    assert.deepEqual(forward.value.records, reversed.value.records, shape);
    assert.equal(
      evaluateTaskCorpusShape(shape).measured.capsuleDigest,
      forward.value.capsuleDigest,
      shape,
    );
  }
});

test('measurement never implies activation and cannot enable default-on', () => {
  const corpus = evaluateTaskCorpus();
  assert.equal(corpus.activationEligible, false);
  assert.equal(Object.isFrozen(TASK_CORPUS_ACTIVATION_BLOCKED_REASONS), true);
  assert.equal(TASK_CORPUS_ACTIVATION_BLOCKED_REASONS.length > 0, true);
  const closed = new Set<string>(TASK_CORPUS_ACTIVATION_BLOCKED_REASONS);
  assert.equal(closed.has('human_activation_decision_required'), true);
  assert.equal(closed.has('synthetic_contract_derived_corpus_only'), true);

  for (const item of corpus.shapes) {
    // Measured and activation are separate fields; a good measurement never
    // upgrades eligibility.
    assert.equal(item.activationEligible, false, item.shape);
    assert.equal('activationEligible' in item.measured, false, item.shape);
    // Every shape must name the FULL closed blocked-reason set - an evaluation
    // may never quietly shorten the list of reasons activation is withheld.
    assert.deepEqual(
      [...item.activationBlockedReasons],
      [...TASK_CORPUS_ACTIVATION_BLOCKED_REASONS],
      item.shape,
    );
    for (const reason of item.activationBlockedReasons) {
      assert.equal(closed.has(reason), true, `${item.shape}:${reason}`);
    }
  }
  // Even the fully-recalled, zero-drop shape stays ineligible.
  const clean = corpus.shapes.find((item) => item.shape === 'minimal_viable_task')!;
  assert.equal(clean.measured.p0WitnessRecall, 1);
  assert.equal(clean.measured.droppedOptionalCount, 0);
  assert.equal(clean.activationEligible, false);
});

test('the module is pure metadata-only and exposes no activation or I/O surface', async () => {
  const mod = await import('../task-corpus-evaluation.js') as Record<string, unknown>;
  for (const forbidden of [
    'enableTaskContext', 'setDefaultOn', 'activateTaskContext', 'readEnv',
    'loadCorpusFromDisk', 'fetchCorpus', 'cacheTaskCorpus', 'resolveTaskCorpus',
  ]) {
    assert.equal(mod[forbidden], undefined, forbidden);
  }
  // No raw bodies, prompts, secrets, or free-form narrative in the payload.
  // Scanned case-INSENSITIVELY: `Bearer`, `bearer`, and `BEARER` are the same
  // leak, and a case-sensitive scan would wave through `Prompt` or `APIKEY`.
  const serialized = JSON.stringify(evaluateTaskCorpus());
  const haystack = serialized.toLowerCase();
  for (const banned of [
    'prompt', 'transcript', 'stdout', 'stderr', 'secret', 'apikey',
    'password', 'credential', 'bearer',
  ]) {
    assert.equal(haystack.includes(banned), false, banned);
  }
  // Latency is deliberately absent from every deterministic result. Checked by
  // KEY, not substring: `no_latency_gate` is a legitimate blocked-reason value,
  // and banning the substring would forbid naming the gap we must disclose.
  const timingKeys = new Set([
    'latencyNs', 'latencyMs', 'durationMs', 'elapsed', 'elapsedMs',
    'hrtime', 'timestamp', 'measuredAt', 'startedAt', 'finishedAt',
  ]);
  const seenKeys = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [key, nested] of Object.entries(value)) {
      seenKeys.add(key);
      assert.equal(timingKeys.has(key), false, `timing field leaked: ${key}`);
      walk(nested);
    }
  };
  walk(evaluateTaskCorpus());
  assert.equal(seenKeys.has('measured'), true);
  assert.equal(seenKeys.has('activationEligible'), true);
  assert.equal(serialized.length > 0, true);
});
