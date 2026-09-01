/**
 * W — the live evidence publication/recovery worker.
 *
 * This module is a COMPOSITION and deliberately nothing more. Two proven halves
 * existed and could not previously meet:
 *
 *   `evidence-publication.ts`     the filesystem prepare -> admit -> publish ->
 *                                 finalize state machine, proven against an
 *                                 in-memory fake because no schema could
 *                                 express "admitted but not yet available".
 *   `publication-persistence.ts`  the `evidence_publication_reservations`
 *                                 adapter, proven against real PostgreSQL but
 *                                 driven by hand-written calls with no bytes.
 *
 * Everything correctness-bearing already lives in those two files. This one
 * opens the connection, supplies the adapter as the injected persistence, and
 * bounds the pass. It re-implements no crash window, no digest check, no
 * containment rule, and no SQL — a second implementation of any of those is
 * exactly where the composed lane would drift from its own proofs.
 *
 * TWO LANES, ONE STATE MACHINE. The registry names `evidence_publication` and
 * `evidence_recovery` separately because they answer different questions:
 *
 *   evidence_publication  forward completion. Finalizes reservations whose
 *                         bytes are ALREADY verified at the destination — the
 *                         crash-after-publish window. It never republishes and
 *                         never quarantines: a body it cannot verify is left
 *                         exactly as it found it, for the recovery lane to
 *                         grade. A forward lane that quarantined would make
 *                         routine scheduling destructive.
 *   evidence_recovery     the grading pass. Republishes from source bytes when
 *                         the destination is absent, quarantines when it holds
 *                         unknown content or a reparse point, and finalizes
 *                         only what it can prove. It is the only lane that
 *                         writes a quarantine marker.
 *
 * Running publication first and recovery second is therefore safe in either
 * order, and the split means the routinely-scheduled lane cannot mark anything
 * poison on its own.
 *
 * AUTHORITY. The promoter owns admission. This worker calls `reserve` and
 * `finalize` through the adapter's short idempotent transactions and holds no
 * other authority: it grants no binding, promotes no artifact, and writes to no
 * table but `evidence_publication_reservations`.
 *
 * NO CALLER DESTINATIONS. Every destination is derived from nousRoot + the
 * validated slug + the digest. `publishEvidenceBody` actively REJECTS a caller
 * that supplies one, and this worker never forwards such a field.
 *
 * NO RAW BODY IN POSTGRESQL. Bytes exist only in the caller's buffer, the
 * lane's own staging file, and the canonical destination. The durable row
 * carries the digest and byte size and nothing else — not the body, not the
 * path, not the filename.
 */

import { withNousEventClient } from '../events/store.js';
import { resolveProjectUuid as resolveSharedProjectUuid } from '../lifecycle/project-identity.js';
import { listUnfinalizedPage, listUnfinalizedStrict } from './publication-persistence.js';
import {
  EVIDENCE_RECOVERY_MAX_BATCH,
  classifyEvidenceDestination,
  inspectEvidenceSourceStage,
  publishEvidenceBody,
  recoverEvidencePublications,
  reclaimEvidenceStage,
  type EvidencePublicationPersistence,
  type EvidencePublicationResult,
  type EvidenceReservation,
} from './evidence-publication.js';
import { createEvidencePublicationPersistence } from './publication-persistence.js';

export const EVIDENCE_PUBLICATION_WORKER_CONTRACT = 'evidence_publication_worker/v1' as const;

/** Bounded bodies per publication pass; the backlog drains across passes. */
export const EVIDENCE_PUBLICATION_MAX_BATCH = 50;

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * Resolve the caller's project identity to the `projects.id` UUID this table is
 * actually keyed by.
 *
 * THE IDENTITY SPLIT IS NOT COSMETIC. `evidence_publication_reservations
 * .project_id` is `UUID REFERENCES projects(id)`, but the lifecycle worker's
 * project key is TEXT — for every non-graphify lane it is the registered SLUG.
 * Passing that slug through reaches PostgreSQL as
 * `invalid input syntax for type uuid`, and because `listUnfinalized` must
 * return a bare array it converts that error into `[]`. The lane then reports a
 * clean, drained, zero-work pass while a real backlog sits untouched. A silent
 * false-idle is strictly worse than a loud failure, which is why this resolves
 * BEFORE any persistence is constructed and fails closed when it cannot.
 *
 * `projects.slug` is UNIQUE and is the registration authority, so a row there
 * is durable proof the slug is a real project rather than caller-supplied text.
 * This mirrors `resolveExistingProjectId` in artifact-lifecycle: look the slug
 * up, never create it. A publication lane must not be able to bring a project
 * into existence as a side effect of trying to publish into it.
 *
 * A caller that already holds the UUID is passed through unchanged, so both the
 * direct API (which knows the UUID) and the CLI lane (which knows the slug)
 * reach the same key.
 */
