import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decisionIdempotencyKey,
  isTransientInvalidationFailure,
  projectPendingDecisionInvalidations,
  type DecisionDependencyEdgeRow,
} from '../decision-invalidation-worker.js';
import {
  PROJECT_ID,
  event,
  ledgerClient,
  ratifiedPayload,
  seedChain,
} from './decision-invalidation-worker.fixtures.js';
// ---------------------------------------------------------------------------
// E5 resumable `invalidation_pending` (NOUS_EVIDENCE_SPEC §6): "Reaching a bound
// records `invalidation_pending` and resumes in a later invocation; affected
// dependents cannot remain current merely because traversal is incomplete."
//
// The bound here caps the BLAST RADIUS of one supersession, which is a different
// axis from the batch `limit` that caps how many EVENTS a run consumes. A radius
// larger than one pass must not fail the event, and must not advance the cursor
// past it until the radius is closed.
// ---------------------------------------------------------------------------
test('a fresh worker run completes a cascade interrupted before its cursor commit', async () => {
  // The replacement authority, predecessor mark, and stale-dependent edge form
  // one cascade. Interrupt after the predecessor mark, then construct a fresh
  // worker run over the same durable state: the interrupted transaction must
  // leave no partial cascade for replay to mistake as complete.
  const client = ledgerClient({
    events: [event('2', ratifiedPayload('DEC-002', { supersedesId: 'DEC-001' }))],
  });
  client.authorities.set(PROJECT_ID, [{
    projectId: PROJECT_ID,
    decisionId: 'DEC-001',
    eventId: '1',
    idempotencyKey: decisionIdempotencyKey(PROJECT_ID, 'DEC-001'),
    state: 'active',
    supersedesDecisionId: null,
    supersededByDecisionId: null,
    rationale: 'Original decision',
  }]);
  client.edges.set(PROJECT_ID, [{
    projectId: PROJECT_ID,
    dependentKind: 'plan',
    dependentId: 'plan-1',
    decisionId: 'DEC-001',
    state: 'active',
  }]);

  const originalQuery = client.query;
  let interrupted = false;
  client.query = async (sql: string, params: unknown[] = []) => {
    const result = await originalQuery(sql, params);
    if (!interrupted && /UPDATE decision_authority_store[\s\S]*SET state = 'superseded'/.test(sql.trim())) {
      interrupted = true;
      throw new Error('simulated mid-cascade interruption');
    }
    return result;
  };

  const interruptedRun = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100,
  });
  assert.equal(interruptedRun.ok, false, 'the injected interruption must abort the first run');
  assert.equal(client.cursor.get(PROJECT_ID), '0', 'an interrupted cascade must not advance its cursor');

  const resumed = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100,
  });
  assert.equal(resumed.ok, true, `fresh worker run failed: ${resumed.ok ? '' : resumed.error}`);
  if (!resumed.ok) return;
  assert.equal(resumed.decisionsApplied, 1, 'the replacement event must replay after rollback');
  assert.equal(client.cursor.get(PROJECT_ID), '2', 'the completed cascade advances the cursor once');
  assert.equal(
    client.edges.get(PROJECT_ID)?.find((edge) => edge.dependentId === 'plan-1')?.state,
    'stale_requires_revalidation',
    'replay must complete the downstream invalidation rather than dedupe a partial cascade',
  );
});

test('a radius larger than the pass bound persists durable invalidation_pending instead of failing the event', async () => {
  const client = ledgerClient({
    events: [event('4', ratifiedPayload('DEC-004', { supersedesId: 'DEC-001' }))],
  });
  seedChain(client);

  const first = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: 1,
  });
  assert.equal(first.ok, true, `first pass failed: ${first.ok ? '' : first.error}`);
  if (!first.ok) return;

  // The pass did real work and DISCLOSED that the radius is incomplete.
  assert.equal(first.invalidationPending, true, 'an incomplete radius must be disclosed, not reported as complete');
  assert.ok(first.invalidated >= 1, 'a bounded pass must still mark what it reached');

  // Durable, not in-memory: the frontier survives for a later invocation.
  const pending = client.pending.get(PROJECT_ID);
  assert.ok(pending, 'the frontier must be persisted, or a restart would lose it');
  assert.equal(pending.eventId, '4', 'the pending row must name the event whose radius is open');
  const frontier = [...client.pendingNodes.values()].filter((node) => node.state === 'pending');
  assert.ok(frontier.length > 0, 'an incomplete radius must persist a non-empty frontier');

  // The cursor must NOT pass an event whose radius is still open — doing so
  // would leave the unreached dependents readable as current forever.
  assert.equal(client.cursor.get(PROJECT_ID), '0', 'an open radius must not advance the cursor past its event');

  // What WAS reached is already non-current. Incomplete traversal never means
  // "still current".
  const staled = (client.edges.get(PROJECT_ID) ?? []).filter((e) => e.state === 'stale_requires_revalidation');
  assert.ok(staled.length >= 1, 'dependents reached by a bounded pass are stale immediately');
});

