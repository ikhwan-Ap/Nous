import assert from 'node:assert/strict';
import test from 'node:test';
import { createConfiguredK2Adapter } from '../k2-adapter-config.js';
import { proposalsFromStandInText } from '../k2-grok-stand-in.js';
import { createJevK2Adapter, type JevDispatchMeta } from '../k2-jev-adapter.js';
import type { BoundedHostDispatchRequest } from '../k2-transport.js';

const request = {
  capsuleId: `kcap_${'a'.repeat(32)}`,
  capsuleDigest: 'b'.repeat(64),
  jobId: `job_${'c'.repeat(32)}`,
  projectId: 'nous',
  resultContract: { proposalSchemaVersion: 2 },
  capsule: { source: { evidenceId: 'evidence-1', contentDigest: 'd'.repeat(64) } },
} as unknown as BoundedHostDispatchRequest;

test('an unset, unknown, whitespace, or agy K2 adapter binds nothing', () => {
  assert.equal(createConfiguredK2Adapter({}), undefined);
  assert.equal(createConfiguredK2Adapter({ NOUS_K2_ADAPTER: 'openai' }), undefined);
  assert.equal(createConfiguredK2Adapter({ NOUS_K2_ADAPTER: 'agy' }), undefined);
  assert.equal(createConfiguredK2Adapter({}, { settings: { adapter: 'agy' } }), undefined);
  assert.equal(createConfiguredK2Adapter({ NOUS_K2_ADAPTER: '' }), undefined);
  assert.equal(createConfiguredK2Adapter({ NOUS_K2_ADAPTER: '   ' }), undefined);
});

test('grok-build, cursor-agent, and jev are the three configured kinds', () => {
  assert.equal(typeof createConfiguredK2Adapter({ NOUS_K2_ADAPTER: 'grok-build' })?.dispatch, 'function');
  assert.equal(typeof createConfiguredK2Adapter({ NOUS_K2_ADAPTER: 'cursor-agent' })?.dispatch, 'function');
  assert.equal(typeof createConfiguredK2Adapter({ NOUS_K2_ADAPTER: 'jev' })?.dispatch, 'function');
});

test('the stand-in keeps capsule identity and only the proposals the CLI returned', () => {
  const parsed = proposalsFromStandInText(
    'Here is the object:\n{"proposals":[{"proposalId":"p1","knowledgeKind":"entity","deltaClass":"new","statement":"A desk lists threads.","dependencies":[],"governingDecisionIds":[]}]}',
    request,
  ) as { capsuleId: string; evidenceId: string; proposals: unknown[] };
  assert.equal(parsed.capsuleId, request.capsuleId);
  assert.equal(parsed.evidenceId, 'evidence-1');
  assert.equal(parsed.proposals.length, 1);
  assert.equal(proposalsFromStandInText('no object here', request), undefined);
});

test('jev fails closed without one endpoint and one model, and posts that pair only', async () => {
  await assert.rejects(
    () => createJevK2Adapter({ endpoint: undefined, model: undefined }).dispatch(request),
    /binding_unconfigured/,
  );
  await assert.rejects(
    () => createJevK2Adapter({
      endpoint: 'https://a.example/v1,https://b.example/v1',
      model: 'system-one',
    }).dispatch(request),
    /binding_unconfigured/,
  );

  let seen: { endpoint: string; body: string; token: string | undefined } | undefined;
  const adapter = createJevK2Adapter({
    endpoint: 'https://jev.example/classify',
    model: 'system-one',
    token: 'secret-token',
  }, async (endpoint, body, token) => {
    seen = { endpoint, body, token };
    return { proposals: [] };
  });
  const result = await adapter.dispatch(request);
  assert.deepEqual(result, { proposals: [] });
  assert.equal(seen?.endpoint, 'https://jev.example/classify');
  assert.equal(seen?.token, 'secret-token');
  const body = JSON.parse(seen?.body ?? '{}') as { model: string; capsuleId: string };
  assert.equal(body.model, 'system-one');
  assert.equal(body.capsuleId, request.capsuleId);
  assert.equal('prompt' in body, false);
});

