import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHookRegistry, hooks } from '../commands/hooks.js';
import { createToolHandlers } from '../../mcp/tool-handlers.js';

function fakeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'hermes-hooks-'));
  mkdirSync(join(root, 'projects', 'my-monorepo', 'business_flow_briefs'), { recursive: true });
  writeFileSync(join(root, 'projects', 'my-monorepo', 'business_flow_briefs', 'rbac.md'), '# RBAC\nRole cashier permission policy.\n');
  writeFileSync(join(root, 'TASK_LEDGER.md'), '## Project Tasks\n');
  writeFileSync(join(root, 'FINAL_DECISIONS.md'), '## Decisions\n');
  return root;
}

function handlers(root: string) {
  return createToolHandlers({
    hermesRoot: root,
    monorepoRoot: root,
    projectSlug: 'my-monorepo',
    llmRoles: ['planner', 'reviewer'],
    llm: { chat: async () => 'ok', modelFor: (role: string) => `mock-${role}`, hasConfig: () => true } as any,
    artifactRegistry: { createCase: () => 'case-1', registerArtifact: () => undefined } as any,
    flowBriefs: {},
    flowFromText: () => null,
    flowAliases: {},
  });
}

test('hooks: emit calls handlers and continues after handler error', async () => {
  const registry = createHookRegistry();
  const seen: string[] = [];
  registry.register('pre_tool', () => { seen.push('first'); throw new Error('boom'); });
  registry.register('pre_tool', (payload: any) => { seen.push(payload.name); });
  await registry.emit('pre_tool', { name: 'second' });
  assert.deepEqual(seen, ['first', 'second']);
});

test('hooks: compose_context emits pre_context then compose_context', async () => {
  const root = fakeRoot();
  const seen: string[] = [];
  try {
    hooks.reset();
    hooks.register('pre_context', (payload: any) => { seen.push(`pre:${payload.question}:${payload.role}`); });
    hooks.register('compose_context', (payload: any) => { seen.push(`post:${payload.pack.repo.project}`); });
    await handlers(root).compose_context({ question: 'cek rbac cashier role', role: 'planner' });
    assert.deepEqual(seen, ['pre:cek rbac cashier role:planner', 'post:my-monorepo']);
  } finally {
    hooks.reset();
    rmSync(root, { recursive: true, force: true });
  }
});

test('hooks: critique_answer emits post_critic report', async () => {
  const root = fakeRoot();
  let emitted: any;
  try {
    hooks.reset();
    hooks.register('post_critic', (payload) => { emitted = payload; });
    await handlers(root).critique_answer({ question: 'cek rbac cashier role', answer: 'RBAC answer', iterations: 0 });
    assert.equal(emitted.question, 'cek rbac cashier role');
    assert.equal(emitted.answer, 'RBAC answer');
    assert.ok(emitted.report);
    assert.ok(Array.isArray(emitted.findings));
  } finally {
    hooks.reset();
    rmSync(root, { recursive: true, force: true });
  }
});
