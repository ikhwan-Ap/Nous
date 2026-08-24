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

import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { findForbiddenPayloadKey } from '../lifecycle/contracts.js';
import { MAX_DURABLE_BODY_BYTES } from './ingestion-admission.js';

export const EVIDENCE_PUBLICATION_CONTRACT = 'evidence_publication/v1' as const;

/** Bodies stay bounded on the same ceiling the admission grader uses. */
export const MAX_EVIDENCE_BODY_BYTES = MAX_DURABLE_BODY_BYTES;

/** Default per-pass recovery cap; recovery reports what it did not reach. */
export const EVIDENCE_RECOVERY_MAX_BATCH = 50;

/** The lane owns exactly this staging subdirectory and nothing above it. */
export const EVIDENCE_STAGING_SEGMENT = 'evidence-publication' as const;

/** Quarantine for bodies that fail revalidation; bounded and reviewable. */
export const EVIDENCE_QUARANTINE_SEGMENT = 'evidence-publication' as const;

const DIGEST_RE = /^[0-9a-f]{64}$/;
/** Same slug law as project-ensure; re-stated as a predicate so a bad slug
 *  fails closed here instead of throwing out of a filesystem helper. */
const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;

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
 * The server-owned destination. A two-character fanout keeps any single
 * directory bounded as a project accumulates bodies, and the whole path is a
 * pure function of (slug, digest) — which is precisely what lets a crashed run
 * recompute the identical destination instead of remembering it.
 */
export function evidenceBodyRelativePath(projectSlug: string, digest: string): string {
  return `projects/${projectSlug}/runtime/evidence/${digest.slice(0, 2)}/${digest}.bin`;
}

export function evidenceBodyAbsolutePath(nousRoot: string, projectSlug: string, digest: string): string {
  return resolve(
    nousRoot,
    'projects',
    projectSlug,
    'runtime',
    'evidence',
    digest.slice(0, 2),
    `${digest}.bin`,
  );
}

function stagingDir(nousRoot: string, projectSlug: string): string {
  return resolve(nousRoot, 'projects', projectSlug, 'runtime', 'staging', EVIDENCE_STAGING_SEGMENT);
}

function quarantineDir(nousRoot: string, projectSlug: string): string {
  return resolve(
    nousRoot, 'projects', projectSlug, 'runtime', 'quarantine', EVIDENCE_QUARANTINE_SEGMENT,
  );
}

const fail = (error: string, destroyed?: boolean): EvidencePublicationResult =>
  destroyed === undefined ? { ok: false, error } : { ok: false, error, destroyed };

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Walk every path segment from `nousRoot` down to `target` and refuse if ANY of
 * them is a symlink or reparse point.
 *
 * Checking only the leaf is the classic hole: a junction at `…/runtime/evidence`
 * redirects every child write outside the project while each individual child
 * lstat looks perfectly ordinary. Windows junctions surface as symlinks to
 * `lstat`, so `isSymbolicLink()` covers both cases. Missing segments are fine —
 * they are what we are about to create.
 */
function pathHasReparsePoint(nousRoot: string, target: string): boolean {
  const root = resolve(nousRoot);
  const full = resolve(target);
  let current = root;
  const rest = full.slice(root.length).split(/[\\/]/).filter(Boolean);
  for (const segment of rest) {
    current = resolve(current, segment);
    try {
      if (lstatSync(current).isSymbolicLink()) return true;
    } catch {
      // Absent segment: nothing to redirect through.
      return false;
    }
  }
  return false;
}

/**
 * Grade what already sits at the canonical destination.
 *
 * `already_published` is the only outcome that lets a re-run proceed, and it is
 * granted only when the existing file's bytes hash to the expected digest —
 * proof we wrote it, not an assumption from its name. Anything else is unknown
 * content and fails closed.
 */
type DestinationState =
  | { state: 'absent' }
  | { state: 'already_published' }
  | { state: 'symlink_or_reparse' }
  | { state: 'occupied_by_unknown' };

function inspectDestination(nousRoot: string, absolute: string, digest: string): DestinationState {
  if (pathHasReparsePoint(nousRoot, absolute)) return { state: 'symlink_or_reparse' };
  let stat;
  try {
    stat = lstatSync(absolute);
  } catch {
    return { state: 'absent' };
  }
  if (stat.isSymbolicLink()) return { state: 'symlink_or_reparse' };
  if (!stat.isFile()) return { state: 'occupied_by_unknown' };
  // Size is checked first so a hostile huge file is never fully read.
  if (stat.size > MAX_EVIDENCE_BODY_BYTES) return { state: 'occupied_by_unknown' };
  try {
    return sha256(readFileSync(absolute)) === digest
      ? { state: 'already_published' }
      : { state: 'occupied_by_unknown' };
  } catch {
    return { state: 'occupied_by_unknown' };
  }
}

