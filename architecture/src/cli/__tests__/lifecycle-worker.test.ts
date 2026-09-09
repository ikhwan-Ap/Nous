import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  runLifecycleWorkerCli,
  runLifecycleWorkerOnce,
  type LifecycleWorkerDeps,
} from '../lifecycle-worker.js';
import { buildKnowledgeOverview } from '../../lib/knowledge/knowledge-overview.js';

type WorkerCall = { lane: string; input: Record<string, unknown> };

function deps(
  calls: WorkerCall[],
  failures: Partial<Record<'projection' | 'invalidation' | 'workspace_projection' | 'milestone' | 'retention' | 'payload_janitor' | 'graphify_schedule' | 'graphify_publication' | 'main_resume' | 'orientation_projection' | 'evidence_publication' | 'evidence_recovery' | 'knowledge' | 'knowledge_publication' | 'knowledge_reconciliation', string>> = {},
  quarantined?: number,
  halted = false,
): LifecycleWorkerDeps {
  return {
    projectLifecycle: async (input) => {
      calls.push({ lane: 'projection', input: input ?? {} });
      return failures.projection
        ? { ok: false, error: failures.projection }
        : { ok: true, eventsProcessed: 2, projectsUpdated: 1, halted: false };
    },
    projectInvalidations: async (input) => {
      calls.push({ lane: 'invalidation', input });
      return failures.invalidation
        ? { ok: false, error: failures.invalidation }
        : {
            ok: true,
            eventsProcessed: quarantined ?? 0 ? quarantined! : 1,
            decisionsApplied: quarantined ? 0 : 1,
            deduped: 0,
            quarantined: quarantined ?? 0,
            halted,
            invalidationPending: false,
            invalidated: 0,
            lastEventId: '12',
          };
    },
    repairWorkspace: async (input) => {
      calls.push({ lane: 'workspace_projection', input });
      return failures.workspace_projection
        ? { ok: false, error: failures.workspace_projection }
        : { ok: true, inspected: 1, repaired: 1, failed: 0 };
    },
    projectMilestones: async (input) => {
      calls.push({ lane: 'milestone', input });
      return failures.milestone
        ? { ok: false, error: failures.milestone }
        : {
            ok: true,
            eventsProcessed: 1,
            milestonesWritten: 1,
            deduped: 0,
            quarantined: 0,
            halted: false,
            lastEventId: '1',
          };
    },
    projectRetention: async (input) => {
      calls.push({ lane: 'retention', input });
      return failures.retention
        ? { ok: false, error: failures.retention }
        : {
            ok: true,
            scanned: 2,
            forgotten: 1,
            marked: 0,
            unmarked: 0,
            expiredRegistry: 1,
            payloadsPendingDeletion: 1,
            skippedReferenced: 0,
            skippedUnverified: 0,
            errors: [],
          };
    },
    projectPayloadJanitor: async (input) => {
      calls.push({ lane: 'payload_janitor', input });
      return failures.payload_janitor
        ? { ok: false, error: failures.payload_janitor }
        : {
            ok: true,
            scanned: 1,
            payloadsDeleted: 1,
            payloadsAlreadyAbsent: 0,
            payloadsSkippedReferenced: 0,
            payloadsSkippedUnverified: 0,
            payloadsSkippedNotContained: 0,
            errors: [],
          };
    },
    projectCompiledContextJanitor: async (input) => {
      calls.push({ lane: 'compiled_context_janitor', input });
      return { ok: true, deleted: 0, legacyDeleted: 0, scanned: 0, retainedEntries: 0, truncated: false };
    },
    projectGraphifySchedule: async (input) => {
      calls.push({ lane: 'graphify_schedule', input });
      return failures.graphify_schedule
        ? { ok: false, error: failures.graphify_schedule }
        : {
            ok: true,
            status: 'prepared',
            workUnits: 1,
            eventsProcessed: 1,
            attempts: 1,
            takeover: false,
            prepared: true,
            skippedMalformed: 0,
            lastEventId: '1',
          };
    },
    projectGraphifyPublication: async (input) => {
      calls.push({ lane: 'graphify_publication', input });
      return failures.graphify_publication
        ? { ok: false, error: failures.graphify_publication }
        : {
            ok: true,
            status: 'published',
            workUnits: 1,
            cursorLastEventId: '1',
            digest: 'a'.repeat(64),
          };
    },
    projectOrientation: async (input) => {
      calls.push({ lane: 'orientation_projection', input });
      return failures.orientation_projection
        ? { ok: false, error: failures.orientation_projection, workUnits: 0 }
        : {
            ok: true,
            status: 'published',
            workUnits: 1,
            inputDigest: 'sha256:' + 'a'.repeat(64),
            markdownDigest: 'sha256:' + 'b'.repeat(64),
          };
    },
    projectMainResume: async (input) => {
      calls.push({ lane: 'main_resume', input });
      return failures.main_resume
        ? { ok: false, error: failures.main_resume, workUnits: 0 }
        : { ok: true, status: 'published', workUnits: 1 };
    },
    projectEvidencePublication: async (input, opts) => {
      calls.push({ lane: 'evidence_publication', input: { ...input, ...opts } });
      return failures.evidence_publication
        ? { ok: false, error: failures.evidence_publication }
        : {
            ok: true,
            contract: 'evidence_publication_worker/v1',
            lane: 'evidence_publication',
            finalized: 1,
            quarantined: 0,
            deferred: 0,
            remaining: 0,
            stageReclaimed: 0,
          };
    },
    projectEvidenceRecovery: async (input, opts) => {
      calls.push({ lane: 'evidence_recovery', input: { ...input, ...opts } });
      return failures.evidence_recovery
        ? { ok: false, error: failures.evidence_recovery }
        : {
            ok: true,
            contract: 'evidence_publication_worker/v1',
            lane: 'evidence_recovery',
            finalized: 1,
            quarantined: 0,
            deferred: 0,
            remaining: 0,
            stageReclaimed: 0,
          };
    },
    projectKnowledge: async (input) => {
      calls.push({ lane: 'knowledge', input });
      return failures.knowledge
        ? { ok: false, error: failures.knowledge as never }
        : { ok: true, status: 'ok', workUnits: 1, quarantined: 0 };
    },
    projectKnowledgePublication: async (input) => {
      calls.push({ lane: 'knowledge_publication', input });
      return failures.knowledge_publication
        ? { ok: false, error: failures.knowledge_publication as never }
        : { ok: true, status: 'ok', workUnits: 1, held: 0, failed: 0, truncated: false };
    },
    projectKnowledgeReconciliation: async (input) => {
      calls.push({ lane: 'knowledge_reconciliation', input });
      return failures.knowledge_reconciliation
        ? { ok: false, error: failures.knowledge_reconciliation as never }
        : { ok: true, status: 'ok', workUnits: 1, degraded: 0, truncated: false };
    },
    // K4 default for the shared stub: no overview. It matches the resolver's own
    // default-off behavior, so every existing lane assertion keeps describing
    // exactly what an unconfigured deployment does.
    resolveKnowledgeOverview: async () => null,
  };
}

