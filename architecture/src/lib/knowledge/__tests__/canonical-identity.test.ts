/**
 * K3-A canonical knowledge identity + immutable versions — pure logic suite.
 *
 * Opens no connection. It proves the DERIVATION law (what makes two candidates
 * the same record and what keeps them apart), the NORMALIZATION law (how narrow
 * it is allowed to be), the frozen durable surfaces, and the adapter's closed
 * classification of a write that appended nothing. The sibling acceptance suite
 * proves the same rules against real constraints and a real database clock;
 * neither substitutes for the other.
 *
 * Ceiling: identity and immutable versions only. Nothing here aliases, relates,
 * merges, splits, resolves freshness, or publishes.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { KNOWLEDGE_KINDS } from '../contracts.js';
import {
  ADMIT_KNOWLEDGE_VERSION_SQL,
  CASE_FOLDED_KNOWLEDGE_KINDS,
  DISPLAY_LABEL_MAX_BYTES,
  KNOWLEDGE_CANONICAL_IDENTITY_CONTRACT,
  KNOWLEDGE_RECORD_COLUMNS,
  KNOWLEDGE_RECORD_VERSION_COLUMNS,
  LOCAL_KEY_MAX_BYTES,
  admitKnowledgeVersion,
  deriveCanonicalKnowledgeIdentity,
  deriveStatementDigest,
  normalizeLookupKey,
} from '../canonical-identity.js';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const OTHER_PROJECT = '22222222-2222-4222-8222-222222222222';
const JOB = `job_${'a'.repeat(32)}`;
const CAPSULE = `kcap_${'b'.repeat(32)}`;
const OPERATION = 'k3-op-1';
const LEASE = 'k3-worker-1';

function identityInput(overrides: Record<string, unknown> = {}) {
  return {
    projectId: PROJECT,
    contextId: 'ordering-domain',
    knowledgeKind: 'glossary_term',
    localKey: 'purchase order',
    ...overrides,
  } as Parameters<typeof deriveCanonicalKnowledgeIdentity>[0];
}

function admitInput(overrides: Record<string, unknown> = {}) {
  return {
    projectId: PROJECT,
    contextId: 'ordering-domain',
    knowledgeKind: 'glossary_term',
    localKey: 'purchase order',
    displayLabel: 'Purchase Order',
    statement: 'A purchase order authorises procurement against an approved budget line.',
    assertionClass: 'explicit_fact',
    jobId: JOB,
    operationId: OPERATION,
    capsuleId: CAPSULE,
    // The WHOLE K2 fence the capsule row records, not the attempt alone. Every
    // one of these is compared against the live capsule row by the database.
    leaseId: LEASE,
    attempt: 1,
    leaseEpoch: 1,
    generation: 1,
    ...overrides,
  } as Parameters<typeof admitKnowledgeVersion>[1];
}

/** Dispatches on SQL substrings, in declared order. Records every statement. */
function fakeClient(handlers: Array<{ match: string; rows: unknown[] }>, log: string[] = []) {
  return {
    log,
    async query(sql: string): Promise<{ rows: any[] }> {
      log.push(sql);
      const handler = handlers.find((entry) => sql.includes(entry.match));
      if (!handler) throw new Error(`unexpected query: ${sql.slice(0, 80)}`);
      return { rows: handler.rows as any[] };
    },
  };
}

const okIdentity = () => {
  const derived = deriveCanonicalKnowledgeIdentity(identityInput());
  assert.equal(derived.ok, true);
  return derived.ok ? derived.value : null!;
};

// --- frozen surfaces ---------------------------------------------------------

