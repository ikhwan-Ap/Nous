/**
 * W — evidence publication/recovery filesystem state machine.
 *
 * Every test drives the REAL filesystem under an isolated mkdtemp root and a
 * FAKE persistence adapter, because the lane that owns schema has not shipped a
 * finalize-availability column yet. The fake records the exact call order, so a
 * crash is expressed as "stop calling the coordinator after step N" and the
 * next run has to reach the same terminal state without overwriting anything it
 * did not write.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import {
  EVIDENCE_PUBLICATION_CONTRACT,
  MAX_EVIDENCE_BODY_BYTES,
  evidenceBodyRelativePath,
  evidenceSourceStagePath,
  evidenceStageScratchPath,
  inspectEvidenceSourceStage,
  publishEvidenceBody,
  reclaimEvidenceStage,
  recoverEvidencePublications,
  type EvidencePublicationPersistence,
  type EvidenceReservation,
} from '../evidence-publication.js';

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

function tempRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `nous-w-${prefix}-`));
}

/** Count every regular file under `dir`, recursively. Absent dir counts zero. */
function countFiles(dir: string): number {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) total += countFiles(full);
    else if (entry.isFile()) total += 1;
  }
  return total;
}

/** Every regular file name under `dir`, recursively. Absent dir yields none. */
function collectNames(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const names: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) names.push(...collectNames(full));
    else if (entry.isFile()) names.push(entry.name);
  }
  return names;
}

/**
 * Fake persistence: an in-memory stand-in for the promoter's short idempotent
 * transactions. It is deliberately dumb — it records calls and enforces only
 * the two invariants the real promoter must also enforce (reserve is
 * idempotent by operation identity; finalize is idempotent by reservation).
 */
function fakePersistence(): EvidencePublicationPersistence & {
  calls: string[];
  reservations: Map<string, EvidenceReservation>;
  finalized: Set<string>;
  failFinalize?: boolean;
  failReserve?: boolean;
} {
  type OkReservation = Extract<EvidenceReservation, { ok: true }>;
  const reservations = new Map<string, OkReservation>();
  const finalized = new Set<string>();
  const calls: string[] = [];
  const api = {
    calls,
    reservations,
    finalized,
    failFinalize: false,
    failReserve: false,
    async reserve(input: {
      projectId: string;
      operationId: string;
      digest: string;
      sizeBytes: number;
    }): Promise<EvidenceReservation> {
      calls.push(`reserve:${input.operationId}`);
      if (api.failReserve) throw new Error('db_down');
      const key = `${input.projectId}|${input.operationId}`;
      const existing = reservations.get(key);
      if (existing) {
        // Exact retry: same digest/size reuses the reservation; a changed proof
        // is a conflict, never a silent overwrite.
        if (existing.digest !== input.digest || existing.sizeBytes !== input.sizeBytes) {
          return { ok: false, error: 'reservation_conflict' };
        }
        return { ...existing, deduped: true };
      }
      const reservation: OkReservation = {
        ok: true,
        reservationId: `res_${sha256(Buffer.from(key)).slice(0, 24)}`,
        projectId: input.projectId,
        operationId: input.operationId,
        digest: input.digest,
        sizeBytes: input.sizeBytes,
        deduped: false,
      };
      reservations.set(key, reservation);
      return reservation;
    },
    async finalize(input: { reservationId: string; digest: string; sizeBytes: number }) {
      calls.push(`finalize:${input.reservationId}`);
      if (api.failFinalize) throw new Error('db_down');
      const already = finalized.has(input.reservationId);
      finalized.add(input.reservationId);
      return { ok: true as const, deduped: already };
    },
    async readReservation(input: { projectId: string; operationId: string }) {
      calls.push(`read:${input.operationId}`);
      const found = reservations.get(`${input.projectId}|${input.operationId}`);
      if (!found) return null;
      return { ...found, finalized: finalized.has(found.reservationId) };
    },
    async listUnfinalized(projectId: string) {
      calls.push(`list:${projectId}`);
      const out: OkReservation[] = [];
      for (const value of reservations.values()) {
        if (value.projectId !== projectId) continue;
        if (!finalized.has(value.reservationId)) out.push(value);
      }
      return out;
    },
  };
  return api;
}

const BODY = Buffer.from('{"criterion":"c-1","outcome":"verified"}', 'utf8');

function baseInput(nousRoot: string, overrides: Record<string, unknown> = {}) {
  return {
    nousRoot,
    projectId: 'proj-a',
    projectSlug: 'proj-a',
    operationId: 'op-1',
    bytes: BODY,
    declaredClass: 'durable_bounded' as const,
    ...overrides,
  };
}

