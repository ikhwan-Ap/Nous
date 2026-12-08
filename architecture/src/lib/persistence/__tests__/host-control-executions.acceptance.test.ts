/**
 * Real-PostgreSQL acceptance proof for the H0 canonical-execution resolver.
 *
 * The sibling `host-control-executions.test.ts` proves the same resolver
 * against fake clients: it asserts SQL text and hand-built rows. It cannot
 * prove what only a real server decides. This file proves exactly that much:
 *   * a dispatched execution of the ACTIVE submission resolves as admitted,
 *     against rows written by the production registration path;
 *   * the generation-scoped join really excludes a superseded generation on
 *     live data — the claim the fake client can only assert as SQL text;
 *   * cross-project and unknown identity fail closed against real rows;
 *   * the exact applied `orchestration_executions` schema matches what the
 *     resolver reads, so a drifted or no-op migration fails here.
 *
 * It does NOT prove anything about a host process. Starting, stopping, and
 * event delivery are host concerns; this suite only proves identity resolution.
 *
 * This file only ever talks to the disposable acceptance cluster
 * (127.0.0.1:55433/nous_acceptance, enforced by scripts/acceptance/guard.ts)
 * and skips entirely when NOUS_ACCEPTANCE_DATABASE_URL is unset, so `npm test`
 * stays database-free.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import type { OrchestrationPlan } from '../../lifecycle/contracts.js';
import type { HostDispatchReceipt } from '../../orchestration/host-dispatch-receipt.js';
import { closeNousEventPool } from '../../events/store.js';
import { registerActiveSubmission } from '../orchestration-submissions.js';
import { createCanonicalExecutionResolver } from '../host-control-executions.js';
import { createHostControlService } from '../../integrations/host-control-adapter.js';
import {
  createClaudeHostControlAdapter,
  type ClaudeStartIntent,
} from '../../integrations/claude/host-control-adapter.js';
import { composeMandatoryTaskProjection } from '../../context/mandatory-task-projection.js';
import { validateAcceptanceDatabaseUrl } from '../../../../../scripts/acceptance/guard.js';
import * as contextCache from '../../context/compiled-context-cache.js';
import * as cacheRetention from '../../context/compiled-context-cache-retention-store.js';
import { readFileSync } from 'node:fs';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';

/** Generic explicit fixture identity — never a real project/provider/domain. */
function ids(label: string) {
  const suffix = randomUUID().slice(0, 8);
  return {
    projectId: `acc-${label}-project-${suffix}`,
    planId: `acc-${label}-plan-${suffix}`,
    runId: `acc-${label}-run-${suffix}`,
    taskId: `acc-${label}-task-${suffix}`,
    executionId: `acc-${label}-execution-${suffix}`,
    holder: `acc-${label}-coordinator-${suffix}`,
    sessionId: `acc-${label}-session-${suffix}`,
  };
}

function plan(planId: string, taskId: string): OrchestrationPlan {
  return {
    schemaVersion: '1',
    planId,
    planVersion: 'v1',
    capabilityRequirements: ['read'],
    tasks: [{
      taskId,
      role: 'implementer',
      // Host-owned prompt text. It must never reach the control seam, which the
      // no-leak assertion below verifies against the resolved value.
      prompt: `acc prompt for ${taskId}`,
      dependsOn: [],
      capabilityRequirements: ['read'],
      outputSchemaVersion: 'result-v1',
    }],
    isolation: { owner: 'host', mode: 'worktree' },
    reviewPolicy: { requireReview: true, judgeMode: 'heuristic' },
    stopConditions: ['blocked'],
  };
}

function receipt(
  planId: string,
  runId: string,
  taskId: string,
  executionId: string,
): HostDispatchReceipt {
  return {
    schemaVersion: '2',
    planId,
    planVersion: 'v1',
    runId,
    tasks: [{
      taskId,
      hostAgentId: `acc-agent-${taskId}`,
      executionId,
      // Host-supplied task-context identity: bounded ids and digests only.
      capsuleId: `acc-capsule-${taskId}`,
      capsuleDigest: 'a'.repeat(64),
      capsuleGeneration: 1,
      dependencyDigest: 'b'.repeat(64),
    }],
  };
}

