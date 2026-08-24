import test from 'node:test';
import assert from 'node:assert/strict';
import { artifactContentIdentityFromDigest } from '../../persistence/artifact-content-identity.js';
import { K1_ELIGIBILITY_CONTRACT_VERSION, type AcceptedEvidenceMetadata } from '../eligibility.js';
import {
  EVIDENCE_RECHECK_CONTRACT_VERSION,
  planCurrentEvidenceDispatch,
  recheckCurrentEvidence,
  type EvidenceRecheckRequest,
} from '../evidence-recheck.js';

// ---------------------------------------------------------------------------
// Fixtures
//
// Identities mirror the real columns: `project_id` is a UUID, the binding id is
// the `evb_` identity `promoteVerifiedArtifact` derives, and `content_id` is the
// derived `cnt_` content identity — so a test cannot pass by agreeing with a
// value this module invented for itself.
// ---------------------------------------------------------------------------

const PROJECT = '11111111-1111-4111-8111-111111111111';
const OTHER_PROJECT = '22222222-2222-4222-8222-222222222222';
const BINDING = `evb_${'0'.repeat(32)}`;
const ARTIFACT = 'artifact-1';
const DIGEST = 'a'.repeat(64);
const OTHER_DIGEST = 'b'.repeat(64);
const SIZE = 512;
const CONTENT_ID = artifactContentIdentityFromDigest(PROJECT, DIGEST, SIZE).id;

const ANCHOR_DIGEST = 'c'.repeat(64);
const DEPENDENCY_FINGERPRINT = 'd'.repeat(64);

const metadata = (overrides: Partial<AcceptedEvidenceMetadata> = {}): AcceptedEvidenceMetadata => ({
  projectId: PROJECT,
  evidenceId: BINDING,
  contentDigest: DIGEST,
  sizeBytes: SIZE,
  sourceClass: 'architecture',
  schemaVersion: 1,
  ...overrides,
});

type Row = Record<string, unknown>;

const row = (overrides: Row = {}): Row => ({
  binding_id: BINDING,
  project_id: PROJECT,
  artifact_id: ARTIFACT,
  content_id: CONTENT_ID,
  lifecycle_state: 'current',
  anchor_selected_digest: ANCHOR_DIGEST,
  dependency_fingerprint: DEPENDENCY_FINGERPRINT,
  inspector_version: 'inspector-1.0.0',
  runner_version: 'runner-1.0.0',
  contract_version: 'evidence-contract-1',
  artifact_lifecycle_state: 'promoted',
  artifact_digest: DIGEST,
  // BIGINT columns arrive from pg as strings; the fixtures keep that shape so a
  // missing Number() coercion fails here rather than in production.
  artifact_size_bytes: String(SIZE),
  artifact_metadata: { artifactClass: 'architecture', freshness: 'current' },
  payload_deleted_at: null,
  content_digest: DIGEST,
  content_size_bytes: String(SIZE),
  digest_algorithm: 'sha256',
  digest_algorithm_version: '1',
  authority_tier: 'A',
  anchor_outcome: 'current',
  body_admitted: true,
  ingestion_class: 'durable_bounded',
  ...overrides,
});

/**
 * Minimal structural pg-like client (the `artifact-run-receipt` unit pattern).
 * It throws on any statement the module is not expected to issue, so an
 * unreviewed second query or a write fails loudly instead of silently passing.
 */
function fakeClient(options: { rows?: Row[]; fail?: boolean } = {}) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const rows = options.rows ?? [row()];
  const client = {
    async query(sql: string, params: unknown[] = []): Promise<{ rows: any[] }> {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      calls.push({ sql: normalized, params });
      if (options.fail) throw new Error('connection terminated unexpectedly at 10.0.0.1:5432');
      if (/^SELECT\b[\s\S]*\bFROM evidence_bindings\b/i.test(normalized)) {
        const [bindingId, projectId] = params as [string, string];
        return {
          rows: rows.filter((candidate) => candidate.binding_id === bindingId && candidate.project_id === projectId),
        };
      }
      throw new Error(`unexpected query: ${normalized.slice(0, 160)}`);
    },
    release() {},
  };
  return { client, calls };
}

