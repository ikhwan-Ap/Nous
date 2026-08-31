/**
 * K3 publication bridge LANE.
 *
 * The bridge decision and persistence modules are tested separately. What is
 * specific to the lane is its failure posture: a scheduled worker that reports
 * a quiet zero-work success when its project is unregistered, its slug is
 * malformed, or the database is unreachable would look permanently healthy
 * while no admitted knowledge ever reached authority. Each of those is asserted
 * to be its OWN error rather than `ok: true, workUnits: 0`.
 *
 * The second concern is status honesty in the other direction: a candidate
 * awaiting a person must NOT degrade the lane. Held is the review gate working;
 * only a candidate the rules admitted and the publication gate then refused
 * means the two disagree.
 */
import { strict as assert } from 'node:assert';
import test from 'node:test';
import { projectPendingKnowledgePublications } from '../publication-bridge-worker.js';

const PROJECT_ID = '11111111-2222-3333-4444-555555555555';

/**
 * A client that answers the project resolution and then returns rows for the
 * candidate selection. Publication itself is never reached in these tests: the
 * lane's own contract is scope resolution, bounding, and result mapping.
 */
function client(over: {
  resolveRows?: any[];
  candidateRows?: any[];
  throwOn?: string;
  seen?: { sql: string; params?: unknown[] }[];
} = {}) {
  return {
    async query(sql: string, params?: unknown[]) {
      over.seen?.push({ sql, params });
      if (over.throwOn && sql.includes(over.throwOn)) throw new Error('database is gone');
      if (sql.includes('FROM projects')) {
        return { rows: over.resolveRows ?? [{ id: PROJECT_ID }] };
      }
      if (sql.includes('knowledge_candidate_receipts')) {
        return { rows: over.candidateRows ?? [] };
      }
      return { rows: [] };
    },
  };
}

test('an unregistered project is refused, not reported as a clean idle pass', async () => {
  const result = await projectPendingKnowledgePublications(
    { databaseUrl: '', registeredProjectSlug: 'nous', limit: 10 },
    { client: client({ resolveRows: [] }) },
  );
  assert.equal(result.ok, false);
  assert.equal(result.ok === false ? result.error : null, 'project_not_registered');
});

test('a resolved id that is not a uuid is refused rather than used as a scope', async () => {
  // Defence in depth: every knowledge table keys by uuid, so a non-uuid scope
  // could only ever raise at the database, after the lane already believed it
  // held a trusted scope.
  const result = await projectPendingKnowledgePublications(
    { databaseUrl: '', registeredProjectSlug: 'nous', limit: 10 },
    { client: client({ resolveRows: [{ id: 'not-a-uuid' }] }) },
  );
  assert.equal(result.ok, false);
  assert.equal(result.ok === false ? result.error : null, 'project_not_registered');
});

test('a malformed slug is refused before any statement is scoped by it', async () => {
  const seen: { sql: string }[] = [];
  const result = await projectPendingKnowledgePublications(
    { databaseUrl: '', registeredProjectSlug: '../../etc', limit: 10 },
    { client: client({ seen }) },
  );
  assert.equal(result.ok, false);
  assert.equal(result.ok === false ? result.error : null, 'invalid_worker_input');
  assert.equal(seen.length, 0, 'no query may run before the scope is valid');
});

test('a lane with no database url and no client refuses instead of idling', async () => {
  const result = await projectPendingKnowledgePublications(
    { databaseUrl: '', registeredProjectSlug: 'nous', limit: 10 },
  );
  assert.equal(result.ok, false);
  assert.equal(result.ok === false ? result.error : null, 'no_database_url');
});

test('a database failure is a lane failure, never a zero-work success', async () => {
  const result = await projectPendingKnowledgePublications(
    { databaseUrl: '', registeredProjectSlug: 'nous', limit: 10 },
    { client: client({ throwOn: 'FROM projects' }) },
  );
  assert.equal(result.ok, false);
  assert.equal(result.ok === false ? result.error : null, 'knowledge_publication_bridge_failed');
});

