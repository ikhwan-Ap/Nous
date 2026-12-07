import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join, normalize } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { deriveKnowledgeJobIdentity } from '../../lib/knowledge/contracts.js';
import {
  createPostgresKnowledgeDispatchDependencies,
  createPostgresKnowledgeDispatchRuntimeDependencies,
} from '../../lib/knowledge/knowledge-dispatch-runtime.js';
import {
  K2_DISPATCH_ONCE_CONTRACT_VERSION,
  parseK2DispatchOnceArgs,
  runK2DispatchOnce,
} from '../k2-dispatch-once.js';

const REPO_ROOT = normalize(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..'));
const SCRIPT_PATH = join(REPO_ROOT, 'architecture', 'src', 'scripts', 'k2-dispatch-once.ts');

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const DIGEST = 'a'.repeat(64);
const ANCHOR = 'b'.repeat(64);
const DEPENDENCY = 'c'.repeat(64);
const CAPSULE_ID = `kcap_${'d'.repeat(32)}`;
const HOLDER_ID = 'nous-k2-once:4242';

function makeClaimRow(holderId: string = HOLDER_ID) {
  const id = deriveKnowledgeJobIdentity({
    projectId: PROJECT_ID,
    evidenceId: 'binding-1',
    contentDigest: DIGEST,
    sizeBytes: 128,
    sourceClass: 'architecture',
    schemaVersion: 1,
  });
  assert.ok(id.ok);
  return {
    project_id: PROJECT_ID,
    project_slug: 'nous',
    artifact_id: 'artifact-1',
    job_id: id.value.jobId,
    evidence_id: 'binding-1',
    content_digest: DIGEST,
    size_bytes: '128',
    source_class: 'architecture',
    schema_version: 1,
    lease_holder_id: holderId,
    attempts: 1,
    lease_epoch: 1,
    generation: 1,
    lease_expires_at: new Date('2099-01-01T00:00:00.000Z'),
    claim_id: 'claim-1',
    criterion_id: 'criterion-1',
    proof_role: 'review_proof',
    anchor_selected_digest: ANCHOR,
    dependency_fingerprint: DEPENDENCY,
    inspector_version: 'inspector-1',
    runner_version: 'runner-1',
    contract_version: 'evidence-binding-v1',
  };
}

test('parseK2DispatchOnceArgs validates --project and --holder-id strictly', () => {
  assert.deepEqual(parseK2DispatchOnceArgs(['--project', 'nous'], 777), {
    ok: true,
    projectSlug: 'nous',
    holderId: 'nous-k2-once:777',
  });
  assert.deepEqual(
    parseK2DispatchOnceArgs(['--project', 'nous', '--holder-id', 'tauri.k2:01'], 777),
    {
      ok: true,
      projectSlug: 'nous',
      holderId: 'tauri.k2:01',
    },
  );

  for (const invalid of [
    [],
    ['--project'],
    ['--project', '-leading-dash'],
    ['--project', 'nous', '--unknown-flag'],
    ['--project', 'nous', '--project', 'dup'],
    ['--project', 'nous', '--holder-id', '--bad'],
    ['--project', 'bad/path'],
    ['positional'],
  ]) {
    assert.deepEqual(parseK2DispatchOnceArgs(invalid, 777), {
      ok: false,
      reason: 'invalid_args',
      exitCode: 2,
    });
  }
});

test('runK2DispatchOnce enforces exit codes 0, 1, 2, and 3 and never leaks sentinel secrets', async () => {
  const sentinel = 'jev-fake-SENTINEL-token-9988776655';

  // Exit 2: invalid_args
  const badArgs = await runK2DispatchOnce({
    argv: ['--bad'],
    env: { NOUS_K2_JEV_TOKEN: sentinel, NOUS_K2_ACTIVE_SOURCE: 'keychain' },
  });
  assert.equal(badArgs.exitCode, 2);
  assert.deepEqual(badArgs.output, {
    contractVersion: K2_DISPATCH_ONCE_CONTRACT_VERSION,
    ok: false,
    status: 'rejected',
    reason: 'invalid_args',
    activeSource: 'keychain',
  });
  assert.equal(badArgs.jsonLine.includes(sentinel), false);

  // Exit 2: missing_database_url
  const missingDb = await runK2DispatchOnce({
    argv: ['--project', 'nous'],
    env: { NOUS_K2_JEV_TOKEN: sentinel, NOUS_K2_ACTIVE_SOURCE: 'keychain' },
  });
  assert.equal(missingDb.exitCode, 2);
  assert.equal(missingDb.output.reason, 'missing_database_url');
  assert.equal(missingDb.jsonLine.includes(sentinel), false);

  // Exit 3: keyring_unavailable
  const noKeyring = await runK2DispatchOnce({
    argv: ['--project', 'nous'],
    env: {
      NOUS_DATABASE_URL: 'postgresql://127.0.0.1:5432/nous_fake',
      NOUS_K2_ADAPTER: 'jev',
      NOUS_K2_KEYRING_STATUS: 'keyring_unavailable',
    },
  });
  assert.equal(noKeyring.exitCode, 3);
  assert.equal(noKeyring.output.reason, 'keyring_unavailable');
  assert.equal(noKeyring.output.activeSource, 'none');

  // Exit 3: binding_unconfigured (including forbidden `agy` K2 adapter)
  const unconfigured = await runK2DispatchOnce({
    argv: ['--project', 'nous'],
    env: {
      NOUS_DATABASE_URL: 'postgresql://127.0.0.1:5432/nous_fake',
      NOUS_K2_ADAPTER: 'agy',
      NOUS_K2_JEV_TOKEN: sentinel,
    },
  });
  assert.equal(unconfigured.exitCode, 3);
  assert.equal(unconfigured.output.reason, 'binding_unconfigured');
  assert.equal(unconfigured.jsonLine.includes(sentinel), false);

  // Exit 0: claimed + empty
  const claimed = await runK2DispatchOnce({
    argv: ['--project', 'nous', '--holder-id', HOLDER_ID],
    env: {
      NOUS_DATABASE_URL: 'postgresql://127.0.0.1:5432/nous_fake',
      NOUS_K2_ADAPTER: 'jev',
      NOUS_K2_JEV_ENDPOINT: 'https://jev.example/classify',
      NOUS_K2_MODEL: 'system-one',
      NOUS_K2_JEV_TOKEN: sentinel,
      NOUS_K2_ACTIVE_SOURCE: 'keychain',
    },
    createDispatchDeps: () => ({
      claim: async () => ({
        status: 'claimed' as const,
        dispatch: {
          contractVersion: 'k2_transport/v1' as const,
          capsuleId: CAPSULE_ID,
          capsuleDigest: DIGEST,
          jobId: `job_${'1'.repeat(32)}`,
          projectId: PROJECT_ID,
          leaseId: HOLDER_ID,
          attempt: 1,
          operationIdempotencyKey: 'intent-1',
          capsule: {} as never,
          resultContract: { proposalSchemaVersion: 2, maxResultBytes: 65536 },
        },
        source: {
          artifactId: 'art-1',
          evidenceId: 'ev-1',
          contentDigest: DIGEST,
          sizeBytes: 128,
        },
      }),
      submit: async () => ({ status: 'rejected' as const, reason: 'dispatch_failed' }),
    }),
  });
  assert.equal(claimed.exitCode, 0);
  assert.deepEqual(claimed.output, {
    contractVersion: K2_DISPATCH_ONCE_CONTRACT_VERSION,
    ok: true,
    status: 'claimed',
    capsuleId: CAPSULE_ID,
    activeSource: 'keychain',
  });
  assert.equal(claimed.jsonLine.includes(sentinel), false);

  const empty = await runK2DispatchOnce({
    argv: ['--project', 'nous'],
    env: {
      NOUS_DATABASE_URL: 'postgresql://127.0.0.1:5432/nous_fake',
      NOUS_K2_ADAPTER: 'jev',
      NOUS_K2_JEV_ENDPOINT: 'https://jev.example/classify',
      NOUS_K2_MODEL: 'system-one',
    },
    createDispatchDeps: () => ({
      claim: async () => ({ status: 'empty' as const }),
      submit: async () => ({ status: 'rejected' as const, reason: 'dispatch_failed' }),
    }),
  });
  assert.equal(empty.exitCode, 0);
  assert.equal(empty.output.status, 'empty');
  assert.equal(empty.output.activeSource, 'none');

  // Exit 3: fallback_target_uncalibrated & calibration_below_threshold
  for (const reason3 of ['fallback_target_uncalibrated', 'calibration_below_threshold'] as const) {
    const res3 = await runK2DispatchOnce({
      argv: ['--project', 'nous'],
      env: {
        NOUS_DATABASE_URL: 'postgresql://127.0.0.1:5432/nous_fake',
        NOUS_K2_ADAPTER: 'jev',
        NOUS_K2_JEV_ENDPOINT: 'https://jev.example/classify',
        NOUS_K2_MODEL: 'system-one',
      },
      createDispatchDeps: () => ({
        claim: async () => ({ status: 'rejected' as const, reason: reason3 }),
        submit: async () => ({ status: 'rejected' as const, reason: 'dispatch_failed' }),
      }),
    });
    assert.equal(res3.exitCode, 3);
    assert.equal(res3.output.reason, reason3);
  }

  // Exit 1: dispatch_failed / secret-bearing thrown exception scrubbed
  const thrown = await runK2DispatchOnce({
    argv: ['--project', 'nous'],
    env: {
      NOUS_DATABASE_URL: 'postgresql://127.0.0.1:5432/nous_fake',
      NOUS_K2_ADAPTER: 'jev',
      NOUS_K2_JEV_ENDPOINT: 'https://jev.example/classify',
      NOUS_K2_MODEL: 'system-one',
      NOUS_K2_JEV_TOKEN: sentinel,
    },
    createDispatchDeps: () => ({
      claim: async () => {
        throw new Error(`Bearer ${sentinel}`);
      },
      submit: async () => ({ status: 'rejected' as const, reason: 'dispatch_failed' }),
    }),
  });
  assert.equal(thrown.exitCode, 1);
  assert.equal(thrown.output.reason, 'dispatch_failed');
  assert.equal(thrown.jsonLine.includes(sentinel), false);
});

test('knowledge-dispatch-runtime enforces K2 calibrated-target gate (fallback_target_uncalibrated) and preserves standalone mcp-server behavior', async () => {
  const row = makeClaimRow();
  const makeFakeClient = () => {
    const storedCapsules = new Map<string, Record<string, unknown>>();
    return {
      query: async (sql: string, params?: unknown[]) => {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
          return { rows: [] };
        }
        if (sql.includes('WITH candidate AS')) {
          return { rows: [row] };
        }
        if (sql.includes('INSERT INTO knowledge_capsule_identity')) {
          const key = `${String(params?.[0])}:${String(params?.[1])}:${String(params?.[2])}`;
          const saved = {
            project_id: params?.[0],
            job_id: params?.[1],
            operation_id: params?.[2],
            capsule_id: params?.[3],
            capsule_digest: params?.[4],
            lease_id: params?.[7],
            attempt: params?.[8],
            inserted: true,
          };
          storedCapsules.set(key, saved);
          return { rows: [saved] };
        }
        if (sql.includes('FROM knowledge_capsule_identity')) {
          const key = `${String(params?.[0])}:${String(params?.[1])}:${String(params?.[2])}`;
          const found = storedCapsules.get(key);
          return { rows: found ? [found] : [] };
        }
        return { rows: [] };
      },
    };
  };

  // 1. Standalone `mcp-server.ts` pattern: no K2 adapter configured -> dispatchSemantic stays unbound.
  const standaloneRuntime = createPostgresKnowledgeDispatchRuntimeDependencies(makeFakeClient(), {
    holderId: HOLDER_ID,
    env: {},
  });
  assert.equal(standaloneRuntime.dispatchSemantic, undefined);
  assert.deepEqual(standaloneRuntime.readDispatchReceiptMeta?.(), { activeSource: 'none' });

  // 2. Uncalibrated K2 fallback target (sampleCount = 20 < nMin = 100) fails closed with `fallback_target_uncalibrated`!
  const uncalibratedDeps = createPostgresKnowledgeDispatchDependencies({
    holderId: HOLDER_ID,
    client: makeFakeClient(),
    // Primary Jev adapter fails closed (`binding_unconfigured` missing endpoint), triggering fallback check:
    env: {},
    k2Settings: { adapter: 'jev', endpoint: '', model: 'system-one' },
    requireConfiguredAdapter: true,
    k2Fallback: {
      enabled: true,
      targetSettings: {
        adapter: 'jev',
        endpoint: 'https://backup.example/classify',
        model: 'system-one',
      },
      targetCalibration: {
        passed: true,
        sampleCount: 20, // < 100 n_min -> MUST refuse!
        nMin: 100,
      },
    },
  });
  const uncalibratedClaim = await uncalibratedDeps.claim('nous');
  assert.deepEqual(uncalibratedClaim, {
    status: 'rejected',
    reason: 'fallback_target_uncalibrated',
  });
});

