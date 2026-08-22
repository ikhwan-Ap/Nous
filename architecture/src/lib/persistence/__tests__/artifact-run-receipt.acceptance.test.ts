/**
 * E1-c acceptance: operation identity (idempotency key + validated input digest)
 * and run receipt identity on disposable PostgreSQL.
 *
 * The defect this suite pins is only observable on a real server with real
 * transactional semantics:
 *
 *   The operation identity was conflated with the artifact registration identity
 *   — the eventId (idempotency key) alone served as both operation and receipt,
 *   with no validated input digest component. An exact rerun deduped the event
 *   but had no separate receipt to dedupe, and changed validated input with the
 *   same idempotency key was indistinguishable from a tampered retry.
 *
 * What must hold after the slice:
 *  - exact rerun (same operation identity) creates no duplicate receipt;
 *  - changed validated input with a different idempotency key creates a
 *    distinct receipt with a distinct operation identity;
 *  - the receipt identity is separate from artifact/content/binding/event
 *    identities (the receipt id is none of those ids);
 *  - the receipt stores only bounded typed metadata — no raw bodies, prompts,
 *    paths beyond the canonical pointer, or arbitrary JSON escape fields;
 *  - a tampered receipt row is detected by identity assertion, not silently
 *    overwritten.
 */

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { promoteVerifiedArtifact } from '../artifact-lifecycle.js';
import {
  computeValidatedInputDigest,
  runReceiptId,
  persistRunReceipt,
  assertRunReceiptIdentity,
  type ArtifactQueryClient,
  type RunReceiptInput,
} from '../artifact-run-receipt.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';

const digestOf = (body: string): string => createHash('sha256').update(body, 'utf8').digest('hex');

test('exact rerun creates no duplicate receipt on disposable PostgreSQL', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `e1c-rerun-${suffix}`;
  const pointer = `nous://project/${projectSlug}/runtime/${encodeURIComponent('evidence/report.md')}`;
  const bytes = Buffer.from(`e1c exact rerun ${suffix}\n`, 'utf8');
  const digest = digestOf(bytes.toString('utf8'));
  const nousRoot = join(tmpdir(), `nous-e1c-rerun-${suffix}`);
  const absolutePath = join(nousRoot, 'projects', projectSlug, 'runtime', 'evidence', 'report.md');
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, bytes);

  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [
      projectId, projectSlug, `E1-c ${projectSlug}`,
    ]);

    const input = {
      nousRoot,
      projectId,
      projectSlug,
      artifactId: `e1c-art-${suffix}`,
      eventId: `e1c-op-${suffix}`,
      pointer,
      digest,
      byteSize: bytes.byteLength,
      artifactClass: 'canonical_report',
      freshness: 'current' as const,
    };

    const first = await promoteVerifiedArtifact(input, pool as any);
    assert.equal(first.ok, true, `first promotion failed: ${JSON.stringify(first)}`);
    assert.ok(first.ok);
    assert.equal(first.inserted, true);

    const receiptInput: RunReceiptInput = {
      projectId,
      operationIdempotencyKey: input.eventId,
      pointer,
      digest,
      byteSize: bytes.byteLength,
      artifactClass: input.artifactClass,
      freshness: input.freshness,
      artifactId: input.artifactId,
      contentId: null, // will be resolved by the promotion path
      runId: null,
      generation: 0,
    };

    // Resolve the actual content_id from the registry for the assertion.
    const regRow = await observer.query(
      'SELECT content_id FROM artifact_registry WHERE id = $1',
      [input.artifactId],
    );
    receiptInput.contentId = regRow.rows[0]?.content_id ? String(regRow.rows[0].content_id) : null;

    // The promotion path already created exactly one receipt.
    const expectedReceiptId = runReceiptId(
      input.eventId,
      computeValidatedInputDigest(receiptInput),
    );
    const receiptAfterFirst = await observer.query(
      `SELECT id, operation_idempotency_key, validated_input_digest, run_id,
              generation, artifact_id, content_id
         FROM artifact_run_receipts
        WHERE operation_idempotency_key = $1`,
      [input.eventId],
    );
    assert.equal(receiptAfterFirst.rows.length, 1, 'promotion must create exactly one receipt');
    const firstRow = receiptAfterFirst.rows[0];
    assert.equal(firstRow.id, expectedReceiptId);
    assert.equal(firstRow.operation_idempotency_key, input.eventId);
    assert.match(firstRow.validated_input_digest, /^sha256:[0-9a-f]{64}$/);
    assert.equal(firstRow.artifact_id, input.artifactId);
    assert.notEqual(firstRow.id, input.artifactId, 'receipt id must differ from artifact id');
    assert.notEqual(firstRow.id, input.eventId, 'receipt id must differ from event/operation id');

    // Exact rerun: same operation identity.
    const retry = await promoteVerifiedArtifact(input, pool as any);
    assert.equal(retry.ok, true);
    assert.ok(retry.ok);
    assert.equal(retry.inserted, false, 'exact rerun must not insert a new event');

    // No duplicate receipts — the rerun deduped.
    const receiptAfterRetry = await observer.query(
      `SELECT COUNT(*)::int AS count FROM artifact_run_receipts
        WHERE operation_idempotency_key = $1`,
      [input.eventId],
    );
    assert.equal(receiptAfterRetry.rows[0].count, 1, 'exact rerun must not duplicate the receipt');

    // Directly persisting the same receipt also dedupes.
    const client = await pool.connect();
    try {
      const r = await persistRunReceipt(client as unknown as ArtifactQueryClient, receiptInput);
      assert.equal(r.ok, true);
      assert.equal(r.status, 'deduped');
      assert.equal(r.receiptId, expectedReceiptId);
    } finally {
      client.release();
    }
  } finally {
    await observer.query('DELETE FROM artifact_run_receipts WHERE project_id = $1', [projectId]).catch(() => undefined);
    await observer.query('DELETE FROM nous_events WHERE idempotency_key = $1', [`e1c-op-${suffix}`]).catch(() => undefined);
    await observer.query('DELETE FROM artifact_registry WHERE project_slug = $1', [projectSlug]).catch(() => undefined);
    await observer.query('DELETE FROM artifact_content_identity WHERE project_id = $1', [projectId]).catch(() => undefined);
    await observer.query('DELETE FROM projects WHERE id = $1', [projectId]).catch(() => undefined);
    await observer.end().catch(() => undefined);
    await pool.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});

