import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import test, { after } from 'node:test';
import {
  achieveLifecyclePlan,
  achieveLifecyclePlanAtomic,
  createAchievementWorkerDeps,
  repairPendingWorkspaceProjections,
  type AchievementDeps,
  type QueryClient,
} from '../achievement.js';
import type {
  EvidencePointer,
  LifecycleEventEnvelope,
  LifecyclePlan,
} from '../contracts.js';
import type { MemoryCheckpointInput } from '../../persistence/memory-hybrid.js';
import {
  workspaceRoot,
  getAchievementRoots,
  now,
  pointer,
  plan,
  fingerprint,
  input,
  deps,
  projectedState,
  atomicClient,
  atomicDeps,
  type AchievementSqlCall,
} from './lifecycle-achievement.fixtures.js';

after(() => {
  for (const root of getAchievementRoots()) rmSync(root, { recursive: true, force: true });
});
test('achievement identity binds to canonicalized dependency snapshot', async () => {
  const capture = (): { keys: string[]; deps: AchievementDeps } => {
    const keys: string[] = [];
    const captureDeps: AchievementDeps = {
      inspectPointer: async (value) => ({
        ok: true,
        pointer: value,
        checkpointRef: { artifactId: 'task-2-report' },
        mustRevalidate: true,
      }),
      checkpoint: async (request) => {
        keys.push(request.idempotencyKey);
        return { ok: true, checkpointId: 'mem-1', deduped: false, mustRevalidate: true };
      },
      movePlan: async () => ({ ok: true, status: 'moved' }),
      rollbackPlanMove: async () => ({ ok: true }),
      appendEvent: async (event) => {
        keys.push(event.idempotencyKey);
        return { ok: true, eventId: 'event-1', deduped: false };
      },
      now: () => new Date(now),
    };
    return { keys, deps: captureDeps };
  };

  const base = capture();
  await achieveLifecyclePlan(input(), base.deps);

  const reordered = input();
  reordered.currentDependencies = [
    reordered.currentDependencies[1],
    reordered.currentDependencies[0],
  ];
  const reorderedRun = capture();
  await achieveLifecyclePlan(reordered, reorderedRun.deps);

  const changed = input();
  changed.expectedDependencies[1].digest = 'b'.repeat(64);
  changed.currentDependencies[1].digest = 'b'.repeat(64);
  const changedRun = capture();
  await achieveLifecyclePlan(changed, changedRun.deps);

  assert.equal(base.keys.length, 2);
  assert.deepEqual(base.keys, reorderedRun.keys);
  assert.notDeepEqual(base.keys, changedRun.keys);
});

// ── Defect 4: preflight achieved envelope before any side effect ──────────

test('oversize achieved envelope fails at validation phase before checkpoint/move/event', async () => {
  const calls: string[] = [];
  const oversize = input();
  for (let i = 0; i < 120; i += 1) {
    oversize.plan.acceptanceCriteria.push({
      acceptanceId: `acc-oversize-${i}`,
      requirementId: 'req-1',
      required: false,
      closureClass: 'deterministic',
      status: 'verified',
      approvalStatus: 'not_required',
      blockers: [],
      evidence: [],
    });
  }
  const result = await achieveLifecyclePlan(oversize, deps(calls));
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.phase, 'validation');
  assert.match(result.error, /LCE_PAYLOAD_TOO_LARGE/);
  assert.deepEqual(calls, []);
});

