/**
 * Project-derived corpus proof — driven by THIS repository's real tracked files.
 *
 * The inventory below is not a fixture. It is produced by asking git for the
 * tracked path set and the canonical blob object id of every entry, so every
 * record measured here is bound to content that is actually committed. If a
 * tracked file changes, its blob id changes, its derived digest changes, and the
 * compiled capsule digest changes with it — which is the invalidation property
 * this suite asserts rather than assumes.
 *
 * WHY BLOB IDS RATHER THAN WORKING-TREE BYTES
 *
 * `core.autocrlf` is true on this workstation, so the bytes on disk differ from
 * the bytes in the object store for every text file. Hashing the working tree
 * would produce a machine-dependent digest and a suite that passes here and
 * fails elsewhere. The blob id is the canonical content identity git already
 * computed, so `sha256(blobId)` is content-determined, collision-resistant, and
 * identical on every checkout of the same commit.
 *
 * ROLE ASSIGNMENT IS DECLARED HERE, MECHANICALLY, AND IS NOT REVIEWED
 *
 * `roleFor` below is the complete classification rule. It reads a path and
 * nothing else. It performs no semantic analysis, consults no model, and no
 * human has reviewed its output. That is exactly why the evaluator it feeds
 * reports `mechanical_unreviewed_role_classification` as an activation blocker:
 * K4's representative-corpus criterion asks for REVIEWED domain/workflow/
 * data-authority/architecture-driver/risk/acceptance records, and a path prefix
 * is not a review. This suite proves a project-DERIVED corpus compiles, bounds,
 * invalidates, and refuses correctly. It does not claim to close that gate.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TASK_DEFAULT_MAX_BYTES,
  TASK_MANDATORY_PRIORITIES,
  TASK_MAX_BYTES_CEILING,
  TASK_MAX_CHARS_CEILING,
  TASK_MIN_MAX_BYTES,
  TASK_OPTIONAL_DROP_ORDER,
  TASK_RECORD_MAX,
  estimateTaskTokenCeiling,
} from '../task-context-limits.js';
import {
  PROJECT_CORPUS_ACTIVATION_BLOCKED_REASONS,
  PROJECT_CORPUS_CONTRACT,
  PROJECT_CORPUS_REFUSING_SHAPES,
  PROJECT_CORPUS_RESERVED_RECORD_IDS,
  PROJECT_CORPUS_SHAPES,
  PROJECT_CORPUS_THRESHOLDS,
  PROJECT_ARTIFACT_ROLES,
  buildProjectCorpusShape,
  evaluateProjectCorpus,
  evaluateProjectCorpusShape,
  proveProjectCorpusInvalidation,
  type ProjectArtifactInput,
  type ProjectArtifactRole,
} from '../project-corpus-evaluation.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');

/**
 * The complete, declared, mechanical classification rule. Path text only.
 * No semantics, no review — see the module note above.
 */
function roleFor(path: string): ProjectArtifactRole {
  if (path === 'AGENTS.md' || path === 'README.md' || path.startsWith('docs/product/')) {
    return 'governance_doc';
  }
  if (path.startsWith('docs/architecture/') || path.startsWith('docs/plans/')) {
    return 'architecture_doc';
  }
  if (path.endsWith('.sql')) return 'schema_migration';
  if (path.includes('/__tests__/') || path.endsWith('.test.ts') || path.endsWith('.test.tsx')) {
    return 'test_source';
  }
  if (path.endsWith('.tsx')) return 'structure_hint';
  if (path.endsWith('.ts')) return 'runtime_source';
  return 'config';
}

/**
 * Read the real tracked inventory once. One git call, no per-file subprocess.
 *
 * `-z` is required, not stylistic: without it git QUOTES any path containing a
 * newline, quote, or non-ASCII byte, and a newline in a path would split one
 * entry into two malformed ones. NUL-delimited output cannot be ambiguous.
 */