test('a second pass continues from the durable frontier without rescanning, then a third is idempotent', async () => {
  const client = ledgerClient({
    events: [event('4', ratifiedPayload('DEC-004', { supersedesId: 'DEC-001' }))],
  });
  seedChain(client);

  const first = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: 1,
  });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.invalidationPending, true);
  const visitedOf = (): string[] => [...client.pendingNodes.values()]
    .filter((node) => node.state === 'visited').map((node) => node.decisionId);
  assert.ok(visitedOf().length > 0, 'the first pass must record what it already expanded');

  // Drive passes until the radius closes. Each one must make progress.
  let passes = 1;
  let last = first;
  while (last.invalidationPending && passes < 10) {
    const before = visitedOf();
    const next = await projectPendingDecisionInvalidations({
      projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: 1,
    });
    assert.equal(next.ok, true, `pass ${passes + 1} failed: ${next.ok ? '' : next.error}`);
    if (!next.ok) return;
    // NO RESCAN: the visited set only grows while the radius is open, so no
    // expanded decision is ever walked twice. (It vanishes with the root row
    // once the radius closes, which is the point at which it is no longer
    // needed — the marks are already durable.)
    if (next.invalidationPending) {
      const after = visitedOf();
      for (const id of before) {
        assert.ok(after.includes(id), `pass ${passes + 1} must not forget expanded decision ${id}`);
      }
    }
    last = next;
    passes += 1;
  }

  assert.equal(last.invalidationPending, false, 'continuation must eventually close the radius');
  assert.ok(passes >= 2, 'a bounded radius must genuinely require more than one pass');

  // COMPLETE RADIUS. Every dependent the exhaustive walk would reach is stale.
  const edges = client.edges.get(PROJECT_ID) ?? [];
  for (const dependentId of ['DEC-002', 'DEC-003', 'plan-1']) {
    assert.equal(
      edges.find((e) => e.dependentId === dependentId)?.state,
      'stale_requires_revalidation',
      `${dependentId} must be non-current once the radius closes`,
    );
  }

  // Only once the radius is closed may the cursor advance past the event.
  assert.equal(client.cursor.get(PROJECT_ID), '4', 'a closed radius releases the cursor');
  // And the durable pending row is cleared rather than left to be replayed.
  assert.equal(client.pending.get(PROJECT_ID), undefined, 'a closed radius must clear its frontier');
  assert.equal(client.pendingNodes.size, 0, 'closing a radius must cascade its frontier nodes away');

  // A third pass over settled state is inert: no new work, no regression.
  const third = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: 1,
  });
  assert.equal(third.ok, true);
  if (!third.ok) return;
  assert.equal(third.invalidationPending, false);
  assert.equal(third.invalidated, 0, 'an idempotent third pass must mark nothing new');
  assert.equal(client.cursor.get(PROJECT_ID), '4', 'an idempotent pass must not move the cursor');
  for (const dependentId of ['DEC-002', 'DEC-003', 'plan-1']) {
    assert.equal(
      edges.find((e) => e.dependentId === dependentId)?.state,
      'stale_requires_revalidation',
      `${dependentId} must stay non-current across an idempotent pass`,
    );
  }
});

test('a corrupt durable frontier fails closed rather than reading as a completed radius', async () => {
  const client = ledgerClient({
    events: [event('4', ratifiedPayload('DEC-004', { supersedesId: 'DEC-001' }))],
  });
  seedChain(client);

  const first = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: 1,
  });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.invalidationPending, true);

  // Corrupt the persisted frontier the way malformed durable state would look.
  // A HALF-SET keyset is the interesting corruption: resuming from a forged
  // boundary would skip every edge between the real position and the forged
  // one, and those dependents would stay readable as current with no trace.
  const node = [...client.pendingNodes.values()].find((item) => item.state === 'pending');
  assert.ok(node, 'the first pass must leave a frontier to corrupt');
  node.cursorDependentKind = 'evidence';
  node.cursorDependentId = null;

  const resumed = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: 1,
  });
  // Fail closed: never silently drop the remaining radius, and never advance.
  assert.equal(resumed.ok, false, 'a corrupt frontier must not resolve as a completed radius');
  assert.equal(client.cursor.get(PROJECT_ID), '0', 'a corrupt frontier must not release the cursor');
});

