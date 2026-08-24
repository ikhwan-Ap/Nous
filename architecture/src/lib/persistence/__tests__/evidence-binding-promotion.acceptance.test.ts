import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { promoteVerifiedArtifact, type PromotionInput } from '../artifact-lifecycle.js';
import { deriveSanitizerReceipt, type IngestionCandidate } from '../../evidence/ingestion-admission.js';
import type { EvidenceCandidate } from '../../evidence/evidence-authority.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';
const digestOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

function authority(projectId: string, claimId: string): EvidenceCandidate {
  return {
    projectId,
    claimId,
    tier: 'A',
    producer: { producerId: 'fixture-producer' },
    proposer: { actorId: 'fixture-proposer', clearance: 'host', automatic: false, llmBacked: false },
    inspection: {
      inspector: { actorId: 'fixture-inspector', clearance: 'host', automatic: false, llmBacked: false },
      projectId,
      anchorOutcome: 'current',
      containmentOk: true,
      digestOk: true,
      forbiddenDataFound: false,
    },
    promoter: { actorId: 'fixture-promoter', clearance: 'host', automatic: false, llmBacked: false },
  };
}

/**
 * NOUS_EVIDENCE_SPEC §7 requires evidence-binding identity to include the
 * anchor/selected digest, dependency fingerprint, and inspector/runner/contract
 * versions — not merely project + claim/criterion + role + artifact.
 */
function bindingContext(overrides: Partial<{
  anchorSelectedDigest: string;
  dependencyFingerprint: string;
  inspectorVersion: string;
  runnerVersion: string;
  contractVersion: string;
}> = {}) {
  return {
    anchorSelectedDigest: digestOf(Buffer.from('anchor-selection-default', 'utf8')),
    dependencyFingerprint: digestOf(Buffer.from('dependency-fingerprint-default', 'utf8')),
    inspectorVersion: 'inspector-1.0.0',
    runnerVersion: 'runner-1.0.0',
    contractVersion: 'evidence-contract-1',
    ...overrides,
  };
}

function admission(projectId: string, ingestionId: string, digest: string, byteSize: number): IngestionCandidate {
  return {
    projectId,
    ingestionId,
    declaredClass: 'durable_bounded',
    body: {
      digest,
      sizeBytes: byteSize,
      path: {
        path: `projects/${projectId}/runtime/evidence/fixture.md`,
        containmentVerified: true,
        symlinkOrReparse: false,
      },
    },
  };
}

/**
 * Task 399 RED fixture. The promoter must persist binding identity separately
 * from bytes/artifact/run receipts, atomically with the existing promotion.
 */
