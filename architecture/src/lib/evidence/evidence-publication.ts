/**
 * W — crash-recoverable evidence body publication and recovery (filesystem).
 *
 * This is the ingestion owner `ingestion-admission.ts` names in its ponytail:
 * that module grades a caller-supplied `InspectedPath` and can stat nothing,
 * so it explicitly defers containment enforcement and crash-safe cleanup to a
 * lane that actually touches disk. This is that lane.
 *
 * The state machine is four steps, in this order and no other:
 *
 *   prepare  → hash the bytes, derive the server-owned destination, write into
 *              the lane's bounded staging directory. Nothing is authority yet.
 *   admit    → reserve in PostgreSQL through an injected short idempotent
 *              transaction, keyed by (projectId, operationId) + digest + size.
 *   publish  → atomic same-directory `renameSync` of the staged file onto the
 *              canonical destination. Bytes become visible here.
 *   finalize → mark availability in PostgreSQL. ONLY after this is an artifact
 *              verified evidence; until then a reader must treat it as absent.
 *
 * Why the order matters for crash recovery. Each adjacent pair is a crash
 * window, and each window has exactly one safe resolution:
 *
 *   crash after prepare  → staged bytes only, no reservation. The next run
 *                          re-prepares from source bytes; the orphan stage is
 *                          reclaimed. Nothing durable was claimed, so nothing
 *                          needs undoing.
 *   crash after admit    → a reservation with no bytes. Recovery re-publishes
 *                          from the caller's source bytes (digest-checked
 *                          against the reservation) and finalizes.
 *   crash after publish  → bytes with no availability. Recovery verifies the
 *                          on-disk digest and finalizes WITHOUT rewriting. This
 *                          is why publish is content-addressed: the destination
 *                          is a pure function of the digest, so a re-run lands
 *                          on the identical path and identical bytes.
 *
 * The invariant that makes all three safe is immutability + content addressing:
 * a body at `…/evidence/<aa>/<digest>.bin` either hashes to `<digest>` or it is
 * not our body. That turns "did I already publish this?" from a guess into a
 * read. An existing file whose digest does NOT match is unknown content and the
 * publication fails closed — this lane never overwrites or cleans bytes it
 * cannot prove it wrote.
 *
 * Destinations are derived from `nousRoot` + validated slug + digest and NOTHING
 * else. `publishEvidenceBody` actively rejects a caller that supplies a
 * `relativePath`/`destination`, rather than ignoring it, so a caller cannot
 * believe it aimed the write somewhere and be silently overruled.
 *
 * ponytail: PostgreSQL remains the promoter/authority and this module never
 * opens a connection — reserve/finalize/read arrive as injected typed callbacks.
 * `publication-persistence.ts` now binds those callbacks to the real
 * `evidence_publication_reservations` table and `publication-worker.ts`
 * composes the two into the live lane, so this state machine is proven twice:
 * against fakes here, and against real PostgreSQL + a real filesystem there.
 * See the schema ceiling note at the bottom for what remains open.
 */

import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { findForbiddenPayloadKey } from '../lifecycle/contracts.js';

export {
  type EvidenceStageReclaimCeilings,
  type EvidenceStageReclaimResult,
  reclaimEvidenceStage,
} from './evidence-stage-reclaim.js';

export {
  EVIDENCE_PUBLICATION_CONTRACT,
  MAX_EVIDENCE_BODY_BYTES,
  EVIDENCE_RECOVERY_MAX_BATCH,
  EVIDENCE_STAGING_SEGMENT,
  SLUG_RE,
  evidenceBodyRelativePath,
  evidenceBodyAbsolutePath,
  stagingDir,
  evidenceSourceStagePath,
  evidenceStageScratchPath,
  SCRATCH_RE,
  SOURCE_STAGE_RE,
  inspectEvidenceSourceStage,
  pathHasReparsePoint,
  type EvidenceDestinationGrade,
  classifyEvidenceDestination,
} from './evidence-publication-identity.js';