test('a decision wider than the pass budget resumes mid-adjacency instead of overrunning it', async () => {
  // The reviewer-measured overrun: `decision_dependency_edges` accumulates from
  // multiple payloads and other producers, so ONE decision's adjacency is
  // bounded by nothing a single payload declared. A pass that started a node and
  // then wrote its whole adjacency would blow through any declared budget.
  const WIDTH = 40;
  const BUDGET = 6;
  const client = ledgerClient({
    events: [event('2', ratifiedPayload('DEC-002', { supersedesId: 'DEC-001' }))],
  });
  client.authorities.set(PROJECT_ID, [{
    projectId: PROJECT_ID,
    decisionId: 'DEC-001',
    eventId: '1',
    idempotencyKey: decisionIdempotencyKey(PROJECT_ID, 'DEC-001'),
    state: 'active',
    supersedesDecisionId: null,
    supersededByDecisionId: null,
    rationale: 'wide',
  }]);
  client.edges.set(PROJECT_ID, Array.from({ length: WIDTH }, (_, index) => ({
    projectId: PROJECT_ID,
    dependentKind: 'evidence' as const,
    dependentId: `ev-${String(index).padStart(3, '0')}`,
    decisionId: 'DEC-001',
    state: 'active' as const,
  })));

  let passes = 0;
  let last = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: BUDGET,
  });
  while (passes < 50) {
    assert.equal(last.ok, true, `pass ${passes} failed: ${last.ok ? '' : last.error}`);
    if (!last.ok) return;
    assert.ok(
      last.invalidated <= BUDGET,
      `pass ${passes} wrote ${last.invalidated} edges under a declared budget of ${BUDGET}`,
    );
    if (!last.invalidationPending) break;
    // While the node is mid-adjacency it stays PENDING with a keyset position,
    // which is what lets the next pass resume rather than restart.
    const open = [...client.pendingNodes.values()].find((n) => n.decisionId === 'DEC-001');
    if (open?.state === 'pending' && open.cursorDependentId !== null) {
      assert.equal(open.cursorDependentKind, 'evidence');
    }
    last = await projectPendingDecisionInvalidations({
      projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: BUDGET,
    });
    passes += 1;
  }

  // Bounded per pass, complete overall — mid-adjacency resumption loses nothing
  // and repeats nothing.
  const staled = (client.edges.get(PROJECT_ID) ?? []).filter((e) => e.state === 'stale_requires_revalidation');
  assert.equal(staled.length, WIDTH, 'every dependent of the wide node must end non-current');
  assert.ok(passes >= WIDTH / BUDGET - 1, 'a wide node must genuinely take several bounded passes');
  assert.equal(client.pending.get(PROJECT_ID), undefined, 'a converged radius clears its frontier');
});