test('production promoter persists distinct evidence bindings, admission receipts, and correction lineage', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `e399-${suffix}`;
  const claimId = `claim-${suffix}`;
  const criterionId = `criterion-${suffix}`;
  const nousRoot = join(tmpdir(), `nous-e399-${suffix}`);
  const relativePath = 'evidence/fixture.md';
  const absolutePath = join(nousRoot, 'projects', projectSlug, 'runtime', ...relativePath.split('/'));
  const bytesA = Buffer.from(`task-399-proof-a-${suffix}\n`, 'utf8');
  const digestA = digestOf(bytesA);
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, bytesA);

  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'Task 399 acceptance']);

    const intakeA = admission(projectId, `ing-a-${suffix}`, digestA, bytesA.byteLength);
    const sanitizer = deriveSanitizerReceipt({
      projectId,
      ingestionId: intakeA.ingestionId,
      sanitizerId: 'fixture-sanitizer',
      sanitizerVersion: '1',
      inputDigest: digestA,
      inputSizeBytes: bytesA.byteLength,
      outputDigest: digestA,
      outputSizeBytes: bytesA.byteLength,
    });
    assert.equal(sanitizer.ok, true);
    assert.ok(sanitizer.ok);

    const base: PromotionInput = {
      nousRoot,
      projectId,
      projectSlug,
      artifactId: `e399-art-a-${suffix}`,
      eventId: `e399-op-a-${suffix}`,
      pointer: `nous://project/${projectSlug}/runtime/${encodeURIComponent(relativePath)}`,
      digest: digestA,
      byteSize: bytesA.byteLength,
      artifactClass: 'canonical_report',
      freshness: 'current',
      evidenceBinding: {
        claimId,
        criterionId,
        proofRole: 'execution_proof',
        context: bindingContext(),
        authority: authority(projectId, claimId),
        ingestion: intakeA,
        sanitizerReceipt: sanitizer.receipt,
      },
    };

    const first = await promoteVerifiedArtifact(base, pool as any);
    assert.deepEqual(first, { ok: true, artifactId: base.artifactId, eventId: base.eventId, inserted: true });

    const firstBinding = await observer.query(
      `SELECT id, project_id, claim_id, criterion_id, proof_role, artifact_id, content_id,
              lifecycle_state, supersedes_binding_id, corrects_binding_id,
              anchor_selected_digest, dependency_fingerprint,
              inspector_version, runner_version, contract_version
         FROM evidence_bindings WHERE project_id = $1 AND claim_id = $2 AND criterion_id = $3 AND proof_role = $4`,
      [projectId, claimId, criterionId, 'execution_proof'],
    );
    assert.equal(firstBinding.rows.length, 1);
    const bindingA = String(firstBinding.rows[0].id);
    assert.equal(firstBinding.rows[0].artifact_id, base.artifactId);
    assert.equal(firstBinding.rows[0].lifecycle_state, 'current');
    assert.notEqual(bindingA, base.artifactId, 'binding identity must remain distinct from artifact identity');
    assert.notEqual(bindingA, base.eventId, 'binding identity must remain distinct from operation identity');
    const contextDefaults = bindingContext();
    assert.equal(firstBinding.rows[0].anchor_selected_digest, contextDefaults.anchorSelectedDigest);
    assert.equal(firstBinding.rows[0].dependency_fingerprint, contextDefaults.dependencyFingerprint);
    assert.equal(firstBinding.rows[0].inspector_version, contextDefaults.inspectorVersion);
    assert.equal(firstBinding.rows[0].runner_version, contextDefaults.runnerVersion);
    assert.equal(firstBinding.rows[0].contract_version, contextDefaults.contractVersion);

    const receiptA = await observer.query(
      `SELECT binding_id, operation_idempotency_key, ingestion_id, ingestion_class,
              body_admitted, sanitizer_derivation_digest, authority_tier, anchor_outcome
         FROM evidence_admission_receipts WHERE binding_id = $1`,
      [bindingA],
    );
    assert.equal(receiptA.rows.length, 1);
    assert.equal(receiptA.rows[0].operation_idempotency_key, base.eventId);
    assert.equal(receiptA.rows[0].ingestion_id, intakeA.ingestionId);
    assert.equal(receiptA.rows[0].ingestion_class, 'durable_bounded');
    assert.equal(receiptA.rows[0].body_admitted, true);
    assert.equal(receiptA.rows[0].sanitizer_derivation_digest, sanitizer.receipt.derivationDigest);
    assert.equal(receiptA.rows[0].authority_tier, 'A');
    assert.equal(receiptA.rows[0].anchor_outcome, 'current');
    assert.equal(JSON.stringify(receiptA.rows[0]).includes('fixture.md'), false, 'receipt must not persist raw path/body metadata');

    // Same canonical body may independently satisfy a complementary role.
    const complementaryIntake = { ...intakeA, ingestionId: `ing-complement-${suffix}` };
    const complementarySanitizer = deriveSanitizerReceipt({
      projectId,
      ingestionId: complementaryIntake.ingestionId,
      sanitizerId: 'fixture-sanitizer',
      sanitizerVersion: '1',
      inputDigest: digestA,
      inputSizeBytes: bytesA.byteLength,
      outputDigest: digestA,
      outputSizeBytes: bytesA.byteLength,
    });
    assert.equal(complementarySanitizer.ok, true);
    assert.ok(complementarySanitizer.ok);
    const complementary = await promoteVerifiedArtifact({
      ...base,
      eventId: `e399-op-complement-${suffix}`,
      evidenceBinding: {
        ...base.evidenceBinding!,
        proofRole: 'review_proof',
        ingestion: complementaryIntake,
        sanitizerReceipt: complementarySanitizer.receipt,
      },
    }, pool as any);
    assert.equal(complementary.ok, true, `complementary promotion failed: ${JSON.stringify(complementary)}`);
    const roles = await observer.query(
      `SELECT proof_role, artifact_id, content_id FROM evidence_bindings
        WHERE project_id = $1 AND claim_id = $2 AND criterion_id = $3 AND lifecycle_state = 'current'
        ORDER BY proof_role`,
      [projectId, claimId, criterionId],
    );
    assert.deepEqual(roles.rows.map(row => row.proof_role), ['execution_proof', 'review_proof']);
    assert.equal(roles.rows[0].artifact_id, roles.rows[1].artifact_id, 'one artifact/body may support distinct bindings');
    assert.equal(roles.rows[0].content_id, roles.rows[1].content_id, 'bindings share content identity, not binding identity');

    // Exact retry adds neither a binding nor an admission receipt.
    const retry = await promoteVerifiedArtifact(base, pool as any);
    assert.equal(retry.ok, true);
    assert.ok(retry.ok);
    assert.equal(retry.inserted, false);
    const retriedCounts = await observer.query(
      `SELECT
         (SELECT COUNT(*)::int FROM evidence_bindings WHERE project_id = $1 AND claim_id = $2 AND criterion_id = $3 AND proof_role = 'execution_proof') AS bindings,
         (SELECT COUNT(*)::int FROM evidence_admission_receipts WHERE project_id = $1 AND operation_idempotency_key = $4) AS receipts`,
      [projectId, claimId, criterionId, base.eventId],
    );
    assert.deepEqual(retriedCounts.rows[0], { bindings: 1, receipts: 1 });

    // Changed proof in the same role creates a new immutable correction version.
    const bytesB = Buffer.from(`task-399-proof-b-${suffix}\n`, 'utf8');
    const digestB = digestOf(bytesB);
    writeFileSync(absolutePath, bytesB);
    const intakeB = admission(projectId, `ing-b-${suffix}`, digestB, bytesB.byteLength);
    const correctedSanitizer = deriveSanitizerReceipt({
      projectId,
      ingestionId: intakeB.ingestionId,
      sanitizerId: 'fixture-sanitizer',
      sanitizerVersion: '1',
      inputDigest: digestB,
      inputSizeBytes: bytesB.byteLength,
      outputDigest: digestB,
      outputSizeBytes: bytesB.byteLength,
    });
    assert.equal(correctedSanitizer.ok, true);
    assert.ok(correctedSanitizer.ok);
    const corrected = await promoteVerifiedArtifact({
      ...base,
      artifactId: `e399-art-b-${suffix}`,
      eventId: `e399-op-b-${suffix}`,
      digest: digestB,
      byteSize: bytesB.byteLength,
      correction: { correctsArtifactId: base.artifactId, correctionReason: 'defective_content' },
      evidenceBinding: {
        ...base.evidenceBinding!,
        ingestion: intakeB,
        sanitizerReceipt: correctedSanitizer.receipt,
      },
    }, pool as any);
    assert.equal(corrected.ok, true, `corrected promotion failed: ${JSON.stringify(corrected)}`);
    const correctedRetry = await promoteVerifiedArtifact({
      ...base,
      artifactId: `e399-art-b-${suffix}`,
      eventId: `e399-op-b-${suffix}`,
      digest: digestB,
      byteSize: bytesB.byteLength,
      correction: { correctsArtifactId: base.artifactId, correctionReason: 'defective_content' },
      evidenceBinding: {
        ...base.evidenceBinding!,
        ingestion: intakeB,
        sanitizerReceipt: correctedSanitizer.receipt,
      },
    }, pool as any);
    assert.deepEqual(correctedRetry, {
      ok: true, artifactId: `e399-art-b-${suffix}`, eventId: `e399-op-b-${suffix}`, inserted: false,
    }, 'exact correction retry must reuse immutable binding and receipt');
    const lineage = await observer.query(
      `SELECT id, lifecycle_state, supersedes_binding_id, corrects_binding_id
         FROM evidence_bindings
        WHERE project_id = $1 AND claim_id = $2 AND criterion_id = $3 AND proof_role = 'execution_proof'
        ORDER BY created_at, id`,
      [projectId, claimId, criterionId],
    );
    assert.equal(lineage.rows.length, 2);
    const retired = lineage.rows.find(row => row.id === bindingA);
    const replacement = lineage.rows.find(row => row.id !== bindingA);
    assert.equal(retired?.lifecycle_state, 'superseded');
    assert.equal(replacement?.lifecycle_state, 'current');
    assert.equal(replacement?.supersedes_binding_id, bindingA);
    assert.equal(replacement?.corrects_binding_id, bindingA, 'correction remains distinct and reachable on binding lineage');

    // Rebuild grouping from immutable event metadata alone: it must carry scope,
    // state, and the predecessor link without rereading artifact bytes/bodies.
    const rebuild = await observer.query(
      `WITH latest_binding_event AS (
         SELECT DISTINCT ON (binding_id)
                claim_id, criterion_id, proof_role, lifecycle_state
           FROM evidence_binding_events
          WHERE project_id = $1
          ORDER BY binding_id, (event_type = 'superseded') DESC, occurred_at DESC, id DESC
       )
       SELECT claim_id, criterion_id, proof_role, lifecycle_state, COUNT(*)::int AS count
         FROM latest_binding_event
        GROUP BY claim_id, criterion_id, proof_role, lifecycle_state
        ORDER BY proof_role, lifecycle_state`,
      [projectId],
    );
    assert.deepEqual(rebuild.rows, [
      { claim_id: claimId, criterion_id: criterionId, proof_role: 'execution_proof', lifecycle_state: 'current', count: 1 },
      { claim_id: claimId, criterion_id: criterionId, proof_role: 'execution_proof', lifecycle_state: 'superseded', count: 1 },
      { claim_id: claimId, criterion_id: criterionId, proof_role: 'review_proof', lifecycle_state: 'current', count: 1 },
    ]);
  } finally {
    // evidence_binding_events is append-only and DB-enforced, so it is never
    // deleted here. Every row is scoped to a unique random project id, and the
    // harness resets the disposable public schema before each run.
    await observer.query('DELETE FROM artifact_run_receipts WHERE project_id = $1', [projectId]).catch(() => undefined);
    await observer.query('DELETE FROM nous_events WHERE project_id = $1', [projectId]).catch(() => undefined);
    await observer.end().catch(() => undefined);
    await pool.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});

