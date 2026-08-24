/**
 * W — live evidence publication/recovery worker, guarded isolated PostgreSQL
 * acceptance over a real temp filesystem.
 *
 * The two halves being composed were each proven ALONE and could not previously
 * be proven TOGETHER:
 *
 *   c3467da  filesystem prepare -> admit -> publish -> finalize state machine,
 *            proven against an in-memory fake because no schema could express
 *            "admitted but not yet available".
 *   6303af0  `evidence_publication_reservations` adapter, proven against a real
 *            database but driven by hand-written reserve/finalize calls with no
 *            bytes anywhere near it.
 *
 * This suite is the join: REAL PostgreSQL authority and REAL bytes on a REAL
 * temp filesystem, driven through the worker. Every crash is expressed the only
 * honest way — by stopping the composed worker partway and starting a new pass
 * that must reach the same terminal state without overwriting anything it
 * cannot prove it wrote.
 *
 * The load-bearing claim of the whole lane is the LAST assertion of most tests:
 * bytes on disk are NOT evidence. Only `state = 'finalized'` is, and nothing but
 * finalize puts a row there.
 *
 * Ceiling: publication/recovery of bounded bodies only. No migration, no schema
 * change, no caller-supplied destination, and no raw body in PostgreSQL —
 * durable state carries the digest and byte size and nothing else.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { runLifecycleWorkerOnce } from '../../../cli/lifecycle-worker.js';
import { evidenceBodyRelativePath } from '../evidence-publication.js';
import { deriveReservationId, listUnfinalizedStrict } from '../publication-persistence.js';
import {
  EVIDENCE_PUBLICATION_WORKER_CONTRACT,
  publishEvidenceBatch,
  runEvidencePublicationOnce,
  runEvidenceRecoveryOnce,
} from '../publication-worker.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

function tempRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `nous-w-live-${prefix}-`));
}

function absoluteBodyPath(nousRoot: string, projectSlug: string, digest: string): string {
  return join(nousRoot, ...evidenceBodyRelativePath(projectSlug, digest).split('/'));
}

/** Durable availability as a READER sees it: finalized, or absent. */
async function finalizedRows(observer: pg.Client, projectId: string): Promise<Array<Record<string, unknown>>> {
  const res = await observer.query(
    `SELECT id, operation_id, digest, size_bytes, finalized_at
       FROM evidence_publication_reservations
      WHERE project_id = $1 AND state = 'finalized'
      ORDER BY operation_id`,
    [projectId],
  );
  return res.rows;
}

async function reservationRow(observer: pg.Client, id: string): Promise<Record<string, unknown> | undefined> {
  const res = await observer.query(
    'SELECT id, project_id, operation_id, digest, size_bytes, state, finalized_at FROM evidence_publication_reservations WHERE id = $1',
    [id],
  );
  return res.rows[0];
}

// ---------------------------------------------------------------------------
// 1. The whole state machine, live.
// ---------------------------------------------------------------------------

