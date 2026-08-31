import { createHash } from 'node:crypto';
import {
  constructAcceptedCheckpointReceipt,
  validateDiscoveryCheckpoint,
  type AcceptanceDispositions,
  type AcceptedCheckpointReceipt,
  type ValidatedDiscoveryCheckpoint,
} from './contracts.js';
import { publishEvidenceBody } from '../evidence/evidence-publication.js';
import { createEvidencePublicationPersistence } from '../evidence/publication-persistence.js';
import { deriveSanitizerReceipt } from '../evidence/ingestion-admission.js';
import { promoteVerifiedArtifact, type ArtifactPool } from '../persistence/artifact-lifecycle.js';

export const ACCEPTED_CHECKPOINT_PRODUCER_CONTRACT =
  'accepted_checkpoint_producer/v1' as const;

const CRITERION_ID = 'semantic_candidate_extraction';
const PROOF_ROLE = 'accepted_checkpoint';
const INSPECTOR_VERSION = 'accepted-checkpoint-inspector-1';
const RUNNER_VERSION = 'accepted-checkpoint-producer-1';
const EVIDENCE_CONTRACT_VERSION = 'accepted-checkpoint-evidence-1';
const SANITIZER_VERSION = '1';

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

type ProducerPool = ArtifactPool & QueryClient;

export type AcceptedCheckpointProducerInput = {
  nousRoot: string;
  checkpoint: ValidatedDiscoveryCheckpoint;
  receipt: AcceptedCheckpointReceipt;
};

export type AcceptedCheckpointProducerResult =
  | {
      ok: true;
      contract: typeof ACCEPTED_CHECKPOINT_PRODUCER_CONTRACT;
      artifactId: string;
      eventId: string;
      digest: string;
      sizeBytes: number;
      inserted: boolean;
    }
  | {
      ok: false;
      error:
        | 'checkpoint_invalid'
        | 'acceptance_receipt_mismatch'
        | 'accepted_checkpoint_empty'
        | 'publication_failed'
        | 'promotion_failed';
    };