/**
 * §7: evidence-binding identity includes the anchor/selected digest, dependency
 * fingerprint, and inspector/runner/contract versions. Changing ANY one of them
 * with the same artifact must create a new superseding version, never a dedupe.
 */
test('a changed required context dimension creates a new superseding binding version', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `e399ctx-${suffix}`;
  const claimId = `claim-ctx-${suffix}`;
  const criterionId = `criterion-ctx-${suffix}`;
  const nousRoot = join(tmpdir(), `nous-e399ctx-${suffix}`);
  const relativePath = 'evidence/fixture.md';
  const absolutePath = join(nousRoot, 'projects', projectSlug, 'runtime', ...relativePath.split('/'));
  const bytes = Buffer.from(`task-399-context-${suffix}\n`, 'utf8');
  const digest = digestOf(bytes);
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, bytes);

  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'Task 399 context identity']);

    const promoteWithContext = async (
      label: string,
      contextPatch: Parameters<typeof bindingContext>[0],
    ) => {
      const ingestionId = `ing-${label}-${suffix}`;
      const intake = admission(projectId, ingestionId, digest, bytes.byteLength);
      const receipt = deriveSanitizerReceipt({
        projectId,
        ingestionId,
        sanitizerId: 'fixture-sanitizer',
        sanitizerVersion: '1',
        inputDigest: digest,
        inputSizeBytes: bytes.byteLength,
        outputDigest: digest,
        outputSizeBytes: bytes.byteLength,
      });
      assert.ok(receipt.ok);
      return await promoteVerifiedArtifact({
        nousRoot,
        projectId,
        projectSlug,
        artifactId: `e399ctx-art-${suffix}`,
        eventId: `e399ctx-op-${label}-${suffix}`,
        pointer: `nous://project/${projectSlug}/runtime/${encodeURIComponent(relativePath)}`,
        digest,
        byteSize: bytes.byteLength,
        artifactClass: 'canonical_report',
        freshness: 'current',
        evidenceBinding: {
          claimId,
          criterionId,
          proofRole: 'execution_proof',
          context: bindingContext(contextPatch),
          authority: authority(projectId, claimId),
          ingestion: intake,
          sanitizerReceipt: receipt.receipt,
        },
      }, pool as any);
    };

    const first = await promoteWithContext('base', {});
    assert.equal(first.ok, true, `base promotion failed: ${JSON.stringify(first)}`);
    const baseline = await observer.query(
      `SELECT id FROM evidence_bindings WHERE project_id = $1 AND lifecycle_state = 'current'`,
      [projectId],
    );
    assert.equal(baseline.rows.length, 1);
    let previousBindingId = String(baseline.rows[0].id);

    // Every §7 context dimension, one at a time. Each must version the binding.
    const dimensions = [
      { label: 'anchor', patch: { anchorSelectedDigest: digestOf(Buffer.from(`anchor-${suffix}`, 'utf8')) } },
      { label: 'dependency', patch: { dependencyFingerprint: digestOf(Buffer.from(`dependency-${suffix}`, 'utf8')) } },
      { label: 'inspector', patch: { inspectorVersion: 'inspector-2.0.0' } },
      { label: 'runner', patch: { runnerVersion: 'runner-2.0.0' } },
      { label: 'contract', patch: { contractVersion: 'evidence-contract-2' } },
    ];
    for (const dimension of dimensions) {
      const versioned = await promoteWithContext(dimension.label, dimension.patch);
      assert.equal(versioned.ok, true, `changed ${dimension.label} must promote: ${JSON.stringify(versioned)}`);
      const current = await observer.query(
        `SELECT id, supersedes_binding_id, artifact_id FROM evidence_bindings
          WHERE project_id = $1 AND lifecycle_state = 'current'`,
        [projectId],
      );
      assert.equal(current.rows.length, 1, `changed ${dimension.label} must leave exactly one current binding`);
      assert.notEqual(String(current.rows[0].id), previousBindingId, `changed ${dimension.label} must create a NEW binding version, not dedupe`);
      assert.equal(current.rows[0].supersedes_binding_id, previousBindingId, `changed ${dimension.label} must supersede its predecessor`);
      assert.equal(current.rows[0].artifact_id, `e399ctx-art-${suffix}`, 'the artifact/body is unchanged across context versions');
      previousBindingId = String(current.rows[0].id);
    }

    const history = await observer.query(
      `SELECT COUNT(*)::int AS versions FROM evidence_bindings WHERE project_id = $1`,
      [projectId],
    );
    assert.equal(history.rows[0].versions, dimensions.length + 1, 'each changed context dimension is preserved as immutable history');
  } finally {
    await observer.query('DELETE FROM artifact_run_receipts WHERE project_id = $1', [projectId]).catch(() => undefined);
    await observer.query('DELETE FROM nous_events WHERE project_id = $1', [projectId]).catch(() => undefined);
    await observer.end().catch(() => undefined);
    await pool.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});