async function resolveProjectUuid(
  client: EvidenceWorkerClient,
  projectId: string,
  projectSlug: string,
): Promise<string | null> {
  // Delegates to the shared resolver (task 557) rather than re-issuing the
  // lookup: seventeen call sites across the tree had grown their own copy of
  // `SELECT id FROM projects WHERE slug = $1`, each with its own failure
  // handling, and that divergence is what let the same false-idle bug be
  // diagnosed twice in two modules. Shape-checking, read-only behaviour, and
  // fail-closed semantics now live in one tested place.
  //
  // The two-candidate loop stays here because it is this lane's own calling
  // convention, not a property of resolution: the CLI passes the slug in the
  // `projectId` position, so that value is tried first and the explicit slug
  // second. `resolveProjectUuid` refuses malformed input without querying, so
  // an unusable first candidate costs nothing.
  for (const candidate of [projectId, projectSlug]) {
    const resolved = await resolveSharedProjectUuid(candidate, client);
    if (resolved) return resolved;
  }
  return null;
}

/** Structural seam: a pool, a transaction client, or a test double. */
export type EvidenceWorkerClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

/**
 * `crashAfter` exists for acceptance only, and is deliberately a first-class
 * typed option rather than a mock or a monkey-patch.
 *
 * A crash window can only be proven by REALLY stopping between two REAL steps.
 * Faking it — stubbing finalize, or asserting on call order against a double —
 * would prove the fake's behaviour, not the database's and the filesystem's.
 * The two values are exactly the two windows the state machine documents:
 *
 *   'admit'    stop after the reservation commits, before any rename. Durable
 *              state says reserved; no bytes exist.
 *   'publish'  stop after the atomic rename, before finalize. Bytes exist and
 *              are correct; durable state still says reserved, so a reader must
 *              treat them as absent.
 *
 * It cannot manufacture an unsafe state: both stop points are states an actual
 * crash produces, and neither skips a check.
 */
export type EvidenceCrashPoint = 'admit' | 'publish';

export type EvidenceWorkerOpts = {
  databaseUrl?: string;
  client?: EvidenceWorkerClient;
  crashAfter?: EvidenceCrashPoint;
};

export type EvidencePublicationBatchInput = {
  nousRoot: string;
  projectId: string;
  projectSlug: string;
  bodies: Array<{
    operationId: string;
    bytes: Buffer;
    declaredClass?: string;
    metadata?: Record<string, unknown>;
  }>;
  limit?: number;
};

export type EvidencePublicationBatchResult =
  | {
      ok: true;
      contract: typeof EVIDENCE_PUBLICATION_WORKER_CONTRACT;
      published: number;
      failed: number;
      /** Bodies this bounded pass did not reach. */
      remaining: number;
      results: EvidencePublicationResult[];
    }
  | { ok: false; error: string };

function invalidIdentity(input: {
  nousRoot?: unknown;
  projectId?: unknown;
  projectSlug?: unknown;
}): boolean {
  return typeof input?.nousRoot !== 'string' || !input.nousRoot
    || typeof input.projectId !== 'string' || !ID_RE.test(input.projectId)
    || typeof input.projectSlug !== 'string' || !SLUG_RE.test(input.projectSlug);
}

function boundedLimit(limit: unknown, ceiling: number): number {
  return Number.isSafeInteger(limit) && (limit as number) > 0
    ? Math.min(limit as number, ceiling)
    : ceiling;
}