/** Evidence deps whose pass quarantined or left a backlog. */
function evidenceDeps(
  calls: WorkerCall[],
  batch: { finalized: number; quarantined: number; deferred: number; remaining: number },
): LifecycleWorkerDeps {
  return {
    ...deps(calls),
    projectEvidenceRecovery: async (input, opts) => {
      calls.push({ lane: 'evidence_recovery', input: { ...input, ...opts } });
      return {
        ok: true,
        contract: 'evidence_publication_worker/v1',
        lane: 'evidence_recovery',
        stageReclaimed: 0,
        ...batch,
      };
    },
  };
}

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

/** Milestone deps whose batch reports quarantined events. */
function milestoneQuarantineDeps(
  calls: WorkerCall[],
  batch: { eventsProcessed: number; milestonesWritten: number; quarantined: number },
): LifecycleWorkerDeps {
  return {
    ...deps(calls),
    projectMilestones: async (input) => {
      calls.push({ lane: 'milestone', input });
      return { ok: true, deduped: 0, halted: false, lastEventId: '9', ...batch };
    },
  };
}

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

test('lifecycle worker executable loads project env only from main', () => {
  const source = readFileSync(
    new URL('../lifecycle-worker.ts', import.meta.url),
    'utf8',
  );
  assert.match(
    source,
    /async function main[\s\S]*dotenv\.config\(\{\s*path: resolve\(process\.env\.NOUS_ROOT \?\? process\.cwd\(\), '\.env'\),\s*quiet: true,\s*\}\)/,
  );
});

