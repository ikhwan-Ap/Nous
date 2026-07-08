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
    assert.equal(asyncStatus.resultSummary.mode, 'file_review');
    assert.equal(asyncStatus.result, undefined);
    const asyncStatusVerbose = await handlers.parallel_composer_status({ jobId: dispatched.jobId, verbose: true }) as any;
    assert.equal(asyncStatusVerbose.result.mode, 'file_review');

    writeFileSync(join(repo, 'ok.js'), 'const ok = true;\n');
    execFileSync('git', ['add', 'ok.js'], { cwd: repo, stdio: 'ignore' });
    const executed = await handlers.parallel_composer_chain({ question: 'audit', mode: 'batch_audit', pmApproved: true, includePaths: ['.'], patterns: ['ok'], roles: ['reviewer'], judgeMode: 'heuristic', maxBatches: 1, batchSize: 1, executor: true, safeExecutor: true, commands: ['node --check ok.js'], allowedFiles: ['ok.js'], approvalScope: 'test one-gate validation' }) as any;
    assert.equal(executed.executorResult.status, 'executed');
    assert.equal(executed.executorResult.workerJudge.commands[0].allowed, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('parallel_composer_chain rejects invalid projectSlug', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-slug-'));
  try {
    const repo = join(root, 'repo');
    mkdirSync(repo);
    const handlers = createToolHandlers({
      hermesRoot: root,
      monorepoRoot: repo,
      projectSlug: 'test-project',
      llmRoles: ['reviewer'],
      llm: { chat: async () => '{}', modelFor: () => 'test-model', hasConfig: () => true } as any,
      artifactRegistry: { createCase: () => 'case-1', registerArtifact: () => undefined } as any,
      flowBriefs: {},
      flowFromText: () => null,
      flowAliases: {},
    });
    await assert.rejects(async () => handlers.parallel_composer_chain({ question: 'review', mode: 'team_review', pmApproved: true, projectSlug: '../bad', targets: ['safe.ts'], roles: ['reviewer'] }), /invalid projectSlug/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('parallel_composer_chain dispatched team_review honors timeoutMs up to 180s', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-timeout-'));
  try {
    const repo = join(root, 'repo');
    mkdirSync(repo);
    writeFileSync(join(repo, 'safe.ts'), 'export const value = 1;\n');
    const handlers = createToolHandlers({
      hermesRoot: root,
      monorepoRoot: repo,
      projectSlug: 'test-project',
      llmRoles: ['reviewer'],
      llm: { chat: async () => '{"findings":[]}', modelFor: () => 'test-model', hasConfig: () => true } as any,
      artifactRegistry: { createCase: () => 'case-1', registerArtifact: () => undefined } as any,
      flowBriefs: {},
      flowFromText: () => null,
      flowAliases: {},
    });
    const dispatched = await handlers.parallel_composer_chain({
      question: 'review',
      mode: 'team_review',
      pmApproved: true,
      targets: ['safe.ts'],
      roles: ['reviewer'],
      timeoutMs: 90_000,
      dispatch: true,
    }) as any;
    assert.equal(dispatched.status, 'queued');
    let status = await handlers.parallel_composer_status({ jobId: dispatched.jobId }) as any;
    for (let i = 0; i < 40 && status.status !== 'finished' && status.status !== 'failed'; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      status = await handlers.parallel_composer_status({ jobId: dispatched.jobId }) as any;
    }
    assert.equal(status.status, 'finished');
    assert.equal(status.resultSummary.execution.timeoutMs, 90_000);
    assert.ok(status.resultSummary.execution.globalTimeoutMs > 55_000, 'global timeout should exceed sync 55s cap');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('batch_audit capacity skip and truncation downgrade confirmed findings', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-batch-capacity-'));
  try {
    const repo = join(root, 'repo');
    mkdirSync(repo);
    mkdirSync(join(root, 'config'));
    writeFileSync(join(repo, 'large.ts'), 'export const value = `' + 'x'.repeat(5000) + '`;\n');
    writeFileSync(join(root, 'config', 'hermes-llm.json'), JSON.stringify({
      parallel: { roles: { reviewer: ['tiny-model', 'ok-model'] } },
      modelMetadata: { 'tiny-model': { maxInputTokens: 10 }, 'ok-model': { maxInputTokens: 50000 } },
    }));

    const overrides = new Map<string, string>();
    const llm = {
      chat: async () => '{"findings":[],"pipelineNotes":[]}',
      chatWithMeta: async (_prompt: string, _context: string, role: string) => ({
        content: '{"findings":[{"id":"f1","status":"confirmed","severity":"high","file":"large.ts","lines":"1","title":"visible issue","evidence":"truncated evidence","risk":"risk","recommendedFix":"fix","standardizationPattern":null,"confidence":95}],"pipelineNotes":[]}',
        model: overrides.get(role) || role,
        elapsedMs: 1,
        status: 'ok' as const,
      }),
      modelFor: () => 'tiny-model',
      hasConfig: () => true,
      overrideModel: (role: string, model: string) => { overrides.set(role, model); },
      clearOverride: (role: string) => { overrides.delete(role); },
    };

    const result = await runProjectForensicsScan({
      question: 'audit',
      projectSlug: 'test-project',
      hermesRoot: root,
      monorepoRoot: repo,
      llm: llm as any,
      targets: ['large.ts'],
      roles: ['reviewer'],
      judgeMode: 'heuristic',
      maxBatches: 1,
      batchSize: 1,
      maxFileChars: 100,
    });

    assert.equal(result.modelStats?.['tiny-model'].skipped, 1);
    assert.equal(result.modelStats?.['ok-model'].succeeded, 1);
    assert.equal(result.pipelineNotes.some((n) => n.type === 'capacity_skip'), true);
    assert.equal(result.pipelineNotes.some((n) => n.type === 'truncated_file'), true);
    assert.equal(result.findings[0].sourceStatus, 'unverified');
    assert.equal(result.finalJudge.degraded, true);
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

test('batch_audit treats vps-vps and kiro-vps as separate provider buckets', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-vps-spread-'));
  try {
    const repo = join(root, 'repo');
    mkdirSync(repo);
    mkdirSync(join(root, 'config'));
    writeFileSync(join(repo, 'safe.ts'), 'export const value = 1;\n');
    writeFileSync(join(root, 'config', 'hermes-llm.json'), JSON.stringify({
      parallel: {
        roles: {
          reviewer: ['vps/vps-glm', 'cx/reviewer'],
          audit: ['vps/vps-kimi', 'vps/kiro-vps.claude-sonnet-4.5-thinking'],
          qa: ['vps/vps-qwen-flash', 'TT/qa'],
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
      modelFor: (role: string) => `vps/vps-${role}`,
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

    assert.equal(seen.reviewer[0], 'vps/vps-reviewer');
    assert.equal(seen.audit[0], 'vps/kiro-vps.claude-sonnet-4.5-thinking');
    assert.equal(seen.qa[0], 'TT/qa');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
