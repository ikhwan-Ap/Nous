/**
 * E1-c: Run receipt identity — separates operation identity (idempotency key +
 * validated input digest) and run receipt identity (run/capsule/generation +
 * binding) from artifact content identity and artifact registration identity.
 *
 * Evidence spec §7:
 *   operation identity = stable idempotency key + validated input digest
 *   run receipt identity = trusted run/capsule/generation identity + binding identity
 *
 * Bounded typed metadata only: no raw bodies, prompts, source, stdout/stderr,
 * paths beyond existing canonical pointers, secrets, or arbitrary JSON escape
 * fields. The receipt stores only identity references and bounded run metadata.
 */

import { createHash } from 'crypto';
import { ID_RE } from '../lifecycle/contracts.js';

export type ArtifactQueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
  release?(): void;
};

/** Signal for "the stable receipt id maps to a different operation identity". */
export class OperationIdentityConflictError extends Error {
  constructor() {
    super('operation_identity_conflict');
    this.name = 'OperationIdentityConflictError';
  }
}

/** Bounded validated inputs — the operation's validated contract, not raw bytes. */
export type ValidatedOperationInput = {
  projectId: string;
  pointer: string;
  digest: string;
  byteSize: number;
  artifactClass: string;
  freshness: string;
};

/** Full receipt input including run identity and artifact binding. */
export type RunReceiptInput = ValidatedOperationInput & {
  operationIdempotencyKey: string;
  artifactId: string | null;
  contentId: string | null;
  runId?: string | null;
  generation?: number;
};

export type RunReceiptResult =
  | { ok: true; receiptId: string; status: 'registered' | 'deduped' }
  | { ok: false; error: string };

/**
 * Validated input digest: sha256 of length-prefixed validated operation inputs.
 *
 * This is NOT the artifact content digest. It is a digest over the validated
 * operation parameters (projectId, pointer, content digest, byteSize, class,
 * freshness) that classifies whether two operations have the same validated
 * input. Changed validated input produces a distinct operation identity.
 *
 * Length-prefixed parts prevent ambiguity between concatenated segments.
 */
export function computeValidatedInputDigest(input: ValidatedOperationInput): string {
  const part = (value: string): string => `${value.length}:${value}`;
  const key = [
    part(input.projectId),
    part(input.pointer),
    part(input.digest),
    part(String(input.byteSize)),
    part(input.artifactClass),
    part(input.freshness),
  ].join('|');
  return `sha256:${createHash('sha256').update(key).digest('hex')}`;
}

/**
 * Stable receipt id derived from the operation identity (idempotency key +
 * validated input digest). This is distinct from the artifact id, content id,
 * and event id — the receipt identity must not collapse any of those.
 */
