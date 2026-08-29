import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applySupersession,
  collectReachableDependents,
  planFrontierStep,
  validDependentId,
  STALE_REQUIRES_REVALIDATION,
  type DecisionDependencyEdge,
  type StoredDecisionAuthority,
} from '../invalidation.js';

function edge(decisionId: string, kind: DecisionDependencyEdge['dependentKind'], id: string): DecisionDependencyEdge {
  return { decisionId, dependentKind: kind, dependentId: id };
}

function authority(decisionId: string, overrides: Partial<StoredDecisionAuthority> = {}): StoredDecisionAuthority {
  return {
    decisionId,
    eventId: `evt-${decisionId}`,
    supersedesDecisionId: null,
    supersededByDecisionId: null,
    state: 'active',
    rationale: `rationale-${decisionId}`,
    ...overrides,
  };
}

function ids(result: ReturnType<typeof collectReachableDependents>): string[] {
  assert.equal(result.ok, true);
  if (!result.ok) return [];
  return result.invalidated.map((item) => item.dependentId);
}

test('acyclic traversal keeps deterministic kind-then-id order and marks every dependent stale', () => {
  const edges = [
    edge('DEC-001', 'plan', 'plan-1'),
    edge('DEC-001', 'decision', 'DEC-002'),
    edge('DEC-002', 'evidence', 'ev-1'),
  ];
  const result = collectReachableDependents(edges, 'DEC-001');
  assert.equal(result.ok, true);
  if (!result.ok) return;
  // 'decision' < 'plan' lexicographically, so DEC-002 precedes plan-1 at the first level.
  assert.deepEqual(result.invalidated.map((item) => item.dependentId), ['DEC-002', 'plan-1', 'ev-1']);
  assert.ok(result.invalidated.every((item) => item.state === STALE_REQUIRES_REVALIDATION));
});

test('unrelated root returns an empty invalidation set rather than failing', () => {
  const result = collectReachableDependents([edge('DEC-001', 'plan', 'plan-1')], 'DEC-999');
  assert.deepEqual(ids(result), []);
});

test('a diamond is a DAG, not a cycle; each distinct edge is kept but expanded once', () => {
  const edges = [
    edge('DEC-001', 'decision', 'DEC-002'),
    edge('DEC-001', 'decision', 'DEC-003'),
    edge('DEC-002', 'decision', 'DEC-004'),
    edge('DEC-003', 'decision', 'DEC-004'),
    edge('DEC-004', 'evidence', 'ev-1'),
  ];
  const result = collectReachableDependents(edges, 'DEC-001');
  assert.equal(result.ok, true);
  if (!result.ok) return;
  // DEC-004 is reachable through two authorities: identity is the edge, so both rows survive.
  assert.deepEqual(
    result.invalidated.map((item) => `${item.decisionId}->${item.dependentId}`),
    ['DEC-001->DEC-002', 'DEC-001->DEC-003', 'DEC-002->DEC-004', 'DEC-003->DEC-004', 'DEC-004->ev-1'],
  );
  // ...but DEC-004 is expanded only once, so ev-1 is not duplicated.
  assert.equal(result.invalidated.filter((item) => item.dependentId === 'ev-1').length, 1);
});

test('a decision that depends on itself is rejected as a cycle', () => {
  const result = collectReachableDependents([edge('DEC-001', 'decision', 'DEC-001')], 'DEC-001');
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error, 'dependency_cycle:DEC-001->DEC-001');
});

test('a two-node dependency cycle is rejected with a deterministic path', () => {
  const edges = [
    edge('DEC-001', 'decision', 'DEC-002'),
    edge('DEC-002', 'decision', 'DEC-001'),
    edge('DEC-002', 'evidence', 'ev-1'),
  ];
  const result = collectReachableDependents(edges, 'DEC-001');
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error, 'dependency_cycle:DEC-001->DEC-002->DEC-001');
});

test('cycle rejection is deterministic across edge input order', () => {
  // DEC-001 has two decision children, each closing a different cycle, so the
  // reported cycle depends on adjacency ordering rather than input order.
  const edges = [
    edge('DEC-001', 'decision', 'DEC-002'),
    edge('DEC-001', 'decision', 'DEC-003'),
    edge('DEC-002', 'decision', 'DEC-001'),
    edge('DEC-003', 'decision', 'DEC-001'),
  ];
  const expected = { ok: false, error: 'dependency_cycle:DEC-001->DEC-002->DEC-001' };
  assert.deepEqual(collectReachableDependents(edges, 'DEC-001'), expected);
  assert.deepEqual(collectReachableDependents([...edges].reverse(), 'DEC-001'), expected);
  assert.deepEqual(
    collectReachableDependents([edges[2], edges[0], edges[3], edges[1]], 'DEC-001'),
    expected,
  );
});