import {
  EVIDENCE_PUBLICATION_CONTRACT,
  MAX_EVIDENCE_BODY_BYTES,
  EVIDENCE_RECOVERY_MAX_BATCH,
  SLUG_RE,
  DIGEST_RE,
  evidenceBodyRelativePath,
  evidenceBodyAbsolutePath,
  stagingDir,
  evidenceSourceStagePath,
  evidenceStageScratchPath,
  inspectEvidenceSourceStage,
  pathHasReparsePoint,
  inspectDestination,
  sha256,
} from './evidence-publication-identity.js';

/** Quarantine for bodies that fail revalidation; bounded and reviewable. */
export const EVIDENCE_QUARANTINE_SEGMENT = 'evidence-publication' as const;

export type EvidenceReservation =
  | {
      ok: true;
      reservationId: string;
      projectId: string;
      operationId: string;
      digest: string;
      sizeBytes: number;
      deduped: boolean;
    }
  | { ok: false; error: string };

/**
 * The PostgreSQL seam. Every call is expected to be one short idempotent
 * transaction owned by the promoter; this module supplies no SQL and holds no
 * connection, so the authority boundary cannot drift into the filesystem lane.
 */
export type EvidencePublicationPersistence = {
  /** Admit: reserve (projectId, operationId) against an exact digest+size. */
  reserve(input: {
    projectId: string;
    operationId: string;
    digest: string;
    sizeBytes: number;
  }): Promise<EvidenceReservation>;
  /** Finalize: the ONLY transition that makes an artifact available. */
  finalize(input: {
    reservationId: string;
    digest: string;
    sizeBytes: number;
  }): Promise<{ ok: true; deduped: boolean } | { ok: false; error: string }>;
  /** Read one reservation, including whether it is already finalized. */
  readReservation(input: {
    projectId: string;
    operationId: string;
  }): Promise<
    | (Extract<EvidenceReservation, { ok: true }> & { finalized: boolean })
    | null
  >;
  /** Recovery input: reservations admitted but not yet finalized. */
  listUnfinalized(projectId: string): Promise<EvidenceReservation[]>;
};

export type EvidencePublicationInput = {
  nousRoot: string;
  projectId: string;
  projectSlug: string;
  operationId: string;
  bytes: Buffer;
  declaredClass?: 'durable_bounded' | 'prohibited' | string;
  /** Bounded scalar receipt fields; scanned for prohibited raw keys. */
  metadata?: Record<string, unknown>;
};

export type EvidencePublicationResult =
  | {
      ok: true;
      contract: typeof EVIDENCE_PUBLICATION_CONTRACT;
      reservationId: string;
      digest: string;
      sizeBytes: number;
      /** Project-relative contained pointer path, forward slashes. */
      relativePath: string;
      finalized: boolean;
      deduped: boolean;
    }
  | { ok: false; error: string; destroyed?: boolean };

/**
 * fsync a regular file or a directory. Windows does not consistently support
 * directory handles/fsync (EINVAL/EPERM/EBADF); file fsync is mandatory, while
 * a known Windows directory limitation is bounded to a best-effort no-op. All
 * other errors fail the caller closed.
 */
function fsyncPath(path: string, directory: boolean): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    fsyncSync(fd);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (directory && process.platform === 'win32' && (code === 'EINVAL' || code === 'EPERM' || code === 'EBADF')) {
      return true;
    }
    return false;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* already closed */ }
    }
  }
}

/** Write correct caller bytes to a private temp, fsync, then atomically replace the stage. */
function repairEvidenceSourceStage(
  nousRoot: string,
  projectSlug: string,
  digest: string,
  bytes: Buffer,
): string | null {
  const dir = stagingDir(nousRoot, projectSlug);
  if (pathHasReparsePoint(nousRoot, dir)) return null;
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    return null;
  }
  if (pathHasReparsePoint(nousRoot, dir)) return null;
  const target = evidenceSourceStagePath(nousRoot, projectSlug, digest);
  const temporary = evidenceStageScratchPath(nousRoot, projectSlug, digest, process.pid, ++stageCounter);
  let fd: number | undefined;
  try {
    fd = openSync(temporary, 'wx');
    writeSync(fd, bytes);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temporary, target);
    if (!fsyncPath(dir, true)) return null;
    return target;
  } catch {
    try { rmSync(temporary, { force: true }); } catch { /* best effort */ }
    return null;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* best effort */ }
    }
  }
}

