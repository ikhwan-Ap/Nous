import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { execSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  buildExternalWorkerCommand,
  buildExternalWorkerPrompt,
  buildReadOnlyEvidencePrompt,
  chooseWorkerTool,
  inferExternalWorkerCraftRole,
  inferExternalWorkerLane,
  planExternalWorkerBatches,
  resolveOpenCodeModel,
  roleModelLineup,
  sanitizeExternalWorkerRole,
  runExternalWorkerBatch,
  runReadOnlyEvidenceWorker,
  summarizeExternalWorkerEvidence,
  type ExternalWorkerRunner,
} from '../external-worker.js';

function fakeNousRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'nous-external-worker-'));
  mkdirSync(join(root, 'config'), { recursive: true });
  writeFileSync(join(root, 'config', 'nous-llm.json'), JSON.stringify({
    models: {
      executor: 'AFR/qwen3-coder-plus',
      planner: 'cx/gpt-5.5',
    },
    parallel: {
      enabled: true,
      mode: 'pool',
      strategy: 'provider_spread_first',
      maxActiveBatches: 2,
      roles: {
        executor: [
          'AFR/qwen3-coder-plus',
          'oc/mimo-v2.5-free',
          'Executor',
        ],
      },
    },
    externalWorkers: {
      claudeCodeCraftModels: ['anthropic/claude-sonnet-4'],
    },
  }, null, 2), 'utf8');
  return root;
}

test('external worker: caller-selectable roles exclude removed and internal lanes', () => {
  assert.equal(sanitizeExternalWorkerRole(undefined), 'executor');
  assert.equal(sanitizeExternalWorkerRole('planner'), 'planner');
  assert.throws(() => sanitizeExternalWorkerRole('composer'), /unsupported external worker role/i);
  assert.throws(() => sanitizeExternalWorkerRole('ui_executor'), /unsupported external worker role/i);
});

test('external worker: roleModelLineup uses nous-llm primary + parallel role lineup without remap', () => {
  const config = {
    models: { executor: 'AFR/qwen3-coder-plus' },
    parallel: { roles: { executor: ['AFR/qwen3-coder-plus', 'oc/mimo-v2.5-free', 'Executor'] } },
  };
  assert.deepEqual(roleModelLineup(config, 'executor'), [
    'AFR/qwen3-coder-plus',
    'oc/mimo-v2.5-free',
    'Executor',
  ]);
});

test('external worker: planner uses maxActiveBatches from config and keeps line order', () => {
  const root = fakeNousRoot();
  const batches = planExternalWorkerBatches({ nousRoot: root, role: 'executor' });
  assert.equal(batches.length, 2);
  assert.equal(batches[0].model, 'AFR/qwen3-coder-plus');
  assert.equal(batches[1].model, 'oc/mimo-v2.5-free');
  assert.equal(batches[0].tool, 'opencode');
  assert.equal(batches[1].tool, 'opencode');
});

test('external worker: role lineup has no composer remap and non-executor roles keep their role', () => {
  const root = fakeNousRoot();
  assert.deepEqual(roleModelLineup({ models: { composer_judge: 'legacy' } }, 'composer'), []);
  const planner = planExternalWorkerBatches({ nousRoot: root, role: 'planner', task: 'fix Tailwind shadcn layout', maxBatches: 1 });
  assert.equal(planner[0].role, 'planner');
  assert.equal(planner[0].tool, 'opencode');
});

test('external worker: chooseWorkerTool only sends Claude-family models to Claude Code in craft lane', () => {
  assert.equal(chooseWorkerTool('anthropic/claude-sonnet-4', ['opencode', 'claude-code']), 'opencode');
  assert.equal(chooseWorkerTool('anthropic/claude-sonnet-4', ['opencode', 'claude-code'], 'claude_code_craft'), 'claude-code');
  assert.equal(chooseWorkerTool('AFR/qwen3-coder-plus', ['opencode', 'claude-code'], 'claude_code_craft'), 'opencode');
});

