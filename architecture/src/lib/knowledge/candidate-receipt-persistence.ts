import {
  ADMISSION_CLASSES,
} from './admission-classification.js';
import type {
  CandidateReceiptResult,
  KnowledgeCandidateReceipt,
} from './knowledge-dispatch-service.js';
import {
  REVIEW_REQUEST_KINDS,
  REVIEW_REQUEST_REASONS,
} from './result-validation.js';

export const KNOWLEDGE_CANDIDATE_RECEIPT_COLUMNS = [
  'project_id', 'job_id', 'operation_id', 'proposal_id',
  'knowledge_id', 'version_no', 'capsule_id',
  'classification', 'requires_review', 'review_kind', 'review_reason',
  'dependencies', 'governing_decision_ids', 'authority_granted',
  'recorded_at',
] as const;

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const JOB_ID_RE = /^job_[0-9a-f]{32}$/;
const CAPSULE_ID_RE = /^kcap_[0-9a-f]{32}$/;
const KNOWLEDGE_ID_RE = /^know_[0-9a-f]{32}$/;
const MAX_IDS = 32;

function validIds(value: unknown): value is string[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype
    || value.length > MAX_IDS) return false;
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || !ID_RE.test(item) || seen.has(item)) return false;
    seen.add(item);
  }
  return true;
}

function validReceipt(value: unknown): value is KnowledgeCandidateReceipt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  if (
    typeof item.projectId !== 'string' || !UUID_RE.test(item.projectId)
    || typeof item.jobId !== 'string' || !JOB_ID_RE.test(item.jobId)
    || typeof item.operationId !== 'string' || !ID_RE.test(item.operationId)
    || typeof item.proposalId !== 'string' || !ID_RE.test(item.proposalId)
    || typeof item.knowledgeId !== 'string' || !KNOWLEDGE_ID_RE.test(item.knowledgeId)
    || typeof item.versionNo !== 'number' || !Number.isSafeInteger(item.versionNo)
    || item.versionNo < 1 || item.versionNo > 10_000
    || typeof item.capsuleId !== 'string' || !CAPSULE_ID_RE.test(item.capsuleId)
    || !(ADMISSION_CLASSES as readonly unknown[]).includes(item.classification)
    || typeof item.requiresReview !== 'boolean'
    || item.authorityGranted !== false
    || !validIds(item.dependencies)
    || !validIds(item.governingDecisionIds)
  ) return false;

  const request = item.reviewRequest;
  if (request === undefined) return true;
  if (!request || typeof request !== 'object' || Array.isArray(request)) return false;
  const review = request as Record<string, unknown>;
  return Object.keys(review).length === 2
    && (REVIEW_REQUEST_KINDS as readonly unknown[]).includes(review.kind)
    && (REVIEW_REQUEST_REASONS as readonly unknown[]).includes(review.reason);
}

function sameArray(left: unknown, right: string[]): boolean {
  return Array.isArray(left)
    && left.length === right.length
    && left.every((value, index) => value === right[index]);
}

export async function persistKnowledgeCandidateReceipt(
  client: QueryClient,
  receipt: KnowledgeCandidateReceipt,
): Promise<CandidateReceiptResult> {
  if (!validReceipt(receipt)) {
    return { ok: false, error: 'invalid_candidate_receipt' };
  }
  const params = [
    receipt.projectId,
    receipt.jobId,
    receipt.operationId,
    receipt.proposalId,
    receipt.knowledgeId,
    receipt.versionNo,
    receipt.capsuleId,
    receipt.classification,
    receipt.requiresReview,
    receipt.reviewRequest?.kind ?? null,
    receipt.reviewRequest?.reason ?? null,
    receipt.dependencies,
    receipt.governingDecisionIds,
    false,
  ];
  try {
    const inserted = await client.query(
      `INSERT INTO knowledge_candidate_receipts (
         project_id, job_id, operation_id, proposal_id,
         knowledge_id, version_no, capsule_id,
         classification, requires_review, review_kind, review_reason,
         dependencies, governing_decision_ids, authority_granted
       ) VALUES (
         $1::uuid,$2::text,$3::text,$4::text,
         $5::text,$6::int,$7::text,
         $8::text,$9::boolean,$10::text,$11::text,
         $12::text[],$13::text[],$14::boolean
       )
       ON CONFLICT (project_id, job_id, operation_id, proposal_id) DO NOTHING
       RETURNING true AS inserted`,
      params,
    );
    if (inserted.rows?.[0]?.inserted === true) {
      return { ok: true, status: 'recorded' };
    }
    const existing = await client.query(
      `SELECT knowledge_id, version_no, capsule_id, classification,
              requires_review, review_kind, review_reason,
              dependencies, governing_decision_ids, authority_granted
         FROM knowledge_candidate_receipts
        WHERE project_id = $1::uuid AND job_id = $2::text
          AND operation_id = $3::text AND proposal_id = $4::text`,
      [receipt.projectId, receipt.jobId, receipt.operationId, receipt.proposalId],
    );
    const row = existing.rows?.[0];
    if (
      row
      && row.knowledge_id === receipt.knowledgeId
      && Number(row.version_no) === receipt.versionNo
      && row.capsule_id === receipt.capsuleId
      && row.classification === receipt.classification
      && row.requires_review === receipt.requiresReview
      && (row.review_kind ?? null) === (receipt.reviewRequest?.kind ?? null)
      && (row.review_reason ?? null) === (receipt.reviewRequest?.reason ?? null)
      && sameArray(row.dependencies, receipt.dependencies)
      && sameArray(row.governing_decision_ids, receipt.governingDecisionIds)
      && row.authority_granted === false
    ) {
      return { ok: true, status: 'duplicate' };
    }
    return { ok: false, error: 'candidate_receipt_conflict' };
  } catch {
    return { ok: false, error: 'record_failed' };
  }
}