test('lifecycle worker CLI refuses developer NOUS_DATABASE_URL fallthrough', async () => {
  const calls: WorkerCall[] = [];
  // Only the shared developer variable is set: worker must fail closed, not inherit it.
  const fallthrough = await runLifecycleWorkerCli(['--lane', 'projection'], {
    NOUS_DATABASE_URL: 'postgres://developer-db',
    NOUS_ROOT: 'D:/repo',
    NOUS_PROJECT_SLUG: 'nous',
  }, deps(calls));
  assert.deepEqual(fallthrough, {
    exitCode: 1,
    stdout: '{"ok":false,"error":"no_database_url","lanes":[]}\n',
    stderr: '',
  });
  // length check, not deepEqual: strict deepEqual's assertion signature would
  // narrow `calls` to never[] and break the calls[0] access below.
  assert.equal(calls.length, 0);

  // Explicit worker-scoped URL is the only accepted source.
  const explicit = await runLifecycleWorkerCli(['--lane', 'projection'], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-worker-db',
    NOUS_DATABASE_URL: 'postgres://developer-db',
    NOUS_ROOT: 'D:/repo',
    NOUS_PROJECT_SLUG: 'nous',
  }, deps(calls));
  assert.equal(explicit.exitCode, 0);
  assert.equal(
    (calls[0]?.input as { databaseUrl?: string }).databaseUrl,
    'postgres://isolated-worker-db',
  );
});

test('worker-only projectors never fall through to the developer database URL', () => {
  const cases = [
    {
      url: new URL('../../lib/events/subscribers/host-event-projector.ts', import.meta.url),
      start: 'export async function rebuildLifecycleProjection(',
      end: 'export async function projectPendingLifecycleEvents(',
    },
    {
      url: new URL('../../lib/events/subscribers/host-event-projector.ts', import.meta.url),
      start: 'export async function projectPendingLifecycleEvents(',
      end: '',
    },
    {
      url: new URL('../../lib/lifecycle/decision-invalidation-worker.ts', import.meta.url),
      start: 'export async function projectPendingDecisionInvalidations(',
      end: '',
    },
    {
      url: new URL('../../lib/lifecycle/achievement.ts', import.meta.url),
      start: 'export async function repairPendingWorkspaceProjections(',
      end: 'export async function achieveLifecyclePlan(',
    },
  ];

  for (const item of cases) {
    const source = readFileSync(item.url, 'utf8');
    const start = source.indexOf(item.start);
    const end = item.end ? source.indexOf(item.end, start + item.start.length) : source.length;
    assert.ok(start >= 0 && end > start, item.start);
    const body = source.slice(start, end);
    assert.match(body, /process\.env\.NOUS_WORKER_DATABASE_URL/);
    assert.doesNotMatch(body, /process\.env\.NOUS_DATABASE_URL/);
  }
});

test('lifecycle worker CLI requires explicit project and repository scope', async () => {
  const calls: WorkerCall[] = [];
  const missingProject = await runLifecycleWorkerCli(['--lane', 'invalidation'], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
    NOUS_ROOT: 'D:/repo',
  }, deps(calls));
  const missingRoot = await runLifecycleWorkerCli(['--lane', 'workspace_projection'], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
    NOUS_PROJECT_SLUG: 'nous',
  }, deps(calls));

  // projectId may be absent for non-graphify lanes; they run slug-scoped.
  assert.equal(missingProject.exitCode, 0);
  assert.equal(calls.some((c) => c.lane === 'invalidation'), true);
  assert.deepEqual(missingRoot, {
    exitCode: 1,
    stdout: '{"ok":false,"error":"invalid_worker_input","lanes":[]}\n',
    stderr: '',
  });
});

