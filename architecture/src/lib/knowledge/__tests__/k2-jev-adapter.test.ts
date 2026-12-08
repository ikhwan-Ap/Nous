import assert from 'node:assert/strict';
import test from 'node:test';
import {
  JEV_CLASSIFY_REQUEST_CONTRACT_VERSION,
  JEV_NEIGHBORHOOD_KEYS_MAX,
  createJevK2Adapter,
  type ActiveCredentialSource,
  type CredentialReader,
} from '../k2-jev-adapter.js';
import { selectK2Model } from '../k2-model-selection.js';
import { classifyK1Eligibility } from '../eligibility.js';
import { buildSemanticCapsule, type SemanticCapsuleBinding } from '../semantic-capsule.js';
import type { BoundedHostDispatchRequest } from '../k2-transport.js';

const binding: SemanticCapsuleBinding = {
  claimId: 'claim-1',
  criterionId: 'criterion-1',
  proofRole: 'architecture-review',
  anchorSelectedDigest: 'b'.repeat(64),
  dependencyFingerprint: 'c'.repeat(64),
  inspectorVersion: 'inspector-1.0.0',
  runnerVersion: 'runner-1.0.0',
  contractVersion: 'evidence-binding-1.0.0',
};

function makeDispatchRequest(sizeBytes = 64): BoundedHostDispatchRequest {
  const decision = classifyK1Eligibility({
    metadata: {
      projectId: '11111111-1111-4111-8111-111111111111',
      evidenceId: 'evidence-1',
      contentDigest: 'a'.repeat(64),
      sizeBytes,
      sourceClass: 'architecture',
      schemaVersion: 1,
    },
    recheck: {
      outcome: 'verified',
      projectId: '11111111-1111-4111-8111-111111111111',
      evidenceId: 'evidence-1',
      contentDigest: 'a'.repeat(64),
      sizeBytes,
      sourceClass: 'architecture',
      containmentOk: true,
      available: true,
      digestOk: true,
      classOk: true,
    },
  });
  assert.equal(decision.eligible, true);
  if (!decision.eligible) throw new Error('expected eligible intent');
  const built = buildSemanticCapsule({
    projectSlug: 'nous',
    hostDispatchIntent: decision.hostDispatchIntent,
    binding,
    operationIdempotencyKey: decision.hostDispatchIntent.intentId,
  });
  assert.equal(built.ok, true);
  if (!built.ok) throw new Error('expected valid capsule');
  const capsule = built.value;
  return {
    contractVersion: 'k2_transport/v1',
    capsuleId: capsule.capsuleId,
    capsuleDigest: capsule.capsuleDigest,
    jobId: capsule.source.jobId,
    projectId: capsule.projectId,
    leaseId: 'lease-1',
    attempt: 1,
    operationIdempotencyKey: capsule.operationIdempotencyKey,
    capsule,
    resultContract: {
      proposalSchemaVersion: 2,
      maxResultBytes: 65536,
    },
  };
}

test('selectK2Model resolves confined choices and rejects multi-value or unsupported targets', () => {
  assert.deepEqual(
    selectK2Model({ adapter: 'jev', envModel: 'system-env-1', operatorModel: 'system-op-1' }),
    { modelId: 'system-env-1', choiceReasonCode: 'operator_env_override' },
  );
  // Whitespace env string never shadows operator setting
  assert.deepEqual(
    selectK2Model({ adapter: 'jev', envModel: '   ', operatorModel: 'system-op-1' }),
    { modelId: 'system-op-1', choiceReasonCode: 'operator_selected_model' },
  );
  assert.deepEqual(
    selectK2Model({ adapter: 'cursor-agent', advertisedFastDefault: 'composer-fast' }),
    { modelId: 'composer-fast', choiceReasonCode: 'advertised_fast_default' },
  );
  assert.equal(selectK2Model({ adapter: 'jev' }).choiceReasonCode, 'static_safe_default');
  assert.throws(() => selectK2Model({ adapter: 'jev', envModel: 'a,b' }), /binding_unconfigured/);
  assert.throws(() => selectK2Model({ adapter: 'agy' as never }), /binding_unconfigured/);
});

test('createJevK2Adapter uses CredentialReader, records activeSource, never embeds token in body, and sends bounded neighborhoodKeys', async () => {
  let reads = 0;
  let seenBody = '';
  let seenToken: string | undefined;
  let metaSeen: { activeSource: ActiveCredentialSource; choiceReasonCode?: string } | undefined;

  const reader: CredentialReader = {
    async read() {
      reads += 1;
      return { token: '  sk-test-SENTINEL  ', activeSource: 'keychain' };
    },
  };

  const adapter = createJevK2Adapter(
    {
      endpoint: 'https://jev.example/classify',
      model: 'system-one',
      choiceReasonCode: 'operator_selected_model',
      neighborhoodKeys: ['key-1', 'key-2'],
      onDispatchMeta: (meta) => {
        metaSeen = meta;
      },
    },
    reader,
    async (_endpoint, body, token) => {
      seenBody = body;
      seenToken = token;
      return { proposals: [] };
    },
  );

  await adapter.dispatch(makeDispatchRequest());
  assert.equal(reads, 1);
  assert.equal(seenToken, 'sk-test-SENTINEL');
  assert.equal(metaSeen?.activeSource, 'keychain');
  assert.equal(metaSeen?.choiceReasonCode, 'operator_selected_model');
  assert.doesNotMatch(seenBody, /sk-test-SENTINEL|apiKey|token|authorization/i);
  const parsed = JSON.parse(seenBody) as Record<string, unknown>;
  assert.equal(parsed.contractVersion, JEV_CLASSIFY_REQUEST_CONTRACT_VERSION);
  assert.equal('prompt' in parsed, false);
  assert.deepEqual(parsed.neighborhoodKeys, ['key-1', 'key-2']);
});