/**
 * Bind the injected persistence contract to a live client, optionally stopping
 * at a crash window.
 *
 * The crash wrapper wraps the REAL adapter rather than replacing it: reserve
 * still commits a real row, publish still renames a real file. Only the step
 * AFTER the named window is withheld, which is precisely what a crash does.
 */
function livePersistence(
  client: EvidenceWorkerClient,
  crashAfter?: EvidenceCrashPoint,
): EvidencePublicationPersistence {
  const real = createEvidencePublicationPersistence(client);
  if (!crashAfter) return real;
  return {
    ...real,
    reserve: async (input) => {
      const reserved = await real.reserve(input);
      // The reservation is committed either way; 'admit' only withholds the
      // caller's ability to proceed to the rename.
      if (crashAfter === 'admit' && reserved.ok === true) {
        return { ok: false, error: 'crash_after_admit' };
      }
      return reserved;
    },
    finalize: async (input) => {
      if (crashAfter === 'publish') return { ok: false, error: 'crash_after_publish' };
      return real.finalize(input);
    },
  };
}

/**
 * Publish a bounded batch of bodies through the full live state machine.
 *
 * Each body is one independent publication: a failure is recorded and the pass
 * continues, because one unpublishable body must not strand the rest. The whole
 * batch shares a single connection — the adapter's per-call transactions are
 * already short and idempotent, so a batch-wide transaction would only widen
 * the window in which a crash strands work.
 */
export async function publishEvidenceBatch(
  input: EvidencePublicationBatchInput,
  opts: EvidenceWorkerOpts = {},
): Promise<EvidencePublicationBatchResult> {
  if (!input || typeof input !== 'object' || invalidIdentity(input)) {
    return { ok: false, error: 'invalid_worker_input' };
  }
  const all = Array.isArray(input.bodies) ? input.bodies : [];
  const limit = boundedLimit(input.limit, EVIDENCE_PUBLICATION_MAX_BATCH);
  const batch = all.slice(0, limit);

  const outcome = await withNousEventClient(async (client) => {
    const resolvedProjectId = await resolveProjectUuid(
      client as EvidenceWorkerClient, input.projectId, input.projectSlug,
    );
    // An unregistered project is refused rather than published into: reserve
    // would fail the foreign key anyway, and doing it here keeps the reason
    // legible instead of surfacing as a generic reserve failure per body.
    if (resolvedProjectId === null) throw new Error('project_not_registered');
    const persistence = livePersistence(client as EvidenceWorkerClient, opts.crashAfter);
    const results: EvidencePublicationResult[] = [];
    for (const body of batch) {
      if (!body || typeof body.operationId !== 'string' || !Buffer.isBuffer(body.bytes)) {
        results.push({ ok: false, error: 'invalid_body' });
        continue;
      }
      results.push(await publishEvidenceBody({
        nousRoot: input.nousRoot,
        projectId: resolvedProjectId,
        projectSlug: input.projectSlug,
        operationId: body.operationId,
        bytes: body.bytes,
        ...(body.declaredClass === undefined ? {} : { declaredClass: body.declaredClass }),
        ...(body.metadata === undefined ? {} : { metadata: body.metadata }),
      }, persistence));
    }
    return results;
  }, opts.databaseUrl ?? '', opts.client as never);

  if (!outcome.ok) {
    // The driver error is not propagated: it may carry a connection string or
    // host detail, and this lane must not become a raw sink. `project_not_
    // registered` is our own bounded string and is safe to keep, so an
    // unresolvable identity is distinguishable from a transport failure.
    return {
      ok: false,
      error: outcome.error === 'no_database_url'
        ? 'no_database_url'
        : outcome.error === 'project_not_registered'
          ? 'project_not_registered'
          : 'publication_failed',
    };
  }
  const results = outcome.value;
  return {
    ok: true,
    contract: EVIDENCE_PUBLICATION_WORKER_CONTRACT,
    published: results.filter((result) => result.ok === true).length,
    failed: results.filter((result) => result.ok !== true).length,
    remaining: all.length - batch.length,
    results,
  };
}

export type EvidenceLaneInput = {
  nousRoot: string;
  /**
   * The `projects.id` UUID, or a registered slug that resolves to one. The
   * lifecycle worker's project key is TEXT and is the slug for this lane, while
   * the reservations table is keyed by UUID, so the two are reconciled by
   * `resolveProjectUuid` before any persistence is built.
   */
  projectId: string;
  projectSlug: string;
  /** Source bytes for reservations whose publish never landed, by operation. */
  bodies?: Array<{ operationId: string; bytes: Buffer }>;
  limit?: number;
};