test('final envelope is constructed after checkpoint, validated before move, and appended unmodified', async () => {
  const appended: LifecycleEventEnvelope[] = [];
  const keys: string[] = [];
  const result = await achieveLifecyclePlan(input(), deps([], {
    checkpoint: async (request) => {
      keys.push(request.idempotencyKey);
      return { ok: true, checkpointId: 'mem-1', deduped: false, mustRevalidate: true };
    },
    appendEvent: async (event) => {
      appended.push(event);
      return { ok: true, eventId: 'event-1', deduped: false };
    },
  }));
  assert.equal(result.ok, true);
  assert.equal(appended.length, 1);
  const envelope = appended[0];
  assert.equal(envelope.schemaVersion, '1');
  assert.equal(envelope.eventClass, 'ACTION_EVENT');
  assert.equal(envelope.type, 'lifecycle:plan:upserted');
  assert.equal((envelope.payload.plan as LifecyclePlan).state, 'achieved');
  assert.deepEqual(envelope.payload.checkpoint, { id: 'mem-1' });
  assert.equal(envelope.occurredAt, envelope.receivedAt);
  // The digest identity must appear in both persisted keys.
  assert.match(keys[0], /^achievement-checkpoint:/);
  assert.match(envelope.idempotencyKey, /^achievement-event:/);
});

test('oversized final envelope after checkpoint fails before movement and event', async () => {
  const calls: string[] = [];
  const longCheckpointId = 'x'.repeat(11 * 1024);
  const result = await achieveLifecyclePlan(input(), deps(calls, {
    checkpoint: async () => ({
      ok: true,
      checkpointId: longCheckpointId,
      deduped: false,
      mustRevalidate: true,
    }),
  }));
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.phase, 'checkpoint');
  assert.match(result.error, /LCE_PAYLOAD_TOO_LARGE/);
  assert.equal(result.checkpointId, longCheckpointId);
  assert.deepEqual(calls, []);
});

// ── Defect 2b: git-only evidence reaches production checkpoint boundary ──

test('git-only evidence plan reaches production checkpoint with exact resolved revision', async () => {
  const root = workspaceRoot();
  const plans = join(root, 'projects', 'nous', 'nous-workspace', 'plans');
  mkdirSync(plans, { recursive: true });
  const planPath = join(plans, 'GIT_ONLY_PLAN.md');
  writeFileSync(planPath, '# Git-only plan\n', 'utf8');

  const gitPointer: EvidencePointer = {
    uri: 'git://a1b2c3d4e5f6',
    trust: 'evidence',
    freshness: 'current',
    durable: true,
    maySupportCurrentState: true,
  };
  const fullHash = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
  const gitPlan: LifecyclePlan = {
    schemaVersion: '1',
    planId: 'nous-lifecycle-git',
    planVersion: 'v1',
    state: 'verified',
    requirements: [{ requirementId: 'req-1', title: 'Git evidence' }],
    acceptanceCriteria: [{
      acceptanceId: 'acc-git',
      requirementId: 'req-1',
      required: true,
      closureClass: 'deterministic',
      status: 'verified',
      approvalStatus: 'not_required',
      blockers: [],
      evidence: [gitPointer],
    }],
  };
  const depsForGit = [
    fingerprint('plan_version', 'nous-lifecycle-git@v1'),
    fingerprint('evidence', gitPointer.uri),
  ];
  const checkpointInputs: MemoryCheckpointInput[] = [];
  const worker = createAchievementWorkerDeps({
    nousRoot: root,
    artifactRegistry: { getCase: () => null },
    resolveGitRevision: async (revision) => {
      assert.equal(revision, 'a1b2c3d4e5f6');
      return { ok: true, revision: fullHash };
    },
    memoryCheckpoint: async (request) => {
      checkpointInputs.push(request);
      return {
        ok: true,
        record: { id: 'mem-git' },
        deduped: false,
        evidenceInspect: { mustRevalidate: true },
      } as never;
    },
    appendNousEvent: async (event) => {
      return { ok: true, status: 'success', eventId: 'event-git', event };
    },
    now: () => new Date(now),
  });

  const result = await achieveLifecyclePlan({
    projectId: 'nous',
    projectSlug: 'nous',
    sessionId: 'session-git',
    generation: 2,
    currentPlanVersion: 'v1',
    plan: gitPlan,
    expectedDependencies: depsForGit,
    currentDependencies: structuredClone(depsForGit),
    planPath,
  }, worker);

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(checkpointInputs.length, 1);
  assert.equal(checkpointInputs[0].gitRevision, fullHash);
  assert.equal(checkpointInputs[0].path, undefined);
  assert.equal(checkpointInputs[0].caseId, undefined);
  assert.equal(checkpointInputs[0].artifactId, undefined);
  assert.equal(existsSync(planPath), false);
});