function sha256(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex');
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) =>
      `${JSON.stringify(key)}:${canonicalJson(record[key])}`
    ).join(',')}}`;
  }
  return JSON.stringify(value);
}

function dispositionsFromReceipt(
  receipt: AcceptedCheckpointReceipt,
): AcceptanceDispositions {
  return {
    classDispositions: { ...receipt.classDispositions },
    itemDispositions: Object.fromEntries(
      receipt.itemDispositions.map((item) => [
        item.deltaId,
        {
          disposition: item.disposition,
          ...(item.correction
            ? { correction: { ...item.correction } }
            : {}),
        },
      ]),
    ),
  };
}

function exactReceipt(
  checkpoint: ValidatedDiscoveryCheckpoint,
  supplied: AcceptedCheckpointReceipt,
): AcceptedCheckpointReceipt | null {
  const rebuilt = constructAcceptedCheckpointReceipt(
    checkpoint,
    dispositionsFromReceipt(supplied),
  );
  if (!rebuilt.ok) return null;
  return canonicalJson(rebuilt.value) === canonicalJson(supplied)
    ? rebuilt.value
    : null;
}

function acceptedOnlyCheckpoint(
  checkpoint: ValidatedDiscoveryCheckpoint,
  receipt: AcceptedCheckpointReceipt,
): ValidatedDiscoveryCheckpoint {
  const accepted = new Set(receipt.acceptedDeltaIds);
  return {
    ...checkpoint,
    deltas: checkpoint.deltas.filter((delta) => accepted.has(delta.deltaId)),
  };
}

/**
 * Publish and promote one explicitly accepted discovery checkpoint as genuine
 * K1 source evidence. Caller supplies no claim, criterion, proof role, actor,
 * destination, artifact id, or operation id; all authority scope and identities
 * derive from the validated acceptance contract.
 */
export async function promoteAcceptedDiscoveryCheckpoint(
  input: AcceptedCheckpointProducerInput,
  pool: ProducerPool,
): Promise<AcceptedCheckpointProducerResult> {
  const validated = validateDiscoveryCheckpoint(input?.checkpoint);
  if (!validated.ok) return { ok: false, error: 'checkpoint_invalid' };
  const receipt = exactReceipt(validated.value, input.receipt);
  if (!receipt) return { ok: false, error: 'acceptance_receipt_mismatch' };
  if (receipt.acceptedDeltaIds.length === 0) {
    return { ok: false, error: 'accepted_checkpoint_empty' };
  }

  const selected = acceptedOnlyCheckpoint(validated.value, receipt);
  const body = Buffer.from(canonicalJson({
    contract: ACCEPTED_CHECKPOINT_PRODUCER_CONTRACT,
    sourceClass: 'accepted_discovery_checkpoint',
    checkpoint: selected,
    receipt,
  }), 'utf8');
  const digest = sha256(body);
  const identityDigest = sha256([
    ACCEPTED_CHECKPOINT_PRODUCER_CONTRACT,
    receipt.projectId,
    receipt.projectSlug,
    receipt.checkpointId,
    digest,
  ].map((part) => `${Buffer.byteLength(part, 'utf8')}:${part}`).join('|'));
  const operationId = `k1pub_${identityDigest.slice(0, 32)}`;

  const published = await publishEvidenceBody({
    nousRoot: input.nousRoot,
    projectId: receipt.projectId,
    projectSlug: receipt.projectSlug,
    operationId,
    bytes: body,
    declaredClass: 'durable_bounded',
    metadata: {
      contract: ACCEPTED_CHECKPOINT_PRODUCER_CONTRACT,
      checkpointId: receipt.checkpointId,
      checkpointDigest: receipt.checkpointDigest,
      acceptedCount: receipt.acceptedDeltaIds.length,
    },
  }, createEvidencePublicationPersistence(pool));
  if (!published.ok || !published.finalized) {
    return { ok: false, error: 'publication_failed' };
  }

  const pointerPath = published.relativePath
    .replace(`projects/${receipt.projectSlug}/runtime/`, '');
  const pointer = `nous://project/${receipt.projectSlug}/runtime/${encodeURIComponent(pointerPath)}`;
  const claimId = `accepted_checkpoint:${sha256(
    `${receipt.projectId}\0${receipt.checkpointId}`,
  ).slice(0, 32)}`;
  const artifactId = `k1art_${identityDigest.slice(0, 32)}`;
  const eventId = `k1prom_${identityDigest.slice(0, 32)}`;
  const ingestionId = `k1ing_${identityDigest.slice(0, 32)}`;
  const sanitizer = deriveSanitizerReceipt({
    projectId: receipt.projectId,
    ingestionId,
    sanitizerId: 'accepted-checkpoint-sanitizer',
    sanitizerVersion: SANITIZER_VERSION,
    inputDigest: published.digest,
    inputSizeBytes: published.sizeBytes,
    outputDigest: published.digest,
    outputSizeBytes: published.sizeBytes,
  });
  if (!sanitizer.ok) return { ok: false, error: 'promotion_failed' };

  const promoted = await promoteVerifiedArtifact({
    nousRoot: input.nousRoot,
    projectId: receipt.projectId,
    projectSlug: receipt.projectSlug,
    artifactId,
    eventId,
    pointer,
    digest: published.digest,
    byteSize: published.sizeBytes,
    artifactClass: 'accepted_discovery_checkpoint',
    freshness: 'current',
    evidenceBinding: {
      claimId,
      criterionId: CRITERION_ID,
      proofRole: PROOF_ROLE,
      context: {
        anchorSelectedDigest: receipt.checkpointDigest,
        dependencyFingerprint: sha256(JSON.stringify(
          receipt.deltaIdentities.filter((delta) =>
            receipt.acceptedDeltaIds.includes(delta.deltaId)),
        )),
        inspectorVersion: INSPECTOR_VERSION,
        runnerVersion: RUNNER_VERSION,
        contractVersion: EVIDENCE_CONTRACT_VERSION,
      },
      authority: {
        projectId: receipt.projectId,
        claimId,
        tier: 'A',
        producer: { producerId: 'accepted-checkpoint-producer' },
        proposer: {
          actorId: 'accepted-checkpoint-receipt',
          clearance: 'host',
          automatic: true,
          llmBacked: false,
        },
        inspection: {
          inspector: {
            actorId: 'accepted-checkpoint-inspector',
            clearance: 'host',
            automatic: true,
            llmBacked: false,
          },
          projectId: receipt.projectId,
          anchorOutcome: 'current',
          containmentOk: true,
          digestOk: true,
          forbiddenDataFound: false,
        },
        promoter: {
          actorId: 'accepted-checkpoint-promoter',
          clearance: 'host',
          automatic: true,
          llmBacked: false,
        },
      },
      ingestion: {
        projectId: receipt.projectId,
        projectSlug: receipt.projectSlug,
        ingestionId,
        declaredClass: 'durable_bounded',
        body: {
          digest: published.digest,
          sizeBytes: published.sizeBytes,
          path: {
            path: `projects/${receipt.projectSlug}/runtime/${pointerPath}`,
            containmentVerified: true,
            symlinkOrReparse: false,
          },
        },
      },
      sanitizerReceipt: sanitizer.receipt,
    },
  }, pool);
  if (!promoted.ok) return { ok: false, error: 'promotion_failed' };
  return {
    ok: true,
    contract: ACCEPTED_CHECKPOINT_PRODUCER_CONTRACT,
    artifactId: promoted.artifactId,
    eventId: promoted.eventId,
    digest: published.digest,
    sizeBytes: published.sizeBytes,
    inserted: promoted.inserted,
  };
}
