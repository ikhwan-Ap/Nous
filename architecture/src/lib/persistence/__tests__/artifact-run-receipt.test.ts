/**
 * E1-c unit tests: operation identity (idempotency key + validated input digest)
 * and run receipt identity, separate from artifact/content/binding identities.
 *
 * The fake pool mirrors only the receipt SQL surface. The full promotion flow
 * with real PostgreSQL is proved in artifact-run-receipt.acceptance.test.ts.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import {
  computeValidatedInputDigest,
  runReceiptId,
  persistRunReceipt,
  assertRunReceiptIdentity,
  type RunReceiptInput,
  type ArtifactQueryClient,
} from '../artifact-run-receipt.js';

// ── In-memory fake for the receipt SQL surface ─────────────────────────

type ReceiptRow = {
  id: string;
  project_id: string;
  operation_idempotency_key: string;
  validated_input_digest: string;
  run_id: string | null;
  generation: number;
  artifact_id: string | null;
  content_id: string | null;
  created_at: string;
};

function createFakeClient() {
  const rows = new Map<string, ReceiptRow>();
  const calls: string[] = [];
  const client: ArtifactQueryClient = {
    async query(sql: string, params: unknown[] = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      calls.push(s);
      if (s.startsWith('INSERT INTO artifact_run_receipts')) {
        const id = String(params[0]);
        if (rows.has(id)) return { rows: [] };
        const row: ReceiptRow = {
          id,
          project_id: String(params[1]),
          operation_idempotency_key: String(params[2]),
          validated_input_digest: String(params[3]),
          run_id: params[4] != null ? String(params[4]) : null,
          generation: Number(params[5]),
          artifact_id: params[6] != null ? String(params[6]) : null,
          content_id: params[7] != null ? String(params[7]) : null,
          created_at: new Date().toISOString(),
        };
        rows.set(id, row);
        return { rows: [{ id }], rowCount: 1 };
      }
      if (s.startsWith('SELECT') && s.includes('FROM artifact_run_receipts')) {
        const key = String(params[0]);
        const digest = String(params[1]);
        const found = [...rows.values()].find(
          (row) => row.operation_idempotency_key === key && row.validated_input_digest === digest,
        );
        return { rows: found ? [found] : [] };
      }
      throw new Error(`unexpected query: ${s.slice(0, 120)}`);
    },
    release() {},
  };
  return { client, rows: rows as Map<string, ReceiptRow>, calls };
}

function baseInput(overrides: Partial<RunReceiptInput> = {}): RunReceiptInput {
  return {
    projectId: 'proj-uuid-1',
    operationIdempotencyKey: 'op-key-1',
    pointer: 'nous://project/proj/runtime/evidence%2Freport.md',
    digest: 'a'.repeat(64),
    byteSize: 42,
    artifactClass: 'canonical_report',
    freshness: 'current',
    artifactId: 'art-abc123',
    contentId: 'cnt_def456',
    runId: null,
    generation: 0,
    ...overrides,
  };
}

// ── computeValidatedInputDigest ────────────────────────────────────────

test('computeValidatedInputDigest produces a sha256-prefixed hex digest', () => {
  const digest = computeValidatedInputDigest({
    projectId: 'proj-uuid-1',
    pointer: 'nous://project/proj/runtime/evidence%2Freport.md',
    digest: 'a'.repeat(64),
    byteSize: 42,
    artifactClass: 'canonical_report',
    freshness: 'current',
  });
  assert.match(digest, /^sha256:[0-9a-f]{64}$/);
});

test('computeValidatedInputDigest is deterministic for identical validated inputs', () => {
  const inputs = {
    projectId: 'proj-uuid-1',
    pointer: 'nous://project/proj/runtime/evidence%2Freport.md',
    digest: 'a'.repeat(64),
    byteSize: 42,
    artifactClass: 'canonical_report',
    freshness: 'current',
  };
  assert.equal(computeValidatedInputDigest(inputs), computeValidatedInputDigest(inputs));
});

test('computeValidatedInputDigest changes when any validated input changes', () => {
  const base = {
    projectId: 'proj-uuid-1',
    pointer: 'nous://project/proj/runtime/evidence%2Freport.md',
    digest: 'a'.repeat(64),
    byteSize: 42,
    artifactClass: 'canonical_report',
    freshness: 'current',
  };
  const original = computeValidatedInputDigest(base);

  // Changed pointer
  assert.notEqual(
    computeValidatedInputDigest({ ...base, pointer: 'nous://project/proj/runtime/evidence%2Fcopy.md' }),
    original,
  );
  // Changed digest
  assert.notEqual(
    computeValidatedInputDigest({ ...base, digest: 'b'.repeat(64) }),
    original,
  );
  // Changed byteSize
  assert.notEqual(
    computeValidatedInputDigest({ ...base, byteSize: 43 }),
    original,
  );
  // Changed artifactClass
  assert.notEqual(
    computeValidatedInputDigest({ ...base, artifactClass: 'test_result' }),
    original,
  );
  // Changed freshness
  assert.notEqual(
    computeValidatedInputDigest({ ...base, freshness: 'stale_risk' }),
    original,
  );
  // Changed projectId
  assert.notEqual(
    computeValidatedInputDigest({ ...base, projectId: 'proj-uuid-2' }),
    original,
  );
});

test('computeValidatedInputDigest is length-prefixed to prevent ambiguity', () => {
  // Without length-prefixing, "ab|c" and "a|bc" would produce the same key.
  const a = computeValidatedInputDigest({
    projectId: 'ab',
    pointer: 'c',
    digest: 'a'.repeat(64),
    byteSize: 1,
    artifactClass: 'x',
    freshness: 'current',
  });
  const b = computeValidatedInputDigest({
    projectId: 'a',
    pointer: 'bc',
    digest: 'a'.repeat(64),
    byteSize: 1,
    artifactClass: 'x',
    freshness: 'current',
  });
  assert.notEqual(a, b, 'length-prefixed parts must prevent concatenation ambiguity');
});

// ── runReceiptId ───────────────────────────────────────────────────────

test('runReceiptId is deterministic and prefixed with rcpt_', () => {
  const id = runReceiptId('op-key-1', 'sha256:' + 'a'.repeat(64));
  assert.match(id, /^rcpt_[0-9a-f]{32}$/);
  assert.equal(id, runReceiptId('op-key-1', 'sha256:' + 'a'.repeat(64)));
});

test('runReceiptId changes when either operation identity component changes', () => {
  const original = runReceiptId('op-key-1', 'sha256:' + 'a'.repeat(64));
  assert.notEqual(
    runReceiptId('op-key-2', 'sha256:' + 'a'.repeat(64)),
    original,
    'different idempotency key produces a different receipt id',
  );
  assert.notEqual(
    runReceiptId('op-key-1', 'sha256:' + 'b'.repeat(64)),
    original,
    'different validated input digest produces a different receipt id',
  );
});

test('runReceiptId is distinct from artifact_id, content_id, and event_id', () => {
  const operationKey = 'op-key-1';
  const validatedDigest = 'sha256:' + 'a'.repeat(64);
  const receiptId = runReceiptId(operationKey, validatedDigest);
  assert.notEqual(receiptId, operationKey);
  assert.notEqual(receiptId, validatedDigest);
  assert.notEqual(receiptId, 'art_abc123');
  assert.notEqual(receiptId, 'cnt_def456');
});

// ── persistRunReceipt ──────────────────────────────────────────────────

test('persistRunReceipt inserts a receipt on first call', async () => {
  const fake = createFakeClient();
  const input = baseInput();
  const result = await persistRunReceipt(fake.client, input);
  assert.equal(result.ok, true);
  assert.equal(result.status, 'registered');
  assert.equal(result.receiptId, runReceiptId(input.operationIdempotencyKey, computeValidatedInputDigest(input)));
  assert.equal(fake.rows.size, 1);
  const row = [...fake.rows.values()][0];
  assert.equal(row.operation_idempotency_key, input.operationIdempotencyKey);
  assert.equal(row.artifact_id, input.artifactId);
  assert.equal(row.content_id, input.contentId);
});

test('persistRunReceipt deduplicates on exact retry (same operation identity)', async () => {
  const fake = createFakeClient();
  const input = baseInput();
  const first = await persistRunReceipt(fake.client, input);
  assert.equal(first.ok, true);
  assert.equal(first.status, 'registered');

  const second = await persistRunReceipt(fake.client, input);
  assert.equal(second.ok, true);
  assert.equal(second.status, 'deduped');
  assert.equal(second.receiptId, first.receiptId);
  assert.equal(fake.rows.size, 1, 'exact retry must not duplicate the receipt');
});

test('persistRunReceipt creates a distinct receipt when idempotency key differs', async () => {
  const fake = createFakeClient();
  const first = await persistRunReceipt(fake.client, baseInput({ operationIdempotencyKey: 'op-key-1' }));
  const second = await persistRunReceipt(fake.client, baseInput({ operationIdempotencyKey: 'op-key-2' }));
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(first.status, 'registered');
  assert.equal(second.status, 'registered');
  assert.notEqual(first.receiptId, second.receiptId);
  assert.equal(fake.rows.size, 2);
});

test('persistRunReceipt creates a distinct receipt when validated input changes', async () => {
  const fake = createFakeClient();
  const first = await persistRunReceipt(fake.client, baseInput({ pointer: 'nous://project/proj/runtime/evidence%2Fa.md' }));
  // Same idempotency key, different validated input (different pointer).
  const second = await persistRunReceipt(fake.client, baseInput({ pointer: 'nous://project/proj/runtime/evidence%2Fb.md' }));
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.notEqual(first.receiptId, second.receiptId);
  assert.equal(fake.rows.size, 2, 'changed validated input must produce a distinct receipt');
});

test('persistRunReceipt stores run_id and generation when provided', async () => {
  const fake = createFakeClient();
  const input = baseInput({ runId: 'run-42', generation: 3 });
  await persistRunReceipt(fake.client, input);
  const row = [...fake.rows.values()][0];
  assert.equal(row.run_id, 'run-42');
  assert.equal(row.generation, 3);
});

// ── assertRunReceiptIdentity ───────────────────────────────────────────

test('assertRunReceiptIdentity passes when the existing receipt matches', async () => {
  const fake = createFakeClient();
  const input = baseInput();
  await persistRunReceipt(fake.client, input);
  // Should not throw.
  await assertRunReceiptIdentity(fake.client, input);
});

test('assertRunReceiptIdentity throws on artifact_id mismatch (tampering)', async () => {
  const fake = createFakeClient();
  const input = baseInput();
  await persistRunReceipt(fake.client, input);
  // Tamper: change the artifact_id in the stored row.
  const row = [...fake.rows.values()][0];
  row.artifact_id = 'tampered-art-id';
  await assert.rejects(
    () => assertRunReceiptIdentity(fake.client, input),
    /operation_identity_conflict/,
  );
});

test('assertRunReceiptIdentity throws on content_id mismatch', async () => {
  const fake = createFakeClient();
  const input = baseInput();
  await persistRunReceipt(fake.client, input);
  const row = [...fake.rows.values()][0];
  row.content_id = 'tampered-content-id';
  await assert.rejects(
    () => assertRunReceiptIdentity(fake.client, input),
    /operation_identity_conflict/,
  );
});

test('assertRunReceiptIdentity throws on run_id mismatch', async () => {
  const fake = createFakeClient();
  const input = baseInput({ runId: 'run-1' });
  await persistRunReceipt(fake.client, input);
  const row = [...fake.rows.values()][0];
  row.run_id = 'tampered-run';
  await assert.rejects(
    () => assertRunReceiptIdentity(fake.client, input),
    /operation_identity_conflict/,
  );
});

test('assertRunReceiptIdentity throws when the receipt does not exist', async () => {
  const fake = createFakeClient();
  const input = baseInput();
  await assert.rejects(
    () => assertRunReceiptIdentity(fake.client, input),
    /operation_identity_conflict/,
  );
});

// ── Runtime input boundary (malformed JS callers, not just typed callers) ──

test('persistRunReceipt accepts an omitted generation and defaults it to 0', async () => {
  const fake = createFakeClient();
  const { generation: _omitted, ...withoutGeneration } = baseInput();
  const result = await persistRunReceipt(fake.client, withoutGeneration);
  assert.equal(result.ok, true, 'generation is optional and defaults to 0');
  assert.equal([...fake.rows.values()][0].generation, 0);
});

test('persistRunReceipt accepts an omitted runId and defaults it to null', async () => {
  const fake = createFakeClient();
  const { runId: _omitted, ...withoutRunId } = baseInput();
  const result = await persistRunReceipt(fake.client, withoutRunId);
  assert.equal(result.ok, true);
  assert.equal([...fake.rows.values()][0].run_id, null);
});

test('persistRunReceipt rejects omitted artifactId or contentId (explicit null required)', async () => {
  for (const field of ['artifactId', 'contentId'] as const) {
    const fake = createFakeClient();
    const input = baseInput();
    delete (input as Partial<RunReceiptInput>)[field];
    const result = await persistRunReceipt(fake.client, input);
    assert.deepEqual(
      result,
      { ok: false, error: 'invalid_receipt_input' },
      `omitted ${field} must fail closed rather than persist an undefined binding`,
    );
    assert.equal(fake.rows.size, 0, `no receipt may be written for omitted ${field}`);
  }
});

test('persistRunReceipt rejects an explicitly undefined artifactId or contentId', async () => {
  for (const field of ['artifactId', 'contentId'] as const) {
    const fake = createFakeClient();
    const result = await persistRunReceipt(fake.client, baseInput({ [field]: undefined }));
    assert.deepEqual(result, { ok: false, error: 'invalid_receipt_input' }, `undefined ${field} must fail closed`);
    assert.equal(fake.rows.size, 0);
  }
});

test('persistRunReceipt still accepts explicit null artifactId and contentId', async () => {
  const fake = createFakeClient();
  const result = await persistRunReceipt(fake.client, baseInput({ artifactId: null, contentId: null }));
  assert.equal(result.ok, true, 'explicit null is a legitimate unbound receipt');
  assert.equal(fake.rows.size, 1);
});

test('persistRunReceipt rejects a non-integer or negative generation', async () => {
  for (const generation of [-1, 1.5, Number.NaN]) {
    const fake = createFakeClient();
    const result = await persistRunReceipt(fake.client, baseInput({ generation }));
    assert.deepEqual(result, { ok: false, error: 'invalid_receipt_input' }, `generation=${generation} must fail closed`);
  }
});