test('ordering is total for ids that localeCompare treats as equal', () => {
  // Precomposed vs decomposed forms compare equal under localeCompare, so without a
  // raw tie-break the emitted order (and any reported cycle path) would vary.
  const precomposed = 'DEC-é';
  const decomposed = 'DEC-é';
  const edges = [edge('DEC-001', 'decision', precomposed), edge('DEC-001', 'decision', decomposed)];
  const forward = collectReachableDependents(edges, 'DEC-001');
  const reversed = collectReachableDependents([...edges].reverse(), 'DEC-001');
  assert.deepEqual(forward, reversed);
  assert.deepEqual(ids(forward), [decomposed, precomposed].sort());
});

test('a long cycle path is reported truncated so the error string stays bounded', () => {
  const edges: DecisionDependencyEdge[] = [];
  for (let index = 0; index < 5000; index += 1) {
    edges.push(edge(`DEC-${index}`, 'decision', `DEC-${index + 1}`));
  }
  edges.push(edge('DEC-5000', 'decision', 'DEC-0'));
  const result = collectReachableDependents(edges, 'DEC-0');
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.match(result.error, /^dependency_cycle:DEC-0->/);
  // Path is DEC-0..DEC-5000 plus the repeated DEC-0 = 5002 nodes; 19 shown + 1 tail = 4982 elided.
  assert.match(result.error, /->\.\.\.\(4982\)->DEC-0$/);
  assert.ok(result.error.length < 500, `error string not bounded: ${result.error.length}`);
});

test('a cycle outside the blast radius does not reject the traversal', () => {
  const edges = [
    edge('DEC-001', 'plan', 'plan-1'),
    edge('DEC-100', 'decision', 'DEC-200'),
    edge('DEC-200', 'decision', 'DEC-100'),
  ];
  assert.deepEqual(ids(collectReachableDependents(edges, 'DEC-001')), ['plan-1']);
});

test('maxDepth admits the exact bound and fails closed one hop beyond it', () => {
  const edges = [
    edge('DEC-001', 'decision', 'DEC-002'),
    edge('DEC-002', 'decision', 'DEC-003'),
    edge('DEC-003', 'evidence', 'ev-1'),
  ];
  assert.deepEqual(ids(collectReachableDependents(edges, 'DEC-001', { maxDepth: 3 })), ['DEC-002', 'DEC-003', 'ev-1']);

  const tooDeep = collectReachableDependents(edges, 'DEC-001', { maxDepth: 2 });
  assert.equal(tooDeep.ok, false);
  if (tooDeep.ok) return;
  assert.equal(tooDeep.error, 'dependency_depth_exceeded:2');
});

test('maxNodes admits the exact bound and fails closed rather than truncating the blast radius', () => {
  const edges = [
    edge('DEC-001', 'plan', 'plan-1'),
    edge('DEC-001', 'plan', 'plan-2'),
    edge('DEC-001', 'plan', 'plan-3'),
  ];
  assert.deepEqual(ids(collectReachableDependents(edges, 'DEC-001', { maxNodes: 3 })), ['plan-1', 'plan-2', 'plan-3']);

  const tooWide = collectReachableDependents(edges, 'DEC-001', { maxNodes: 2 });
  assert.equal(tooWide.ok, false);
  if (tooWide.ok) return;
  assert.equal(tooWide.error, 'dependency_nodes_exceeded:2');
});

test('non-positive or non-integer bounds fail closed instead of silently disabling the bound', () => {
  const edges = [edge('DEC-001', 'plan', 'plan-1')];
  for (const bounds of [{ maxDepth: 0 }, { maxDepth: -1 }, { maxNodes: 0 }, { maxNodes: 1.5 }, { maxDepth: Number.NaN }]) {
    const result = collectReachableDependents(edges, 'DEC-001', bounds);
    assert.equal(result.ok, false, `expected ${JSON.stringify(bounds)} to fail closed`);
    if (result.ok) continue;
    assert.equal(result.error, 'invalid_traversal_bounds');
  }
});