test('resumable traversal follows an already-stale decision edge to its active descendants', async () => {
  // A prior invalidation can legitimately stale the decision edge while its
  // descendants remain current. Hiding all stale rows from the resumable page
  // would then drop the only path to that subtree and release the cursor early.
  const BUDGET = 4;
  const client = ledgerClient({
    events: [event('3', ratifiedPayload('DEC-NEXT', { supersedesId: 'DEC-ROOT' }))],
  });
  client.authorities.set(PROJECT_ID, ['DEC-ROOT', 'DEC-MID'].map((decisionId, index) => ({
    projectId: PROJECT_ID,
    decisionId,
    eventId: String(index + 1),
    idempotencyKey: decisionIdempotencyKey(PROJECT_ID, decisionId),
    state: 'active' as const,
    supersedesDecisionId: null,
    supersededByDecisionId: null,
    rationale: `seed ${decisionId}`,
  })));
  client.edges.set(PROJECT_ID, [
    {
      projectId: PROJECT_ID, dependentKind: 'decision', dependentId: 'DEC-MID',
      decisionId: 'DEC-ROOT', state: 'stale_requires_revalidation',
    },
    ...Array.from({ length: 10 }, (_, index) => ({
      projectId: PROJECT_ID,
      dependentKind: 'evidence' as const,
      dependentId: `root-${String(index).padStart(2, '0')}`,
      decisionId: 'DEC-ROOT',
      state: 'active' as const,
    })),
    ...Array.from({ length: 3 }, (_, index) => ({
      projectId: PROJECT_ID,
      dependentKind: 'evidence' as const,
      dependentId: `below-${index}`,
      decisionId: 'DEC-MID',
      state: 'active' as const,
    })),
  ]);

  let last = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: BUDGET,
  });
  for (let pass = 0; last.ok && last.invalidationPending && pass < 20; pass += 1) {
    last = await projectPendingDecisionInvalidations({
      projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: BUDGET,
    });
  }
  assert.equal(last.ok, true, `the finite radius must converge: ${last.ok ? '' : last.error}`);
  if (!last.ok) return;
  assert.equal(last.invalidationPending, false);
  for (const id of ['below-0', 'below-1', 'below-2']) {
    assert.equal(
      client.edges.get(PROJECT_ID)?.find((edge) => edge.dependentId === id)?.state,
      'stale_requires_revalidation',
      `${id} must be reached through the already-stale decision edge`,
    );
  }
  assert.equal(client.cursor.get(PROJECT_ID), '3', 'the cursor releases only after the subtree is stale');
});

test('a decision-kind dependent whose id is charset-permissive expands instead of wedging the lane', async () => {
  // RED: ingest admits `{kind:'decision', id:'docs/a b.md'}` because a DEPENDENT
  // id is bounded by length alone, and the adjacency page now returns it. The
  // frontier node table then refused the same value on its stricter
  // decision-id charset, so the INSERT raised 23514, the transaction rolled
  // back, and the radius could never close — a permanent wedge with no dead
  // letter and no halt escalation, because neither path is ever reached.
  const LOOSE = 'docs/a b.md';
  const BUDGET = 4;
  const client = ledgerClient({
    events: [event('3', ratifiedPayload('DEC-NEXT', { supersedesId: 'DEC-ROOT' }))],
  });
  client.authorities.set(PROJECT_ID, [{
    projectId: PROJECT_ID,
    decisionId: 'DEC-ROOT',
    eventId: '1',
    idempotencyKey: decisionIdempotencyKey(PROJECT_ID, 'DEC-ROOT'),
    state: 'active' as const,
    supersedesDecisionId: null,
    supersededByDecisionId: null,
    rationale: 'seed DEC-ROOT',
  }]);
  client.edges.set(PROJECT_ID, [
    {
      projectId: PROJECT_ID, dependentKind: 'decision', dependentId: LOOSE,
      decisionId: 'DEC-ROOT', state: 'active',
    },
    // Wide enough that the radius crosses the pass budget, so the frontier is
    // genuinely persisted rather than resolved inside a single pass.
    ...Array.from({ length: 9 }, (_, index) => ({
      projectId: PROJECT_ID,
      dependentKind: 'evidence' as const,
      dependentId: `root-${index}`,
      decisionId: 'DEC-ROOT',
      state: 'active' as const,
    })),
  ]);

  let last = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: BUDGET,
  });
  for (let pass = 0; last.ok && last.invalidationPending && pass < 20; pass += 1) {
    last = await projectPendingDecisionInvalidations({
      projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: BUDGET,
    });
  }

  assert.equal(last.ok, true, `a storable edge must not wedge the lane: ${last.ok ? '' : last.error}`);
  if (!last.ok) return;
  assert.equal(last.invalidationPending, false, 'the radius must close, not stay open forever');
  assert.equal(
    client.edges.get(PROJECT_ID)?.find((edge) => edge.dependentId === LOOSE)?.state,
    'stale_requires_revalidation',
    'the permissive decision edge itself must still be marked, not skipped',
  );
  // Nothing is under-invalidated by declining to expand it. Expansion asks the
  // edge table for rows whose `decision_id` is this value, and every writer of
  // that column supplies an id minted under the strict charset, so no such row
  // can exist. The node is a leaf by construction, not by assumption.
  assert.equal(
    (client.edges.get(PROJECT_ID) ?? []).filter((edge) => edge.decisionId === LOOSE).length,
    0,
    'a permissive id can never be an authority, so it has no adjacency to lose',
  );
  assert.equal(client.cursor.get(PROJECT_ID), '3', 'the cursor must release once the radius is closed');
});