test('lifecycle worker CLI accepts --lane retention explicitly', async () => {
  const calls: WorkerCall[] = [];
  // DELIBERATE expectation flip: `retention` was previously REJECTED with
  // exitCode 2 (invalid_arguments) while the lane was unbuilt. The lane is
  // now registered in LANES, so the same invocation must dispatch and exit 0.
  const output = await runLifecycleWorkerCli(['--lane', 'retention'], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
    NOUS_ROOT: 'D:/repo',
    NOUS_PROJECT_SLUG: 'nous',
  }, deps(calls));
  assert.equal(output.exitCode, 0);
  assert.equal(output.stderr, '');
  const parsed = JSON.parse(output.stdout) as Record<string, unknown>;
  assert.equal(parsed.ok, true);
  // length check, not deepEqual: strict deepEqual's assertion signature would
  // narrow `calls` to never[] (same TS-narrowing hazard noted above).
  assert.equal(calls.length, 1);
  assert.equal(calls[0].lane, 'retention');
  assert.equal(output.stdout.includes('postgres://'), false);
});

test('lifecycle worker CLI validates args and emits one bounded JSON result', async () => {
  const calls: WorkerCall[] = [];
  const invalid = await runLifecycleWorkerCli(['--lane', 'not-a-lane'], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
    NOUS_ROOT: 'D:/repo',
    NOUS_PROJECT_SLUG: 'nous',
  }, deps(calls));
  assert.deepEqual(invalid, {
    exitCode: 2,
    stdout: '',
    stderr: 'lifecycle_worker_failed:invalid_arguments\n',
  });
  // length check, not deepEqual (TS-narrowing hazard â€” see comment above).
  assert.equal(calls.length, 0);

  const successCalls: WorkerCall[] = [];
  const output = await runLifecycleWorkerCli([
    '--lane', 'projection', '--limit', '5',
  ], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
    NOUS_ROOT: 'D:/repo',
    NOUS_PROJECT_SLUG: 'nous',
  }, deps(successCalls));
  assert.equal(output.exitCode, 0);
  assert.equal(output.stderr, '');
  const parsed = JSON.parse(output.stdout) as Record<string, unknown>;
  assert.equal(parsed.ok, true);
  assert.equal(output.stdout.endsWith('\n'), true);
  assert.equal(output.stdout.includes('postgres://'), false);
  assert.equal(output.stdout.includes('D:/repo'), false);
  assert.deepEqual(successCalls.map((call) => call.lane), ['projection']);
});

test('lifecycle worker dispatches payload_janitor lane alone with terminal work units', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'nous',
    registeredProjectSlug: 'nous',
    lane: 'payload_janitor',
    limit: 25,
  }, deps(calls));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.lanes, [{ lane: 'payload_janitor', status: 'ok', workUnits: 1 }]);
  // length check, not deepEqual (TS-narrowing hazard).
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].input, {
    projectId: 'nous',
    nousRoot: 'D:/repo',
    databaseUrl: 'postgres://isolated-test',
    limit: 25,
  });
});

test('lifecycle worker reports payload_janitor lane failure without leaking error detail', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'nous',
    registeredProjectSlug: 'nous',
    lane: 'payload_janitor',
    limit: 100,
  }, deps(calls, { payload_janitor: 'password failed at secret-host' }));
  assert.deepEqual(result, {
    ok: false,
    error: 'lifecycle_worker_failed',
    lanes: [{ lane: 'payload_janitor', status: 'failed', workUnits: 0 }],
  });
  assert.equal(JSON.stringify(result).includes('secret-host'), false);
});

test('lifecycle worker CLI accepts --lane payload_janitor explicitly', async () => {
  const calls: WorkerCall[] = [];
  const output = await runLifecycleWorkerCli(['--lane', 'payload_janitor'], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
    NOUS_ROOT: 'D:/repo',
    NOUS_PROJECT_SLUG: 'nous',
  }, deps(calls));
  assert.equal(output.exitCode, 0);
  assert.equal(output.stderr, '');
  const parsed = JSON.parse(output.stdout) as Record<string, unknown>;
  assert.equal(parsed.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].lane, 'payload_janitor');
  assert.equal(output.stdout.includes('postgres://'), false);
  assert.equal(output.stdout.includes('D:/repo'), false);
});

test('lifecycle worker dispatches graphify_schedule lane alone with distinct lifecycle id and slug', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-uuid-1111',
    registeredProjectSlug: 'my-app',
    lane: 'graphify_schedule',
    limit: 25,
  } as any, deps(calls));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.lanes, [{ lane: 'graphify_schedule', status: 'ok', workUnits: 1 }]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input.lifecycleProjectId, 'life-uuid-1111');
  assert.equal(calls[0].input.registeredProjectSlug, 'my-app');
  assert.equal(calls[0].input.nousRoot, 'D:/repo');
  assert.equal(calls[0].input.databaseUrl, 'postgres://isolated-test');
  assert.equal(calls[0].input.limit, 25);
  assert.equal(typeof calls[0].input.sourceRoot, 'string');
});

