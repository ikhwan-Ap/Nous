/**
 * Artifact lifecycle persistence: promote, expire, register, knowledge bridge.
 */

import { createHash, randomUUID } from 'crypto';
import { isAbsolute, join, relative, resolve } from 'path';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
} from 'fs';
import {
  getPool,
  withClient,
  resolveProjectId,
  computeRetentionUntil,
  type PersistResult,
} from './executor-persistence-internal.js';
import {
  artifactContentIdentityFromDigest,
  hashArtifactBytes,
  verifyArtifactContent,
} from './artifact-content-identity.js';
import { nousBus } from '../events/bus.js';
import { appendNousEvent } from '../events/store.js';
import {
  LIFECYCLE_CONTRACT_VERSION,
  ID_RE,
  validateEventEnvelope,
  type LifecycleEventEnvelope,
} from '../lifecycle/contracts.js';
import type { EventPersistResult } from '../events/types.js';
import { emitKnowledgeEligibleEvent } from '../knowledge/eligible-emit.js';
import { containsBareSecret } from '../security/redaction.js';
import {
  persistRunReceipt,
  assertRunReceiptIdentity,
  computeValidatedInputDigest,
  OperationIdentityConflictError,
  type RunReceiptInput,
} from './artifact-run-receipt.js';
import {
  admitIngestion,
  deriveSanitizerReceipt,
  type IngestionCandidate,
  type SanitizerReceipt,
} from '../evidence/ingestion-admission.js';
import {
  admitEvidence,
  type EvidenceCandidate,
} from '../evidence/evidence-authority.js';

export type ArtifactQueryClient = { query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>; release?(): void };
export type ArtifactPool = { connect(): Promise<ArtifactQueryClient> };

// ── Deterministic artifact identity (idempotent registration) ───

/** Internal signal for "the stable id maps to a different artifact identity". */
class ArtifactIdentityConflictError extends Error {
  constructor() {
    super('artifact_identity_conflict');
    this.name = 'ArtifactIdentityConflictError';
  }
}

type ArtifactIdentityInput = {
  projectSlug: string;
  jobId: string;
  jobType: string;
  artifactType: string;
  path: string;
  digest: string | null;
  role: string;
};

/**
 * Bounded canonical identity key. Length-prefixed parts prevent ambiguity
 * between concatenated segments, and hashing bounds the key length regardless
 * of caller-supplied path/job strings. A null digest is encoded as the
 * literal 'null' so missing files hash deterministically.
 */
function canonicalArtifactIdentityKey(input: ArtifactIdentityInput): string {
  const part = (value: string): string => `${value.length}:${value}`;
  return [
    part(input.projectSlug),
    part(input.jobId),
    part(input.jobType),
    part(input.artifactType),
    part(input.role),
    part(input.path),
    part(input.digest ?? 'null'),
  ].join('|');
}

