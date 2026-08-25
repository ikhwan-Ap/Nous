/**
 * K3-D durable lineage persistence — focused logic suite.
 *
 * `lineage.ts` derives a PLAN and says so: `ratified` is always false and it
 * owns no persistence. This suite pins the other half — the act that turns a
 * reviewed plan into immutable durable lineage — against fabricated rows. Only
 * the sibling acceptance suite can prove the live constraints.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildLineagePlan } from '../lineage.js';
import {
  K3_LINEAGE_PERSISTENCE_CONTRACT,
  KNOWLEDGE_LINEAGE_EDGE_COLUMNS,
  PERSIST_KNOWLEDGE_LINEAGE_SQL,
  deriveLineageEdgeId,
  persistLineagePlan,
  validateLineagePersistence,
} from '../lineage-persistence.js';

const PROJECT = '11111111-2222-3333-4444-555555555555';
const A = `know_${'a'.repeat(32)}`;
const B = `know_${'b'.repeat(32)}`;
const C = `know_${'c'.repeat(32)}`;
const DIGEST = 'd'.repeat(64);
const POINTER = 'nous://project/checkpoint-1';

function plan(operations: unknown[], reasonCode = 'source_superseded') {
  const built = buildLineagePlan({ projectId: PROJECT, reasonCode, operations });
  assert.ok(built.ok, 'fixture plan must build');
  return built.value;
}

const supersession = { kind: 'supersession', predecessorId: A, successorId: B, sourcePointer: POINTER, sourceDigest: DIGEST };
const revocation = { kind: 'revocation', recordId: C, sourcePointer: POINTER, sourceDigest: DIGEST };

function request(overrides: Record<string, unknown> = {}) {
  return {
    plan: plan([supersession]),
    reviewerId: 'reviewer-1',
    reviewerClearance: 'user',
    tier: 'C',
    proposerId: 'proposer-1',
    operationId: 'op-lineage-1',
    ...overrides,
  };
}

function fakeClient(row: Record<string, unknown>) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return {
    calls,
    query: async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params: params ?? [] });
      return { rows: [row] };
    },
  };
}

test('contract, column surface, and SQL carry no raw sink', () => {
  assert.equal(K3_LINEAGE_PERSISTENCE_CONTRACT, 'knowledge_lineage/v1');
  const forbidden = /(^|_)(content|body|prompt|transcript|stdout|stderr|response|path|secret|token|rationale_text)$/;
  for (const column of KNOWLEDGE_LINEAGE_EDGE_COLUMNS) {
    assert.doesNotMatch(column, forbidden, `${column} is a raw sink`);
  }
  // Provenance is bound into every edge.
  assert.ok(KNOWLEDGE_LINEAGE_EDGE_COLUMNS.includes('source_pointer'));
  assert.ok(KNOWLEDGE_LINEAGE_EDGE_COLUMNS.includes('source_digest'));
  assert.ok(KNOWLEDGE_LINEAGE_EDGE_COLUMNS.includes('proposer_id'));
  assert.ok(KNOWLEDGE_LINEAGE_EDGE_COLUMNS.includes('reviewer_id'));
  // One statement, no hand-rolled transaction across a pooled client.
  assert.doesNotMatch(PERSIST_KNOWLEDGE_LINEAGE_SQL, /\bBEGIN\b|\bCOMMIT\b/i);
  assert.match(PERSIST_KNOWLEDGE_LINEAGE_SQL, /knowledge_lineage_edges/);
  // It must consult stored lineage so an already-historical record cannot revive.
  assert.match(PERSIST_KNOWLEDGE_LINEAGE_SQL, /revived/);
});

test('edge identity is derived, stable, and field-boundary safe', () => {
  const first = deriveLineageEdgeId(PROJECT, 'k3lp_' + 'e'.repeat(32), 'supersession', A, B, 'op-1');
  const again = deriveLineageEdgeId(PROJECT, 'k3lp_' + 'e'.repeat(32), 'supersession', A, B, 'op-1');
  assert.equal(first, again);
  assert.match(first, /^kled_[0-9a-f]{32}$/);
  // Moving a field boundary must not collide.
  const shifted = deriveLineageEdgeId(PROJECT, 'k3lp_' + 'e'.repeat(32), 'supersession', A, B, 'op-12');
  assert.notEqual(first, shifted);
  // A null successor (revocation) is a distinct derivation from an empty one.
  assert.notEqual(
    deriveLineageEdgeId(PROJECT, 'k3lp_' + 'e'.repeat(32), 'revocation', C, null, 'op-1'),
    deriveLineageEdgeId(PROJECT, 'k3lp_' + 'e'.repeat(32), 'revocation', C, '', 'op-1'),
  );
});

test('a proposer cannot ratify its own lineage plan', () => {
  const result = validateLineagePersistence(request({ reviewerId: 'same-actor', proposerId: 'same-actor' }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.errors[0]?.code, 'K3_LINEAGE_SELF_RATIFY');
});

test('an LLM-backed or automatic reviewer cannot ratify Tier C lineage', () => {
  const llm = validateLineagePersistence(request({ reviewerLlmBacked: true }));
  assert.equal(llm.ok, false);
  const auto = validateLineagePersistence(request({ reviewerAutomatic: true }));
  assert.equal(auto.ok, false);
});

test('durable authority is recorded from the tier, never accepted from the caller', () => {
  const tierC = validateLineagePersistence(request());
  assert.ok(tierC.ok);
  if (tierC.ok) assert.equal(tierC.value.durableAuthority, true);

  const tierA = validateLineagePersistence(request({ tier: 'A', reviewerClearance: 'host' }));
  assert.ok(tierA.ok);
  if (tierA.ok) assert.equal(tierA.value.durableAuthority, false);
});

test('a revocation persists a null successor while other kinds require one', () => {
  const result = validateLineagePersistence(request({ plan: plan([revocation], 'authority_revoked') }));
  assert.ok(result.ok);
  if (result.ok) {
    assert.equal(result.value.edges.length, 1);
    assert.equal(result.value.edges[0]!.successorId, null);
    assert.equal(result.value.edges[0]!.intentKind, 'revocation');
  }
});

test('a merge fans out to one durable edge per predecessor, preserving every source', () => {
  const merge = { kind: 'merge', predecessorIds: [A, B], successorId: C, sourcePointer: POINTER, sourceDigest: DIGEST };
  const result = validateLineagePersistence(request({ plan: plan([merge], 'records_consolidated') }));
  assert.ok(result.ok);
  if (result.ok) {
    assert.equal(result.value.edges.length, 2);
    assert.deepEqual(result.value.edges.map((e) => e.predecessorId).sort(), [A, B].sort());
    // Every edge names the same successor: no source record is deleted.
    assert.ok(result.value.edges.every((e) => e.successorId === C));
  }
});

test('a split fans out to one durable edge per successor', () => {
  const split = { kind: 'split', predecessorId: A, successorIds: [B, C], sourcePointer: POINTER, sourceDigest: DIGEST };
  const result = validateLineagePersistence(request({ plan: plan([split], 'scope_decomposed') }));
  assert.ok(result.ok);
  if (result.ok) assert.equal(result.value.edges.length, 2);
});

test('record identities outside the canonical knowledge grammar fail closed', () => {
  const foreign = { kind: 'supersession', predecessorId: 'plan-7', successorId: B, sourcePointer: POINTER, sourceDigest: DIGEST };
  const result = validateLineagePersistence(request({ plan: plan([foreign]) }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.errors[0]?.code, 'K3_LINEAGE_RECORD_ID_INVALID');
});

test('a non-UUID project identity fails closed rather than reaching a uuid column', () => {
  const built = buildLineagePlan({ projectId: 'not-a-uuid', reasonCode: 'source_superseded', operations: [supersession] });
  assert.ok(built.ok, 'the pure plan accepts a bounded id');
  const result = validateLineagePersistence(request({ plan: built.value }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.errors[0]?.code, 'K3_LINEAGE_PROJECT_ID_INVALID');
});

test('persistence reports the durable outcome and refuses partial writes', async () => {
  const client = fakeClient({ missing_records: '0', prior_operation: '0', revived_records: '0', edges_written: '1' });
  const outcome = await persistLineagePlan(client, request(), 'demo-project');
  assert.equal(outcome.ok, true);
  if (outcome.ok) {
    assert.equal(outcome.status, 'persisted');
    assert.equal(outcome.stored.edgesWritten, 1);
  }
  assert.equal(client.calls.length, 1, 'exactly one statement');
});

test('an exact retry is inert and reports duplicate rather than writing again', async () => {
  const client = fakeClient({ missing_records: '0', prior_operation: '1', revived_records: '0', edges_written: '0' });
  const outcome = await persistLineagePlan(client, request(), 'demo-project');
  assert.equal(outcome.ok, true);
  if (outcome.ok) {
    assert.equal(outcome.status, 'duplicate');
    assert.equal(outcome.stored.edgesWritten, 0);
  }
});

test('an absent record and a revival attempt each fail closed with their own code', async () => {
  const absent = await persistLineagePlan(
    fakeClient({ missing_records: '1', prior_operation: '0', revived_records: '0', edges_written: '0' }),
    request(),
    'demo-project',
  );
  assert.equal(absent.ok, false);
  if (!absent.ok) assert.equal(absent.error, 'lineage_record_missing');

  const revived = await persistLineagePlan(
    fakeClient({ missing_records: '0', prior_operation: '0', revived_records: '1', edges_written: '0' }),
    request(),
    'demo-project',
  );
  assert.equal(revived.ok, false);
  if (!revived.ok) assert.equal(revived.error, 'historical_record_revival');
});

test('an unexplained non-write never reads as success', async () => {
  const outcome = await persistLineagePlan(
    fakeClient({ missing_records: '0', prior_operation: '0', revived_records: '0', edges_written: '0' }),
    request(),
    'demo-project',
  );
  assert.equal(outcome.ok, false);
  if (!outcome.ok) assert.equal(outcome.error, 'lineage_persistence_failed');
});

test('a database error is opaque to the caller', async () => {
  const outcome = await persistLineagePlan(
    { query: async () => { throw new Error('connection reset by peer'); } },
    request(),
    'demo-project',
  );
  assert.equal(outcome.ok, false);
  if (!outcome.ok) assert.equal(outcome.error, 'lineage_persistence_failed');
});

// ---------------------------------------------------------------------------
// FORGED PLAN BODIES.
//
// A `LineagePlan` is a structural type. Nothing stops a caller from assembling
// one by hand — or from taking a legitimately built plan and editing its
// operations afterwards — so the validator cannot treat the plan's own shape as
// evidence that `buildLineagePlan` ever approved it. The causal rules that live
// ONLY in the builder (acyclicity, no revival of a record this same plan just
// made historical) would otherwise be bypassed entirely by a hand-made body,
// and the durable table would accept a cycle the pure planner refuses.
//
// The defence is identity: rebuild the plan from its own declared body and
// require the canonical planId AND planDigest to match. A forged body derives a
// different digest, so it fails before any SQL is built.
// ---------------------------------------------------------------------------

test('a forged plan body whose digest does not match its claimed identity is refused', () => {
  const legitimate = plan([supersession]);
  // The identity of a REAL plan, carrying a body that plan never had.
  const forged = {
    ...legitimate,
    operations: [{ kind: 'supersession', predecessorId: B, successorId: C, sourcePointer: POINTER, sourceDigest: DIGEST }],
  };
  const result = validateLineagePersistence(request({ plan: forged }));
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.errors[0].code, 'K3_LINEAGE_PLAN_FORGED');
  }
});

test('a hand-made plan carrying a CYCLE cannot reach the database', () => {
  // buildLineagePlan refuses this outright, so a plan containing it can only
  // have been assembled by hand.
  const cyclic = buildLineagePlan({
    projectId: PROJECT,
    reasonCode: 'source_superseded',
    operations: [
      { kind: 'supersession', predecessorId: A, successorId: B, sourcePointer: POINTER, sourceDigest: DIGEST },
      { kind: 'supersession', predecessorId: B, successorId: A, sourcePointer: POINTER, sourceDigest: DIGEST },
    ],
  });
  assert.equal(cyclic.ok, false, 'the builder must refuse a cycle');

  const forged = {
    ...plan([supersession]),
    operations: [
      { kind: 'supersession', predecessorId: A, successorId: B, sourcePointer: POINTER, sourceDigest: DIGEST },
      { kind: 'supersession', predecessorId: B, successorId: A, sourcePointer: POINTER, sourceDigest: DIGEST },
    ],
  };
  const result = validateLineagePersistence(request({ plan: forged }));
  assert.equal(result.ok, false, 'a cyclic body must fail before SQL');
});

test('a hand-made plan REVIVING a record it just retired cannot reach the database', () => {
  // A supersedes B, then C supersedes back into A: the plan revives a record it
  // made historical in the same act. The builder refuses it; the persistence
  // path must not accept it merely because the object has the right shape.
  const forged = {
    ...plan([supersession]),
    operations: [
      { kind: 'supersession', predecessorId: A, successorId: B, sourcePointer: POINTER, sourceDigest: DIGEST },
      { kind: 'supersession', predecessorId: C, successorId: A, sourcePointer: POINTER, sourceDigest: DIGEST },
    ],
  };
  const result = validateLineagePersistence(request({ plan: forged }));
  assert.equal(result.ok, false, 'an in-plan revival must fail before SQL');
});

test('a forged REASON CODE is refused: the digest covers the whole body', () => {
  const legitimate = plan([supersession], 'source_superseded');
  const forged = { ...legitimate, reasonCode: 'record_revoked' };
  const result = validateLineagePersistence(request({ plan: forged }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.errors[0].code, 'K3_LINEAGE_PLAN_FORGED');
});

test('an untouched plan from the builder still validates', () => {
  // The forgery gate must not reject legitimate plans: every intent kind the
  // vocabulary names must still round-trip.
  for (const operations of [
    [supersession],
    [revocation],
    [{ kind: 'merge', predecessorIds: [A, B], successorId: C, sourcePointer: POINTER, sourceDigest: DIGEST }],
    [{ kind: 'split', predecessorId: A, successorIds: [B, C], sourcePointer: POINTER, sourceDigest: DIGEST }],
    [{ kind: 'correction', predecessorId: A, successorId: B, sourcePointer: POINTER, sourceDigest: DIGEST }],
  ]) {
    const result = validateLineagePersistence(request({ plan: plan(operations) }));
    assert.ok(result.ok, `a legitimate plan must validate: ${JSON.stringify(result)}`);
  }
});
