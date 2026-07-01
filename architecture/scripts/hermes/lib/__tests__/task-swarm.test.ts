import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { runTaskSwarm } from '../task-swarm.js';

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