test('production wiring uses native resolver for git-only checkpoint when no resolver is injected', async () => {
  // Isolated git repo so the native read-only resolver can validate a real commit.
  // No memoryCheckpoint or resolveGitRevision is injected — the default
  // production wiring must connect the native git resolver through to the
  // real memoryCheckpoint.
  const root = workspaceRoot();
  const plans = join(root, 'projects', 'nous', 'nous-workspace', 'plans');
  mkdirSync(plans, { recursive: true });
  const planPath = join(plans, 'GIT_NATIVE_PLAN.md');
  writeFileSync(planPath, '# Native git plan\n', 'utf8');

  execFileSync('git', ['init', '--quiet'], { cwd: root, stdio: 'ignore' });
  execFileSync('git', ['-C', root, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore' });
  execFileSync('git', ['-C', root, 'config', 'user.name', 'Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', root, 'add', 'projects/nous/nous-workspace/plans/GIT_NATIVE_PLAN.md'], { stdio: 'ignore' });
  execFileSync('git', ['-C', root, 'commit', '--quiet', '-m', 'init'], { stdio: 'ignore' });
  const fullHash = execFileSync(
    'git',
    ['-C', root, 'rev-parse', 'HEAD'],
    { encoding: 'utf8' },
  ).trim();

  const gitPointer: EvidencePointer = {
    uri: `git://${fullHash.slice(0, 12)}`,
    trust: 'evidence',
    freshness: 'current',
    durable: true,
    maySupportCurrentState: true,
  };
  const gitPlan: LifecyclePlan = {
    schemaVersion: '1',
    planId: 'nous-lifecycle-native-git',
    planVersion: 'v1',
    state: 'verified',
    requirements: [{ requirementId: 'req-1', title: 'Native git' }],
    acceptanceCriteria: [{
      acceptanceId: 'acc-native-git',
      requirementId: 'req-1',
      required: true,
      closureClass: 'deterministic',
      status: 'verified',
      approvalStatus: 'not_required',
      blockers: [],
      evidence: [gitPointer],
    }],
  };
  const dependencies = [
    fingerprint('plan_version', 'nous-lifecycle-native-git@v1'),
    fingerprint('evidence', gitPointer.uri),
  ];

  // Inject only a null pool so memoryCheckpoint's DB path soft-fails;
  // do NOT inject memoryCheckpoint or resolveGitRevision.
  const worker = createAchievementWorkerDeps({
    nousRoot: root,
    artifactRegistry: { getCase: () => null },
    memory: {
      getPool: async () => null,
      resolveProjectId: async () => 'proj-uuid-1',
    },
    appendNousEvent: async (event) => ({
      ok: true,
      status: 'success',
      eventId: 'event-native-git',
      event,
    }),
    now: () => new Date(now),
  });

  const result = await achieveLifecyclePlan({
    projectId: 'nous',
    projectSlug: 'nous',
    sessionId: 'session-native-git',
    generation: 2,
    currentPlanVersion: 'v1',
    plan: gitPlan,
    expectedDependencies: dependencies,
    currentDependencies: structuredClone(dependencies),
    planPath,
  }, worker);

  // With defective wiring (deps.resolveGitRevision instead of resolveGitRev)
  // this would fail with "missing git revision resolver".  With correct wiring
  // it fails only because no DB pool is available — proving the native
  // resolver was found and the git revision was accepted.
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.phase, 'checkpoint');
  assert.doesNotMatch(result.error, /resolver/);
  assert.match(result.error, /db: skipped/);
});

// Deterministic identity helper sanity: keys are stable across identical replays.
test('achievement keys are deterministic across replays', async () => {
  const run = async (): Promise<string[]> => {
    const keys: string[] = [];
    const replayDeps: AchievementDeps = {
      inspectPointer: async (value) => ({
        ok: true,
        pointer: value,
        checkpointRef: { artifactId: 'task-2-report' },
        mustRevalidate: true,
      }),
      checkpoint: async (request) => {
        keys.push(request.idempotencyKey);
        return { ok: true, checkpointId: 'mem-1', deduped: true, mustRevalidate: true };
      },
      movePlan: async () => ({ ok: true, status: 'already_moved' }),
      rollbackPlanMove: async () => ({ ok: true }),
      appendEvent: async (event) => {
        keys.push(event.idempotencyKey);
        return { ok: true, eventId: 'event-1', deduped: true };
      },
      now: () => new Date(now),
    };
    const result = await achieveLifecyclePlan(input(), replayDeps);
    assert.equal(result.ok, true);
    return keys;
  };
  assert.deepEqual(await run(), await run());
});
test('atomic achievement commits checkpoint, event, and projection intent on one client before movement', async () => {
  const root = workspaceRoot();
  const plans = join(root, 'projects', 'nous', 'nous-workspace', 'plans');
  mkdirSync(plans, { recursive: true });
  const planPath = join(plans, 'ATOMIC.md');
  writeFileSync(planPath, '# Atomic plan\n', 'utf8');
  const calls: AchievementSqlCall[] = [];
  const client = atomicClient(calls);

  const result = await achieveLifecyclePlanAtomic({ ...input(), planPath }, atomicDeps(root, client));

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.checkpointId, 'mem-atomic-1');
  assert.equal(result.eventId, '11');
  assert.equal(result.workspaceProjection, 'moved');
  assert.equal(existsSync(planPath), false);
  const sql = calls.map((call) => call.sql.trim());
  const begin = sql.indexOf('BEGIN');
  const lock = sql.findIndex((value) => value.includes('pg_advisory_xact_lock'));
  const projection = sql.findIndex((value) => value.includes('FROM lifecycle_projection_state'));
  const checkpoint = sql.findIndex((value) => value.includes('INSERT INTO memory_records'));
  const event = sql.findIndex((value) => value.includes('INSERT INTO nous_events'));
  const pending = sql.findIndex((value) => value.includes('INSERT INTO workspace_projection_pending'));
  const commit = sql.indexOf('COMMIT');
  assert.ok(begin < lock && lock < projection && projection < checkpoint);
  assert.ok(checkpoint < event && event < pending && pending < commit);
  assert.equal(calls[lock].params[0], 'nous\0nous-lifecycle');
  assert.ok(sql.slice(commit + 1).some((value) => value.includes('UPDATE workspace_projection_pending')));
});