test('external worker: craft role inference keeps planning generic and marks selected executor specialties', () => {
  assert.equal(inferExternalWorkerLane('planner', 'edit UI'), 'opencode_generic');
  assert.equal(inferExternalWorkerCraftRole('executor', 'fix Tailwind shadcn table layout'), 'ui_executor');
  assert.equal(inferExternalWorkerCraftRole('executor', 'repair tsc typecheck error'), 'diff_surgeon');
  assert.equal(inferExternalWorkerCraftRole('executor', 'fix failing Playwright e2e spec'), 'test_repair');
  assert.equal(inferExternalWorkerCraftRole('executor', 'review diff for edge case regression risk'), 'pr_reviewer_craft');
});

test('external worker: craft task prepends configured Claude Code craft model and marks specialty role', () => {
  const root = fakeNousRoot();
  const batches = planExternalWorkerBatches({ nousRoot: root, role: 'executor', task: 'fix Tailwind shadcn table layout', maxBatches: 2 });
  assert.equal(batches[0].role, 'ui_executor');
  assert.equal(batches[0].model, 'anthropic/claude-sonnet-4');
  assert.equal(batches[0].tool, 'claude-code');
  assert.equal(batches[1].tool, 'opencode');
});

test('external worker: opencode command uses --dir and skips --model for edit capability', () => {
  const batch = { id: 'executor-1', role: 'executor', tool: 'opencode' as const, model: 'AFR/qwen3-coder-plus', batchIndex: 0, source: 'primary' as const };
  const command = buildExternalWorkerCommand(batch, 'do work', { OPENCODE_CWD: '/tmp/test' });
  assert.equal(resolveOpenCodeModel(batch), '9router/Executor');
  assert.equal(command.args[0], 'run');
  assert.equal(command.args[1], '--dir');
  assert.equal(command.args[2], '/tmp/test');
  assert.equal(command.args[3], 'do work');
});

test('external worker: Claude Code command pins Anthropic slots and narrows tools for craft role', () => {
  const command = buildExternalWorkerCommand({ id: 'ui_executor-1', role: 'ui_executor', tool: 'claude-code', model: 'anthropic/claude-opus-4', batchIndex: 0, source: 'parallel' }, 'do work', {});
  assert.equal(command.args[0], '-p');
  assert.equal(command.args[1], 'do work');
  assert.match(command.args.join(' '), /--max-turns 8/);
  assert.match(command.args.join(' '), /--allowedTools Read Edit Bash\(npm run typecheck\)/);
  assert.equal(command.env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'anthropic/claude-opus-4');
  assert.equal(command.env.ANTHROPIC_DEFAULT_SONNET_MODEL, 'anthropic/claude-opus-4');
  assert.equal(command.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'anthropic/claude-opus-4');
});

test('external worker: prompt includes strict worker JSON contract', () => {
  const prompt = buildExternalWorkerPrompt('fix thing', 'evidence here');
  assert.match(prompt, /fix thing/);
  assert.match(prompt, /evidence here/);
  assert.match(prompt, /CRITICAL.*FINAL output MUST be valid JSON/i);
});

test('external worker: runner output becomes parsed worker evidence', () => {
  const calls: Array<{ command: string; args: string[] }> = [];
  const runner: ExternalWorkerRunner = (command, args) => {
    calls.push({ command, args });
    return {
      status: 0,
      stdout: JSON.stringify({
        role: 'executor',
        verdict: 'PASS',
        confidence: 0.88,
        files: ['a.ts'],
        patchIntent: ['ok'],
        commands: [],
        patches: [],
        blockers: [],
        needsJudge: false,
      }),
      stderr: '',
    };
  };
  const evidence = runExternalWorkerBatch({
    batch: { id: 'executor-1', role: 'executor', tool: 'opencode', model: 'AFR/qwen3-coder-plus', batchIndex: 0, source: 'primary' },
    task: 'fix',
    cwd: process.cwd(),
    runner,
  });
  assert.equal(calls.length, 1);
  assert.equal(evidence.exitCode, 0);
  assert.equal(evidence.parsed.ok, true);
  if (evidence.parsed.ok) assert.equal(evidence.parsed.contract.verdict, 'PASS');
  assert.match(summarizeExternalWorkerEvidence([evidence]), /executor-1 tool=opencode model=AFR\/qwen3-coder-plus exit=0 parsed=PASS\/0.88/);
});

