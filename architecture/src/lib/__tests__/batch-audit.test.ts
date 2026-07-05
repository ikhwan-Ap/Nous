import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createToolHandlers } from '../../mcp/tool-handlers.js';
import { runProjectForensicsScan } from '../analysis/project-forensics.js';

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

    const result = await handlers.parallel_composer_chain({ question: 'audit', mode: 'batch_audit', pmApproved: true, targets: ['safe.ts'], roles: ['reviewer'], judgeMode: 'heuristic', maxBatches: 1, batchSize: 1 }) as any;
    assert.equal(result.mode, 'batch_audit');
    assert.equal(result.pmGated, true);
    assert.equal(result.filesMatched, 1);
    assert.deepEqual(result.roles, ['reviewer']);
    assert.deepEqual(result.scope.targets, ['safe.ts']);
    assert.match(result.artifactPath, /projects.*runtime.*evidence.*composer.*batch-audit.*\.json/);

    const globResult = await handlers.parallel_composer_chain({ question: 'audit', mode: 'batch_audit', pmApproved: true, includePaths: ['.'], patterns: ['*.ts'], roles: ['reviewer'], judgeMode: 'heuristic', maxBatches: 1, batchSize: 5 }) as any;
    assert.equal(globResult.filesMatched, 1);

    const zeroResult = await handlers.parallel_composer_chain({ question: 'audit', mode: 'batch_audit', pmApproved: true, includePaths: ['.'], patterns: ['*.php'], roles: ['reviewer'], judgeMode: 'heuristic', maxBatches: 1, batchSize: 5 }) as any;
    assert.equal(zeroResult.filesMatched, 0);
    assert.equal(zeroResult.finalJudge.verdict, 'needs_review');

    const fileReview = await handlers.parallel_composer_chain({ question: 'review', mode: 'file_review', pmApproved: true, targets: ['safe.ts'], roles: ['reviewer'], timeoutMs: 2000 }) as any;
    assert.equal(fileReview.mode, 'file_review');
    assert.equal(fileReview.tasks[0].target, 'safe.ts');
    assert.equal(fileReview.tasks[0].roles[0].summary.includes('findings'), true);
    assert.deepEqual(fileReview.tasks[0].roles[0].findings, []);
    assert.equal(typeof fileReview.tasks[0].synthesis, 'string');
    assert.match(fileReview.artifactPath, /projects.*runtime.*evidence.*composer.*file-review.*\.json/);
    assert.deepEqual(fileReview.tasks[0].roles[0].coverage.filesSeen, ['safe.ts']);

    writeFileSync(join(repo, 'ok.js'), 'const ok = true;\n');
    const cleanFileReviewExecutor = await handlers.parallel_composer_chain({ question: 'review', mode: 'file_review', pmApproved: true, targets: ['safe.ts'], roles: ['reviewer'], timeoutMs: 2000, executor: true, safeExecutor: true, commands: ['node --check ok.js'], allowedFiles: ['safe.ts', 'ok.js'], approvalScope: 'test clean executor' }) as any;
    assert.equal(cleanFileReviewExecutor.executorResult.status, 'executed');
    assert.equal(cleanFileReviewExecutor.executorReady, true);

    for (let i = 0; i < 11; i += 1) writeFileSync(join(repo, `many-${i}.ts`), `export const many${i} = ${i};\n`);
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' });
    const autoDispatched = await handlers.parallel_composer_chain({ question: 'review large', mode: 'file_review', pmApproved: true, targets: Array.from({ length: 11 }, (_, i) => `many-${i}.ts`), roles: ['reviewer'], timeoutMs: 2000 }) as any;
    assert.equal(autoDispatched.status, 'queued');
    assert.equal(autoDispatched.statusTool, 'parallel_composer_status');
    assert.equal(autoDispatched.task.status, 'working');
    assert.equal(autoDispatched.pollIntervalMs, 5000);
    assert.equal(autoDispatched.autoDispatched, true);
    assert.equal(autoDispatched.estimatedRoleCalls, 11);
    let autoStatus = await handlers.parallel_composer_status({ jobId: autoDispatched.jobId }) as any;
    for (let i = 0; i < 40 && autoStatus.status !== 'finished' && autoStatus.status !== 'failed'; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      autoStatus = await handlers.parallel_composer_status({ jobId: autoDispatched.jobId }) as any;
    }
    assert.equal(autoStatus.status, 'finished');
    assert.equal(autoStatus.task.status, 'completed');
    assert.equal(autoStatus.progress.phase, 'completed');

    const teamReviewAutoDispatched = await handlers.parallel_composer_chain({ question: 'team review large', mode: 'team_review', pmApproved: true, targets: ['safe.ts', 'many-0.ts', 'many-1.ts', 'many-2.ts'], roles: ['reviewer', 'audit', 'qa'], timeoutMs: 2000 }) as any;
    assert.equal(teamReviewAutoDispatched.status, 'queued');
    assert.equal(teamReviewAutoDispatched.autoDispatched, true);
    assert.equal(teamReviewAutoDispatched.estimatedRoleCalls, 12);
    let teamReviewStatus = await handlers.parallel_composer_status({ jobId: teamReviewAutoDispatched.jobId }) as any;
    for (let i = 0; i < 40 && teamReviewStatus.status !== 'finished' && teamReviewStatus.status !== 'failed'; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      teamReviewStatus = await handlers.parallel_composer_status({ jobId: teamReviewAutoDispatched.jobId }) as any;
    }
    assert.equal(teamReviewStatus.status, 'finished');

    const dispatched = await handlers.parallel_composer_chain({ question: 'review async', mode: 'file_review', pmApproved: true, async: true, targets: ['safe.ts'], roles: ['reviewer'], timeoutMs: 2000 }) as any;
    assert.equal(dispatched.status, 'queued');
    assert.equal(dispatched.statusTool, 'parallel_composer_status');
    let asyncStatus = await handlers.parallel_composer_status({ jobId: dispatched.jobId }) as any;
    for (let i = 0; i < 20 && asyncStatus.status !== 'finished' && asyncStatus.status !== 'failed'; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      asyncStatus = await handlers.parallel_composer_status({ jobId: dispatched.jobId }) as any;
    }
    assert.equal(asyncStatus.status, 'finished');
    assert.equal(asyncStatus.result.mode, 'file_review');

    writeFileSync(join(repo, 'ok.js'), 'const ok = true;\n');
    execFileSync('git', ['add', 'ok.js'], { cwd: repo, stdio: 'ignore' });
    const executed = await handlers.parallel_composer_chain({ question: 'audit', mode: 'batch_audit', pmApproved: true, includePaths: ['.'], patterns: ['ok'], roles: ['reviewer'], judgeMode: 'heuristic', maxBatches: 1, batchSize: 1, executor: true, safeExecutor: true, commands: ['node --check ok.js'], allowedFiles: ['ok.js'], approvalScope: 'test one-gate validation' }) as any;
    assert.equal(executed.executorResult.status, 'executed');
    assert.equal(executed.executorResult.workerJudge.commands[0].allowed, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('batch_audit spreads first role models across providers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-batch-spread-'));
  try {
    const repo = join(root, 'repo');
    mkdirSync(repo);
    mkdirSync(join(root, 'config'));
    writeFileSync(join(repo, 'safe.ts'), 'export const value = 1;\n');
    writeFileSync(join(root, 'config', 'hermes-llm.json'), JSON.stringify({
      parallel: {
        roles: {
          reviewer: ['clinepass/reviewer', 'cx/reviewer'],
          audit: ['clinepass/audit', 'ag/audit'],
          qa: ['clinepass/qa', 'groq/qa'],
        },
      },
    }));

    const overrides = new Map<string, string>();
    const seen: Record<string, string[]> = { reviewer: [], audit: [], qa: [] };
    const llm = {
      chat: async () => '{"findings":[],"pipelineNotes":[]}',
      chatWithMeta: async (_prompt: string, _context: string, role: string) => {
        seen[role].push(overrides.get(role) || role);
        return { content: '{"findings":[],"pipelineNotes":[]}', model: overrides.get(role) || role, elapsedMs: 1, status: 'ok' as const };
      },
      modelFor: (role: string) => `clinepass/${role}`,
      hasConfig: () => true,
      overrideModel: (role: string, model: string) => { overrides.set(role, model); },
      clearOverride: (role: string) => { overrides.delete(role); },
    };

    await runProjectForensicsScan({
      question: 'audit',
      projectSlug: 'test-project',
      hermesRoot: root,
      monorepoRoot: repo,
      llm: llm as any,
      targets: ['safe.ts'],
      roles: ['reviewer', 'audit', 'qa'],
      judgeMode: 'heuristic',
      maxBatches: 1,
      batchSize: 1,
    });

    assert.equal(seen.reviewer[0], 'clinepass/reviewer');
    assert.equal(seen.audit[0], 'ag/audit');
    assert.equal(seen.qa[0], 'groq/qa');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