async function observerFor(projectIds: string[]): Promise<{
  client: pg.Client;
  close: () => Promise<void>;
}> {
  assert.equal(validateAcceptanceDatabaseUrl({ acceptanceUrl: databaseUrl }).ok, true);
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  return {
    client,
    // Cleanup failures are surfaced, never swallowed: leftover rows could make a
    // later run pass for the wrong reason.
    close: async () => {
      const errors: unknown[] = [];
      for (const sql of [
        'DELETE FROM task_mandatory_context_heads WHERE project_id = ANY($1::text[])',
        'DELETE FROM task_mandatory_context_events WHERE project_id = ANY($1::text[])',
        'DELETE FROM nous_events WHERE project_id = ANY($1::text[])',
        'DELETE FROM mandatory_context_heads WHERE project_id = ANY($1::text[])',
        'DELETE FROM mandatory_context_events WHERE project_id = ANY($1::text[])',
        'DELETE FROM mandatory_context_project_locks WHERE project_id = ANY($1::text[])',
        'DELETE FROM orchestration_executions WHERE project_id = ANY($1::text[])',
        'DELETE FROM orchestration_submissions WHERE project_id = ANY($1::text[])',
      ]) {
        await client.query(sql, [projectIds]).catch((err) => errors.push(err));
      }
      await client.end().catch((err) => errors.push(err));
      if (errors.length > 0) {
        throw new AggregateError(errors, 'acceptance cleanup failed; rows may be left behind');
      }
    },
  };
}

