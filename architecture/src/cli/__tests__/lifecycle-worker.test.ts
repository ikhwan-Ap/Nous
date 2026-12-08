import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  runLifecycleWorkerCli,
  runLifecycleWorkerOnce,
} from '../lifecycle-worker.js';
import {
  type WorkerCall,
  deps,
  evidenceDeps,
  milestoneQuarantineDeps,
} from './lifecycle-worker.fixtures.js';
test('cache janitor lane dispatches bounded project cleanup and surfaces truncation', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({ databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo', projectId: 'life-1', registeredProjectSlug: 'nous',
    lane: 'compiled_context_janitor', limit: 25 } as never, { ...deps(calls),
    projectCompiledContextJanitor: async (input: Record<string, unknown>) => {
      calls.push({ lane: 'compiled_context_janitor', input });
      return { ok: true, deleted: 2, legacyDeleted: 0, scanned: 20, retainedEntries: 18, truncated: true };
    },
  } as never);
  assert.ok(result.ok);
  assert.deepEqual(result.lanes, [{ lane: 'compiled_context_janitor', status: 'degraded', workUnits: 2, halted: true }]);
  assert.deepEqual(calls, [{ lane: 'compiled_context_janitor', input: {
    projectId: 'life-1', databaseUrl: 'postgres://isolated-test', limit: 25,
  } }]);
});

test('evidence lanes are dispatched with the identity split and a bounded limit', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-1',
    registeredProjectSlug: 'nous',
    lane: 'evidence_publication',
    limit: 25,
  }, deps(calls));

  assert.deepEqual(result, {
    ok: true,
    lanes: [{ lane: 'evidence_publication', status: 'ok', workUnits: 1 }],
  });
  assert.equal(calls.length, 1);
  // projectId keys the reservation rows; the REGISTERED slug derives the
  // contained on-disk destination. Collapsing them would let one project's
  // reservations resolve against another's directory.
  assert.deepEqual(calls[0], {
    lane: 'evidence_publication',
    input: {
      nousRoot: 'D:/repo',
      projectId: 'life-1',
      projectSlug: 'nous',
      limit: 25,
      databaseUrl: 'postgres://isolated-test',
    },
  });
  // The scheduled pass carries NO source bytes: it can finalize what is
  // already verified on disk, never invent bytes it did not publish.
  assert.equal('bodies' in calls[0].input, false);
});

test('evidence recovery lane surfaces quarantine as degraded, never as a clean pass', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-1',
    registeredProjectSlug: 'nous',
    lane: 'evidence_recovery',
    limit: 10,
  }, evidenceDeps(calls, { finalized: 2, quarantined: 1, deferred: 0, remaining: 0 }));

  const lane = result.lanes.find((entry) => entry.lane === 'evidence_recovery');
  assert.ok(lane);
  assert.equal(lane.quarantined, 1, 'quarantine must be reported, never silently dropped');
  assert.equal(lane.status, 'degraded', 'partial progress is degraded, not ok and not failed');
  assert.equal(lane.workUnits, 2);
  // Degraded keeps ok=true: the pass made correct, committed progress.
  assert.equal(result.ok, true);
});