test('poison event mid-batch does not permanently stall later valid events (cursor advances past poison)', async () => {
  // Event 1 is valid; event 2 is a poison (invalid decision id); event 3 is valid.
  const events = [
    event('1', ratifiedPayload('DEC-001', { dependents: [{ kind: 'plan', id: 'plan-1' }] })),
    event('2', { notDecision: true }),
    event('3', ratifiedPayload('DEC-003', { dependents: [{ kind: 'evidence', id: 'ev-3' }] })),
  ];
  const client = ledgerClient({ events });

  // First run: batch limit 3. The poison event must not abort the whole batch.
  // DEC-001 applies; event 2 is quarantined with a bounded code; DEC-003 applies.
  const first = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100,
  });
  assert.equal(first.ok, true, `first run failed: ${first.ok ? '' : first.error}`);
  if (!first.ok) return;
  assert.equal(first.eventsProcessed, 3, 'all 3 events must be counted as processed');
  assert.equal(first.decisionsApplied, 2, 'DEC-001 + DEC-003 applied, poison skipped');
  assert.equal(first.quarantined, 1, 'one poison event quarantined');

  // Cursor must have advanced PAST the poison event — to event 3, not stuck at 1.
  assert.equal(client.cursor.get(PROJECT_ID), '3', 'cursor must advance past poison to last event id');

  // The poison event must be recorded in the dead-letter table with a bounded code.
  const dl = client.deadLetters.get(PROJECT_ID) ?? [];
  assert.equal(dl.length, 1);
  assert.equal(dl[0].eventId, '2');
  assert.match(dl[0].reason, /^invalid_decision_id$/, 'reason must be a bounded stable code, not raw payload text');
  // The raw payload must NOT leak into the dead-letter reason.
  assert.equal(dl[0].reason.includes('notDecision'), false, 'raw payload must not leak');

  // Second run: no new events — replay below cursor is inert.
  const second = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100,
  });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.eventsProcessed, 0);
  assert.equal(second.quarantined, 0);
});

test('replay after poison quarantine does not re-quarantine the same event (idempotent dead-letter)', async () => {
  // Cursor already advanced past event 2 in the previous test's scenario.
  // A replay must not reselect or re-quarantine an already-quarantined event.
  const events = [
    event('1', ratifiedPayload('DEC-001')),
    event('2', { notDecision: true }),
    event('3', ratifiedPayload('DEC-003')),
  ];
  const client = ledgerClient({ events });

  // Run once to quarantine event 2 and advance cursor to 3.
  await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  const dlAfterFirst = (client.deadLetters.get(PROJECT_ID) ?? []).length;

  // Run again — cursor is at 3, so nothing is reselected.
  const second = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.quarantined, 0, 'replay must not re-quarantine');
  assert.equal((client.deadLetters.get(PROJECT_ID) ?? []).length, dlAfterFirst, 'dead-letter count must not grow');
});

test('concurrent workers serialize via advisory lock and do not double-process (cursor guard)', async () => {
  const events = [
    event('1', ratifiedPayload('DEC-001')),
    event('2', ratifiedPayload('DEC-002')),
  ];
  const client = ledgerClient({ events });

  // Run twice in sequence (the advisory lock serializes real concurrent runs;
  // the cursor guard ensures the second run finds nothing new).
  const first = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.decisionsApplied, 2);

  const second = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.eventsProcessed, 0, 'second run must find no new events — cursor advanced');
  assert.equal(second.decisionsApplied, 0);
});