// --- happy path: prepare → admit → publish → finalize -----------------------

test('publishes a body through prepare/admit/publish/finalize and returns its contained pointer', async () => {
  const root = tempRoot('happy');
  try {
    const db = fakePersistence();
    const result = await publishEvidenceBody(baseInput(root), db);
    assert.equal(result.ok, true);
    if (result.ok !== true) return;
    assert.equal(result.contract, EVIDENCE_PUBLICATION_CONTRACT);
    assert.equal(result.digest, sha256(BODY));
    assert.equal(result.sizeBytes, BODY.byteLength);
    assert.equal(result.finalized, true);
    assert.equal(result.deduped, false);

    // Destination is server-derived, never caller-supplied.
    assert.equal(result.relativePath, evidenceBodyRelativePath('proj-a', result.digest));
    const absolute = join(root, 'projects', 'proj-a', 'runtime', 'evidence', ...result.relativePath.split('/').slice(4));
    assert.ok(existsSync(absolute), 'published body exists');
    assert.deepEqual(readFileSync(absolute), BODY);

    // Order is the contract: reserve strictly before the bytes are visible,
    // finalize strictly after.
    assert.deepEqual(db.calls, ['read:op-1', 'reserve:op-1', `finalize:${[...db.finalized][0]}`]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('digest is lowercase sha-256 over raw bytes and size is the exact byte length', async () => {
  const root = tempRoot('digest');
  try {
    const db = fakePersistence();
    const bytes = Buffer.from([0x00, 0xff, 0x10, 0x7f]);
    const result = await publishEvidenceBody(baseInput(root, { bytes }), db);
    assert.equal(result.ok, true);
    if (result.ok !== true) return;
    assert.match(result.digest, /^[0-9a-f]{64}$/);
    assert.equal(result.digest, sha256(bytes));
    assert.equal(result.sizeBytes, 4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an exact retry is idempotent: no duplicate reservation, no rewritten bytes', async () => {
  const root = tempRoot('retry');
  try {
    const db = fakePersistence();
    const first = await publishEvidenceBody(baseInput(root), db);
    assert.equal(first.ok, true);
    const second = await publishEvidenceBody(baseInput(root), db);
    assert.equal(second.ok, true);
    if (first.ok !== true || second.ok !== true) return;
    assert.equal(second.deduped, true);
    assert.equal(second.digest, first.digest);
    assert.equal(second.relativePath, first.relativePath);
    assert.equal(db.reservations.size, 1, 'exactly one reservation for an exact retry');
    assert.equal(db.finalized.size, 1, 'exactly one finalized artifact');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a changed proof under the same operation identity is a conflict, not an overwrite', async () => {
  const root = tempRoot('conflict');
  try {
    const db = fakePersistence();
    const first = await publishEvidenceBody(baseInput(root), db);
    assert.equal(first.ok, true);
    const changed = await publishEvidenceBody(
      baseInput(root, { bytes: Buffer.from('different proof', 'utf8') }),
      db,
    );
    assert.equal(changed.ok, false);
    if (changed.ok !== false) return;
    assert.equal(changed.error, 'reservation_conflict');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// --- containment and fail-closed conflicts ---------------------------------

test('rejects a caller-supplied destination: the path comes only from server configuration', async () => {
  const root = tempRoot('dest');
  try {
    const db = fakePersistence();
    const result = await publishEvidenceBody(
      baseInput(root, { relativePath: '../../escape.json', destination: '/etc/passwd' }),
      db,
    );
    assert.equal(result.ok, false);
    if (result.ok !== false) return;
    assert.equal(result.error, 'caller_destination_forbidden');
    assert.equal(db.calls.length, 0, 'no persistence call for a rejected input');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('refuses to publish when an existing UNKNOWN file already occupies the destination', async () => {
  const root = tempRoot('unknown');
  try {
    const db = fakePersistence();
    const digest = sha256(BODY);
    const rel = evidenceBodyRelativePath('proj-a', digest);
    const absolute = join(root, 'projects', 'proj-a', 'runtime', 'evidence', ...rel.split('/').slice(4));
    mkdirSync(join(absolute, '..'), { recursive: true });
    writeFileSync(absolute, 'someone elses content');

    const result = await publishEvidenceBody(baseInput(root), db);
    assert.equal(result.ok, false);
    if (result.ok !== false) return;
    assert.equal(result.error, 'destination_occupied_by_unknown_content');
    // The unknown bytes survive untouched.
    assert.equal(readFileSync(absolute, 'utf8'), 'someone elses content');
    assert.equal(db.finalized.size, 0, 'nothing is finalized when publish fails closed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rejects a symlink at the destination rather than following it', async (t) => {
  const root = tempRoot('symlink');
  try {
    const db = fakePersistence();
    const digest = sha256(BODY);
    const rel = evidenceBodyRelativePath('proj-a', digest);
    const absolute = join(root, 'projects', 'proj-a', 'runtime', 'evidence', ...rel.split('/').slice(4));
    mkdirSync(join(absolute, '..'), { recursive: true });
    const outside = join(root, 'outside.json');
    writeFileSync(outside, 'outside target');
    try {
      symlinkSync(outside, absolute);
    } catch {
      t.skip('symlink creation unavailable (unprivileged Windows)');
      return;
    }
    const result = await publishEvidenceBody(baseInput(root), db);
    assert.equal(result.ok, false);
    if (result.ok !== false) return;
    assert.equal(result.error, 'destination_symlink_or_reparse');
    assert.equal(readFileSync(outside, 'utf8'), 'outside target', 'symlink target untouched');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rejects a symlinked ancestor directory on the destination path', async (t) => {
  const root = tempRoot('ancestor');
  try {
    const db = fakePersistence();
    const evidenceDir = join(root, 'projects', 'proj-a', 'runtime', 'evidence');
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere, { recursive: true });
    mkdirSync(join(root, 'projects', 'proj-a', 'runtime'), { recursive: true });
    try {
      symlinkSync(elsewhere, evidenceDir, 'junction');
    } catch {
      t.skip('symlink creation unavailable (unprivileged Windows)');
      return;
    }
    const result = await publishEvidenceBody(baseInput(root), db);
    assert.equal(result.ok, false);
    if (result.ok !== false) return;
    assert.equal(result.error, 'destination_symlink_or_reparse');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// --- prohibited material ---------------------------------------------------

test('destroys prohibited raw material instead of retaining it anywhere', async () => {
  const root = tempRoot('prohibited');
  try {
    const db = fakePersistence();
    const result = await publishEvidenceBody(
      baseInput(root, { declaredClass: 'prohibited' }),
      db,
    );
    assert.equal(result.ok, false);
    if (result.ok !== false) return;
    assert.equal(result.error, 'prohibited:rejected');
    assert.equal(result.destroyed, true);

    // Nothing anywhere under the project retains the bytes.
    const evidenceDir = join(root, 'projects', 'proj-a', 'runtime', 'evidence');
    const stagingDir = join(root, 'projects', 'proj-a', 'runtime', 'staging');
    assert.equal(countFiles(evidenceDir), 0, 'prohibited body never published');
    assert.equal(countFiles(stagingDir), 0, 'prohibited body never staged');
    assert.equal(db.calls.length, 0, 'prohibited material never reaches persistence');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rejects a body carrying a forbidden raw payload key in its declared metadata', async () => {
  const root = tempRoot('rawkey');
  try {
    const db = fakePersistence();
    const result = await publishEvidenceBody(
      baseInput(root, { metadata: { stdout: 'raw process output' } }),
      db,
    );
    assert.equal(result.ok, false);
    if (result.ok !== false) return;
    assert.equal(result.error, 'prohibited:raw_payload_key');
    assert.equal(result.destroyed, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rejects an oversize body before it is staged', async () => {
  const root = tempRoot('oversize');
  try {
    const db = fakePersistence();
    const bytes = Buffer.alloc(MAX_EVIDENCE_BODY_BYTES + 1, 1);
    const result = await publishEvidenceBody(baseInput(root, { bytes }), db);
    assert.equal(result.ok, false);
    if (result.ok !== false) return;
    assert.equal(result.error, 'body_too_large');
    const stagingDir = join(root, 'projects', 'proj-a', 'runtime', 'staging');
    assert.equal(existsSync(stagingDir), false, 'nothing staged for an oversize body');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// --- crash windows ---------------------------------------------------------

test('crash AFTER prepare (before reserve) leaves no admitted state and re-runs cleanly', async () => {
  const root = tempRoot('crash-prepare');
  try {
    const db = fakePersistence();
    db.failReserve = true;
    const crashed = await publishEvidenceBody(baseInput(root), db);
    assert.equal(crashed.ok, false);
    if (crashed.ok !== false) return;
    assert.equal(crashed.error, 'reserve_failed');
    assert.equal(db.reservations.size, 0);

    // No canonical bytes are visible: prepare alone never publishes.
    const evidenceDir = join(root, 'projects', 'proj-a', 'runtime', 'evidence');
    assert.equal(countFiles(evidenceDir), 0, 'no canonical body before admit');

    // The failed operation does not delete the digest-addressed durable source
    // stage; it may be the only correct source after an indeterminate reserve.
    const stagingDir = join(root, 'projects', 'proj-a', 'runtime', 'staging', 'evidence-publication');
    assert.equal(countFiles(stagingDir), 1, 'durable source stage survives a failed reserve');

    // Re-run succeeds end to end.
    db.failReserve = false;
    const retried = await publishEvidenceBody(baseInput(root), db);
    assert.equal(retried.ok, true);
    if (retried.ok !== true) return;
    assert.equal(retried.finalized, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('crash AFTER admit (before publish) is recovered: recovery republishes and finalizes', async () => {
  const root = tempRoot('crash-admit');
  try {
    const db = fakePersistence();
    // Admit only: reserve succeeds, then the process dies before any rename.
    const reservation = await db.reserve({
      projectId: 'proj-a',
      operationId: 'op-1',
      digest: sha256(BODY),
      sizeBytes: BODY.byteLength,
    });
    assert.equal(reservation.ok, true);
    assert.equal(db.finalized.size, 0);

    // No artifact is available before finalize.
    const recovered = await recoverEvidencePublications(
      { nousRoot: root, projectId: 'proj-a', projectSlug: 'proj-a', bodies: [{ operationId: 'op-1', bytes: BODY }] },
      db,
    );
    assert.equal(recovered.ok, true);
    if (recovered.ok !== true) return;
    assert.equal(recovered.finalized, 1);
    assert.equal(recovered.quarantined, 0);
    assert.equal(db.finalized.size, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('crash AFTER publish (before finalize) finalizes on recovery without rewriting bytes', async () => {
  const root = tempRoot('crash-publish');
  try {
    const db = fakePersistence();
    db.failFinalize = true;
    const crashed = await publishEvidenceBody(baseInput(root), db);
    assert.equal(crashed.ok, false);
    if (crashed.ok !== false) return;
    assert.equal(crashed.error, 'finalize_failed');

    // Bytes are on disk but the artifact is NOT available.
    const digest = sha256(BODY);
    const rel = evidenceBodyRelativePath('proj-a', digest);
    const absolute = join(root, 'projects', 'proj-a', 'runtime', 'evidence', ...rel.split('/').slice(4));
    assert.ok(existsSync(absolute), 'published bytes survive the crash');
    assert.equal(db.finalized.size, 0, 'not available before finalize');

    // Recovery finalizes the already-published body; the bytes are byte-identical.
    db.failFinalize = false;
    const before = readFileSync(absolute);
    const recovered = await recoverEvidencePublications(
      { nousRoot: root, projectId: 'proj-a', projectSlug: 'proj-a', bodies: [{ operationId: 'op-1', bytes: BODY }] },
      db,
    );
    assert.equal(recovered.ok, true);
    if (recovered.ok !== true) return;
    assert.equal(recovered.finalized, 1);
    assert.deepEqual(readFileSync(absolute), before, 'recovery did not rewrite the body');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('recovery quarantines a reservation whose on-disk body no longer matches its digest', async () => {
  const root = tempRoot('corrupt');
  try {
    const db = fakePersistence();
    db.failFinalize = true;
    await publishEvidenceBody(baseInput(root), db);
    db.failFinalize = false;

    const digest = sha256(BODY);
    const rel = evidenceBodyRelativePath('proj-a', digest);
    const absolute = join(root, 'projects', 'proj-a', 'runtime', 'evidence', ...rel.split('/').slice(4));
    writeFileSync(absolute, 'corrupted on disk');

    const recovered = await recoverEvidencePublications(
      { nousRoot: root, projectId: 'proj-a', projectSlug: 'proj-a', bodies: [{ operationId: 'op-1', bytes: BODY }] },
      db,
    );
    assert.equal(recovered.ok, true);
    if (recovered.ok !== true) return;
    assert.equal(recovered.finalized, 0, 'corrupt body is never finalized');
    assert.equal(recovered.quarantined, 1);
    assert.equal(db.finalized.size, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('recovery is bounded and does not finalize more than its cap in one pass', async () => {
  const root = tempRoot('bounded');
  try {
    const db = fakePersistence();
    const bodies: Array<{ operationId: string; bytes: Buffer }> = [];
    for (let i = 0; i < 12; i += 1) {
      const bytes = Buffer.from(`proof-${i}`, 'utf8');
      bodies.push({ operationId: `op-${i}`, bytes });
      await db.reserve({
        projectId: 'proj-a',
        operationId: `op-${i}`,
        digest: sha256(bytes),
        sizeBytes: bytes.byteLength,
      });
    }
    const recovered = await recoverEvidencePublications(
      { nousRoot: root, projectId: 'proj-a', projectSlug: 'proj-a', bodies, maxBatch: 5 },
      db,
    );
    assert.equal(recovered.ok, true);
    if (recovered.ok !== true) return;
    assert.ok(recovered.finalized <= 5, `bounded batch honored, got ${recovered.finalized}`);
    assert.equal(recovered.remaining > 0, true, 'remaining work is reported, not silently dropped');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// --- durable source-byte staging closure -----------------------------------

test('durable digest-addressed source stage survives post-admit bodiless recovery and recovery later publishes caller bytes', async () => {
  const root = tempRoot('durable-source-stage');
  try {
    const db = fakePersistence();
    const bytes = Buffer.from('durable source bytes', 'utf8');
    const digest = sha256(bytes);
    const input = baseInput(root, { bytes, operationId: 'op-source-stage' });

    // A reserve failure is indeterminate from the caller's point of view. The
    // shared digest-addressed stage must remain; it is not owned by that one
    // attempted operation and a later recovery with no caller body can reuse it.
    db.failReserve = true;
    const failed = await publishEvidenceBody(input, db);
    assert.equal(failed.ok, false);
    if (failed.ok !== false) return;
    assert.equal(failed.error, 'reserve_failed');

    const staged = evidenceSourceStagePath(root, 'proj-a', digest);
    assert.ok(existsSync(staged), 'the source stage survives an indeterminate reserve outcome');
    assert.deepEqual(readFileSync(staged), bytes);

    // A durable reservation represents the post-admit crash. No caller source
    // bytes are offered to recovery; the saved source stage is the only source.
    db.failReserve = false;
    const reservation = await db.reserve({
      projectId: 'proj-a', operationId: 'op-source-stage', digest, sizeBytes: bytes.byteLength,
    });
    assert.ok(reservation.ok);
    const recovered = await recoverEvidencePublications(
      { nousRoot: root, projectId: 'proj-a', projectSlug: 'proj-a', bodies: [] },
      db,
    );
    assert.equal(recovered.ok, true);
    if (recovered.ok !== true) return;
    assert.equal(recovered.finalized, 1);
    const absolute = join(root, ...evidenceBodyRelativePath('proj-a', digest).split('/'));
    assert.deepEqual(readFileSync(absolute), bytes);
    assert.equal(existsSync(staged), true, 'canonical publication does not destroy the durable source stage');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('reuses only a verified digest-addressed source stage and atomically repairs a corrupt stage from caller bytes', async () => {
  const root = tempRoot('stage-verify-repair');
  try {
    const db = fakePersistence();
    const bytes = Buffer.from('trusted stage bytes', 'utf8');
    const digest = sha256(bytes);
    const staged = evidenceSourceStagePath(root, 'proj-a', digest);
    mkdirSync(join(staged, '..'), { recursive: true });
    writeFileSync(staged, Buffer.from('attacker bytes', 'utf8'));

    const result = await publishEvidenceBody(baseInput(root, { bytes, operationId: 'op-stage-repair' }), db);
    assert.equal(result.ok, true);
    assert.deepEqual(readFileSync(staged), bytes, 'corrupt stage is repaired with exact caller bytes');
    const inspected = inspectEvidenceSourceStage(root, 'proj-a', digest, bytes.byteLength);
    assert.equal(inspected.state, 'verified');

    const absolute = join(root, ...evidenceBodyRelativePath('proj-a', digest).split('/'));
    assert.deepEqual(readFileSync(absolute), bytes, 'attacker bytes never reach canonical evidence');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rejects a hardlinked source stage and repairs it before canonical publication', async () => {
  const root = tempRoot('stage-hardlink');
  try {
    const db = fakePersistence();
    const bytes = Buffer.from('hardlink protected bytes', 'utf8');
    const digest = sha256(bytes);
    const staged = evidenceSourceStagePath(root, 'proj-a', digest);
    const foreign = join(root, 'foreign-link.bin');
    mkdirSync(join(staged, '..'), { recursive: true });
    writeFileSync(staged, bytes);
    try {
      linkSync(staged, foreign);
    } catch {
      // A filesystem without hardlink support cannot prove this platform branch.
      return;
    }

    assert.equal(inspectEvidenceSourceStage(root, 'proj-a', digest, bytes.byteLength).state, 'hardlink_or_reparse');
    const result = await publishEvidenceBody(baseInput(root, { bytes, operationId: 'op-hardlink-repair' }), db);
    assert.equal(result.ok, true);
    assert.equal(lstatSync(staged).nlink, 1, 'repair replaces the shared inode with a private staged file');
    const absolute = join(root, ...evidenceBodyRelativePath('proj-a', digest).split('/'));
    assert.deepEqual(readFileSync(absolute), bytes);
    assert.deepEqual(readFileSync(foreign), bytes, 'foreign hardlink remains untouched');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('deterministic post-reserve source-stage mutation cannot finalize attacker bytes', async () => {
  const root = tempRoot('stage-race');
  try {
    const db = fakePersistence();
    const bytes = Buffer.from('legitimate reserved bytes', 'utf8');
    const digest = sha256(bytes);
    const input = baseInput(root, { bytes, operationId: 'op-stage-race' });
    const originalReserve = db.reserve.bind(db);
    db.reserve = async (reservation) => {
      const reserved = await originalReserve(reservation);
      // Deterministic attacker action in the exact window: after reserve returns,
      // before the publisher's final synchronous verification and rename.
      writeFileSync(evidenceSourceStagePath(root, 'proj-a', digest), Buffer.from('attacker bytes', 'utf8'));
      return reserved;
    };

    const result = await publishEvidenceBody(input, db);
    assert.equal(result.ok, true);
    const absolute = join(root, ...evidenceBodyRelativePath('proj-a', digest).split('/'));
    assert.deepEqual(readFileSync(absolute), bytes);
    assert.notDeepEqual(readFileSync(absolute), Buffer.from('attacker bytes', 'utf8'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// --- B1/B4: reclamation must match the names the PRODUCER actually writes ---

test('reclaims scratch under the exact name the producer emits, and never a hand-authored guess', async () => {
  const root = tempRoot('stage-scratch-names');
  try {
    const dir = join(root, 'projects', 'proj-a', 'runtime', 'staging', 'evidence-publication');
    mkdirSync(dir, { recursive: true });
    const digest = 'a'.repeat(64);

    // The scratch name comes from the single exported producer both the repair
    // and publish paths use. A test that hand-authors a name proves only that
    // the test and the matcher agree, which is exactly how the dot-prefix drift
    // survived: production wrote `.<digest>.<pid>.<n>.tmp` while the matcher
    // required an undotted name, so no real orphan was ever eligible.
    const realScratch = evidenceStageScratchPath(root, 'proj-a', digest, 4242, 1);
    assert.match(
      basename(realScratch),
      /^\.[0-9a-f]{64}\.\d+\.\d+\.tmp$/,
      'the producer emits a dot-prefixed scratch name',
    );
    const foreignTmp = join(dir, 'foreign.tmp');
    const expired = Date.now() - 2_000;
    writeFileSync(realScratch, Buffer.alloc(13, 2));
    writeFileSync(foreignTmp, Buffer.alloc(17, 3));
    utimesSync(realScratch, new Date(expired), new Date(expired));
    utimesSync(foreignTmp, new Date(expired), new Date(expired));

    const reclaimed = reclaimEvidenceStage(root, 'proj-a', 1, Date.now());
    assert.equal(reclaimed.removedScratch, 1, 'the real producer-shaped orphan is eligible');
    assert.equal(existsSync(realScratch), false, 'a genuine aged orphan scratch is reclaimed');
    assert.equal(existsSync(foreignTmp), true, 'unknown lane content is never deleted');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('accounting counts every regular lane file, including durable stages and scratch', async () => {
  const root = tempRoot('stage-accounting');
  try {
    const dir = join(root, 'projects', 'proj-a', 'runtime', 'staging', 'evidence-publication');
    mkdirSync(dir, { recursive: true });
    const digest = 'a'.repeat(64);
    writeFileSync(evidenceSourceStagePath(root, 'proj-a', digest), Buffer.alloc(11, 1));
    writeFileSync(evidenceStageScratchPath(root, 'proj-a', digest, 4242, 1), Buffer.alloc(13, 2));
    writeFileSync(join(dir, 'foreign.tmp'), Buffer.alloc(17, 3));

    // Nothing is aged and no protected set is supplied, so this is pure
    // accounting: the ceilings must see the whole directory, not a subset.
    const seen = reclaimEvidenceStage(root, 'proj-a', 60_000, Date.now());
    assert.equal(seen.totalFilesBefore, 3, 'stage, scratch, and unknown content all count');
    assert.equal(seen.totalBytesBefore, 41, 'every byte counts toward the ceiling');
    assert.equal(seen.removed, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// --- B2: durable stages must be bounded, without becoming eager deletion ----

test('durable stages are never reclaimed without reservation facts, and never while reserved', async () => {
  const root = tempRoot('stage-protected');
  try {
    const digestA = 'a'.repeat(64);
    const digestB = 'b'.repeat(64);
    mkdirSync(join(root, 'projects', 'proj-a', 'runtime', 'staging', 'evidence-publication'), { recursive: true });
    const stageA = evidenceSourceStagePath(root, 'proj-a', digestA);
    const stageB = evidenceSourceStagePath(root, 'proj-a', digestB);
    const expired = Date.now() - 10_000;
    for (const stage of [stageA, stageB]) {
      writeFileSync(stage, Buffer.alloc(10, 7));
      utimesSync(stage, new Date(expired), new Date(expired));
    }

    // FAIL CLOSED. Without the caller's reservation facts the lane cannot know
    // whether a shared digest stage is still the only recovery source for an
    // admitted-but-unfinalized body, so it deletes no stage at all.
    const blind = reclaimEvidenceStage(root, 'proj-a', 1, Date.now(), { maxFiles: 0, maxBytes: 0 });
    assert.equal(blind.removedStages, 0, 'no reservation facts means no stage is eligible');
    assert.equal(existsSync(stageA), true);
    assert.equal(existsSync(stageB), true);

    // With facts, a stage an unfinalized reservation still needs is retained
    // even though it is aged AND over every ceiling.
    const guarded = reclaimEvidenceStage(root, 'proj-a', 1, Date.now(), {
      maxFiles: 0,
      maxBytes: 0,
      protectedDigests: new Set([digestA]),
    });
    assert.equal(existsSync(stageA), true, 'a stage an active reservation still needs is never deleted');
    assert.equal(existsSync(stageB), false, 'an aged unreferenced stage is reclaimed');
    assert.equal(guarded.removedStages, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('repeated publication volume stays bounded once reservations are finalized', async () => {
  const root = tempRoot('stage-volume');
  try {
    const db = fakePersistence();
    const stagingDir = join(root, 'projects', 'proj-a', 'runtime', 'staging', 'evidence-publication');
    const digests: string[] = [];
    for (let index = 0; index < 8; index += 1) {
      const bytes = Buffer.from(`volume body ${index}`, 'utf8');
      const result = await publishEvidenceBody(
        baseInput(root, { bytes, operationId: `op-volume-${index}` }),
        db,
      );
      assert.equal(result.ok, true, `body ${index} publishes`);
      if (result.ok === true) digests.push(result.digest);
    }

    // The happy path is exactly where growth hides: every one of these bodies
    // finalized, so no reservation needs its source stage any more, yet each
    // publication left one behind.
    assert.equal(countFiles(stagingDir), 8, 'each successful publication leaves a durable stage');
    assert.equal(db.finalized.size, 8, 'every body is finalized, so nothing is still reserved');

    const reclaimed = reclaimEvidenceStage(root, 'proj-a', 0, Date.now(), {
      protectedDigests: new Set<string>(),
    });
    assert.equal(reclaimed.removedStages, 8, 'stages no reservation needs are reclaimable');
    assert.equal(countFiles(stagingDir), 0, 'durable staging does not grow without bound');
    for (const digest of digests) {
      const absolute = join(root, ...evidenceBodyRelativePath('proj-a', digest).split('/'));
      assert.equal(existsSync(absolute), true, 'reclaiming staging never touches canonical evidence');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// --- B3: publish scratch must never live beside canonical evidence ----------

test('publish scratch never lands in the canonical evidence tree', async () => {
  const root = tempRoot('publish-scratch');
  try {
    const db = fakePersistence();
    const result = await publishEvidenceBody(baseInput(root), db);
    assert.equal(result.ok, true);
    if (result.ok !== true) return;

    // Canonical evidence is a traversed, listed surface. A scratch file left
    // there by a process that died mid-publish would be exposed as if it were
    // evidence, and nothing reclaims that directory.
    const fanout = join(root, 'projects', 'proj-a', 'runtime', 'evidence', result.digest.slice(0, 2));
    assert.deepEqual(
      readdirSync(fanout).sort(),
      [`${result.digest}.bin`],
      'the canonical fanout holds exactly the published body and no scratch',
    );
    const evidenceRoot = join(root, 'projects', 'proj-a', 'runtime', 'evidence');
    assert.equal(
      collectNames(evidenceRoot).some((name) => name.endsWith('.tmp')),
      false,
      'no scratch of any generation exists anywhere under canonical evidence',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('publish scratch left by a crashed process is reclaimed from the lane-owned staging area', async () => {
  const root = tempRoot('publish-scratch-crash');
  try {
    const db = fakePersistence();
    const bytes = Buffer.from('crash leftover body', 'utf8');
    const digest = sha256(bytes);

    // Reproduce what a process death between scratch creation and rename
    // leaves behind, using the producer's own path helper rather than a guess.
    const leftover = evidenceStageScratchPath(root, 'proj-a', digest, 9999, 3);
    mkdirSync(join(leftover, '..'), { recursive: true });
    writeFileSync(leftover, bytes);
    const expired = Date.now() - 10_000;
    utimesSync(leftover, new Date(expired), new Date(expired));

    // It sits in the lane's own bounded directory, so the lane's own reclaimer
    // is able to see and remove it.
    const reclaimed = reclaimEvidenceStage(root, 'proj-a', 1, Date.now());
    assert.equal(reclaimed.removedScratch, 1, 'crash leftovers are reclaimable');
    assert.equal(existsSync(leftover), false);

    // And a later publication of those same bytes still succeeds.
    const result = await publishEvidenceBody(
      baseInput(root, { bytes, operationId: 'op-after-crash' }),
      db,
    );
    assert.equal(result.ok, true);
    assert.deepEqual(readFileSync(join(root, ...evidenceBodyRelativePath('proj-a', digest).split('/'))), bytes);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// --- two-project isolation -------------------------------------------------

test('two projects publishing identical bytes stay isolated in separate body stores', async () => {
  const root = tempRoot('isolation');
  try {
    const db = fakePersistence();
    const a = await publishEvidenceBody(baseInput(root), db);
    const b = await publishEvidenceBody(
      baseInput(root, { projectId: 'proj-b', projectSlug: 'proj-b' }),
      db,
    );
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    if (a.ok !== true || b.ok !== true) return;

    assert.equal(a.digest, b.digest, 'identical bytes share a digest');
    assert.notEqual(a.relativePath, b.relativePath, 'but never share a path');
    assert.ok(a.relativePath.startsWith('projects/proj-a/runtime/evidence/'));
    assert.ok(b.relativePath.startsWith('projects/proj-b/runtime/evidence/'));
    assert.equal(db.reservations.size, 2, 'separate reservations per project');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('recovery for one project never finalizes another project reservation', async () => {
  const root = tempRoot('recovery-isolation');
  try {
    const db = fakePersistence();
    db.failFinalize = true;
    await publishEvidenceBody(baseInput(root), db);
    await publishEvidenceBody(baseInput(root, { projectId: 'proj-b', projectSlug: 'proj-b' }), db);
    db.failFinalize = false;
    assert.equal(db.reservations.size, 2);

    const recovered = await recoverEvidencePublications(
      { nousRoot: root, projectId: 'proj-a', projectSlug: 'proj-a', bodies: [{ operationId: 'op-1', bytes: BODY }] },
      db,
    );
    assert.equal(recovered.ok, true);
    if (recovered.ok !== true) return;
    assert.equal(recovered.finalized, 1);
    assert.equal(db.finalized.size, 1, 'proj-b remains unfinalized');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// --- staging boundary ------------------------------------------------------

test('durable source staging lives under the lane-owned bounded directory after publish', async () => {
  const root = tempRoot('staging');
  try {
    const db = fakePersistence();
    const result = await publishEvidenceBody(baseInput(root), db);
    assert.equal(result.ok, true);
    if (result.ok !== true) return;
    const stagingDir = join(root, 'projects', 'proj-a', 'runtime', 'staging', 'evidence-publication');
    assert.equal(countFiles(stagingDir), 1, 'the digest-addressed durable source stage remains for recovery');
    assert.equal(existsSync(evidenceSourceStagePath(root, 'proj-a', result.digest)), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('published bodies are real files, never symlinks', async () => {
  const root = tempRoot('realfile');
  try {
    const db = fakePersistence();
    const result = await publishEvidenceBody(baseInput(root), db);
    assert.equal(result.ok, true);
    if (result.ok !== true) return;
    const absolute = join(root, 'projects', 'proj-a', 'runtime', 'evidence', ...result.relativePath.split('/').slice(4));
    const stat = lstatSync(absolute);
    assert.equal(stat.isFile(), true);
    assert.equal(stat.isSymbolicLink(), false);
    assert.equal(stat.size, BODY.byteLength);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rejects an invalid project slug before touching the filesystem', async () => {
  const root = tempRoot('slug');
  try {
    const db = fakePersistence();
    for (const slug of ['../escape', 'a/b', '', 'x'.repeat(200)]) {
      const result = await publishEvidenceBody(baseInput(root, { projectSlug: slug }), db);
      assert.equal(result.ok, false, `slug ${JSON.stringify(slug)} must be rejected`);
      if (result.ok !== false) continue;
      assert.equal(result.error, 'invalid_project_slug');
    }
    assert.equal(db.calls.length, 0);
    assert.equal(existsSync(join(root, 'projects')), false, 'no directory created for a bad slug');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