export function runReceiptId(operationIdempotencyKey: string, validatedInputDigest: string): string {
  const key = `${operationIdempotencyKey}\0${validatedInputDigest}`;
  return `rcpt_${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
}

/** Count of newly inserted rows, tolerant of pg (rowCount) and fake clients (rows). */
function insertedCountOf(result: any): number {
  return Number(result?.rowCount ?? result?.rows?.length ?? 0);
}

/** Public return boundary is deliberately bounded: only stable codes escape. */
function boundedReceiptError(error: unknown): string {
  if (error instanceof OperationIdentityConflictError) return 'operation_identity_conflict';
  return 'run_receipt_failed';
}

/**
 * Validate the receipt input shape before any SQL. Mirrors the bounded
 * validations already applied to artifact pointer registration.
 */
function validReceiptInput(input: RunReceiptInput): boolean {
  if (!input || typeof input !== 'object') return false;
  if (!ID_RE.test(input.operationIdempotencyKey)) return false;
  if (!ID_RE.test(input.projectId)) return false;
  if (typeof input.pointer !== 'string' || input.pointer.length === 0 || input.pointer.length > 2048) return false;
  if (!/^[0-9a-f]{64}$/.test(input.digest)) return false;
  if (!Number.isSafeInteger(input.byteSize) || input.byteSize < 0 || input.byteSize > 256 * 1024) return false;
  if (!/^[a-z_]{1,40}$/.test(input.artifactClass)) return false;
  if (input.freshness !== 'current' && input.freshness !== 'stale_risk') return false;
  // Bindings are required fields: an absent one must be an explicit null, not a
  // missing property. Untyped callers omitting the key would otherwise persist a
  // silently unbound receipt instead of failing closed.
  if (input.artifactId !== null && (typeof input.artifactId !== 'string' || !ID_RE.test(input.artifactId))) return false;
  if (input.contentId !== null && (typeof input.contentId !== 'string' || !ID_RE.test(input.contentId))) return false;
  // runId and generation are genuinely optional; undefined takes the documented default.
  if (input.runId !== undefined && input.runId !== null) {
    if (typeof input.runId !== 'string' || !ID_RE.test(input.runId)) return false;
  }
  const generation = input.generation ?? 0;
  if (!Number.isSafeInteger(generation) || generation < 0) return false;
  return true;
}

/**
 * Persist a run receipt inside the caller's already-open transaction.
 *
 * The receipt identity is derived from the operation identity (idempotency key
 * + validated input digest). Exact reruns deduplicate via ON CONFLICT (id) DO
 * NOTHING. Changed validated input with a different idempotency key creates a
 * distinct receipt. Changed validated input with the SAME idempotency key is
 * detected by the event-identity assertion in the promotion path (the event
 * conflicts first), so the receipt never commits with a mismatched digest.
 */
export async function persistRunReceipt(
  client: ArtifactQueryClient,
  input: RunReceiptInput,
): Promise<RunReceiptResult> {
  if (!validReceiptInput(input)) return { ok: false, error: 'invalid_receipt_input' };
  try {
    const validatedDigest = computeValidatedInputDigest(input);
    const receiptId = runReceiptId(input.operationIdempotencyKey, validatedDigest);
    const inserted = await client.query(
      `INSERT INTO artifact_run_receipts (
         id, project_id, operation_idempotency_key, validated_input_digest,
         run_id, generation, artifact_id, content_id
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [
        receiptId,
        input.projectId,
        input.operationIdempotencyKey,
        validatedDigest,
        input.runId ?? null,
        input.generation ?? 0,
        input.artifactId,
        input.contentId,
      ],
    );
    return {
      ok: true,
      receiptId,
      status: insertedCountOf(inserted) ? 'registered' : 'deduped',
    };
  } catch (error) {
    return { ok: false, error: boundedReceiptError(error) };
  }
}

/**
 * Assert an existing receipt row carries the identity we derived it from.
 * Exact retries pass through; a tampered/conflicting row is surfaced instead
 * of being silently overwritten.
 */
export async function assertRunReceiptIdentity(
  client: ArtifactQueryClient,
  input: RunReceiptInput,
): Promise<void> {
  const validatedDigest = computeValidatedInputDigest(input);
  const result = await client.query(
    `SELECT operation_idempotency_key, validated_input_digest, run_id, generation,
            artifact_id, content_id
       FROM artifact_run_receipts
      WHERE operation_idempotency_key = $1 AND validated_input_digest = $2`,
    [input.operationIdempotencyKey, validatedDigest],
  );
  const row = result.rows[0];
  if (!row) throw new OperationIdentityConflictError();
  if (
    String(row.operation_idempotency_key) !== input.operationIdempotencyKey
    || String(row.validated_input_digest) !== validatedDigest
    || (row.artifact_id != null ? String(row.artifact_id) : null) !== (input.artifactId ?? null)
    || (row.content_id != null ? String(row.content_id) : null) !== (input.contentId ?? null)
    || (row.run_id != null ? String(row.run_id) : null) !== (input.runId ?? null)
    || Number(row.generation) !== (input.generation ?? 0)
  ) {
    throw new OperationIdentityConflictError();
  }
}