test('CLI subprocess k2-dispatch-once.ts emits single-line JSON stdout and exact exit codes', () => {
  const sentinel = 'jev-fake-SUBPROC-SENTINEL-112233';
  const res2 = spawnSync(
    process.execPath,
    ['--import', 'tsx', SCRIPT_PATH, '--project', '-invalid'],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        NOUS_K2_JEV_TOKEN: sentinel,
        NOUS_K2_ACTIVE_SOURCE: 'keychain',
      },
      encoding: 'utf8',
      timeout: 15_000,
    },
  );
  assert.equal(res2.status, 2);
  const lines2 = res2.stdout.trim().split('\n');
  assert.equal(lines2.length, 1);
  assert.equal(res2.stdout.includes(sentinel), false);
  const parsed2 = JSON.parse(lines2[0]!) as Record<string, unknown>;
  assert.deepEqual(parsed2, {
    contractVersion: 'k2_dispatch_once/v1',
    ok: false,
    status: 'rejected',
    reason: 'invalid_args',
    activeSource: 'keychain',
  });

  const res3 = spawnSync(
    process.execPath,
    ['--import', 'tsx', SCRIPT_PATH, '--project', 'nous', '--holder-id', 'tauri.test:1'],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        NOUS_DATABASE_URL: 'postgresql://127.0.0.1:5432/nous_fake',
        NOUS_WORKER_DATABASE_URL: '',
        NOUS_K2_ADAPTER: '',
        NOUS_K2_JEV_TOKEN: '',
        NOUS_K2_ACTIVE_SOURCE: 'none',
      },
      encoding: 'utf8',
      timeout: 15_000,
    },
  );
  assert.equal(res3.status, 3);
  const lines3 = res3.stdout.trim().split('\n');
  assert.equal(lines3.length, 1);
  const parsed3 = JSON.parse(lines3[0]!) as Record<string, unknown>;
  assert.deepEqual(parsed3, {
    contractVersion: 'k2_dispatch_once/v1',
    ok: false,
    status: 'rejected',
    reason: 'binding_unconfigured',
    activeSource: 'none',
  });
});