test('the durable surfaces and the identity contract are frozen', () => {
  assert.equal(KNOWLEDGE_CANONICAL_IDENTITY_CONTRACT, 'knowledge_canonical_identity/v1');
  assert.equal(KNOWLEDGE_RECORD_COLUMNS.length, 9);
  assert.equal(KNOWLEDGE_RECORD_VERSION_COLUMNS.length, 12);
  // `normalized_statement` is deliberately present: MASTER_PLAN S9.2 freezes a
  // BOUNDED statement as a legitimate knowledge field. Everything below it is a
  // raw sink S9.2 forbids outright, and no column may name one.
  for (const column of [...KNOWLEDGE_RECORD_COLUMNS, ...KNOWLEDGE_RECORD_VERSION_COLUMNS]) {
    assert.doesNotMatch(
      column,
      /prompt|transcript|stdout|stderr|body|content|result|proposal|provider|account|model|credential|secret|token|password|path|payload|cwd/i,
      `column ${column} names a forbidden raw sink`,
    );
  }
});

// --- derivation law ----------------------------------------------------------

test('identity derivation is deterministic for the same scoped facts', () => {
  const a = deriveCanonicalKnowledgeIdentity(identityInput());
  const b = deriveCanonicalKnowledgeIdentity(identityInput());
  assert.equal(a.ok && b.ok, true);
  assert.ok(a.ok && b.ok && a.value.knowledgeId === b.value.knowledgeId);
  assert.match(a.ok ? a.value.knowledgeId : '', /^know_[0-9a-f]{32}$/);
});

test('the same local term in a different bounded context is a different record', () => {
  const a = deriveCanonicalKnowledgeIdentity(identityInput());
  const b = deriveCanonicalKnowledgeIdentity(identityInput({ contextId: 'billing-domain' }));
  assert.ok(a.ok && b.ok && a.value.knowledgeId !== b.value.knowledgeId);
});

test('the same local term under a different knowledge kind is a different record', () => {
  const a = deriveCanonicalKnowledgeIdentity(identityInput());
  const b = deriveCanonicalKnowledgeIdentity(identityInput({ knowledgeKind: 'entity' }));
  assert.ok(a.ok && b.ok && a.value.knowledgeId !== b.value.knowledgeId);
});

test('the same local term in another project is a different record', () => {
  const a = deriveCanonicalKnowledgeIdentity(identityInput());
  const b = deriveCanonicalKnowledgeIdentity(identityInput({ projectId: OTHER_PROJECT }));
  assert.ok(a.ok && b.ok && a.value.knowledgeId !== b.value.knowledgeId);
});

test('identity survives a display rename because only the lookup key participates', () => {
  // Derivation takes no display label at all. This is what makes rename a
  // metadata change rather than a new record: the label a control room shows
  // can move without rewriting evidence, decisions, or historical references.
  const derived = okIdentity();
  const renamed = deriveCanonicalKnowledgeIdentity(identityInput({ localKey: 'Purchase  Order' }));
  assert.ok(renamed.ok && renamed.value.knowledgeId === derived.knowledgeId);
});

// --- normalization law -------------------------------------------------------

test('lookup normalization is narrow: NFC, trimmed, whitespace-collapsed', () => {
  // Composed vs decomposed "é" must land on one key, and internal runs collapse.
  const composed = normalizeLookupKey('glossary_term', '  Cafe\u0301   Order \n');
  assert.equal(composed, 'café order');
  assert.equal(normalizeLookupKey('glossary_term', 'caf\u00e9 order'), composed);
});

test('case folding applies only to kinds whose contract permits it', () => {
  assert.equal(normalizeLookupKey('glossary_term', 'Purchase Order'), 'purchase order');
  // `requirement` may carry a stable external/schema identity, where case is
  // meaning. Failing to fold only ever produces a SEPARATE record for review;
  // folding wrongly would silently conflate two distinct concepts.
  assert.equal(normalizeLookupKey('requirement', 'REQ-001'), 'REQ-001');
});

test('the case-folded kind set is a strict closed subset of the knowledge vocabulary', () => {
  assert.ok(CASE_FOLDED_KNOWLEDGE_KINDS.length > 0);
  assert.ok(CASE_FOLDED_KNOWLEDGE_KINDS.length < KNOWLEDGE_KINDS.length);
  for (const kind of CASE_FOLDED_KNOWLEDGE_KINDS) {
    assert.ok((KNOWLEDGE_KINDS as readonly string[]).includes(kind), kind);
  }
});