test('an evidence pass that did not drain reports halted rather than looking idle', async () => {
  const backlog: WorkerCall[] = [];
  const bounded = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-1',
    registeredProjectSlug: 'nous',
    lane: 'evidence_recovery',
    limit: 10,
  }, evidenceDeps(backlog, { finalized: 0, quarantined: 0, deferred: 0, remaining: 7 }));
  assert.equal(bounded.lanes[0].halted, true, 'a bounded pass with a backlog has not drained');
  assert.equal(bounded.lanes[0].workUnits, 0);

  // Deferred work is equally invisible otherwise: zero finalized and zero
  // quarantined is indistinguishable from an idle lane without this.
  const deferred: WorkerCall[] = [];
  const waiting = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-1',
    registeredProjectSlug: 'nous',
    lane: 'evidence_recovery',
    limit: 10,
  }, evidenceDeps(deferred, { finalized: 0, quarantined: 0, deferred: 3, remaining: 0 }));
  assert.equal(waiting.lanes[0].halted, true, 'deferred work means the lane is waiting, not idle');

  // A genuinely drained pass is NOT halted.
  const drained: WorkerCall[] = [];
  const clean = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-1',
    registeredProjectSlug: 'nous',
    lane: 'evidence_recovery',
    limit: 10,
  }, evidenceDeps(drained, { finalized: 4, quarantined: 0, deferred: 0, remaining: 0 }));
  assert.equal(clean.lanes[0].halted, undefined);
  assert.equal(clean.lanes[0].status, 'ok');
});

test('evidence lanes refuse to run without both the lifecycle id and the registered slug', async () => {
  for (const lane of ['evidence_publication', 'evidence_recovery'] as const) {
    const missingSlug = await runLifecycleWorkerOnce({
      databaseUrl: 'postgres://isolated-test',
      nousRoot: 'D:/repo',
      projectId: 'life-1',
      lane,
      limit: 10,
    }, deps([]));
    assert.equal(missingSlug.ok, false, `${lane} must require the registered slug`);
    if (!missingSlug.ok) assert.equal(missingSlug.error, 'invalid_worker_input');

    const missingId = await runLifecycleWorkerOnce({
      databaseUrl: 'postgres://isolated-test',
      nousRoot: 'D:/repo',
      projectId: '',
      registeredProjectSlug: 'nous',
      lane,
      limit: 10,
    }, deps([]));
    assert.equal(missingId.ok, false, `${lane} must require the lifecycle project id`);

    const cli = await runLifecycleWorkerCli(['--lane', lane], {
      NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
      NOUS_ROOT: 'D:/repo',
      NOUS_PROJECT_SLUG: 'nous',
    }, deps([]));
    assert.equal(cli.exitCode, 1, `${lane} CLI must fail closed without NOUS_PROJECT_ID`);

    const ok = await runLifecycleWorkerCli(['--lane', lane], {
      NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
      NOUS_ROOT: 'D:/repo',
      NOUS_PROJECT_ID: 'life-1',
      NOUS_PROJECT_SLUG: 'nous',
    }, deps([]));
    assert.equal(ok.exitCode, 0, `${lane} CLI must accept a fully paired identity`);
  }
});

test('a failing evidence lane never leaks driver detail into the worker report', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-1',
    registeredProjectSlug: 'nous',
    lane: 'evidence_recovery',
    limit: 10,
  }, deps(calls, { evidence_recovery: 'password failed at secret-host' }));

  assert.equal(result.ok, false);
  assert.deepEqual(result.lanes, [{ lane: 'evidence_recovery', status: 'failed', workUnits: 0 }]);
  assert.equal(JSON.stringify(result).includes('secret-host'), false);
});

test('milestone lane surfaces quarantined count so poison events stay visible', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'nous',
    registeredProjectSlug: 'nous',
    lane: 'milestone',
    limit: 100,
  }, milestoneQuarantineDeps(calls, { eventsProcessed: 3, milestonesWritten: 2, quarantined: 1 }));

  const milestone = result.lanes.find((lane) => lane.lane === 'milestone');
  assert.ok(milestone);
  assert.equal(milestone.quarantined, 1, 'quarantine count must be reported, never silently dropped');
  // Partial progress is still real progress: the lane is degraded, not failed.
  assert.equal(milestone.status, 'degraded');
});

