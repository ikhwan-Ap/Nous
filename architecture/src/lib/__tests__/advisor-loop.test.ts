import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { buildContextPack } from '../context/context-pack.js';
import { runAdvisorLoop } from '../persistence/advisor-loop.js';
import type { LlmClient } from '../core/llm.js';
import type { TaskRoute } from '../tools/task-router.js';

function fakeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'hermes-advisor-'));
  mkdirSync(join(root, 'projects', 'my-monorepo', 'business_flow_briefs'), { recursive: true });
  mkdirSync(join(root, 'config'), { recursive: true });
  writeFileSync(join(root, 'config', 'hermes-llm.json'), JSON.stringify({
    models: { executor: 'AFR/qwen3-coder-plus', planner: 'mock-planner', reviewer: 'mock-reviewer' },
    parallel: { maxActiveBatches: 2, roles: { executor: ['AFR/qwen3-coder-plus', 'oc/mimo-v2.5-free'] } },
  }), 'utf8');
  writeFileSync(join(root, 'projects', 'my-monorepo', 'business_flow_briefs', 'rbac.md'), '# RBAC\nRole cashier permission policy.\n');
  writeFileSync(join(root, 'TASK_LEDGER.md'), '## Project Tasks\n');
  writeFileSync(join(root, 'FINAL_DECISIONS.md'), '## Decisions\n');
  return root;
}

const noLlm: LlmClient = {
  chat: async () => null,
  modelFor: (role: string) => `mock-${role}`,
  hasConfig: () => false,
};

function fakeLlm(answer: string, opts: { delay?: number; fail?: boolean } = {}): LlmClient {
  return {
    chat: async () => {
      if (opts.fail) throw new Error('boom');
      if (opts.delay) await new Promise((r) => setTimeout(r, opts.delay));
      return answer;
    },
    modelFor: (role: string) => `mock-${role}`,
    hasConfig: () => true,
  };
}

test('advisor loop: BLOCKED when mission verdict is BLOCKED (C-016)', async () => {
  const root = fakeRoot();
  const pack = buildContextPack({ hermesRoot: root, projectSlug: 'my-monorepo', userInput: 'kerjakan C-016 sekarang' });
  const result = await runAdvisorLoop({ pack, llm: fakeLlm('mock answer') });
  assert.equal(result.verdict, 'BLOCKED');
  assert.equal(result.blockedByMission, true);
  assert.equal(result.stages.length, 0);
});

test('advisor loop: DISCUSS_FURTHER when LLM unavailable on read-only mission', async () => {
  const root = fakeRoot();
  const pack = buildContextPack({ hermesRoot: root, projectSlug: 'my-monorepo', userInput: 'cek rbac cashier role' });
  const result = await runAdvisorLoop({ pack, llm: noLlm });
  assert.equal(result.verdict, 'DISCUSS_FURTHER');
  assert.equal(result.stages.length, 0);
});

test('advisor loop: PASS for read-only analysis with LLM available', async () => {
  const root = fakeRoot();
  const pack = buildContextPack({ hermesRoot: root, projectSlug: 'my-monorepo', userInput: 'cek rbac cashier role' });
  const result = await runAdvisorLoop({ pack, llm: fakeLlm('Jawaban analisis RBAC singkat.') });
  assert.equal(result.verdict, 'PASS');
  assert.ok(result.stages.length >= 1);
  assert.ok(result.stages.every((s) => s.status === 'success' || s.status === 'skipped'));
});

test('advisor loop: required stage timeout escalates to NEEDS_PM_APPROVAL', async () => {
  const root = fakeRoot();
  const pack = buildContextPack({ hermesRoot: root, projectSlug: 'my-monorepo', userInput: 'cek rbac cashier role' });
  const slow = fakeLlm('lambat', { delay: 200 });
  const pipeline = [{ role: 'planner' as const, timeoutMs: 50, required: true, fallback: 'escalate' as const }];
  const result = await runAdvisorLoop({ pack, llm: slow, pipeline });
  assert.equal(result.verdict, 'NEEDS_PM_APPROVAL');
  assert.equal(result.stages[0].status, 'timeout');
});

test('advisor loop: required stage error escalates to NEEDS_PM_APPROVAL', async () => {
  const root = fakeRoot();
  const pack = buildContextPack({ hermesRoot: root, projectSlug: 'my-monorepo', userInput: 'cek rbac cashier role' });
  const broken = fakeLlm('', { fail: true });
  const pipeline = [{ role: 'planner' as const, timeoutMs: 5_000, required: true, fallback: 'escalate' as const }];
  const result = await runAdvisorLoop({ pack, llm: broken, pipeline });
  assert.equal(result.verdict, 'NEEDS_PM_APPROVAL');
  assert.equal(result.stages[0].status, 'error');
});

