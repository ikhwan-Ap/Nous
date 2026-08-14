import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createToolHandlers } from '../../mcp/tool-handlers.js';
import {
  detectSignal,
  isWorkerFirstTier,
  synthesizeWorkerFirstRefusal,
} from '../tools/signal-detector.js';

function fakeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'hermes-synth-wf-'));
  mkdirSync(join(root, 'projects', 'hermes', 'business_flow_briefs'), { recursive: true });
  writeFileSync(join(root, 'projects', 'hermes', 'business_flow_briefs', 'rbac.md'), '# RBAC\nRole policy.\n');
  writeFileSync(join(root, 'TASK_LEDGER.md'), '## Project Tasks\n');
  writeFileSync(join(root, 'FINAL_DECISIONS.md'), '## Decisions\n');
  return root;
}

function handlers(root: string, llmChat: () => Promise<string | null> = async () => 'medium answer') {
  let chatCalls = 0;
  return {
    handlers: createToolHandlers({
      hermesRoot: root,
      monorepoRoot: root,
      projectSlug: 'hermes',
      llmRoles: ['planner', 'reviewer', 'architect', 'audit', 'light'],
      llm: {
        chat: async () => {
          chatCalls += 1;
          return llmChat();
        },
        modelFor: (role: string) => `mock-${role}`,
        hasConfig: () => true,
      } as any,
      artifactRegistry: { createCase: () => 'case-1', registerArtifact: () => undefined } as any,
      flowBriefs: {},
      flowFromText: () => null,
      flowAliases: {},
    }),
    getChatCalls: () => chatCalls,
  };
}

test('isWorkerFirstTier covers HEAVY/CRITICAL/MECHANICAL only', () => {
  assert.equal(isWorkerFirstTier('SIGNAL_HEAVY'), true);
  assert.equal(isWorkerFirstTier('SIGNAL_CRITICAL'), true);
  assert.equal(isWorkerFirstTier('SIGNAL_MECHANICAL'), true);
  assert.equal(isWorkerFirstTier('SIGNAL_MEDIUM'), false);
  assert.equal(isWorkerFirstTier('SIGNAL_LIGHT'), false);
});

test('synthesize_with_role hard-blocks HEAVY without calling LLM', async () => {
  const root = fakeRoot();
  const heavyQ = 'run file_review multi-file scan on dashboard files';
  assert.equal(detectSignal({ question: heavyQ, inputSize: heavyQ.length }).tier, 'SIGNAL_HEAVY');
  try {
    const { handlers: h, getChatCalls } = handlers(root);
    const result = await h.synthesize_with_role({ question: heavyQ, role: 'planner' }) as any;
    assert.equal(result.ok, false);
    assert.equal(result.blocked, true);
    assert.equal(result.reason, 'worker_first');
    assert.equal(result.avoidDirectLlm, true);
    assert.equal(result.message, 'Use composer/executor workers; synthesize_with_role is MEDIUM-only.');
    assert.ok(result.preferredTools.includes('composer_chain') || result.preferredTools.includes('parallel_composer_chain'));
    assert.ok(result.preferredTools.includes('job_status'));
    assert.equal(getChatCalls(), 0, 'LLM must not be called on HEAVY synthesize');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('synthesize_with_role hard-blocks MECHANICAL without calling LLM', async () => {
  const root = fakeRoot();
  const mechanicalQ = 'convert 8 select to shadcn Select';
  assert.equal(detectSignal({ question: mechanicalQ, inputSize: mechanicalQ.length }).tier, 'SIGNAL_MECHANICAL');
  try {
    const { handlers: h, getChatCalls } = handlers(root);
    const result = await h.synthesize_with_role({ question: mechanicalQ, role: 'planner' }) as any;
    assert.equal(result.blocked, true);
    assert.equal(result.reason, 'worker_first');
    assert.ok(result.preferredTools.includes('executor_dispatch') || result.preferredTools.includes('executor_pool'));
    assert.equal(getChatCalls(), 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('synthesize_with_role still works for MEDIUM (mocked LLM)', async () => {
  const root = fakeRoot();
  // Explain/summarize MEDIUM (avoid HEAVY keywords + small-talk collapse of repeated chars)
  const safeMedium =
    'jelaskan secara ringkas perbedaan antara compose_context dan synthesize_with_role ' +
    'untuk pertanyaan single-perspective Q and A saja tanpa batch worker path';
  assert.equal(detectSignal({ question: safeMedium, inputSize: safeMedium.length }).tier, 'SIGNAL_MEDIUM');
  try {
    const { handlers: h, getChatCalls } = handlers(root, async () => 'ok from mock');
    const result = await h.synthesize_with_role({
      question: safeMedium,
      role: 'planner',
      useProjectEvidence: false,
      context: 'Prebuilt context from compose_context for medium Q&A path. '.repeat(2),
    }) as any;
    assert.notEqual(result.blocked, true);
    assert.equal(result.answer, 'ok from mock');
    assert.equal(result.llmUsed, true);
    assert.ok(getChatCalls() >= 1, 'MEDIUM should call LLM');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('synthesizeWorkerFirstRefusal shape matches contract', () => {
  const signal = detectSignal({
    question: 'run file_review multi-file scan on dashboard files',
    inputSize: 50,
  });
  const refusal = synthesizeWorkerFirstRefusal(signal);
  assert.deepEqual(
    {
      ok: refusal.ok,
      blocked: refusal.blocked,
      reason: refusal.reason,
      avoidDirectLlm: refusal.avoidDirectLlm,
      message: refusal.message,
    },
    {
      ok: false,
      blocked: true,
      reason: 'worker_first',
      avoidDirectLlm: true,
      message: 'Use composer/executor workers; synthesize_with_role is MEDIUM-only.',
    },
  );
  assert.ok(Array.isArray(refusal.preferredTools));
});