/**
 * Project isolation must be a database constraint, not caller discipline: a
 * binding may not reference another project's artifact/content, and an event or
 * receipt may not claim a different project than the binding it references.
 */
test('cross-project relational mixing is rejected by the database', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectA = randomUUID();
  const projectB = randomUUID();
  const slugA = `e399iso-a-${suffix}`;
  const slugB = `e399iso-b-${suffix}`;
  const claimId = `claim-iso-${suffix}`;
  const criterionId = `criterion-iso-${suffix}`;
  const nousRoot = join(tmpdir(), `nous-e399iso-${suffix}`);
  const relativePath = 'evidence/fixture.md';
  const absolutePath = join(nousRoot, 'projects', slugA, 'runtime', ...relativePath.split('/'));
  const bytes = Buffer.from(`task-399-isolation-${suffix}\n`, 'utf8');
  const digest = digestOf(bytes);
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, bytes);

  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  await observer.connect();

  const failureOf = async (sql: string, params: unknown[]): Promise<string> =>
    await observer.query(sql, params).then(
      () => 'unexpectedly_succeeded',
      (error: unknown) => (error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : 'unknown'),
    );

  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectA, slugA, 'Task 399 isolation A']);
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectB, slugB, 'Task 399 isolation B']);

    const ingestionId = `ing-iso-${suffix}`;
    const receipt = deriveSanitizerReceipt({
      projectId: projectA,
      ingestionId,
      sanitizerId: 'fixture-sanitizer',
      sanitizerVersion: '1',
      inputDigest: digest,
      inputSizeBytes: bytes.byteLength,
      outputDigest: digest,
      outputSizeBytes: bytes.byteLength,
    });
    assert.ok(receipt.ok);
    const promoted = await promoteVerifiedArtifact({
      nousRoot,
      projectId: projectA,
      projectSlug: slugA,
      artifactId: `e399iso-art-${suffix}`,
      eventId: `e399iso-op-${suffix}`,
      pointer: `nous://project/${slugA}/runtime/${encodeURIComponent(relativePath)}`,
      digest,
      byteSize: bytes.byteLength,
      artifactClass: 'canonical_report',
      freshness: 'current',
      evidenceBinding: {
        claimId,
        criterionId,
        proofRole: 'execution_proof',
        context: bindingContext(),
        authority: authority(projectA, claimId),
        ingestion: admission(projectA, ingestionId, digest, bytes.byteLength),
        sanitizerReceipt: receipt.receipt,
      },
    }, pool as any);
    assert.equal(promoted.ok, true, `setup promotion failed: ${JSON.stringify(promoted)}`);

    const owned = await observer.query(
      `SELECT id, artifact_id, content_id FROM evidence_bindings WHERE project_id = $1`,
      [projectA],
    );
    assert.equal(owned.rows.length, 1);
    const bindingId = String(owned.rows[0].id);
    const artifactId = String(owned.rows[0].artifact_id);
    const contentId = String(owned.rows[0].content_id);
    const context = bindingContext();

    // A binding in project B may not reference project A's artifact/content.
    const foreignArtifact = await failureOf(
      `INSERT INTO evidence_bindings (
         id, project_id, claim_id, criterion_id, proof_role, artifact_id, content_id,
         anchor_selected_digest, dependency_fingerprint, inspector_version, runner_version,
         contract_version, lifecycle_state
       ) VALUES ($1,$2,$3,$4,'execution_proof',$5,$6,$7,$8,$9,$10,$11,'current')`,
      [
        `evb-foreign-artifact-${suffix}`, projectB, claimId, criterionId, artifactId, contentId,
        context.anchorSelectedDigest, context.dependencyFingerprint, context.inspectorVersion,
        context.runnerVersion, context.contractVersion,
      ],
    );
    assert.equal(foreignArtifact, '23503', 'a binding must not reference another project\'s artifact/content');

    // An event may not claim a project other than its binding's project.
    // `superseded` is used deliberately: the binding already carries its
    // `admitted` event, so an `admitted` row would trip the (binding_id,
    // event_type) unique key first and never reach the FK under test.
    const foreignEvent = await failureOf(
      `INSERT INTO evidence_binding_events (
         id, project_id, binding_id, claim_id, criterion_id, proof_role,
         event_type, lifecycle_state, artifact_id, content_id, operation_idempotency_key
       ) VALUES ($1,$2,$3,$4,$5,'execution_proof','superseded','superseded',$6,$7,$8)`,
      [
        `evbe-foreign-${suffix}`, projectB, bindingId, claimId, criterionId,
        artifactId, contentId, `e399iso-foreign-op-${suffix}`,
      ],
    );
    assert.equal(foreignEvent, '23503', 'an event must not claim a project other than its binding\'s');

    // A receipt may not claim a project other than its binding's project.
    const foreignReceipt = await failureOf(
      `INSERT INTO evidence_admission_receipts (
         id, project_id, binding_id, operation_idempotency_key, ingestion_id,
         ingestion_class, body_admitted, sanitizer_derivation_digest, authority_tier, anchor_outcome
       ) VALUES ($1,$2,$3,$4,$5,'durable_bounded',true,$6,'A','current')`,
      [
        `eadm-foreign-${suffix}`, projectB, bindingId, `e399iso-foreign-rcpt-${suffix}`,
        ingestionId, receipt.receipt.derivationDigest,
      ],
    );
    assert.equal(foreignReceipt, '23503', 'a receipt must not claim a project other than its binding\'s');
  } finally {
    await observer.query('DELETE FROM artifact_run_receipts WHERE project_id = ANY($1::text[])', [[projectA, projectB]]).catch(() => undefined);
    await observer.query('DELETE FROM nous_events WHERE project_id = ANY($1::text[])', [[projectA, projectB]]).catch(() => undefined);
    await observer.end().catch(() => undefined);
    await pool.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});

