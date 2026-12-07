import { withNousEventClient } from '../events/store.js';
import {
  isKeyringUnavailableFromEnv,
  readK2Credential,
  resolveK2RuntimeActiveSource,
} from '../security/credential-store.js';
import { DEFAULT_MIN_CALIBRATION_SAMPLES } from './calibration-metrics.js';
import { admitKnowledgeVersion } from './canonical-identity.js';
import { persistKnowledgeCandidateReceipt } from './candidate-receipt-persistence.js';
import { createDurableK2TransportService } from './capsule-dispatch.js';
import {
  createConfiguredK2Adapter,
  type K2AdapterSettings,
} from './k2-adapter-config.js';
import type {
  ActiveCredentialSource,
  CredentialReader,
  JevDispatchMeta,
} from './k2-jev-adapter.js';
import type { BoundedHostDispatchRequest, K2SemanticAdapter } from './k2-transport.js';
import { ELIGIBLE_SOURCE_CLASSES, deriveKnowledgeJobIdentity } from './contracts.js';
import { toSizeBytes } from './job-persistence.js';
import {
  createKnowledgeDispatchService,
  type ClaimedKnowledgeDispatch,
  type KnowledgeDispatchRuntimeDependencies,
  type KnowledgeDispatchService,
} from './knowledge-dispatch-service.js';
import type { NeighborhoodRecord } from './admission-classification.js';

export const KNOWLEDGE_DISPATCH_DEFAULT_LEASE_TTL_MS = 1_800_000;
const MAX_LEASE_TTL_MS = 3_600_000;
const MAX_ATTEMPT = 1_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const JOB_ID_RE = /^job_[0-9a-f]{32}$/;

export type KnowledgeDispatchQueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
  release?(): void;
};

const DISPATCH_COLUMNS = `j.project_id, p.slug AS project_slug,
       eb.artifact_id, j.job_id, j.evidence_id, j.content_digest,
       j.size_bytes, j.source_class, j.schema_version,
       j.lease_holder_id, j.attempts, j.lease_epoch, j.generation,
       j.lease_expires_at,
       eb.claim_id, eb.criterion_id, eb.proof_role,
       eb.anchor_selected_digest, eb.dependency_fingerprint,
       eb.inspector_version, eb.runner_version, eb.contract_version`;

/**
 * Claim priority is deterministic: resume this exact MCP instance's live lease,
 * otherwise take the oldest pending or expired job. The row lock and update live
 * in one statement; the caller's surrounding transaction also binds the K2
 * capsule identity write before commit.
 */