test('a poison event with a dependency cycle reason is quarantined with a bounded code, not raw edge text', async () => {
  // DEC-001 has a self-cycle edge. Superseding it triggers collectReachableDependents
  // which fails with dependency_cycle:DEC-001->DEC-001. The dead-letter reason must be
  // a bounded stable category code, not the raw cycle path with IDs.
  const cycleEdge: DecisionDependencyEdgeRow = {
    projectId: PROJECT_ID, dependentKind: 'decision', dependentId: 'DEC-001',
    decisionId: 'DEC-001', state: 'active',
  };

  // Only event 1 in the first batch — event 2 will be added after the cycle is injected.
  const client = ledgerClient({ events: [event('1', ratifiedPayload('DEC-001'))] });

  // Run event 1 first to establish DEC-001 authority.
  const firstRun = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.equal(firstRun.ok, true);

  // Now inject the self-cycle edge into the fake client's edge store.
  const existing = client.edges.get(PROJECT_ID) ?? [];
  existing.push(cycleEdge);
  client.edges.set(PROJECT_ID, existing);

  // Add event 2 (supersedes DEC-001) to the ledger and run again.
  client.pushEvent(event('2', ratifiedPayload('DEC-002', { supersedesId: 'DEC-001' })));

  const secondRun = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.equal(secondRun.ok, true, `cycle must not crash the worker: ${secondRun.ok ? '' : secondRun.error}`);
  if (!secondRun.ok) return;
  assert.equal(secondRun.quarantined, 1, 'the cycle-triggering event must be quarantined');
  const dl = client.deadLetters.get(PROJECT_ID) ?? [];
  const cycleDl = dl.find((d) => d.eventId === '2');
  assert.ok(cycleDl, 'event 2 must have a dead-letter entry');
  assert.equal(cycleDl!.reason, 'dependency_cycle', 'reason must be a bounded category code');
  // No IDs or cycle path details must leak into the dead-letter reason.
  assert.equal(cycleDl!.reason.includes('DEC-001'), false, 'no decision IDs in reason');
  assert.equal(cycleDl!.reason.includes('->'), false, 'no cycle path in reason');
  assert.equal(cycleDl!.reason.includes('Error:'), false, 'no driver text in reason');
});

test('fail-closed: a poison event does not silently truncate blast radius of a later valid supersession', async () => {
  // Event 1: DEC-001 with a plan dependent.
  // Event 2: poison (invalid).
  // Event 3: DEC-003 supersedes DEC-001 — its blast radius (plan-1) must be invalidated
  //          correctly. The poison event must not cause the worker to skip event 3 or
  //          silently skip the invalidation of plan-1.
  const events = [
    event('1', ratifiedPayload('DEC-001', { dependents: [{ kind: 'plan', id: 'plan-1' }] })),
    event('2', { notDecision: true }),
    event('3', ratifiedPayload('DEC-003', { supersedesId: 'DEC-001', dependents: [] })),
  ];
  const client = ledgerClient({ events });

  const result = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.decisionsApplied, 2, 'DEC-001 and DEC-003 applied');
  assert.equal(result.quarantined, 1, 'poison event 2 quarantined');

  // Verify plan-1 was invalidated (blast radius not truncated).
  const projEdges = client.edges.get(PROJECT_ID) ?? [];
  const plan1 = projEdges.find((e) => e.dependentId === 'plan-1');
  assert.ok(plan1, 'plan-1 edge must exist');
  assert.equal(plan1!.state, 'stale_requires_revalidation', 'plan-1 must be invalidated by DEC-003 supersession');
});

test('an unknown predecessor halts the batch instead of being quarantined', async () => {
  // nous_events.id is BIGSERIAL: nextval() runs at INSERT time, before commit,
  // so a predecessor can hold a LOWER id and still be invisible. Quarantining
  // this event would be a permanent verdict on a transient condition, and the
  // cursor advance that accompanies it would step past the in-flight lower id,
  // excluding it from the graph forever.
  // Event 2 (DEC-002) is allocated but still uncommitted, so only 1 and 3 are
  // visible. Event 3 supersedes the invisible DEC-002.
  const client = ledgerClient({
    events: [
      event('1', ratifiedPayload('DEC-001')),
      event('3', ratifiedPayload('DEC-003', { supersedesId: 'DEC-002' })),
    ],
  });

  const run = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100,
  });
  assert.equal(run.ok, true, `worker failed: ${run.ok ? '' : run.error}`);
  if (!run.ok) return;
  assert.equal(run.quarantined, 0, 'a transient failure must never be dead-lettered');
  assert.equal(run.halted, true, 'the batch must stop at the transient failure');
  assert.equal(run.decisionsApplied, 1, 'work completed before the halt still commits');
  assert.deepEqual(client.deadLetters.get(PROJECT_ID) ?? [], [], 'no dead-letter row may be written');

  // The cursor must stay BELOW the halted event so a later run reselects it —
  // and, critically, below the in-flight id 2 that has not appeared yet.
  assert.equal(client.cursor.get(PROJECT_ID), '1', 'cursor must not advance past the halted event');

  // The in-flight writer commits: id 2 becomes visible, still above the cursor.
  client.pushEvent(event('2', ratifiedPayload('DEC-002')));

  const converge = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100,
  });
  assert.equal(converge.ok, true);
  if (!converge.ok) return;
  assert.equal(converge.halted, false, 'with the predecessor visible the batch completes');
  assert.equal(converge.quarantined, 0);
  assert.equal(converge.decisionsApplied, 2, 'the late predecessor and its successor both apply');
  assert.equal(client.cursor.get(PROJECT_ID), '3', 'the lane drains to the end after convergence');

  // Ledger order is honoured: the late-committing predecessor is superseded,
  // not lost.
  const authorities = client.authorities.get(PROJECT_ID) ?? [];
  const predecessor = authorities.find((a) => a.decisionId === 'DEC-002');
  assert.ok(predecessor, 'the late predecessor must reach authority');
  assert.equal(predecessor!.state, 'superseded');
  assert.equal(predecessor!.supersededByDecisionId, 'DEC-003');
});

