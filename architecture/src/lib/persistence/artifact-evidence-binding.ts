import { createHash } from 'crypto';
import { ID_RE } from '../lifecycle/contracts.js';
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
import type { ArtifactQueryClient, CorrectionInput } from './artifact-lifecycle.js';
import { insertedCountOf } from './artifact-lifecycle.js';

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

export class EvidenceBindingConflictError extends Error {
  constructor(message = 'evidence_binding_conflict') {
    super(message);
    this.name = 'EvidenceBindingConflictError';
  }
}

export function validEvidenceBindingInput(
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

export async function persistEvidenceBindingWithClient(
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