export const KNOWLEDGE_DISPATCH_CLAIM_SQL = `
  WITH candidate AS (
    SELECT j.job_id,
           (j.state = 'leased'
            AND j.lease_holder_id = $2::text
            AND j.lease_expires_at > clock_timestamp()) AS resume_live
      FROM knowledge_jobs j
      JOIN projects p ON p.id = j.project_id
      JOIN evidence_bindings eb
        ON eb.id = j.evidence_id AND eb.project_id = j.project_id
      JOIN artifact_registry ar
        ON ar.id = eb.artifact_id AND ar.project_id = eb.project_id
      JOIN artifact_content_identity aci
        ON aci.id = eb.content_id AND aci.project_id = eb.project_id
      JOIN LATERAL (
        SELECT receipt.anchor_outcome, receipt.body_admitted,
               receipt.ingestion_class
          FROM evidence_admission_receipts receipt
         WHERE receipt.binding_id = eb.id
           AND receipt.project_id = eb.project_id
         ORDER BY receipt.created_at DESC
         LIMIT 1
      ) admission ON TRUE
     WHERE p.slug = $1::text
       AND eb.lifecycle_state = 'current'
       AND ar.lifecycle_state = 'promoted'
       AND ar.payload_deleted_at IS NULL
       AND ar.digest = j.content_digest
       AND ar.size_bytes = j.size_bytes
       AND aci.digest = j.content_digest
       AND aci.size_bytes = j.size_bytes
       AND aci.digest_algorithm = 'sha256'
       AND aci.digest_algorithm_version = '1'
       AND ar.metadata->>'artifactClass' = j.source_class
       AND admission.anchor_outcome = 'current'
       AND admission.body_admitted = true
       AND admission.ingestion_class = 'durable_bounded'
       AND j.state IN ('pending', 'leased')
       AND j.attempts < ${MAX_ATTEMPT}
       AND (
         (j.state = 'leased'
          AND j.lease_holder_id = $2::text
          AND j.lease_expires_at > clock_timestamp())
         OR j.lease_holder_id IS NULL
         OR j.lease_expires_at <= clock_timestamp()
       )
     ORDER BY
       CASE WHEN j.state = 'leased'
                  AND j.lease_holder_id = $2::text
                  AND j.lease_expires_at > clock_timestamp()
            THEN 0 ELSE 1 END,
       j.created_at, j.job_id
     FOR UPDATE OF j SKIP LOCKED
     LIMIT 1
  ), leased AS (
    UPDATE knowledge_jobs j
       SET lease_holder_id = $2::text,
           lease_epoch = CASE WHEN candidate.resume_live
                              THEN j.lease_epoch ELSE j.lease_epoch + 1 END,
           lease_expires_at = CASE WHEN candidate.resume_live
                                   THEN j.lease_expires_at
                                   ELSE clock_timestamp()
                                     + ($3::bigint * interval '1 millisecond') END,
           state = 'leased',
           attempts = CASE WHEN candidate.resume_live
                           THEN j.attempts ELSE j.attempts + 1 END,
           updated_at = clock_timestamp()
      FROM candidate
     WHERE j.job_id = candidate.job_id
       AND (
         (candidate.resume_live
          AND j.lease_holder_id = $2::text
          AND j.lease_expires_at > clock_timestamp())
         OR (NOT candidate.resume_live
             AND (j.lease_holder_id IS NULL
                  OR j.lease_expires_at <= clock_timestamp()))
       )
    RETURNING j.*
  )
  SELECT ${DISPATCH_COLUMNS}
    FROM leased j
    JOIN projects p ON p.id = j.project_id AND p.slug = $1::text
    JOIN evidence_bindings eb
      ON eb.id = j.evidence_id AND eb.project_id = j.project_id
`;

/**
 * Restore is addressed only by the active project and exact capsule identity.
 * The K1 row is pinned for the full submit transaction, and every persisted K2
 * fence must still agree with the live job owned by this MCP instance.
 */
export const KNOWLEDGE_DISPATCH_RESTORE_SQL = `
  SELECT ${DISPATCH_COLUMNS}
    FROM knowledge_capsule_identity kci
    JOIN knowledge_jobs j
      ON j.project_id = kci.project_id AND j.job_id = kci.job_id
    JOIN projects p
      ON p.id = j.project_id AND p.slug = $1::text
    JOIN evidence_bindings eb
      ON eb.id = j.evidence_id AND eb.project_id = j.project_id
    JOIN artifact_registry ar
      ON ar.id = eb.artifact_id AND ar.project_id = eb.project_id
    JOIN artifact_content_identity aci
      ON aci.id = eb.content_id AND aci.project_id = eb.project_id
    JOIN LATERAL (
      SELECT receipt.anchor_outcome, receipt.body_admitted,
             receipt.ingestion_class
        FROM evidence_admission_receipts receipt
       WHERE receipt.binding_id = eb.id
         AND receipt.project_id = eb.project_id
       ORDER BY receipt.created_at DESC
       LIMIT 1
    ) admission ON TRUE
   WHERE kci.capsule_id = $2::text
     AND kci.capsule_digest = $3::text
     AND eb.lifecycle_state = 'current'
     AND ar.lifecycle_state = 'promoted'
     AND ar.payload_deleted_at IS NULL
     AND ar.digest = j.content_digest
     AND ar.size_bytes = j.size_bytes
     AND aci.digest = j.content_digest
     AND aci.size_bytes = j.size_bytes
     AND aci.digest_algorithm = 'sha256'
     AND aci.digest_algorithm_version = '1'
     AND ar.metadata->>'artifactClass' = j.source_class
     AND admission.anchor_outcome = 'current'
     AND admission.body_admitted = true
     AND admission.ingestion_class = 'durable_bounded'
     AND j.state = 'leased'
     AND j.lease_holder_id = $4::text
     AND j.lease_expires_at > clock_timestamp()
     AND kci.lease_id = j.lease_holder_id
     AND kci.attempt = j.attempts
     AND kci.lease_epoch = j.lease_epoch
     AND kci.generation = j.generation
   FOR UPDATE OF j
`;