export type EvidenceLaneResult =
  | {
      ok: true;
      contract: typeof EVIDENCE_PUBLICATION_WORKER_CONTRACT;
      lane: 'evidence_publication' | 'evidence_recovery';
      /** Reservations this pass made available. */
      finalized: number;
      /** Reservations quarantined; the recovery lane only. */
      quarantined: number;
      /**
       * Reservations left untouched for a later pass — not an error and NOT a
       * quarantine. Reported so "0 quarantined" can never be read as "nothing
       * left to do".
       */
      deferred: number;
      /** Unfinalized reservations this bounded pass did not reach. */
      remaining: number;
      /**
       * Orphaned stage files reclaimed. Always 0 for the forward lane, which
       * does not clean.
       */
      stageReclaimed: number;
    }
  | { ok: false; error: string };

/**
 * Age after which a staged file is certainly an orphan.
 *
 * Generous on purpose: a stage younger than this may belong to a live run, and
 * deleting it would make a healthy publication fail. Reclaiming late costs a
 * bounded amount of disk; reclaiming early costs correctness.
 */
export const EVIDENCE_STAGE_ORPHAN_MS = 24 * 60 * 60 * 1000;

/**
 * `evidence_publication` — the forward-completion lane.
 *
 * Finalizes exactly those reservations whose bytes are already verified at the
 * derived destination, and touches nothing else. Anything absent, occupied by
 * unknown content, or behind a reparse point is DEFERRED, not quarantined: this
 * lane is the routinely scheduled one, and a routine pass must never be the
 * thing that marks a body poison.
 *
 * Verification is `classifyEvidenceDestination`, the same read the state
 * machine performs internally, so the two cannot disagree about what "already
 * published" means.
 */
export async function runEvidencePublicationOnce(
  input: EvidenceLaneInput,
  opts: EvidenceWorkerOpts = {},
): Promise<EvidenceLaneResult> {
  if (!input || typeof input !== 'object' || invalidIdentity(input)) {
    return { ok: false, error: 'invalid_worker_input' };
  }
  const limit = boundedLimit(input.limit, EVIDENCE_RECOVERY_MAX_BATCH);

  const outcome = await withNousEventClient(async (client) => {
    const resolvedProjectId = await resolveProjectUuid(
      client as EvidenceWorkerClient, input.projectId, input.projectSlug,
    );
    if (resolvedProjectId === null) throw new Error('project_not_registered');
    const persistence = createEvidencePublicationPersistence(client as EvidenceWorkerClient);
    // STRICT listing: a lane that reports health must be able to tell "no
    // pending work" from "the query never ran". The best-effort method would
    // turn the latter into a clean green pass over an untouched backlog.
    const pending = await listUnfinalizedStrict(client as EvidenceWorkerClient, resolvedProjectId);
    // Project isolation is enforced here as well as in the adapter: a listing
    // that returned a foreign row must not be able to finalize it.
    const mine = pending.filter(
      (reservation): reservation is Extract<EvidenceReservation, { ok: true }> =>
        reservation.ok === true && reservation.projectId === resolvedProjectId,
    );
    const batch = mine.slice(0, limit);
    let finalized = 0;
    let deferred = 0;
    for (const reservation of batch) {
      const state = classifyEvidenceDestination(input.nousRoot, input.projectSlug, reservation.digest);
      if (state !== 'already_published') {
        deferred += 1;
        continue;
      }
      const result = await persistence.finalize({
        reservationId: reservation.reservationId,
        digest: reservation.digest,
        sizeBytes: reservation.sizeBytes,
      });
      // A finalize that did not commit is left for the next pass. The bytes are
      // already correct on disk, so retrying is free and idempotent.
      if (result.ok === true) finalized += 1;
      else deferred += 1;
    }
    return { finalized, deferred, remaining: mine.length - batch.length };
  }, opts.databaseUrl ?? '', opts.client as never);

  if (!outcome.ok) {
    return {
      ok: false,
      error: outcome.error === 'no_database_url'
        ? 'no_database_url'
        : outcome.error === 'project_not_registered'
          ? 'project_not_registered'
          : 'publication_failed',
    };
  }
  return {
    ok: true,
    contract: EVIDENCE_PUBLICATION_WORKER_CONTRACT,
    lane: 'evidence_publication',
    finalized: outcome.value.finalized,
    quarantined: 0,
    deferred: outcome.value.deferred,
    remaining: outcome.value.remaining,
    // The forward lane never cleans: it does not stage, so it has no orphans
    // of its own, and deleting another lane's in-flight stage would break a
    // healthy publication.
    stageReclaimed: 0,
  };
}