test('real PostgreSQL: prepare -> reservation -> atomic publish -> finalize, and an exact retry is inert', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `w1a-${suffix}`;
  const nousRoot = tempRoot(suffix);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'W live acceptance']);

    const bytes = Buffer.from(`w-live-body-${suffix}`, 'utf8');
    const digest = sha256(bytes);
    const operationId = `op-${suffix}`;

    const published = await publishEvidenceBatch({
      nousRoot,
      projectId,
      projectSlug,
      bodies: [{ operationId, bytes }],
    }, { client: pool as never });

    assert.equal(published.ok, true, `publish failed: ${JSON.stringify(published)}`);
    assert.ok(published.ok);
    assert.equal(published.contract, EVIDENCE_PUBLICATION_WORKER_CONTRACT);
    assert.equal(published.published, 1);
    assert.equal(published.failed, 0);
    assert.equal(published.results.length, 1);
    assert.ok(published.results[0].ok);
    assert.equal(published.results[0].digest, digest);
    assert.equal(published.results[0].finalized, true);
    // The destination is derived, never returned from the caller's input.
    assert.equal(published.results[0].relativePath, evidenceBodyRelativePath(projectSlug, digest));

    // --- the bytes really landed, atomically, at the derived destination -----
    const absolute = absoluteBodyPath(nousRoot, projectSlug, digest);
    assert.deepEqual(readFileSync(absolute), bytes);
    assert.equal(lstatSync(absolute).isFile(), true);

    // --- the reservation really exists in PostgreSQL, finalized -------------
    const reservationId = deriveReservationId(projectId, operationId);
    assert.equal(published.results[0].reservationId, reservationId);
    const row = await reservationRow(observer, reservationId);
    assert.ok(row);
    assert.equal(row.state, 'finalized');
    assert.notEqual(row.finalized_at, null);
    assert.equal(row.digest, digest);
    assert.equal(Number(row.size_bytes), bytes.byteLength);

    // --- NO RAW BODY, NO PATH in durable state ------------------------------
    const serialized = JSON.stringify(row);
    assert.equal(serialized.includes(bytes.toString('utf8')), false, 'the body must never reach PostgreSQL');
    assert.equal(serialized.includes(projectSlug), false, 'no slug-derived path may be persisted');
    assert.equal(/[\\/](?:Users|home|tmp|var|AppData)[\\/]/i.test(serialized), false, 'no host path may be persisted');
    assert.equal(serialized.includes('.bin'), false, 'no filename may be persisted');

    // --- exact retry: same bytes, same operation, no second anything --------
    const retry = await publishEvidenceBatch({
      nousRoot,
      projectId,
      projectSlug,
      bodies: [{ operationId, bytes }],
    }, { client: pool as never });
    assert.ok(retry.ok);
    assert.equal(retry.published, 1);
    assert.ok(retry.results[0].ok);
    assert.equal(retry.results[0].deduped, true, 'an exact retry must report deduped');
    assert.equal(retry.results[0].reservationId, reservationId);

    const count = await observer.query(
      'SELECT count(*)::int AS n FROM evidence_publication_reservations WHERE project_id = $1',
      [projectId],
    );
    assert.equal(count.rows[0].n, 1, 'an exact retry must not create a second reservation');
    assert.deepEqual(readFileSync(absolute), bytes, 'an exact retry must not rewrite the body');

    // --- nothing is left staged --------------------------------------------
    assert.equal(
      (await runEvidenceRecoveryOnce({ nousRoot, projectId, projectSlug }, { client: pool as never })).ok,
      true,
    );
    const finalized = await finalizedRows(observer, projectId);
    assert.equal(finalized.length, 1);
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2. Crash after reserve: a reservation with no bytes.
// ---------------------------------------------------------------------------

test('real PostgreSQL: a crash after reserve leaves no available evidence, and recovery publishes then finalizes it', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `w2a-${suffix}`;
  const nousRoot = tempRoot(suffix);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'W crash after reserve']);

    const bytes = Buffer.from(`w-crash-reserve-${suffix}`, 'utf8');
    const digest = sha256(bytes);
    const operationId = `op-reserve-${suffix}`;
    const reservationId = deriveReservationId(projectId, operationId);

    // The crash: admitted, then the process died before the rename. Written
    // through the SAME adapter the worker uses, so this is the real durable
    // state a crash leaves, not a hand-made row.
    const crashed = await publishEvidenceBatch({
      nousRoot,
      projectId,
      projectSlug,
      bodies: [{ operationId, bytes }],
    }, { client: pool as never, crashAfter: 'admit' });
    assert.equal(crashed.ok, true);
    assert.ok(crashed.ok);
    assert.equal(crashed.published, 0, 'a run that crashed at admit published nothing');

    // Durable state says reserved. Bytes are nowhere.
    const afterCrash = await reservationRow(observer, reservationId);
    assert.ok(afterCrash, 'the reservation must survive the crash');
    assert.equal(afterCrash.state, 'reserved');
    assert.equal(afterCrash.finalized_at, null);
    assert.equal(
      (await finalizedRows(observer, projectId)).length,
      0,
      'a reserved body is NOT evidence: it must be invisible to a reader',
    );
    assert.throws(() => readFileSync(absoluteBodyPath(nousRoot, projectSlug, digest)));

    // Recovery WITHOUT the source bytes cannot invent them, and must not
    // finalize a reservation whose bytes are absent.
    const blind = await runEvidenceRecoveryOnce({ nousRoot, projectId, projectSlug }, { client: pool as never });
    assert.equal(blind.ok, true);
    assert.ok(blind.ok);
    assert.equal(blind.finalized, 0, 'recovery must never finalize a body it has not seen');
    assert.equal((await finalizedRows(observer, projectId)).length, 0);
    // Deferred, not quarantined: another pass holding the bytes may still
    // legitimately publish this reservation.
    assert.equal(blind.deferred, 1);
    assert.equal(blind.quarantined, 0);

    // Recovery WITH the source bytes republishes and finalizes.
    const recovered = await runEvidenceRecoveryOnce({
      nousRoot,
      projectId,
      projectSlug,
      bodies: [{ operationId, bytes }],
    }, { client: pool as never });
    assert.equal(recovered.ok, true);
    assert.ok(recovered.ok);
    assert.equal(recovered.finalized, 1);
    assert.equal(recovered.quarantined, 0);
    assert.equal(recovered.remaining, 0);

    assert.deepEqual(readFileSync(absoluteBodyPath(nousRoot, projectSlug, digest)), bytes);
    const settled = await reservationRow(observer, reservationId);
    assert.ok(settled);
    assert.equal(settled.state, 'finalized');
    assert.notEqual(settled.finalized_at, null);
    assert.equal((await finalizedRows(observer, projectId)).length, 1);

    // A second recovery pass is inert.
    const again = await runEvidenceRecoveryOnce({
      nousRoot, projectId, projectSlug, bodies: [{ operationId, bytes }],
    }, { client: pool as never });
    assert.ok(again.ok);
    assert.equal(again.finalized, 0, 'a finalized reservation is no longer recovery work');
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3. Crash after publish: bytes with no availability.
// ---------------------------------------------------------------------------