function quarantineDir(nousRoot: string, projectSlug: string): string {
  return resolve(
    nousRoot, 'projects', projectSlug, 'runtime', 'quarantine', EVIDENCE_QUARANTINE_SEGMENT,
  );
}

const fail = (error: string, destroyed?: boolean): EvidencePublicationResult =>
  destroyed === undefined ? { ok: false, error } : { ok: false, error, destroyed };

/**
 * Prepare: stage the bytes inside the lane's own directory.
 *
 * The source stage is stable and digest-addressed, unlike the historical
 * operation-private `.tmp` scratch file. First inspect the existing stage by
 * SHA-256 + size; repair it atomically only when the caller has exact correct
 * bytes. A reservation conflict or indeterminate reserve error never removes
 * it, because another operation can legitimately share those source bytes.
 */
let stageCounter = 0;
function stageBytes(nousRoot: string, projectSlug: string, digest: string, bytes: Buffer): string | null {
  const inspected = inspectEvidenceSourceStage(nousRoot, projectSlug, digest, bytes.byteLength);
  if (inspected.state === 'verified') return inspected.path;
  return repairEvidenceSourceStage(nousRoot, projectSlug, digest, bytes);
}

/** Durable digest stages are shared source material; per-operation failures never delete them. */
function discardStage(_staged: string | null): void {
  // Deliberately inert, and it must stay that way: this runs on reserve
  // conflicts and indeterminate reserve errors, where another operation may
  // legitimately share these exact source bytes and a crashed publisher may
  // still need them. Bounding durable stages is `reclaimEvidenceStage`'s job,
  // which deletes one only when reservation facts prove nothing references it.
}

/**
 * Immediately before same-directory rename, verify the stage's final inode,
 * size, and SHA-256. This function is synchronous and its caller performs no
 * await/yield between this check and renameSync, closing the publish TOCTOU.
 */
function verifyFinalStageForPublish(
  nousRoot: string,
  projectSlug: string,
  staged: string,
  digest: string,
  sizeBytes: number,
): boolean {
  if (staged !== evidenceSourceStagePath(nousRoot, projectSlug, digest)) return false;
  return inspectEvidenceSourceStage(nousRoot, projectSlug, digest, sizeBytes).state === 'verified';
}

/**
 * If a source stage changed after reserve, re-establish it from the exact bytes
 * this publisher already hashed. The repair itself is atomic and fsynced; the
 * final verification remains immediately adjacent to the canonical rename.
 */
function ensureVerifiedSourceStage(
  nousRoot: string,
  projectSlug: string,
  digest: string,
  bytes: Buffer,
): string | null {
  const current = inspectEvidenceSourceStage(nousRoot, projectSlug, digest, bytes.byteLength);
  if (current.state === 'verified') return current.path;
  return repairEvidenceSourceStage(nousRoot, projectSlug, digest, bytes);
}

/**
 * Publish: atomic rename of a private scratch copy onto the canonical
 * destination.
 *
 * The destination directory is created first so the rename itself is the only
 * step that can be observed half-done — and rename is atomic, so it cannot be.
 * A concurrent publisher that wins the race leaves a byte-identical file (same
 * digest, content-addressed), so losing the race is not an error: the
 * post-rename re-inspection confirms the expected digest is present either way.
 *
 * WHY THE SCRATCH LIVES IN STAGING, NOT BESIDE THE CANONICAL BODY. The source
 * stage is shared durable recovery material, so it is copied to a private inode
 * before the rename consumes it. That private copy used to be created in
 * `dirname(absolute)` — inside `runtime/evidence/`, which is a traversed and
 * listed surface with no reclaimer. A process killed between create and rename
 * left a `.tmp` sitting in the canonical tree, where a directory listing would
 * surface it alongside real evidence and nothing would ever clean it up.
 * Creating it in the lane's own bounded staging directory instead means a crash
 * leftover lands where `reclaimEvidenceStage` already looks, and the canonical
 * tree only ever receives a completed atomic rename.
 *
 * Staging and evidence are both under `projects/<slug>/runtime/`, so the rename
 * is same-filesystem in every supported layout. `EXDEV` is handled explicitly
 * rather than assumed away: if the two ever land on different devices, a
 * cross-device rename is not atomic, so this falls back to a destination-side
 * scratch whose verification and rename stay adjacent, and removes that scratch
 * on every failure path.
 */