test('a FULLY quarantined milestone batch is never reported healthy', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'nous',
    registeredProjectSlug: 'nous',
    lane: 'milestone',
    limit: 100,
  }, milestoneQuarantineDeps(calls, { eventsProcessed: 2, milestonesWritten: 0, quarantined: 2 }));

  const milestone = result.lanes.find((lane) => lane.lane === 'milestone');
  assert.ok(milestone);
  assert.equal(milestone.quarantined, 2);
  assert.notEqual(milestone.status, 'ok', 'an all-poison batch must NOT look healthy');
  assert.equal(milestone.status, 'degraded');
  // Deliberate: `degraded` is NOT a run failure. Quarantine is a permanent
  // verdict and the cursor already advanced, so retrying reprocesses nothing â€”
  // exiting non-zero here would just crash-loop a supervisor over events that
  // can never succeed. The signal lives in the lane's status + count.
  assert.equal(result.ok, true, 'degraded must not be retried as a failure');
});

test('a clean milestone batch stays ok with no quarantine noise', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'nous',
    registeredProjectSlug: 'nous',
    lane: 'milestone',
    limit: 100,
  }, deps(calls));

  const milestone = result.lanes.find((lane) => lane.lane === 'milestone');
  assert.ok(milestone);
  assert.equal(milestone.status, 'ok');
  assert.equal(milestone.quarantined, undefined, 'no quarantine field when nothing was quarantined');
  assert.equal(result.ok, true, 'a clean run stays green');
});

test('lifecycle worker fails closed without database authority before invoking lanes', async () => {
  const calls: WorkerCall[] = [];
  assert.deepEqual(await runLifecycleWorkerOnce({
    databaseUrl: '',
    nousRoot: 'D:/repo',
    projectId: 'nous',
    lane: 'all',
    limit: 100,
  }, deps(calls)), {
    ok: false,
    error: 'no_database_url',
    lanes: [],
  });
  assert.deepEqual(calls, []);
});

test('lifecycle worker runs mature lanes once in deterministic order with bounded inputs', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'nous',
    registeredProjectSlug: 'nous',
    lane: 'all',
    limit: 999,
  }, deps(calls));

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.lanes.map((lane) => lane.lane), [
    'projection',
    'invalidation',
    'workspace_projection',
    'milestone',
    'retention',
    'payload_janitor',
    'compiled_context_janitor',
    'graphify_schedule',
    'graphify_publication',
    'orientation_projection',
    'main_resume',
    'evidence_publication',
    'evidence_recovery',
    'knowledge',
    'knowledge_publication',
    'knowledge_reconciliation',
  ]);
  assert.equal(result.lanes.every((lane) => lane.status === 'ok'), true);
  assert.equal(calls.length, 16);
  assert.deepEqual(calls.slice(0, 6), [
    {
      lane: 'projection',
      input: { databaseUrl: 'postgres://isolated-test', limit: 500 },
    },
    {
      lane: 'invalidation',
      input: {
        projectId: 'nous', databaseUrl: 'postgres://isolated-test', limit: 500,
      },
    },
    {
      lane: 'workspace_projection',
      input: {
        nousRoot: 'D:/repo', databaseUrl: 'postgres://isolated-test', limit: 500,
      },
    },
    {
      lane: 'milestone',
      input: {
        projectId: 'nous', databaseUrl: 'postgres://isolated-test', limit: 500,
      },
    },
    {
      lane: 'retention',
      input: {
        projectId: 'nous', databaseUrl: 'postgres://isolated-test', limit: 500,
      },
    },
    {
      lane: 'payload_janitor',
      input: {
        projectId: 'nous',
        nousRoot: 'D:/repo',
        databaseUrl: 'postgres://isolated-test',
        limit: 500,
      },
    },
  ]);
  const gCall = calls[7];
  assert.equal(gCall.lane, 'graphify_schedule');
  assert.equal(gCall.input.lifecycleProjectId, 'nous');
  assert.equal(gCall.input.registeredProjectSlug, 'nous');
  assert.equal(gCall.input.nousRoot, 'D:/repo');
  assert.equal(gCall.input.databaseUrl, 'postgres://isolated-test');
  assert.equal(gCall.input.limit, 500);
  assert.equal(typeof gCall.input.sourceRoot, 'string');
});