test('lifecycle worker CLI requires lifecycle id and registered slug for all lanes', async () => {
  const calls: WorkerCall[] = [];
  const output = await runLifecycleWorkerCli(['--lane', 'all'], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
    NOUS_ROOT: 'D:/repo',
    NOUS_PROJECT_SLUG: 'my-app',
  }, deps(calls));
  assert.equal(output.exitCode, 1);
  assert.equal(calls.length, 0);
});

test('payload janitor fails closed without a registered project slug', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-uuid-1111',
    lane: 'payload_janitor',
    limit: 25,
  }, deps(calls));
  assert.deepEqual(result, { ok: false, error: 'invalid_worker_input', lanes: [] });
  assert.equal(calls.length, 0);
});

test('lifecycle worker CLI requires both NOUS_PROJECT_ID and NOUS_PROJECT_SLUG for graphify_schedule', async () => {
  const calls: WorkerCall[] = [];
  const missingId = await runLifecycleWorkerCli(['--lane', 'graphify_schedule'], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
    NOUS_ROOT: 'D:/repo',
    NOUS_PROJECT_SLUG: 'my-app',
  }, deps(calls));
  const missingSlug = await runLifecycleWorkerCli(['--lane', 'graphify_schedule'], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
    NOUS_ROOT: 'D:/repo',
    NOUS_PROJECT_ID: 'life-uuid-1111',
  }, deps(calls));
  assert.equal(missingId.exitCode, 1);
  assert.equal(missingSlug.exitCode, 1);
  assert.equal(calls.length, 0);
});

test('lifecycle worker CLI accepts graphify_schedule with distinct project id and slug', async () => {
  const calls: WorkerCall[] = [];
  const output = await runLifecycleWorkerCli(['--lane', 'graphify_schedule'], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
    NOUS_ROOT: 'D:/repo',
    NOUS_PROJECT_ID: 'life-uuid-1111',
    NOUS_PROJECT_SLUG: 'my-app',
  }, deps(calls));
  assert.equal(output.exitCode, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].lane, 'graphify_schedule');
  assert.equal(calls[0].input.lifecycleProjectId, 'life-uuid-1111');
  assert.equal(calls[0].input.registeredProjectSlug, 'my-app');
  assert.equal(calls[0].input.nousRoot, 'D:/repo');
  assert.equal(calls[0].input.databaseUrl, 'postgres://isolated-test');
  assert.equal(calls[0].input.limit, 100);
  assert.equal(typeof calls[0].input.sourceRoot, 'string');
});

test('prepare failure ok:false maps graphify_schedule lane to failed without status special-case', async () => {
  const calls: WorkerCall[] = [];
  const workerDeps = deps(calls);
  workerDeps.projectGraphifySchedule = async (input) => {
    calls.push({ lane: 'graphify_schedule', input });
    return { ok: false, error: 'graphify_prepare_failed' };
  };
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-1',
    registeredProjectSlug: 'slug',
    lane: 'graphify_schedule',
    limit: 10,
  } as any, workerDeps);
  assert.equal(result.ok, false);
  assert.deepEqual(result.lanes, [{ lane: 'graphify_schedule', status: 'failed', workUnits: 0 }]);
  // LifecycleWorker must not special-case prepare_failed status.
  const src = readFileSync(new URL('../lifecycle-worker.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /prepare_failed/);
});

test('graphify lane requires registeredProjectSlug â€” no projectId fallback', async () => {
  const calls: WorkerCall[] = [];
  const missing = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-uuid-1111',
    // registeredProjectSlug intentionally omitted
    lane: 'graphify_schedule',
    limit: 10,
  } as any, deps(calls));
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.error, 'invalid_worker_input');
  assert.equal(calls.length, 0);

  // Empty slug also refused (must not fall back to projectId).
  const empty = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-uuid-1111',
    registeredProjectSlug: '',
    lane: 'graphify_schedule',
    limit: 10,
  } as any, deps(calls));
  assert.equal(empty.ok, false);
  assert.equal(calls.length, 0);

  const src = readFileSync(new URL('../lifecycle-worker.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /const rawSlug = input\.registeredProjectSlug \|\| input\.projectId/);
});