test('external worker: runId creates isolated per-worker mutable runtime dirs', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-external-worker-run-'));
  const calls: Array<{ env: NodeJS.ProcessEnv; args: string[] }> = [];
  const runner: ExternalWorkerRunner = (_command, args, options) => {
    calls.push({ env: options.env, args });
    return {
      status: 0,
      stdout: JSON.stringify({
        role: 'executor',
        verdict: 'PASS',
        confidence: 0.8,
        files: [],
        patchIntent: 'none',
        commands: [],
        patches: [],
        blockers: [],
        needsJudge: false,
      }),
      stderr: '',
    };
  };

  const evidence = runExternalWorkerBatch({
    batch: { id: 'executor-1', role: 'executor', tool: 'opencode', model: 'AFR/qwen3-coder-plus', batchIndex: 0, source: 'primary' },
    task: 'fix',
    cwd: root,
    runId: 'run-123',
    runner,
  });

  assert.equal(evidence.parsed.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args[0], 'run');
  assert.equal(calls[0].args[1], '--dir');
  // args[2] is cwd, args[3] is prompt
  const base = join(root, '.nous', 'runs', 'run-123', 'external-workers', 'executor-1');
  assert.equal(calls[0].env.XDG_DATA_HOME, join(base, 'data'));
  assert.equal(calls[0].env.XDG_CACHE_HOME, join(base, 'cache'));
  assert.equal(calls[0].env.TMPDIR, join(base, 'tmp'));
  assert.equal(existsSync(join(base, 'data')), true);
  assert.equal(existsSync(join(base, 'cache')), true);
  assert.equal(existsSync(join(base, 'tmp')), true);
});

test('external worker: read-only evidence prompt forbids mutation and allows git inspection', () => {
  const prompt = buildReadOnlyEvidencePrompt('inspect composer', 'ctx');
  assert.match(prompt, /Do not edit, create, delete, move, stage, commit, or mutate files/i);
  assert.match(prompt, /git status\/log\/diff/i);
  assert.match(prompt, /ctx/);
});

test('external worker: read-only evidence worker skips dirty repositories', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-readonly-dirty-'));
  execSync('git init', { cwd: root, stdio: 'ignore' });
  writeFileSync(join(root, 'dirty.txt'), 'x', 'utf8');
  const result = await runReadOnlyEvidenceWorker({
    batch: { id: 'planner-1', role: 'planner', tool: 'opencode', model: 'cx/gpt-5.5', batchIndex: 0, source: 'primary' },
    task: 'inspect',
    cwd: root,
  });
  assert.equal(result.skipped, true);
  assert.equal(result.clean, false);
  assert.equal(result.reason, 'working_tree_not_clean');
});

test('external worker: read-only evidence worker returns stdout and verifies clean tree', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-readonly-clean-'));
  execSync('git init', { cwd: root, stdio: 'ignore' });
  const result = await runReadOnlyEvidenceWorker({
    batch: { id: 'planner-1', role: 'planner', tool: 'opencode', model: 'cx/gpt-5.5', batchIndex: 0, source: 'primary' },
    task: 'inspect',
    cwd: root,
    runner: async () => ({ status: 0, stdout: 'evidence from worker', stderr: '' }),
  });
  assert.equal(result.skipped, false);
  assert.equal(result.clean, true);
  assert.match(result.content, /evidence from worker/);
});