/** Exact canonical/accepted-alias lookup only. No fuzzy or project-wide scan. */
export const KNOWLEDGE_DISPATCH_NEIGHBORHOOD_SQL = `
  SELECT r.knowledge_id, r.project_id, r.context_id, r.knowledge_kind,
         r.normalized_local_key,
         ARRAY(
           SELECT accepted.normalized_term
             FROM knowledge_aliases accepted
            WHERE accepted.project_id = r.project_id
              AND accepted.context_id = r.context_id
              AND accepted.knowledge_kind = r.knowledge_kind
              AND accepted.target_knowledge_id = r.knowledge_id
              AND accepted.review_state = 'accepted'
            ORDER BY accepted.normalized_term
            LIMIT 32
         ) AS aliases
    FROM knowledge_records r
   WHERE r.project_id = $1::uuid
     AND r.context_id = $2::text
     AND r.knowledge_kind = $3::text
     AND (
       r.normalized_local_key = $4::text
       OR EXISTS (
         SELECT 1
           FROM knowledge_aliases a
          WHERE a.project_id = r.project_id
            AND a.context_id = r.context_id
            AND a.knowledge_kind = r.knowledge_kind
            AND a.target_knowledge_id = r.knowledge_id
            AND a.normalized_term = $4::text
            AND a.review_state = 'accepted'
       )
     )
   ORDER BY r.knowledge_id
   LIMIT 64
`;

/** Complete K1 and advance its restart cursor under the same live lease fence. */
export const KNOWLEDGE_DISPATCH_COMPLETE_SQL = `
  WITH completed AS (
    UPDATE knowledge_jobs
       SET state = 'completed',
           lease_holder_id = NULL,
           lease_expires_at = NULL,
           updated_at = clock_timestamp()
     WHERE job_id = $1::text
       AND project_id = $2::uuid
       AND state = 'leased'
       AND lease_holder_id = $3::text
       AND lease_epoch = $4::int
       AND generation = $5::int
       AND lease_expires_at > clock_timestamp()
    RETURNING project_id, job_id, state
  ), cursor_advanced AS (
    INSERT INTO knowledge_job_cursor (
      project_id, last_job_id, last_completed_at, processed_count
    )
    SELECT project_id, job_id, clock_timestamp(), 1
      FROM completed
    ON CONFLICT (project_id) DO UPDATE
      SET last_job_id = EXCLUDED.last_job_id,
          last_completed_at = EXCLUDED.last_completed_at,
          processed_count = knowledge_job_cursor.processed_count + 1,
          updated_at = clock_timestamp()
    RETURNING project_id
  )
  SELECT completed.state
    FROM completed
    JOIN cursor_advanced USING (project_id)
`;

function toCount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && /^\d{1,15}$/.test(value)) return Number(value);
  return null;
}

