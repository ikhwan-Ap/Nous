import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { runTaskSwarm } from '../tools/task-swarm.js';

function fakeRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'hermes-task-swarm-repo-'));
  mkdirSync(join(repo, 'src'), { recursive: true });
  for (let i = 1; i <= 12; i += 1) {
    writeFileSync(join(repo, 'src', `Component${i}.ts`), `export const component${i} = ${i};\n`);
  }
  execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' });
  return repo;
}

const mockLlm = {
  chat: async (_prompt: string, _context: string, role: string) => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return JSON.stringify({
      findings: [
        { severity: 'medium', issue: `Mock finding from ${role}`, recommendation: 'Review manually', confidence: 80 },
      ],
    });
  },
  modelFor: (role: string) => `mock-model-${role}`,
  escalationFor: () => null,
  hasConfig: () => true,
};

test('task_swarm: runs real implementation across repo files with windowed concurrency', async () => {
  const repo = fakeRepo();
  try {
    const targets = Array.from({ length: 12 }, (_, i) => `src/Component${i + 1}.ts`);
    const result = await runTaskSwarm(
      {
        llm: mockLlm as any,
        hermesRoot: repo,
        monorepoRoot: repo,
        projectSlug: 'test-project',
      },
      {
        question: 'Review these components for security issues',
        targets,
        roles: ['reviewer', 'audit'],
        concurrencyWindow: 3,
        timeoutMs: 2000,
        staggerMs: 0,
        maxFileChars: 2000,
        evidenceMode: 'packet_only',
      },
    );

    assert.equal(result.tasks.length, 12);
    assert.equal(result.summary.totalTasks, 12);
    assert.equal(result.summary.passedTasks + result.summary.needsReviewTasks + result.summary.failedTasks, 12);
    for (const task of result.tasks) {
      assert.equal(task.roles.length, 2);
      assert.ok(task.roles.every((role) => role.status === 'ok'));
      assert.ok(task.judge.verdict);
      assert.deepEqual(task.judge.allowedFiles, [task.target]);
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('task_swarm: drops unsafe targets and reports aggregate readiness', async () => {
  const repo = fakeRepo();
  try {
    const result = await runTaskSwarm(
      {
        llm: mockLlm as any,
        hermesRoot: repo,
        monorepoRoot: repo,
        projectSlug: 'test-project',
      },
      {
        question: 'Review safely',
        targets: ['src/Component1.ts', '../secret.txt', 'src/Component1.ts'],
        roles: ['reviewer'],
        timeoutMs: 2000,
        evidenceMode: 'packet_only',
      },
    );

    assert.equal(result.tasks.length, 1);
    assert.equal(result.tasks[0].target, 'src/Component1.ts');
    assert.equal(result.aggregate.executorReady, true);
    assert.deepEqual(result.aggregate.allowedFiles, ['src/Component1.ts']);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('task_swarm: project_evidence still includes target file context', async () => {
  const repo = fakeRepo();
  const contexts: string[] = [];
  const llm = {
    ...mockLlm,
    chat: async (_prompt: string, context: string, role: string) => {
      contexts.push(context);
      return mockLlm.chat(_prompt, context, role);
    },
  };
  try {
    await runTaskSwarm(
      {
        llm: llm as any,
        hermesRoot: repo,
        monorepoRoot: repo,
        projectSlug: 'test-project',
      },
      {
        question: 'Review with project evidence',
        targets: ['src/Component1.ts'],
        roles: ['reviewer'],
        timeoutMs: 2000,
        evidenceMode: 'project_evidence',
      },
    );

    assert.ok(contexts.some((context) => context.includes('export const component1 = 1')));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('task_swarm: malformed findings JSON sets parseError and needs review', async () => {
  const repo = fakeRepo();
  const llm = {
    ...mockLlm,
    chat: async () => '```json\n{ "findings": [ }\n```',
  };
  try {
    const result = await runTaskSwarm(
      {
        llm: llm as any,
        hermesRoot: repo,
        monorepoRoot: repo,
        projectSlug: 'test-project',
      },
      {
        question: 'Review malformed output',
        targets: ['src/Component1.ts'],
        roles: ['reviewer'],
        timeoutMs: 2000,
        evidenceMode: 'packet_only',
      },
    );

    assert.equal(result.tasks[0].roles[0].parseError, 'invalid findings JSON');
    assert.equal(result.tasks[0].judge.verdict, 'needs_review');
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('task_swarm: persists aggregate artifact when requested', async () => {
  const repo = fakeRepo();
  const oldDatabaseUrl = process.env.HERMES_DATABASE_URL;
  delete process.env.HERMES_DATABASE_URL;
  try {
    const result = await runTaskSwarm(
      {
        llm: mockLlm as any,
        hermesRoot: repo,
        monorepoRoot: repo,
        projectSlug: 'test-project',
      },
      {
        question: 'Review and persist',
        targets: ['src/Component1.ts'],
        roles: ['reviewer'],
        timeoutMs: 2000,
        evidenceMode: 'packet_only',
        runId: 'test-run',
        persistAggregate: true,
      },
    );

    assert.ok(result.artifactPath);
    assert.ok(existsSync(result.artifactPath || ''));
    assert.equal(result.artifactPath, join(repo, 'projects', 'test-project', 'runtime', 'evidence', 'task-swarm', 'test-run.json'));
    assert.match(readFileSync(result.artifactPath || '', 'utf8'), /Review and persist/);
    assert.deepEqual(result.persistence, { ok: false, error: 'no_database_url' });
  } finally {
    if (oldDatabaseUrl === undefined) delete process.env.HERMES_DATABASE_URL;
    else process.env.HERMES_DATABASE_URL = oldDatabaseUrl;
    rmSync(repo, { recursive: true, force: true });
  }
});

test('task_swarm: retries configured fallback model per role', async () => {
  const repo = fakeRepo();
  mkdirSync(join(repo, 'config'), { recursive: true });
  writeFileSync(join(repo, 'config', 'hermes-llm.json'), JSON.stringify({ parallel: { roles: { reviewer: ['fallback-reviewer'] } } }));
  const overrides = new Map<string, string>();
  const attempts: string[] = [];
  const llm = {
    chat: async (_prompt: string, _context: string, role: string) => {
      const model = overrides.get(role) || `primary-${role}`;
      attempts.push(model);
      if (model === 'primary-reviewer') throw new Error('timeout');
      return JSON.stringify({ findings: [{ severity: 'info', issue: `ok via ${model}`, recommendation: '', confidence: 90 }] });
    },
    chatWithMeta: async (_prompt: string, _context: string, role: string, options?: { modelOverride?: string }) => {
      const model = options?.modelOverride || `primary-${role}`;
      attempts.push(model);
      if (model === 'primary-reviewer') throw new Error('timeout');
      return { content: JSON.stringify({ findings: [{ severity: 'info', issue: `ok via ${model}`, recommendation: '', confidence: 90 }] }), model, elapsedMs: 1, status: 'ok' };
    },
    modelFor: (role: string) => overrides.get(role) || `primary-${role}`,
    overrideModel: (role: string, model: string) => { overrides.set(role, model); },
    clearOverride: (role: string) => { overrides.delete(role); },
    escalationFor: () => null,
    hasConfig: () => true,
  };

  try {
    const result = await runTaskSwarm(
      { llm: llm as any, hermesRoot: repo, monorepoRoot: repo, projectSlug: 'test-project' },
      { question: 'Review with fallback', targets: ['src/Component1.ts'], roles: ['reviewer'], timeoutMs: 2000, evidenceMode: 'packet_only' },
    );

    const role = result.tasks[0].roles[0];
    assert.equal(role.status, 'ok');
    assert.equal(role.model, 'fallback-reviewer');
    assert.equal(role.actualModel, 'fallback-reviewer');
    assert.equal(role.modelSlot, 'reviewer:0');
    assert.equal(role.fallbackUsed, true);
    assert.deepEqual(role.attemptedModels, ['primary-reviewer', 'fallback-reviewer']);
    assert.deepEqual(attempts, ['primary-reviewer', 'fallback-reviewer']);
    assert.equal(overrides.size, 0);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('task_swarm: spreads file_review work across configured model slots', async () => {
  const repo = fakeRepo();
  mkdirSync(join(repo, 'config'), { recursive: true });
  writeFileSync(join(repo, 'config', 'hermes-llm.json'), JSON.stringify({ parallel: { roles: { reviewer: ['slot-a', 'slot-b', 'slot-c'] } } }));
  const overrides = new Map<string, string>();
  const attempts: string[] = [];
  const llm = {
    chat: async (_prompt: string, _context: string, role: string) => {
      const model = overrides.get(role) || `primary-${role}`;
      attempts.push(model);
      return JSON.stringify({ findings: [{ severity: 'info', issue: `ok via ${model}`, recommendation: '', confidence: 90 }] });
    },
    chatWithMeta: async (_prompt: string, _context: string, role: string, options?: { modelOverride?: string }) => {
      const model = options?.modelOverride || `primary-${role}`;
      attempts.push(model);
      return { content: JSON.stringify({ findings: [{ severity: 'info', issue: `ok via ${model}`, recommendation: '', confidence: 90 }] }), model, elapsedMs: 1, status: 'ok' };
    },
    modelFor: (role: string) => overrides.get(role) || `primary-${role}`,
    overrideModel: (role: string, model: string) => { overrides.set(role, model); },
    clearOverride: (role: string) => { overrides.delete(role); },
    escalationFor: () => null,
    hasConfig: () => true,
  };

  try {
    const result = await runTaskSwarm(
      { llm: llm as any, hermesRoot: repo, monorepoRoot: repo, projectSlug: 'test-project' },
      { question: 'Review with model slots', targets: ['src/Component1.ts', 'src/Component2.ts', 'src/Component3.ts', 'src/Component4.ts'], roles: ['reviewer'], concurrencyWindow: 4, timeoutMs: 2000, evidenceMode: 'packet_only' },
    );

    assert.deepEqual(result.tasks.map(task => task.roles[0].modelSlot), ['reviewer:0', 'reviewer:1', 'reviewer:2', 'reviewer:3']);
    assert.deepEqual(result.tasks.map(task => task.roles[0].actualModel), ['primary-reviewer', 'slot-a', 'slot-b', 'slot-c']);
    assert.deepEqual(attempts, ['primary-reviewer', 'slot-a', 'slot-b', 'slot-c']);
    assert.equal(result.scheduler.explicitOverride, true);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('task_swarm: dynamic scheduler expands default concurrency to model/provider capacity', async () => {
  const repo = fakeRepo();
  mkdirSync(join(repo, 'config'), { recursive: true });
  writeFileSync(join(repo, 'config', 'hermes-llm.json'), JSON.stringify({ parallel: { roles: { reviewer: ['p1/a', 'p2/b', 'p3/c', 'p4/d', 'p5/e', 'p6/f', 'p7/g'] } } }));
  const inFlight: number[] = [];
  let active = 0;
  let maxActive = 0;
  const llm = {
    chatWithMeta: async (_prompt: string, _context: string, role: string, options?: { modelOverride?: string }) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      inFlight.push(active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active -= 1;
      const model = options?.modelOverride || `primary-${role}`;
      return { content: JSON.stringify({ findings: [{ severity: 'info', issue: `ok via ${model}`, recommendation: '', confidence: 90 }] }), model, elapsedMs: 1, status: 'ok' };
    },
    chat: async () => JSON.stringify({ findings: [] }),
    modelFor: (role: string) => `primary-${role}`,
    escalationFor: () => null,
    hasConfig: () => true,
  };

  try {
    const targets = Array.from({ length: 12 }, (_, i) => `src/Component${i + 1}.ts`);
    const result = await runTaskSwarm(
      { llm: llm as any, hermesRoot: repo, monorepoRoot: repo, projectSlug: 'test-project' },
      { question: 'Review with dynamic concurrency', targets, roles: ['reviewer'], timeoutMs: 2000, evidenceMode: 'packet_only' },
    );

    assert.equal(result.scheduler.explicitOverride, false);
    assert.equal(result.scheduler.concurrencyWindow, 8);
    assert.equal(maxActive, 8);
    assert.equal(result.tasks.length, 12);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