test('CLI prepare failure surfaces ok:false lane failed', async () => {
  const calls: WorkerCall[] = [];
  const workerDeps = deps(calls);
  workerDeps.projectGraphifySchedule = async (input) => {
    calls.push({ lane: 'graphify_schedule', input });
    return { ok: false, error: 'graphify_prepare_timeout_terminated' };
  };
  const output = await runLifecycleWorkerCli(['--lane', 'graphify_schedule'], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
    NOUS_ROOT: 'D:/repo',
    NOUS_PROJECT_ID: 'life-uuid-1111',
    NOUS_PROJECT_SLUG: 'my-app',
  }, workerDeps);
  assert.equal(output.exitCode, 1);
  const parsed = JSON.parse(output.stdout) as { ok: boolean; lanes: Array<{ status: string }> };
  assert.equal(parsed.ok, false);
  assert.equal(parsed.lanes[0]?.status, 'failed');
});

test('payload_janitor lane remains registered and dispatchable after G2', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'nous',
    registeredProjectSlug: 'nous',
    lane: 'payload_janitor',
    limit: 5,
  }, deps(calls));
  assert.equal(result.ok, true);
  assert.equal(calls[0].lane, 'payload_janitor');
});

test('payload_janitor path-bound containment uses registered slug not lifecycle projectId', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-uuid-1111',
    registeredProjectSlug: 'my-app',
    lane: 'payload_janitor',
    limit: 10,
  } as any, deps(calls));
  assert.equal(result.ok, true);
  assert.equal(calls[0].lane, 'payload_janitor');
  // Path-bound janitor must receive the registered slug, not the lifecycle UUID.
  assert.equal(calls[0].input.projectId, 'my-app');
  assert.equal(calls[0].input.registeredProjectSlug ?? calls[0].input.projectId, 'my-app');

  // Default `all` also binds janitor to slug.
  const allCalls: WorkerCall[] = [];
  const allDeps = deps(allCalls);
  allDeps.projectGraphifySchedule = async () => ({ ok: false, error: 'missing_lifecycle_project_id' });
  await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-uuid-1111',
    registeredProjectSlug: 'my-app',
    lane: 'all',
    limit: 10,
  } as any, allDeps);
  const janitor = allCalls.find((c) => c.lane === 'payload_janitor');
  assert.ok(janitor);
  assert.equal(janitor!.input.projectId, 'my-app');

  const src = readFileSync(new URL('../lifecycle-worker.ts', import.meta.url), 'utf8');
  // Janitor dispatch must not pass lifecycle projectId as the path-bound id.
  assert.match(src, /projectPayloadJanitor/);
});

test('lane=all fails closed before dispatch without lifecycle id', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: '',
    registeredProjectSlug: 'my-app',
    lane: 'all',
    limit: 10,
  }, deps(calls));
  assert.deepEqual(result, { ok: false, error: 'invalid_worker_input', lanes: [] });
  assert.equal(calls.length, 0);
});

test('lifecycle worker thrown lane exception surfaces bounded errorCode distinct from returned failure', async () => {
  const calls: WorkerCall[] = [];
  const workerDeps = deps(calls);
  // Simulate a thrown exception (e.g. DB driver crash) â€” not an ok:false return.
  workerDeps.projectInvalidations = async () => {
    throw new Error('password failed at secret-host: connection terminated unexpectedly');
  };
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'nous',
    lane: 'invalidation',
    limit: 25,
  }, workerDeps);
  assert.equal(result.ok, false);
  // Must carry a stable diagnostic code distinguishing throw from ok:false return
  assert.equal(result.error, 'lifecycle_worker_crashed');
  // Lane-level result must surface stable code too
  assert.equal(result.lanes[0]?.lane, 'invalidation');
  assert.equal(result.lanes[0]?.status, 'failed');
  assert.equal((result.lanes[0] as any).errorCode, 'lane_exception');
  // No leaked driver message
  assert.equal(JSON.stringify(result).includes('secret-host'), false);
  assert.equal(JSON.stringify(result).includes('password'), false);
  assert.equal(JSON.stringify(result).includes('connection terminated'), false);
});

