import assert from 'node:assert/strict';
import test from 'node:test';
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ANSWER_GUARD_TOOL,
  createAnswerGuardHandler,
} from '../facades/answer-guard.js';
import type { McpHandlerContext } from '../handler-context.js';
import { createToolRegistry } from '../tool-registry.js';

function fakeContext() {
  const root = mkdtempSync(join(tmpdir(), 'answer-guard-'));
  mkdirSync(
    join(root, 'projects', 'test-project', 'business_flow_briefs'),
    { recursive: true },
  );
  writeFileSync(
    join(root, 'projects', 'test-project', 'business_flow_briefs', 'access.md'),
    '# Access\nCurrent authorization policy.\n',
  );
  writeFileSync(join(root, 'TASK_LEDGER.md'), '## Project Tasks\n');
  writeFileSync(join(root, 'FINAL_DECISIONS.md'), '## Decisions\n');
  return {
    nousRoot: root,
    monorepoRoot: root,
    projectSlug: 'test-project',
    artifactRegistry: {} as McpHandlerContext['artifactRegistry'],
  };
}

async function withContext(
  run: (ctx: ReturnType<typeof fakeContext>) => Promise<void>,
): Promise<void> {
  const ctx = fakeContext();
  try {
    await run(ctx);
  } finally {
    rmSync(ctx.nousRoot, { recursive: true, force: true });
  }
}

test('answer_guard critique returns a bounded deterministic report and validates input', async () => {
  await withContext(async (ctx) => {
    const facade = createAnswerGuardHandler(ctx);
    const result = await facade({
      mode: 'critique',
      question: 'review access policy',
      answer: 'Access policy answer',
      iterations: 0,
    }) as Record<string, unknown>;

    assert.equal(typeof result.verdict, 'string');
    assert.equal(typeof result.baseConfidence, 'number');
    assert.equal(typeof result.hitCount, 'number');
    await assert.rejects(
      Promise.resolve(facade({
        mode: 'critique',
        question: 'x',
      })),
      /question and answer are required/,
    );
  });
});

test('answer_guard retrieval_failure returns context and a deterministic message', async () => {
  await withContext(async (ctx) => {
    const result = await createAnswerGuardHandler(ctx)({
      mode: 'retrieval_failure',
      question: '',
      manualOverride: 'nous',
    }) as Record<string, unknown>;
    assert.equal(typeof result.message, 'string');
    assert.equal(typeof result.context, 'object');
  });
});

test('answer_guard rejects unknown modes', async () => {
  await withContext(async (ctx) => {
    assert.throws(
      () => createAnswerGuardHandler(ctx)({
        mode: 'unknown',
        question: 'x',
      }),
      /mode must be one of critique, retrieval_failure/,
    );
  });
});

test('answer_guard registry is valid', () => {
  const ctx = fakeContext();
  try {
    const registry = createToolRegistry(
      [ANSWER_GUARD_TOOL],
      { answer_guard: createAnswerGuardHandler(ctx) },
    );

    assert.deepEqual(Object.keys(registry), ['answer_guard']);
  } finally {
    rmSync(ctx.nousRoot, { recursive: true, force: true });
  }
});