/** Stable artifact registry id derived solely from bounded canonical inputs. */
function artifactIdentityId(input: ArtifactIdentityInput): string {
  const key = canonicalArtifactIdentityKey(input);
  return `art_${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
}

/** Stable generated-event id derived from the artifact id (not randomness). */
function generatedEventId(artifactId: string): string {
  return `artevt_${createHash('sha256').update(`generated:${artifactId}`).digest('hex').slice(0, 32)}`;
}

/**
 * Public return boundary is deliberately bounded: raw driver errors may embed
 * connection strings, filesystem paths, or tokens. Callers only ever receive
 * stable codes.
 */
function boundedRegistrationError(error: unknown): string {
  if (error instanceof ArtifactIdentityConflictError) return 'artifact_identity_conflict';
  return 'artifact_registration_failed';
}

/**
 * Verify an existing row with our stable id actually carries the identity we
 * derived it from. Exact retries pass through; a tampered/conflicting row is
 * surfaced instead of being silently overwritten.
 */
async function assertArtifactIdentityUnchanged(
  client: any,
  artifactId: string,
  identity: ArtifactIdentityInput,
): Promise<void> {
  const found = await client.query(
    `SELECT project_slug, job_id, job_type, artifact_type, path, digest
       FROM artifact_registry WHERE id = $1`,
    [artifactId],
  );
  const row = found.rows[0];
  if (!row) return; // Nothing persisted under this id — treat as no-op.
  if (
    row.project_slug !== identity.projectSlug ||
    row.job_id !== identity.jobId ||
    row.job_type !== identity.jobType ||
    row.artifact_type !== identity.artifactType ||
    row.path !== identity.path ||
    (row.digest ?? null) !== (identity.digest ?? null)
  ) {
    throw new ArtifactIdentityConflictError();
  }
}

/** Count of newly inserted rows, tolerant of both pg (rowCount) and fake clients (rows). */
function insertedCountOf(result: any): number {
  return Number(result?.rowCount ?? result?.rows?.length ?? 0);
}

function readRawArtifactBytes(filePath: string): Buffer | null {
  try {
    if (!existsSync(filePath)) return null;
    return readFileSync(filePath);
  } catch {
    return null;
  }
}

async function persistArtifactContentIdentity(
  client: ArtifactQueryClient,
  projectId: string,
  digest: string,
  sizeBytes: number,
): Promise<string> {
  const identity = artifactContentIdentityFromDigest(projectId, digest, sizeBytes);
  // Serialize same digest admissions before mismatch SELECT under READ COMMITTED.
  await client.query(
    'SELECT pg_advisory_xact_lock(hashtext($1))',
    [`nous:artifact-content-identity:v1:${projectId}:${identity.algorithm}:${identity.algorithmVersion}:${identity.digest}`],
  );
  const existing = await client.query(
    `SELECT id, digest_algorithm, digest_algorithm_version, digest, size_bytes
       FROM artifact_content_identity
      WHERE project_id = $1
        AND digest_algorithm = $2
        AND digest_algorithm_version = $3
        AND digest = $4`,
    [projectId, identity.algorithm, identity.algorithmVersion, identity.digest],
  );
  if (existing.rows.length > 0) {
    const match = existing.rows.find((row: any) => Number(row.size_bytes) === sizeBytes);
    if (!match || existing.rows.some((row: any) => Number(row.size_bytes) !== sizeBytes)) {
      throw new ArtifactIdentityConflictError();
    }
    return String(match.id);
  }
  await client.query(
    `INSERT INTO artifact_content_identity (
       id, project_id, digest_algorithm, digest_algorithm_version, digest, size_bytes
     ) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (project_id, digest_algorithm, digest_algorithm_version, digest, size_bytes) DO NOTHING
     RETURNING id`,
    [identity.id, projectId, identity.algorithm, identity.algorithmVersion, identity.digest, identity.sizeBytes],
  );
  const found = await client.query(
    `SELECT id, digest_algorithm, digest_algorithm_version, digest, size_bytes
       FROM artifact_content_identity
      WHERE project_id = $1
        AND digest_algorithm = $2
        AND digest_algorithm_version = $3
        AND digest = $4
        AND size_bytes = $5`,
    [projectId, identity.algorithm, identity.algorithmVersion, identity.digest, identity.sizeBytes],
  );
  const row = found.rows[0];
  if (
    !row
    || row.digest_algorithm !== identity.algorithm
    || row.digest_algorithm_version !== identity.algorithmVersion
    || row.digest !== identity.digest
    || Number(row.size_bytes) !== sizeBytes
  ) throw new ArtifactIdentityConflictError();
  return String(row.id);
}

// ── Plan lifecycle ──────────────────────────────────────────────

function planMovementPaths(
  nousRoot: string,
  projectSlug: string,
  planPath: string,
): { source: string; destination: string } | null {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(projectSlug)) return null;
  const plansRoot = resolve(
    nousRoot,
    'projects',
    projectSlug,
    'nous-workspace',
    'plans',
  );
  const source = isAbsolute(planPath)
    ? resolve(planPath)
    : resolve(nousRoot, planPath);
  const rel = relative(plansRoot, source);
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.includes('/') || rel.includes('\\')) {
    return null;
  }
  return {
    source,
    destination: resolve(
      nousRoot,
      'projects',
      projectSlug,
      'nous-workspace',
      'achieved',
      rel,
    ),
  };
}

export function movePlanToAchieved(
  nousRoot: string,
  projectSlug: string,
  planPath: string,
):
  | { ok: true; status: 'moved' | 'already_moved'; destination: string }
  | { ok: false; error: string } {
  const paths = planMovementPaths(nousRoot, projectSlug, planPath);
  if (!paths) return { ok: false, error: 'plan_path_outside_active_workspace' };
  if (!existsSync(paths.source)) {
    return existsSync(paths.destination)
      ? { ok: true, status: 'already_moved', destination: paths.destination }
      : { ok: false, error: 'active_plan_missing' };
  }
  if (existsSync(paths.destination)) {
    try {
      if (readFileSync(paths.source).equals(readFileSync(paths.destination))) {
        unlinkSync(paths.source);
        return { ok: true, status: 'already_moved', destination: paths.destination };
      }
    } catch {
      return { ok: false, error: 'achievement_destination_unreadable' };
    }
    return { ok: false, error: 'achievement_destination_conflict' };
  }
  mkdirSync(resolve(paths.destination, '..'), { recursive: true });
  try {
    renameSync(paths.source, paths.destination);
    return { ok: true, status: 'moved', destination: paths.destination };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function rollbackAchievedPlan(
  nousRoot: string,
  projectSlug: string,
  planPath: string,
): { ok: true } | { ok: false; error: string } {
  const paths = planMovementPaths(nousRoot, projectSlug, planPath);
  if (!paths) return { ok: false, error: 'plan_path_outside_active_workspace' };
  if (existsSync(paths.source)) return { ok: true };
  if (!existsSync(paths.destination)) {
    return { ok: false, error: 'achieved_plan_missing' };
  }
  mkdirSync(resolve(paths.source, '..'), { recursive: true });
  try {
    renameSync(paths.destination, paths.source);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// ── Artifact lifecycle ──────────────────────────────────────────

export type ArtifactPointerInput = {
  projectSlug: string;
  pointer: string;
  digest: string;
  byteSize: number;
  artifactClass: string;
  freshness: 'current' | 'stale_risk';
};

function isCanonicalProjectPointer(pointer: string, projectSlug: string): boolean {
  if (typeof pointer !== 'string' || typeof projectSlug !== 'string') return false;
  if (pointer.length > 2048 || /[\x00-\x1f\x7f]/.test(pointer)) return false;
  const prefix = `nous://project/${projectSlug}/`;
  if (!pointer.startsWith(prefix)) return false;
  const match = /^(runtime|nous-workspace)\/([^?#]+)$/.exec(pointer.slice(prefix.length));
  if (!match) return false;
  try {
    const relativePath = decodeURIComponent(match[2]);
    if (
      !relativePath
      || relativePath.startsWith('/')
      || relativePath.startsWith('\\')
      || /[\x00-\x1f\x7f]/.test(relativePath)
      || relativePath.split(/[\\/]/).some((segment) => !segment || segment === '.' || segment === '..')
    ) return false;
    return encodeURIComponent(relativePath) === match[2];
  } catch {
    return false;
  }
}

function pointerMetadata(input: ArtifactPointerInput): Record<string, unknown> {
  return {
    artifactClass: input.artifactClass,
    freshness: input.freshness,
    boundedSummary: `${input.artifactClass}; freshness=${input.freshness}; bytes=${input.byteSize}`,
    trustLabel: 'inspected_pointer',
  };
}

/**
 * A correction is a supersession that additionally declares the retired
 * predecessor DEFECTIVE. It is admitted through the same pointer path but
 * carries an explicit `corrects` edge and a bounded reason. `correctsArtifactId`
 * is the exact predecessor identity the caller intends to fix — the admission
 * fails closed unless that id is precisely the version this registration
 * retires, so a correction can never point at the wrong or a stale predecessor.
 */
export const CORRECTION_REASONS = [
  'wrong_binding',
  'defective_content',
  'wrong_project_scope',
  'superseded_defect',
] as const;
export type CorrectionReason = (typeof CORRECTION_REASONS)[number];

export type CorrectionInput = {
  correctsArtifactId: string;
  correctionReason: CorrectionReason;
};

type InternalArtifactPointerInput = ArtifactPointerInput & {
  artifactId?: string;
  correction?: CorrectionInput;
};

function validArtifactPointerInput(input: ArtifactPointerInput): boolean {
  return (
    /^[A-Za-z0-9_-]{1,80}$/.test(input.projectSlug)
    && isCanonicalProjectPointer(input.pointer, input.projectSlug)
    && !containsBareSecret(decodeURIComponent(input.pointer))
    && /^[0-9a-f]{64}$/.test(input.digest)
    && Number.isSafeInteger(input.byteSize)
    && input.byteSize >= 0
    && input.byteSize <= 256 * 1024
    && /^[a-z_]{1,40}$/.test(input.artifactClass)
    && (input.freshness === 'current' || input.freshness === 'stale_risk')
  );
}

async function resolveExistingProjectId(client: ArtifactQueryClient, projectSlug: string): Promise<string | null> {
  const result = await client.query(
    'SELECT id FROM projects WHERE slug = $1 LIMIT 1',
    [projectSlug],
  );
  return result.rows[0]?.id ? String(result.rows[0].id) : null;
}

/**
 * Retire the current version of this canonical pointer, if a DIFFERENT one
 * exists, and return its id so the incoming version can record forward
 * lineage. Runs inside the caller's transaction, so retirement and the new
 * version commit together or not at all.
 *
 * Returns null when there is nothing to supersede: a first registration, or
 * ANY replay of a version already on record.
 *
 * Supersession is admission-triggered, never re-derived from what is currently
 * promoted. A replay of an already-superseded version must create nothing and
 * disturb nothing — retiring the current version on its behalf would let an
 * out-of-order rerun silently demote newer evidence. So an id already present
 * short-circuits before any state change.
 */
async function supersedePriorPointerVersion(
  client: ArtifactQueryClient,
  projectId: string,
  pointer: string,
  incomingArtifactId: string,
): Promise<string | null> {
  // Different changed-content admissions share no content-digest lock. Lock
  // the pointer identity too, so their retire+insert transitions serialize.
  await client.query(
    'SELECT pg_advisory_xact_lock(hashtext($1))',
    [`nous:artifact-pointer-version:v1:${projectId}:${pointer}`],
  );
  const existing = await client.query(
    'SELECT id FROM artifact_registry WHERE id = $1',
    [incomingArtifactId],
  );
  if ((existing.rows ?? []).length > 0) return null;

  const retired = await client.query(
    // superseded_at is the retention candidacy clock. It is set once here and
    // never touched by the retention lane, so a mark/unmark cycle cannot reset
    // how long this version has been retired.
    `UPDATE artifact_registry
        SET lifecycle_state = 'superseded', superseded_at = now(), updated_at = now()
      WHERE project_id = $1
        AND path = $2
        AND artifact_type = 'canonical_pointer'
        AND lifecycle_state = 'promoted'
        AND id <> $3
      RETURNING id`,
    [projectId, pointer, incomingArtifactId],
  );
  const rows = retired.rows ?? [];
  // The partial unique index permits at most one current version per pointer,
  // so more than one retirement means the invariant was already violated.
  if (rows.length > 1) throw new ArtifactIdentityConflictError();
  return rows[0]?.id ? String(rows[0].id) : null;
}

/** Register a canonical pointer using the caller's already-open transaction client. */
async function registerArtifactPointerWithClient(
  input: InternalArtifactPointerInput,
  client: ArtifactQueryClient,
  projectId?: string,
): Promise<
  | { ok: true; artifactId: string; status: 'registered' | 'deduped' }
  | { ok: false; error: string }
> {
  if (!validArtifactPointerInput(input)) return { ok: false, error: 'invalid_artifact_pointer' };
  try {
    const resolvedProjectId = projectId ?? await resolveExistingProjectId(client, input.projectSlug);
    if (!resolvedProjectId) throw new Error('project_not_registered');
    const artifactId = input.artifactId ?? `art_${createHash('sha256').update(`${input.projectSlug}\0${input.pointer}\0${input.digest}`).digest('hex').slice(0, 32)}`;
    const metadata = pointerMetadata(input);
    const contentId = await persistArtifactContentIdentity(
      client,
      resolvedProjectId,
      input.digest,
      input.byteSize,
    );
    const supersedesId = await supersedePriorPointerVersion(
      client,
      resolvedProjectId,
      input.pointer,
      artifactId,
    );
    // A correction is admitted only when this registration actually retires the
    // exact predecessor the caller named. A first registration (nothing retired)
    // or a mismatched predecessor id cannot carry a corrects edge — it would
    // point at a version this admission did not supersede. supersedesId is null
    // on an exact rerun too, so the corrects edge is written once (with the
    // insert) and the rerun reuses the persisted row, verified by readback.
    const correction = input.correction ?? null;
    if (correction) {
      if (!CORRECTION_REASONS.includes(correction.correctionReason)) {
        return { ok: false, error: 'invalid_correction' };
      }
      const replay = insertedCountOf(await client.query(
        'SELECT id FROM artifact_registry WHERE id = $1', [artifactId],
      )) > 0;
      // On a genuine (non-replay) correction admission the retired predecessor
      // MUST be the named one. On a replay nothing is retired, so this check is
      // deferred to the readback of the already-persisted correction edge.
      if (!replay && supersedesId !== correction.correctsArtifactId) {
        return { ok: false, error: 'correction_predecessor_mismatch' };
      }
    }
    const correctsId = correction ? correction.correctsArtifactId : null;
    const correctionReason = correction ? correction.correctionReason : null;
    const inserted = await client.query(
      `INSERT INTO artifact_registry (
         id, project_id, project_slug, job_id, job_type, artifact_type,
         lifecycle_state, path, digest, size_bytes, retention_until, metadata, content_id,
         supersedes_artifact_id, corrects_artifact_id, correction_reason
       ) VALUES ($1,$2,$3,$1,'lifecycle','canonical_pointer','promoted',$4,$5,$6,NULL,$7::jsonb,$8,$9,$10,$11)
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [artifactId, resolvedProjectId, input.projectSlug, input.pointer, input.digest, input.byteSize, JSON.stringify(metadata), contentId, supersedesId, correctsId, correctionReason],
    );
    const persisted = await client.query(
      `SELECT project_slug, job_id, job_type, artifact_type, lifecycle_state,
              path, digest, size_bytes, retention_until, metadata, content_id,
              corrects_artifact_id, correction_reason
       FROM artifact_registry WHERE id = $1`,
      [artifactId],
    );
    let row = persisted.rows[0];
    const storedMetadata = typeof row?.metadata === 'string' ? JSON.parse(row.metadata) : row?.metadata;
    if (
      !row
      || row.project_slug !== input.projectSlug
      || row.job_id !== artifactId
      || row.job_type !== 'lifecycle'
      || row.artifact_type !== 'canonical_pointer'
      // A replay of an already-superseded version is legitimate and creates
      // nothing: its identity is immutable, only its projected state retired.
      || (row.lifecycle_state !== 'promoted' && row.lifecycle_state !== 'superseded')
      || row.path !== input.pointer
      || row.digest !== input.digest
      || Number(row.size_bytes) !== input.byteSize
      || row.retention_until !== null
      || storedMetadata?.artifactClass !== metadata.artifactClass
      || storedMetadata?.freshness !== metadata.freshness
      || storedMetadata?.boundedSummary !== metadata.boundedSummary
      || storedMetadata?.trustLabel !== metadata.trustLabel
      || Object.keys(storedMetadata ?? {}).length !== Object.keys(metadata).length
      // The persisted correction edge is immutable: an exact rerun must find the
      // same (corrects id, reason) it first admitted, and a plain re-register
      // must never find a stray correction edge on the same identity.
      || (row.corrects_artifact_id ?? null) !== correctsId
      || (row.correction_reason ?? null) !== correctionReason
    ) throw new ArtifactIdentityConflictError();
    if (row.content_id == null) {
      const linked = await client.query(
        `UPDATE artifact_registry SET content_id = $2
          WHERE id = $1 AND content_id IS NULL
          RETURNING content_id`,
        [artifactId, contentId],
      );
      row = linked.rows[0] ?? (await client.query(
        'SELECT content_id FROM artifact_registry WHERE id = $1',
        [artifactId],
      )).rows[0];
    }
    if (row?.content_id !== contentId) throw new ArtifactIdentityConflictError();
    return { ok: true, artifactId, status: insertedCountOf(inserted) ? 'registered' : 'deduped' };
  } catch (error) {
    return { ok: false, error: boundedRegistrationError(error) };
  }
}

/**
 * Bounded, authority-gated identity for the durable relationship between an
 * evidence body and one claim/criterion proof role. It deliberately is not the
 * artifact, content, operation, or run-receipt identity.
 */
/**
 * The immutable context §7 makes part of binding identity. Digests are
 * lowercase SHA-256 and versions are bounded stable identifiers, so none of
 * these can carry free text, a path, a body excerpt, or a secret.
 */
export type EvidenceBindingContext = {
  /** Digest over the anchor/selection this proof was bound against. */
  anchorSelectedDigest: string;
  /** Digest over the dependency set the proof rests on. */
  dependencyFingerprint: string;
  inspectorVersion: string;
  runnerVersion: string;
  contractVersion: string;
};

export type EvidenceBindingInput = {
  claimId: string;
  criterionId: string;
  proofRole: string;
  context: EvidenceBindingContext;
  authority: EvidenceCandidate;
  ingestion: IngestionCandidate;
  sanitizerReceipt: SanitizerReceipt;
};

const BINDING_DIGEST_RE = /^[0-9a-f]{64}$/;
const BINDING_VERSION_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

function validEvidenceBindingContext(context: EvidenceBindingContext | undefined): boolean {
  if (context === null || typeof context !== 'object') return false;
  return (
    BINDING_DIGEST_RE.test(context.anchorSelectedDigest ?? '')
    && BINDING_DIGEST_RE.test(context.dependencyFingerprint ?? '')
    && BINDING_VERSION_RE.test(context.inspectorVersion ?? '')
    && BINDING_VERSION_RE.test(context.runnerVersion ?? '')
    && BINDING_VERSION_RE.test(context.contractVersion ?? '')
  );
}

type PersistedEvidenceBinding = { id: string; status: 'registered' | 'deduped' };

/**
 * Deterministic binding id over the FULL §7 identity. Every context dimension
 * participates, so the same artifact re-bound under a changed selector,
 * dependency set, or contract version derives a distinct id and becomes a new
 * version instead of deduplicating onto the predecessor.
 */
const evidenceBindingId = (input: {
  projectId: string; claimId: string; criterionId: string; proofRole: string; artifactId: string;
  context: EvidenceBindingContext;
}): string => {
  const parts = [
    input.projectId, input.claimId, input.criterionId, input.proofRole, input.artifactId,
    input.context.anchorSelectedDigest, input.context.dependencyFingerprint,
    input.context.inspectorVersion, input.context.runnerVersion, input.context.contractVersion,
  ];
  const key = parts.map((part) => `${Buffer.byteLength(part, 'utf8')}:${part}`).join('|');
  return `evb_${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
};

const evidenceBindingEventId = (bindingId: string, eventType: 'admitted' | 'superseded'): string =>
  `evbe_${createHash('sha256').update(`${bindingId}\0${eventType}`).digest('hex').slice(0, 32)}`;

const evidenceAdmissionReceiptId = (bindingId: string, operationIdempotencyKey: string): string =>
  `eadm_${createHash('sha256').update(`${bindingId}\0${operationIdempotencyKey}`).digest('hex').slice(0, 32)}`;

class EvidenceBindingConflictError extends Error {
  constructor(message = 'evidence_binding_conflict') {
    super(message);
    this.name = 'EvidenceBindingConflictError';
  }
}

function validEvidenceBindingInput(
  input: EvidenceBindingInput | undefined,
  promotion: { projectId: string; artifactId: string; eventId: string; digest: string; byteSize: number },
): { ok: true } | { ok: false; error: string } {
  if (input === undefined) return { ok: true };
  if (input === null || typeof input !== 'object') return { ok: false, error: 'invalid_evidence_binding' };
  if (!ID_RE.test(input.claimId ?? '') || !ID_RE.test(input.criterionId ?? '') || !ID_RE.test(input.proofRole ?? '')) {
    return { ok: false, error: 'invalid_evidence_binding' };
  }
  if (!validEvidenceBindingContext(input.context)) return { ok: false, error: 'invalid_evidence_binding_context' };
  const authority = admitEvidence(input.authority);
  if (!authority.ok || input.authority.projectId !== promotion.projectId || input.authority.claimId !== input.claimId) {
    return { ok: false, error: 'evidence_authority_denied' };
  }
  const admission = admitIngestion(input.ingestion);
  if (!admission.ok || input.ingestion.projectId !== promotion.projectId || input.ingestion.declaredClass !== 'durable_bounded'
    || input.ingestion.body?.digest !== promotion.digest || input.ingestion.body?.sizeBytes !== promotion.byteSize) {
    return { ok: false, error: 'ingestion_admission_denied' };
  }
  const receipt = input.sanitizerReceipt;
  const derivation = deriveSanitizerReceipt({
    projectId: receipt?.projectId,
    ingestionId: receipt?.ingestionId,
    sanitizerId: receipt?.sanitizerId,
    sanitizerVersion: receipt?.sanitizerVersion,
    inputDigest: receipt?.inputDigest,
    inputSizeBytes: receipt?.inputSizeBytes,
    outputDigest: receipt?.outputDigest,
    outputSizeBytes: receipt?.outputSizeBytes,
  });
  if (!derivation.ok
    || receipt.projectId !== promotion.projectId
    || receipt.ingestionId !== input.ingestion.ingestionId
    || receipt.outputDigest !== promotion.digest
    || receipt.outputSizeBytes !== promotion.byteSize
    || derivation.receipt.receiptId !== receipt.receiptId
    || derivation.receipt.derivationDigest !== receipt.derivationDigest) {
    return { ok: false, error: 'sanitizer_receipt_invalid' };
  }
  return { ok: true };
}

async function persistEvidenceBindingWithClient(
  client: ArtifactQueryClient,
  input: EvidenceBindingInput,
  promotion: { projectId: string; artifactId: string; eventId: string; correction?: CorrectionInput },
  contentId: string,
): Promise<PersistedEvidenceBinding> {
  // Scope lock is independent from byte and pointer locks: a body can support
  // many bindings, but one claim/criterion/role has one current version.
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
    `nous:evidence-binding:v1:${promotion.projectId}:${input.claimId}:${input.criterionId}:${input.proofRole}`,
  ]);
  const context = input.context;
  const id = evidenceBindingId({ ...promotion, ...input });
  const existing = await client.query(
    `SELECT id, project_id, claim_id, criterion_id, proof_role, artifact_id, content_id,
            anchor_selected_digest, dependency_fingerprint, inspector_version,
            runner_version, contract_version,
            lifecycle_state, supersedes_binding_id, corrects_binding_id
       FROM evidence_bindings WHERE id = $1`,
    [id],
  );
  if (existing.rows.length > 0) {
    const row = existing.rows[0];
    if (
      row.project_id !== promotion.projectId || row.claim_id !== input.claimId
      || row.criterion_id !== input.criterionId || row.proof_role !== input.proofRole
      || row.artifact_id !== promotion.artifactId || row.content_id !== contentId
      // The persisted §7 context is immutable: a row reached by this id must
      // carry exactly the context the id was derived from.
      || row.anchor_selected_digest !== context.anchorSelectedDigest
      || row.dependency_fingerprint !== context.dependencyFingerprint
      || row.inspector_version !== context.inspectorVersion
      || row.runner_version !== context.runnerVersion
      || row.contract_version !== context.contractVersion
      || (row.corrects_binding_id ?? null) !== (promotion.correction ? row.supersedes_binding_id ?? null : null)
    ) throw new EvidenceBindingConflictError();
    await persistEvidenceAdmissionReceipt(client, input, promotion, id);
    return { id, status: 'deduped' };
  }

  const prior = await client.query(
    `UPDATE evidence_bindings
        SET lifecycle_state = 'superseded', updated_at = now()
      WHERE project_id = $1 AND claim_id = $2 AND criterion_id = $3 AND proof_role = $4
        AND lifecycle_state = 'current'
      RETURNING id, artifact_id, content_id`,
    [promotion.projectId, input.claimId, input.criterionId, input.proofRole],
  );
  if (prior.rows.length > 1) throw new EvidenceBindingConflictError();
  const predecessor = prior.rows[0] ?? null;
  const correction = promotion.correction ?? null;
  if (correction && (!predecessor || predecessor.artifact_id !== correction.correctsArtifactId)) {
    throw new EvidenceBindingConflictError('correction_predecessor_mismatch');
  }
  const supersedesBindingId = predecessor ? String(predecessor.id) : null;
  const correctsBindingId = correction ? supersedesBindingId : null;
  const inserted = await client.query(
    `INSERT INTO evidence_bindings (
       id, project_id, claim_id, criterion_id, proof_role, artifact_id, content_id,
       anchor_selected_digest, dependency_fingerprint, inspector_version,
       runner_version, contract_version,
       lifecycle_state, supersedes_binding_id, corrects_binding_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'current',$13,$14)
     ON CONFLICT (id) DO NOTHING RETURNING id`,
    [
      id, promotion.projectId, input.claimId, input.criterionId, input.proofRole, promotion.artifactId, contentId,
      context.anchorSelectedDigest, context.dependencyFingerprint, context.inspectorVersion,
      context.runnerVersion, context.contractVersion,
      supersedesBindingId, correctsBindingId,
    ],
  );
  if (!insertedCountOf(inserted)) throw new EvidenceBindingConflictError();
  if (predecessor) {
    await client.query(
      `INSERT INTO evidence_binding_events (
         id, project_id, binding_id, claim_id, criterion_id, proof_role,
         event_type, lifecycle_state, artifact_id, content_id,
         supersedes_binding_id, corrects_binding_id, operation_idempotency_key
       ) VALUES ($1,$2,$3,$4,$5,$6,'superseded','superseded',$7,$8,NULL,NULL,$9)
       ON CONFLICT (binding_id, event_type) DO NOTHING`,
      [
        evidenceBindingEventId(String(predecessor.id), 'superseded'), promotion.projectId, predecessor.id,
        input.claimId, input.criterionId, input.proofRole, predecessor.artifact_id, predecessor.content_id, promotion.eventId,
      ],
    );
  }
  await client.query(
    `INSERT INTO evidence_binding_events (
       id, project_id, binding_id, claim_id, criterion_id, proof_role,
       event_type, lifecycle_state, artifact_id, content_id,
       supersedes_binding_id, corrects_binding_id, operation_idempotency_key
     ) VALUES ($1,$2,$3,$4,$5,$6,'admitted','current',$7,$8,$9,$10,$11)
     ON CONFLICT (binding_id, event_type) DO NOTHING`,
    [
      evidenceBindingEventId(id, 'admitted'), promotion.projectId, id, input.claimId, input.criterionId, input.proofRole,
      promotion.artifactId, contentId, supersedesBindingId, correctsBindingId, promotion.eventId,
    ],
  );
  await persistEvidenceAdmissionReceipt(client, input, promotion, id);
  return { id, status: 'registered' };
}

async function persistEvidenceAdmissionReceipt(
  client: ArtifactQueryClient,
  input: EvidenceBindingInput,
  promotion: { projectId: string; eventId: string },
  bindingId: string,
): Promise<void> {
  const admission = admitIngestion(input.ingestion);
  const authority = admitEvidence(input.authority);
  if (!admission.ok || !authority.ok) throw new EvidenceBindingConflictError('evidence_admission_revalidation_failed');
  const inserted = await client.query(
    `INSERT INTO evidence_admission_receipts (
       id, project_id, binding_id, operation_idempotency_key, ingestion_id,
       ingestion_class, body_admitted, sanitizer_derivation_digest, authority_tier, anchor_outcome
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (project_id, operation_idempotency_key) DO NOTHING RETURNING id`,
    [
      evidenceAdmissionReceiptId(bindingId, promotion.eventId), promotion.projectId, bindingId,
      promotion.eventId, input.ingestion.ingestionId, admission.ingestionClass, admission.admitsBody,
      input.sanitizerReceipt.derivationDigest, input.authority.tier, authority.anchorOutcome,
    ],
  );
  if (insertedCountOf(inserted)) return;
  const existing = await client.query(
    `SELECT binding_id, ingestion_id, ingestion_class, body_admitted, sanitizer_derivation_digest,
            authority_tier, anchor_outcome
       FROM evidence_admission_receipts
      WHERE project_id = $1 AND operation_idempotency_key = $2`,
    [promotion.projectId, promotion.eventId],
  );
  const row = existing.rows[0];
  if (!row || row.binding_id !== bindingId || row.ingestion_id !== input.ingestion.ingestionId
    || row.ingestion_class !== admission.ingestionClass || row.body_admitted !== admission.admitsBody
    || row.sanitizer_derivation_digest !== input.sanitizerReceipt.derivationDigest
    || row.authority_tier !== input.authority.tier || row.anchor_outcome !== authority.anchorOutcome) {
    throw new EvidenceBindingConflictError();
  }
}

export type PromotionInput = ArtifactPointerInput & {
  nousRoot: string;
  projectId: string;
  artifactId: string;
  eventId: string;
  /** Optional explicit correction handoff through the only promotion transaction. */
  correction?: CorrectionInput;
  /** Optional durable proof binding and its authority/admission inputs. */
  evidenceBinding?: EvidenceBindingInput;
  /** Optional trusted run identity for the run receipt. When absent, the
   *  receipt records run_id=NULL and generation=0. */
  runId?: string | null;
  /** Optional capsule/generation identity for the run receipt. */
  generation?: number;
};

export type PromotionDeps = {
  now?: () => Date | string;
  afterPreflight?: () => void | Promise<void>;
};

export async function registerArtifactPointer(
  input: ArtifactPointerInput,
  poolOverride?: { connect(): Promise<any> },
): Promise<
  | { ok: true; artifactId: string; status: 'registered' | 'deduped' }
  | { ok: false; error: string }
> {
  if (!validArtifactPointerInput(input)) return { ok: false, error: 'invalid_artifact_pointer' };
  const pool = poolOverride ?? await getPool();
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: ArtifactQueryClient | null = null;
  try {
    client = await pool.connect();
    const currentClient = client!;
    await currentClient.query('BEGIN');
    const result = await registerArtifactPointerWithClient(input, currentClient);
    if (!result.ok) {
      if (result.error === 'artifact_identity_conflict') throw new ArtifactIdentityConflictError();
      throw new Error(result.error);
    }
    await currentClient.query('COMMIT');
    return result;
  } catch (error) {
    await client?.query('ROLLBACK').catch(() => undefined);
    return { ok: false, error: boundedRegistrationError(error) };
  } finally {
    client?.release?.();
  }
}

/**
 * Register a canonical-pointer version as a CORRECTION of a named predecessor.
 *
 * Identical admission to registerArtifactPointer, plus an explicit corrects edge
 * and bounded reason. Fails closed unless this registration retires exactly the
 * predecessor named in `correctsArtifactId`, so a correction can never bind to a
 * version it did not supersede. An exact rerun (same bytes, same predecessor,
 * same reason) is inert — no new row, no duplicate edge.
 */
export async function registerCorrectedArtifactPointer(
  input: ArtifactPointerInput & CorrectionInput,
  poolOverride?: { connect(): Promise<any> },
): Promise<
  | { ok: true; artifactId: string; status: 'registered' | 'deduped' }
  | { ok: false; error: string }
> {
  if (!validArtifactPointerInput(input)) return { ok: false, error: 'invalid_artifact_pointer' };
  if (!ID_RE.test(input.correctsArtifactId) || !CORRECTION_REASONS.includes(input.correctionReason)) {
    return { ok: false, error: 'invalid_correction' };
  }
  const pool = poolOverride ?? await getPool();
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: ArtifactQueryClient | null = null;
  try {
    client = await pool.connect();
    const currentClient = client!;
    await currentClient.query('BEGIN');
    const result = await registerArtifactPointerWithClient(
      { ...input, correction: { correctsArtifactId: input.correctsArtifactId, correctionReason: input.correctionReason } },
      currentClient,
    );
    if (!result.ok) {
      if (result.error === 'artifact_identity_conflict') throw new ArtifactIdentityConflictError();
      throw new Error(result.error);
    }
    await currentClient.query('COMMIT');
    return result;
  } catch (error) {
    await client?.query('ROLLBACK').catch(() => undefined);
    if (error instanceof Error && (error.message === 'correction_predecessor_mismatch' || error.message === 'invalid_correction')) {
      return { ok: false, error: error.message };
    }
    return { ok: false, error: boundedRegistrationError(error) };
  } finally {
    client?.release?.();
  }
}

/**
 * Map a canonical `nous://project/<slug>/(runtime|nous-workspace)/<encoded>`
 * pointer to its contained absolute filesystem path, or null if the pointer is
 * malformed, belongs to another project, or escapes the project root.
 *
 * Exported because artifact_registry.path stores this URI verbatim for
 * canonical_pointer rows, so any consumer that needs the BYTES (the payload
 * janitor) must decode it through exactly this function. A second decoder
 * would be a second containment policy, and the two would drift.
 */
export function canonicalArtifactPath(nousRoot: string, projectSlug: string, pointer: string): string | null {
  if (!isCanonicalProjectPointer(pointer, projectSlug)) return null;
  const prefix = `nous://project/${projectSlug}/`;
  const match = /^(runtime|nous-workspace)\/([^?#]+)$/.exec(pointer.slice(prefix.length));
  if (!match) return null;
  let relativePath: string;
  try {
    relativePath = decodeURIComponent(match[2]);
  } catch {
    return null;
  }
  const root = resolve(nousRoot, 'projects', projectSlug, match[1]);
  const absolute = resolve(root, ...relativePath.split(/[\\/]/));
  const rel = relative(root, absolute);
  const projectRel = relative(resolve(nousRoot, 'projects', projectSlug), absolute);
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || !projectRel || projectRel.startsWith('..') || isAbsolute(projectRel)) return null;
  return absolute;
}

function readVerifiedArtifact(nousRoot: string, input: PromotionInput): Buffer | null {
  const absolute = canonicalArtifactPath(nousRoot, input.projectSlug, input.pointer);
  if (!absolute) return null;
  const prefix = `nous://project/${input.projectSlug}/`;
  const kind = /^(runtime|nous-workspace)\//.exec(input.pointer.slice(prefix.length))?.[1];
  if (!kind) return null;
  const root = resolve(nousRoot, 'projects', input.projectSlug, kind);
  const rel = relative(root, absolute);
  try {
    let current = resolve(nousRoot);
    for (const segment of relative(resolve(nousRoot), absolute).split(/[\\/]/)) {
      current = resolve(current, segment);
      if (lstatSync(current).isSymbolicLink()) return null;
    }
    const stat = lstatSync(absolute);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const bytes = readFileSync(absolute);
    if (bytes.length > 256 * 1024) return null;
    return verifyArtifactContent(bytes, { digest: input.digest, sizeBytes: input.byteSize }) ? bytes : null;
  } catch {
    return null;
  }
}

function promotionEnvelope(input: PromotionInput, occurredAt: string): LifecycleEventEnvelope {
  const sessionDigest = createHash('sha256').update(input.eventId).digest('hex').slice(0, 32);
  return {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    idempotencyKey: input.eventId,
    projectId: input.projectId,
    sessionId: `artifact-promotion:${sessionDigest}`,
    taskId: null,
    runId: null,
    hostEventId: input.eventId,
    eventClass: 'ACTION_EVENT',
    source: 'nous-worker',
    type: 'lifecycle:artifact:promoted',
    subject: { type: 'artifact', id: input.artifactId },
    generation: 0,
    trustLevel: 'canonical',
    causationId: null,
    correlationId: input.eventId,
    occurredAt,
    receivedAt: occurredAt,
    payload: {
      artifactId: input.artifactId,
      projectSlug: input.projectSlug,
      pointer: input.pointer,
      digest: input.digest,
      byteSize: input.byteSize,
      artifactClass: input.artifactClass,
      freshness: input.freshness,
    },
  };
}

function exactPromotionPayload(payload: unknown, expected: Record<string, unknown>): boolean {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  const actual = payload as Record<string, unknown>;
  const expectedKeys = Object.keys(expected);
  return Object.keys(actual).length === expectedKeys.length
    && expectedKeys.every((key) => Object.hasOwn(actual, key) && actual[key] === expected[key]);
}

async function assertPromotionEventIdentity(
  client: ArtifactQueryClient,
  envelope: LifecycleEventEnvelope,
  eventId: string,
): Promise<void> {
  const result = await client.query(
    `SELECT id, project_id, event_type, event_class, source, subject_type, subject_id,
            task_id, run_id, session_id, host_event_id, causation_id, correlation_id,
            generation, trust_level, idempotency_key, payload
       FROM nous_events WHERE idempotency_key = $1`,
    [envelope.idempotencyKey],
  );
  const row = result.rows[0];
  if (!row) throw new ArtifactIdentityConflictError();
  const scalarMatches = [
    [row.id, eventId],
    [row.idempotency_key, envelope.idempotencyKey],
    [row.project_id, envelope.projectId],
    [row.event_type, envelope.type],
    [row.event_class, envelope.eventClass],
    [row.source, envelope.source],
    [row.subject_type, envelope.subject.type],
    [row.subject_id, envelope.subject.id],
    [row.task_id ?? null, envelope.taskId ?? null],
    [row.run_id ?? null, envelope.runId ?? null],
    [row.session_id, envelope.sessionId],
    [row.host_event_id, envelope.hostEventId],
    [row.causation_id ?? null, envelope.causationId ?? null],
    [row.correlation_id, envelope.correlationId],
    [row.generation, envelope.generation],
    [row.trust_level, envelope.trustLevel],
  ];
  if (scalarMatches.some(([actual, expected]) => String(actual) !== String(expected))) {
    throw new ArtifactIdentityConflictError();
  }
  let payload = row.payload;
  if (typeof payload === 'string') {
    try { payload = JSON.parse(payload); } catch { throw new ArtifactIdentityConflictError(); }
  }
  if (!exactPromotionPayload(payload, envelope.payload)) throw new ArtifactIdentityConflictError();
}

export async function promoteVerifiedArtifact(
  input: PromotionInput,
  pool: ArtifactPool,
  deps: PromotionDeps = {},
): Promise<
  | { ok: true; artifactId: string; eventId: string; inserted: boolean }
  | { ok: false; error: string }
> {
  if (
    !input || !validArtifactPointerInput(input)
    || !ID_RE.test(input.projectId)
    || !ID_RE.test(input.artifactId)
    || !ID_RE.test(input.eventId)
  ) return { ok: false, error: 'invalid_artifact_pointer' };
  if (input.correction && (!ID_RE.test(input.correction.correctsArtifactId)
    || !CORRECTION_REASONS.includes(input.correction.correctionReason))) {
    return { ok: false, error: 'invalid_correction' };
  }
  const bindingInput = validEvidenceBindingInput(input.evidenceBinding, input);
  if (!bindingInput.ok) return { ok: false, error: bindingInput.error };
  if (!readVerifiedArtifact(input.nousRoot, input)) return { ok: false, error: 'artifact_verification_failed' };
  const timestamp = deps.now?.() ?? new Date();
  const occurredAt = timestamp instanceof Date ? timestamp.toISOString() : String(timestamp);
  const envelope = promotionEnvelope(input, occurredAt);
  const validation = validateEventEnvelope(envelope);
  if (!validation.ok) return { ok: false, error: 'invalid_artifact_pointer' };
  await deps.afterPreflight?.();

  let client: ArtifactQueryClient | null = null;
  let began = false;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    began = true;
    const projectId = await resolveExistingProjectId(client, input.projectSlug);
    if (!projectId) throw new Error('project_not_registered');
    if (projectId !== input.projectId) throw new Error('project_identity_mismatch');
    if (!readVerifiedArtifact(input.nousRoot, input)) throw new Error('artifact_verification_failed');
    // Re-read role/tier authority and E4 admission inside the transaction. The
    // pure preflight guards malformed caller input; this second gate prevents a
    // stale mutable object from crossing the only transaction authority.
    const transactionBindingInput = validEvidenceBindingInput(input.evidenceBinding, input);
    if (!transactionBindingInput.ok) throw new EvidenceBindingConflictError(transactionBindingInput.error);
    const registration = await registerArtifactPointerWithClient(
      { ...input, artifactId: input.artifactId, correction: input.correction },
      client,
      projectId,
    );
    if (!registration.ok) {
      if (registration.error === 'artifact_identity_conflict') throw new ArtifactIdentityConflictError();
      if (registration.error === 'correction_predecessor_mismatch' || registration.error === 'invalid_correction') {
        throw new EvidenceBindingConflictError(registration.error);
      }
      throw new Error(registration.error);
    }
    const event: EventPersistResult = await appendNousEvent(envelope, { client });
    if (!event.ok) throw new Error(event.error);
    if (event.status === 'deduped') {
      await assertPromotionEventIdentity(client, envelope, event.eventId);
    }

    // E1-c: persist a run receipt with a distinct identity (operation
    // idempotency key + validated input digest), separate from the artifact,
    // content, binding, and event identities. The receipt commits atomically
    // with the event. On an exact rerun the event is deduped, and the receipt
    // is deduped by ON CONFLICT (id) DO NOTHING — no duplicate receipt.
    const receiptInput: RunReceiptInput = {
      projectId: input.projectId,
      operationIdempotencyKey: input.eventId,
      pointer: input.pointer,
      digest: input.digest,
      byteSize: input.byteSize,
      artifactClass: input.artifactClass,
      freshness: input.freshness,
      artifactId: input.artifactId,
      contentId: null, // resolved below from the registered artifact
      runId: input.runId ?? null,
      generation: input.generation ?? 0,
    };
    // Resolve the content_id from the registered artifact for the receipt.
    const regRow = await client.query(
      'SELECT content_id FROM artifact_registry WHERE id = $1',
      [input.artifactId],
    );
    receiptInput.contentId = regRow.rows[0]?.content_id ? String(regRow.rows[0].content_id) : null;
    if (input.evidenceBinding) {
      if (receiptInput.contentId === null) throw new EvidenceBindingConflictError();
      // Bound to a const so the append closure below carries the narrowed,
      // non-null transaction client rather than the reassignable handle.
      const bindingClient = client;
      const binding = await persistEvidenceBindingWithClient(
        bindingClient,
        input.evidenceBinding,
        { projectId: input.projectId, artifactId: input.artifactId, eventId: input.eventId, correction: input.correction },
        receiptInput.contentId,
      );
      // K1 seam: announce that a finalized, current binding became eligible for
      // bounded semantic work. Emitted HERE — after the binding is admitted and
      // before COMMIT — so the announcement and the admission are atomic. A
      // correction or new §7 version has a different binding id and therefore
      // emits a distinct event; an exact retry derives the same identity and is
      // inert; an ineligible class emits nothing at all.
      const eligible = await emitKnowledgeEligibleEvent(
        {
          projectId: input.projectId,
          evidenceBindingId: binding.id,
          contentDigest: input.digest,
          sizeBytes: input.byteSize,
          artifactClass: input.artifactClass,
          occurredAt,
        },
        { append: (envelope) => appendNousEvent(envelope, { client: bindingClient }) },
      );
      if (!eligible.ok) throw new Error(eligible.error);
    }
    const receipt = await persistRunReceipt(client, receiptInput);
    if (!receipt.ok) {
      // Operation (run receipt) identity is a distinct identity class from
      // artifact identity; it must not collapse into either the artifact
      // conflict code or the generic registration failure.
      if (receipt.error === 'operation_identity_conflict') throw new OperationIdentityConflictError();
      throw new Error(receipt.error);
    }
    if (receipt.status === 'deduped') {
      await assertRunReceiptIdentity(client, receiptInput);
    }

    await client.query('COMMIT');
    began = false;
    if (event.status === 'success') {
      try { nousBus.broadcast({ ...event.event, id: event.eventId }); } catch { /* durable commit already succeeded */ }
    }
    return {
      ok: true,
      artifactId: input.artifactId,
      eventId: input.eventId,
      inserted: event.status === 'success',
    };
  } catch (error) {
    if (began) await client?.query('ROLLBACK').catch(() => undefined);
    if (error instanceof OperationIdentityConflictError) {
      return { ok: false, error: 'operation_identity_conflict' };
    }
    if (error instanceof ArtifactIdentityConflictError) {
      return { ok: false, error: 'artifact_identity_conflict' };
    }
    if (error instanceof EvidenceBindingConflictError) {
      return { ok: false, error: error.message };
    }
    if (error instanceof Error && error.message === 'artifact_verification_failed') {
      return { ok: false, error: 'artifact_verification_failed' };
    }
    return { ok: false, error: 'artifact_registration_failed' };
  } finally {

    client?.release?.();
  }
}

/**
 * Promote artifact from 'generated' → 'promoted'. Call when artifact is accepted to evidence/knowledge.
 *
 * Scoped to executor/advisor/patch_backup artifacts: canonical_pointer rows are
 * promoted-at-insert by registerArtifactPointer and never pass through here. The
 * WHERE guard keeps this UPDATE off the partial unique index
 * uq_artifact_registry_current_pointer, so a stray call cannot violate the
 * one-current-version-per-pointer invariant.
 */
export async function promoteArtifact(artifactId: string, jobId: string, metadata?: Record<string, unknown>): Promise<PersistResult> {
  return withClient(async (client) => {
    await client.query(
      `UPDATE artifact_registry SET lifecycle_state='promoted', updated_at=now()
        WHERE id=$1 AND artifact_type <> 'canonical_pointer'`,
      [artifactId],
    );
    await client.query(
      `INSERT INTO artifact_events (id, artifact_id, job_id, event_type, metadata) VALUES ($1, $2, $3, 'promoted', $4::jsonb)`,
      [`artevt_${randomUUID()}`, artifactId, jobId, JSON.stringify(metadata ?? {})],
    );
  });
}

/**
 * Expire artifact from 'generated'/'promoted' → 'expired'. Call when artifact is stale or cleaned up.
 */
export async function expireArtifact(artifactId: string, jobId: string, metadata?: Record<string, unknown>): Promise<PersistResult> {
  return withClient(async (client) => {
    await client.query(
      `UPDATE artifact_registry SET lifecycle_state='expired', updated_at=now() WHERE id=$1`,
      [artifactId],
    );
    await client.query(
      `INSERT INTO artifact_events (id, artifact_id, job_id, event_type, metadata) VALUES ($1, $2, $3, 'expired', $4::jsonb)`,
      [`artevt_${randomUUID()}`, artifactId, jobId, JSON.stringify(metadata ?? {})],
    );
  });
}

// ── Artifact registration helpers (Gap 1 + Gap 2) ────────────

/**
 * Register patch backup files into artifact_registry.
 * Called after applyWorkerPatches() succeeds — each PatchApplyResult with
 * `applied: true` has a `reason` field like `backup:/path/to/backup`.
 *
 * Now writes size_bytes + retention_until columns.
 * Returns count of registered backups.
 */
export async function registerPatchBackups(
  jobId: string,
  projectSlug: string,
  patchResults: Array<{ path: string; applied: boolean; reason?: string }>,
): Promise<PersistResult & { count?: number }> {
  const pool = await getPool();
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: any = null;
  try {
    client = await (pool as any).connect();
    await client.query('BEGIN');
    const projectId = await resolveProjectId(client, projectSlug);
    let count = 0;
    for (const pr of patchResults) {
      if (!pr.applied || !pr.reason?.startsWith('backup:')) continue;
      const backupPath = pr.reason.slice('backup:'.length);
      const bytes = readRawArtifactBytes(backupPath);
      const hashed = bytes ? hashArtifactBytes(bytes) : null;
      const digest = hashed?.digest ?? null;
      const sizeBytes = hashed?.sizeBytes ?? null;
      const retentionUntil = computeRetentionUntil('patch_backup');
      const identity: ArtifactIdentityInput = {
        projectSlug,
        jobId,
        jobType: 'executor_jobs',
        artifactType: 'patch_backup',
        path: backupPath,
        digest,
        role: 'patch_backup',
      };
      const artifactId = artifactIdentityId(identity);

      await assertArtifactIdentityUnchanged(client, artifactId, identity);

      if (!projectId) throw new Error('project_not_registered');
      const contentId = digest != null && sizeBytes != null
        ? await persistArtifactContentIdentity(client, projectId, digest, sizeBytes)
        : null;

      const inserted = await client.query(
        `INSERT INTO artifact_registry (id, project_id, project_slug, job_id, job_type, artifact_type, lifecycle_state, path, digest, size_bytes, retention_until, metadata, content_id)
         VALUES ($1, $2, $3, $4, $5, 'patch_backup', 'generated', $6, $7, $8, $9, $10::jsonb, $11)
         ON CONFLICT (id) DO NOTHING`,
        [artifactId, projectId, projectSlug, jobId, 'executor_jobs', backupPath, digest, sizeBytes, retentionUntil, JSON.stringify({ source_file: pr.path, job_table: 'executor_jobs' }), contentId],
      );
      if (insertedCountOf(inserted) === 0) continue; // Exact retry — registry row already present.

      await client.query(
        `INSERT INTO artifact_events (id, artifact_id, job_id, job_type, event_type, metadata) VALUES ($1, $2, $3, $4, 'generated', $5::jsonb)`,
        [generatedEventId(artifactId), artifactId, jobId, 'executor_jobs', JSON.stringify({ path: backupPath, source_file: pr.path, digest, size_bytes: sizeBytes })],
      );
      count++;
    }
    await client.query('COMMIT');
    if (count > 0) {
      console.info(`[executor-persistence] registered ${count} patch backups for job ${jobId}`);
    }
    return { ok: true, count };
  } catch (err) {
    try { await client?.query('ROLLBACK'); } catch { /* already ended */ }
    const bounded = boundedRegistrationError(err);
    console.error(`[executor-persistence] registerPatchBackups error: ${bounded}`);
    return { ok: false, error: bounded };
  } finally {
    if (client) try { client.release(); } catch { /* */ }
  }
}