const request = (overrides: Partial<EvidenceRecheckRequest> = {}): EvidenceRecheckRequest => ({
  metadata: metadata(),
  ...overrides,
});

// ---------------------------------------------------------------------------
// Positive path
// ---------------------------------------------------------------------------

test('produces a verified receipt for current, project-scoped, admitted evidence', async () => {
  const { client, calls } = fakeClient();

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.deepEqual(receipt, {
    outcome: 'verified',
    projectId: PROJECT,
    evidenceId: BINDING,
    contentDigest: DIGEST,
    sizeBytes: SIZE,
    sourceClass: 'architecture',
    containmentOk: true,
    available: true,
    digestOk: true,
    classOk: true,
  });
  // Exactly one bounded read; the recheck is not an N+1 crawl.
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params, [BINDING, PROJECT]);
});

test('the receipt is the exact shape classifyK1Eligibility consumes and carries no raw sink', async () => {
  const { client } = fakeClient();

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.deepEqual(Object.keys(receipt).sort(), [
    'available', 'classOk', 'containmentOk', 'contentDigest', 'digestOk',
    'evidenceId', 'outcome', 'projectId', 'sizeBytes', 'sourceClass',
  ]);
  for (const forbidden of ['body', 'sourceBody', 'prompt', 'transcript', 'path', 'model', 'provider', 'stdout']) {
    assert.equal(forbidden in receipt, false, `receipt must not carry ${forbidden}`);
  }
});

test('the query is scoped by project and reads only bounded metadata columns', async () => {
  const { client, calls } = fakeClient();

  await recheckCurrentEvidence(request(), client);

  const sql = calls[0].sql;
  assert.match(sql, /^SELECT\b/i);
  assert.match(sql, /WHERE eb\.id = \$1 AND eb\.project_id = \$2/i);
  // Project isolation is applied to the joined rows too, not only the binding.
  assert.match(sql, /JOIN artifact_registry ar ON ar\.id = eb\.artifact_id AND ar\.project_id = eb\.project_id/i);
  assert.match(sql, /JOIN artifact_content_identity aci ON aci\.id = eb\.content_id AND aci\.project_id = eb\.project_id/i);
  // No body/path column is selected: K1 needs metadata authority only.
  assert.doesNotMatch(sql, /\bar\.path\b/i);
  assert.doesNotMatch(sql, /\bINSERT\b|\bUPDATE\b|\bDELETE\b/i);
});

// ---------------------------------------------------------------------------
// Supersession, revocation, absence, cross-project
// ---------------------------------------------------------------------------

test('a superseded binding is stale and never dispatches', async () => {
  const { client } = fakeClient({ rows: [row({ lifecycle_state: 'superseded' })] });

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'stale');
  assert.equal(receipt.available, false);
});

test('a missing binding is unavailable and never dispatches', async () => {
  const { client } = fakeClient({ rows: [] });

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'unavailable');
  assert.equal(receipt.available, false);
});

test('cross-project evidence is never readable through a trusted project scope', async () => {
  // The row exists, but it belongs to another project.
  const { client } = fakeClient({ rows: [row({ project_id: OTHER_PROJECT })] });

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'unavailable');
  assert.equal(receipt.projectId, PROJECT);
});

test('a retired artifact version is unavailable even while its binding row is current', async () => {
  const { client } = fakeClient({ rows: [row({ artifact_lifecycle_state: 'superseded' })] });

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'unavailable');
});

test('a tombstoned payload is unavailable rather than a digest mismatch', async () => {
  const { client } = fakeClient({ rows: [row({ payload_deleted_at: '2026-08-24T00:00:00.000Z' })] });

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'unavailable');
  assert.equal(receipt.digestOk, false);
});

// ---------------------------------------------------------------------------
// Changed content identity
// ---------------------------------------------------------------------------

test('changed content digest is a mismatch and never dispatches', async () => {
  const { client } = fakeClient({
    rows: [row({ content_digest: OTHER_DIGEST, artifact_digest: OTHER_DIGEST })],
  });

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'mismatch');
  assert.equal(receipt.digestOk, false);
});