test('omitted bounds stay unbounded so existing callers keep their behavior', () => {
  const edges: DecisionDependencyEdge[] = [];
  for (let index = 0; index < 500; index += 1) {
    edges.push(edge(`DEC-${index}`, 'decision', `DEC-${index + 1}`));
  }
  const result = collectReachableDependents(edges, 'DEC-0');
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.invalidated.length, 500);
});

test('applySupersession still returns the reachable dependents when the graph is acyclic', () => {
  const applied = applySupersession({
    decisions: [authority('DEC-001')],
    edges: [edge('DEC-001', 'plan', 'plan-1'), edge('DEC-001', 'decision', 'DEC-002'), edge('DEC-002', 'evidence', 'ev-1')],
    replacement: { decisionId: 'DEC-003', rationale: 'replaces', supersedesId: 'DEC-001', dependents: [] },
    eventId: 'evt-3',
  });
  assert.equal(applied.ok, true);
  if (!applied.ok) return;
  assert.deepEqual(applied.invalidated.map((item) => item.dependentId), ['DEC-002', 'plan-1', 'ev-1']);
});

test('applySupersession fails closed on a dependency cycle instead of silently tolerating it', () => {
  const applied = applySupersession({
    decisions: [authority('DEC-001')],
    edges: [edge('DEC-001', 'decision', 'DEC-002'), edge('DEC-002', 'decision', 'DEC-001')],
    replacement: { decisionId: 'DEC-003', rationale: 'replaces', supersedesId: 'DEC-001', dependents: [] },
    eventId: 'evt-3',
  });
  assert.equal(applied.ok, false);
  if (applied.ok) return;
  assert.equal(applied.error, 'dependency_cycle:DEC-001->DEC-002->DEC-001');
});

test('applySupersession forwards explicit traversal bounds and fails closed when exceeded', () => {
  const input = {
    decisions: [authority('DEC-001')],
    edges: [edge('DEC-001', 'decision', 'DEC-002'), edge('DEC-002', 'evidence', 'ev-1')],
    replacement: { decisionId: 'DEC-003', rationale: 'replaces', supersedesId: 'DEC-001', dependents: [] },
    eventId: 'evt-3',
  };
  const bounded = applySupersession({ ...input, bounds: { maxDepth: 1 } });
  assert.equal(bounded.ok, false);
  if (bounded.ok) return;
  assert.equal(bounded.error, 'dependency_depth_exceeded:1');

  const unbounded = applySupersession(input);
  assert.equal(unbounded.ok, true);
});

// ---------------------------------------------------------------------------
// E5 resumable traversal (NOUS_EVIDENCE_SPEC §6): "Reaching a bound records
// `invalidation_pending` and resumes in a later invocation; affected dependents
// cannot remain current merely because traversal is incomplete."
//
// collectReachableDependents fails CLOSED on an exceeded bound, which is the
// right answer for a supersession that must know its whole blast radius before
// it commits. It is the wrong answer for a bounded worker pass: refusing means
// a large-but-legitimate radius can never be invalidated at all.
//
// The resumable unit is ONE NODE'S ADJACENCY PAGE, not a whole traversal. A
// walker that stopped only at node boundaries would have to finish whatever
// adjacency it started, and `decision_dependency_edges` accumulates across
// payloads and producers — so one decision's adjacency is bounded by nothing a
// single payload declared. Paging inside a node is what makes a budget real.
// ---------------------------------------------------------------------------

test('a frontier step marks at most its budget and reports where to resume', () => {
  const page = [
    edge('DEC-001', 'evidence', 'ev-1'),
    edge('DEC-001', 'evidence', 'ev-2'),
    edge('DEC-001', 'evidence', 'ev-3'),
  ];
  // The caller fetches budget+1 rows; the extra row is the "there is more"
  // sentinel and must NOT be marked.
  const step = planFrontierStep({ page, budget: 2 });
  assert.equal(step.ok, true);
  if (!step.ok) return;

  assert.deepEqual(step.marks.map((mark) => mark.dependentId), ['ev-1', 'ev-2']);
  assert.ok(step.marks.every((mark) => mark.state === STALE_REQUIRES_REVALIDATION));
  // A keyset, not an offset: it names the last row actually marked, so the next
  // page resumes strictly after it even if a lower-sorting edge is inserted.
  assert.deepEqual(step.cursor, { dependentKind: 'evidence', dependentId: 'ev-2' });
});