test('injectable credentialReader & settings work when env is unset and empty/whitespace env never shadows them', async () => {
  let seenEndpoint = '';
  let seenBody = '';
  let seenToken: string | undefined;
  let seenMeta: JevDispatchMeta | undefined;
  let readerCalls = 0;

  // G1 sentinel token in injected CredentialReader + empty/whitespace env strings
  const adapter = createConfiguredK2Adapter(
    {
      NOUS_K2_ADAPTER: '   ',
      NOUS_K2_JEV_ENDPOINT: '',
      NOUS_K2_MODEL: '  ',
      NOUS_K2_JEV_TOKEN: '   ',
    },
    {
      settings: {
        adapter: 'jev',
        endpoint: 'https://jev.example/classify',
        model: 'system-one',
      },
      credentialReader: {
        async read() {
          readerCalls += 1;
          return { token: 'sk-test-SENTINEL', activeSource: 'keychain' };
        },
      },
      onDispatchMeta: (meta) => {
        seenMeta = meta;
      },
      post: async (endpoint, body, token) => {
        seenEndpoint = endpoint;
        seenBody = body;
        seenToken = token;
        return { proposals: [] };
      },
    },
  );

  assert.ok(adapter);
  const res = await adapter.dispatch(request);
  assert.deepEqual(res, { proposals: [] });
  assert.equal(readerCalls, 1);
  assert.equal(seenEndpoint, 'https://jev.example/classify');
  assert.equal(seenToken, 'sk-test-SENTINEL');
  assert.equal(seenMeta?.activeSource, 'keychain');
  assert.equal(seenMeta?.choiceReasonCode, 'operator_selected_model');
  // G1: sentinel secret never enters outbound JSON body
  assert.equal(seenBody.includes('sk-test-SENTINEL'), false);
});

test('non-empty trimmed env vars override injected settings and credentialReader while propagating activeSource', async () => {
  let readerCalls = 0;
  let seenBody = '';
  let seenToken: string | undefined;
  let seenMeta: JevDispatchMeta | undefined;

  const adapter = createConfiguredK2Adapter(
    {
      NOUS_K2_ADAPTER: ' jev ',
      NOUS_K2_JEV_ENDPOINT: ' https://env.example/classify ',
      NOUS_K2_MODEL: ' system-env ',
      NOUS_K2_JEV_TOKEN: ' env-secret-token ',
      NOUS_K2_ACTIVE_SOURCE: 'keychain',
    },
    {
      settings: {
        adapter: 'cursor-agent',
        endpoint: 'https://settings.example/classify',
        model: 'system-settings',
      },
      credentialReader: {
        async read() {
          readerCalls += 1;
          return { token: 'should-not-read', activeSource: 'keychain' };
        },
      },
      onDispatchMeta: (meta) => {
        seenMeta = meta;
      },
      post: async (_endpoint, body, token) => {
        seenBody = body;
        seenToken = token;
        return { proposals: [] };
      },
    },
  );

  assert.ok(adapter);
  await adapter.dispatch(request);
  assert.equal(readerCalls, 0);
  assert.equal(seenToken, 'env-secret-token');
  assert.equal(seenMeta?.activeSource, 'keychain');
  assert.equal(seenMeta?.choiceReasonCode, 'operator_env_override');
  const parsed = JSON.parse(seenBody) as { model: string };
  assert.equal(parsed.model, 'system-env');
});

test('injectable openAcpSession supports cursor-agent and grok-build via settings without shadowing empty env', async () => {
  const opened: Array<{ kind: string; model: string | undefined }> = [];
  const adapter = createConfiguredK2Adapter(
    { NOUS_K2_ADAPTER: '', NOUS_K2_MODEL: '  ' },
    {
      settings: { adapter: 'cursor-agent', model: 'composer-fast' },
      openAcpSession: async (kind, model) => {
        opened.push({ kind, model });
        return {
          prompt: async () => '{"proposals":[]}',
          close: () => undefined,
        };
      },
    },
  );
  assert.ok(adapter);
  const out = await adapter.dispatch(request) as { proposals: unknown[] };
  assert.deepEqual(out.proposals, []);
  assert.deepEqual(opened, [{ kind: 'cursor-agent', model: 'composer-fast' }]);
});
