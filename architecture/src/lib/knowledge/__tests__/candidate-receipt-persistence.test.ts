import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  KNOWLEDGE_CANDIDATE_RECEIPT_COLUMNS,
  persistKnowledgeCandidateReceipt,
} from '../candidate-receipt-persistence.js';
import type { KnowledgeCandidateReceipt } from '../knowledge-dispatch-service.js';

const receipt: KnowledgeCandidateReceipt = {
  projectId: '11111111-1111-4111-8111-111111111111',
  knowledgeId: `know_${'1'.repeat(32)}`,
  versionNo: 1,
  proposalId: 'proposal-1',
  jobId: `job_${'2'.repeat(32)}`,
  operationId: 'knowledge_dispatch_1234',
  capsuleId: `kcap_${'3'.repeat(32)}`,
  dependencies: ['evidence-1'],
  governingDecisionIds: ['DEC-001'],
  requiresReview: true,
  reviewRequest: {
    kind: 'approval_requested',
    reason: 'normative_choice',
  },
  classification: 'new_concept',
  authorityGranted: false,
};

test('candidate receipt migration is forward-only, append-only, and authority-false', () => {
  const sql = readFileSync(
    new URL('../../../../db/migrations/2026-09-13_knowledge_candidate_receipts.sql', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(sql, /DROP\s+TABLE|DROP\s+COLUMN|ALTER\s+COLUMN|TRUNCATE/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS knowledge_candidate_receipts/);
  assert.match(sql, /CHECK \(authority_granted = false\)/);
  assert.match(sql, /BEFORE UPDATE OR DELETE ON knowledge_candidate_receipts/);
  assert.match(sql, /REFERENCES knowledge_record_versions \(knowledge_id, version_no\)/);
  assert.match(sql, /REFERENCES knowledge_capsule_identity \(project_id, job_id, operation_id\)/);
  assert.match(sql, /IF value IS NULL\s+OR value !~/);
  assert.doesNotMatch(
    sql,
    /knowledge_bounded_identity_array_valid\s*\(\s*values\s+TEXT\[\]\s*\)/i,
    'PostgreSQL reserves VALUES; the migration function parameter must not use it',
  );
  assert.doesNotMatch(
    sql,
    /^\s*(?:raw_\w+|source_body|content|body|prompt|transcript|stdout|stderr|payload|credential|path)\s+(?:TEXT|CHAR|VARCHAR|BYTEA|JSONB?)/im,
  );
});

test('candidate receipt manifest is bounded identity and closed attention only', () => {
  assert.deepEqual(KNOWLEDGE_CANDIDATE_RECEIPT_COLUMNS, [
    'project_id', 'job_id', 'operation_id', 'proposal_id',
    'knowledge_id', 'version_no', 'capsule_id',
    'classification', 'requires_review', 'review_kind', 'review_reason',
    'dependencies', 'governing_decision_ids', 'authority_granted',
    'recorded_at',
  ]);
  for (const column of KNOWLEDGE_CANDIDATE_RECEIPT_COLUMNS) {
    assert.doesNotMatch(
      column,
      /prompt|transcript|stdout|stderr|source_body|raw|provider|model|credential|secret|password|path|payload/i,
    );
  }
});

test('candidate receipt inserts exact bounded fields and keeps authority false', async () => {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      return { rows: [{ inserted: true }] };
    },
  };

  assert.deepEqual(
    await persistKnowledgeCandidateReceipt(client, receipt),
    { ok: true, status: 'recorded' },
  );
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.sql, /INSERT INTO knowledge_candidate_receipts/);
  assert.match(calls[0]!.sql, /ON CONFLICT \(project_id, job_id, operation_id, proposal_id\) DO NOTHING/);
  assert.deepEqual(calls[0]!.params, [
    receipt.projectId,
    receipt.jobId,
    receipt.operationId,
    receipt.proposalId,
    receipt.knowledgeId,
    receipt.versionNo,
    receipt.capsuleId,
    receipt.classification,
    receipt.requiresReview,
    receipt.reviewRequest?.kind,
    receipt.reviewRequest?.reason,
    receipt.dependencies,
    receipt.governingDecisionIds,
    false,
  ]);
});

test('candidate receipt refuses authority, malformed attention, and oversized arrays before SQL', async () => {
  let queries = 0;
  const client = {
    query: async () => {
      queries += 1;
      return { rows: [] };
    },
  };
  for (const bad of [
    { ...receipt, authorityGranted: true },
    { ...receipt, reviewRequest: { kind: 'approved', reason: 'normative_choice' } },
    { ...receipt, dependencies: Array.from({ length: 33 }, (_, i) => `dep-${i}`) },
    { ...receipt, governingDecisionIds: ['DEC-001', 'DEC-001'] },
  ]) {
    assert.deepEqual(
      await persistKnowledgeCandidateReceipt(client, bad as never),
      { ok: false, error: 'invalid_candidate_receipt' },
    );
  }
  assert.equal(queries, 0);
});

test('candidate receipt exact retry is inert and a conflicting operation is refused', async () => {
  const duplicateClient = {
    query: async (sql: string) => {
      if (/INSERT INTO/.test(sql)) return { rows: [] };
      return {
        rows: [{
          knowledge_id: receipt.knowledgeId,
          version_no: receipt.versionNo,
          capsule_id: receipt.capsuleId,
          classification: receipt.classification,
          requires_review: receipt.requiresReview,
          review_kind: receipt.reviewRequest?.kind,
          review_reason: receipt.reviewRequest?.reason,
          dependencies: receipt.dependencies,
          governing_decision_ids: receipt.governingDecisionIds,
          authority_granted: false,
        }],
      };
    },
  };
  assert.deepEqual(
    await persistKnowledgeCandidateReceipt(duplicateClient, receipt),
    { ok: true, status: 'duplicate' },
  );

  const conflictClient = {
    query: async (sql: string) => {
      if (/INSERT INTO/.test(sql)) return { rows: [] };
      return {
        rows: [{
          knowledge_id: receipt.knowledgeId,
          version_no: receipt.versionNo,
          capsule_id: receipt.capsuleId,
          classification: 'conflict_or_ambiguous',
          requires_review: true,
          review_kind: receipt.reviewRequest?.kind,
          review_reason: receipt.reviewRequest?.reason,
          dependencies: receipt.dependencies,
          governing_decision_ids: receipt.governingDecisionIds,
          authority_granted: false,
        }],
      };
    },
  };
  assert.deepEqual(
    await persistKnowledgeCandidateReceipt(conflictClient, receipt),
    { ok: false, error: 'candidate_receipt_conflict' },
  );
});