function toIso(value: unknown): string | null {
  const timestamp = value instanceof Date ? value.getTime() : Date.parse(String(value ?? ''));
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function toDispatch(row: unknown, holderId: string): ClaimedKnowledgeDispatch | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const value = row as Record<string, unknown>;
  const sizeBytes = toSizeBytes(value.size_bytes);
  const attempt = toCount(value.attempts);
  const leaseEpoch = toCount(value.lease_epoch);
  const generation = toCount(value.generation);
  const expiresAt = toIso(value.lease_expires_at);
  if (
    typeof value.project_id !== 'string' || !UUID_RE.test(value.project_id)
    || typeof value.project_slug !== 'string' || !ID_RE.test(value.project_slug)
    || typeof value.artifact_id !== 'string' || !ID_RE.test(value.artifact_id)
    || typeof value.job_id !== 'string' || !JOB_ID_RE.test(value.job_id)
    || typeof value.evidence_id !== 'string' || !ID_RE.test(value.evidence_id)
    || typeof value.content_digest !== 'string' || !SHA256_RE.test(value.content_digest)
    || sizeBytes === null
    || typeof value.source_class !== 'string'
    || !(ELIGIBLE_SOURCE_CLASSES as readonly string[]).includes(value.source_class)
    || Number(value.schema_version) !== 1
    || value.lease_holder_id !== holderId
    || attempt === null || attempt < 1 || attempt > MAX_ATTEMPT
    || leaseEpoch === null || leaseEpoch < 1
    || generation === null || generation < 1
    || !expiresAt
    || typeof value.claim_id !== 'string' || !ID_RE.test(value.claim_id)
    || typeof value.criterion_id !== 'string' || !ID_RE.test(value.criterion_id)
    || typeof value.proof_role !== 'string' || !ID_RE.test(value.proof_role)
    || typeof value.anchor_selected_digest !== 'string' || !SHA256_RE.test(value.anchor_selected_digest)
    || typeof value.dependency_fingerprint !== 'string' || !SHA256_RE.test(value.dependency_fingerprint)
    || typeof value.inspector_version !== 'string' || !ID_RE.test(value.inspector_version)
    || typeof value.runner_version !== 'string' || !ID_RE.test(value.runner_version)
    || typeof value.contract_version !== 'string' || !ID_RE.test(value.contract_version)
  ) return null;

  const identity = deriveKnowledgeJobIdentity({
    projectId: value.project_id,
    evidenceId: value.evidence_id,
    contentDigest: value.content_digest,
    sizeBytes,
    sourceClass: value.source_class as (typeof ELIGIBLE_SOURCE_CLASSES)[number],
    schemaVersion: 1,
  });
  if (!identity.ok || identity.value.jobId !== value.job_id) return null;

  return {
    projectId: value.project_id,
    projectSlug: value.project_slug,
    artifactId: value.artifact_id,
    job: {
      jobId: value.job_id,
      evidenceId: value.evidence_id,
      contentDigest: value.content_digest,
      sizeBytes,
      sourceClass: value.source_class as (typeof ELIGIBLE_SOURCE_CLASSES)[number],
      schemaVersion: 1,
    },
    lease: {
      jobId: value.job_id,
      projectId: value.project_id,
      leaseId: holderId,
      attempt,
      leaseEpoch,
      generation,
      leaseExpiresAt: expiresAt,
      state: 'leased',
    },
    binding: {
      claimId: value.claim_id,
      criterionId: value.criterion_id,
      proofRole: value.proof_role,
      anchorSelectedDigest: value.anchor_selected_digest,
      dependencyFingerprint: value.dependency_fingerprint,
      inspectorVersion: value.inspector_version,
      runnerVersion: value.runner_version,
      contractVersion: value.contract_version,
    },
  };
}

function toNeighborhood(row: unknown): NeighborhoodRecord | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const value = row as Record<string, unknown>;
  if (
    typeof value.knowledge_id !== 'string'
    || typeof value.project_id !== 'string'
    || typeof value.context_id !== 'string'
    || typeof value.knowledge_kind !== 'string'
    || typeof value.normalized_local_key !== 'string'
    || !Array.isArray(value.aliases)
    || value.aliases.length > 32
    || !value.aliases.every((alias) => typeof alias === 'string')
  ) return null;
  return {
    knowledgeId: value.knowledge_id,
    projectId: value.project_id,
    contextId: value.context_id,
    knowledgeKind: value.knowledge_kind as NeighborhoodRecord['knowledgeKind'],
    localKey: value.normalized_local_key,
    aliases: [...value.aliases],
  };
}