test('real PostgreSQL: a crash after publish leaves bytes that are not yet evidence, and recovery finalizes WITHOUT rewriting them', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `w3a-${suffix}`;
  const nousRoot = tempRoot(suffix);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'W crash after publish']);

    const bytes = Buffer.from(`w-crash-publish-${suffix}`, 'utf8');
    const digest = sha256(bytes);
    const operationId = `op-publish-${suffix}`;
    const reservationId = deriveReservationId(projectId, operationId);
    const absolute = absoluteBodyPath(nousRoot, projectSlug, digest);

    const crashed = await publishEvidenceBatch({
      nousRoot,
      projectId,
      projectSlug,
      bodies: [{ operationId, bytes }],
    }, { client: pool as never, crashAfter: 'publish' });
    assert.equal(crashed.ok, true);
    assert.ok(crashed.ok);
    assert.equal(crashed.published, 0, 'publish without finalize is not a publication');

    // Bytes ARE on disk. That is precisely why the durable state matters.
    assert.deepEqual(readFileSync(absolute), bytes);
    const mtimeBefore = lstatSync(absolute).mtimeMs;
    const afterCrash = await reservationRow(observer, reservationId);
    assert.ok(afterCrash);
    assert.equal(afterCrash.state, 'reserved');
    assert.equal(
      (await finalizedRows(observer, projectId)).length,
      0,
      'published-but-unfinalized bytes must be invisible to a reader',
    );

    // Recovery needs NO source bytes here: the destination is content
    // addressed, so the on-disk digest is the proof.
    const recovered = await runEvidenceRecoveryOnce({ nousRoot, projectId, projectSlug }, { client: pool as never });
    assert.equal(recovered.ok, true);
    assert.ok(recovered.ok);
    assert.equal(recovered.finalized, 1);
    assert.equal(recovered.quarantined, 0);
    assert.equal(recovered.deferred, 0);

    assert.deepEqual(readFileSync(absolute), bytes, 'recovery must not rewrite verified bytes');
    assert.equal(lstatSync(absolute).mtimeMs, mtimeBefore, 'recovery must not touch the published file');

    const settled = await reservationRow(observer, reservationId);
    assert.ok(settled);
    assert.equal(settled.state, 'finalized');
    const finalized = await finalizedRows(observer, projectId);
    assert.equal(finalized.length, 1);
    assert.equal(finalized[0].digest, digest);

    // The forward-only trigger still holds after a recovery finalize.
    await assert.rejects(
      () => observer.query(
        "UPDATE evidence_publication_reservations SET state = 'reserved', finalized_at = NULL WHERE id = $1",
        [reservationId],
      ),
      () => true,
      'a recovered reservation must not be able to become unavailable again',
    );
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 4. Two projects never see or finalize each other's work.
// ---------------------------------------------------------------------------

