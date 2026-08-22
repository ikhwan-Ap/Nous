import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applySupersession,
  collectReachableDependents,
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
