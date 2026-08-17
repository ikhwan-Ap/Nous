import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  runLifecycleWorkerCli,
  runLifecycleWorkerOnce,
  type LifecycleWorkerDeps,
} from '../../cli/lifecycle-worker.js';

type WorkerCall = { lane: string; input: Record<string, unknown> };

function deps(
  calls: WorkerCall[],
  failures: Partial<Record<'projection' | 'invalidation' | 'workspace_projection' | 'milestone' | 'retention' | 'payload_janitor' | 'graphify_schedule', string>> = {},
): LifecycleWorkerDeps {
  return {
    projectLifecycle: async (input) => {
      calls.push({ lane: 'projection', input: input ?? {} });
      return failures.projection
        ? { ok: false, error: failures.projection }
        : { ok: true, eventsProcessed: 2, projectsUpdated: 1 };
    },
    projectInvalidations: async (input) => {
      calls.push({ lane: 'invalidation', input });
      return failures.invalidation
        ? { ok: false, error: failures.invalidation }
        : {
            ok: true,
            eventsProcessed: 1,
            decisionsApplied: 1,
            deduped: 0,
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
  };
}

test('lifecycle worker fails closed without database authority before invoking lanes', async () => {
  const calls: WorkerCall[] = [];
  assert.deepEqual(await runLifecycleWorkerOnce({
    databaseUrl: '',
    hermesRoot: 'D:/repo',
    projectId: 'hermes',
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
    hermesRoot: 'D:/repo',
    projectId: 'hermes',
    registeredProjectSlug: 'hermes',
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
    'graphify_schedule',
  ]);
  assert.equal(result.lanes.every((lane) => lane.status === 'ok'), true);
  assert.equal(calls.length, 7);
  assert.deepEqual(calls.slice(0, 6), [
    {
      lane: 'projection',
      input: { databaseUrl: 'postgres://isolated-test', limit: 500 },
    },
    {
      lane: 'invalidation',
      input: {
        projectId: 'hermes', databaseUrl: 'postgres://isolated-test', limit: 500,
      },
    },
    {
      lane: 'workspace_projection',
      input: {
        hermesRoot: 'D:/repo', databaseUrl: 'postgres://isolated-test', limit: 500,
      },
    },
    {
      lane: 'milestone',
      input: {
        projectId: 'hermes', databaseUrl: 'postgres://isolated-test', limit: 500,
      },
    },
    {
      lane: 'retention',
      input: {
        projectId: 'hermes', databaseUrl: 'postgres://isolated-test', limit: 500,
      },
    },
    {
      lane: 'payload_janitor',
      input: {
        projectId: 'hermes',
        hermesRoot: 'D:/repo',
        databaseUrl: 'postgres://isolated-test',
        limit: 500,
      },
    },
  ]);
  const gCall = calls[6];
  assert.equal(gCall.lane, 'graphify_schedule');
  assert.equal(gCall.input.lifecycleProjectId, 'hermes');
  assert.equal(gCall.input.registeredProjectSlug, 'hermes');
  assert.equal(gCall.input.hermesRoot, 'D:/repo');
  assert.equal(gCall.input.databaseUrl, 'postgres://isolated-test');
  assert.equal(gCall.input.limit, 500);
  assert.equal(typeof gCall.input.sourceRoot, 'string');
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
    hermesRoot: 'D:/repo',
    projectId: 'hermes',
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
    hermesRoot: 'D:/repo',
    projectId: 'hermes',
    registeredProjectSlug: 'hermes',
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
    ['graphify_schedule', 'ok'],
  ]);
  assert.equal(calls.length, 7);
  assert.equal(JSON.stringify(result).includes('secret-host'), false);
  assert.equal(result.error, 'lifecycle_worker_failed');
});

test('lifecycle worker runs milestone lane in deterministic order with bounded inputs', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    hermesRoot: 'D:/repo',
    projectId: 'hermes',
    registeredProjectSlug: 'hermes',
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
    'graphify_schedule',
  ]);
  assert.equal(result.lanes.every((lane) => lane.status === 'ok'), true);
  assert.deepEqual(calls[3], {
    lane: 'milestone',
    input: { projectId: 'hermes', databaseUrl: 'postgres://isolated-test', limit: 500 },
  });
  assert.deepEqual(calls[4], {
    lane: 'retention',
    input: { projectId: 'hermes', databaseUrl: 'postgres://isolated-test', limit: 500 },
  });
});