test('changed byte size is a mismatch even when the digest still agrees', async () => {
  const { client } = fakeClient({
    rows: [row({ content_size_bytes: String(SIZE + 1), artifact_size_bytes: String(SIZE + 1) })],
  });

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'mismatch');
  assert.equal(receipt.digestOk, false);
});

test('registry and content identity disagreeing with each other is a mismatch', async () => {
  const { client } = fakeClient({ rows: [row({ artifact_digest: OTHER_DIGEST })] });

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'mismatch');
});

test('a content_id that is not the derived identity for those bytes is a mismatch', async () => {
  const { client } = fakeClient({ rows: [row({ content_id: `cnt_${'9'.repeat(32)}` })] });

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'mismatch');
});

test('a non-sha256 digest algorithm is a mismatch, not a silent pass', async () => {
  const { client } = fakeClient({ rows: [row({ digest_algorithm: 'blake3' })] });

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'mismatch');
});

// ---------------------------------------------------------------------------
// Source class
// ---------------------------------------------------------------------------

test('a stored class that differs from the accepted metadata is ineligible', async () => {
  const { client } = fakeClient({
    rows: [row({ artifact_metadata: { artifactClass: 'ratified_decision', freshness: 'current' } })],
  });

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'ineligible');
  assert.equal(receipt.classOk, false);
});

test('a stored class outside the eligible K1 set is ineligible', async () => {
  const { client } = fakeClient({
    rows: [row({ artifact_metadata: { artifactClass: 'browser_capture', freshness: 'current' } })],
  });

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'ineligible');
  assert.equal(receipt.classOk, false);
});

test('artifact metadata delivered as a JSON string still classifies', async () => {
  const { client } = fakeClient({
    rows: [row({ artifact_metadata: JSON.stringify({ artifactClass: 'architecture', freshness: 'current' }) })],
  });

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'verified');
});

// ---------------------------------------------------------------------------
// Admission / authority metadata
// ---------------------------------------------------------------------------

test('evidence with no admission receipt has no durable authority and is ineligible', async () => {
  const { client } = fakeClient({
    rows: [row({ authority_tier: null, anchor_outcome: null, body_admitted: null, ingestion_class: null })],
  });

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'ineligible');
  assert.equal(receipt.containmentOk, false);
});

test('a merely qualified anchor outcome is not current authority', async () => {
  const { client } = fakeClient({ rows: [row({ anchor_outcome: 'qualified' })] });

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'ineligible');
  assert.equal(receipt.containmentOk, false);
});

test('an unadmitted body is ineligible', async () => {
  const { client } = fakeClient({ rows: [row({ body_admitted: false })] });

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'ineligible');
});

test('an out-of-class ingestion is ineligible', async () => {
  const { client } = fakeClient({ rows: [row({ ingestion_class: 'ephemeral_input' })] });

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'ineligible');
});

// ---------------------------------------------------------------------------
// Section 7 required digests + versions
// ---------------------------------------------------------------------------

test('a malformed section 7 anchor digest fails closed', async () => {
  const { client } = fakeClient({ rows: [row({ anchor_selected_digest: 'not-a-digest' })] });

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'failed');
});

test('a missing section 7 dependency fingerprint fails closed', async () => {
  const { client } = fakeClient({ rows: [row({ dependency_fingerprint: null })] });

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'failed');
});

test('a missing section 7 inspector/runner/contract version fails closed', async () => {
  for (const column of ['inspector_version', 'runner_version', 'contract_version']) {
    const { client } = fakeClient({ rows: [row({ [column]: null })] });

    const receipt = await recheckCurrentEvidence(request(), client);

    assert.equal(receipt.outcome, 'failed', `${column} must fail closed`);
  }
});