test('an empty backlog is a clean ok pass', async () => {
  const result = await projectPendingKnowledgePublications(
    { databaseUrl: '', registeredProjectSlug: 'nous', limit: 10 },
    { client: client({ candidateRows: [] }) },
  );
  assert.equal(result.ok, true);
  assert.equal(result.ok === true ? result.status : null, 'ok');
  assert.equal(result.ok === true ? result.workUnits : null, 0);
  assert.equal(result.ok === true ? result.truncated : null, false);
});

test('a held candidate is reported without degrading the lane', async () => {
  // A conflict is the review gate working as designed. A lane that went
  // degraded here would cry wolf on every pass that correctly deferred to a
  // person, and a real refusal would then be invisible in the noise.
  const conflicted = {
    knowledge_id: 'know_' + 'a'.repeat(32),
    version_no: 1,
    operation_id: 'op-1',
    job_id: 'job-1',
    classification: 'conflict_or_ambiguous',
    requires_review: true,
    review_kind: 'review_required',
    review_reason: 'conflicting_evidence',
    governing_decision_ids: [],
    knowledge_kind: 'architecture_driver',
    producer_id: 'lease-1',
  };
  const result = await projectPendingKnowledgePublications(
    { databaseUrl: '', registeredProjectSlug: 'nous', limit: 10 },
    { client: client({ candidateRows: [conflicted] }) },
  );
  assert.equal(result.ok, true);
  assert.equal(result.ok === true ? result.status : null, 'ok');
  assert.equal(result.ok === true ? result.held : null, 1);
  assert.equal(result.ok === true ? result.workUnits : null, 0);
});

test('the pass is bounded and discloses a full batch rather than assuming it drained', async () => {
  const rows = Array.from({ length: 2 }, (_, index) => ({
    knowledge_id: `know_${String(index).repeat(32).slice(0, 32)}`,
    version_no: 1,
    operation_id: `op-${index}`,
    job_id: `job-${index}`,
    classification: 'conflict_or_ambiguous',
    requires_review: true,
    review_kind: 'review_required',
    review_reason: 'conflicting_evidence',
    governing_decision_ids: [],
    knowledge_kind: 'constraint',
    producer_id: `lease-${index}`,
  }));
  const seen: { sql: string; params?: unknown[] }[] = [];
  const result = await projectPendingKnowledgePublications(
    { databaseUrl: '', registeredProjectSlug: 'nous', limit: 2 },
    { client: client({ candidateRows: rows, seen }) },
  );
  assert.equal(result.ok, true);
  assert.equal(result.ok === true ? result.truncated : null, true);

  const selection = seen.find((entry) => entry.sql.includes('knowledge_candidate_receipts'));
  assert.ok(selection, 'the lane must run a bounded selection');
  assert.deepEqual(selection.params, [PROJECT_ID, 2]);
});

test('an unbounded or absurd limit is clamped, never passed through', async () => {
  const seen: { sql: string; params?: unknown[] }[] = [];
  await projectPendingKnowledgePublications(
    { databaseUrl: '', registeredProjectSlug: 'nous', limit: 10_000 },
    { client: client({ seen }) },
  );
  const selection = seen.find((entry) => entry.sql.includes('knowledge_candidate_receipts'));
  assert.ok(selection);
  assert.equal((selection.params as unknown[])[1], 200);

  const negative: { sql: string; params?: unknown[] }[] = [];
  await projectPendingKnowledgePublications(
    { databaseUrl: '', registeredProjectSlug: 'nous', limit: -5 },
    { client: client({ seen: negative }) },
  );
  const negativeSelection = negative.find((entry) => entry.sql.includes('knowledge_candidate_receipts'));
  assert.ok(negativeSelection);
  assert.equal((negativeSelection.params as unknown[])[1], 1);
});