function writeVerifiedScratch(
  source: string,
  scratch: string,
  digest: string,
  sizeBytes: number,
): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(scratch, 'wx');
    writeSync(fd, readFileSync(source));
    fsyncSync(fd);
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* best effort */ }
    }
  }
  const stat = lstatSync(scratch);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size !== sizeBytes) return false;
  return sha256(readFileSync(scratch)) === digest;
}

function publishStaged(
  nousRoot: string,
  projectSlug: string,
  staged: string,
  absolute: string,
  digest: string,
  sizeBytes: number,
): boolean {
  try {
    mkdirSync(dirname(absolute), { recursive: true });
  } catch {
    return false;
  }
  if (pathHasReparsePoint(nousRoot, absolute)) return false;
  // This final check and renameSync must remain adjacent and synchronous. Do not
  // insert an await, callback, promise, or yield between them.
  if (!verifyFinalStageForPublish(nousRoot, projectSlug, staged, digest, sizeBytes)) return false;

  const publishTmp = evidenceStageScratchPath(nousRoot, projectSlug, digest, process.pid, ++stageCounter);
  try {
    if (!writeVerifiedScratch(staged, publishTmp, digest, sizeBytes)) {
      try { rmSync(publishTmp, { force: true }); } catch { /* best effort */ }
      return false;
    }
    try {
      // No await/yield between final integrity verification and atomic rename.
      renameSync(publishTmp, absolute);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
      // Cross-device: a rename between these two directories would not be
      // atomic. Fall back to a destination-side scratch so the rename that
      // publishes is same-directory, keeping verification adjacent to it.
      try { rmSync(publishTmp, { force: true }); } catch { /* best effort */ }
      const crossTmp = join(dirname(absolute), `.${digest}.${process.pid}.${++stageCounter}.tmp`);
      try {
        if (!writeVerifiedScratch(staged, crossTmp, digest, sizeBytes)) {
          try { rmSync(crossTmp, { force: true }); } catch { /* best effort */ }
          return false;
        }
        renameSync(crossTmp, absolute);
      } catch {
        try { rmSync(crossTmp, { force: true }); } catch { /* best effort */ }
        return inspectDestination(nousRoot, absolute, digest).state === 'already_published';
      }
    }
    // Durability order: source stage (already fsynced) -> staging parent after
    // repair rename -> canonical parent after publication rename.
    return fsyncPath(dirname(absolute), true);
  } catch {
    // A rival publisher may have landed the identical body first. Unknown bytes
    // are never overwritten and never treated as success. Any private scratch
    // this attempt created is removed so a failed publish leaves nothing behind.
    try { rmSync(publishTmp, { force: true }); } catch { /* best effort */ }
    return inspectDestination(nousRoot, absolute, digest).state === 'already_published';
  }
}

/**
 * Prohibited material is destroyed, never retained.
 *
 * There is nothing to unlink in this lane: prohibited candidates are rejected
 * before `stageBytes` is ever called, so the raw bytes exist only in the
 * caller's buffer and are dropped when this function returns. `destroyed: true`
 * states that fact — no quarantine copy, no receipt echoing the value, no path.
 */
function rejectProhibited(error: string): EvidencePublicationResult {
  return fail(error, true);
}

/**
 * Publish one evidence body through the full crash-recoverable state machine.
 *
 * Ordering is load-bearing and is asserted by the tests: the reservation read
 * and reserve happen before any byte becomes visible, and finalize happens
 * strictly after the rename. A failure at any step leaves the previous steps
 * either harmless (staged bytes) or recoverable (reservation, published bytes),
 * and never leaves an available artifact whose bytes are absent or unverified.
 */