test('a declared section 7 context that disagrees with the stored binding is a mismatch', async () => {
  const { client } = fakeClient();

  const receipt = await recheckCurrentEvidence(
    request({
      expectedContext: {
        anchorSelectedDigest: ANCHOR_DIGEST,
        dependencyFingerprint: 'e'.repeat(64),
        inspectorVersion: 'inspector-1.0.0',
        runnerVersion: 'runner-1.0.0',
        contractVersion: 'evidence-contract-1',
      },
    }),
    client,
  );

  assert.equal(receipt.outcome, 'mismatch');
});

test('a declared section 7 context that matches the stored binding still verifies', async () => {
  const { client } = fakeClient();

  const receipt = await recheckCurrentEvidence(
    request({
      expectedContext: {
        anchorSelectedDigest: ANCHOR_DIGEST,
        dependencyFingerprint: DEPENDENCY_FINGERPRINT,
        inspectorVersion: 'inspector-1.0.0',
        runnerVersion: 'runner-1.0.0',
        contractVersion: 'evidence-contract-1',
      },
    }),
    client,
  );

  assert.equal(receipt.outcome, 'verified');
});

// ---------------------------------------------------------------------------
// Failure handling and the optional injected inspector
// ---------------------------------------------------------------------------

test('a database failure is a failed recheck, never an assumed pass', async () => {
  const { client } = fakeClient({ fail: true });

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'failed');
  assert.equal(receipt.available, false);
});

test('a malformed request fails closed without querying', async () => {
  const { client, calls } = fakeClient();

  const receipt = await recheckCurrentEvidence(
    request({ metadata: metadata({ contentDigest: 'nope' }) }),
    client,
  );

  assert.equal(receipt.outcome, 'failed');
  assert.equal(calls.length, 0);
});

test('no inspector is invoked when none is injected — metadata authority only', async () => {
  const { client } = fakeClient();

  const receipt = await recheckCurrentEvidence(request(), client);

  assert.equal(receipt.outcome, 'verified');
  assert.equal(receipt.digestOk, true);
});

test('an injected inspector can only downgrade a verified metadata verdict', async () => {
  const { client } = fakeClient();
  const seen: unknown[] = [];

  const receipt = await recheckCurrentEvidence(request(), client, {
    inspectDigest: async (input) => {
      seen.push(input);
      return { available: true, containmentOk: true, digestOk: false };
    },
  });

  assert.equal(receipt.outcome, 'mismatch');
  assert.equal(receipt.digestOk, false);
  assert.equal(seen.length, 1);
  // The inspector receives bounded identity only — never a body or a raw path.
  assert.deepEqual(Object.keys(seen[0] as object).sort(), [
    'artifactId', 'contentDigest', 'projectId', 'sizeBytes',
  ]);
});

test('an injected inspector is not consulted once metadata authority already failed', async () => {
  const { client } = fakeClient({ rows: [row({ lifecycle_state: 'superseded' })] });
  let called = 0;

  const receipt = await recheckCurrentEvidence(request(), client, {
    inspectDigest: async () => {
      called += 1;
      return { available: true, containmentOk: true, digestOk: true };
    },
  });

  assert.equal(receipt.outcome, 'stale');
  assert.equal(called, 0);
});

test('an injected inspector can never upgrade a failed metadata verdict', async () => {
  const { client } = fakeClient({ rows: [row({ content_digest: OTHER_DIGEST, artifact_digest: OTHER_DIGEST })] });

  const receipt = await recheckCurrentEvidence(request(), client, {
    inspectDigest: async () => ({ available: true, containmentOk: true, digestOk: true }),
  });

  assert.equal(receipt.outcome, 'mismatch');
});

test('an inspector that throws fails closed', async () => {
  const { client } = fakeClient();

  const receipt = await recheckCurrentEvidence(request(), client, {
    inspectDigest: async () => {
      throw new Error('inspector unavailable');
    },
  });

  assert.equal(receipt.outcome, 'failed');
});

test('an inspector reporting missing bytes is unavailable', async () => {
  const { client } = fakeClient();

  const receipt = await recheckCurrentEvidence(request(), client, {
    inspectDigest: async () => ({ available: false, containmentOk: true, digestOk: true }),
  });

  assert.equal(receipt.outcome, 'unavailable');
});