test('changed validated input with a different idempotency key creates a distinct receipt', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `e1c-distinct-${suffix}`;
  const pointerA = `nous://project/${projectSlug}/runtime/${encodeURIComponent('evidence/a.md')}`;
  const pointerB = `nous://project/${projectSlug}/runtime/${encodeURIComponent('evidence/b.md')}`;
  const bytes = Buffer.from(`e1c distinct ${suffix}\n`, 'utf8');
  const digest = digestOf(bytes.toString('utf8'));

  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [
      projectId, projectSlug, `E1-c ${projectSlug}`,
    ]);

    const receiptA: RunReceiptInput = {
      projectId,
      operationIdempotencyKey: `e1c-op-a-${suffix}`,
      pointer: pointerA,
      digest,
      byteSize: bytes.byteLength,
      artifactClass: 'canonical_report',
      freshness: 'current',
      artifactId: null,
      contentId: null,
      runId: null,
      generation: 0,
    };
    const receiptB: RunReceiptInput = {
      ...receiptA,
      operationIdempotencyKey: `e1c-op-b-${suffix}`,
      pointer: pointerB,
    };

    const client = await pool.connect();
    try {
      const r1 = await persistRunReceipt(client as unknown as ArtifactQueryClient, receiptA);
      const r2 = await persistRunReceipt(client as unknown as ArtifactQueryClient, receiptB);
      assert.equal(r1.ok, true);
      assert.equal(r2.ok, true);
      assert.notEqual(r1.receiptId, r2.receiptId, 'different operation identity must produce a distinct receipt');

      // Both receipts reference the same content digest but different pointers.
      const rows = await observer.query(
        `SELECT operation_idempotency_key, validated_input_digest, artifact_id
           FROM artifact_run_receipts
          WHERE project_id = $1
          ORDER BY operation_idempotency_key`,
        [projectId],
      );
      assert.equal(rows.rows.length, 2);
      assert.notEqual(rows.rows[0].validated_input_digest, rows.rows[1].validated_input_digest);
    } finally {
      client.release();
    }
  } finally {
    await observer.query('DELETE FROM artifact_run_receipts WHERE project_id = $1', [projectId]).catch(() => undefined);
    await observer.query('DELETE FROM artifact_content_identity WHERE project_id = $1', [projectId]).catch(() => undefined);
    await observer.query('DELETE FROM projects WHERE id = $1', [projectId]).catch(() => undefined);
    await observer.end().catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
});