export async function publishEvidenceBody(
  input: EvidencePublicationInput & Record<string, unknown>,
  persistence: EvidencePublicationPersistence,
): Promise<EvidencePublicationResult> {
  if (!input || typeof input !== 'object') return fail('invalid_input');

  // A caller that names its own destination is refused loudly. Silently
  // ignoring the field would let a caller believe it controls placement.
  if (input.relativePath !== undefined || input.destination !== undefined || input.path !== undefined) {
    return fail('caller_destination_forbidden');
  }

  const { nousRoot, projectId, projectSlug, operationId, bytes } = input;
  if (typeof nousRoot !== 'string' || !nousRoot) return fail('invalid_nous_root');
  if (typeof projectId !== 'string' || !projectId) return fail('invalid_project_id');
  if (typeof projectSlug !== 'string' || !SLUG_RE.test(projectSlug)) return fail('invalid_project_slug');
  if (typeof operationId !== 'string' || !operationId) return fail('invalid_operation_id');
  if (!Buffer.isBuffer(bytes)) return fail('invalid_body');

  // Prohibited class and forbidden raw keys are graded before anything is
  // staged, so raw material never reaches disk in the first place.
  if (input.declaredClass !== undefined && input.declaredClass !== 'durable_bounded') {
    return rejectProhibited(
      input.declaredClass === 'prohibited' ? 'prohibited:rejected' : 'unknown_ingestion_class',
    );
  }
  if (findForbiddenPayloadKey({ metadata: input.metadata }) !== null) {
    return rejectProhibited('prohibited:raw_payload_key');
  }
  if (bytes.byteLength > MAX_EVIDENCE_BODY_BYTES) return fail('body_too_large');

  // --- prepare: identity first, so every later step is content-addressed ---
  const digest = sha256(bytes);
  const sizeBytes = bytes.byteLength;
  const relativePath = evidenceBodyRelativePath(projectSlug, digest);
  const absolute = evidenceBodyAbsolutePath(nousRoot, projectSlug, digest);

  // An existing reservation short-circuits an exact retry: if it is already
  // finalized and its bytes verify, there is no work and no second receipt.
  let existing: Awaited<ReturnType<EvidencePublicationPersistence['readReservation']>> = null;
  try {
    existing = await persistence.readReservation({ projectId, operationId });
  } catch {
    return fail('reserve_failed');
  }
  if (existing && existing.finalized) {
    if (existing.digest !== digest || existing.sizeBytes !== sizeBytes) {
      return fail('reservation_conflict');
    }
    const state = inspectDestination(nousRoot, absolute, digest);
    if (state.state === 'already_published') {
      return {
        ok: true,
        contract: EVIDENCE_PUBLICATION_CONTRACT,
        reservationId: existing.reservationId,
        digest,
        sizeBytes,
        relativePath,
        finalized: true,
        deduped: true,
      };
    }
  }

  // Destination must be safe BEFORE admitting: a reservation whose destination
  // is already occupied by unknown content is a reservation that can never be
  // published, and admitting it would strand durable state.
  const before = inspectDestination(nousRoot, absolute, digest);
  if (before.state === 'symlink_or_reparse') return fail('destination_symlink_or_reparse');
  if (before.state === 'occupied_by_unknown') return fail('destination_occupied_by_unknown_content');

  const staged = before.state === 'already_published'
    ? null
    : stageBytes(nousRoot, projectSlug, digest, bytes);
  if (before.state !== 'already_published' && staged === null) {
    return fail('stage_failed');
  }

  // --- admit ---
  let reservation: EvidenceReservation;
  try {
    reservation = await persistence.reserve({ projectId, operationId, digest, sizeBytes });
  } catch {
    discardStage(staged);
    return fail('reserve_failed');
  }
  if (reservation.ok !== true) {
    discardStage(staged);
    return fail(reservation.error || 'reserve_failed');
  }

  // --- publish ---
  if (staged !== null) {
    // Reserve was awaited; an attacker or concurrent process could have mutated
    // the shared stage in that window. Repair from the still-held caller bytes,
    // then synchronously verify and rename inside publishStaged.
    const finalSource = ensureVerifiedSourceStage(nousRoot, projectSlug, digest, bytes);
    if (finalSource === null || !publishStaged(
      nousRoot,
      projectSlug,
      finalSource,
      absolute,
      digest,
      sizeBytes,
    )) {
      discardStage(staged);
      return fail('publish_failed');
    }
  }

  // --- finalize: the first and only moment this body is available ---
  try {
    const finalized = await persistence.finalize({
      reservationId: reservation.reservationId,
      digest,
      sizeBytes,
    });
    if (finalized.ok !== true) return fail(finalized.error || 'finalize_failed');
  } catch {
    // Bytes are published and the reservation stands; recovery finalizes.
    return fail('finalize_failed');
  }

  return {
    ok: true,
    contract: EVIDENCE_PUBLICATION_CONTRACT,
    reservationId: reservation.reservationId,
    digest,
    sizeBytes,
    relativePath,
    finalized: true,
    deduped: reservation.deduped === true,
  };
}