test('atomic achievement rolls back without inserts when locked projection generation changed', async () => {
  const root = workspaceRoot();
  const calls: AchievementSqlCall[] = [];
  const client = atomicClient(calls, projectedState({ generation: 3 }));

  const result = await achieveLifecyclePlanAtomic(input(), atomicDeps(root, client));

  assert.deepEqual(result, { ok: false, phase: 'validation', error: 'generation_stale' });
  const sql = calls.map((call) => call.sql);
  assert.equal(sql.includes('ROLLBACK'), true);
  assert.equal(sql.some((value) => value.includes('INSERT INTO memory_records')), false);
  assert.equal(sql.some((value) => value.includes('INSERT INTO nous_events')), false);
  assert.equal(sql.some((value) => value.includes('INSERT INTO workspace_projection_pending')), false);
});

test('atomic achievement rolls back checkpoint and leaves workspace when event append fails', async () => {
  const root = workspaceRoot();
  const plans = join(root, 'projects', 'nous', 'nous-workspace', 'plans');
  mkdirSync(plans, { recursive: true });
  const planPath = join(plans, 'EVENT_FAIL.md');
  writeFileSync(planPath, '# Event failure\n', 'utf8');
  const calls: AchievementSqlCall[] = [];
  const base = atomicClient(calls);
  const client = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('INSERT INTO nous_events')) {
        calls.push({ sql, params });
        throw new Error('password authentication failed at secret-host');
      }
      return base.query(sql, params);
    },
  };

  const result = await achieveLifecyclePlanAtomic({ ...input(), planPath }, atomicDeps(root, client));

  assert.deepEqual(result, { ok: false, phase: 'event', error: 'event_append_failed' });
  assert.equal(calls.some(({ sql }) => sql.trim() === 'ROLLBACK'), true);
  assert.equal(calls.some(({ sql }) => sql.trim() === 'COMMIT'), false);
  assert.equal(calls.some(({ sql }) => sql.includes('INSERT INTO memory_records')), true);
  assert.equal(calls.some(({ sql }) => sql.includes('INSERT INTO workspace_projection_pending')), false);
  assert.equal(existsSync(planPath), true);
  assert.equal(JSON.stringify(result).includes('secret-host'), false);
});