test('a page that fits its budget exhausts the node and asks for no continuation', () => {
  const step = planFrontierStep({
    page: [edge('DEC-001', 'evidence', 'ev-1'), edge('DEC-001', 'plan', 'plan-1')],
    budget: 5,
  });
  assert.equal(step.ok, true);
  if (!step.ok) return;
  assert.equal(step.marks.length, 2);
  assert.equal(step.cursor, null, 'an unfilled page means the adjacency is finished');

  // An empty page is finished too, even though it marks nothing — otherwise a
  // leaf node would be re-fetched forever.
  const empty = planFrontierStep({ page: [], budget: 5 });
  assert.equal(empty.ok, true);
  if (!empty.ok) return;
  assert.deepEqual(empty.marks, []);
  assert.equal(empty.cursor, null);
});

test('only decision-kind dependents are discovered as new frontier nodes, deduplicated', () => {
  const step = planFrontierStep({
    page: [
      edge('DEC-001', 'decision', 'DEC-002'),
      edge('DEC-001', 'evidence', 'ev-1'),
      edge('DEC-001', 'knowledge', 'k-1'),
      edge('DEC-001', 'decision', 'DEC-003'),
    ],
    budget: 10,
  });
  assert.equal(step.ok, true);
  if (!step.ok) return;
  // Leaves are marked but never expanded; only decisions continue the walk.
  assert.equal(step.marks.length, 4);
  assert.deepEqual(step.discovered, ['DEC-002', 'DEC-003']);
});

test('a dependent past the budget is neither marked nor discovered', () => {
  // The overrun this function exists to prevent: the sentinel row is a decision,
  // so admitting it would ALSO widen the frontier beyond what was marked.
  const step = planFrontierStep({
    page: [edge('DEC-001', 'decision', 'DEC-002'), edge('DEC-001', 'decision', 'DEC-003')],
    budget: 1,
  });
  assert.equal(step.ok, true);
  if (!step.ok) return;
  assert.deepEqual(step.marks.map((mark) => mark.dependentId), ['DEC-002']);
  assert.deepEqual(step.discovered, ['DEC-002'], 'an unmarked row must not enter the frontier');
  assert.deepEqual(step.cursor, { dependentKind: 'decision', dependentId: 'DEC-002' });
});

test('the frontier step preserves the caller ordering rather than re-sorting it', () => {
  // The cursor is fed back as a keyset predicate in the DATABASE's ordering.
  // Re-sorting here under JavaScript collation would make that predicate skip
  // or repeat rows, so a page must be consumed exactly as delivered.
  const page = [
    edge('DEC-001', 'evidence', 'ev-B'),
    edge('DEC-001', 'evidence', 'ev-a'),
    edge('DEC-001', 'evidence', 'ev-C'),
  ];
  const step = planFrontierStep({ page, budget: 2 });
  assert.equal(step.ok, true);
  if (!step.ok) return;
  assert.deepEqual(step.marks.map((mark) => mark.dependentId), ['ev-B', 'ev-a']);
  assert.deepEqual(step.cursor, { dependentKind: 'evidence', dependentId: 'ev-a' });
});

test('a malformed adjacency row fails closed instead of reading as a finished page', () => {
  // Genuinely corrupt rows only. A dependent id merely OUTSIDE the decision-id
  // charset (`docs/q3.md`, `a b`) is not corrupt — it is storable today, and
  // refusing it here is what wedged the resumable lane. See the id-space tests.
  for (const malformed of [
    [{ decisionId: 'DEC-001', dependentKind: 'nonsense', dependentId: 'x' }],
    [{ decisionId: 'DEC-001', dependentKind: 'evidence', dependentId: '' }],
    [{ decisionId: 'DEC-001', dependentKind: 'evidence', dependentId: 'a'.repeat(161) }],
    [{ decisionId: 'DEC-001', dependentKind: 'evidence', dependentId: String.fromCodePoint(0x1d11e).repeat(161) }],
    [{ decisionId: '', dependentKind: 'evidence', dependentId: 'ev-1' }],
    [{ decisionId: 'a b', dependentKind: 'evidence', dependentId: 'ev-1' }],
    [null],
  ] as unknown as DecisionDependencyEdge[][]) {
    assert.equal(
      planFrontierStep({ page: malformed, budget: 4 }).ok,
      false,
      JSON.stringify(malformed),
    );
  }

  // A non-positive or non-integer budget is a caller bug, not an empty page.
  for (const budget of [0, -1, 1.5, Number.NaN]) {
    assert.equal(planFrontierStep({ page: [], budget }).ok, false, String(budget));
  }
});