test('real PostgreSQL: a dispatched execution of the active submission resolves as admitted canonical work', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const id = ids('resolve');
  const { close } = await observerFor([id.projectId]);

  try {
    const registered = await registerActiveSubmission({
      runId: id.runId,
      projectId: id.projectId,
      plan: plan(id.planId, id.taskId),
      receipt: receipt(id.planId, id.runId, id.taskId, id.executionId),
      coordinatorHolderId: id.holder,
      leaseTtlMs: 300_000,
    }, { databaseUrl });
    assert.equal(registered.ok, true);
    if (!registered.ok) return;

    const resolve = createCanonicalExecutionResolver({ sessionId: id.sessionId, databaseUrl });
    const resolved = await resolve(id.projectId, id.executionId);

    // The resolver returns canonical identity plus the SERVER-owned session —
    // never a native handle, and never anything the caller named.
    assert.deepEqual(resolved, {
      found: true,
      execution: {
        projectId: id.projectId,
        sessionId: id.sessionId,
        executionId: id.executionId,
        taskId: id.taskId,
        taskContextIdentity: {
          planId: id.planId,
          runId: id.runId,
          capsuleId: `acc-capsule-${id.taskId}`,
          capsuleDigest: 'a'.repeat(64),
          capsuleGeneration: 1,
          dependencyDigest: 'b'.repeat(64),
          // The generation the REGISTRATION actually allocated, not a literal:
          // this is what proves the resolver hands back the live binding rather
          // than a number the test chose. It is deliberately compared against
          // `registered.generation` so a schema or join change that silently
          // returned the capsule generation instead would fail here.
          bindingGeneration: registered.generation,
        },
        state: 'admitted',
      },
    });

    // No prompt, command, cwd, pid, or native session can appear in the value
    // that crosses the control seam.
    const serialized = JSON.stringify(resolved);
    assert.doesNotMatch(serialized, /acc prompt for/);
    assert.doesNotMatch(serialized, /hostAgentId|acc-agent-/);
    assert.doesNotMatch(serialized, /pid|cwd|command|executable|worktree|model|apiKey/i);

    // The real registration above owns the floor; no test-only attester seeds it.

    const delivered: ClaudeStartIntent[] = [];
    const service = createHostControlService({
      adapter: createClaudeHostControlAdapter({
        deliverStartIntent: async (intent) => {
          delivered.push(intent);
          return { status: 'delivered' };
        },
      }),
      resolveCanonicalExecution: resolve,
      composeTaskContext: (execution) => composeMandatoryTaskProjection({
        projectId: execution.projectId,
        planId: execution.taskContextIdentity?.planId ?? '',
        runId: execution.taskContextIdentity?.runId ?? '',
        bindingGeneration: execution.taskContextIdentity?.bindingGeneration ?? 0,
        capsuleDigest: execution.taskContextIdentity?.capsuleDigest ?? '',
        taskId: execution.taskId,
        capsuleId: execution.taskContextIdentity?.capsuleId ?? '',
        capsuleGeneration: execution.taskContextIdentity?.capsuleGeneration ?? 0,
        dependencyDigest: execution.taskContextIdentity?.dependencyDigest ?? '',
        databaseUrl,
      }, { env: { NOUS_MANDATORY_CONTEXT_TASK_ENABLED: 'true' } }),
    });
    assert.deepEqual(await service.start({
      projectId: id.projectId,
      sessionId: id.sessionId,
      executionId: id.executionId,
    }), { status: 'started', executionId: id.executionId });
    assert.equal(delivered.length, 1);
    const intent = delivered[0];
    assert.equal(intent.schemaVersion, '2');
    if (intent.schemaVersion !== '2') return;
    assert.deepEqual({
      projectId: intent.projectId,
      sessionId: intent.sessionId,
      executionId: intent.executionId,
      taskId: intent.taskId,
    }, {
      projectId: id.projectId,
      sessionId: id.sessionId,
      executionId: id.executionId,
      taskId: id.taskId,
    });
    assert.equal(intent.hostCapsuleDigest, 'a'.repeat(64));
    assert.equal(intent.taskContext.contractVersion, 'context_mandatory_task_projection/v1');
    assert.equal(intent.taskContext.compiled.taskId, id.taskId);
    assert.equal(intent.taskContext.compiled.capsuleId, `acc-capsule-${id.taskId}`);
    assert.equal(intent.taskContext.compiled.records.length, 4);
    assert.doesNotMatch(JSON.stringify(intent), /acc prompt for|hostAgentId|pid|cwd|command|model|provider|apiKey/i);
  } finally {
    await close().finally(() => closeNousEventPool());
  }
});