test('atomic achievement reports pending when moved projection acknowledgement fails', async () => {
  const root = workspaceRoot();
  const plans = join(root, 'projects', 'nous', 'nous-workspace', 'plans');
  mkdirSync(plans, { recursive: true });
  const planPath = join(plans, 'ACK_FAIL.md');
  writeFileSync(planPath, '# Ack failure\n', 'utf8');
  const calls: AchievementSqlCall[] = [];
  const base = atomicClient(calls);
  const client = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('UPDATE workspace_projection_pending') && sql.includes('moved_at')) {
        calls.push({ sql, params });
        throw new Error('secret acknowledgement failure');
      }
      return base.query(sql, params);
    },
  };

  const result = await achieveLifecyclePlanAtomic({ ...input(), planPath }, atomicDeps(root, client));

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.workspaceProjection, 'pending');
  assert.equal(result.projectionError, 'workspace_projection_ack_failed');
  assert.equal(existsSync(planPath), false);
  assert.equal(JSON.stringify(result).includes('secret acknowledgement'), false);
});

test('atomic achievement keeps committed authority pending when workspace movement fails', async () => {
  const root = workspaceRoot();
  const calls: AchievementSqlCall[] = [];
  const client = atomicClient(calls);
  const result = await achieveLifecyclePlanAtomic({
    ...input(),
    planPath: join(root, 'outside.md'),
  }, atomicDeps(root, client));

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.workspaceProjection, 'pending');
  assert.equal(result.projectionError, 'plan_path_outside_active_workspace');
  const commit = calls.findIndex(({ sql }) => sql.trim() === 'COMMIT');
  const failed = calls.findIndex(({ sql }) => sql.includes('attempts = attempts + 1'));
  assert.ok(commit >= 0 && failed > commit);
  assert.equal(calls.some(({ sql }) => sql.trim() === 'ROLLBACK'), false);
});