/**
 * `evidence_recovery` — the grading pass.
 *
 * The publication DECISION is delegated entirely to
 * `recoverEvidencePublications`, which already resolves both post-admit crash
 * windows and is proven against every one of them. This function supplies the
 * live persistence and the bound, and decides only WHICH reservations are
 * actionable at all.
 *
 * WHY THE LIST IS FILTERED, and why that is not a second implementation of the
 * recovery rules.
 *
 * The core treats "destination absent, and no source bytes for this operation"
 * as quarantine. For its own callers that is exactly right: a caller that
 * passed `bodies` and omitted one is a caller whose bytes are missing, which is
 * a real fault worth marking.
 *
 * But the SCHEDULED lane holds no bytes at all, by design — source bytes live
 * with the caller that produced them. Handing that pass straight through would
 * quarantine every legitimately in-flight reservation on every run, purely for
 * the crime of being mid-flight. The markers are bounded and durable state is
 * untouched, so nothing would be corrupted; the damage is to meaning. A routine
 * pass would report a growing poison count that says nothing about poison, and
 * this worker maps quarantine to `degraded`, so the lane would look unhealthy
 * forever.
 *
 * So a reservation whose destination is absent AND for which this caller holds
 * no bytes AND whose durable digest-addressed source stage is not verified is
 * withheld from the core and counted as DEFERRED: nobody can act on it yet, and
 * the pass that holds its bytes still can. A verified stage is a local durable
 * source owned by this lane, so it is actionable even after the caller process
 * has crashed. Every other case is passed through untouched — including bytes
 * that are present but WRONG, which the core must still quarantine, because
 * that is a supplied-and-mismatched body rather than an absent one.
 *
 * `remaining` stays the core's number and therefore counts only actionable work
 * this bounded pass did not reach. `deferred` is what is waiting on bytes. Both
 * are reported so `finalized: 0, quarantined: 0` can never be misread as a
 * drained backlog.
 */