test('lifecycle worker dispatches main_resume directly and includes it in all', async () => {
  const directCalls: WorkerCall[] = [];
  const direct = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-1',
    registeredProjectSlug: 'nous',
    lane: 'main_resume',
    limit: 25,
  }, deps(directCalls));
  assert.deepEqual(direct, {
    ok: true,
    lanes: [{ lane: 'main_resume', status: 'ok', workUnits: 1 }],
  });
  assert.equal(directCalls.length, 1);
  assert.equal(directCalls[0].lane, 'main_resume');
  assert.equal(directCalls[0].input.projectId, 'life-1');
  assert.equal(directCalls[0].input.registeredProjectSlug, 'nous');
  assert.equal(directCalls[0].input.databaseUrl, 'postgres://isolated-test');

  const allCalls: WorkerCall[] = [];
  const all = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-1',
    registeredProjectSlug: 'nous',
    lane: 'all',
    limit: 25,
  }, deps(allCalls));
  assert.equal(all.ok, true);
  assert.deepEqual(allCalls.map((call) => call.lane), [
    'projection',
    'invalidation',
    'workspace_projection',
    'milestone',
    'retention',
    'payload_janitor',
    'compiled_context_janitor',
    'graphify_schedule',
    'graphify_publication',
    'orientation_projection',
    'main_resume',
    'evidence_publication',
    'evidence_recovery',
    'knowledge',
    'knowledge_publication',
    'knowledge_reconciliation',
  ]);
});

test('lifecycle worker CLI accepts --lane orientation_projection only with lifecycle id and registered slug', async () => {
  const calls: WorkerCall[] = [];
  const success = await runLifecycleWorkerCli(['--lane', 'orientation_projection'], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
    NOUS_ROOT: 'D:/repo',
    NOUS_PROJECT_ID: 'life-1',
    NOUS_PROJECT_SLUG: 'nous',
  }, deps(calls));
  assert.equal(success.exitCode, 0);
  assert.equal(calls[0]?.lane, 'orientation_projection');

  const missingId = await runLifecycleWorkerCli(['--lane', 'orientation_projection'], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
    NOUS_ROOT: 'D:/repo',
    NOUS_PROJECT_SLUG: 'nous',
  }, deps([]));
  assert.equal(missingId.exitCode, 1);
});

test('lifecycle worker dispatches knowledge with the REGISTERED SLUG, not the lifecycle id', async () => {
  const directCalls: WorkerCall[] = [];
  const direct = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    // The lifecycle projectId is a TEXT key (slug-like), NOT a projects.id UUID.
    projectId: 'life-1',
    registeredProjectSlug: 'nous',
    lane: 'knowledge',
    limit: 25,
  }, deps(directCalls));
  assert.deepEqual(direct, {
    ok: true,
    lanes: [{ lane: 'knowledge', status: 'ok', workUnits: 1 }],
  });
  // knowledge_jobs.project_id is a UUID FK to projects(id). The lane therefore
  // receives the REGISTERED SLUG and resolves it to that UUID itself; handing
  // it the TEXT lifecycle id would make `--lane all` fail on every real run.
  assert.deepEqual(directCalls[0], {
    lane: 'knowledge',
    input: {
      databaseUrl: 'postgres://isolated-test',
      registeredProjectSlug: 'nous',
      limit: 25,
    },
  });

  const missingSlug = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-1',
    lane: 'knowledge',
    limit: 25,
  }, deps([]));
  assert.deepEqual(missingSlug, { ok: false, error: 'invalid_worker_input', lanes: [] });
});