test('a halted batch does not count unconsumed events as processed', async () => {
  // eventsProcessed drives the CLI workUnits number. Counting events the
  // cursor never passed would report progress that did not happen.
  const events = [
    event('1', ratifiedPayload('DEC-001')),
    event('2', ratifiedPayload('DEC-002', { supersedesId: 'DEC-MISSING' })),
    event('3', ratifiedPayload('DEC-003')),
  ];
  const client = ledgerClient({ events });

  const run = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100,
  });
  assert.ok(run.ok);
  assert.equal(run.eventsProcessed, 1, 'only the event below the halt was consumed');
});

test('an unknown predecessor escalates once at the bounded retry threshold and unblocks later events', async () => {
  const events = [
    event('1', ratifiedPayload('DEC-001')),
    event('2', ratifiedPayload('DEC-002', { supersedesId: 'DEC-MISSING' })),
    event('3', ratifiedPayload('DEC-003')),
  ];
  const client = ledgerClient({ events });

  const first = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.ok(first.ok);
  assert.equal(first.halted, true);
  assert.equal(client.cursor.get(PROJECT_ID), '1');
  assert.deepEqual(client.halted.get(PROJECT_ID), { eventId: '2', attempts: 1 });
  assert.deepEqual(client.deadLetters.get(PROJECT_ID) ?? [], []);

  const second = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.ok(second.ok);
  assert.equal(second.halted, true);
  assert.deepEqual(client.halted.get(PROJECT_ID), { eventId: '2', attempts: 2 });

  const expired = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.ok(expired.ok);
  assert.equal(expired.halted, false, 'terminal quarantine unblocks the lane');
  assert.equal(expired.quarantined, 1);
  assert.equal(expired.lastEventId, '2');
  assert.equal(client.cursor.get(PROJECT_ID), '2');
  assert.equal(client.halted.has(PROJECT_ID), false, 'terminal cursor advance clears halt metadata');
  assert.deepEqual(client.deadLetters.get(PROJECT_ID), [{ eventId: '2', reason: 'unknown_predecessor_halt_expired' }]);

  const resumed = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.ok(resumed.ok);
  assert.equal(resumed.halted, false);
  assert.equal(resumed.decisionsApplied, 1, 'later events proceed after terminal quarantine');
  assert.equal(client.cursor.get(PROJECT_ID), '3');
});