const CLOSED_K2_ADAPTER_REASONS = new Set([
  'binding_unconfigured',
  'keyring_unavailable',
  'calibration_below_threshold',
  'fallback_target_uncalibrated',
  'binding_refused',
]);

export type K2CalibrationReceiptSummary = {
  passed: boolean;
  sampleCount: number;
  nMin?: number | undefined;
};

export type K2FallbackRuntimeConfig = {
  enabled?: boolean | undefined;
  targetSettings: K2AdapterSettings;
  targetCalibration?: K2CalibrationReceiptSummary | null | undefined;
  targetCredentialReader?: CredentialReader | undefined;
};

export type KnowledgeDispatchRuntimeOptions = {
  holderId: string;
  leaseTtlMs?: number;
  credentialReader?: CredentialReader | undefined;
  k2Settings?: K2AdapterSettings | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  requireConfiguredAdapter?: boolean | undefined;
  k2Fallback?: K2FallbackRuntimeConfig | undefined;
};

function hasPassingCalibrationReceipt(
  receipt: K2CalibrationReceiptSummary | null | undefined,
): boolean {
  if (!receipt || receipt.passed !== true) return false;
  const floor =
    typeof receipt.nMin === 'number' && Number.isSafeInteger(receipt.nMin) && receipt.nMin >= 1
      ? receipt.nMin
      : DEFAULT_MIN_CALIBRATION_SAMPLES;
  return (
    typeof receipt.sampleCount === 'number'
    && Number.isSafeInteger(receipt.sampleCount)
    && receipt.sampleCount >= floor
  );
}