test('real PostgreSQL: registration to composer uses durable v2 cache without authority fallback', { skip }, async () => {
  const id = ids('cache');
  const { client, close } = await observerFor([id.projectId]);
  try {
    await client.query(readFileSync(new URL('../../../../db/migrations/2026-09-16_compiled_context_cache_v2.sql', import.meta.url), 'utf8'));
    const registered = await registerActiveSubmission({ projectId: id.projectId, runId: id.runId,
      plan: plan(id.planId, id.taskId), receipt: receipt(id.planId, id.runId, id.taskId, id.executionId),
      coordinatorHolderId: id.holder, leaseTtlMs: 300_000 }, { databaseUrl });
    assert.ok(registered.ok);
    const factory = contextCache.createPostgresCompiledContextCache;
    assert.equal(typeof factory, 'function', 'production PostgreSQL cache adapter is required');
    const cache = factory({ client });
    const request = { projectId: id.projectId, planId: id.planId, runId: id.runId,
      bindingGeneration: registered.generation, taskId: id.taskId, capsuleId: `acc-capsule-${id.taskId}`,
      capsuleDigest: 'a'.repeat(64), capsuleGeneration: 1, dependencyDigest: 'b'.repeat(64), databaseUrl };
    const fresh = await composeMandatoryTaskProjection(request, { cache });
    assert.ok(fresh);
    const persisted = await client.query('SELECT count(*)::int AS count FROM public.compiled_context_cache_v2_entries WHERE project_id=$1', [id.projectId]);
    assert.equal(persisted.rows[0].count, 1, 'real production composer writes one v2 row');
    assert.deepEqual(await composeMandatoryTaskProjection(request, { cache }), fresh);
    assert.equal(cache.stats().l1Hits, 1);
    const restarted = factory({ client });
    assert.deepEqual(await composeMandatoryTaskProjection(request, { cache: restarted }), fresh);
    assert.equal(restarted.stats().l2Hits, 1);
    assert.equal(restarted.stats().compiles, 0);
    const nextRun = `${id.runId}-next`;
    assert.ok((await registerActiveSubmission({ projectId: id.projectId, runId: nextRun,
      plan: plan(id.planId, id.taskId), receipt: receipt(id.planId, nextRun, id.taskId, `${id.executionId}-next`),
      coordinatorHolderId: id.holder, leaseTtlMs: 300_000 }, { databaseUrl })).ok);
    assert.equal(await composeMandatoryTaskProjection(request, { cache }), false);
    assert.equal(cache.stats().l1Hits, 1, 'superseded authority is refused despite warm L1');
    const next = await composeMandatoryTaskProjection({ ...request, runId: nextRun,
      bindingGeneration: registered.generation + 1 }, { cache });
    assert.ok(next);
    const otherPlan = `${id.planId}-other`;
    const otherRun = `${id.runId}-other`;
    const other = await registerActiveSubmission({ projectId: id.projectId, runId: otherRun,
      plan: plan(otherPlan, id.taskId), receipt: receipt(otherPlan, otherRun, id.taskId, `${id.executionId}-other`),
      coordinatorHolderId: id.holder, leaseTtlMs: 300_000 }, { databaseUrl });
    assert.ok(other.ok);
    assert.ok(await composeMandatoryTaskProjection({ ...request, planId: otherPlan, runId: otherRun,
      bindingGeneration: other.generation }, { cache }));
    const janitor = cacheRetention.runCompiledContextCacheJanitor;
    assert.equal(typeof janitor, 'function', 'one-shot janitor must consume actual cache rows');
    const swept = await janitor({ projectId: id.projectId, databaseUrl, limit: 512 });
    assert.ok(swept.ok, JSON.stringify(swept));
    assert.equal(swept.deleted, 1, 'delete superseded run only, retain two active plans');
    assert.equal(swept.retainedEntries, 2);
    const retry = await janitor({ projectId: id.projectId, databaseUrl, limit: 512 });
    assert.ok(retry.ok);
    assert.equal(retry.deleted, 0);
  } finally {
    await client.query('DELETE FROM public.compiled_context_cache_v2_entries WHERE project_id=$1', [id.projectId]);
    await close().finally(() => closeNousEventPool());
  }
});