test('a halt in a later batch never rewinds the cursor and still escalates at the threshold', async () => {
  // Backlog larger than the batch limit. With limit 1 the stuck event is the
  // FIRST event of its own batch, so the pure planner consumes nothing and
  // reports lastEventId '0'. Persisting that verbatim would rewind the cursor
  // to 0, re-select already-applied events on the next run, clear the halt
  // metadata because that run does not halt, and loop forever without ever
  // reaching the escalation threshold.
  const events = [
    event('1', ratifiedPayload('DEC-001')),
    event('2', ratifiedPayload('DEC-002')),
    event('3', ratifiedPayload('DEC-003', { supersedesId: 'DEC-MISSING' })),
    event('4', ratifiedPayload('DEC-004')),
  ];
  const client = ledgerClient({ events });

  // Drain the two applicable events one batch at a time.
  await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 1 });
  await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 1 });
  assert.equal(client.cursor.get(PROJECT_ID), '2', 'both applicable events consumed');

  // Now every run selects only the stuck event and halts on it.
  let escalatedRun = -1;
  for (let run = 0; run < 6; run += 1) {
    const outcome = await projectPendingDecisionInvalidations({
      projectId: PROJECT_ID, client: client as any, limit: 1,
    });
    assert.ok(outcome.ok);
    if (!outcome.ok) return;
    assert.equal(
      client.cursor.get(PROJECT_ID) === '0', false,
      `run ${run} rewound the cursor to 0 — already-applied events would be reprocessed and the halt clock reset`,
    );
    if (outcome.quarantined > 0) { escalatedRun = run; break; }
    assert.equal(outcome.halted, true, `run ${run} must stay halted on the stuck event`);
    assert.equal(client.cursor.get(PROJECT_ID), '2', 'the cursor holds below the stuck event, never regressing');
    assert.equal(client.halted.get(PROJECT_ID)?.eventId, '3');
    assert.equal(client.halted.get(PROJECT_ID)?.attempts, run + 1, 'attempts accumulate across batches');
  }

  assert.ok(escalatedRun >= 0, 'escalation must eventually fire for a backlog larger than the batch limit');
  assert.deepEqual(client.deadLetters.get(PROJECT_ID), [{ eventId: '3', reason: 'unknown_predecessor_halt_expired' }]);
  assert.equal(client.cursor.get(PROJECT_ID), '3', 'the terminal advance moves past the stuck event');

  // The lane is unblocked and the trailing event applies.
  const resumed = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 1 });
  assert.ok(resumed.ok);
  if (!resumed.ok) return;
  assert.equal(resumed.decisionsApplied, 1);
  assert.equal(client.cursor.get(PROJECT_ID), '4');
});

test('an elapsed DB-clock halt age expires before the retry threshold', async () => {
  // MAX_ATTEMPTS is 3, so attempts alone cannot fire on run 2. Age must.
  const client = ledgerClient({
    events: [
      event('1', ratifiedPayload('DEC-001')),
      event('2', ratifiedPayload('DEC-002', { supersedesId: 'DEC-MISSING' })),
    ],
    expireHaltAge: true,
  });

  // Run 1 persists the halt (attempts = 1); age is not yet elapsed because no
  // first-seen timestamp exists until this run records it.
  const first = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.ok(first.ok);
  assert.equal(first.halted, true);
  assert.deepEqual(client.halted.get(PROJECT_ID), { eventId: '2', attempts: 1 });

  // Run 2: attempts would be 2 (< 3), but the persisted first-seen is elapsed.
  const expired = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.ok(expired.ok);
  assert.equal(expired.halted, false, 'DB-authoritative age expires the persisted halt before the attempt bound');
  assert.equal(expired.quarantined, 1);
  assert.equal(client.cursor.get(PROJECT_ID), '2');
  assert.deepEqual(client.deadLetters.get(PROJECT_ID), [{ eventId: '2', reason: 'unknown_predecessor_halt_expired' }]);
});

test('deterministic failures still quarantine even though transient ones halt', async () => {
  // The split must not weaken poison handling: a malformed payload has no
  // retry that could change the verdict, so it is dead-lettered and skipped.
  const events = [
    event('1', ratifiedPayload('DEC-001')),
    event('2', { notDecision: true }),
    event('3', ratifiedPayload('DEC-003')),
  ];
  const client = ledgerClient({ events });

  const run = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100,
  });
  assert.ok(run.ok);
  assert.equal(run.halted, false, 'a deterministic failure must not halt the lane');
  assert.equal(run.quarantined, 1);
  assert.equal(run.decisionsApplied, 2, 'later valid events still apply');
  assert.equal(client.cursor.get(PROJECT_ID), '3');
});

test('isTransientInvalidationFailure classifies only unstable absence as transient', () => {
  assert.equal(isTransientInvalidationFailure('unknown_predecessor'), true);
  // Everything else is a property of the payload or of committed state, so a
  // retry cannot change the answer — these must stay poison.
  for (const deterministic of [
    'invalid_decision_payload', 'invalid_decision_id', 'invalid_supersedes_id',
    'invalid_dependent_kind', 'invalid_dependent_id', 'too_many_dependents',
    'self_supersession', 'supersedes_id_required', 'invalid_traversal_bounds',
    'dependency_cycle', 'dependency_depth_exceeded', 'dependency_nodes_exceeded',
    'decision_cycle', 'predecessor_already_superseded', 'decision_id_conflict',
    'unknown_invalidation_failure',
  ]) {
    assert.equal(
      isTransientInvalidationFailure(deterministic), false,
      `${deterministic} must not be retried forever`,
    );
  }
});