test('real PostgreSQL: two projects publishing the same operation id stay completely isolated', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectA = randomUUID();
  const projectB = randomUUID();
  const slugA = `w4a-${suffix}`;
  const slugB = `w4b-${suffix}`;
  const nousRoot = tempRoot(suffix);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectA, slugA, 'W project A']);
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectB, slugB, 'W project B']);

    // Deliberately the SAME operation id with DIFFERENT bodies.
    const operationId = `op-shared-${suffix}`;
    const bytesA = Buffer.from(`project-a-${suffix}`, 'utf8');
    const bytesB = Buffer.from(`project-b-${suffix}`, 'utf8');

    const a = await publishEvidenceBatch({
      nousRoot, projectId: projectA, projectSlug: slugA, bodies: [{ operationId, bytes: bytesA }],
    }, { client: pool as never });
    // B crashes at admit so there is unfinalized work for A's recovery to
    // wrongly pick up, if isolation were broken.
    const b = await publishEvidenceBatch({
      nousRoot, projectId: projectB, projectSlug: slugB, bodies: [{ operationId, bytes: bytesB }],
    }, { client: pool as never, crashAfter: 'admit' });
    assert.ok(a.ok && a.published === 1);
    assert.ok(b.ok && b.published === 0);

    // Distinct reservations, distinct destinations, distinct bytes.
    assert.notEqual(deriveReservationId(projectA, operationId), deriveReservationId(projectB, operationId));
    assert.deepEqual(readFileSync(absoluteBodyPath(nousRoot, slugA, sha256(bytesA))), bytesA);
    assert.throws(() => readFileSync(absoluteBodyPath(nousRoot, slugB, sha256(bytesB))));

    // A's recovery pass, even handed B's bytes, must not touch B.
    const recoverA = await runEvidenceRecoveryOnce({
      nousRoot, projectId: projectA, projectSlug: slugA, bodies: [{ operationId, bytes: bytesB }],
    }, { client: pool as never });
    assert.ok(recoverA.ok);
    assert.equal(recoverA.finalized, 0, 'project A has no unfinalized work');

    const bStill = await reservationRow(observer, deriveReservationId(projectB, operationId));
    assert.ok(bStill);
    assert.equal(bStill.state, 'reserved', "project A's recovery must not finalize project B");
    assert.equal((await finalizedRows(observer, projectB)).length, 0);
    assert.equal((await finalizedRows(observer, projectA)).length, 1);

    // B recovers its own work with its own bytes.
    const recoverB = await runEvidenceRecoveryOnce({
      nousRoot, projectId: projectB, projectSlug: slugB, bodies: [{ operationId, bytes: bytesB }],
    }, { client: pool as never });
    assert.ok(recoverB.ok);
    assert.equal(recoverB.finalized, 1);
    assert.deepEqual(readFileSync(absoluteBodyPath(nousRoot, slugB, sha256(bytesB))), bytesB);
    // A's body is untouched by any of it.
    assert.deepEqual(readFileSync(absoluteBodyPath(nousRoot, slugA, sha256(bytesA))), bytesA);
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 5. Unknown content and reparse points fail closed.
// ---------------------------------------------------------------------------

test('real PostgreSQL: unknown content at the destination is never overwritten and never becomes evidence', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `w5a-${suffix}`;
  const nousRoot = tempRoot(suffix);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'W fail closed']);

    const bytes = Buffer.from(`w-unknown-${suffix}`, 'utf8');
    const digest = sha256(bytes);
    const operationId = `op-unknown-${suffix}`;
    const absolute = absoluteBodyPath(nousRoot, projectSlug, digest);

    // Somebody else's file is already sitting at our content-addressed path.
    const foreign = Buffer.from(`not-our-bytes-${suffix}`, 'utf8');
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, foreign);

    const attempted = await publishEvidenceBatch({
      nousRoot, projectId, projectSlug, bodies: [{ operationId, bytes }],
    }, { client: pool as never });
    assert.ok(attempted.ok);
    assert.equal(attempted.published, 0);
    assert.equal(attempted.failed, 1);
    assert.ok(!attempted.results[0].ok);
    assert.equal(attempted.results[0].error, 'destination_occupied_by_unknown_content');

    // Foreign bytes are untouched, and NOTHING durable was admitted: a
    // reservation that can never be published must never exist.
    assert.deepEqual(readFileSync(absolute), foreign, 'unknown content is never overwritten');
    const none = await reservationRow(observer, deriveReservationId(projectId, operationId));
    assert.equal(none, undefined, 'a body that cannot be published must not be admitted');
    assert.equal((await finalizedRows(observer, projectId)).length, 0);

    // Now the harder case: the conflict appears AFTER admission. Recovery must
    // quarantine rather than overwrite, and must not finalize.
    const lateOperation = `op-late-${suffix}`;
    const lateBytes = Buffer.from(`w-late-${suffix}`, 'utf8');
    const lateDigest = sha256(lateBytes);
    const lateAbsolute = absoluteBodyPath(nousRoot, projectSlug, lateDigest);
    const lateReservation = deriveReservationId(projectId, lateOperation);

    const lateCrash = await publishEvidenceBatch({
      nousRoot, projectId, projectSlug, bodies: [{ operationId: lateOperation, bytes: lateBytes }],
    }, { client: pool as never, crashAfter: 'admit' });
    assert.ok(lateCrash.ok);
    mkdirSync(dirname(lateAbsolute), { recursive: true });
    writeFileSync(lateAbsolute, foreign);

    const recovered = await runEvidenceRecoveryOnce({
      nousRoot, projectId, projectSlug, bodies: [{ operationId: lateOperation, bytes: lateBytes }],
    }, { client: pool as never });
    assert.ok(recovered.ok);
    assert.equal(recovered.finalized, 0, 'a body whose destination is unknown content is never finalized');
    assert.equal(recovered.quarantined, 1);
    assert.deepEqual(readFileSync(lateAbsolute), foreign, 'recovery never overwrites unknown content');

    const stillReserved = await reservationRow(observer, lateReservation);
    assert.ok(stillReserved);
    assert.equal(stillReserved.state, 'reserved');
    assert.equal((await finalizedRows(observer, projectId)).length, 0, 'nothing became evidence');
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});

