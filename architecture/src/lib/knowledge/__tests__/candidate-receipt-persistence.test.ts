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

test('candidate receipt manifest includes calibration and active_source columns without forbidden substrings', () => {
  assert.deepEqual(KNOWLEDGE_CANDIDATE_RECEIPT_COLUMNS, [
    'project_id', 'job_id', 'operation_id', 'proposal_id',
    'knowledge_id', 'version_no', 'capsule_id',
    'classification', 'requires_review', 'review_kind', 'review_reason',
    'dependencies', 'governing_decision_ids', 'authority_granted',
    'p_calibrated', 'uncertainty', 'calibration_profile_id', 'choice_reason_code', 'active_source',
    'recorded_at',
  ]);
  for (const column of KNOWLEDGE_CANDIDATE_RECEIPT_COLUMNS) {
    assert.doesNotMatch(
      column,
      /prompt|transcript|stdout|stderr|source_body|raw|provider|model|credential|secret|token|password|path|payload/i,
    );
  }
});

test('Migration 49 adds calibration and active_source columns safely and forward-only', () => {
  const sql = readFileSync(
    new URL('../../../../db/migrations/2026-12-07_02_knowledge_candidate_calibration.sql', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(sql, /DROP\s+TABLE|DROP\s+COLUMN|ALTER\s+COLUMN|TRUNCATE/i);
  assert.match(sql, /ALTER TABLE\s+(?:public\.)?knowledge_candidate_receipts/i);
  for (const col of ['p_calibrated', 'uncertainty', 'calibration_profile_id', 'choice_reason_code', 'active_source']) {
    assert.match(sql, new RegExp(`ADD COLUMN IF NOT EXISTS\\s+${col}\\b`, 'i'));
  }
  assert.match(sql, /active_source IN \('env', 'keychain', 'cli_login', 'none'\)/);
});

test('candidate receipt inserts exact bounded fields including optional calibration and activeSource and keeps authority false', async () => {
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
    null,
    null,
    null,
    null,
    null,
  ]);

  const calibratedReceipt: KnowledgeCandidateReceipt = {
    ...receipt,
    proposalId: 'proposal-2',
    pCalibrated: 0.88,
    uncertainty: 0.12,
    calibrationProfileId: 'cal-profile-v1',
    choiceReasonCode: 'operator_selected_model',
    activeSource: 'keychain',
  };
  assert.deepEqual(
    await persistKnowledgeCandidateReceipt(client, calibratedReceipt),
    { ok: true, status: 'recorded' },
  );
  assert.deepEqual(calls[1]!.params?.slice(14), [
    0.88,
    0.12,
    'cal-profile-v1',
    'operator_selected_model',
    'keychain',
  ]);
});

test('candidate receipt refuses authority, malformed attention, invalid calibration fields, and oversized arrays before SQL', async () => {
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
    { ...receipt, pCalibrated: 1.2 },
    { ...receipt, pCalibrated: Number.NaN },
    { ...receipt, uncertainty: -0.1 },
    { ...receipt, calibrationProfileId: 'bad id' },
    { ...receipt, choiceReasonCode: 'bad reason' },
    { ...receipt, activeSource: 'plaintext_file' },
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
          p_calibrated: null,
          uncertainty: null,
          calibration_profile_id: null,
          choice_reason_code: null,
          active_source: null,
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
          p_calibrated: null,
          uncertainty: null,
          calibration_profile_id: null,
          choice_reason_code: null,
          active_source: null,
        }],
      };
    },
  };
  assert.deepEqual(
    await persistKnowledgeCandidateReceipt(conflictClient, receipt),
    { ok: false, error: 'candidate_receipt_conflict' },
  );
});
