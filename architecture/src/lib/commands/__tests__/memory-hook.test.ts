import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MEMORY_AUTO_HOOK_ENV,
  MEMORY_HOOK_CONTENT_MAX,
  MEMORY_HOOK_WHITELIST,
  handleMemoryPostTool,
  isMemoryAutoHookEnabled,
  looksLikeSecretContent,
  planMemoryHookAction,
} from '../memory-hook.js';

test('isMemoryAutoHookEnabled defaults false (fail-closed)', () => {
  assert.equal(isMemoryAutoHookEnabled({}), false);
  assert.equal(isMemoryAutoHookEnabled({ [MEMORY_AUTO_HOOK_ENV]: 'false' }), false);
  assert.equal(isMemoryAutoHookEnabled({ [MEMORY_AUTO_HOOK_ENV]: 'true' }), true);
  assert.equal(isMemoryAutoHookEnabled({ [MEMORY_AUTO_HOOK_ENV]: '1' }), true);
  assert.equal(isMemoryAutoHookEnabled({}, false), false);
  assert.equal(isMemoryAutoHookEnabled({}, true), true);
});

test('memory hook accepts only the public job_status contract', () => {
  assert.deepEqual([...MEMORY_HOOK_WHITELIST], ['job_status']);
});

test('planMemoryHookAction skips non-whitelist and browser', () => {
  assert.equal(planMemoryHookAction('composer_chain', { ok: true }).action, 'skip');
  assert.equal(planMemoryHookAction('browser_screenshot', { ok: true }).action, 'skip');
  assert.equal(planMemoryHookAction('memory_retain', { ok: true }).action, 'skip');
  assert.equal(planMemoryHookAction('job_status', { mode: 'list', jobs: [] }).action, 'skip');
  assert.equal(
    planMemoryHookAction('job_status', { status: 'running', terminal: false, jobId: 'j1' }).action,
    'skip',
  );
  assert.equal(
    planMemoryHookAction('job_status', { status: 'failed', terminal: true, jobId: 'j1' }).action,
    'skip',
  );
});

test('planMemoryHookAction job_status succeeded without pointer → retain', () => {
  const plan = planMemoryHookAction('job_status', {
    status: 'succeeded',
    terminal: true,
    jobId: 'job-1',
    lane: 'composer',
  });
  assert.equal(plan.action, 'retain');
  if (plan.action !== 'retain') return;
  assert.match(plan.content, /jobId=job-1/);
});

test('looksLikeSecretContent detects tokens/conn strings', () => {
  assert.equal(looksLikeSecretContent('api_key=sk-abc123456789012345'), true);
  assert.equal(looksLikeSecretContent('postgresql://u:p@localhost/db'), true);
  assert.equal(looksLikeSecretContent('Promoted evidence caseId=R1'), false);
});

test('handleMemoryPostTool skips when env false', async () => {
  let retainCalls = 0;
  const result = await handleMemoryPostTool(
    {
      toolName: 'promote_to_evidence',
      result: { promoted: true, caseId: 'R1', evidencePath: 'projects/h/e.json' },
    },
    {
      nousRoot: '/tmp',
      defaultProjectSlug: 'nous',
      env: {},
      enabled: false,
      memoryRetain: async () => {
        retainCalls += 1;
        return { ok: false, error: 'should not run', contract: 'memory_retain/v1', db: { status: 'skipped', note: 'x' } };
      },
      memoryCheckpoint: async () => {
        retainCalls += 1;
        return { ok: false, error: 'should not run', contract: 'memory_checkpoint/v1', db: { status: 'skipped', note: 'x' } };
      },
      log: () => undefined,
    },
  );
  assert.equal(result.ran, false);
  assert.equal(result.plan.action, 'skip');
  if (result.plan.action === 'skip') assert.equal(result.plan.reason, 'env_disabled');
  assert.equal(retainCalls, 0);
});

test('handleMemoryPostTool retains bounded terminal job_status continuity', async () => {
  const calls: string[] = [];
  const result = await handleMemoryPostTool(
    {
      toolName: 'job_status',
      result: { status: 'succeeded', terminal: true, jobId: 'job-42' },
      nousRoot: '/tmp/nous',
    },
    {
      nousRoot: '/tmp/nous',
      defaultProjectSlug: 'nous',
      env: { [MEMORY_AUTO_HOOK_ENV]: 'true' },
      memoryRetain: async (input) => {
        calls.push(input.content);
        return {
          ok: true,
          contract: 'memory_retain/v1',
          record: {
            id: 'mem_hook_1',
            projectSlug: 'nous',
            projectId: null,
            kind: 'turn',
            content: input.content,
            evidenceRef: null,
            verificationLevel: 'informational',
            trustTier: 'continuity',
            sessionId: null,
            metadata: {},
            forgottenAt: null,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          classification: {
            recordClass: 'continuity',
            title: 'job_status:succeeded',
            isNewDecision: false,
            contentFingerprint: 'abc',
            recordClassSource: 'explicit',
          },
          notes: [],
          mayTreatAsPassProof: false,
          deduped: false,
          db: { status: 'ok', note: 'ok' },
        };
      },
      log: () => undefined,
    },
  );
  assert.equal(result.ran, true);
  assert.equal(result.outcome, 'retain_ok');
  assert.equal(calls.length, 1);
  assert.match(calls[0], /jobId=job-42/);
  assert.ok(calls[0].length <= MEMORY_HOOK_CONTENT_MAX);
});

test('handleMemoryPostTool silent skip when retain DB down (no throw)', async () => {
  const result = await handleMemoryPostTool(
    {
      toolName: 'job_status',
      result: {
        status: 'succeeded',
        terminal: true,
        jobId: 'job-db-down',
      },
    },
    {
      nousRoot: '/tmp',
      defaultProjectSlug: 'nous',
      enabled: true,
      memoryRetain: async () => ({
        ok: false,
        error: 'db: skipped',
        contract: 'memory_retain/v1',
        db: { status: 'skipped', note: 'db: skipped' },
      }),
      log: () => undefined,
    },
  );
  assert.equal(result.ran, false);
  assert.equal(result.outcome, 'db_skip');
});