test('real PostgreSQL: a reparse point on the destination path fails closed and admits nothing', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `w6a-${suffix}`;
  const nousRoot = tempRoot(suffix);
  const outside = tempRoot(`outside-${suffix}`);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  await observer.connect();
  let linked = false;
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'W reparse']);

    const bytes = Buffer.from(`w-reparse-${suffix}`, 'utf8');
    const digest = sha256(bytes);
    const operationId = `op-reparse-${suffix}`;
    const absolute = absoluteBodyPath(nousRoot, projectSlug, digest);

    // A junction at the fanout directory redirects every child write outside
    // the project while each individual child lstat looks ordinary.
    const fanout = dirname(absolute);
    mkdirSync(dirname(fanout), { recursive: true });
    try {
      symlinkSync(outside, fanout, 'junction');
      linked = true;
    } catch {
      // Unprivileged Windows without developer mode cannot create the link;
      // the assertion below is skipped rather than faked.
    }
    if (!linked) return;

    const attempted = await publishEvidenceBatch({
      nousRoot, projectId, projectSlug, bodies: [{ operationId, bytes }],
    }, { client: pool as never });
    assert.ok(attempted.ok);
    assert.equal(attempted.published, 0);
    assert.ok(!attempted.results[0].ok);
    assert.equal(attempted.results[0].error, 'destination_symlink_or_reparse');

    assert.equal(
      await reservationRow(observer, deriveReservationId(projectId, operationId)),
      undefined,
      'a redirected destination must not be admitted',
    );
    assert.equal((await finalizedRows(observer, projectId)).length, 0);
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 6. Bounded batch and bounded recovery.
// ---------------------------------------------------------------------------