test('advisor loop: parallel mode collects all stages even after timeout on optional', async () => {
  const root = fakeRoot();
  const pack = buildContextPack({ hermesRoot: root, projectSlug: 'my-monorepo', userInput: 'cek rbac cashier role' });
  const llm = fakeLlm('ok');
  const pipeline = [
    { role: 'planner' as const, timeoutMs: 5_000, required: true, fallback: 'escalate' as const },
    { role: 'reviewer' as const, timeoutMs: 5_000, required: false, fallback: 'skip' as const },
  ];
  const result = await runAdvisorLoop({ pack, llm, pipeline, parallel: true });
  assert.equal(result.stages.length, 2);
  assert.equal(result.verdict, 'PASS');
});


test('advisor loop: route-driven escalation runs primaryRole then escalates on failure', async () => {
  const root = fakeRoot();
  const pack = buildContextPack({ hermesRoot: root, projectSlug: 'my-monorepo', userInput: 'cek rbac cashier role' });
  const escalatingLlm: LlmClient = {
    chat: async (_q: string, _c: string, role?: string) => (role === 'planner' ? 'jawaban planner' : null),
    modelFor: (role: string) => 'mock-' + role,
    escalationFor: (role: string) => (role === 'light_simple' ? 'light_rag' : role === 'light_rag' ? 'planner' : null),
    hasConfig: () => true,
  };
  const route: TaskRoute = { complexity: 'simple', primaryRole: 'light_simple', maxIterations: 3, contextBudget: 8000, skipIfConfidence: 75, verdict: 'auto_answer', reason: 'test', shouldCompress: false, mode: 'light' };
  const result = await runAdvisorLoop({ pack, llm: escalatingLlm, route });
  assert.equal(result.verdict, 'PASS');
  assert.ok(result.stages.length >= 2, 'should escalate through chain');
  assert.equal(result.stages[result.stages.length - 1].role, 'planner');
});

test('advisor loop: route escalation exhausted without answer -> NEEDS_PM_APPROVAL', async () => {
  const root = fakeRoot();
  const pack = buildContextPack({ hermesRoot: root, projectSlug: 'my-monorepo', userInput: 'cek rbac cashier role' });
  const deadLlm: LlmClient = {
    chat: async () => null,
    modelFor: (role: string) => 'mock-' + role,
    escalationFor: (role: string) => (role === 'light_simple' ? 'light_rag' : null),
    hasConfig: () => true,
  };
  const route: TaskRoute = { complexity: 'simple', primaryRole: 'light_simple', maxIterations: 3, contextBudget: 8000, skipIfConfidence: 75, verdict: 'auto_answer', reason: 'test', shouldCompress: false, mode: 'light' };
  const result = await runAdvisorLoop({ pack, llm: deadLlm, route });
  assert.equal(result.verdict, 'NEEDS_PM_APPROVAL');
});

test('advisor loop: PM-approved executor can use external worker batches from hermes-llm lineup', async () => {
  const root = fakeRoot();
  const previousRoot = process.env.HERMES_ROOT;
  process.env.HERMES_ROOT = root;
  try {
    const pack = buildContextPack({ hermesRoot: root, projectSlug: 'my-monorepo', userInput: 'ubah file sesuai scope' });
    const llm = fakeLlm('planner ok');
    const pipeline = [{ role: 'executor' as const, timeoutMs: 5_000, required: true, fallback: 'escalate' as const }];
    const seenModels: string[] = [];
    const result = await runAdvisorLoop({
      pack,
      llm,
      pipeline,
      pmApproved: true,
      approvalScope: 'test external executor',
      strictWorkerJson: true,
      artifactOnly: true,
      externalWorkers: true,
      externalWorkerRunner: async (_command, args) => {
        // args: ['run', '--dir', cwd, prompt] — no --model since default model has edit capability
        seenModels.push(args[1]); // capture --dir flag presence
        return {
          status: 0,
          stdout: JSON.stringify({
            role: 'executor',
            verdict: 'PASS',
            confidence: 0.92,
            files: [],
            patchIntent: ['external ok'],
            commands: [],
            patches: [],
            blockers: [],
            needsJudge: false,
          }),
          stderr: '',
        };
      },
    });
    assert.equal(result.verdict, 'PASS');
    assert.deepEqual(seenModels, ['--dir', '--dir']); // two worker batches, both use --dir
    assert.deepEqual(result.stages.map((s) => s.model), ['AFR/qwen3-coder-plus', 'oc/mimo-v2.5-free']);
    assert.equal(result.stages.length, 2);
    assert.equal(result.stages.every((s) => s.status === 'success' && s.role === 'executor'), true);
  } finally {
    if (previousRoot === undefined) delete process.env.HERMES_ROOT;
    else process.env.HERMES_ROOT = previousRoot;
  }
});