test('knowledge lane runs inside --lane all driven by realistic slug env', async () => {
  // The regression this pins: a real `--lane all` invocation supplies a TEXT
  // NOUS_PROJECT_ID and a registered slug. If the knowledge lane consumed the
  // former as a UUID it would fail the whole run.
  const calls: WorkerCall[] = [];
  const cli = await runLifecycleWorkerCli(['--lane', 'all'], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
    NOUS_ROOT: 'D:/repo',
    NOUS_PROJECT_ID: 'nous',
    NOUS_PROJECT_SLUG: 'nous',
  }, deps(calls));
  assert.equal(cli.exitCode, 0, `all-lane run must succeed: ${cli.stdout}${cli.stderr}`);
  const parsed = JSON.parse(cli.stdout) as { ok: boolean; lanes: { lane: string; status: string }[] };
  assert.equal(parsed.ok, true);
  const knowledge = parsed.lanes.find((lane) => lane.lane === 'knowledge');
  assert.ok(knowledge, 'the knowledge lane must participate in --lane all');
  assert.equal(knowledge.status, 'ok');
  const knowledgeCall = calls.find((call) => call.lane === 'knowledge');
  assert.ok(knowledgeCall);
  assert.equal(knowledgeCall.input.registeredProjectSlug, 'nous');
  // The TEXT lifecycle id must never be smuggled in as the project scope.
  assert.equal('projectId' in knowledgeCall.input, false);
});

test('knowledge_reconciliation lane dispatches with the REGISTERED SLUG', async () => {
  // K3: recompute durable freshness from already-committed dependency state.
  // Scoped by the registered slug for the same reason the K1 lane is: the
  // knowledge tables key by the projects.id UUID, which the lane resolves itself.
  const calls: WorkerCall[] = [];
  const direct = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-1',
    registeredProjectSlug: 'nous',
    lane: 'knowledge_reconciliation',
    limit: 25,
  }, deps(calls));
  assert.deepEqual(direct, {
    ok: true,
    lanes: [{ lane: 'knowledge_reconciliation', status: 'ok', workUnits: 1 }],
  });
  assert.deepEqual(calls[0], {
    lane: 'knowledge_reconciliation',
    input: {
      databaseUrl: 'postgres://isolated-test',
      registeredProjectSlug: 'nous',
      limit: 25,
    },
  });

  const missingSlug = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-1',
    lane: 'knowledge_reconciliation',
    limit: 25,
  }, deps([]));
  assert.deepEqual(missingSlug, { ok: false, error: 'invalid_worker_input', lanes: [] });
});

test('knowledge_reconciliation participates in --lane all and reports degraded truthfully', async () => {
  const calls: WorkerCall[] = [];
  const cli = await runLifecycleWorkerCli(['--lane', 'all'], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
    NOUS_ROOT: 'D:/repo',
    NOUS_PROJECT_ID: 'nous',
    NOUS_PROJECT_SLUG: 'nous',
  }, deps(calls));
  assert.equal(cli.exitCode, 0, `all-lane run must succeed: ${cli.stdout}${cli.stderr}`);
  const parsed = JSON.parse(cli.stdout) as { ok: boolean; lanes: { lane: string; status: string }[] };
  const lane = parsed.lanes.find((item) => item.lane === 'knowledge_reconciliation');
  assert.ok(lane, 'the reconciliation lane must participate in --lane all');
  assert.equal(lane.status, 'ok');
  const call = calls.find((item) => item.lane === 'knowledge_reconciliation');
  assert.ok(call);
  assert.equal(call.input.registeredProjectSlug, 'nous');
  // The TEXT lifecycle id must never be smuggled in as the project scope.
  assert.equal('projectId' in call.input, false);
});

test('knowledge lane reports a quarantined batch as degraded, not clean', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-1',
    registeredProjectSlug: 'nous',
    lane: 'knowledge',
    limit: 25,
  }, {
    ...deps(calls),
    projectKnowledge: async () => ({ ok: true, status: 'degraded', workUnits: 0, quarantined: 3 }),
  });
  // ok stays true: the pass committed correct progress and must not be retried.
  assert.deepEqual(result, {
    ok: true,
    lanes: [{ lane: 'knowledge', status: 'degraded', workUnits: 0, quarantined: 3 }],
  });
});