test('workspace projection repair replays open rows idempotently and records outcomes', async () => {
  const root = workspaceRoot();
  const plans = join(root, 'projects', 'nous', 'nous-workspace', 'plans');
  mkdirSync(plans, { recursive: true });
  const planPath = join(plans, 'REPAIR.md');
  writeFileSync(planPath, '# Repair\n', 'utf8');
  const calls: AchievementSqlCall[] = [];
  const client = {
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (sql.trim() === "SET LOCAL lock_timeout = '5s'") return { rows: [] };
      if (sql.includes('FROM workspace_projection_pending')) {
        return { rows: [{
          idempotency_key: 'workspace-projection:key',
          project_id: 'nous', project_slug: 'nous',
          plan_id: 'nous-lifecycle', plan_version: 'v1', plan_path: planPath,
          attempts: 0,
        }] };
      }
      return { rows: [] };
    },
  };

  const first = await repairPendingWorkspaceProjections({ nousRoot: root, client });
  const second = await repairPendingWorkspaceProjections({ nousRoot: root, client });

  assert.deepEqual(first, { ok: true, inspected: 1, repaired: 1, failed: 0 });
  assert.deepEqual(second, { ok: true, inspected: 1, repaired: 1, failed: 0 });
  assert.equal(existsSync(planPath), false);
  assert.ok(calls.some(({ sql }) => sql.includes('moved_at = clock_timestamp()')));
  const sql = calls.map(({ sql: statement }) => statement.trim());
  const timeout = sql.indexOf("SET LOCAL lock_timeout = '5s'");
  const lock = sql.findIndex((statement) => statement.includes('pg_advisory_xact_lock'));
  assert.ok(timeout >= 0 && lock > timeout);
});

test('atomic achievement fails closed when worker database URL is blank and never falls back to developer database URL', async () => {
  const previousWorkerUrl = process.env.NOUS_WORKER_DATABASE_URL;
  const previousDevUrl = process.env.NOUS_DATABASE_URL;

  // Spin up a dummy TCP listener. If NOUS_DATABASE_URL were accidentally
  // used as a fallback, pg would attempt to connect to this server and trigger a probe.
  let probeAttempted = false;
  const dummyServer = createServer((socket) => {
    probeAttempted = true;
    socket.destroy();
  });
  await new Promise<void>((resolve) => dummyServer.listen(0, '127.0.0.1', () => resolve()));
  const port = (dummyServer.address() as AddressInfo).port;

  delete process.env.NOUS_WORKER_DATABASE_URL;
  process.env.NOUS_DATABASE_URL = `postgres://developer-fallback-user:pass@127.0.0.1:${port}/devdb`;

  try {
    const root = workspaceRoot();
    const plans = join(root, 'projects', 'nous', 'nous-workspace', 'plans');
    mkdirSync(plans, { recursive: true });
    const planPath = join(plans, 'ISOLATED_PROBE.md');
    writeFileSync(planPath, '# Isolated probe\n', 'utf8');

    const result = await achieveLifecyclePlanAtomic(
      { ...input(), planPath },
      {
        nousRoot: root,
        artifactRegistry: { getCase: () => null },
        inspectEvidence: async () => ({
          ok: true,
          contract: 'evidence_inspect/v1',
          sourceType: 'evidence',
          freshness: 'fresh',
          claimClass: 'historical',
          maySupportClaim: true,
          mustRevalidate: true,
          recommendedCheckOrder: ['repo_status'],
          exists: true,
          promotedAt: null,
          path: null,
          caseId: null,
          artifactId: 'task-2-report',
          trustLabel: 'promoted',
          notes: [],
          dualPromoteHint: '',
        }),
        now: () => new Date(now),
      },
    );

    // Fail closed: without NOUS_WORKER_DATABASE_URL or injected client/databaseUrl,
    // withNousEventClient returns no_database_url without side effects.
    assert.deepEqual(result, {
      ok: false,
      phase: 'transaction',
      error: 'achievement_transaction_failed',
    });
    assert.equal(probeAttempted, false, 'must never connect to NOUS_DATABASE_URL');
    assert.equal(existsSync(planPath), true, 'plan must remain untouched');
  } finally {
    await new Promise<void>((resolve) => dummyServer.close(() => resolve()));
    if (previousWorkerUrl === undefined) delete process.env.NOUS_WORKER_DATABASE_URL;
    else process.env.NOUS_WORKER_DATABASE_URL = previousWorkerUrl;
    if (previousDevUrl === undefined) delete process.env.NOUS_DATABASE_URL;
    else process.env.NOUS_DATABASE_URL = previousDevUrl;
  }
});

// ── REL-05: single-transaction QueryClient seam across checkpoint + appendEvent ──