// ---------------------------------------------------------------------------
// Identifier space. Decision ids and dependent ids are deliberately ASYMMETRIC,
// and reading them as symmetric is what wedges the resumable lane: a traversal
// validator stricter than what the system durably stores cannot read the row,
// so the radius cannot close, so the cursor never advances again.
// ---------------------------------------------------------------------------

test('a dependent id is bounded by length, not by the decision-id charset', () => {
  // Ordinary identifiers that name things which already exist elsewhere. All
  // are storable today: ingest bounds only length and the edge table has no
  // charset CHECK, so the traversal must be able to read every one of them.
  for (const id of [
    'docs/reports/q3.md',
    'design notes v2',
    'spec#section-4',
    'rapport-trimestriel-café',
    'a/b/c d/e#f',
    'plan-1',
    String.fromCodePoint(0x1d11e).repeat(90),
    String.fromCodePoint(0x1d11e).repeat(160),
    'a'.repeat(160),
  ]) {
    assert.equal(validDependentId(id), true, JSON.stringify(id));
  }

  // Bounds still hold, so an id cannot become an unbounded raw sink.
  for (const id of ['', 'a'.repeat(161), String.fromCodePoint(0x1d11e).repeat(161), 42, null, undefined, {}]) {
    assert.equal(validDependentId(id), false, JSON.stringify(id));
  }

  // Control characters are ADMITTED. Base ingest bounded dependent ids by
  // length alone and the edge table has no charset CHECK, so rows carrying
  // TAB or newline are already durable; refusing them would not remove them,
  // it would only make an over-budget radius unable to read a committed row.
  for (const id of ['a\tb', 'a\nb', 'a\u000bb', 'a\rb', 'a\u001fb', 'a\u007fb']) {
    assert.equal(validDependentId(id), true, JSON.stringify(id));
  }

  // NUL is the one exclusion, and storage is the reason: PostgreSQL refuses
  // NUL inside TEXT (SQLSTATE 22021), so no durable edge can carry one and
  // rejecting it can never orphan a committed row. It is independently
  // necessary because NUL is the separator this module's dedupe keys are
  // joined on — admitting it would let two distinct edges collide into one
  // key and silently drop a dependent from the radius.
  for (const id of ['\u0000', 'a\u0000b', 'a\tb\u0000c']) {
    assert.equal(validDependentId(id), false, JSON.stringify(id));
  }

  // Excluding exactly NUL keeps the NUL-joined composite key injective over
  // every id the predicate admits: two distinct edges cannot share a key.
  const keyed = ['a\tb', 'a', 'b', 'a\nb'];
  const keys = keyed.map((id) => `evidence\u0000${id}\u0000DEC-001`);
  assert.equal(new Set(keys).size, keyed.length);
});

test('the frontier step reads any dependent id the ingest path admits', () => {
  // The regression this pins: these rows are durably storable, so refusing
  // them mid-traversal is fail-STUCK, not fail-closed.
  const page = [
    edge('DEC-001', 'evidence', 'docs/reports/q3.md'),
    edge('DEC-001', 'evidence', 'design notes v2'),
    edge('DEC-001', 'plan', 'rapport-café'),
    edge('DEC-001', 'plan', 'legacy\tid'),
    edge('DEC-001', 'plan', 'legacy\nid'),
  ];
  const step = planFrontierStep({ page, budget: 10 });
  assert.equal(step.ok, true, 'a storable dependent id must be traversable');
  if (!step.ok) return;
  assert.deepEqual(
    step.marks.map((mark) => mark.dependentId),
    ['docs/reports/q3.md', 'design notes v2', 'rapport-café', 'legacy\tid', 'legacy\nid'],
  );

  // The AUTHORITY id keeps the strict charset: Nous mints it and every table
  // storing one pins the same CHECK, so a row failing it is genuinely corrupt.
  const corrupt = planFrontierStep({
    page: [{ decisionId: 'not a decision id', dependentKind: 'evidence', dependentId: 'ev-1' }],
    budget: 4,
  });
  assert.equal(corrupt.ok, false);
});