export type EvidenceRecoveryInput = {
  nousRoot: string;
  projectId: string;
  projectSlug: string;
  /** Source bytes for reservations whose publish never landed, by operation. */
  bodies: Array<{ operationId: string; bytes: Buffer }>;
  maxBatch?: number;
};

export type EvidenceRecoveryResult =
  | {
      ok: true;
      contract: typeof EVIDENCE_PUBLICATION_CONTRACT;
      finalized: number;
      quarantined: number;
      /** Unfinalized reservations this bounded pass did not reach. */
      remaining: number;
    }
  | { ok: false; error: string };

/**
 * One bounded recovery pass for a single project.
 *
 * It resolves both post-admit crash windows with the same read: recompute the
 * destination from the reservation's digest, then look at what is actually
 * there.
 *
 *   already_published → verified bytes; finalize only.
 *   absent            → re-publish from the caller's source bytes, but only
 *                       after re-hashing them against the reservation's digest,
 *                       so a caller cannot finalize a reservation with bytes
 *                       that are not the ones it reserved.
 *   unknown/symlink   → quarantine. Never overwritten, never finalized.
 *
 * The batch is capped and `remaining` is reported so a large backlog drains
 * across passes instead of one unbounded sweep — and so a caller can never read
 * "0 quarantined" as "nothing left to do".
 */
export async function recoverEvidencePublications(
  input: EvidenceRecoveryInput,
  persistence: EvidencePublicationPersistence,
): Promise<EvidenceRecoveryResult> {
  if (!input || typeof input !== 'object') return { ok: false, error: 'invalid_input' };
  const { nousRoot, projectId, projectSlug } = input;
  if (typeof nousRoot !== 'string' || !nousRoot) return { ok: false, error: 'invalid_nous_root' };
  if (typeof projectId !== 'string' || !projectId) return { ok: false, error: 'invalid_project_id' };
  if (typeof projectSlug !== 'string' || !SLUG_RE.test(projectSlug)) {
    return { ok: false, error: 'invalid_project_slug' };
  }
  const maxBatch = Number.isSafeInteger(input.maxBatch) && (input.maxBatch as number) > 0
    ? Math.min(input.maxBatch as number, EVIDENCE_RECOVERY_MAX_BATCH)
    : EVIDENCE_RECOVERY_MAX_BATCH;

  const sources = new Map<string, Buffer>();
  for (const body of input.bodies ?? []) {
    if (!body || typeof body.operationId !== 'string' || !Buffer.isBuffer(body.bytes)) continue;
    sources.set(body.operationId, body.bytes);
  }

  let pending: EvidenceReservation[];
  try {
    pending = await persistence.listUnfinalized(projectId);
  } catch {
    return { ok: false, error: 'recovery_list_failed' };
  }

  // Project isolation is enforced here as well as in the adapter: a listing
  // that returned a foreign row must not be able to finalize it.
  const mine = pending.filter(
    (r): r is Extract<EvidenceReservation, { ok: true }> =>
      r.ok === true && r.projectId === projectId && DIGEST_RE.test(r.digest),
  );

  const batch = mine.slice(0, maxBatch);
  const remaining = mine.length - batch.length;
  let finalized = 0;
  let quarantined = 0;

  for (const reservation of batch) {
    const absolute = evidenceBodyAbsolutePath(nousRoot, projectSlug, reservation.digest);
    const state = inspectDestination(nousRoot, absolute, reservation.digest);

    if (state.state === 'symlink_or_reparse' || state.state === 'occupied_by_unknown') {
      // Unknown content is never overwritten and never finalized. The record of
      // the conflict is a bounded marker; the foreign bytes stay where they are.
      quarantineMarker(nousRoot, projectSlug, reservation);
      quarantined += 1;
      continue;
    }

    if (state.state === 'absent') {
      const callerBytes = sources.get(reservation.operationId);
      // A caller-provided source must prove it is exactly the reserved content.
      // When no caller body survived the crash, a durable verified digest stage
      // is the only acceptable source; recovery never invents or substitutes.
      if (callerBytes && (sha256(callerBytes) !== reservation.digest || callerBytes.byteLength !== reservation.sizeBytes)) {
        quarantineMarker(nousRoot, projectSlug, reservation);
        quarantined += 1;
        continue;
      }
      const source = callerBytes
        ? stageBytes(nousRoot, projectSlug, reservation.digest, callerBytes)
        : inspectEvidenceSourceStage(
          nousRoot,
          projectSlug,
          reservation.digest,
          reservation.sizeBytes,
        ).state === 'verified'
          ? evidenceSourceStagePath(nousRoot, projectSlug, reservation.digest)
          : null;
      if (source === null || !publishStaged(
        nousRoot,
        projectSlug,
        source,
        absolute,
        reservation.digest,
        reservation.sizeBytes,
      )) {
        discardStage(source);
        quarantineMarker(nousRoot, projectSlug, reservation);
        quarantined += 1;
        continue;
      }
    }

    try {
      const result = await persistence.finalize({
        reservationId: reservation.reservationId,
        digest: reservation.digest,
        sizeBytes: reservation.sizeBytes,
      });
      if (result.ok === true) finalized += 1;
    } catch {
      // Left unfinalized on purpose: the next pass retries. Bytes are already
      // correct on disk, so retrying is free and idempotent.
    }
  }

  return {
    ok: true,
    contract: EVIDENCE_PUBLICATION_CONTRACT,
    finalized,
    quarantined,
    remaining,
  };
}