function readProjectInventory(): ProjectArtifactInput[] {
  const listing = execFileSync('git', ['ls-files', '-s', '-z'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const artifacts: ProjectArtifactInput[] = [];
  for (const line of listing.split('\0')) {
    if (!line.trim()) continue;
    // `<mode> <oid> <stage>\t<path>`
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const meta = line.slice(0, tab).split(' ');
    const path = line.slice(tab + 1);
    const oid = meta[1];
    if (!/^[0-9a-f]{40}$/.test(oid ?? '')) continue;
    const contentDigest = createHash('sha256').update(oid, 'utf8').digest('hex');
    artifacts.push({
      // Content-addressed and path-free on purpose: an identity built from a
      // repository path would carry filesystem structure into a durable record.
      artifactId: `${roleFor(path)}.${contentDigest.slice(0, 24)}`,
      contentDigest,
      role: roleFor(path),
    });
  }
  return artifacts;
}

const INVENTORY = readProjectInventory();

test('the inventory really comes from this repository and is non-degenerate', () => {
  // Preconditions. Every property below is meaningless over an empty or
  // collapsed inventory, so the suite states the shape of its own input first.
  assert.equal(INVENTORY.length > 400, true, 'tracked inventory is implausibly small');
  assert.equal(
    new Set(INVENTORY.map((artifact) => artifact.contentDigest)).size,
    INVENTORY.length,
    'two tracked files derived the same digest',
  );
  assert.equal(
    new Set(INVENTORY.map((artifact) => artifact.artifactId)).size,
    INVENTORY.length,
    'two tracked files derived the same identity',
  );
  const roles = new Set(INVENTORY.map((artifact) => artifact.role));
  for (const role of PROJECT_ARTIFACT_ROLES) {
    assert.equal(roles.has(role), true, `the real repository produced no ${role} artifact`);
  }
  // The frozen input bound cannot admit this real project whole. That is a
  // finding about the profile, not about the fixture, so it is asserted.
  assert.equal(INVENTORY.length > TASK_RECORD_MAX, true);
});

test('every shape is built only from supplied real artifacts plus a declared floor', () => {
  for (const shape of PROJECT_CORPUS_SHAPES) {
    const built = buildProjectCorpusShape(shape, INVENTORY);
    const supplied = new Map(INVENTORY.map((artifact) => [artifact.artifactId, artifact]));
    assert.equal(built.records.length > 0, true, shape);
    let derived = 0;
    for (const record of built.records) {
      if (built.lifecycleFloorRecordIds.includes(record.recordId)) continue;
      derived += 1;
      const source = supplied.get(record.recordId);
      assert.notEqual(source, undefined, `${shape}: ${record.recordId} is not a tracked artifact`);
      // The digest must be the REAL one, not a value the shape builder invented.
      assert.equal(record.digest, source!.contentDigest, `${shape}:${record.recordId}`);
    }
    assert.equal(derived, built.projectDerivedRecordCount, shape);
    assert.equal(built.projectDerivedRecordCount > 0, true, shape);
    // The floor is lane-declared, and the builder must say so rather than let
    // four synthesized witnesses be counted as project evidence.
    assert.equal(built.lifecycleFloorRecordIds.length, 4, shape);
  }
});

test('the lifecycle floor is bound to real project state even though it is not derived from it', () => {
  const a = buildProjectCorpusShape('task_scoped_slice', INVENTORY);
  // Perturb one real artifact's content. The floor witnesses carry no artifact
  // identity, so a floor that ignored project state would be unchanged here.
  const mutated = INVENTORY.map((artifact, index) => (index === 0
    ? { ...artifact, contentDigest: `${'0'.repeat(63)}1` }
    : artifact));
  const b = buildProjectCorpusShape('task_scoped_slice', mutated);
  const floorA = a.records.filter((record) => a.lifecycleFloorRecordIds.includes(record.recordId));
  const floorB = b.records.filter((record) => b.lifecycleFloorRecordIds.includes(record.recordId));
  assert.equal(floorA.length, 4);
  assert.equal(floorB.length, 4);
  assert.notDeepEqual(
    floorA.map((record) => record.digest),
    floorB.map((record) => record.digest),
    'the declared floor ignored project state',
  );
  // The source-state digest is likewise a statement about the real inventory.
  assert.notEqual(a.sourceStateDigest, b.sourceStateDigest);
  assert.match(a.sourceStateDigest, /^sha256:[a-f0-9]{64}$/);
});

test('compiling shapes report full mandatory recall and perfect provenance precision', () => {
  const evaluation = evaluateProjectCorpus(INVENTORY);
  assert.equal(evaluation.contract, PROJECT_CORPUS_CONTRACT);
  const refusing = new Set<string>(PROJECT_CORPUS_REFUSING_SHAPES);
  let observed = 0;
  for (const item of evaluation.shapes) {
    if (refusing.has(item.shape)) continue;
    observed += 1;
    const { measured } = item;
    assert.equal(measured.compiled, true, item.shape);
    assert.equal(measured.mandatoryRecall, PROJECT_CORPUS_THRESHOLDS.mandatoryRecall, item.shape);
    assert.equal(
      measured.provenancePrecision,
      PROJECT_CORPUS_THRESHOLDS.provenancePrecision,
      item.shape,
    );
    // Precision over an empty set is not a pass. Every compiling shape must
    // actually have carried project-derived records into the capsule.
    assert.equal(measured.compiledProjectDerivedCount! > 0, true, item.shape);
    assert.equal(measured.withinByteCeiling, true, item.shape);
    assert.equal(measured.withinCharCeiling, true, item.shape);
    assert.equal(measured.withinTokenCeiling, true, item.shape);
    assert.equal(measured.bytes! <= measured.limits.maxBytes, true, item.shape);
    // Compared through the frozen token LAW rather than against the byte count.
    // Asserting `tokenCeiling === bytes` hardcodes today's one-token-per-byte
    // divisor into this suite; a legitimate profile change would then fail here
    // for the wrong reason.
    assert.equal(
      measured.tokenCeiling,
      estimateTaskTokenCeiling(measured.bytes!),
      item.shape,
    );
    // The cost proxy is exactly that ceiling, never an independent estimate.
    assert.equal(measured.costProxyTokenCeiling, measured.tokenCeiling, item.shape);
    assert.equal(
      measured.costProxyTokenCeiling,
      estimateTaskTokenCeiling(measured.bytes!),
      item.shape,
    );
  }
  assert.equal(observed > 0, true, 'no shape compiled, so nothing was measured');
});

// The ceiling flags must be derived from the payload, not pinned true. Each is
// recomputed here against the frozen absolute ceilings.
test('byte, char, and token ceiling flags are derived from the compiled payload', () => {
  for (const item of evaluateProjectCorpus(INVENTORY).shapes) {
    const { measured } = item;
    if (!measured.compiled) {
      // A refusal carries no payload, so no ceiling may be claimed as satisfied.
      assert.equal(measured.withinByteCeiling, false, item.shape);
      assert.equal(measured.withinCharCeiling, false, item.shape);
      assert.equal(measured.withinTokenCeiling, false, item.shape);
      continue;
    }
    assert.equal(measured.withinByteCeiling, measured.bytes! <= TASK_MAX_BYTES_CEILING, item.shape);
    assert.equal(measured.withinCharCeiling, measured.chars! <= TASK_MAX_CHARS_CEILING, item.shape);
    assert.equal(
      measured.withinTokenCeiling,
      measured.tokenCeiling! <= estimateTaskTokenCeiling(TASK_MAX_BYTES_CEILING),
      item.shape,
    );
    // hasExecutableBody must track the real payload, not mirror `compiled`.
    assert.equal(
      measured.hasExecutableBody,
      measured.selectedCount! > 0 && measured.capsuleDigest !== null,
      item.shape,
    );
  }
});

// Runtime immutability. A frozen `activationEligible: false` that can be
// reassigned by a consumer is a type-level promise only, and this payload is
// exactly the kind of evidence object a caller might try to "correct".
test('the evaluation is deeply frozen and activationEligible cannot be flipped at runtime', () => {
  const evaluation = evaluateProjectCorpus(INVENTORY);
  assert.equal(Object.isFrozen(evaluation), true);
  assert.equal(Object.isFrozen(evaluation.shapes), true);

  assert.throws(() => {
    (evaluation as { activationEligible: boolean }).activationEligible = true;
  }, TypeError);
  assert.equal(evaluation.activationEligible, false);

  for (const item of evaluation.shapes) {
    assert.equal(Object.isFrozen(item), true, item.shape);
    assert.equal(Object.isFrozen(item.measured), true, item.shape);
    assert.equal(Object.isFrozen(item.activationBlockedReasons), true, item.shape);
    assert.throws(() => {
      (item as { activationEligible: boolean }).activationEligible = true;
    }, TypeError);
    assert.throws(() => {
      (item.activationBlockedReasons as string[]).push('fabricated');
    }, TypeError);
    assert.equal(item.activationEligible, false, item.shape);
  }
});

test('provenance precision is computed against the supplied inventory, not the built records', () => {
  // A precision that re-reads the records it just wrote is a tautology. Feed the
  // evaluator an inventory whose digests were replaced after the shape was
  // built, and precision must FALL rather than stay pinned at 1.
  const { measured } = evaluateProjectCorpusShape('task_scoped_slice', INVENTORY);
  assert.equal(measured.provenancePrecision, 1);

  const foreign = INVENTORY.map((artifact) => ({
    ...artifact,
    contentDigest: createHash('sha256').update(`foreign ${artifact.contentDigest}`, 'utf8').digest('hex'),
  }));
  const stitched = evaluateProjectCorpusShape('task_scoped_slice', INVENTORY, foreign);
  assert.equal(
    stitched.measured.provenancePrecision! < 1,
    true,
    'precision ignored the provenance set it was asked to verify against',
  );
  assert.equal(stitched.measured.provenancePrecision, 0);

  // An UNOBSERVED precision must be `null`, never 1. Reported over an empty set,
  // `1` would read as "everything was attributable" when nothing was checked.
  // Built by hand because no natural shape compiles with an empty derived set:
  // an inventory of exactly one config artifact at the minimum bound still
  // carries the floor, so the derived set is forced empty only when the shape's
  // whole selection is dropped.
  const singleton: ProjectArtifactInput[] = [
    { ...INVENTORY.find((artifact) => artifact.role === 'config')! },
  ];
  const tiny = evaluateProjectCorpusShape('optional_pressure_real', singleton);
  if (tiny.measured.compiledProjectDerivedCount === 0) {
    assert.equal(
      tiny.measured.provenancePrecision,
      null,
      'precision reported a verdict over zero compiled project-derived records',
    );
  }
  // And the general contract, over every shape: a zero derived set never
  // produces a numeric precision.
  for (const item of evaluateProjectCorpus(singleton).shapes) {
    if (item.measured.compiledProjectDerivedCount === 0) {
      assert.equal(item.measured.provenancePrecision, null, item.shape);
    }
  }
});

// MEASURED LIMIT, stated rather than hidden: this corpus has no P4 tier at all.
// No git-tracked artifact is honestly a `checkpoint_continuity` record, and
// minting one to fill the tier would be the fabrication this lane exists to
// avoid. So the drop set observed here is P6 -> P5 -> P3, and the law asserted
// is "a prefix of the frozen order RESTRICTED TO TIERS THE INPUT ACTUALLY HAS".
// A naive prefix assertion would have read P4's absence as an ordering bug.
test('optional tiers surrender whole, in the frozen order, on real records', () => {
  const { measured } = evaluateProjectCorpusShape('optional_pressure_real', INVENTORY);
  assert.equal(measured.compiled, true);
  const built = buildProjectCorpusShape('optional_pressure_real', INVENTORY);
  const present = new Set(built.records.map((record) => record.priority));
  const droppableInOrder = [...TASK_OPTIONAL_DROP_ORDER].filter((tier) => present.has(tier));

  const dropped = [...measured.droppedOptionalPriorities];
  assert.equal(dropped.length > 0, true, 'the pressure shape stopped exercising the drop law');
  assert.deepEqual(dropped, droppableInOrder.slice(0, dropped.length));
  // The disclosed gap, pinned: if a P4 artifact ever enters the corpus this
  // fails, and the comment above must be re-derived rather than quietly stale.
  assert.equal(present.has('P4'), false, 'a P4 tier appeared - re-derive the drop expectations');
  // Whole tiers only.
  const droppedSet = new Set<string>(dropped);
  assert.equal(
    measured.droppedOptionalCount,
    built.records.filter((record) => droppedSet.has(record.priority)).length,
  );
  // Survival is REPORTED, never thresholded: which optional tiers fit is a
  // property of the bound, not a quality claim.
  assert.equal(measured.optionalSurvivalRate! >= 0, true);
  assert.equal(measured.optionalSurvivalRate! < 1, true);
  assert.equal(measured.limits.maxBytes, TASK_MIN_MAX_BYTES);

  // The rate must equal the ACTUAL numerator over the ACTUAL denominator, not a
  // plausible-looking constant. Both are recomputed here from the built shape
  // and the compiled selection.
  const mandatory = new Set<string>(TASK_MANDATORY_PRIORITIES);
  const optionalInput = built.records.filter((record) => !mandatory.has(record.priority));
  const survivors = optionalInput.length - measured.droppedOptionalCount!;
  assert.equal(optionalInput.length > 0, true, 'no optional denominator to divide by');
  assert.equal(measured.optionalSurvivalRate, survivors / optionalInput.length);
});

// The ratio invariant on the REAL inventory: whatever the rate turns out to be,
// it must equal its own numerator over its own denominator.
test('optional survival always equals its real numerator over its real denominator', () => {
  const mandatory = new Set<string>(TASK_MANDATORY_PRIORITIES);
  let checked = 0;

  for (const shape of PROJECT_CORPUS_SHAPES) {
    const { measured } = evaluateProjectCorpusShape(shape, INVENTORY);
    if (!measured.compiled || measured.optionalSurvivalRate === null) continue;
    const built = buildProjectCorpusShape(shape, INVENTORY);
    const optionalInput = built.records.filter((record) => !mandatory.has(record.priority));
    if (optionalInput.length === 0) continue;
    checked += 1;

    const survivors = optionalInput.length - measured.droppedOptionalCount!;
    assert.equal(
      measured.optionalSurvivalRate,
      survivors / optionalInput.length,
      `${shape}: survival rate does not match its own numerator/denominator`,
    );
    assert.equal(survivors >= 0, true, shape);
    assert.equal(survivors <= optionalInput.length, true, shape);
  }
  assert.equal(checked > 0, true, 'no shape exposed an optional survival rate');
});

// A PARTIAL survival case — strictly inside (0, 1) — because the real inventory
// only ever produces the ENDPOINTS: every optional tier survives, or every tier
// present is dropped. An endpoint-only metric is indistinguishable from a
// boolean flag, so the fraction is proven on a constructed inventory sized to
// land between them: P6 and P5 surrender while P3 survives.
//
// Constructed, and labelled as such. It is NOT presented as representative of
// this project — it exists to exercise arithmetic the real corpus cannot reach.
test('optional survival reports a genuinely partial rate', () => {
  const digestFor = (seed: string) => createHash('sha256').update(seed, 'utf8').digest('hex');
  const make = (role: ProjectArtifactRole, index: number): ProjectArtifactInput => {
    const digest = digestFor(`${role}-${index}`);
    return { artifactId: `${role}.${digest.slice(0, 24)}`, contentDigest: digest, role };
  };
  const constructed: ProjectArtifactInput[] = [
    ...Array.from({ length: 2 }, (_, i) => make('governance_doc', i)),
    ...Array.from({ length: 2 }, (_, i) => make('architecture_doc', i)),
    ...Array.from({ length: 6 }, (_, i) => make('test_source', i)),
    ...Array.from({ length: 2 }, (_, i) => make('structure_hint', i)),
    ...Array.from({ length: 1 }, (_, i) => make('config', i)),
  ];

  const { measured } = evaluateProjectCorpusShape('optional_pressure_real', constructed);
  assert.equal(measured.compiled, true);

  const mandatory = new Set<string>(TASK_MANDATORY_PRIORITIES);
  const built = buildProjectCorpusShape('optional_pressure_real', constructed);
  const optionalInput = built.records.filter((record) => !mandatory.has(record.priority));
  const survivors = optionalInput.length - measured.droppedOptionalCount!;

  // Strictly partial: the whole point of this fixture.
  assert.equal(measured.optionalSurvivalRate! > 0, true, 'rate collapsed to the 0 endpoint');
  assert.equal(measured.optionalSurvivalRate! < 1, true, 'rate collapsed to the 1 endpoint');
  // Exact numerator and denominator, both observed rather than assumed.
  assert.equal(optionalInput.length, 9);
  assert.equal(survivors, 6);
  assert.equal(measured.optionalSurvivalRate, 6 / 9);
  // P3 survived while the two lower tiers surrendered — that is what makes the
  // rate partial rather than an endpoint.
  assert.deepEqual([...measured.droppedOptionalPriorities], ['P6', 'P5']);
  // The cost proxy over this partial selection is still the frozen token law.
  assert.equal(measured.costProxyTokenCeiling, estimateTaskTokenCeiling(measured.bytes!));
});

test('mandatory tiers never surrender on any real shape', async () => {
  const { compileTaskContext } = await import('../task-context-compiler.js');
  const droppable = new Set<string>(TASK_OPTIONAL_DROP_ORDER);
  assert.equal(
    TASK_MANDATORY_PRIORITIES.some((priority) => droppable.has(priority)),
    false,
    'a mandatory tier became droppable',
  );
  const mandatory = new Set<string>(TASK_MANDATORY_PRIORITIES);

  for (const item of evaluateProjectCorpus(INVENTORY).shapes) {
    if (!item.measured.compiled) continue;
    assert.equal(item.measured.mandatoryRecall, 1, item.shape);
    assert.equal(item.measured.p0WitnessRecall, 1, item.shape);

    // Recompute recall INDEPENDENTLY from the compiler output rather than
    // trusting the field. A `mandatoryRecall: 1` literal in the evaluator would
    // satisfy the two assertions above while telling us nothing, so the ratio is
    // derived here from the compiled selection and compared to what was reported.
    const built = buildProjectCorpusShape(item.shape, INVENTORY);
    const { shape: _s, lifecycleFloorRecordIds, projectDerivedRecordCount: _c, ...request } = built;
    const compiled = compileTaskContext(request);
    assert.equal(compiled.ok, true, item.shape);
    if (!compiled.ok) throw new Error(`expected ${item.shape} to compile`);

    const selected = new Set(compiled.value.records.map((record) => record.recordId));
    const expectedMandatory = built.records.filter((record) => mandatory.has(record.priority));
    const survivingMandatory = expectedMandatory.filter((record) => selected.has(record.recordId));
    assert.equal(expectedMandatory.length > 0, true, item.shape);
    assert.equal(
      item.measured.mandatoryRecall,
      survivingMandatory.length / expectedMandatory.length,
      `${item.shape} reported a recall the compiled selection does not support`,
    );

    const survivingFloor = lifecycleFloorRecordIds.filter((id) => selected.has(id));
    assert.equal(
      item.measured.p0WitnessRecall,
      survivingFloor.length / lifecycleFloorRecordIds.length,
      `${item.shape} reported a witness recall the compiled selection does not support`,
    );

    // The witnesses must be counted as records that are actually P0 lifecycle
    // state in the OUTPUT, not merely as ids that appear somewhere. A count that
    // ignored priority/authority would keep reporting 1 even if a witness were
    // compiled at the wrong ladder position.
    const compiledWitnesses = compiled.value.records.filter(
      (record) => lifecycleFloorRecordIds.includes(record.recordId)
        && record.priority === 'P0'
        && record.authorityClass === 'lifecycle_state',
    );
    assert.equal(
      compiledWitnesses.length,
      lifecycleFloorRecordIds.length,
      `${item.shape}: a floor witness did not compile as P0 lifecycle_state`,
    );
    assert.equal(
      item.measured.p0WitnessRecall,
      compiledWitnesses.length / lifecycleFloorRecordIds.length,
      item.shape,
    );
    // Each witness carries exactly one distinct floor reason — the role-distinct
    // requirement the frozen compiler enforces, restated over the output.
    const reasons = compiledWitnesses.flatMap((record) => [...record.inclusionReasons]);
    assert.equal(new Set(reasons).size, 4, `${item.shape}: floor witnesses are not role-distinct`);
  }
});

// DISCLOSED EQUIVALENT MUTANTS — recall below 1 is UNREACHABLE here, and this
// test does not close that.
//
// Mutation testing replaced `mandatoryRecall` (M01) and `p0WitnessRecall` (M02)
// with the literal `1`, and the suite did not notice either. Both were then
// re-confirmed EQUIVALENT rather than merely uncaught: a sweep over every shape
// at inventory sizes 1..70 and every role rotation produced the single distinct
// value `1` for both metrics. The run COUNT is deliberately not quoted — it is a
// property of the sweep parameters, not of the invariant, and a literal would
// rot the moment a shape is added.
//
// The reason is structural, not accidental. `TASK_MANDATORY_PRIORITIES` (P0-P2)
// and `TASK_OPTIONAL_DROP_ORDER` (P6-P3) are disjoint, so the drop law can never
// remove a mandatory record; the frozen compiler refuses rather than compiling
// when a mandatory record is non-current; and it refuses outright unless all
// four role-distinct P0 witnesses are present, so a compiled capsule always
// carries the whole floor.
//
// What the suite DOES pin, and what M02's literal cannot satisfy on its own, is
// that the witnesses are counted from the COMPILED OUTPUT as records that are
// genuinely P0 `lifecycle_state` and carry four distinct floor reasons — see
// 'mandatory tiers never surrender on any real shape'.
//
// Read a green run as "the invariant still holds", never as "partial recall was
// exercised and measured". Closing these properly needs a compiler-level test
// that can force a mandatory drop; a corpus fixture cannot reach it.
test('mandatory recall holds at 1 and its denominator is real', () => {
  const { measured } = evaluateProjectCorpusShape('task_scoped_slice', INVENTORY);
  const built = buildProjectCorpusShape('task_scoped_slice', INVENTORY);
  const mandatoryCount = built.records.filter(
    (record) => (TASK_MANDATORY_PRIORITIES as readonly string[]).includes(record.priority),
  ).length;
  // Precondition: the honest case really is a full-recall case.
  assert.equal(measured.mandatoryRecall, 1);
  assert.equal(mandatoryCount > 0, true);
  // And the ratio has a real denominator rather than being a constant.
  assert.equal(
    measured.selectedCount! >= mandatoryCount,
    true,
    'selection did not even cover the mandatory floor',
  );
  assert.equal(measured.mandatoryFloorCount, mandatoryCount);
});

test('surviving Graphify hints stay P5 and never support PASS on real artifacts', () => {
  const { measured } = evaluateProjectCorpusShape('structure_hint_retained_real', INVENTORY);
  assert.equal(measured.compiled, true);
  // Non-empty precondition stated BEFORE the property, so an all-dropped corpus
  // cannot read as a verified invariant.
  assert.equal(measured.compiledGraphifyHintCount! > 0, true);
  assert.equal(measured.compiledGraphifyHintsAllP5NeverPass, true);

  // And the three-valued contract holds wherever no hint survived.
  let everObserved = false;
  for (const item of evaluateProjectCorpus(INVENTORY).shapes) {
    const value = item.measured.compiledGraphifyHintsAllP5NeverPass;
    if (item.measured.compiledGraphifyHintCount === null
      || item.measured.compiledGraphifyHintCount === 0) {
      assert.equal(value, null, `${item.shape} reported a verdict over zero compiled hints`);
      continue;
    }
    assert.equal(value, true, item.shape);
    everObserved = true;
  }
  assert.equal(everObserved, true, 'the P5/never-PASS invariant was never observed');
});

test('a Graphify hint can never reach a mandatory tier through the corpus', () => {
  for (const shape of PROJECT_CORPUS_SHAPES) {
    const built = buildProjectCorpusShape(shape, INVENTORY);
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

test('a mandatory floor built from real artifacts that will not fit refuses with no body', () => {
  const { measured } = evaluateProjectCorpusShape('mandatory_overflow_real', INVENTORY);
  assert.equal(measured.compiled, false);
  assert.equal(measured.failureCode, 'context_overflow');
  assert.equal(measured.hasExecutableBody, false);
  assert.equal(measured.fallbackClean, true);
  // The refusal is only honest if the real floor genuinely cannot fit.
  assert.equal(measured.mandatoryFloorBytes > measured.limits.maxBytes, true);
  for (const value of [
    measured.selectedCount, measured.bytes, measured.chars, measured.tokenCeiling,
    measured.capsuleDigest, measured.droppedOptionalCount, measured.mandatoryRecall,
    measured.p0WitnessRecall, measured.provenancePrecision, measured.optionalSurvivalRate,
    measured.compiledProjectDerivedCount, measured.compiledGraphifyHintCount,
  ]) {
    assert.equal(value, null);
  }
});

test('the real project cannot be admitted whole and is refused rather than trimmed', () => {
  const { measured } = evaluateProjectCorpusShape('input_bound_refusal_real', INVENTORY);
  assert.equal(measured.compiled, false);
  // Not overflow: the frozen 384-record input bound bites before any byte
  // accounting happens, and the compiler refuses instead of silently truncating.
  assert.equal(measured.failureCode, 'context_incomplete');
  assert.equal(measured.hasExecutableBody, false);
  assert.equal(measured.fallbackClean, true);
  assert.equal(measured.inputRecordCount > TASK_RECORD_MAX, true);
});

test('a source change invalidates the compiled capsule', () => {
  const proof = proveProjectCorpusInvalidation(INVENTORY);
  assert.equal(proof.observedShape, 'task_scoped_slice');
  // Preconditions: both compile, and the mutated artifact really is inside the
  // compiled selection. Without that, an unchanged digest would prove nothing.
  assert.equal(proof.baselineCompiled, true);
  assert.equal(proof.mutatedCompiled, true);
  assert.equal(proof.mutatedRecordWasSelected, true);
  assert.equal(proof.baselineDigest !== proof.mutatedDigest, true);
  assert.equal(proof.invalidationSensitivity, PROJECT_CORPUS_THRESHOLDS.invalidationSensitivity);
  assert.match(proof.baselineDigest!, /^[a-f0-9]{64}$/);
  // A digest that discriminates must also be stable for unchanged input.
  assert.equal(proof.baselineDigest, proof.repeatedBaselineDigest);

  // The reported sensitivity must AGREE with the digests it claims to summarize.
  // A hardcoded `1` satisfies the equality above; it cannot satisfy this, which
  // recomputes the verdict from the two digests the proof actually carries.
  assert.equal(
    proof.invalidationSensitivity,
    proof.baselineDigest !== proof.mutatedDigest ? 1 : 0,
    'reported sensitivity disagrees with the digests in the same proof',
  );
});

// The case that makes `invalidationSensitivity` a MEASUREMENT rather than a
// constant: an inventory so small that the shape's selection contains no
// project-derived record at all. There is then nothing to mutate, the digest
// legitimately does not move, and the honest verdict is 0. Any implementation
// that reports 1 unconditionally fails here.
test('invalidation sensitivity reports 0 when no project record was selected', () => {
  const singleton: ProjectArtifactInput[] = [
    { ...INVENTORY.find((artifact) => artifact.role === 'config')! },
  ];
  const proof = proveProjectCorpusInvalidation(singleton);
  // Precondition: this really is the no-target case, not a compile failure.
  assert.equal(proof.baselineCompiled, true);
  assert.equal(proof.mutatedRecordWasSelected, false);
  assert.equal(proof.baselineDigest, proof.mutatedDigest);
  assert.equal(
    proof.invalidationSensitivity,
    0,
    'sensitivity claimed a change that never happened',
  );
  // The full inventory is the contrasting case, so the two are known distinct.
  assert.equal(proveProjectCorpusInvalidation(INVENTORY).invalidationSensitivity, 1);
});

// The negative half of invalidation: a change OUTSIDE the compiled selection
// must still move the capsule, because the source-state digest covers the whole
// inventory. Without this, "the digest changed" could be satisfied by a proof
// that always reports 1 regardless of what actually happened.
test('invalidation sensitivity distinguishes a real change from no change at all', () => {
  const baseline = evaluateProjectCorpusShape('task_scoped_slice', INVENTORY);
  // Identical inventory: the digest must NOT move.
  const unchanged = evaluateProjectCorpusShape('task_scoped_slice', [...INVENTORY]);
  assert.equal(baseline.measured.capsuleDigest, unchanged.measured.capsuleDigest);

  // One artifact changed anywhere in the project: the digest MUST move, because
  // the source-state digest is taken over the whole inventory.
  const perturbed = INVENTORY.map((artifact, index) => (index === INVENTORY.length - 1
    ? { ...artifact, contentDigest: createHash('sha256').update('perturbed', 'utf8').digest('hex') }
    : artifact));
  const moved = evaluateProjectCorpusShape('task_scoped_slice', perturbed);
  assert.notEqual(
    baseline.measured.capsuleDigest,
    moved.measured.capsuleDigest,
    'a project source change left the capsule digest unmoved',
  );
});

// FINDING 2. The aggregate must report EVERY shape. Every other test in this
// file iterates whatever `evaluateProjectCorpus` happens to return, so a
// silently dropped shape would simply never be examined — the suite would stay
// green while measuring less than it claims.
test('the aggregate reports exactly the declared shape set, in order', () => {
  const evaluation = evaluateProjectCorpus(INVENTORY);
  assert.equal(evaluation.shapes.length, PROJECT_CORPUS_SHAPES.length);
  assert.deepEqual(
    evaluation.shapes.map((item) => item.shape),
    [...PROJECT_CORPUS_SHAPES],
    'the aggregate dropped, reordered, or duplicated a shape',
  );
  // No duplicates hiding a drop behind a repeat of the same length.
  assert.equal(
    new Set(evaluation.shapes.map((item) => item.shape)).size,
    PROJECT_CORPUS_SHAPES.length,
  );
  // Every declared shape is genuinely present, and each carries the contract.
  for (const shape of PROJECT_CORPUS_SHAPES) {
    const item = evaluation.shapes.find((entry) => entry.shape === shape);
    assert.notEqual(item, undefined, `aggregate omitted ${shape}`);
    assert.equal(item!.contract, PROJECT_CORPUS_CONTRACT, shape);
  }
  // Both refusing shapes must survive into the aggregate: they are the only
  // place the refusal branch is observed at all.
  for (const shape of PROJECT_CORPUS_REFUSING_SHAPES) {
    const item = evaluation.shapes.find((entry) => entry.shape === shape)!;
    assert.equal(item.measured.compiled, false, shape);
  }
});

// FINDING 3. `fallbackClean` scans BOTH `error.message` and `error.field`. The
// existing leak probe is caught by the `field` arm, so the `message` arm was
// never proven to do anything. This test isolates it: the precondition asserts
// the leaked token is ABSENT from every `field`, so only the message scan can
// account for the flag going false.
test('fallbackClean catches an identity leaked through error.message specifically', async () => {
  const { compileTaskContext } = await import('../task-context-compiler.js');

  // `context` appears as a whole token in the frozen overflow message
  // ("mandatory task context exceeds the configured bounds") but is not the
  // `field` value that message carries, which is `records`.
  const built = buildProjectCorpusShape('mandatory_overflow_real', INVENTORY);
  const { shape: _s, lifecycleFloorRecordIds: _f, projectDerivedRecordCount: _c, ...request } = built;
  const refusal = compileTaskContext(request);
  assert.equal(refusal.ok, false);
  if (refusal.ok) throw new Error('expected the overflow shape to refuse');

  // Precondition A: the message really does carry `context` as a whole token.
  assert.equal(
    refusal.errors.some((error) => error.message.split(/[^A-Za-z0-9_.-]+/).includes('context')),
    true,
    'precondition: the refusal message no longer contains the probe token',
  );
  // Precondition B: NO error field contains it, so the field arm cannot be what
  // catches this. This is what makes the test specific to the message scan.
  assert.equal(
    refusal.errors.some(
      (error) => error.field !== undefined
        && error.field.split(/[^A-Za-z0-9_.-]+/).includes('context'),
    ),
    false,
    'precondition: the probe token also appears in a field, so this is not message-specific',
  );

  const probe: ProjectArtifactInput[] = [
    { artifactId: 'context', contentDigest: INVENTORY[0].contentDigest, role: 'governance_doc' },
    ...INVENTORY,
  ];
  // Precondition C: the probe record actually reaches the shape.
  assert.equal(
    buildProjectCorpusShape('mandatory_overflow_real', probe).records
      .some((record) => record.recordId === 'context'),
    true,
    'precondition: the probe record must reach the shape',
  );

  const { measured } = evaluateProjectCorpusShape('mandatory_overflow_real', probe);
  assert.equal(measured.compiled, false);
  assert.equal(
    measured.fallbackClean,
    false,
    'an identity present only in error.message was not detected',
  );
});

// FINDING 4. Fields the evaluator REPORTS but nothing previously constrained.
// Pinned as invariants and derivations rather than arbitrary literals, so they
// survive a legitimate fixture change but still fail on a real defect.
test('reported identity and floor accounting fields are derived, not arbitrary', () => {
  const mandatory = new Set<string>(TASK_MANDATORY_PRIORITIES);

  for (const shape of PROJECT_CORPUS_SHAPES) {
    const built = buildProjectCorpusShape(shape, INVENTORY);

    // capsuleId is shape-scoped: two shapes may never share one, or two distinct
    // corpora would claim the same capsule identity.
    assert.equal(built.capsuleId, `capsule-${shape}`, shape);

    // dependencyDigest and sourceStateDigest are both bound to project state and
    // must be DISTINCT from each other — deriving both from the same string
    // would make the dependency digest a redundant alias.
    assert.match(built.dependencyDigest, /^[a-f0-9]{64}$/, shape);
    assert.match(built.sourceStateDigest, /^sha256:[a-f0-9]{64}$/, shape);
    assert.notEqual(built.dependencyDigest, built.sourceStateDigest.slice('sha256:'.length), shape);

    // Both must respond to a project change.
    const perturbed = INVENTORY.map((artifact, index) => (index === 0
      ? { ...artifact, contentDigest: createHash('sha256').update('shift', 'utf8').digest('hex') }
      : artifact));
    const moved = buildProjectCorpusShape(shape, perturbed);
    assert.notEqual(built.dependencyDigest, moved.dependencyDigest, shape);
    assert.notEqual(built.sourceStateDigest, moved.sourceStateDigest, shape);
    // ...and must NOT respond to the shape alone changing the capsule id.
    assert.equal(
      built.sourceStateDigest,
      buildProjectCorpusShape(
        shape === 'task_scoped_slice' ? 'governance_dense_real' : 'task_scoped_slice',
        INVENTORY,
      ).sourceStateDigest,
      'source-state digest leaked the shape into project state',
    );

    const { measured } = evaluateProjectCorpusShape(shape, INVENTORY);

    // mandatoryFloorBytes/Chars/TokenCeiling describe the mandatory INPUT set.
    const mandatoryInput = built.records.filter((record) => mandatory.has(record.priority));
    assert.equal(measured.mandatoryFloorCount, mandatoryInput.length, shape);
    assert.equal(measured.mandatoryFloorBytes > 0, true, shape);
    assert.equal(
      measured.mandatoryFloorTokenCeiling,
      estimateTaskTokenCeiling(measured.mandatoryFloorBytes),
      shape,
    );
    // The floor is a subset of the input, so it can never out-weigh a compiled
    // payload that contains it.
    if (measured.compiled) {
      assert.equal(measured.mandatoryFloorBytes <= measured.bytes!, true, shape);
    }

    // graphifyHintCount counts INPUT hints and must match the built records.
    assert.equal(
      measured.graphifyHintCount,
      built.records.filter((record) => record.authorityClass === 'graphify_hint').length,
      shape,
    );
    // A compiled hint count can never exceed the input hint count.
    if (measured.compiledGraphifyHintCount !== null) {
      assert.equal(
        measured.compiledGraphifyHintCount <= measured.graphifyHintCount,
        true,
        shape,
      );
    }
  }
});

// The governance selection of `task_scoped_slice` is load-bearing: it is the
// shape every "clean case" assertion in this file reads from, so a silent change
// to what it selects would quietly move the meaning of those tests.
test('task_scoped_slice selects a governed, mandatory-dominant slice', () => {
  const built = buildProjectCorpusShape('task_scoped_slice', INVENTORY);
  const floorIds = new Set(built.lifecycleFloorRecordIds);
  const derived = built.records.filter((record) => !floorIds.has(record.recordId));

  // Roles are asserted as a SET, not as counts, so adding a tracked file of an
  // already-present role does not break the test.
  const roles = new Set(derived.map((record) => {
    const source = INVENTORY.find((artifact) => artifact.artifactId === record.recordId)!;
    return source.role;
  }));
  assert.deepEqual(
    [...roles].sort(),
    ['architecture_doc', 'governance_doc', 'runtime_source', 'schema_migration', 'test_source'],
    'the task-scoped slice changed which roles it governs',
  );
  // No structure hints and no config: this shape exists to be the governed one.
  assert.equal(roles.has('structure_hint'), false);
  assert.equal(roles.has('config'), false);

  // Mandatory-dominant by construction, which is why it compiles whole at the
  // default bound with nothing dropped.
  const mandatory = new Set<string>(TASK_MANDATORY_PRIORITIES);
  const mandatoryCount = built.records.filter((record) => mandatory.has(record.priority)).length;
  assert.equal(mandatoryCount > built.records.length / 2, true, 'slice stopped being governed');
  const { measured } = evaluateProjectCorpusShape('task_scoped_slice', INVENTORY);
  assert.equal(measured.droppedOptionalCount, 0);
  assert.equal(measured.limits.maxBytes, TASK_DEFAULT_MAX_BYTES);
});

test('evaluation is byte-identical across repeated runs over the same inventory', () => {
  const first = evaluateProjectCorpus(INVENTORY);
  const second = evaluateProjectCorpus(INVENTORY);
  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  const digests = first.shapes
    .map((item) => item.measured.capsuleDigest)
    .filter((digest): digest is string => digest !== null);
  assert.equal(digests.length > 1, true, 'need at least two capsules to prove discrimination');
  assert.equal(new Set(digests).size, digests.length, 'distinct shapes collapsed onto one digest');
});

test('caller-supplied inventory order changes nothing', () => {
  const forward = evaluateProjectCorpus(INVENTORY);
  const reversed = evaluateProjectCorpus([...INVENTORY].reverse());
  assert.equal(JSON.stringify(forward), JSON.stringify(reversed));
});

test('measurement never implies activation and cannot enable default-on', () => {
  const evaluation = evaluateProjectCorpus(INVENTORY);
  assert.equal(evaluation.activationEligible, false);
  assert.equal(Object.isFrozen(PROJECT_CORPUS_ACTIVATION_BLOCKED_REASONS), true);
  const closed = new Set<string>(PROJECT_CORPUS_ACTIVATION_BLOCKED_REASONS);
  // The two reasons that make the honesty of this whole module checkable.
  assert.equal(closed.has('mechanical_unreviewed_role_classification'), true);
  assert.equal(closed.has('lifecycle_floor_not_project_derived'), true);
  assert.equal(closed.has('human_activation_decision_required'), true);
  // A project-derived corpus must NOT claim the synthetic blocker it no longer
  // has, and must NOT drop the blockers it still does.
  assert.equal(closed.has('synthetic_contract_derived_corpus_only'), false);

  for (const item of evaluation.shapes) {
    assert.equal(item.activationEligible, false, item.shape);
    assert.equal('activationEligible' in item.measured, false, item.shape);
    assert.deepEqual(
      [...item.activationBlockedReasons],
      [...PROJECT_CORPUS_ACTIVATION_BLOCKED_REASONS],
      item.shape,
    );
  }
  // Even the cleanest shape — full recall, perfect precision, nothing dropped —
  // stays ineligible.
  const clean = evaluation.shapes.find((item) => item.shape === 'task_scoped_slice')!;
  assert.equal(clean.measured.mandatoryRecall, 1);
  assert.equal(clean.measured.provenancePrecision, 1);
  assert.equal(clean.measured.droppedOptionalCount, 0);
  assert.equal(clean.measured.limits.maxBytes, TASK_DEFAULT_MAX_BYTES);
  assert.equal(clean.activationEligible, false);
});

test('the module is metadata-only and leaks no body, path, or activation surface', async () => {
  const mod = await import('../project-corpus-evaluation.js') as Record<string, unknown>;
  for (const forbidden of [
    'enableProjectContext', 'setDefaultOn', 'activateProjectCorpus',
    'readProjectFromDisk', 'loadCorpusFromDisk', 'fetchCorpus', 'readEnv',
  ]) {
    assert.equal(mod[forbidden], undefined, forbidden);
  }
  const serialized = JSON.stringify(evaluateProjectCorpus(INVENTORY));
  const haystack = serialized.toLowerCase();
  for (const banned of [
    'prompt', 'transcript', 'stdout', 'stderr', 'secret', 'apikey',
    'password', 'credential', 'bearer',
  ]) {
    assert.equal(haystack.includes(banned), false, banned);
  }
  // No repository path may cross into a record. Identities are content-addressed
  // and the evaluator refuses anything carrying a separator or a drive letter.
  //
  // The scan is scoped to VALUES, not to the whole serialized blob: the contract
  // identity `context_project_corpus/v1` legitimately contains a slash, and a
  // blanket `includes('/')` would fail on it forever while proving nothing. Only
  // the fields a path could actually arrive through are checked.
  assert.equal(/\\/.test(serialized), false, 'a backslash reached the payload');
  assert.equal(/[A-Za-z]:\//.test(serialized), false, 'a drive letter reached the payload');
  for (const shape of PROJECT_CORPUS_SHAPES) {
    for (const record of buildProjectCorpusShape(shape, INVENTORY).records) {
      assert.equal(/[/\\:]/.test(record.recordId), false, `${shape}:${record.recordId}`);
    }
  }
  // Timing is absent from every deterministic value, checked by key.
  const timingKeys = new Set([
    'latencyNs', 'latencyMs', 'durationMs', 'elapsed', 'elapsedMs',
    'hrtime', 'timestamp', 'measuredAt', 'startedAt', 'finishedAt',
  ]);
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (!value || typeof value !== 'object') return;
    for (const [key, nested] of Object.entries(value)) {
      assert.equal(timingKeys.has(key), false, `timing field leaked: ${key}`);
      walk(nested);
    }
  };
  walk(evaluateProjectCorpus(INVENTORY));
});

// CRITICAL REGRESSION. An inventory artifact may not squat a lane floor
// identity. Before the fix, an artifact called `lifecycle.scope` merged with the
// declared witness of the same name, `p0WitnessRecall` reported 2 (a "recall"
// above 1 is not a recall), and the derived/precision/survival metrics silently
// aliased a floor record as project evidence. Refusal is the only honest answer:
// the corpus cannot tell which of the two the caller meant.
test('an artifact colliding with a reserved lane floor identity is refused', () => {
  assert.deepEqual(
    [...PROJECT_CORPUS_RESERVED_RECORD_IDS],
    ['task-486', 'lifecycle.acceptance', 'lifecycle.scope', 'lifecycle.stop'],
  );
  assert.equal(Object.isFrozen(PROJECT_CORPUS_RESERVED_RECORD_IDS), true);

  for (const reserved of PROJECT_CORPUS_RESERVED_RECORD_IDS) {
    const colliding: ProjectArtifactInput[] = [
      { artifactId: reserved, contentDigest: INVENTORY[0].contentDigest, role: 'governance_doc' },
      ...INVENTORY.slice(1),
    ];
    assert.throws(
      () => buildProjectCorpusShape('task_scoped_slice', colliding),
      /reserved lifecycle identity/,
      `accepted an artifact squatting ${reserved}`,
    );
    assert.throws(
      () => evaluateProjectCorpusShape('task_scoped_slice', colliding),
      /reserved lifecycle identity/,
      `evaluation accepted an artifact squatting ${reserved}`,
    );
  }
});

// The property the reservation exists to protect, asserted directly so it holds
// however the floor is later implemented: a recall is a fraction of a set, so it
// can never exceed 1, and the record sets it is computed over must be disjoint.
test('p0WitnessRecall can never exceed 1 and floor records are never counted as project evidence', () => {
  for (const shape of PROJECT_CORPUS_SHAPES) {
    const built = buildProjectCorpusShape(shape, INVENTORY);
    const floorIds = new Set(built.lifecycleFloorRecordIds);

    // Unique-set recall: the floor ids are themselves distinct, and no derived
    // record shares an identity with one.
    assert.equal(floorIds.size, built.lifecycleFloorRecordIds.length, shape);
    const derived = built.records.filter((record) => !floorIds.has(record.recordId));
    assert.equal(
      derived.some((record) => floorIds.has(record.recordId)),
      false,
      `${shape}: a derived record aliased a floor identity`,
    );
    // Every record id in the built shape is unique, so no merge can occur.
    const ids = built.records.map((record) => record.recordId);
    assert.equal(new Set(ids).size, ids.length, `${shape}: duplicate record identity`);

    const { measured } = evaluateProjectCorpusShape(shape, INVENTORY);
    if (!measured.compiled) continue;
    assert.equal(measured.p0WitnessRecall! <= 1, true, `${shape}: witness recall above 1`);
    assert.equal(measured.mandatoryRecall! <= 1, true, `${shape}: mandatory recall above 1`);
    assert.equal(measured.provenancePrecision === null || measured.provenancePrecision <= 1, true, shape);
    assert.equal(
      measured.optionalSurvivalRate === null || measured.optionalSurvivalRate <= 1,
      true,
      shape,
    );
    // The derived count must equal the count of compiled records that are not
    // floor records — never inflated by an aliased witness.
    assert.equal(measured.compiledProjectDerivedCount! <= measured.selectedCount!, true, shape);
  }
});

// Prototype-pollution shaped identities. `__proto__` as a Map/object key is the
// classic accumulator escape, and the corpus builds lookup maps keyed by
// artifact identity.
test('prototype-shaped identities are refused', () => {
  for (const hostile of ['__proto__', 'constructor', 'prototype']) {
    const poisoned: ProjectArtifactInput[] = [
      { ...INVENTORY[0], artifactId: hostile },
      ...INVENTORY.slice(1),
    ];
    assert.throws(
      () => buildProjectCorpusShape('task_scoped_slice', poisoned),
      /reserved lifecycle identity|artifact identity/,
      `accepted prototype-shaped identity ${hostile}`,
    );
  }
});

// A duplicate identity must be refused rather than silently merged by the
// compiler's dedup path, which would collapse two real artifacts into one.
test('a duplicated artifact identity is refused', () => {
  const duplicated: ProjectArtifactInput[] = [INVENTORY[0], ...INVENTORY];
  assert.throws(() => buildProjectCorpusShape('task_scoped_slice', duplicated), /duplicated/);
});

test('an empty or malformed inventory is refused', () => {
  assert.throws(() => buildProjectCorpusShape('task_scoped_slice', []), /non-empty/);
  assert.throws(
    () => buildProjectCorpusShape('task_scoped_slice', [{ ...INVENTORY[0], role: 'nope' as never }]),
    /artifact role/,
  );
  assert.throws(
    () => buildProjectCorpusShape('task_scoped_slice', [null as never]),
    /artifact entry/,
  );
});

// `fallbackClean` scans refusal errors for a record identity. A naive
// `includes` matches a SUBSTRING, so a one-character identity like `d` is found
// inside the fixed compiler message "...exceeds the configured bounds" and the
// flag reports a leak that never happened. The match must be anchored to whole
// identity tokens.
test('fallbackClean is not fooled by a short identity appearing inside fixed prose', () => {
  // The exact false-negative the review found.
  assert.equal('mandatory task context exceeds the configured bounds'.includes('d'), true);

  const { measured } = evaluateProjectCorpusShape('mandatory_overflow_real', INVENTORY);
  assert.equal(measured.compiled, false);
  assert.equal(measured.fallbackClean, true, 'a fixed refusal message was read as an identity leak');

  // And the guard still CATCHES a real leak: an identity that appears in the
  // refusal as a whole token must set the flag false. `records` is the field the
  // frozen compiler names on overflow, so an artifact literally named `records`
  // is the reachable probe — and it is reserved-adjacent, not reserved, so it
  // must be admitted rather than refused.
  //
  // The role must be one the overflow shape actually SELECTS, or the probe
  // record never enters the shape and the guard has nothing to find. That is
  // exactly what a first attempt with a `config` artifact got wrong.
  const probe: ProjectArtifactInput[] = [
    { artifactId: 'records', contentDigest: INVENTORY[0].contentDigest, role: 'governance_doc' },
    ...INVENTORY,
  ];
  assert.equal(
    buildProjectCorpusShape('mandatory_overflow_real', probe).records
      .some((record) => record.recordId === 'records'),
    true,
    'precondition: the probe record must reach the shape',
  );
  const leaky = evaluateProjectCorpusShape('mandatory_overflow_real', probe);
  assert.equal(leaky.measured.compiled, false);
  assert.equal(
    leaky.measured.fallbackClean,
    false,
    'a whole-token identity match in the refusal was not detected',
  );

  // The discriminating case for substring-vs-token. `bound` appears INSIDE the
  // word "bounds" in the fixed overflow message but is not a token of it, so a
  // substring matcher reports a leak here and a token matcher does not.
  assert.equal('mandatory task context exceeds the configured bounds'.includes('bound'), true);
  assert.equal(
    'mandatory task context exceeds the configured bounds'
      .split(/[^A-Za-z0-9_.-]+/).includes('bound'),
    false,
  );
  const substringBait: ProjectArtifactInput[] = [
    { artifactId: 'bound', contentDigest: INVENTORY[0].contentDigest, role: 'governance_doc' },
    ...INVENTORY,
  ];
  const baited = evaluateProjectCorpusShape('mandatory_overflow_real', substringBait);
  assert.equal(baited.measured.compiled, false);
  assert.equal(
    baited.measured.fallbackClean,
    true,
    'a substring that is not a whole token was misreported as an identity leak',
  );
});

// The refusal branch must not claim any payload property. Every one of these
// would be a partial-success remnant leaking through a refusal.
test('a refusal claims no executable body and satisfies no ceiling', () => {
  for (const shape of PROJECT_CORPUS_REFUSING_SHAPES) {
    const { measured } = evaluateProjectCorpusShape(shape, INVENTORY);
    assert.equal(measured.compiled, false, shape);
    // hasExecutableBody must be false — a refusal has no body to execute.
    assert.equal(measured.hasExecutableBody, false, `${shape} claimed an executable body`);
    // No ceiling may be reported as satisfied, because nothing was measured.
    assert.equal(measured.withinByteCeiling, false, `${shape} claimed a byte ceiling`);
    assert.equal(measured.withinCharCeiling, false, `${shape} claimed a char ceiling`);
    assert.equal(measured.withinTokenCeiling, false, `${shape} claimed a token ceiling`);
    assert.equal(measured.costProxyTokenCeiling, null, `${shape} reported a cost proxy`);
  }
});

test('an artifact carrying a path or forbidden text is refused, not sanitized', () => {
  for (const hostile of ['runtime_source.a/b', 'C:/x', 'has space', '', 'x'.repeat(200)]) {
    const poisoned: ProjectArtifactInput[] = [
      { ...INVENTORY[0], artifactId: hostile },
      ...INVENTORY.slice(1),
    ];
    assert.throws(
      () => buildProjectCorpusShape('task_scoped_slice', poisoned),
      /artifact identity/,
      `accepted hostile identity: ${JSON.stringify(hostile)}`,
    );
  }
  const badDigest: ProjectArtifactInput[] = [
    { ...INVENTORY[0], contentDigest: 'NOTHEX' },
    ...INVENTORY.slice(1),
  ];
  assert.throws(() => buildProjectCorpusShape('task_scoped_slice', badDigest), /artifact digest/);
});
