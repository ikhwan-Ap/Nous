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
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EVIDENCE_PUBLICATION_CONTRACT,
  MAX_EVIDENCE_BODY_BYTES,
  evidenceBodyRelativePath,
  publishEvidenceBody,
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

    // The stage is bounded: the crashed run left no unbounded residue.
    const stagingDir = join(root, 'projects', 'proj-a', 'runtime', 'staging', 'evidence-publication');
    assert.equal(countFiles(stagingDir), 0, 'staging cleaned after a failed reserve');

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

test('staging lives under the lane-owned bounded directory and is cleaned after publish', async () => {
  const root = tempRoot('staging');
  try {
    const db = fakePersistence();
    const result = await publishEvidenceBody(baseInput(root), db);
    assert.equal(result.ok, true);
    const stagingDir = join(root, 'projects', 'proj-a', 'runtime', 'staging', 'evidence-publication');
    assert.equal(countFiles(stagingDir), 0, 'no staged residue after a successful publish');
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