test('knowledge lane failure does not leak a driver error into the result', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-1',
    registeredProjectSlug: 'nous',
    lane: 'knowledge',
    limit: 25,
  }, {
    ...deps(calls),
    projectKnowledge: async () => ({ ok: false, error: 'knowledge_enqueue_failed' }),
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.lanes, [{ lane: 'knowledge', status: 'failed', workUnits: 0 }]);
  assert.equal(JSON.stringify(result).includes('postgres://'), false);
});

test('lifecycle worker dispatches orientation_projection directly and includes it in all', async () => {
  const directCalls: WorkerCall[] = [];
  const direct = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-1',
    registeredProjectSlug: 'nous',
    lane: 'orientation_projection',
    limit: 25,
  }, deps(directCalls));
  assert.deepEqual(direct, {
    ok: true,
    lanes: [{ lane: 'orientation_projection', status: 'ok', workUnits: 1 }],
  });
  assert.equal(directCalls.length, 1);
  assert.equal(directCalls[0].lane, 'orientation_projection');
  assert.equal(directCalls[0].input.projectId, 'life-1');
  assert.equal(directCalls[0].input.registeredProjectSlug, 'nous');
  assert.equal(directCalls[0].input.databaseUrl, 'postgres://isolated-test');
});

test('lifecycle worker CLI accepts --lane main_resume only with lifecycle id and registered slug', async () => {
  const calls: WorkerCall[] = [];
  const success = await runLifecycleWorkerCli(['--lane', 'main_resume'], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
    NOUS_ROOT: 'D:/repo',
    NOUS_PROJECT_ID: 'life-1',
    NOUS_PROJECT_SLUG: 'nous',
  }, deps(calls));
  assert.equal(success.exitCode, 0);
  assert.equal(calls[0]?.lane, 'main_resume');

  const missingId = await runLifecycleWorkerCli(['--lane', 'main_resume'], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
    NOUS_ROOT: 'D:/repo',
    NOUS_PROJECT_SLUG: 'nous',
  }, deps([]));
  assert.equal(missingId.exitCode, 1);
});

test('lifecycle worker reports partial workspace projection repair as lane failure', async () => {
  const calls: WorkerCall[] = [];
  const workerDeps = deps(calls);
  workerDeps.repairWorkspace = async (input) => {
    calls.push({ lane: 'workspace_projection', input });
    return { ok: true, inspected: 2, repaired: 1, failed: 1 };
  };

  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'nous',
    lane: 'workspace_projection',
    limit: 100,
  }, workerDeps);

  assert.deepEqual(result, {
    ok: false,
    error: 'lifecycle_worker_failed',
    lanes: [{
      lane: 'workspace_projection',
      status: 'failed',
      workUnits: 1,
    }],
  });
});

test('lifecycle worker continues independent lanes but returns stable failure details', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'nous',
    registeredProjectSlug: 'nous',
    lane: 'all',
    limit: 100,
  }, deps(calls, { invalidation: 'password failed at secret-host' }));

  assert.equal(result.ok, false);
  assert.deepEqual(result.lanes.map((lane) => [lane.lane, lane.status]), [
    ['projection', 'ok'],
    ['invalidation', 'failed'],
    ['workspace_projection', 'ok'],
    ['milestone', 'ok'],
    ['retention', 'ok'],
    ['payload_janitor', 'ok'],
    ['compiled_context_janitor', 'ok'],
    ['graphify_schedule', 'ok'],
    ['graphify_publication', 'ok'],
    ['orientation_projection', 'ok'],
    ['main_resume', 'ok'],
    ['evidence_publication', 'ok'],
    ['evidence_recovery', 'ok'],
    ['knowledge', 'ok'],
    ['knowledge_publication', 'ok'],
    ['knowledge_reconciliation', 'ok'],
  ]);
  assert.equal(calls.length, 16);
  assert.equal(JSON.stringify(result).includes('secret-host'), false);
  assert.equal(result.error, 'lifecycle_worker_failed');
});

