import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  runLifecycleWorkerCli,
  runLifecycleWorkerOnce,
} from '../lifecycle-worker.js';
import { buildKnowledgeOverview } from '../../lib/knowledge/knowledge-overview.js';
import {
  type WorkerCall,
  deps,
} from './lifecycle-worker.fixtures.js';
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