test('real PostgreSQL: publication and recovery are both bounded and report what they did not reach', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `w7a-${suffix}`;
  const nousRoot = tempRoot(suffix);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'W bounded']);

    const bodies = Array.from({ length: 6 }, (_, index) => ({
      operationId: `op-bulk-${index}-${suffix}`,
      bytes: Buffer.from(`w-bulk-${index}-${suffix}`, 'utf8'),
    }));

    // A cap smaller than the input drains across passes rather than in one
    // unbounded sweep, and says so.
    const first = await publishEvidenceBatch({
      nousRoot, projectId, projectSlug, bodies, limit: 2,
    }, { client: pool as never });
    assert.ok(first.ok);
    assert.equal(first.published, 2);
    assert.equal(first.remaining, 4, 'a bounded pass must report the backlog it did not reach');
    assert.equal((await finalizedRows(observer, projectId)).length, 2);

    // Crash the rest at admit, then drain recovery under its own cap.
    const rest = bodies.slice(2);
    const crashed = await publishEvidenceBatch({
      nousRoot, projectId, projectSlug, bodies: rest,
    }, { client: pool as never, crashAfter: 'admit' });
    assert.ok(crashed.ok);
    assert.equal((await finalizedRows(observer, projectId)).length, 2, 'crashed work is not evidence');

    const pass1 = await runEvidenceRecoveryOnce({
      nousRoot, projectId, projectSlug, bodies: rest, limit: 3,
    }, { client: pool as never });
    assert.ok(pass1.ok);
    assert.equal(pass1.finalized, 3);
    assert.equal(pass1.remaining, 1);

    const pass2 = await runEvidenceRecoveryOnce({
      nousRoot, projectId, projectSlug, bodies: rest, limit: 3,
    }, { client: pool as never });
    assert.ok(pass2.ok);
    assert.equal(pass2.finalized, 1);
    assert.equal(pass2.remaining, 0);

    assert.equal((await finalizedRows(observer, projectId)).length, 6);
    for (const body of bodies) {
      assert.deepEqual(readFileSync(absoluteBodyPath(nousRoot, projectSlug, sha256(body.bytes))), body.bytes);
    }

    // --- remaining and deferred count DIFFERENT things -------------------
    // `remaining` is actionable work this bounded pass did not reach;
    // `deferred` is work nobody can act on yet. Conflating them would let a
    // caller retry forever against a backlog no retry can drain, or stop
    // early on one that a retry would finish.
    const waiting = Array.from({ length: 4 }, (_, index) => ({
      operationId: `op-wait-${index}-${suffix}`,
      bytes: Buffer.from(`w-wait-${index}-${suffix}`, 'utf8'),
    }));
    for (const body of waiting) {
      assert.ok((await publishEvidenceBatch(
        { nousRoot, projectId, projectSlug, bodies: [body] },
        { client: pool as never, crashAfter: 'admit' },
      )).ok);
    }

    // A pass holding bytes for only ONE of four, bounded to two. The single
    // actionable body publishes; the three that nobody can act on are
    // deferred, and none of them is counted as an unreached backlog.
    const mixed = await runEvidenceRecoveryOnce({
      nousRoot, projectId, projectSlug, bodies: [waiting[0]], limit: 2,
    }, { client: pool as never });
    assert.ok(mixed.ok);
    assert.equal(mixed.finalized, 1);
    assert.equal(mixed.quarantined, 0);
    assert.equal(mixed.deferred, 3, 'work waiting on bytes is deferred, not remaining');
    assert.equal(mixed.remaining, 0, 'the bound was never the limiting factor here');

    // With bytes for all three stragglers and a bound of two, the split
    // inverts: nothing is waiting, and one is genuinely unreached.
    const bounded = await runEvidenceRecoveryOnce({
      nousRoot, projectId, projectSlug, bodies: waiting.slice(1), limit: 2,
    }, { client: pool as never });
    assert.ok(bounded.ok);
    assert.equal(bounded.finalized, 2);
    assert.equal(bounded.deferred, 0);
    assert.equal(bounded.remaining, 1, 'actionable work the bound cut off is remaining');

    const drain = await runEvidenceRecoveryOnce({
      nousRoot, projectId, projectSlug, bodies: waiting.slice(1), limit: 2,
    }, { client: pool as never });
    assert.ok(drain.ok);
    assert.equal(drain.finalized, 1);
    assert.equal(drain.remaining, 0);
    assert.equal(drain.deferred, 0);
    assert.equal((await finalizedRows(observer, projectId)).length, 10);
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 6b. Waiting on bytes is NOT poison, but wrong bytes are.
// ---------------------------------------------------------------------------

test('real PostgreSQL: an in-flight reservation is deferred, while bytes that do not match its digest are quarantined', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `w9a-${suffix}`;
  const nousRoot = tempRoot(suffix);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'W deferred vs poison']);

    const waiting = { operationId: `op-waiting-${suffix}`, bytes: Buffer.from(`waiting-${suffix}`, 'utf8') };
    const wrong = { operationId: `op-wrong-${suffix}`, bytes: Buffer.from(`wrong-${suffix}`, 'utf8') };
    for (const body of [waiting, wrong]) {
      assert.ok((await publishEvidenceBatch(
        { nousRoot, projectId, projectSlug, bodies: [body] },
        { client: pool as never, crashAfter: 'admit' },
      )).ok);
    }

    // A scheduled pass holds NO bytes. Both reservations are legitimately
    // in flight; neither is poison, and repeated passes must not accumulate
    // quarantine markers for them.
    for (let pass = 0; pass < 3; pass += 1) {
      const scheduled = await runEvidenceRecoveryOnce({ nousRoot, projectId, projectSlug }, { client: pool as never });
      assert.ok(scheduled.ok);
      assert.equal(scheduled.quarantined, 0, 'waiting on bytes is never poison');
      assert.equal(scheduled.finalized, 0);
      assert.equal(scheduled.deferred, 2, 'both reservations are waiting, and that must be visible');
    }
    const stillReserved = await observer.query(
      "SELECT count(*)::int AS n FROM evidence_publication_reservations WHERE project_id = $1 AND state = 'reserved'",
      [projectId],
    );
    assert.equal(stillReserved.rows[0].n, 2, 'deferred reservations survive untouched');

    // Now a caller DOES supply bytes — but for `wrong` it supplies bytes that
    // are not the ones reserved. Supplied-and-mismatched is a real fault and
    // must be quarantined, never published.
    const graded = await runEvidenceRecoveryOnce({
      nousRoot,
      projectId,
      projectSlug,
      bodies: [
        waiting,
        { operationId: wrong.operationId, bytes: Buffer.from(`substituted-${suffix}`, 'utf8') },
      ],
    }, { client: pool as never });
    assert.ok(graded.ok);
    assert.equal(graded.finalized, 1, 'the correct body publishes');
    assert.equal(graded.quarantined, 1, 'bytes that are not the reserved bytes are poison');
    assert.equal(graded.deferred, 0);

    // The mismatched bytes were never written anywhere.
    assert.throws(() => readFileSync(absoluteBodyPath(nousRoot, projectSlug, sha256(wrong.bytes))));
    assert.throws(() => readFileSync(absoluteBodyPath(nousRoot, projectSlug, sha256(Buffer.from(`substituted-${suffix}`, 'utf8')))));
    const finalized = await finalizedRows(observer, projectId);
    assert.equal(finalized.length, 1);
    assert.equal(finalized[0].operation_id, waiting.operationId);
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 6c. Identity: the CLI carries a SLUG, the table is keyed by UUID.
// ---------------------------------------------------------------------------