test('real PostgreSQL: a superseded generation is unreachable through the control seam', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const id = ids('supersede');
  const { client: observer, close } = await observerFor([id.projectId]);

  try {
    const first = await registerActiveSubmission({
      runId: id.runId,
      projectId: id.projectId,
      plan: plan(id.planId, id.taskId),
      receipt: receipt(id.planId, id.runId, id.taskId, id.executionId),
      coordinatorHolderId: id.holder,
      leaseTtlMs: 300_000,
    }, { databaseUrl });
    assert.equal(first.ok, true);
    if (!first.ok) return;

    const resolve = createCanonicalExecutionResolver({ sessionId: id.sessionId, databaseUrl });
    // Reachable while its submission is the active one.
    assert.equal((await resolve(id.projectId, id.executionId)).found, true);

    // AUTHORIZED TAKEOVER, asserted deliberately: a later dispatch of the same
    // plan replaces the run, superseding the first submission.
    const secondRunId = `${id.runId}-next`;
    const secondExecutionId = `${id.executionId}-next`;
    const second = await registerActiveSubmission({
      runId: secondRunId,
      projectId: id.projectId,
      plan: plan(id.planId, id.taskId),
      receipt: receipt(id.planId, secondRunId, id.taskId, secondExecutionId),
      coordinatorHolderId: id.holder,
      leaseTtlMs: 300_000,
    }, { databaseUrl });
    assert.equal(second.ok, true);
    if (!second.ok) return;

    // The old identity row still EXISTS — this is the live-data proof that the
    // generation-scoped join, not row deletion, is what excludes it.
    const stale = await observer.query(
      'SELECT state FROM orchestration_executions WHERE project_id = $1 AND execution_id = $2',
      [id.projectId, id.executionId],
    );
    assert.equal(stale.rowCount, 1);
    assert.equal(stale.rows[0].state, 'dispatched');

    const superseded = await observer.query(
      'SELECT status FROM orchestration_submissions WHERE project_id = $1 AND run_id = $2',
      [id.projectId, id.runId],
    );
    assert.equal(superseded.rows[0].status, 'superseded');

    // A stale execution id must not be controllable.
    assert.deepEqual(await resolve(id.projectId, id.executionId), {
      found: false,
      reason: 'unknown_execution',
    });
    // The current generation's execution remains controllable.
    const current = await resolve(id.projectId, secondExecutionId);
    assert.equal(current.found, true);

    // The whole point of keying the compiled-context cache on this number: a
    // rebinding must MOVE it. `second.generation` is what the takeover actually
    // allocated, and the resolver must report that, not the superseded one —
    // otherwise a pre-rebinding compile and a post-rebinding compile would hash
    // to the same key and the cache would serve context from a dead binding.
    assert.equal(
      current.found && current.execution.taskContextIdentity?.bindingGeneration,
      second.generation,
    );
    assert.ok(second.generation > first.generation, 'a takeover must advance the generation');
  } finally {
    await close().finally(() => closeNousEventPool());
  }
});

test('real PostgreSQL: cross-project and unknown identity fail closed against live rows', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const id = ids('scope');
  const other = ids('scope-other');
  const { close } = await observerFor([id.projectId, other.projectId]);

  try {
    const registered = await registerActiveSubmission({
      runId: id.runId,
      projectId: id.projectId,
      plan: plan(id.planId, id.taskId),
      receipt: receipt(id.planId, id.runId, id.taskId, id.executionId),
      coordinatorHolderId: id.holder,
      leaseTtlMs: 300_000,
    }, { databaseUrl });
    assert.equal(registered.ok, true);
    if (!registered.ok) return;

    const resolve = createCanonicalExecutionResolver({ sessionId: id.sessionId, databaseUrl });

    // A real execution asked for under another project is a scope violation,
    // reported distinctly from "no such execution".
    assert.deepEqual(await resolve(other.projectId, id.executionId), {
      found: false,
      reason: 'cross_project',
    });
    assert.deepEqual(await resolve(id.projectId, other.executionId), {
      found: false,
      reason: 'unknown_execution',
    });

    // Without a server-owned session there is no scope to speak for, so the
    // resolver refuses even a genuinely admitted execution.
    const unbound = createCanonicalExecutionResolver({ sessionId: '', databaseUrl });
    assert.deepEqual(await unbound(id.projectId, id.executionId), {
      found: false,
      reason: 'unknown_execution',
    });
  } finally {
    await close().finally(() => closeNousEventPool());
  }
});