test('createJevK2Adapter accepts modelSelector and request-level neighborhoodKeys', async () => {
  let seenBody = '';
  let seenMeta: { activeSource: ActiveCredentialSource; choiceReasonCode?: string } | undefined;
  const adapter = createJevK2Adapter(
    {
      endpoint: 'https://jev.example/classify',
      modelSelector: () => selectK2Model({ adapter: 'jev', operatorModel: 'system-selected-2' }),
      onDispatchMeta: (meta) => {
        seenMeta = meta;
      },
    },
    { read: async () => ({ token: 'sk-test-SENTINEL', activeSource: 'env' as const }) },
    async (_endpoint, body) => {
      seenBody = body;
      return { proposals: [] };
    },
  );
  const reqWithKeys = { ...makeDispatchRequest(), neighborhoodKeys: ['ctx-req-1'] };
  await adapter.dispatch(reqWithKeys as unknown as BoundedHostDispatchRequest);
  const parsed = JSON.parse(seenBody) as Record<string, unknown>;
  assert.equal(parsed.model, 'system-selected-2');
  assert.deepEqual(parsed.neighborhoodKeys, ['ctx-req-1']);
  assert.equal(seenMeta?.choiceReasonCode, 'operator_selected_model');
  assert.equal(seenMeta?.activeSource, 'env');
});

test('createJevK2Adapter collapses whitespace tokens to undefined/none and maps reader failures to binding_unconfigured', async () => {
  let seenToken: string | undefined = 'should-clear';
  let seenSource: ActiveCredentialSource | undefined;

  const whitespaceAdapter = createJevK2Adapter(
    {
      endpoint: 'https://jev.example/classify',
      model: 'system-one',
      onDispatchMeta: (meta) => {
        seenSource = meta.activeSource;
      },
    },
    { read: async () => ({ token: '   ', activeSource: 'env' }) },
    async (_endpoint, _body, token) => {
      seenToken = token;
      return { proposals: [] };
    },
  );
  await whitespaceAdapter.dispatch(makeDispatchRequest());
  assert.equal(seenToken, undefined);
  assert.equal(seenSource, 'none');

  const failingReaderAdapter = createJevK2Adapter(
    { endpoint: 'https://jev.example/classify', model: 'system-one' },
    { read: async () => { throw new Error('secret-store-locked: sk-test-SENTINEL'); } },
  );
  await assert.rejects(
    () => failingReaderAdapter.dispatch(makeDispatchRequest()),
    (err: Error) => {
      assert.equal(err.message, 'binding_unconfigured');
      assert.doesNotMatch(err.message, /SENTINEL|locked/);
      return true;
    },
  );
});

test('createJevK2Adapter settles prefilter-ineligible capsules with 0 post calls and rejects oversized neighborhoodKeys', async () => {
  let postCalls = 0;
  let readerCalls = 0;
  const noopAdapter = createJevK2Adapter(
    { endpoint: 'https://jev.example/classify', model: 'system-one' },
    {
      read: async () => {
        readerCalls += 1;
        return { token: 'sk-test-SENTINEL', activeSource: 'keychain' };
      },
    },
    async () => {
      postCalls += 1;
      return { proposals: [] };
    },
  );

  const noopResult = await noopAdapter.dispatch(makeDispatchRequest(4)) as {
    eligible?: boolean;
    noopReason?: string;
    modelCalls?: number;
  };
  assert.equal(postCalls, 0);
  assert.equal(readerCalls, 0);
  assert.equal(noopResult.eligible, false);
  assert.equal(noopResult.noopReason, 'low_signal_size');
  assert.equal(noopResult.modelCalls, 0);

  const tooManyKeysAdapter = createJevK2Adapter(
    {
      endpoint: 'https://jev.example/classify',
      model: 'system-one',
      neighborhoodKeys: Array.from({ length: JEV_NEIGHBORHOOD_KEYS_MAX + 1 }, (_, i) => `k-${i}`),
    },
    async () => {
      postCalls += 1;
      return { proposals: [] };
    },
  );
  await assert.rejects(() => tooManyKeysAdapter.dispatch(makeDispatchRequest()), /binding_unconfigured/);
  assert.equal(postCalls, 0);
});

test('createJevK2Adapter passes AbortSignal timeout to fetch on real HTTP path', async () => {
  const originalFetch = globalThis.fetch;
  let capturedSignal: AbortSignal | null | undefined;
  let capturedAuth: string | undefined;
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    capturedSignal = init?.signal;
    capturedAuth = (init?.headers as Record<string, string> | undefined)?.authorization;
    return new Response(JSON.stringify({ proposals: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const adapter = createJevK2Adapter(
      { endpoint: 'https://jev.example/classify', model: 'system-one' },
      { read: async () => ({ token: 'sk-test-SENTINEL', activeSource: 'keychain' as const }) },
    );
    const out = await adapter.dispatch(makeDispatchRequest());
    assert.deepEqual(out, { proposals: [] });
    assert.equal(capturedAuth, 'Bearer sk-test-SENTINEL');
    assert.ok(capturedSignal instanceof AbortSignal);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
