import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfiguredK2Adapter } from '../k2-adapter-config.js';
import { createJevK2Adapter } from '../k2-jev-adapter.js';
import { proposalsFromStandInText } from '../k2-grok-stand-in.js';
import type { BoundedHostDispatchRequest } from '../k2-transport.js';

const request = {
  capsuleId: `kcap_${'a'.repeat(32)}`,
  capsuleDigest: 'b'.repeat(64),
  jobId: `job_${'c'.repeat(32)}`,
  projectId: 'nous',
  resultContract: { proposalSchemaVersion: 2 },
  capsule: { source: { evidenceId: 'evidence-1', contentDigest: 'd'.repeat(64) } },
} as unknown as BoundedHostDispatchRequest;

test('an unset or unknown K2 adapter binds nothing', () => {
  assert.equal(createConfiguredK2Adapter({}), undefined);
  assert.equal(createConfiguredK2Adapter({ NOUS_K2_ADAPTER: 'openai' }), undefined);
  assert.equal(createConfiguredK2Adapter({ NOUS_K2_ADAPTER: '' }), undefined);
});

test('grok and jev are the only configured kinds', () => {
  assert.equal(typeof createConfiguredK2Adapter({ NOUS_K2_ADAPTER: 'grok-build' })?.dispatch, 'function');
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