test('real PostgreSQL: the lifecycle worker resolves its slug identity to the project UUID and finds real work', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `w10a-${suffix}`;
  const nousRoot = tempRoot(suffix);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'W slug identity']);

    // Real work: bytes published, finalize never reached.
    const body = { operationId: `op-slug-${suffix}`, bytes: Buffer.from(`slug-identity-${suffix}`, 'utf8') };
    assert.ok((await publishEvidenceBatch(
      { nousRoot, projectId, projectSlug, bodies: [body] },
      { client: pool as never, crashAfter: 'publish' },
    )).ok);
    assert.equal((await finalizedRows(observer, projectId)).length, 0);

    // The lifecycle worker is driven the way the CLI drives it: the lifecycle
    // project key is the registered SLUG, never the UUID. `projects.id` is
    // UUID, so a lane that passes the slug straight through cannot match a
    // single row — and a UUID cast error must never be reported as "idle".
    const result = await runLifecycleWorkerOnce({
      databaseUrl,
      nousRoot,
      projectId: projectSlug,
      registeredProjectSlug: projectSlug,
      lane: 'evidence_publication',
      limit: 10,
    });

    assert.equal(result.ok, true, `lane failed: ${JSON.stringify(result)}`);
    const lane = result.lanes.find((entry) => entry.lane === 'evidence_publication');
    assert.ok(lane);
    assert.equal(lane.workUnits, 1, 'the lane must resolve the slug to the project UUID and finalize the real body');
    assert.equal(lane.status, 'ok');

    const finalized = await finalizedRows(observer, projectId);
    assert.equal(finalized.length, 1, 'the body must actually be available after the lane runs');
    assert.equal(finalized[0].operation_id, body.operationId);
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});