/**
 * Read-only destination grade for one (slug, digest), for callers that must
 * decide what a reservation NEEDS before acting on it.
 *
 * Additive and deliberately read-only: it exposes the same verdict
 * `publishEvidenceBody`/`recoverEvidencePublications` already compute
 * internally, so a composing worker can classify a reservation without
 * re-deriving the reparse-point walk or the digest check — the two places a
 * second implementation would drift.
 *
 * `invalid_identity` is a SEPARATE outcome rather than a new `DestinationState`
 * variant, so the two state machines above keep the exact three-way union they
 * were proven against. Malformed identity fails closed here: it is never
 * publishable and never verified.
 */
export type EvidenceDestinationGrade = DestinationState['state'] | 'invalid_identity';

export function classifyEvidenceDestination(
  nousRoot: string,
  projectSlug: string,
  digest: string,
): EvidenceDestinationGrade {
  if (typeof nousRoot !== 'string' || !nousRoot) return 'invalid_identity';
  if (typeof projectSlug !== 'string' || !SLUG_RE.test(projectSlug)) return 'invalid_identity';
  if (typeof digest !== 'string' || !DIGEST_RE.test(digest)) return 'invalid_identity';
  return inspectDestination(
    nousRoot,
    evidenceBodyAbsolutePath(nousRoot, projectSlug, digest),
    digest,
  ).state;
}

/**
 * Prepare: stage the bytes inside the lane's own directory.
 *
 * `openSync(..., 'wx')` refuses an existing file, so two concurrent runs cannot
 * share a stage. The name carries pid + digest + a counter, keeping the stage
 * bounded per run and trivially attributable during cleanup.
 */
let stageCounter = 0;
function stageBytes(nousRoot: string, projectSlug: string, digest: string, bytes: Buffer): string | null {
  const dir = stagingDir(nousRoot, projectSlug);
  if (pathHasReparsePoint(nousRoot, dir)) return null;
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    return null;
  }
  stageCounter += 1;
  const staged = join(dir, `${digest}.${process.pid}.${stageCounter}.tmp`);
  let fd: number;
  try {
    fd = openSync(staged, 'wx');
  } catch {
    return null;
  }
  try {
    writeSync(fd, bytes);
    return staged;
  } catch {
    try { rmSync(staged, { force: true }); } catch { /* best effort */ }
    return null;
  } finally {
    try { closeSync(fd); } catch { /* already closed */ }
  }
}

function discardStage(staged: string | null): void {
  if (!staged) return;
  try { rmSync(staged, { force: true }); } catch { /* best effort */ }
}

/**
 * Publish: atomic same-filesystem rename of the staged file onto the canonical
 * destination.
 *
 * The destination directory is created first so the rename itself is the only
 * step that can be observed half-done — and rename is atomic, so it cannot be.
 * A concurrent publisher that wins the race leaves a byte-identical file (same
 * digest, content-addressed), so losing the race is not an error: the
 * post-rename re-inspection confirms the expected digest is present either way.
 */
function publishStaged(nousRoot: string, staged: string, absolute: string, digest: string): boolean {
  try {
    mkdirSync(dirname(absolute), { recursive: true });
  } catch {
    return false;
  }
  if (pathHasReparsePoint(nousRoot, absolute)) return false;
  try {
    renameSync(staged, absolute);
    return true;
  } catch {
    // A rival publisher may have landed the identical body first.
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
    if (!publishStaged(nousRoot, staged, absolute, digest)) {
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
      const bytes = sources.get(reservation.operationId);
      // Bytes must prove they are the reserved bytes before they may be published.
      if (!bytes || sha256(bytes) !== reservation.digest || bytes.byteLength !== reservation.sizeBytes) {
        quarantineMarker(nousRoot, projectSlug, reservation);
        quarantined += 1;
        continue;
      }
      const staged = stageBytes(nousRoot, projectSlug, reservation.digest, bytes);
      if (staged === null || !publishStaged(nousRoot, staged, absolute, reservation.digest)) {
        discardStage(staged);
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
 * Reclaim orphaned stage files older than `olderThanMs`.
 *
 * Only files this lane's own naming scheme produced, inside the lane's own
 * directory, are eligible — anything unrecognized is preserved, matching the
 * "workers do not clean unknown content" rule. Returns the count removed.
 */
export function reclaimEvidenceStage(
  nousRoot: string,
  projectSlug: string,
  olderThanMs: number,
  nowMs: number = Date.now(),
): number {
  if (typeof projectSlug !== 'string' || !SLUG_RE.test(projectSlug)) return 0;
  const dir = stagingDir(nousRoot, projectSlug);
  if (pathHasReparsePoint(nousRoot, dir)) return 0;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of entries) {
    if (!/^[0-9a-f]{64}\.\d+\.\d+\.tmp$/.test(name)) continue;
    const full = join(dir, name);
    try {
      const stat = lstatSync(full);
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      if (nowMs - stat.mtimeMs < olderThanMs) continue;
      rmSync(full, { force: true });
      removed += 1;
    } catch {
      /* leave anything we cannot prove */
    }
  }
  return removed;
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