/**
 * Bounded quarantine marker: identities, digest, and size only.
 *
 * Deliberately never copies the conflicting bytes. Prohibited/unknown material
 * is destroyed or left in place rather than duplicated into a second store, so
 * quarantine cannot become an unbounded shadow copy of evidence.
 */
function quarantineMarker(
  nousRoot: string,
  projectSlug: string,
  reservation: Extract<EvidenceReservation, { ok: true }>,
): void {
  try {
    const dir = quarantineDir(nousRoot, projectSlug);
    if (pathHasReparsePoint(nousRoot, dir)) return;
    mkdirSync(dir, { recursive: true });
    const marker = join(dir, `${reservation.reservationId}.json`);
    if (existsSync(marker)) return;
    const fd = openSync(marker, 'wx');
    try {
      writeSync(fd, JSON.stringify({
        contract: EVIDENCE_PUBLICATION_CONTRACT,
        reservationId: reservation.reservationId,
        projectId: reservation.projectId,
        operationId: reservation.operationId,
        digest: reservation.digest,
        sizeBytes: reservation.sizeBytes,
        reason: 'destination_unverifiable',
      }) + '\n');
    } finally {
      closeSync(fd);
    }
  } catch {
    // Quarantine is a review aid, not authority; failing to write one never
    // promotes an unverified body.
  }
}

/**
 * SCHEMA CEILING — closed for this module's own state machine.
 *
 * The two gaps that previously kept this module off a live lane are closed by
 * `2026-09-02_knowledge_job_persistence.sql` section 3 and bound by
 * `publication-persistence.ts`:
 *
 *   - `evidence_publication_reservations.state` expresses reserved (admitted,
 *     NOT available) distinctly from finalized (available), which
 *     `artifact_registry.lifecycle_state` could not — reusing `generated` would
 *     have made a reserved row indistinguishable from a normal generated
 *     artifact, letting a reader treat unfinalized bytes as evidence.
 *   - `uq_evidence_publication_op (project_id, operation_id)` is the
 *     crash-atomic idempotency anchor `reserve` lacked; idempotency no longer
 *     rests on this module's read-then-reserve alone.
 *
 * This module is unchanged by that: it still opens no connection and still
 * takes reserve/finalize/read as injected callbacks, so it is proven both
 * against fakes here and against real PostgreSQL through `publication-worker
 * .ts`. Whoever supplies the callbacks remains the authority.
 *
 * REMAINING CEILING. `evidence_bindings.lifecycle_state` is still
 * `current | superseded` only, so a BINDING cannot be held pending finalize.
 * A finalized reservation therefore proves the body is available; it does not
 * by itself bind that body to a claim. Binding admission stays the promoter's
 * separate transaction, and this lane must not be read as having performed it.
 */