test('real PostgreSQL: an unresolvable project identity fails closed instead of reporting a clean idle pass', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const nousRoot = tempRoot(suffix);
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  try {
    // A slug that is not a registered project. "No such project" and "no work
    // to do" are completely different answers, and only one of them is safe to
    // report as a healthy drained lane.
    for (const lane of ['evidence_publication', 'evidence_recovery'] as const) {
      const result = await runLifecycleWorkerOnce({
        databaseUrl,
        nousRoot,
        projectId: `w10-missing-${suffix}`,
        registeredProjectSlug: `w10-missing-${suffix}`,
        lane,
        limit: 10,
      });
      assert.equal(result.ok, false, `${lane} must fail closed on an unresolvable project`);
      assert.equal(result.lanes[0].status, 'failed');
      assert.equal(result.lanes[0].workUnits, 0);
    }

    // And the raw driver error must not be reportable as an empty list. The
    // strict listing is what the worker relies on to tell "nothing pending"
    // from "the query never ran".
    await assert.rejects(
      () => listUnfinalizedStrict(pool as never, 'definitely-not-a-uuid'),
      'a malformed project key must raise, never resolve to an empty backlog',
    );
  } finally {
    await pool.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 6d. Orphaned stage reclamation, bounded, by the lane that owns the directory.
// ---------------------------------------------------------------------------

test('real PostgreSQL: the recovery lane reclaims only its own aged stage files and never unknown content', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `w11a-${suffix}`;
  const nousRoot = tempRoot(suffix);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'W stage reclaim']);

    const stagingDir = join(nousRoot, 'projects', projectSlug, 'runtime', 'staging', 'evidence-publication');
    mkdirSync(stagingDir, { recursive: true });

    // An orphan this lane's own naming scheme produced, aged past the ceiling.
    const orphan = join(stagingDir, `${'a'.repeat(64)}.4242.1.tmp`);
    writeFileSync(orphan, 'orphaned stage bytes');
    const aged = Date.now() - 7 * 24 * 60 * 60 * 1000;
    utimesSync(orphan, new Date(aged), new Date(aged));

    // A fresh stage from a run that may still be in flight, and a file this
    // lane did not write. Neither may be touched.
    const fresh = join(stagingDir, `${'b'.repeat(64)}.4243.1.tmp`);
    writeFileSync(fresh, 'in-flight stage bytes');
    const foreign = join(stagingDir, 'someone-elses-notes.txt');
    writeFileSync(foreign, 'not ours');

    const recovered = await runEvidenceRecoveryOnce({ nousRoot, projectId, projectSlug }, { client: pool as never });
    assert.ok(recovered.ok);
    assert.equal(recovered.stageReclaimed, 1, 'exactly the aged orphan is reclaimed');

    assert.equal(existsSync(orphan), false, 'the aged orphan is gone');
    assert.equal(existsSync(fresh), true, 'a fresh stage may still belong to a live run');
    assert.equal(existsSync(foreign), true, 'unknown content is never cleaned');
    assert.equal(readFileSync(foreign, 'utf8'), 'not ours');

    // Reclamation is not publication: nothing became evidence.
    assert.equal((await finalizedRows(observer, projectId)).length, 0);

    // The forward lane does not reclaim; only the grading pass owns cleanup.
    const forward = await runEvidencePublicationOnce({ nousRoot, projectId, projectSlug }, { client: pool as never });
    assert.ok(forward.ok);
    assert.equal(forward.stageReclaimed, 0);
    assert.equal(existsSync(fresh), true);
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 7. The forward-completion lane: finalize only, never quarantine.
// ---------------------------------------------------------------------------

test('real PostgreSQL: the publication lane completes verified bodies and never quarantines', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `w8a-${suffix}`;
  const nousRoot = tempRoot(suffix);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'W forward lane']);

    // One reservation whose bytes landed (finalize pending) and one whose
    // destination holds foreign content.
    const good = { operationId: `op-good-${suffix}`, bytes: Buffer.from(`good-${suffix}`, 'utf8') };
    const bad = { operationId: `op-bad-${suffix}`, bytes: Buffer.from(`bad-${suffix}`, 'utf8') };

    assert.ok((await publishEvidenceBatch(
      { nousRoot, projectId, projectSlug, bodies: [good] },
      { client: pool as never, crashAfter: 'publish' },
    )).ok);
    assert.ok((await publishEvidenceBatch(
      { nousRoot, projectId, projectSlug, bodies: [bad] },
      { client: pool as never, crashAfter: 'admit' },
    )).ok);
    const badAbsolute = absoluteBodyPath(nousRoot, projectSlug, sha256(bad.bytes));
    mkdirSync(dirname(badAbsolute), { recursive: true });
    writeFileSync(badAbsolute, Buffer.from(`foreign-${suffix}`, 'utf8'));

    const lane = await runEvidencePublicationOnce({ nousRoot, projectId, projectSlug }, { client: pool as never });
    assert.ok(lane.ok);
    assert.equal(lane.finalized, 1, 'the verified body completes');
    assert.equal(lane.quarantined, 0, 'the forward lane never quarantines');
    assert.equal(lane.deferred, 1, 'the conflicted body is left for the recovery lane');

    const finalized = await finalizedRows(observer, projectId);
    assert.equal(finalized.length, 1);
    assert.equal(finalized[0].operation_id, good.operationId);

    // The recovery lane is the one that grades the conflict and fails closed.
    const recovery = await runEvidenceRecoveryOnce({ nousRoot, projectId, projectSlug }, { client: pool as never });
    assert.ok(recovery.ok);
    assert.equal(recovery.finalized, 0);
    assert.equal(recovery.quarantined, 1);
    assert.equal((await finalizedRows(observer, projectId)).length, 1, 'the conflicted body never became evidence');
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});
