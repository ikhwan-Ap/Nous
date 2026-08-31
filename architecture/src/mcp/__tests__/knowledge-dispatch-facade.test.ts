import assert from 'node:assert/strict';
import test from 'node:test';
import {
  KNOWLEDGE_DISPATCH_TOOL,
  createKnowledgeDispatchHandler,
  type KnowledgeDispatchDependencies,
} from '../facades/knowledge-dispatch.js';
import {
  authorizeNeutralFacadeCall,
  parseNeutralApprovedOperations,
} from '../facades/policy.js';

test('knowledge dispatch publishes one closed current-session claim/submit contract', () => {
  assert.equal(KNOWLEDGE_DISPATCH_TOOL.name, 'knowledge_dispatch');
  assert.deepEqual(
    Object.keys(KNOWLEDGE_DISPATCH_TOOL.inputSchema.properties),
    ['mode', 'capsuleId', 'capsuleDigest', 'result'],
  );
  assert.deepEqual(
    KNOWLEDGE_DISPATCH_TOOL.inputSchema.properties.mode.enum,
    ['claim', 'submit'],
  );
  assert.deepEqual(KNOWLEDGE_DISPATCH_TOOL.inputSchema.required, ['mode']);
  assert.equal(
    'projectId' in KNOWLEDGE_DISPATCH_TOOL.inputSchema.properties,
    false,
  );
  assert.equal(
    'leaseId' in KNOWLEDGE_DISPATCH_TOOL.inputSchema.properties,
    false,
  );
  assert.equal(
    'pmApproved' in KNOWLEDGE_DISPATCH_TOOL.inputSchema.properties,
    false,
  );
});

test('knowledge dispatch modes require exact trusted startup grants', () => {
  for (const mode of ['claim', 'submit'] as const) {
    const operation = `knowledge_dispatch.${mode}`;
    assert.deepEqual(
      authorizeNeutralFacadeCall('knowledge_dispatch', { mode }, 'default_agent'),
      { allowed: false, reason: 'pm_approval_required' },
    );
    assert.deepEqual(
      authorizeNeutralFacadeCall(
        'knowledge_dispatch',
        { mode, pmApproved: true },
        'default_agent',
      ),
      { allowed: false, reason: 'pm_approval_required' },
    );
    assert.deepEqual(
      authorizeNeutralFacadeCall(
        'knowledge_dispatch',
        { mode },
        'default_agent',
        new Set([operation]),
      ),
      { allowed: true },
    );
  }
  assert.deepEqual(
    [...parseNeutralApprovedOperations(
      'knowledge_dispatch.claim,knowledge_dispatch.submit,knowledge_dispatch.*',
    )],
    ['knowledge_dispatch.claim', 'knowledge_dispatch.submit'],
  );
});

test('knowledge dispatch facade delegates using trusted project scope only', async () => {
  const calls: Array<{ kind: string; value: unknown }> = [];
  const deps: KnowledgeDispatchDependencies = {
    claim: async (projectSlug) => {
      calls.push({ kind: 'claim', value: projectSlug });
      return { status: 'empty' as const };
    },
    submit: async (projectSlug, input) => {
      calls.push({ kind: 'submit', value: { projectSlug, input } });
      return { status: 'accepted' as const, admitted: [] };
    },
  };
  const handler = createKnowledgeDispatchHandler('nous', deps);

  assert.deepEqual(await handler({ mode: 'claim' }), { status: 'empty' });
  const result = { proposals: [] };
  assert.deepEqual(
    await handler({
      mode: 'submit',
      capsuleId: `kcap_${'a'.repeat(32)}`,
      capsuleDigest: 'b'.repeat(64),
      result,
    }),
    { status: 'accepted', admitted: [] },
  );
  assert.deepEqual(calls, [
    { kind: 'claim', value: 'nous' },
    {
      kind: 'submit',
      value: {
        projectSlug: 'nous',
        input: {
          capsuleId: `kcap_${'a'.repeat(32)}`,
          capsuleDigest: 'b'.repeat(64),
          result,
        },
      },
    },
  ]);
});