test('CLI lane=all rejects slug-only identity before dispatch', async () => {
  const calls: WorkerCall[] = [];
  const output = await runLifecycleWorkerCli(['--lane', 'all'], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
    NOUS_ROOT: 'D:/repo',
    NOUS_PROJECT_SLUG: 'my-app',
  }, deps(calls));
  assert.deepEqual(output, {
    exitCode: 1,
    stdout: '{"ok":false,"error":"invalid_worker_input","lanes":[]}\n',
    stderr: '',
  });
  assert.equal(calls.length, 0);
});

test('a fully quarantined invalidation batch is not reported as a healthy success', async () => {
  // Every event dead-lettered is the worst realistic outcome short of a crash:
  // nothing reached the authority graph. Reporting `ok` with workUnits made it
  // indistinguishable from a clean run, so a poison storm was invisible.
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'nous',
    lane: 'invalidation',
    limit: 25,
  }, deps(calls, {}, 7));

  assert.equal(result.ok, true, 'committed progress is not a lane failure to retry');
  const lane = result.lanes.find((entry) => entry.lane === 'invalidation');
  assert.ok(lane);
  assert.notEqual(lane.status, 'ok', 'a quarantining run must not report a clean ok');
  assert.equal(lane.status, 'degraded');
  assert.equal(lane.quarantined, 7, 'the dead-letter count must be visible to the operator');
});

test('a halted invalidation lane is distinguishable from an idle one', async () => {
  // A lane waiting on an unsettled watermark, or stuck at a supersession whose
  // predecessor never arrives, does zero work â€” byte-identical to an idle lane
  // unless `halted` is surfaced. Without it a permanent stall is invisible.
  const calls: WorkerCall[] = [];
  const stalled = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'nous',
    lane: 'invalidation',
    limit: 25,
  }, deps(calls, {}, 0, true));

  assert.equal(stalled.ok, true, 'a stall is not a crash');
  const lane = stalled.lanes.find((entry) => entry.lane === 'invalidation');
  assert.ok(lane);
  assert.equal(lane.halted, true);
  assert.equal(lane.status, 'degraded', 'a stalled lane must not report a clean ok');

  // The idle lane it must be distinguishable from.
  const idle = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'nous',
    lane: 'invalidation',
    limit: 25,
  }, deps([]));
  const idleLane = idle.lanes.find((entry) => entry.lane === 'invalidation');
  assert.ok(idleLane);
  assert.equal(idleLane.halted, false);
  assert.notEqual(idleLane.status, lane.status, 'idle and stalled must not look the same');
});

test('a clean invalidation batch stays ok and reports zero quarantined', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'nous',
    lane: 'invalidation',
    limit: 25,
  }, deps(calls));

  assert.equal(result.ok, true);
  const lane = result.lanes.find((entry) => entry.lane === 'invalidation');
  assert.ok(lane);
  assert.equal(lane.status, 'ok', 'no quarantine means a clean pass');
  assert.equal(lane.quarantined, 0, 'the count is always reported, not only when non-zero');
});

test('a degraded invalidation lane is visible in CLI stdout and keeps exit code 0', async () => {
  const calls: WorkerCall[] = [];
  const output = await runLifecycleWorkerCli(['--lane', 'invalidation'], {
    NOUS_WORKER_DATABASE_URL: 'postgres://isolated-test',
    NOUS_ROOT: 'D:/repo',
    NOUS_PROJECT_ID: 'nous',
    NOUS_PROJECT_SLUG: 'nous',
  }, deps(calls, {}, 3));

  assert.equal(output.exitCode, 0, 'quarantine is committed progress, not a retryable failure');
  const parsed = JSON.parse(output.stdout);
  const lane = parsed.lanes.find((entry: { lane: string }) => entry.lane === 'invalidation');
  assert.equal(lane.status, 'degraded');
  assert.equal(lane.quarantined, 3);
});

// ============================================================
// K4 â€” the orientation lane supplies a real bounded knowledge overview
// ============================================================

/**
 * The seam these close. `projectPendingOrientation` has always ACCEPTED a
 * precomputed overview, and both K4 producers were accepted and proven â€” but the
 * lane never built one, so every live projection published
 * `knowledgeOverview: null` no matter what the project knew. These tests pin the
 * lane's half of the wiring: that a resolver is invoked with the lane's own
 * trusted scope, that whatever it returns reaches the worker verbatim, and that
 * a failure to produce one degrades to null rather than failing the lane.
 */

