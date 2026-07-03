import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createToolHandlers } from '../../mcp/tool-handlers.js';

test('parallel_composer_chain batch_audit is PM-gated and delegates to project forensics', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-batch-audit-'));
  try {
    const repo = join(root, 'repo');
    mkdirSync(repo);
    writeFileSync(join(repo, 'safe.ts'), 'export const value = 1;\n');
    execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['add', 'safe.ts'], { cwd: repo, stdio: 'ignore' });

    const handlers = createToolHandlers({
      hermesRoot: root,
      monorepoRoot: repo,
      projectSlug: 'test-project',
      llmRoles: ['reviewer'],
      llm: {
        chat: async () => '{"findings":[],"pipelineNotes":[]}',
        modelFor: () => 'test-model',
        hasConfig: () => true,
      } as any,
      artifactRegistry: { createCase: () => 'case-1', registerArtifact: () => undefined } as any,
      flowBriefs: {},
      flowFromText: () => null,
      flowAliases: {},
    });

    await assert.rejects(async () => handlers.parallel_composer_chain({ question: 'audit', mode: 'batch_audit', includePaths: ['.'], patterns: ['safe'], roles: ['reviewer'] }), /pmApproved=true/);

    const result = await handlers.parallel_composer_chain({ question: 'audit', mode: 'batch_audit', pmApproved: true, includePaths: ['.'], patterns: ['safe'], roles: ['reviewer'], judgeMode: 'heuristic', maxBatches: 1, batchSize: 1 }) as any;
    assert.equal(result.mode, 'batch_audit');
    assert.equal(result.pmGated, true);
    assert.equal(result.filesMatched, 1);
    assert.deepEqual(result.roles, ['reviewer']);

    writeFileSync(join(repo, 'ok.js'), 'const ok = true;\n');
    execFileSync('git', ['add', 'ok.js'], { cwd: repo, stdio: 'ignore' });
    const executed = await handlers.parallel_composer_chain({ question: 'audit', mode: 'batch_audit', pmApproved: true, includePaths: ['.'], patterns: ['ok'], roles: ['reviewer'], judgeMode: 'heuristic', maxBatches: 1, batchSize: 1, executor: true, safeExecutor: true, commands: ['node --check ok.js'], allowedFiles: ['ok.js'], approvalScope: 'test one-gate validation' }) as any;
    assert.equal(executed.executorResult.status, 'executed');
    assert.equal(executed.executorResult.workerJudge.commands[0].allowed, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