test('the statement digest binds assertion class and versioned label, not wording alone', () => {
  // The same sentence asserted as fact and as inference are different claims,
  // and a label-only rename is a distinct immutable version rather than an
  // exact duplicate that silently discards terminology metadata.
  const statement = 'Budget approval precedes procurement.';
  const digest = deriveStatementDigest as unknown as (
    assertionClass: string,
    statement: string,
    displayLabel: string,
  ) => string;
  assert.notEqual(
    digest('explicit_fact', statement, 'Budget Approval'),
    digest('inference', statement, 'Budget Approval'),
  );
  assert.notEqual(
    digest('explicit_fact', statement, 'Budget Approval'),
    digest('explicit_fact', statement, 'Budget Gate'),
  );
  assert.match(digest('explicit_fact', statement, 'Budget Approval'), /^[0-9a-f]{64}$/);
});

test('the admission statement DB-fences the WHOLE K2 lease fence, not the attempt alone', async () => {
  // The capsule row records FOUR fence facts — lease_id, attempt, lease_epoch,
  // generation — and K2's own migration controls supersession with all of them
  // (`attempt` strictly increasing, `(generation, lease_epoch)` never
  // backwards). Matching `attempt` alone would leave three of the four
  // unchecked, so a worker holding a DEAD lease could still admit a statement
  // provided the number it declared happened to equal the live row's.
  //
  // Each is a distinct forgery the others do not cover:
  //   lease_id     a different HOLDER entirely — the evicted worker case,
  //                where a takeover changed who owns the job.
  //   attempt      a retry generation within one holder.
  //   lease_epoch  a re-acquisition of the same job, which K1 bumps on EVERY
  //                acquire including takeover of an expired lease.
  //   generation   a new lease SCOPE, i.e. the job was reset entirely.
  for (const fence of [
    /AND kci\.lease_id = \$14::text/,
    /AND kci\.attempt = \$15::int/,
    /AND kci\.lease_epoch = \$16::int/,
    /AND kci\.generation = \$17::int/,
  ]) {
    assert.match(ADMIT_KNOWLEDGE_VERSION_SQL, fence);
  }

  const client = { async query(): Promise<{ rows: any[] }> { throw new Error('must not be called'); } };
  for (const bad of [
    { attempt: 0 }, { attempt: 1.5 }, { attempt: 1001 },
    { leaseEpoch: 0 }, { generation: 0 },
    { leaseId: '' }, { leaseId: 'not a lease id' },
  ]) {
    const outcome = await admitKnowledgeVersion(client, admitInput(bad));
    assert.equal(outcome.ok, false, JSON.stringify(bad));
    assert.ok(!outcome.ok && outcome.error === 'invalid_knowledge_identity', JSON.stringify(bad));
  }
});