test('REL-05: achieveLifecyclePlan with worker client commits checkpoint and event in one PG transaction', async () => {
  const root = workspaceRoot();
  const plans = join(root, 'projects', 'nous', 'nous-workspace', 'plans');
  mkdirSync(plans, { recursive: true });
  const planPath = join(plans, 'TX_ACHIEVE.md');
  writeFileSync(planPath, '# Single-tx plan\n', 'utf8');

  const calls: AchievementSqlCall[] = [];
  const client: QueryClient = atomicClient(calls);
  const worker = createAchievementWorkerDeps({
    nousRoot: root,
    artifactRegistry: { getCase: () => null },
    inspectEvidence: async () => ({
      ok: true,
      contract: 'evidence_inspect/v1',
      sourceType: 'evidence',
      freshness: 'fresh',
      claimClass: 'historical',
      maySupportClaim: true,
      mustRevalidate: true,
      recommendedCheckOrder: ['repo_status'],
      exists: true,
      promotedAt: null,
      path: null,
      caseId: null,
      artifactId: 'task-2-report',
      trustLabel: 'promoted',
      notes: [],
      dualPromoteHint: '',
    }),
    memory: {
      resolveProjectId: async () => 'project-uuid',
    },
    client,
    now: () => new Date(now),
  });

  const result = await achieveLifecyclePlan({ ...input(), planPath }, worker);

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.checkpointId, 'mem-atomic-1');
  assert.equal(result.eventId, '11');
  assert.equal(existsSync(planPath), false);
  const sql = calls.map((call) => call.sql.trim());
  const begin = sql.indexOf('BEGIN');
  const checkpointIdx = sql.findIndex((value) => value.includes('INSERT INTO memory_records'));
  const eventIdx = sql.findIndex((value) => value.includes('INSERT INTO nous_events'));
  const commit = sql.indexOf('COMMIT');
  assert.equal(sql.filter((value) => value === 'BEGIN').length, 1, 'must open exactly one transaction');
  assert.equal(sql.filter((value) => value === 'COMMIT').length, 1, 'must commit once');
  assert.equal(sql.includes('ROLLBACK'), false);
  assert.ok(begin >= 0 && begin < checkpointIdx && checkpointIdx < eventIdx && eventIdx < commit);
});

test('REL-05: achieveLifecyclePlan rolls back shared transaction when event append fails and leaves plan untouched', async () => {
  const root = workspaceRoot();
  const plans = join(root, 'projects', 'nous', 'nous-workspace', 'plans');
  mkdirSync(plans, { recursive: true });
  const planPath = join(plans, 'TX_ROLLBACK.md');
  writeFileSync(planPath, '# Rollback plan\n', 'utf8');

  const calls: AchievementSqlCall[] = [];
  const base = atomicClient(calls);
  const client: QueryClient = {
    async query(sql, params = []) {
      if (sql.includes('INSERT INTO nous_events')) {
        calls.push({ sql, params });
        throw new Error('simulated event write failure');
      }
      return base.query(sql, params);
    },
  };
  const worker = createAchievementWorkerDeps({
    nousRoot: root,
    artifactRegistry: { getCase: () => null },
    inspectEvidence: async () => ({
      ok: true,
      contract: 'evidence_inspect/v1',
      sourceType: 'evidence',
      freshness: 'fresh',
      claimClass: 'historical',
      maySupportClaim: true,
      mustRevalidate: true,
      recommendedCheckOrder: ['repo_status'],
      exists: true,
      promotedAt: null,
      path: null,
      caseId: null,
      artifactId: 'task-2-report',
      trustLabel: 'promoted',
      notes: [],
      dualPromoteHint: '',
    }),
    memory: {
      resolveProjectId: async () => 'project-uuid',
    },
    client,
    now: () => new Date(now),
  });

  const result = await achieveLifecyclePlan({ ...input(), planPath }, worker);

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.phase, 'event');
  assert.equal(calls.some(({ sql }) => sql.trim() === 'BEGIN'), true);
  assert.equal(calls.some(({ sql }) => sql.includes('INSERT INTO memory_records')), true);
  assert.equal(calls.some(({ sql }) => sql.trim() === 'ROLLBACK'), true);
  assert.equal(calls.some(({ sql }) => sql.trim() === 'COMMIT'), false);
  assert.equal(existsSync(planPath), true, 'plan file must not move when transaction rolls back');
});