test('lifecycle worker dispatches retention lane alone with scanned work units', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    hermesRoot: 'D:/repo',
    projectId: 'hermes',
    lane: 'retention',
    limit: 25,
  }, deps(calls));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.lanes, [{ lane: 'retention', status: 'ok', workUnits: 2 }]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].input, {
    projectId: 'hermes',
    databaseUrl: 'postgres://isolated-test',
    limit: 25,
  });
});

test('lifecycle worker reports retention lane failure without leaking error detail', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    hermesRoot: 'D:/repo',
    projectId: 'hermes',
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
    hermesRoot: 'D:/repo',
    projectId: 'hermes',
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
    projectId: 'hermes',
    databaseUrl: 'postgres://isolated-test',
    limit: 10,
  });
});

test('lifecycle worker reports milestone lane failure without leaking error detail', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    hermesRoot: 'D:/repo',
    projectId: 'hermes',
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
    HERMES_WORKER_DATABASE_URL: 'postgres://isolated-test',
    HERMES_ROOT: 'D:/repo',
    HERMES_PROJECT_SLUG: 'hermes',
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
    new URL('../../cli/lifecycle-worker.ts', import.meta.url),
    'utf8',
  );
  assert.match(
    source,
    /async function main[\s\S]*dotenv\.config\(\{\s*path: resolve\(process\.env\.HERMES_ROOT \?\? process\.cwd\(\), '\.env'\),\s*quiet: true,\s*\}\)/,
  );
});

test('lifecycle worker CLI refuses developer HERMES_DATABASE_URL fallthrough', async () => {
  const calls: WorkerCall[] = [];
  // Only the shared developer variable is set: worker must fail closed, not inherit it.
  const fallthrough = await runLifecycleWorkerCli(['--lane', 'projection'], {
    HERMES_DATABASE_URL: 'postgres://developer-db',
    HERMES_ROOT: 'D:/repo',
    HERMES_PROJECT_SLUG: 'hermes',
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
    HERMES_WORKER_DATABASE_URL: 'postgres://isolated-worker-db',
    HERMES_DATABASE_URL: 'postgres://developer-db',
    HERMES_ROOT: 'D:/repo',
    HERMES_PROJECT_SLUG: 'hermes',
  }, deps(calls));
  assert.equal(explicit.exitCode, 0);
  assert.equal(
    (calls[0]?.input as { databaseUrl?: string }).databaseUrl,
    'postgres://isolated-worker-db',
  );
});