test('a stale worker cannot admit by CLAIMING a newer attempt than it ran under', async () => {
  // THE REGRESSION. A worker from attempt 1 is fenced out, notices nothing, and
  // lies: it declares attempt 2 because that is what the live capsule row now
  // says. Under an attempt-only fence bound to the caller's own claim, that lie
  // MATCHES and the straggler admits a statement its lease no longer
  // authorises.
  //
  // It cannot work here, because the fence is not the attempt alone. K1 bumps
  // `lease_epoch` on EVERY acquisition — including takeover of an expired
  // lease — so the attempt-2 row carries an epoch and (on takeover) a lease_id
  // the attempt-1 straggler cannot reproduce. Declaring the number does not
  // confer the fence; the row it fails to match is the database's answer.
  const live = { lease_id: 'k3-worker-2', attempt: 2, lease_epoch: 2, generation: 1 };
  const client = {
    params: [] as unknown[][],
    async query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> {
      this.params.push(params ?? []);
      if (!sql.includes('WITH capsule AS')) return { rows: [] };
      // Exactly what the real statement does: every fence column must equal the
      // live row, or the capsule CTE is empty and the whole statement is gated
      // off. $14..$17 are lease_id, attempt, lease_epoch, generation.
      const [leaseId, attempt, leaseEpoch, generation] = (params ?? []).slice(13, 17);
      const matches = leaseId === live.lease_id && attempt === live.attempt
        && leaseEpoch === live.lease_epoch && generation === live.generation;
      return {
        rows: matches
          ? [{
            knowledge_id: okIdentity().knowledgeId, identity_created: true, version_no: 1,
            statement_digest: 'd'.repeat(64), job_id: JOB, operation_id: OPERATION,
            capsule_id: CAPSULE, source_digest: 'e'.repeat(64),
          }]
          : [],
      };
    },
  };

  // The straggler claims the CURRENT attempt number while still carrying its
  // own dead epoch and its own holder id. Refused — nothing was written.
  const liar = await admitKnowledgeVersion(client, admitInput({
    leaseId: 'k3-worker-1', attempt: 2, leaseEpoch: 1, generation: 1,
  }));
  assert.equal(liar.ok, false);
  assert.ok(!liar.ok && liar.error === 'capsule_not_dispatched');

  // Claiming the epoch too, but under the OLD holder, is still refused: a
  // takeover moved the lease to another worker entirely.
  const liarWithEpoch = await admitKnowledgeVersion(client, admitInput({
    leaseId: 'k3-worker-1', attempt: 2, leaseEpoch: 2, generation: 1,
  }));
  assert.ok(!liarWithEpoch.ok && liarWithEpoch.error === 'capsule_not_dispatched');

  // And a straggler declaring a number NOBODY holds cannot launder currency by
  // overshooting — a higher attempt simply stops matching.
  const overshoot = await admitKnowledgeVersion(client, admitInput({
    leaseId: 'k3-worker-2', attempt: 3, leaseEpoch: 2, generation: 1,
  }));
  assert.ok(!overshoot.ok && overshoot.error === 'capsule_not_dispatched');

  // The genuine current holder, declaring exactly what the live row records,
  // is admitted. This is what proves the refusals above are the FENCE and not
  // a statement that refuses everything.
  const current = await admitKnowledgeVersion(client, admitInput({
    leaseId: 'k3-worker-2', attempt: 2, leaseEpoch: 2, generation: 1,
  }));
  assert.ok(current.ok);
});

// --- fail-closed validation --------------------------------------------------

test('an oversize local key is refused rather than truncated', () => {
  const result = deriveCanonicalKnowledgeIdentity(identityInput({ localKey: 'x'.repeat(LOCAL_KEY_MAX_BYTES + 1) }));
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.errors.some((e) => e.code === 'K3_LOCAL_KEY_INVALID'));
});

test('an empty local key is refused', () => {
  const result = deriveCanonicalKnowledgeIdentity(identityInput({ localKey: '   ' }));
  assert.ok(!result.ok && result.errors.some((e) => e.code === 'K3_LOCAL_KEY_INVALID'));
});

test('raw sink text in a local key is refused, never stripped', () => {
  const result = deriveCanonicalKnowledgeIdentity(identityInput({ localKey: 'api_key: sk-abcdefgh' }));
  assert.ok(!result.ok && result.errors.some((e) => e.code === 'K3_FORBIDDEN_CONTENT'));
});

test('an unknown knowledge kind is refused', () => {
  const result = deriveCanonicalKnowledgeIdentity(identityInput({ knowledgeKind: 'data_ownership' }));
  assert.ok(!result.ok && result.errors.some((e) => e.code === 'K3_KNOWLEDGE_KIND_UNKNOWN'));
});

test('an invalid project or context identity is refused', () => {
  const badProject = deriveCanonicalKnowledgeIdentity(identityInput({ projectId: '' }));
  assert.ok(!badProject.ok && badProject.errors.some((e) => e.code === 'K3_PROJECT_ID_INVALID'));
  const badContext = deriveCanonicalKnowledgeIdentity(identityInput({ contextId: 'a b' }));
  assert.ok(!badContext.ok && badContext.errors.some((e) => e.code === 'K3_CONTEXT_ID_INVALID'));
});