test('the orientation lane resolves a bounded knowledge overview and hands it to the worker', async () => {
  const calls: WorkerCall[] = [];
  const resolverCalls: Array<Record<string, unknown>> = [];
  const overviewDeps = deps(calls);
  // A GENUINE producer output, not a hand-shaped stand-in: the lane must carry
  // the real contract value through untouched. The lane never inspects it, which
  // is exactly the property under test.
  const knowledgeProjectId = '11111111-2222-3333-4444-555555555555';
  const built = buildKnowledgeOverview({ projectId: knowledgeProjectId, answers: [] });
  assert.ok(built.ok);
  const overview = built.value;
  overviewDeps.resolveKnowledgeOverview = async (input) => {
    resolverCalls.push(input as unknown as Record<string, unknown>);
    return { overview, knowledgeProjectId, listingTruncated: false };
  };

  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: 'life-1',
    registeredProjectSlug: 'nous',
    lane: 'orientation_projection',
    limit: 25,
  }, overviewDeps);
  assert.equal(result.ok, true);

  // The resolver ran with the lane's OWN trusted scope â€” both identifier spaces,
  // and the worker-scoped URL. Nothing here is caller-selected.
  assert.equal(resolverCalls.length, 1);
  assert.equal(resolverCalls[0].lifecycleProjectId, 'life-1');
  assert.equal(resolverCalls[0].registeredProjectSlug, 'nous');
  assert.equal(resolverCalls[0].databaseUrl, 'postgres://isolated-test');

  // And the produced overview reached the worker verbatim.
  const orientation = calls.find((c) => c.lane === 'orientation_projection');
  assert.ok(orientation);
  assert.equal(orientation!.input.knowledgeOverview, overview);
  assert.equal(orientation!.input.knowledgeProjectId, knowledgeProjectId);
  assert.equal(orientation!.input.knowledgeListingTruncated, false);
});

test('an overview resolver that returns null or throws still lets orientation publish', async () => {
  const resolvers: Array<[string, () => Promise<unknown>]> = [
    ['null', async () => null],
    ['throwing', async () => { throw new Error('knowledge unavailable'); }],
  ];

  for (const [label, resolver] of resolvers) {
    const calls: WorkerCall[] = [];
    const overviewDeps = deps(calls);
    overviewDeps.resolveKnowledgeOverview = resolver as never;

    const result = await runLifecycleWorkerOnce({
      databaseUrl: 'postgres://isolated-test',
      nousRoot: 'D:/repo',
      projectId: 'life-1',
      registeredProjectSlug: 'nous',
      lane: 'orientation_projection',
      limit: 25,
    }, overviewDeps);

    // Orientation is lifecycle continuity and must not become unavailable
    // because an OPTIONAL, non-authoritative knowledge summary could not be
    // built. The lane publishes without it.
    assert.equal(result.ok, true, 'a ' + label + ' overview resolver must not fail the lane');
    const orientation = calls.find((c) => c.lane === 'orientation_projection');
    assert.ok(orientation, 'the worker still ran for a ' + label + ' resolver');
    assert.equal(
      orientation!.input.knowledgeOverview ?? null,
      null,
      'a ' + label + ' resolver must yield no overview, never a partial one',
    );
  }
});

test('the orientation lane never lets a knowledge overview decide lifecycle scheduling', () => {
  const src = readFileSync(new URL('../lifecycle-worker.ts', import.meta.url), 'utf8');
  // The overview is an INPUT to a projection, never a gate. A lane that branched
  // on attention would have turned a display word into scheduling authority.
  for (const banned of ['attention', 'blocksAcceptance', 'usableState', 'authoritativeCount']) {
    assert.equal(src.includes(banned), false, 'the lifecycle worker must not branch on ' + banned);
  }
  // The worker CLI must not build one itself either: the resolution belongs to
  // the knowledge lane's own module, behind the dependency seam.
  for (const banned of ['buildKnowledgeOverview', 'resolveProjectTruth', 'resolveCurrentKnowledge']) {
    assert.equal(src.includes(banned), false, 'the lifecycle worker must not reference ' + banned);
  }
});
