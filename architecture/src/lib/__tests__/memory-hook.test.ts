import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MEMORY_AUTO_HOOK_ENV,
  MEMORY_HOOK_CONTENT_MAX,
  handleMemoryPostTool,
  isMemoryAutoHookEnabled,
  looksLikeSecretContent,
  planMemoryHookAction,
} from '../commands/memory-hook.js';

test('isMemoryAutoHookEnabled defaults false (fail-closed)', () => {
  assert.equal(isMemoryAutoHookEnabled({}), false);
  assert.equal(isMemoryAutoHookEnabled({ [MEMORY_AUTO_HOOK_ENV]: 'false' }), false);
  assert.equal(isMemoryAutoHookEnabled({ [MEMORY_AUTO_HOOK_ENV]: 'true' }), true);
  assert.equal(isMemoryAutoHookEnabled({ [MEMORY_AUTO_HOOK_ENV]: '1' }), true);
  assert.equal(isMemoryAutoHookEnabled({}, false), false);
  assert.equal(isMemoryAutoHookEnabled({}, true), true);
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

test('planMemoryHookAction promote_to_evidence → checkpoint with pointer', () => {
  const plan = planMemoryHookAction('promote_to_evidence', {
    promoted: true,
    caseId: 'R042',
    evidencePath: 'projects/hermes/runtime/evidence/x.json',
  });
  assert.equal(plan.action, 'checkpoint');
  if (plan.action !== 'checkpoint') return;
  assert.equal(plan.caseId, 'R042');
  assert.equal(plan.path, 'projects/hermes/runtime/evidence/x.json');
  assert.ok(plan.content.length <= MEMORY_HOOK_CONTENT_MAX);
  assert.match(plan.content, /Continuity only/);
  assert.equal(plan.metadata.source, 'hook_post_tool');
});

test('planMemoryHookAction project_ensure → retain briefing', () => {
  const plan = planMemoryHookAction('project_ensure', {
    ok: true,
    slug: 'acme',
    created: true,
  });
  assert.equal(plan.action, 'retain');
  if (plan.action !== 'retain') return;
  assert.equal(plan.recordClass, 'briefing');
  assert.match(plan.content, /slug=acme/);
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

test('planMemoryHookAction executor_status succeeded with caseId → checkpoint', () => {
  const plan = planMemoryHookAction('executor_status', {
    status: 'finished',
    jobId: 'exec-1',
    caseId: 'R100',
  });
  assert.equal(plan.action, 'checkpoint');
  if (plan.action !== 'checkpoint') return;
  assert.equal(plan.caseId, 'R100');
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
      hermesRoot: '/tmp',
      defaultProjectSlug: 'hermes',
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

test('handleMemoryPostTool when enabled retains promote_to_evidence (mock soft-fail path)', async () => {
  const calls: Array<{ kind: string; content: string }> = [];
  const result = await handleMemoryPostTool(
    {
      toolName: 'promote_to_evidence',
      result: { promoted: true, caseId: 'R042', evidencePath: 'projects/hermes/runtime/evidence/x.json' },
      hermesRoot: '/tmp/hermes',
    },
    {
      hermesRoot: '/tmp/hermes',
      defaultProjectSlug: 'hermes',
      env: { [MEMORY_AUTO_HOOK_ENV]: 'true' },
      memoryCheckpoint: async (input) => {
        calls.push({ kind: 'checkpoint', content: input.content });
        // Simulate DB down / soft-fail → handler falls back to retain
        return {
          ok: false,
          error: 'db: skipped — HERMES_DATABASE_URL not set or pool unavailable',
          contract: 'memory_checkpoint/v1',
          db: { status: 'skipped', note: 'db: skipped' },
        };
      },
      memoryRetain: async (input) => {
        calls.push({ kind: 'retain', content: input.content });
        return {
          ok: true,
          contract: 'memory_retain/v1',
          record: {
            id: 'mem_hook_1',
            projectSlug: 'hermes',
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
            title: 'promote_to_evidence',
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
  assert.equal(result.outcome, 'retain_fallback_ok');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].kind, 'checkpoint');
  assert.equal(calls[1].kind, 'retain');
  assert.ok(!calls[1].content.includes('"promoted"')); // not raw JSON dump
  assert.ok(calls[1].content.length <= MEMORY_HOOK_CONTENT_MAX);
});

test('handleMemoryPostTool silent skip when retain DB down (no throw)', async () => {
  const result = await handleMemoryPostTool(
    {
      toolName: 'project_ensure',
      result: { ok: true, slug: 'z', created: false },
    },
    {
      hermesRoot: '/tmp',
      defaultProjectSlug: 'hermes',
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