// --- the admission statement -------------------------------------------------

test('the admission statement takes its K2 provenance from the capsule row', () => {
  // The capsule identity table is JOINed, so a version can only exist for an
  // operation that was actually dispatched in this project. `source_digest` is
  // PROJECTED from that row rather than accepted from the caller, which is what
  // stops a caller declaring a source it never worked over.
  assert.match(ADMIT_KNOWLEDGE_VERSION_SQL, /FROM knowledge_capsule_identity kci/);
  // The capsule row is looked up under the SAME project parameter the identity
  // is derived and written under ($2), so cross-project provenance cannot be
  // borrowed even before the composite foreign key would refuse it.
  assert.match(ADMIT_KNOWLEDGE_VERSION_SQL, /WHERE kci\.project_id = \$2::uuid/);
  // Both provenance columns are projected FROM that row, never bound from a
  // caller-supplied parameter.
  assert.match(ADMIT_KNOWLEDGE_VERSION_SQL, /SELECT kci\.capsule_id, kci\.source_digest/);
  assert.match(ADMIT_KNOWLEDGE_VERSION_SQL, /capsule\.capsule_id, capsule\.source_digest/);
  assert.match(ADMIT_KNOWLEDGE_VERSION_SQL, /ON CONFLICT \(knowledge_id\) DO UPDATE/);
  // Append-only: the version CTE inserts and never updates an existing version.
  assert.doesNotMatch(ADMIT_KNOWLEDGE_VERSION_SQL, /UPDATE knowledge_record_versions/);

  // The capsule gate comes FIRST and the identity upsert selects FROM it, so an
  // undispatched operation writes nothing at all — not even a dangling identity
  // row. Ordering is load-bearing, so it is asserted rather than assumed.
  assert.ok(
    ADMIT_KNOWLEDGE_VERSION_SQL.indexOf('capsule AS') < ADMIT_KNOWLEDGE_VERSION_SQL.indexOf('ident AS'),
    'the capsule provenance gate must precede the identity upsert',
  );
  assert.match(ADMIT_KNOWLEDGE_VERSION_SQL, /INTO knowledge_records[\s\S]*?SELECT[\s\S]*?FROM capsule/);
  // The exact-duplicate probe lives INSIDE the statement: a duplicate claim
  // under a DIFFERENT operation does not collide with the operation unique
  // constraint, so without this it would append a redundant version.
  assert.match(ADMIT_KNOWLEDGE_VERSION_SQL, /NOT EXISTS \(SELECT 1 FROM current WHERE current\.statement_digest = \$13::text\)/);
});