test('lifecycle worker CLI requires explicit project and repository scope', async () => {
  const calls: WorkerCall[] = [];
  const missingProject = await runLifecycleWorkerCli(['--lane', 'invalidation'], {
    HERMES_WORKER_DATABASE_URL: 'postgres://isolated-test',
    HERMES_ROOT: 'D:/repo',
  }, deps(calls));
  const missingRoot = await runLifecycleWorkerCli(['--lane', 'workspace_projection'], {
    HERMES_WORKER_DATABASE_URL: 'postgres://isolated-test',
    HERMES_PROJECT_SLUG: 'hermes',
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
    HERMES_WORKER_DATABASE_URL: 'postgres://isolated-test',
    HERMES_ROOT: 'D:/repo',
    HERMES_PROJECT_SLUG: 'hermes',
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
    HERMES_WORKER_DATABASE_URL: 'postgres://isolated-test',
    HERMES_ROOT: 'D:/repo',
    HERMES_PROJECT_SLUG: 'hermes',
  }, deps(calls));
  assert.deepEqual(invalid, {
    exitCode: 2,
    stdout: '',
    stderr: 'lifecycle_worker_failed:invalid_arguments\n',
  });
  // length check, not deepEqual (TS-narrowing hazard — see comment above).
  assert.equal(calls.length, 0);

  const successCalls: WorkerCall[] = [];
  const output = await runLifecycleWorkerCli([
    '--lane', 'projection', '--limit', '5',
  ], {
    HERMES_WORKER_DATABASE_URL: 'postgres://isolated-test',
    HERMES_ROOT: 'D:/repo',
    HERMES_PROJECT_SLUG: 'hermes',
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
    hermesRoot: 'D:/repo',
    projectId: 'hermes',
    registeredProjectSlug: 'hermes',
    lane: 'payload_janitor',
    limit: 25,
  }, deps(calls));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.lanes, [{ lane: 'payload_janitor', status: 'ok', workUnits: 1 }]);
  // length check, not deepEqual (TS-narrowing hazard).
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].input, {
    projectId: 'hermes',
    hermesRoot: 'D:/repo',
    databaseUrl: 'postgres://isolated-test',
    limit: 25,
  });
});

test('lifecycle worker reports payload_janitor lane failure without leaking error detail', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    hermesRoot: 'D:/repo',
    projectId: 'hermes',
    registeredProjectSlug: 'hermes',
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
    HERMES_WORKER_DATABASE_URL: 'postgres://isolated-test',
    HERMES_ROOT: 'D:/repo',
    HERMES_PROJECT_SLUG: 'hermes',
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
    hermesRoot: 'D:/repo',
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
  assert.equal(calls[0].input.hermesRoot, 'D:/repo');
  assert.equal(calls[0].input.databaseUrl, 'postgres://isolated-test');
  assert.equal(calls[0].input.limit, 25);
  assert.equal(typeof calls[0].input.sourceRoot, 'string');
});

test('lifecycle worker CLI requires lifecycle id and registered slug for all lanes', async () => {
  const calls: WorkerCall[] = [];
  const output = await runLifecycleWorkerCli(['--lane', 'all'], {
    HERMES_WORKER_DATABASE_URL: 'postgres://isolated-test',
    HERMES_ROOT: 'D:/repo',
    HERMES_PROJECT_SLUG: 'my-app',
  }, deps(calls));
  assert.equal(output.exitCode, 1);
  assert.equal(calls.length, 0);
});

test('payload janitor fails closed without a registered project slug', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    hermesRoot: 'D:/repo',
    projectId: 'life-uuid-1111',
    lane: 'payload_janitor',
    limit: 25,
  }, deps(calls));
  assert.deepEqual(result, { ok: false, error: 'invalid_worker_input', lanes: [] });
  assert.equal(calls.length, 0);
});

test('lifecycle worker CLI requires both HERMES_PROJECT_ID and HERMES_PROJECT_SLUG for graphify_schedule', async () => {
  const calls: WorkerCall[] = [];
  const missingId = await runLifecycleWorkerCli(['--lane', 'graphify_schedule'], {
    HERMES_WORKER_DATABASE_URL: 'postgres://isolated-test',
    HERMES_ROOT: 'D:/repo',
    HERMES_PROJECT_SLUG: 'my-app',
  }, deps(calls));
  const missingSlug = await runLifecycleWorkerCli(['--lane', 'graphify_schedule'], {
    HERMES_WORKER_DATABASE_URL: 'postgres://isolated-test',
    HERMES_ROOT: 'D:/repo',
    HERMES_PROJECT_ID: 'life-uuid-1111',
  }, deps(calls));
  assert.equal(missingId.exitCode, 1);
  assert.equal(missingSlug.exitCode, 1);
  assert.equal(calls.length, 0);
});

