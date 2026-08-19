/**
 * Nous memory checkpoint — evidence-gated checkpoint persistence.
 *
 * Contracts: memory_checkpoint/v1
 *
 * This file owns MemoryCheckpointInput, insertValidatedMemoryCheckpointWithClient,
 * memoryCheckpoint, evidence inspection and git checkpoint validation.
 * Shared helpers/types are imported from memory-records.js.
 */

import { createHash } from 'crypto';
import { inspectEvidence, type EvidenceInspectDeps, type EvidenceInspectResult } from './evidence-inspect.js';
import {
  boundedStorableContent,
  canonicalJson,
  checkpointPointerResolves,
  classificationMeta,
  evidencePointerPresent,
  extractDecisionAuthorityIds,
  buildClassificationForWrite,
  insertRecordAndOutbox,
  MEMORY_CHECKPOINT_CONTRACT,
  MEMORY_CONTINUITY_NOTES,
  normalizeEvidencePointer,
  withDbClient,
  withMemoryTransaction,
  type MemoryClassification,
  type MemoryDbFail,
  type MemoryHybridDeps,
  type MemoryQueryClient,
  type MemoryRecordClass,
  type MemoryRecordView,
} from './memory-records.js';

export type MemoryCheckpointInput = {
  content: string;
  /** Stable retry key for exactly-once lifecycle checkpoints. */
  idempotencyKey?: string;
  projectSlug?: string;
  sessionId?: string;
  /** Alias: path */
  path?: string;
  evidencePath?: string;
  caseId?: string;
  artifactId?: string;
  /** Validated full (40-hex) git commit hash for git-only evidence checkpoints. */
  gitRevision?: string;
  recordClass?: MemoryRecordClass;
  title?: string;
  metadata?: Record<string, unknown>;
};

export async function insertValidatedMemoryCheckpointWithClient(
  input: MemoryCheckpointInput & {
    projectSlug: string;
    evidenceFreshness: string;
  },
  deps: MemoryHybridDeps,
  client: MemoryQueryClient,
): Promise<
  | {
      ok: true;
      record: MemoryRecordView;
      classification: MemoryClassification;
      deduped: boolean;
    }
  | { ok: false; error: string; reason: 'invalid_checkpoint' | 'idempotency_conflict' | 'decision_authority_id_required' }
> {
  const content = typeof input.content === 'string' ? input.content.trim() : '';
  const idempotencyKey = input.idempotencyKey?.trim() || null;
  const evidenceRef = normalizeEvidencePointer(input);
  if (
    !content
    || (idempotencyKey !== null && !/^[A-Za-z0-9_.:-]{1,200}$/.test(idempotencyKey))
    || !evidencePointerPresent(evidenceRef)
  ) return { ok: false, error: 'invalid checkpoint', reason: 'invalid_checkpoint' };

  const projectSlug = input.projectSlug.trim().slice(0, 80);
  const sessionId = input.sessionId?.trim()?.slice(0, 200) || null;
  const metadata = input.metadata && typeof input.metadata === 'object' ? input.metadata : {};
  const classification = await buildClassificationForWrite(
    client,
    projectSlug,
    content,
    input,
  );
  const storableContent = boundedStorableContent(content);
  const requestFingerprint = createHash('sha256')
    .update(canonicalJson({
      content: storableContent,
      evidenceRef,
      metadata,
    }))
    .digest('hex');
  if (
    classification.recordClass === 'decision'
    && extractDecisionAuthorityIds(content).length === 0
  ) {
    return {
      ok: false,
      error: 'invalid checkpoint: decision-class content requires a supported authority ID',
      reason: 'decision_authority_id_required',
    };
  }
  const { record, deduped } = await insertRecordAndOutbox(client, deps, {
    projectSlug,
    kind: 'checkpoint',
    idempotencyKey,
    content: storableContent,
    evidenceRef,
    trustTier: 'checkpoint_pointer',
    sessionId,
    metadata: {
      ...metadata,
      ...classificationMeta(classification),
      source: 'memory_checkpoint',
      inspectFreshness: input.evidenceFreshness,
      claimsLivePass: false,
      idempotencyFingerprint: requestFingerprint,
    },
  });
  if (deduped && record.metadata.idempotencyFingerprint !== requestFingerprint) {
    return {
      ok: false,
      error: 'checkpoint idempotency conflict',
      reason: 'idempotency_conflict',
    };
  }
  return { ok: true, record, classification, deduped };
}