test('a retry that appends nothing does not move the identity watermark', () => {
  // `updated_at` answers "when did this record last say something new". An
  // exact retry, an exact scoped duplicate, and a refused conflict all append
  // NOTHING, so moving it for them would make every reader's staleness check a
  // lie — and would rewrite a tuple on a path whose whole contract is inertness.
  //
  // The guard is what makes that structural: with `appendable` false the
  // conflict action does not fire, so no UPDATE is issued at all.
  assert.match(
    ADMIT_KNOWLEDGE_VERSION_SQL,
    /ON CONFLICT \(knowledge_id\) DO UPDATE SET updated_at = clock_timestamp\(\)\s*\n\s*WHERE EXISTS \(SELECT 1 FROM appendable\)/,
  );
  // The SAME decision gates the version insert, so the watermark and the
  // history can never disagree about whether an append happened.
  assert.match(ADMIT_KNOWLEDGE_VERSION_SQL, /FROM resolved, nextver, capsule[\s\S]*?AND EXISTS \(SELECT 1 FROM appendable\)/);
  // `appendable` is decided from the capsule gate plus both duplicate probes —
  // the current claim and this operation's prior answer.
  assert.match(
    ADMIT_KNOWLEDGE_VERSION_SQL,
    /appendable AS \(\s*\n\s*SELECT 1 AS go\s*\n\s*FROM capsule\s*\n\s*WHERE NOT EXISTS \(SELECT 1 FROM current[\s\S]*?AND NOT EXISTS \(SELECT 1 FROM priorop\)/,
  );
  // A guarded DO UPDATE returns nothing when its WHERE is false, so the inert
  // case needs its own read of the identity — and that read is itself gated on
  // the capsule, or an undispatched operation would stop being refused.
  assert.match(ADMIT_KNOWLEDGE_VERSION_SQL, /FROM knowledge_records r, capsule/);
  assert.match(ADMIT_KNOWLEDGE_VERSION_SQL, /AND NOT EXISTS \(SELECT 1 FROM ident\)/);
  // `updated_at` is written in exactly two places: the initial INSERT's own
  // value, and the guarded watermark move. Nothing else may touch it.
  assert.equal((ADMIT_KNOWLEDGE_VERSION_SQL.match(/updated_at/g) ?? []).length, 2);
});

test('the admission statement writes no raw sink column', () => {
  assert.doesNotMatch(
    ADMIT_KNOWLEDGE_VERSION_SQL,
    /\b(raw_|prompt|transcript|stdout|stderr|source_body|content_body|payload|credential|secret)\b/i,
  );
});

// --- adapter classification --------------------------------------------------

test('a malformed candidate is refused before any statement is issued', async () => {
  const client = { async query(): Promise<{ rows: any[] }> { throw new Error('must not be called'); } };
  const outcome = await admitKnowledgeVersion(client, admitInput({ knowledgeKind: 'nope' }));
  assert.equal(outcome.ok, false);
  assert.ok(!outcome.ok && outcome.error === 'invalid_knowledge_identity');
});

test('a new identity with its first version reports recorded', async () => {
  const identity = okIdentity();
  const client = fakeClient([{
    match: 'WITH capsule AS',
    rows: [{
      knowledge_id: identity.knowledgeId, identity_created: true, version_no: 1,
      statement_digest: 'd'.repeat(64), job_id: JOB, operation_id: OPERATION,
      capsule_id: CAPSULE, source_digest: 'e'.repeat(64),
    }],
  }]);
  const outcome = await admitKnowledgeVersion(client, admitInput());
  assert.ok(outcome.ok && outcome.status === 'recorded');
  assert.equal(outcome.ok && outcome.stored.versionNo, 1);
  assert.equal(client.log.length, 1);
});

test('a changed statement on an existing identity appends a version', async () => {
  const identity = okIdentity();
  const client = fakeClient([{
    match: 'WITH capsule AS',
    rows: [{
      knowledge_id: identity.knowledgeId, identity_created: false, version_no: 2,
      statement_digest: 'd'.repeat(64), job_id: JOB, operation_id: 'k3-op-2',
      capsule_id: CAPSULE, source_digest: 'e'.repeat(64),
    }],
  }]);
  const outcome = await admitKnowledgeVersion(client, admitInput({ operationId: 'k3-op-2' }));
  assert.ok(outcome.ok && outcome.status === 'version_appended');
  assert.equal(outcome.ok && outcome.stored.versionNo, 2);
});

test('an exact scoped duplicate closes without changing canonical authority', async () => {
  const identity = okIdentity();
  const digest = deriveStatementDigest('explicit_fact', admitInput().statement, admitInput().displayLabel);
  const client = fakeClient([
    { match: 'WITH capsule AS', rows: [{ knowledge_id: identity.knowledgeId, identity_created: false, version_no: null }] },
    { match: 'AND v.operation_id =', rows: [] },
    {
      match: 'ORDER BY v.version_no DESC',
      rows: [{
        knowledge_id: identity.knowledgeId, project_id: PROJECT, version_no: 3,
        statement_digest: digest, job_id: JOB, operation_id: 'earlier-op',
        capsule_id: CAPSULE, source_digest: 'e'.repeat(64),
      }],
    },
  ]);
  const outcome = await admitKnowledgeVersion(client, admitInput({ operationId: 'k3-op-9' }));
  assert.ok(outcome.ok && outcome.status === 'exact_duplicate');
  // The canonical version is untouched — still the earlier operation's version 3.
  assert.equal(outcome.ok && outcome.stored.versionNo, 3);
  assert.equal(outcome.ok && outcome.stored.operationId, 'earlier-op');
});

test('an exact retry of the same operation is inert and reports duplicate', async () => {
  const identity = okIdentity();
  const digest = deriveStatementDigest('explicit_fact', admitInput().statement, admitInput().displayLabel);
  const client = fakeClient([
    { match: 'WITH capsule AS', rows: [{ knowledge_id: identity.knowledgeId, identity_created: false, version_no: null }] },
    {
      match: 'AND v.operation_id =',
      rows: [{
        knowledge_id: identity.knowledgeId, project_id: PROJECT, version_no: 1,
        statement_digest: digest, job_id: JOB, operation_id: OPERATION,
        capsule_id: CAPSULE, source_digest: 'e'.repeat(64),
      }],
    },
  ]);
  const outcome = await admitKnowledgeVersion(client, admitInput());
  assert.ok(outcome.ok && outcome.status === 'duplicate');
  assert.equal(outcome.ok && outcome.stored.versionNo, 1);
});

test('a conflicting retry of the same operation is refused, never overwritten', async () => {
  const identity = okIdentity();
  const client = fakeClient([
    { match: 'WITH capsule AS', rows: [{ knowledge_id: identity.knowledgeId, identity_created: false, version_no: null }] },
    {
      match: 'AND v.operation_id =',
      rows: [{
        knowledge_id: identity.knowledgeId, project_id: PROJECT, version_no: 1,
        statement_digest: 'f'.repeat(64), job_id: JOB, operation_id: OPERATION,
        capsule_id: CAPSULE, source_digest: 'e'.repeat(64),
      }],
    },
  ]);
  const outcome = await admitKnowledgeVersion(client, admitInput());
  assert.ok(!outcome.ok && outcome.error === 'operation_conflict');
});

test('a version whose operation was never dispatched writes nothing at all', async () => {
  // The capsule CTE is FIRST and everything is gated on it, so an undispatched
  // operation returns no row whatsoever — not even an identity. This is what
  // stops a refused version leaving a dangling knowledge_records row behind.
  const client = fakeClient([{ match: 'WITH capsule AS', rows: [] }]);
  const outcome = await admitKnowledgeVersion(client, admitInput());
  assert.ok(!outcome.ok && outcome.error === 'capsule_not_dispatched');
  // One statement, and no classification round trip was needed.
  assert.equal(client.log.length, 1);
});

test('a driver failure becomes a closed code and never carries the message', async () => {
  const client = {
    async query(): Promise<{ rows: any[] }> {
      throw new Error('connection to postgres://user:secret@host failed');
    },
  };
  const outcome = await admitKnowledgeVersion(client, admitInput());
  assert.ok(!outcome.ok && outcome.error === 'admission_failed');
  assert.doesNotMatch(JSON.stringify(outcome), /secret|postgres:\/\//);
});

test('display labels are bounded and reject machine paths', async () => {
  const client = { async query(): Promise<{ rows: any[] }> { throw new Error('must not be called'); } };
  const tooLong = await admitKnowledgeVersion(client, admitInput({ displayLabel: 'x'.repeat(DISPLAY_LABEL_MAX_BYTES + 1) }));
  assert.ok(!tooLong.ok && tooLong.error === 'invalid_knowledge_identity');
  const path = await admitKnowledgeVersion(client, admitInput({ displayLabel: 'C:\\Users\\ikhwan\\notes.md' }));
  assert.ok(!path.ok && path.error === 'invalid_knowledge_identity');
});
