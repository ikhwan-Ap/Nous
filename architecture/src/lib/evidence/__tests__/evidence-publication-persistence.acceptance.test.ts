/**
 * Task 415 — evidence publication reservation persistence, guarded isolated
 * PostgreSQL acceptance.
 *
 * Deliberately SEPARATE from the K1 job suite. The two concerns share a
 * migration file but no table, foreign key, or lifecycle, and their acceptance
 * must be able to fail independently.
 *
 * Proves against a real database:
 *   * reserve is idempotent on (project, operation) and reports deduped;
 *   * a retry declaring different bytes for the same operation is a CONFLICT;
 *   * reserved -> finalized is the only legal transition;
 *   * a finalized reservation cannot return to reserved;
 *   * reservation identity (project/operation/digest/size) is immutable;
 *   * cross-project reservations never collide or leak;
 *   * unfinalized reservations are recoverable;
 *   * nothing durable carries a path or body.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import {
  EVIDENCE_UNFINALIZED_LIST_LIMIT,
  createEvidencePublicationPersistence,
  deriveReservationId,
  listUnfinalizedPage,
} from '../publication-persistence.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';
const digestOf = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

test('real PostgreSQL: reserve is idempotent per operation and a changed body is a conflict', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, `e415a-${suffix}`, 'Task 415 acceptance']);
    const persistence = createEvidencePublicationPersistence(pool as never);

    const operationId = `op-${suffix}`;
    const digest = digestOf(`task-415-body-${suffix}`);
    const sizeBytes = 128;

    // --- first reservation ----------------------------------------------
    const first = await persistence.reserve({ projectId, operationId, digest, sizeBytes });
    assert.equal(first.ok, true, `reserve failed: ${JSON.stringify(first)}`);
    assert.ok(first.ok);
    assert.equal(first.deduped, false, 'the first reservation is not a dedupe');
    assert.equal(first.reservationId, deriveReservationId(projectId, operationId));

    const stored = await observer.query(
      'SELECT id, project_id, operation_id, digest, size_bytes, state, finalized_at FROM evidence_publication_reservations WHERE project_id = $1',
      [projectId],
    );
    assert.equal(stored.rows.length, 1);
    // Admitted but NOT available: this is the state artifact_registry could not express.
    assert.equal(stored.rows[0].state, 'reserved');
    assert.equal(stored.rows[0].finalized_at, null);
    // No path, no body, no filename anywhere in durable state.
    const serialized = JSON.stringify(stored.rows[0]);
    assert.equal(/[\\/](?:Users|home|tmp|var)[\\/]/.test(serialized), false, 'reservation must not persist a host path');
    assert.equal(serialized.includes('.md'), false, 'reservation must not persist a filename');

    // --- exact retry dedupes onto the SAME row ---------------------------
    const retry = await persistence.reserve({ projectId, operationId, digest, sizeBytes });
    assert.ok(retry.ok);
    assert.equal(retry.deduped, true, 'an exact retry must report deduped');
    assert.equal(retry.reservationId, first.reservationId);
    const afterRetry = await observer.query('SELECT count(*)::int AS n FROM evidence_publication_reservations WHERE project_id = $1', [projectId]);
    assert.equal(afterRetry.rows[0].n, 1, 'an exact retry must not create a second reservation');

    // --- same operation, DIFFERENT bytes is a conflict --------------------
    const conflictDigest = await persistence.reserve({
      projectId, operationId, digest: digestOf(`task-415-other-${suffix}`), sizeBytes,
    });
    assert.equal(conflictDigest.ok, false, 'a changed digest under the same operation must conflict');
    assert.ok(!conflictDigest.ok);
    assert.equal(conflictDigest.error, 'reservation_conflict');

    const conflictSize = await persistence.reserve({ projectId, operationId, digest, sizeBytes: sizeBytes + 1 });
    assert.equal(conflictSize.ok, false, 'a changed byte size under the same operation must conflict');
    assert.ok(!conflictSize.ok);
    assert.equal(conflictSize.error, 'reservation_conflict');

    // A conflict must not have mutated the stored reservation.
    const unchanged = await observer.query(
      'SELECT digest, size_bytes, state FROM evidence_publication_reservations WHERE project_id = $1',
      [projectId],
    );
    assert.equal(unchanged.rows[0].digest, digest);
    assert.equal(Number(unchanged.rows[0].size_bytes), sizeBytes);
    assert.equal(unchanged.rows[0].state, 'reserved');

    // --- read reflects reserved-but-not-finalized ------------------------
    const read = await persistence.readReservation({ projectId, operationId });
    assert.ok(read);
    assert.equal(read.finalized, false);
    assert.equal(read.digest, digest);
    assert.equal(read.sizeBytes, sizeBytes);

    // --- recovery sees the unfinalized reservation -----------------------
    const unfinalized = await persistence.listUnfinalized(projectId);
    assert.equal(unfinalized.length, 1);
    assert.ok(unfinalized[0].ok);
    assert.equal(unfinalized[0].reservationId, first.reservationId);

    // --- finalize is the only transition to available --------------------
    const finalized = await persistence.finalize({ reservationId: first.reservationId, digest, sizeBytes });
    assert.equal(finalized.ok, true, `finalize failed: ${JSON.stringify(finalized)}`);

    const afterFinalize = await observer.query(
      'SELECT state, finalized_at FROM evidence_publication_reservations WHERE id = $1',
      [first.reservationId],
    );
    assert.equal(afterFinalize.rows[0].state, 'finalized');
    assert.notEqual(afterFinalize.rows[0].finalized_at, null);

    const readFinal = await persistence.readReservation({ projectId, operationId });
    assert.ok(readFinal);
    assert.equal(readFinal.finalized, true);

    // A finalized reservation is no longer recovery work.
    assert.deepEqual(await persistence.listUnfinalized(projectId), []);

    // Recovery re-running finalize after a crash must be inert, not an error.
    const refinalize = await persistence.finalize({ reservationId: first.reservationId, digest, sizeBytes });
    assert.equal(refinalize.ok, true, 'a recovery re-finalize must be inert');

    // --- finalize can never mark a reservation available for OTHER bytes --
    const wrongBytes = await persistence.finalize({
      reservationId: first.reservationId, digest: digestOf('unrelated'), sizeBytes,
    });
    assert.equal(wrongBytes.ok, false);
    assert.ok(!wrongBytes.ok);
    assert.equal(wrongBytes.error, 'finalize_failed');
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
  }
});

test('real PostgreSQL: the database refuses a backwards or identity-rewriting reservation update', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, `e415b-${suffix}`, 'Task 415 forward-only']);
    const persistence = createEvidencePublicationPersistence(pool as never);
    const operationId = `op-fwd-${suffix}`;
    const digest = digestOf(`fwd-${suffix}`);

    const reserved = await persistence.reserve({ projectId, operationId, digest, sizeBytes: 64 });
    assert.ok(reserved.ok);
    assert.equal((await persistence.finalize({ reservationId: reserved.reservationId, digest, sizeBytes: 64 })).ok, true);

    // finalized -> reserved would make already-published evidence unavailable
    // again, stranding bytes readers may already have cited.
    await assert.rejects(
      () => observer.query(
        "UPDATE evidence_publication_reservations SET state = 'reserved', finalized_at = NULL WHERE id = $1",
        [reserved.reservationId],
      ),
      (err: { code?: string }) => err.code === '2F003' || /forward_only/.test(String((err as Error).message)),
      'a finalized reservation must not return to reserved',
    );

    // A digest rewrite would let a finalized reservation come to describe
    // DIFFERENT bytes than the ones verified at finalize time.
    await assert.rejects(
      () => observer.query(
        'UPDATE evidence_publication_reservations SET digest = $2 WHERE id = $1',
        [reserved.reservationId, digestOf('substituted')],
      ),
      (err: { code?: string }) => err.code === '2F003' || /forward_only/.test(String((err as Error).message)),
      'reservation identity must be immutable',
    );

    // The state/timestamp pair cannot be made to disagree.
    await assert.rejects(
      () => observer.query(
        'UPDATE evidence_publication_reservations SET finalized_at = NULL WHERE id = $1',
        [reserved.reservationId],
      ),
      () => true,
      'a finalized reservation must keep its finalized_at',
    );
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
  }
});

test('real PostgreSQL: the same operation id in two projects is two independent reservations', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectA = randomUUID();
  const projectB = randomUUID();
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 3 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectA, `e415c-${suffix}`, 'Task 415 project A']);
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectB, `e415d-${suffix}`, 'Task 415 project B']);
    const persistence = createEvidencePublicationPersistence(pool as never);

    // Deliberately the SAME operation id and DIFFERENT bytes. Were the unique
    // key not project-scoped, project B would either collide with A or dedupe
    // onto A's row and publish the wrong body.
    const operationId = `op-shared-${suffix}`;
    const digestA = digestOf(`a-${suffix}`);
    const digestB = digestOf(`b-${suffix}`);

    const a = await persistence.reserve({ projectId: projectA, operationId, digest: digestA, sizeBytes: 10 });
    const b = await persistence.reserve({ projectId: projectB, operationId, digest: digestB, sizeBytes: 20 });
    assert.ok(a.ok, `project A reserve failed: ${JSON.stringify(a)}`);
    assert.ok(b.ok, `project B reserve failed: ${JSON.stringify(b)}`);
    assert.notEqual(a.reservationId, b.reservationId, 'two projects must not share one reservation identity');
    assert.equal(b.deduped, false, 'project B must not dedupe onto project A');

    // Neither project can read the other's reservation.
    const readA = await persistence.readReservation({ projectId: projectA, operationId });
    const readB = await persistence.readReservation({ projectId: projectB, operationId });
    assert.ok(readA && readB);
    assert.equal(readA.digest, digestA);
    assert.equal(readB.digest, digestB);

    // Recovery is project-scoped too.
    const unfinalizedA = await persistence.listUnfinalized(projectA);
    assert.equal(unfinalizedA.length, 1);
    assert.ok(unfinalizedA[0].ok);
    assert.equal(unfinalizedA[0].reservationId, a.reservationId);

    // Finalizing A leaves B untouched.
    assert.equal((await persistence.finalize({ reservationId: a.reservationId, digest: digestA, sizeBytes: 10 })).ok, true);
    const stateB = await observer.query('SELECT state FROM evidence_publication_reservations WHERE id = $1', [b.reservationId]);
    assert.equal(stateB.rows[0].state, 'reserved');
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
  }
});

// ---------------------------------------------------------------------------
// The listing is capped, so it must say whether it is COMPLETE.
// ---------------------------------------------------------------------------

test('real PostgreSQL: the unfinalized listing reports truncation honestly at and past its cap', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, `e415cap-${suffix}`, 'Task 415 listing cap']);
    const persistence = createEvidencePublicationPersistence(pool as never);

    const reserveMany = async (from: number, to: number): Promise<void> => {
      for (let index = from; index < to; index += 1) {
        const reserved = await persistence.reserve({
          projectId,
          operationId: `op-cap-${index}-${suffix}`,
          digest: digestOf(`cap-body-${index}-${suffix}`),
          sizeBytes: 16,
        });
        assert.ok(reserved.ok, `reserve ${index} failed: ${JSON.stringify(reserved)}`);
      }
    };

    // --- well under the cap: unambiguously complete ------------------------
    await reserveMany(0, 3);
    const small = await listUnfinalizedPage(pool as never, projectId);
    assert.equal(small.reservations.length, 3);
    assert.equal(small.complete, true, 'a short backlog is a complete statement of what is reserved');

    // --- EXACTLY at the cap: still complete, and this is the trap ----------
    // A page filled to exactly the limit is indistinguishable from a truncated
    // one if completeness is inferred from `rows.length === limit`. Reporting
    // truncation here would be a false alarm that permanently disables stage
    // reclamation for any project sitting on exactly this many reservations.
    await reserveMany(3, EVIDENCE_UNFINALIZED_LIST_LIMIT);
    const exact = await listUnfinalizedPage(pool as never, projectId);
    assert.equal(exact.reservations.length, EVIDENCE_UNFINALIZED_LIST_LIMIT);
    assert.equal(exact.complete, true, 'a backlog of exactly the cap is complete, not truncated');

    // --- one past the cap: genuinely truncated ----------------------------
    await reserveMany(EVIDENCE_UNFINALIZED_LIST_LIMIT, EVIDENCE_UNFINALIZED_LIST_LIMIT + 1);
    const truncated = await listUnfinalizedPage(pool as never, projectId);
    assert.equal(
      truncated.reservations.length,
      EVIDENCE_UNFINALIZED_LIST_LIMIT,
      'the page stays bounded regardless of backlog size',
    );
    assert.equal(truncated.complete, false, 'a backlog past the cap must report itself incomplete');

    // The bounded page never leaks a row belonging to another project, and the
    // overflow probe must not widen what the caller actually receives.
    for (const reservation of truncated.reservations) {
      assert.equal(reservation.projectId, projectId);
    }
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
  }
});