export function createPostgresKnowledgeDispatchRuntimeDependencies(
  client: KnowledgeDispatchQueryClient,
  options: KnowledgeDispatchRuntimeOptions,
): KnowledgeDispatchRuntimeDependencies {
  const leaseTtlMs = options.leaseTtlMs ?? KNOWLEDGE_DISPATCH_DEFAULT_LEASE_TTL_MS;
  if (!ID_RE.test(options.holderId)
    || !Number.isSafeInteger(leaseTtlMs)
    || leaseTtlMs <= 0
    || leaseTtlMs > MAX_LEASE_TTL_MS) {
    throw new Error('invalid_knowledge_dispatch_runtime');
  }
  const effectiveEnv = options.env ?? process.env;
  const effectiveReader = options.credentialReader ?? readK2Credential(effectiveEnv);
  let lastDispatchMeta: JevDispatchMeta | undefined;
  let lastClosedAdapterReason: string | undefined;

  const baseAdapter = createConfiguredK2Adapter(effectiveEnv, {
    credentialReader: effectiveReader,
    settings: options.k2Settings,
    onDispatchMeta: (meta) => {
      lastDispatchMeta = meta;
    },
  });

  const fallbackConfig = options.k2Fallback;
  const wrappedAdapter: K2SemanticAdapter | undefined = baseAdapter
    ? {
        async dispatch(request: BoundedHostDispatchRequest) {
          lastClosedAdapterReason = undefined;
          if (isKeyringUnavailableFromEnv(effectiveEnv)) {
            lastClosedAdapterReason = 'keyring_unavailable';
            throw new Error('keyring_unavailable');
          }
          try {
            return await baseAdapter.dispatch(request);
          } catch (primaryErr) {
            const primaryCode =
              primaryErr instanceof Error && CLOSED_K2_ADAPTER_REASONS.has(primaryErr.message)
                ? primaryErr.message
                : undefined;

            if (fallbackConfig?.enabled === true) {
              // Dissent Mitigation 2 / OQ-1: K2 fallback requires a passing calibration
              // receipt (n >= n_min) for the target; otherwise fail closed immediately!
              if (!hasPassingCalibrationReceipt(fallbackConfig.targetCalibration)) {
                lastClosedAdapterReason = 'fallback_target_uncalibrated';
                throw new Error('fallback_target_uncalibrated');
              }
              const fallbackAdapter = createConfiguredK2Adapter(
                {},
                {
                  credentialReader: fallbackConfig.targetCredentialReader ?? effectiveReader,
                  settings: fallbackConfig.targetSettings,
                  onDispatchMeta: (meta) => {
                    lastDispatchMeta = meta;
                  },
                },
              );
              if (!fallbackAdapter) {
                lastClosedAdapterReason = 'binding_unconfigured';
                throw new Error('binding_unconfigured');
              }
              // Max 1 hop on K2 lane: never retry beyond the single calibrated target.
              try {
                return await fallbackAdapter.dispatch(request);
              } catch (fbErr) {
                if (fbErr instanceof Error && CLOSED_K2_ADAPTER_REASONS.has(fbErr.message)) {
                  lastClosedAdapterReason = fbErr.message;
                }
                throw fbErr;
              }
            }

            if (primaryCode !== undefined) {
              lastClosedAdapterReason = primaryCode;
            }
            throw primaryErr;
          }
        },
      }
    : undefined;

  const transport = createDurableK2TransportService({ client, adapter: wrappedAdapter });
  const shouldBindSemanticDispatch =
    wrappedAdapter !== undefined || options.requireConfiguredAdapter === true;

  return {
    async claimNext(projectSlug) {
      const result = await client.query(KNOWLEDGE_DISPATCH_CLAIM_SQL, [
        projectSlug,
        options.holderId,
        leaseTtlMs,
      ]);
      const row = result.rows?.[0];
      if (!row) return null;
      const dispatch = toDispatch(row, options.holderId);
      if (!dispatch) throw new Error('invalid_knowledge_dispatch_row');
      return dispatch;
    },
    handOff: (request) => transport.handOffCapsuleToHost(request),
    ...(shouldBindSemanticDispatch
      ? {
          dispatchSemantic: async (request: Parameters<typeof transport.dispatch>[0]) => {
            if (isKeyringUnavailableFromEnv(effectiveEnv)) {
              return {
                status: 'unavailable' as const,
                contractVersion: 'k2_transport/v1' as const,
                reason: 'keyring_unavailable' as unknown as 'adapter_unavailable',
              };
            }
            if (!wrappedAdapter) {
              return {
                status: 'unavailable' as const,
                contractVersion: 'k2_transport/v1' as const,
                reason: 'binding_unconfigured' as unknown as 'adapter_unavailable',
              };
            }
            const outcome = await transport.dispatch(request);
            if (
              outcome.status === 'rejected'
              && outcome.reason === 'adapter_failed'
              && lastClosedAdapterReason !== undefined
            ) {
              return {
                ...outcome,
                reason: lastClosedAdapterReason as typeof outcome.reason,
              };
            }
            return outcome;
          },
        }
      : {}),
    readDispatchReceiptMeta: () => {
      const activeSource: ActiveCredentialSource =
        lastDispatchMeta?.activeSource ?? resolveK2RuntimeActiveSource(effectiveEnv);
      return {
        activeSource,
        ...(lastDispatchMeta?.choiceReasonCode !== undefined
          ? { choiceReasonCode: lastDispatchMeta.choiceReasonCode }
          : {}),
      };
    },
    async restore(projectSlug, capsuleId, capsuleDigest) {
      const result = await client.query(KNOWLEDGE_DISPATCH_RESTORE_SQL, [
        projectSlug,
        capsuleId,
        capsuleDigest,
        options.holderId,
      ]);
      return toDispatch(result.rows?.[0], options.holderId);
    },
    validate: (input) => transport.validateDeliveredResult(input),
    async readNeighborhood(input) {
      const result = await client.query(KNOWLEDGE_DISPATCH_NEIGHBORHOOD_SQL, [
        input.projectId,
        input.contextId,
        input.knowledgeKind,
        input.localKey,
      ]);
      const records: NeighborhoodRecord[] = [];
      for (const row of result.rows ?? []) {
        const record = toNeighborhood(row);
        if (!record) throw new Error('invalid_knowledge_neighborhood');
        records.push(record);
      }
      return records;
    },
    admit: (candidate) => admitKnowledgeVersion(client, candidate),
    recordCandidate: (receipt) => persistKnowledgeCandidateReceipt(client, receipt),
    async complete(claim) {
      const result = await client.query(KNOWLEDGE_DISPATCH_COMPLETE_SQL, [
        claim.job.jobId,
        claim.projectId,
        claim.lease.leaseId,
        claim.lease.leaseEpoch,
        claim.lease.generation,
      ]);
      return result.rows?.[0]?.state === 'completed'
        ? { ok: true, state: 'completed' }
        : { ok: false, error: 'lease_stale' };
    },
  };
}