export async function memoryCheckpoint(
  input: MemoryCheckpointInput,
  deps: MemoryHybridDeps,
): Promise<
  | {
      ok: true;
      contract: typeof MEMORY_CHECKPOINT_CONTRACT;
      record: MemoryRecordView;
      classification: MemoryClassification;
      deduped: boolean;
      evidenceInspect: Pick<
        EvidenceInspectResult,
        'exists' | 'freshness' | 'maySupportClaim' | 'mustRevalidate' | 'path' | 'caseId' | 'artifactId' | 'notes'
      >;
      notes: string[];
      mayTreatAsPassProof: false;
      db: { status: 'ok'; note: string };
    }
  | (MemoryDbFail & { reason?: string; evidenceInspect?: unknown })
> {
  const content = typeof input.content === 'string' ? input.content.trim() : '';
  if (!content) {
    return {
      ok: false,
      error: 'content is required',
      contract: MEMORY_CHECKPOINT_CONTRACT,
      db: { status: 'error', note: 'validation: content is required' },
      reason: 'missing_content',
    };
  }

  const idempotencyKey = input.idempotencyKey?.trim() || null;
  if (idempotencyKey && !/^[A-Za-z0-9_.:-]{1,200}$/.test(idempotencyKey)) {
    return {
      ok: false,
      error: 'invalid idempotency key',
      contract: MEMORY_CHECKPOINT_CONTRACT,
      db: { status: 'error', note: 'validation: invalid idempotency key' },
      reason: 'invalid_idempotency_key',
    };
  }

  const pointer = normalizeEvidencePointer(input);
  if (!evidencePointerPresent(pointer)) {
    return {
      ok: false,
      error:
        'checkpoint REJECTED: evidence pointer required (path|caseId|artifactId|gitRevision). Checkpoint cannot claim live PASS.',
      contract: MEMORY_CHECKPOINT_CONTRACT,
      db: { status: 'error', note: 'validation: evidence pointer missing' },
      reason: 'missing_evidence_pointer',
    };
  }

  let evidenceInspect: Pick<
    EvidenceInspectResult,
    'exists' | 'freshness' | 'maySupportClaim' | 'mustRevalidate' | 'path' | 'caseId' | 'artifactId' | 'notes'
  >;
  if (pointer!.gitRevision) {
    // Git-only evidence: revalidate the full commit hash through the injected
    // local read-only resolver. Do NOT synthesize a fake path/artifact.
    const gitRevision = pointer!.gitRevision;
    if (!deps.resolveGitRevision) {
      return {
        ok: false,
        error:
          'checkpoint REJECTED: git revision evidence requires a read-only revision resolver. Cannot claim live PASS.',
        contract: MEMORY_CHECKPOINT_CONTRACT,
        db: { status: 'error', note: 'validation: missing git revision resolver' },
        reason: 'evidence_pointer_unresolved',
        evidenceInspect: {
          exists: true,
          freshness: 'missing',
          maySupportClaim: false,
          mustRevalidate: true,
          path: null,
          caseId: null,
          artifactId: null,
          notes: ['gitRevision provided but no resolver available'],
        },
      };
    }
    const resolved = await deps.resolveGitRevision(gitRevision);
    if (!resolved.ok) {
      return {
        ok: false,
        error:
          'checkpoint REJECTED: git revision does not resolve. Cannot claim live PASS.',
        contract: MEMORY_CHECKPOINT_CONTRACT,
        db: { status: 'error', note: 'validation: git revision unresolved' },
        reason: 'evidence_pointer_unresolved',
        evidenceInspect: {
          exists: false,
          freshness: 'missing',
          maySupportClaim: false,
          mustRevalidate: true,
          path: null,
          caseId: null,
          artifactId: null,
          notes: [`git revision not found: ${gitRevision}`],
        },
      };
    }
    evidenceInspect = {
      exists: true,
      freshness: 'fresh',
      maySupportClaim: true,
      mustRevalidate: true as const,
      path: null,
      caseId: null,
      artifactId: null,
      notes: [`git revision validated: ${resolved.revision}`],
    } as Pick<EvidenceInspectResult, 'exists' | 'freshness' | 'maySupportClaim' | 'mustRevalidate' | 'path' | 'caseId' | 'artifactId' | 'notes'>;
  } else {
    const inspectFn = deps.inspectEvidence ?? inspectEvidence;
    const inspectDeps: EvidenceInspectDeps = {
      nousRoot: deps.nousRoot,
      artifactRegistry: deps.artifactRegistry ?? {
        getCase: () => null,
      },
      lookupArtifact: deps.lookupArtifact,
    };

    evidenceInspect = await inspectFn(
      {
        path: pointer!.path,
        caseId: pointer!.caseId,
        artifactId: pointer!.artifactId,
        projectSlug: input.projectSlug?.trim() || deps.defaultProjectSlug,
        // historical: we only need resolve/existence; never claim current_state PASS
        claimClass: 'historical',
      },
      inspectDeps,
    );

    if (!checkpointPointerResolves(evidenceInspect)) {
      return {
        ok: false,
        error:
          'checkpoint REJECTED: evidence pointer does not resolve (evidence_inspect missing/exists=false). Cannot claim live PASS.',
        contract: MEMORY_CHECKPOINT_CONTRACT,
        db: { status: 'error', note: 'validation: evidence pointer unresolved' },
        reason: 'evidence_pointer_unresolved',
        evidenceInspect: {
          exists: evidenceInspect.exists,
          freshness: evidenceInspect.freshness,
          path: evidenceInspect.path,
          caseId: evidenceInspect.caseId,
          artifactId: evidenceInspect.artifactId,
          notes: evidenceInspect.notes,
        },
      };
    }
  }

  const projectSlug = (input.projectSlug?.trim() || deps.defaultProjectSlug).slice(0, 80);
  const sessionId = input.sessionId?.trim()?.slice(0, 200) || null;
  const metadata = input.metadata && typeof input.metadata === 'object' ? input.metadata : {};

  return withDbClient(deps, MEMORY_CHECKPOINT_CONTRACT, async (client) => withMemoryTransaction(client, async () => {
    const inserted = await insertValidatedMemoryCheckpointWithClient({
      ...input,
      idempotencyKey: idempotencyKey ?? '',
      projectSlug,
      sessionId: sessionId ?? undefined,
      evidenceFreshness: evidenceInspect.freshness,
    }, deps, client);
    if (!inserted.ok) {
      return {
        ok: false as const,
        error: inserted.error,
        contract: MEMORY_CHECKPOINT_CONTRACT,
        db: {
          status: 'error' as const,
          note: inserted.reason === 'idempotency_conflict'
            ? 'validation: idempotency key reused with changed input'
            : 'validation: invalid checkpoint',
        },
        reason: inserted.reason,
      };
    }

    return {
      ok: true as const,
      contract: MEMORY_CHECKPOINT_CONTRACT,
      record: inserted.record,
      classification: inserted.classification,
      deduped: inserted.deduped,
      evidenceInspect: {
        exists: evidenceInspect.exists,
        freshness: evidenceInspect.freshness,
        maySupportClaim: evidenceInspect.maySupportClaim,
        mustRevalidate: true as const,
        path: evidenceInspect.path,
        caseId: evidenceInspect.caseId,
        artifactId: evidenceInspect.artifactId,
        notes: evidenceInspect.notes,
      },
      notes: [
        MEMORY_CONTINUITY_NOTES,
        'Checkpoint stores evidence pointer only — does not embed evidence blob; does not claim live PASS.',
        `Pointer freshness=${evidenceInspect.freshness}; maySupportClaim=${evidenceInspect.maySupportClaim} (historical support only).`,
        `recordClass=${inserted.classification.recordClass}; isNewDecision=${inserted.classification.isNewDecision}.`,
      ],
      mayTreatAsPassProof: false as const,
      db: { status: 'ok' as const, note: 'db: ok — checkpoint + outbox(postgres/sent)' },
    };
  }));
}