test('REL-05: achieveLifecyclePlan rolls back both PG writes on movement failure and compensates move on COMMIT failure', async () => {
  const root = workspaceRoot();
  const plans = join(root, 'projects', 'nous', 'nous-workspace', 'plans');
  mkdirSync(plans, { recursive: true });
  const planPath = join(plans, 'TX_COMMIT_FAIL.md');
  writeFileSync(planPath, '# Commit failure plan\n', 'utf8');

  // 1) Movement failure rolls back checkpoint + event inside the single transaction.
  const moveFailSql: string[] = [];
  const receivedClients: Array<QueryClient | undefined> = [];
  const moveFailClient: QueryClient = {
    async query(sql) {
      moveFailSql.push(sql.trim());
      return { rows: [] };
    },
  };
  const moveFailResult = await achieveLifecyclePlan(
    input(),
    deps([], {
      checkpoint: async (_req, opts) => {
        receivedClients.push(opts?.client);
        return { ok: true, checkpointId: 'mem-tx-1', deduped: false, mustRevalidate: true };
      },
      appendEvent: async (_event, opts) => {
        receivedClients.push(opts?.client);
        return { ok: true, eventId: 'ev-tx-1', deduped: false };
      },
      movePlan: async () => ({ ok: false, error: 'move_denied' }),
    }),
    { client: moveFailClient },
  );
  assert.deepEqual(moveFailResult, {
    ok: false,
    phase: 'movement',
    error: 'move_denied',
    checkpointId: 'mem-tx-1',
  });
  assert.deepEqual(receivedClients, [moveFailClient, moveFailClient]);
  assert.deepEqual(moveFailSql, ['BEGIN', 'ROLLBACK']);

  // 2) COMMIT failure after plan move rolls back PG and compensates the file move.
  const commitFailCalls: AchievementSqlCall[] = [];
  const base = atomicClient(commitFailCalls);
  const commitFailClient: QueryClient = {
    async query(sql, params = []) {
      if (sql.trim() === 'COMMIT') {
        commitFailCalls.push({ sql, params });
        throw new Error('commit_lost_connection');
      }
      return base.query(sql, params);
    },
  };
  const worker = createAchievementWorkerDeps({
    nousRoot: root,
    artifactRegistry: { getCase: () => null },
    inspectEvidence: async () => ({
      ok: true,
      contract: 'evidence_inspect/v1',
      sourceType: 'evidence',
      freshness: 'fresh',
      claimClass: 'historical',
      maySupportClaim: true,
      mustRevalidate: true,
      recommendedCheckOrder: ['repo_status'],
      exists: true,
      promotedAt: null,
      path: null,
      caseId: null,
      artifactId: 'task-2-report',
      trustLabel: 'promoted',
      notes: [],
      dualPromoteHint: '',
    }),
    memory: {
      resolveProjectId: async () => 'project-uuid',
    },
    client: commitFailClient,
    now: () => new Date(now),
  });

  const commitFailResult = await achieveLifecyclePlan({ ...input(), planPath }, worker);
  assert.deepEqual(commitFailResult, {
    ok: false,
    phase: 'event',
    error: 'event_transaction_failed',
    checkpointId: 'mem-atomic-1',
    moveRolledBack: true,
  });
  assert.equal(commitFailCalls.some(({ sql }) => sql.trim() === 'ROLLBACK'), true);
  assert.equal(existsSync(planPath), true, 'plan file must be restored when COMMIT fails');
});