test('an inspector reporting broken containment is a failed recheck', async () => {
  const { client } = fakeClient();

  const receipt = await recheckCurrentEvidence(request(), client, {
    inspectDigest: async () => ({ available: true, containmentOk: false, digestOk: true }),
  });

  assert.equal(receipt.outcome, 'failed');
  assert.equal(receipt.containmentOk, false);
});

// ---------------------------------------------------------------------------
// Orchestration helper: recheck -> classify -> bounded intent
// ---------------------------------------------------------------------------

test('the orchestration helper emits one bounded intent for current evidence', async () => {
  const { client } = fakeClient();

  const plan = await planCurrentEvidenceDispatch(request(), client);

  assert.equal(plan.contractVersion, EVIDENCE_RECHECK_CONTRACT_VERSION);
  assert.equal(plan.recheck.outcome, 'verified');
  assert.equal(plan.decision.eligible, true);
  assert.notEqual(plan.hostDispatchIntent, null);
  assert.equal(plan.hostDispatchIntent?.contractVersion, K1_ELIGIBILITY_CONTRACT_VERSION);
  assert.equal(plan.hostDispatchIntent?.projectId, PROJECT);
  assert.equal(plan.hostDispatchIntent?.evidenceId, BINDING);
  assert.match(plan.hostDispatchIntent?.jobId ?? '', /^job_[0-9a-f]{32}$/);
  assert.match(plan.hostDispatchIntent?.intentId ?? '', /^knowledge_dispatch_[0-9a-f]{32}$/);
});

test('the intent is deterministic across repeated rechecks of unchanged evidence', async () => {
  const first = await planCurrentEvidenceDispatch(request(), fakeClient().client);
  const second = await planCurrentEvidenceDispatch(request(), fakeClient().client);

  assert.deepEqual(first.hostDispatchIntent, second.hostDispatchIntent);
});

test('the orchestration helper names no host, model, provider, or prompt', async () => {
  const { client } = fakeClient();

  const plan = await planCurrentEvidenceDispatch(request(), client);

  const serialized = JSON.stringify(plan);
  for (const forbidden of ['model', 'provider', 'prompt', 'transcript', 'apiKey', 'command', 'spawn']) {
    assert.equal(serialized.includes(forbidden), false, `plan must not mention ${forbidden}`);
  }
});

test('every non-current evidence state yields no dispatch intent', async () => {
  const cases: Array<[string, Row[]]> = [
    ['superseded binding', [row({ lifecycle_state: 'superseded' })]],
    ['missing binding', []],
    ['cross-project binding', [row({ project_id: OTHER_PROJECT })]],
    ['changed digest', [row({ content_digest: OTHER_DIGEST, artifact_digest: OTHER_DIGEST })]],
    ['changed size', [row({ content_size_bytes: String(SIZE + 4), artifact_size_bytes: String(SIZE + 4) })]],
    ['retired artifact', [row({ artifact_lifecycle_state: 'superseded' })]],
    ['deleted payload', [row({ payload_deleted_at: '2026-08-24T00:00:00.000Z' })]],
    ['revoked authority', [row({ body_admitted: false })]],
    ['ineligible class', [row({ artifact_metadata: { artifactClass: 'browser_capture' } })]],
    ['missing admission', [row({ anchor_outcome: null, authority_tier: null, body_admitted: null, ingestion_class: null })]],
    ['malformed section 7 context', [row({ dependency_fingerprint: null })]],
  ];

  for (const [label, rows] of cases) {
    const { client } = fakeClient({ rows });

    const plan = await planCurrentEvidenceDispatch(request(), client);

    assert.equal(plan.decision.eligible, false, `${label} must be ineligible`);
    assert.equal(plan.hostDispatchIntent, null, `${label} must create no intent`);
  }
});

test('a database failure creates no dispatch intent', async () => {
  const { client } = fakeClient({ fail: true });

  const plan = await planCurrentEvidenceDispatch(request(), client);

  assert.equal(plan.decision.eligible, false);
  assert.equal(plan.hostDispatchIntent, null);
});