test('real PostgreSQL: the applied orchestration_executions schema matches what the resolver reads', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const { client: observer, close } = await observerFor([]);

  try {
    // Exact applied shape. A drifted or no-op migration must fail here rather
    // than surface as a confusing resolver miss.
    const columns = await observer.query(
      `SELECT column_name, is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'orchestration_executions'
        ORDER BY ordinal_position`,
    );
    assert.deepEqual(columns.rows.map((r) => r.column_name), [
      'project_id',
      'plan_id',
      'run_id',
      'generation',
      'task_id',
      'execution_id',
      'parent_execution_id',
      'state',
      'created_at',
      // Added by 2026-09-08_task_context_identity.sql. The host-supplied task
      // context is bounded identity only: two ids, two sha256 digests, and a
      // generation counter. No capsule body, prompt, path, model, or output has
      // a column here, so none can be persisted even by mistake.
      'capsule_id',
      'capsule_digest',
      'capsule_generation',
      'dependency_digest',
    ]);
    // Column nullability alone no longer states the fence. The capsule columns
    // are nullable by design so the migration can add them to a database that
    // already holds legacy execution rows without fabricating identity for
    // them; enforcement lives in a NOT VALID CHECK that applies to every new
    // write. Both facts are pinned so neither can be relaxed silently.
    const nullable = columns.rows.filter((r) => r.is_nullable === 'YES').map((r) => r.column_name);
    assert.deepEqual(nullable, [
      'parent_execution_id',
      'capsule_id',
      'capsule_digest',
      'capsule_generation',
      'dependency_digest',
    ]);
    const contextFence = await observer.query(
      `SELECT pg_get_constraintdef(c.oid) AS def, c.convalidated
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
        WHERE t.relname = 'orchestration_executions'
          AND c.conname = 'orchestration_executions_task_context_check'`,
    );
    assert.equal(contextFence.rows.length, 1, 'the task-context CHECK must be applied');
    // NOT VALID skips the back-scan over legacy rows but still enforces every
    // INSERT and UPDATE — that combination is the whole point.
    assert.equal(contextFence.rows[0].convalidated, false);
    for (const required of ['capsule_id', 'capsule_digest', 'capsule_generation', 'dependency_digest']) {
      assert.match(String(contextFence.rows[0].def), new RegExp(`${required} IS NOT NULL`));
    }

    // The state CHECK is what makes 'dispatched' the only persisted state, which
    // is why the resolver may map it to 'admitted'.
    const check = await observer.query(
      `SELECT pg_get_constraintdef(c.oid) AS def
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
        WHERE t.relname = 'orchestration_executions' AND c.contype = 'c'`,
    );
    assert.ok(
      check.rows.some((r) => /state/.test(String(r.def)) && /dispatched/.test(String(r.def))),
      'orchestration_executions must constrain state to dispatched',
    );

    // The generation-scoped join the resolver depends on requires this exact
    // composite key on the submissions side.
    const submissionUnique = await observer.query(
      `SELECT pg_get_constraintdef(c.oid) AS def
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
        WHERE t.relname = 'orchestration_submissions' AND c.contype IN ('p', 'u')`,
    );
    assert.ok(
      submissionUnique.rows.some((r) => /\(project_id, plan_id, run_id\)/.test(String(r.def))),
      'the resolver join requires UNIQUE (project_id, plan_id, run_id) on orchestration_submissions',
    );
  } finally {
    await close().finally(() => closeNousEventPool());
  }
});

/**
 * Guard inclusion. These run without a database: they prove this suite can only
 * reach PostgreSQL through the guarded harness.
 */
test('this suite is registered as a guarded PostgreSQL acceptance suite', async () => {
  const { POSTGRES_SUITES, classifySuite } = await import('../../../../../scripts/acceptance/run-acceptance.js');
  const name = 'architecture/src/lib/persistence/__tests__/host-control-executions.acceptance.test.ts';
  assert.ok(POSTGRES_SUITES.includes(name), 'host-control resolver acceptance must be a PostgreSQL suite');
  assert.equal(classifySuite(name), 'postgres');
});

test('the suite skips rather than falling back to any other database when run standalone', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const source = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  assert.doesNotMatch(source, /process\.env\.NOUS_DATABASE_URL/);
  assert.doesNotMatch(source, /process\.env\.NOUS_WORKER_DATABASE_URL/);
  assert.match(source, /const skip = databaseUrl \? false :/);
});