type RuntimeFactory = (
  client: KnowledgeDispatchQueryClient,
  options: KnowledgeDispatchRuntimeOptions,
) => KnowledgeDispatchRuntimeDependencies;

type ServiceFactory = (deps: KnowledgeDispatchRuntimeDependencies) => KnowledgeDispatchService;

export function createPostgresKnowledgeDispatchDependencies(options: {
  holderId: string;
  databaseUrl?: string;
  leaseTtlMs?: number;
  client?: KnowledgeDispatchQueryClient;
  runtimeFactory?: RuntimeFactory;
  serviceFactory?: ServiceFactory;
  credentialReader?: CredentialReader | undefined;
  k2Settings?: K2AdapterSettings | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  requireConfiguredAdapter?: boolean | undefined;
  k2Fallback?: K2FallbackRuntimeConfig | undefined;
}) {
  const runtimeFactory = options.runtimeFactory ?? createPostgresKnowledgeDispatchRuntimeDependencies;
  const serviceFactory = options.serviceFactory ?? createKnowledgeDispatchService;
  const buildRuntimeOptions = (): KnowledgeDispatchRuntimeOptions => ({
    holderId: options.holderId,
    ...(options.leaseTtlMs === undefined ? {} : { leaseTtlMs: options.leaseTtlMs }),
    ...(options.credentialReader === undefined ? {} : { credentialReader: options.credentialReader }),
    ...(options.k2Settings === undefined ? {} : { k2Settings: options.k2Settings }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.requireConfiguredAdapter === undefined
      ? {}
      : { requireConfiguredAdapter: options.requireConfiguredAdapter }),
    ...(options.k2Fallback === undefined ? {} : { k2Fallback: options.k2Fallback }),
  });

  return {
    async claim(projectSlug: string) {
      const result = await withNousEventClient(async (client) => {
        await client.query('BEGIN');
        try {
          const service = serviceFactory(runtimeFactory(client, buildRuntimeOptions()));
          const outcome = await service.claim(projectSlug);
          await client.query(outcome.status === 'claimed' ? 'COMMIT' : 'ROLLBACK');
          return outcome;
        } catch {
          await client.query('ROLLBACK').catch(() => undefined);
          return { status: 'rejected' as const, reason: 'dispatch_failed' };
        }
      }, options.databaseUrl ?? '', options.client);
      return result.ok
        ? result.value
        : { status: 'rejected' as const, reason: 'dispatch_failed' };
    },
    async submit(
      projectSlug: string,
      input: { capsuleId: string; capsuleDigest: string; result: unknown },
    ) {
      const result = await withNousEventClient(async (client) => {
        await client.query('BEGIN');
        try {
          const service = serviceFactory(runtimeFactory(client, buildRuntimeOptions()));
          const outcome = await service.submit(projectSlug, input);
          await client.query(outcome.status === 'accepted' ? 'COMMIT' : 'ROLLBACK');
          return outcome;
        } catch {
          await client.query('ROLLBACK').catch(() => undefined);
          return { status: 'rejected' as const, reason: 'dispatch_failed' };
        }
      }, options.databaseUrl ?? '', options.client);
      return result.ok
        ? result.value
        : { status: 'rejected' as const, reason: 'dispatch_failed' };
    },
  };
}