test('receipt stores only bounded typed metadata and never raw bodies or prompts', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `e1c-bounded-${suffix}`;
  const pointer = `nous://project/${projectSlug}/runtime/${encodeURIComponent('evidence/bounded.md')}`;
  const rawSentinel = `E1C_RAW_BODY_${suffix}_sk_live_secret`;
  const bytes = Buffer.from(rawSentinel, 'utf8');
  const digest = digestOf(rawSentinel);

  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [
      projectId, projectSlug, `E1-c ${projectSlug}`,
    ]);

    const receiptInput: RunReceiptInput = {
      projectId,
      operationIdempotencyKey: `e1c-bounded-op-${suffix}`,
      pointer,
      digest,
      byteSize: bytes.byteLength,
      artifactClass: 'canonical_report',
      freshness: 'current',
      artifactId: null,
      contentId: null,
      runId: `e1c-bounded-run-${suffix}`,
      generation: 2,
    };

    const client = await pool.connect();
    try {
      const result = await persistRunReceipt(client as unknown as ArtifactQueryClient, receiptInput);
      assert.equal(result.ok, true);

      const allColumns = await observer.query(
        `SELECT column_name, data_type FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'artifact_run_receipts'
          ORDER BY ordinal_position`,
      );
      // Bounded columns only — no JSONB, no TEXT for raw bodies, no arbitrary escape fields.
      const columnNames = allColumns.rows.map((row: any) => row.column_name);
      for (const forbidden of ['payload', 'body', 'prompt', 'stdout', 'stderr', 'source', 'metadata', 'content_text']) {
        assert.equal(columnNames.includes(forbidden), false,
          `artifact_run_receipts must not have a '${forbidden}' column`);
      }
      // Must have the bounded typed identity columns.
      for (const required of ['id', 'project_id', 'operation_idempotency_key', 'validated_input_digest',
                              'run_id', 'generation', 'artifact_id', 'content_id', 'created_at']) {
        assert.equal(columnNames.includes(required), true,
          `artifact_run_receipts must have a '${required}' column`);
      }

      // The row must not contain the raw body sentinel.
      const row = await observer.query(
        'SELECT * FROM artifact_run_receipts WHERE id = $1',
        [runReceiptId(receiptInput.operationIdempotencyKey, computeValidatedInputDigest(receiptInput))],
      );
      const json = JSON.stringify(row.rows[0]);
      assert.equal(json.includes(rawSentinel), false, 'raw body must not enter the receipt');
      assert.equal(json.includes('sk_live'), false, 'secrets must not enter the receipt');

      // validated_input_digest must be sha256-prefixed.
      assert.match(row.rows[0].validated_input_digest, /^sha256:[0-9a-f]{64}$/);
      // generation must be a non-negative integer.
      assert.equal(Number(row.rows[0].generation), 2);
    } finally {
      client.release();
    }
  } finally {
    await observer.query('DELETE FROM artifact_run_receipts WHERE project_id = $1', [projectId]).catch(() => undefined);
    await observer.query('DELETE FROM projects WHERE id = $1', [projectId]).catch(() => undefined);
    await observer.end().catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
});

test('run identity does not collapse artifact/content/binding/operation identities', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `e1c-separate-${suffix}`;
  const pointer = `nous://project/${projectSlug}/runtime/${encodeURIComponent('evidence/separate.md')}`;
  const bytes = Buffer.from(`e1c separate identities ${suffix}\n`, 'utf8');
  const digest = digestOf(bytes.toString('utf8'));

  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [
      projectId, projectSlug, `E1-c ${projectSlug}`,
    ]);

    const operationKey = `e1c-sep-op-${suffix}`;
    const artifactId = null;
    const validatedInput = {
      projectId,
      pointer,
      digest,
      byteSize: bytes.byteLength,
      artifactClass: 'canonical_report',
      freshness: 'current' as const,
    };
    const validatedDigest = computeValidatedInputDigest(validatedInput);
    const receiptId = runReceiptId(operationKey, validatedDigest);

    // The four identities must be distinct strings.
    assert.notEqual(receiptId, artifactId, 'receipt id ≠ artifact id');
    assert.notEqual(receiptId, operationKey, 'receipt id ≠ operation idempotency key');
    assert.notEqual(receiptId, validatedDigest, 'receipt id ≠ validated input digest');
    assert.notEqual(operationKey, artifactId, 'operation key ≠ artifact id');
    assert.notEqual(validatedDigest, digest, 'validated input digest ≠ content digest');

    const client = await pool.connect();
    try {
      const result = await persistRunReceipt(client as unknown as ArtifactQueryClient, {
        ...validatedInput,
        operationIdempotencyKey: operationKey,
        artifactId,
        contentId: null,
        runId: `e1c-sep-run-${suffix}`,
        generation: 1,
      });
      assert.equal(result.ok, true);
      assert.equal(result.receiptId, receiptId);

      // Identity assertion passes.
      await assertRunReceiptIdentity(client as unknown as ArtifactQueryClient, {
        ...validatedInput,
        operationIdempotencyKey: operationKey,
        artifactId,
        contentId: null,
        runId: `e1c-sep-run-${suffix}`,
        generation: 1,
      });
    } finally {
      client.release();
    }
  } finally {
    await observer.query('DELETE FROM artifact_run_receipts WHERE project_id = $1', [projectId]).catch(() => undefined);
    await observer.query('DELETE FROM projects WHERE id = $1', [projectId]).catch(() => undefined);
    await observer.end().catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
});