export async function runEvidenceRecoveryOnce(
  input: EvidenceLaneInput,
  opts: EvidenceWorkerOpts = {},
): Promise<EvidenceLaneResult> {
  if (!input || typeof input !== 'object' || invalidIdentity(input)) {
    return { ok: false, error: 'invalid_worker_input' };
  }
  const limit = boundedLimit(input.limit, EVIDENCE_RECOVERY_MAX_BATCH);
  const bodies = (input.bodies ?? []).filter(
    (body) => body && typeof body.operationId === 'string' && Buffer.isBuffer(body.bytes),
  );
  const held = new Set(bodies.map((body) => body.operationId));

  const outcome = await withNousEventClient(async (client) => {
    const resolvedProjectId = await resolveProjectUuid(
      client as EvidenceWorkerClient, input.projectId, input.projectSlug,
    );
    if (resolvedProjectId === null) throw new Error('project_not_registered');
    const real = createEvidencePublicationPersistence(client as EvidenceWorkerClient);
    let deferred = 0;
    // The filter lives in `listUnfinalized` rather than in a pre-pass so the
    // core still sees ONE list and applies its own bound to it — a second
    // bounding pass here could disagree with the core's `remaining`.
    // Digests an unfinalized reservation may still need as its only recovery
    // source. Collected from the SAME listing the recovery decision uses, so
    // reclamation can never protect a different set than recovery relies on.
    //
    // `null` means "no usable facts" and must fail closed. It covers TWO cases
    // that are equally unsafe to treat as knowledge:
    //   * the listing never ran, so nothing is known;
    //   * the listing ran but was TRUNCATED at its cap, so it is a sample. A
    //     reservation past the cap is live and still needs its stage, but is
    //     absent from the page — and absence from a sample is not evidence that
    //     nothing references a digest. Deriving "unreferenced" from a truncated
    //     listing would delete the only source for a still-reserved body.
    let reservedDigests: Set<string> | null = null;
    const persistence: EvidencePublicationPersistence = {
      ...real,
      listUnfinalized: async (projectId) => {
        // Strict here too: the core would read a swallowed driver error as an
        // empty backlog and this lane would report a clean recovery pass.
        const page = await listUnfinalizedPage(client as EvidenceWorkerClient, projectId);
        const pending = page.reservations;
        if (page.complete) {
          const seen = new Set<string>();
          for (const reservation of pending) {
            if (reservation.ok === true && reservation.projectId === projectId) {
              seen.add(reservation.digest);
            }
          }
          reservedDigests = seen;
        } else {
          reservedDigests = null;
        }
        const actionable: EvidenceReservation[] = [];
        for (const reservation of pending) {
          if (reservation.ok !== true || reservation.projectId !== projectId) continue;
          const state = classifyEvidenceDestination(
            input.nousRoot, input.projectSlug, reservation.digest,
          );
          if (state === 'absent' && !held.has(reservation.operationId)) {
            const hasVerifiedDurableStage = inspectEvidenceSourceStage(
              input.nousRoot,
              input.projectSlug,
              reservation.digest,
              reservation.sizeBytes,
            ).state === 'verified';
            if (!hasVerifiedDurableStage) {
              deferred += 1;
              continue;
            }
          }
          actionable.push(reservation);
        }
        return actionable;
      },
    };
    const recovered = await recoverEvidencePublications({
      nousRoot: input.nousRoot,
      projectId: resolvedProjectId,
      projectSlug: input.projectSlug,
      bodies,
      maxBatch: limit,
    }, persistence);
    // Stage reclamation belongs HERE rather than in the payload janitor.
    //
    // The janitor is registry-driven and its containment root is
    // `runtime/evidence/`; this lane's staging directory is
    // `runtime/staging/evidence-publication/`, which is outside that root and
    // has no registry row to drive a scan from. Wiring it into the janitor
    // would mean widening that lane's containment and giving it authority over
    // a directory it does not own — a larger change than the cleanup is worth.
    // Recovery already owns this directory, already runs bounded, and already
    // stages into it, so reclamation is the same lane finishing its own work.
    //
    // It runs AFTER recovery on purpose: recovery stages fresh files, and
    // reclaiming first would only ever look at last pass's leftovers anyway.
    // `reclaimEvidenceStage` removes only files matching this lane's own
    // naming scheme, inside its own directory, older than the ceiling.
    //
    // The reserved-digest set is what makes durable stages reclaimable at all.
    // Recovery just finalized everything it could, so a stage whose digest is
    // no longer in this set belongs to a body that is already available and
    // needs no source. When the listing never ran OR came back truncated,
    // `reservedDigests` stays null and the reclaimer is given no facts at all,
    // which leaves every stage in place.
    const stageReclaimed = reclaimEvidenceStage(
      input.nousRoot,
      input.projectSlug,
      EVIDENCE_STAGE_ORPHAN_MS,
      Date.now(),
      reservedDigests === null ? {} : { protectedDigests: reservedDigests },
    );
    return { deferred, recovered, stageReclaimed: stageReclaimed.removed };
  }, opts.databaseUrl ?? '', opts.client as never);

  if (!outcome.ok) {
    return {
      ok: false,
      error: outcome.error === 'no_database_url'
        ? 'no_database_url'
        : outcome.error === 'project_not_registered'
          ? 'project_not_registered'
          : 'recovery_failed',
    };
  }
  const { deferred, recovered, stageReclaimed } = outcome.value;
  if (recovered.ok !== true) return { ok: false, error: recovered.error };
  return {
    ok: true,
    contract: EVIDENCE_PUBLICATION_WORKER_CONTRACT,
    lane: 'evidence_recovery',
    finalized: recovered.finalized,
    quarantined: recovered.quarantined,
    deferred,
    remaining: recovered.remaining,
    stageReclaimed,
  };
}