/**
 * Append-only must be enforced by the database. Application discipline alone
 * leaves the rebuild source rewritable, which would let history be edited to
 * agree with a wrong current projection.
 */
test('evidence binding events reject UPDATE and DELETE at the database', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `e399ap-${suffix}`;
  const claimId = `claim-ap-${suffix}`;
  const criterionId = `criterion-ap-${suffix}`;
  const nousRoot = join(tmpdir(), `nous-e399ap-${suffix}`);
  const relativePath = 'evidence/fixture.md';
  const absolutePath = join(nousRoot, 'projects', projectSlug, 'runtime', ...relativePath.split('/'));
  const bytes = Buffer.from(`task-399-append-only-${suffix}\n`, 'utf8');
  const digest = digestOf(bytes);
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, bytes);

  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'Task 399 append-only']);

    const ingestionId = `ing-ap-${suffix}`;
    const receipt = deriveSanitizerReceipt({
      projectId,
      ingestionId,
      sanitizerId: 'fixture-sanitizer',
      sanitizerVersion: '1',
      inputDigest: digest,
      inputSizeBytes: bytes.byteLength,
      outputDigest: digest,
      outputSizeBytes: bytes.byteLength,
    });
    assert.ok(receipt.ok);
    const promoted = await promoteVerifiedArtifact({
      nousRoot,
      projectId,
      projectSlug,
      artifactId: `e399ap-art-${suffix}`,
      eventId: `e399ap-op-${suffix}`,
      pointer: `nous://project/${projectSlug}/runtime/${encodeURIComponent(relativePath)}`,
      digest,
      byteSize: bytes.byteLength,
      artifactClass: 'canonical_report',
      freshness: 'current',
      evidenceBinding: {
        claimId,
        criterionId,
        proofRole: 'execution_proof',
        context: bindingContext(),
        authority: authority(projectId, claimId),
        ingestion: admission(projectId, ingestionId, digest, bytes.byteLength),
        sanitizerReceipt: receipt.receipt,
      },
    }, pool as any);
    assert.equal(promoted.ok, true, `setup promotion failed: ${JSON.stringify(promoted)}`);

    const before = await observer.query(
      `SELECT id, lifecycle_state FROM evidence_binding_events WHERE project_id = $1`,
      [projectId],
    );
    assert.equal(before.rows.length, 1);
    const eventId = String(before.rows[0].id);

    const attempt = async (sql: string, params: unknown[]): Promise<string> =>
      await observer.query(sql, params).then(
        () => 'unexpectedly_succeeded',
        (error: unknown) => (error instanceof Error ? error.message : 'unknown'),
      );

    const updateError = await attempt(
      `UPDATE evidence_binding_events SET lifecycle_state = 'superseded' WHERE id = $1`,
      [eventId],
    );
    assert.match(updateError, /evidence_binding_events_append_only/, 'UPDATE must be rejected with a stable database error');

    const deleteError = await attempt('DELETE FROM evidence_binding_events WHERE id = $1', [eventId]);
    assert.match(deleteError, /evidence_binding_events_append_only/, 'DELETE must be rejected with a stable database error');

    const after = await observer.query(
      `SELECT id, lifecycle_state FROM evidence_binding_events WHERE project_id = $1`,
      [projectId],
    );
    assert.deepEqual(after.rows, before.rows, 'the append-only log is byte-for-byte unchanged after both attempts');
  } finally {
    await observer.query('DELETE FROM artifact_run_receipts WHERE project_id = $1', [projectId]).catch(() => undefined);
    await observer.query('DELETE FROM nous_events WHERE project_id = $1', [projectId]).catch(() => undefined);
    await observer.end().catch(() => undefined);
    await pool.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});