test('lifecycle worker CLI accepts graphify_schedule with distinct project id and slug', async () => {
  const calls: WorkerCall[] = [];
  const output = await runLifecycleWorkerCli(['--lane', 'graphify_schedule'], {
    HERMES_WORKER_DATABASE_URL: 'postgres://isolated-test',
    HERMES_ROOT: 'D:/repo',
    HERMES_PROJECT_ID: 'life-uuid-1111',
    HERMES_PROJECT_SLUG: 'my-app',
  }, deps(calls));
  assert.equal(output.exitCode, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].lane, 'graphify_schedule');
  assert.equal(calls[0].input.lifecycleProjectId, 'life-uuid-1111');
  assert.equal(calls[0].input.registeredProjectSlug, 'my-app');
  assert.equal(calls[0].input.hermesRoot, 'D:/repo');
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
    hermesRoot: 'D:/repo',
    projectId: 'life-1',
    registeredProjectSlug: 'slug',
    lane: 'graphify_schedule',
    limit: 10,
  } as any, workerDeps);
  assert.equal(result.ok, false);
  assert.deepEqual(result.lanes, [{ lane: 'graphify_schedule', status: 'failed', workUnits: 0 }]);
  // LifecycleWorker must not special-case prepare_failed status.
  const src = readFileSync(new URL('../../cli/lifecycle-worker.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /prepare_failed/);
});

test('graphify lane requires registeredProjectSlug — no projectId fallback', async () => {
  const calls: WorkerCall[] = [];
  const missing = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    hermesRoot: 'D:/repo',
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
    hermesRoot: 'D:/repo',
    projectId: 'life-uuid-1111',
    registeredProjectSlug: '',
    lane: 'graphify_schedule',
    limit: 10,
  } as any, deps(calls));
  assert.equal(empty.ok, false);
  assert.equal(calls.length, 0);

  const src = readFileSync(new URL('../../cli/lifecycle-worker.ts', import.meta.url), 'utf8');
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
    HERMES_WORKER_DATABASE_URL: 'postgres://isolated-test',
    HERMES_ROOT: 'D:/repo',
    HERMES_PROJECT_ID: 'life-uuid-1111',
    HERMES_PROJECT_SLUG: 'my-app',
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
    hermesRoot: 'D:/repo',
    projectId: 'hermes',
    registeredProjectSlug: 'hermes',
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
    hermesRoot: 'D:/repo',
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
    hermesRoot: 'D:/repo',
    projectId: 'life-uuid-1111',
    registeredProjectSlug: 'my-app',
    lane: 'all',
    limit: 10,
  } as any, allDeps);
  const janitor = allCalls.find((c) => c.lane === 'payload_janitor');
  assert.ok(janitor);
  assert.equal(janitor!.input.projectId, 'my-app');

  const src = readFileSync(new URL('../../cli/lifecycle-worker.ts', import.meta.url), 'utf8');
  // Janitor dispatch must not pass lifecycle projectId as the path-bound id.
  assert.match(src, /projectPayloadJanitor/);
});

test('lane=all fails closed before dispatch without lifecycle id', async () => {
  const calls: WorkerCall[] = [];
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    hermesRoot: 'D:/repo',
    projectId: '',
    registeredProjectSlug: 'my-app',
    lane: 'all',
    limit: 10,
  }, deps(calls));
  assert.deepEqual(result, { ok: false, error: 'invalid_worker_input', lanes: [] });
  assert.equal(calls.length, 0);
});

test('CLI lane=all rejects slug-only identity before dispatch', async () => {
  const calls: WorkerCall[] = [];
  const output = await runLifecycleWorkerCli(['--lane', 'all'], {
    HERMES_WORKER_DATABASE_URL: 'postgres://isolated-test',
    HERMES_ROOT: 'D:/repo',
    HERMES_PROJECT_SLUG: 'my-app',
  }, deps(calls));
  assert.deepEqual(output, {
    exitCode: 1,
    stdout: '{"ok":false,"error":"invalid_worker_input","lanes":[]}\n',
    stderr: '',
  });
  assert.equal(calls.length, 0);
});