test('lifecycle worker runs milestone lane in deterministic order with bounded inputs', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'nous',
    registeredProjectSlug: 'nous',
    lane: 'all',
    limit: 999,
  }, deps(calls));

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.lanes.map((lane) => lane.lane), [
    'projection',
    'invalidation',
    'workspace_projection',
    'milestone',
    'retention',
    'payload_janitor',
    'compiled_context_janitor',
    'graphify_schedule',
    'graphify_publication',
    'orientation_projection',
    'main_resume',
    'evidence_publication',
    'evidence_recovery',
    'knowledge',
    'knowledge_publication',
    'knowledge_reconciliation',
  ]);
  assert.equal(result.lanes.every((lane) => lane.status === 'ok'), true);
  assert.deepEqual(calls[3], {
    lane: 'milestone',
    input: { projectId: 'nous', databaseUrl: 'postgres://isolated-test', limit: 500 },
  });
  assert.deepEqual(calls[4], {
    lane: 'retention',
    input: { projectId: 'nous', databaseUrl: 'postgres://isolated-test', limit: 500 },
  });
});

test('lifecycle worker dispatches retention lane alone with scanned work units', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'nous',
    lane: 'retention',
    limit: 25,
  }, deps(calls));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.lanes, [{ lane: 'retention', status: 'ok', workUnits: 2 }]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].input, {
    projectId: 'nous',
    databaseUrl: 'postgres://isolated-test',
    limit: 25,
  });
});

test('lifecycle worker reports retention lane failure without leaking error detail', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'nous',
    lane: 'retention',
    limit: 100,
  }, deps(calls, { retention: 'password failed at secret-host' }));
  assert.deepEqual(result, {
    ok: false,
    error: 'lifecycle_worker_failed',
    lanes: [{ lane: 'retention', status: 'failed', workUnits: 0 }],
  });
  assert.equal(JSON.stringify(result).includes('secret-host'), false);
});

test('lifecycle worker dispatches milestone lane alone with correct work units', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'nous',
    lane: 'milestone',
    limit: 10,
  }, deps(calls));

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.lanes, [{ lane: 'milestone', status: 'ok', workUnits: 1 }]);
  // length check, not deepEqual: strict deepEqual's assertion signature would
  // narrow `calls` to never[] (same TS-narrowing hazard as above).
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].input, {
    projectId: 'nous',
    databaseUrl: 'postgres://isolated-test',
    limit: 10,
  });
});

test('lifecycle worker reports milestone lane failure without leaking error detail', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'nous',
    lane: 'milestone',
    limit: 100,
  }, deps(calls, { milestone: 'password failed at secret-host' }));

  assert.deepEqual(result, {
    ok: false,
    error: 'lifecycle_worker_failed',
    lanes: [{ lane: 'milestone', status: 'failed', workUnits: 0 }],
  });
  assert.equal(JSON.stringify(result).includes('secret-host'), false);
});

test('lifecycle worker CLI accepts --lane milestone explicitly', async () => {
  const calls: WorkerCall[] = [];
  const output = await runLifecycleWorkerCli(['--lane', 'milestone'], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
    NOUS_ROOT: 'D:/repo',
    NOUS_PROJECT_SLUG: 'nous',
  }, deps(calls));
  assert.equal(output.exitCode, 0);
  assert.equal(output.stderr, '');
  const parsed = JSON.parse(output.stdout) as Record<string, unknown>;
  assert.equal(parsed.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].lane, 'milestone');
});
test('MCP startup no longer runs artifact retention fire-and-forget', () => {
  const source = readFileSync(
    new URL('../../mcp-server.ts', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(source, /batchExpireArtifacts/);
});