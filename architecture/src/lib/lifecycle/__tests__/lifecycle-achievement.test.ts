import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import test, { after } from 'node:test';
import {
  achieveLifecyclePlan,
  createAchievementWorkerDeps,
  evaluateAchievement,
  type AchievementDeps,
} from '../achievement.js';
import {
  movePlanToAchieved,
  rollbackAchievedPlan,
} from '../../persistence/artifact-lifecycle.js';
import {
  inspectEvidence,
  STALE_MS,
} from '../../persistence/evidence-inspect.js';
import type { LifecyclePlan } from '../contracts.js';
import {
  workspaceRoot,
  getAchievementRoots,
  sha256,
  writeCanonicalArtifact,
  now,
  pointer,
  plan,
  fingerprint,
  input,
  deps,
} from './lifecycle-achievement.fixtures.js';

after(() => {
  for (const root of getAchievementRoots()) rmSync(root, { recursive: true, force: true });
});
test('bounded plan movement is idempotent and reversible inside one project workspace', () => {
  const root = workspaceRoot();
  const plans = join(root, 'projects', 'nous', 'nous-workspace', 'plans');
  mkdirSync(plans, { recursive: true });
  const source = join(plans, 'PLAN.md');
  writeFileSync(source, '# Plan\n', 'utf8');

  const moved = movePlanToAchieved(root, 'nous', source);
  assert.equal(moved.ok, true);
  if (!moved.ok) return;
  assert.equal(moved.status, 'moved');
  assert.equal(existsSync(source), false);
  assert.equal(readFileSync(moved.destination, 'utf8'), '# Plan\n');

  const replay = movePlanToAchieved(root, 'nous', source);
  assert.deepEqual(replay, {
    ok: true,
    status: 'already_moved',
    destination: moved.destination,
  });

  assert.deepEqual(rollbackAchievedPlan(root, 'nous', source), { ok: true });
  assert.equal(readFileSync(source, 'utf8'), '# Plan\n');
  assert.equal(existsSync(moved.destination), false);

  const relative = movePlanToAchieved(
    root,
    'nous',
    'projects/nous/nous-workspace/plans/PLAN.md',
  );
  assert.equal(relative.ok, true);
  if (!relative.ok) return;
  writeFileSync(source, '# Plan\n', 'utf8');
  const duplicate = movePlanToAchieved(root, 'nous', source);
  assert.equal(duplicate.ok, true);
  assert.equal(existsSync(source), false);
});

test('bounded plan movement rejects traversal and conflicting destinations', () => {
  const root = workspaceRoot();
  const plans = join(root, 'projects', 'nous', 'nous-workspace', 'plans');
  const achieved = join(root, 'projects', 'nous', 'nous-workspace', 'achieved');
  mkdirSync(plans, { recursive: true });
  mkdirSync(achieved, { recursive: true });
  const source = join(plans, 'PLAN.md');
  writeFileSync(source, 'source', 'utf8');
  writeFileSync(join(achieved, 'PLAN.md'), 'different', 'utf8');

  assert.deepEqual(movePlanToAchieved(root, 'nous', source), {
    ok: false,
    error: 'achievement_destination_conflict',
  });
  assert.deepEqual(
    movePlanToAchieved(root, 'nous', join(root, 'outside.md')),
    { ok: false, error: 'plan_path_outside_active_workspace' },
  );
});

test('production achievement adapter delegates to existing boundary primitives', async () => {
  const root = workspaceRoot();
  const plans = join(root, 'projects', 'nous', 'nous-workspace', 'plans');
  mkdirSync(plans, { recursive: true });
  const source = join(plans, 'PLAN.md');
  writeFileSync(source, '# Plan\n', 'utf8');
  const calls: string[] = [];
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
    memoryCheckpoint: async (request) => {
      calls.push(`checkpoint:${request.idempotencyKey}`);
      return {
        ok: true,
        record: { id: 'mem-1' },
        deduped: false,
        evidenceInspect: { mustRevalidate: true },
      } as never;
    },
    appendNousEvent: async (event) => {
      calls.push(`event:${event.type}`);
      return { ok: true, status: 'success', eventId: 'event-1', event };
    },
    now: () => new Date(now),
  });

  const result = await achieveLifecyclePlan({
    ...input(),
    planPath: source,
  }, worker);
  assert.equal(result.ok, true);
  assert.deepEqual(calls.map((call) => call.split(':')[0]), [
    'checkpoint',
    'event',
  ]);
  assert.equal(existsSync(source), false);
});

test('production achievement adapter maps frozen pointer URI forms exactly', async () => {
  const inspected: Array<Record<string, unknown>> = [];
  const worker = createAchievementWorkerDeps({
    nousRoot: workspaceRoot(),
    artifactRegistry: { getCase: () => null },
    inspectEvidence: async (request) => {
      inspected.push(request);
      return {
        ok: true,
        freshness: 'fresh',
        exists: true,
        mustRevalidate: true,
      } as never;
    },
    memoryCheckpoint: async () => {
      throw new Error('must_not_checkpoint');
    },
    appendNousEvent: async () => {
      throw new Error('must_not_append');
    },
  });

  const artifact = await worker.inspectPointer({
    ...pointer,
    uri: 'artifact://art-1',
  }, 'nous');
  const registeredArtifact = await worker.inspectPointer({
    ...pointer,
    uri: 'artifact://R004-verdict',
  }, 'nous');
  const nous = await worker.inspectPointer({
    ...pointer,
    uri: 'nous://nous/evidence/lifecycle/task-2.md',
  }, 'nous');
  assert.equal(artifact.ok, true);
  assert.equal(registeredArtifact.ok, true);
  assert.equal(nous.ok, true);
  assert.deepEqual(inspected, [
    { artifactId: 'art-1', claimClass: 'historical', projectSlug: 'nous' },
    { artifactId: 'R004-verdict', claimClass: 'historical', projectSlug: 'nous' },
    {
      path: 'projects/nous/runtime/evidence/lifecycle/task-2.md',
      claimClass: 'historical',
      projectSlug: 'nous',
    },
  ]);
});

test('production artifact:// pointer inspects with trusted AchievementInput.projectSlug and satisfies current evidence', async () => {
  const root = workspaceRoot();
  const file = writeCanonicalArtifact(
    root,
    'alpha',
    'runtime',
    'evidence/final-report.md',
    'promoted-bytes\n',
  );
  const inspected: Array<Record<string, unknown>> = [];
  const worker = createAchievementWorkerDeps({
    nousRoot: root,
    artifactRegistry: { getCase: () => null },
    lookupArtifact: async () => ({
      id: 'task-2-report',
      path: file.pointer,
      digest: file.digest,
      sizeBytes: file.sizeBytes,
      lifecycleState: 'promoted',
      promotedAt: now,
      createdAt: now,
      updatedAt: now,
      projectSlug: 'alpha',
      metadata: { trustLabel: 'promoted' },
    }),
    inspectEvidence: async (request, deps) => {
      inspected.push(request);
      return inspectEvidence(request, deps);
    },
    memoryCheckpoint: async () => {
      throw new Error('must_not_checkpoint');
    },
    appendNousEvent: async () => {
      throw new Error('must_not_append');
    },
    now: () => new Date(now),
  });

  const result = await evaluateAchievement({
    ...input(),
    projectId: 'lifecycle-alpha',
    projectSlug: 'alpha',
  }, worker);

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(inspected, [
    { artifactId: 'task-2-report', claimClass: 'historical', projectSlug: 'alpha' },
  ]);
  assert.equal(result.checkpointRef.artifactId, 'task-2-report');
});

test('production artifact:// pointer fails closed when trusted projectSlug is missing or cross-bound', async () => {
  const root = workspaceRoot();
  const file = writeCanonicalArtifact(
    root,
    'alpha',
    'runtime',
    'evidence/final-report.md',
    'promoted-bytes\n',
  );
  const lookup = async () => ({
    id: 'task-2-report',
    path: file.pointer,
    digest: file.digest,
    sizeBytes: file.sizeBytes,
    lifecycleState: 'promoted',
    promotedAt: now,
    createdAt: now,
    updatedAt: now,
    projectSlug: 'alpha',
    metadata: { trustLabel: 'promoted' },
  });
  const inspected: Array<Record<string, unknown>> = [];
  const worker = createAchievementWorkerDeps({
    nousRoot: root,
    artifactRegistry: { getCase: () => null },
    lookupArtifact: lookup,
    inspectEvidence: async (request, deps) => {
      inspected.push(request);
      return inspectEvidence(request, deps);
    },
    now: () => new Date(now),
  });

  const missingSlug = await evaluateAchievement({
    ...input(),
    projectId: 'lifecycle-alpha',
    projectSlug: '',
  }, worker);
  const crossBound = await evaluateAchievement({
    ...input(),
    projectId: 'lifecycle-alpha',
    projectSlug: 'other',
  }, worker);

  assert.deepEqual(missingSlug, {
    ok: false,
    error: 'evidence_not_current:artifact://task-2-report',
  });
  assert.deepEqual(crossBound, {
    ok: false,
    error: 'evidence_not_current:artifact://task-2-report',
  });
  assert.deepEqual(inspected, [
    { artifactId: 'task-2-report', claimClass: 'historical', projectSlug: '' },
    { artifactId: 'task-2-report', claimClass: 'historical', projectSlug: 'other' },
  ]);
});

test('production achievement adapter rejects pointer schemes it cannot resolve', async () => {
  const worker = createAchievementWorkerDeps({
    nousRoot: workspaceRoot(),
    artifactRegistry: { getCase: () => null },
    inspectEvidence: async () => {
      throw new Error('must_not_inspect');
    },
    memoryCheckpoint: async () => {
      throw new Error('must_not_checkpoint');
    },
    appendNousEvent: async () => {
      throw new Error('must_not_append');
    },
  });
  assert.deepEqual(await worker.inspectPointer({
    ...pointer,
    uri: 'omni-rewind://run-1/0',
  }, 'nous'), { ok: false, error: 'unsupported_achievement_pointer:omni-rewind' });
});

test('achievement gate requires a verified current plan and matching dependencies', async () => {
  const notVerified = input();
  notVerified.plan.state = 'active';
  assert.deepEqual(await evaluateAchievement(notVerified, deps([])), {
    ok: false,
    error: 'plan_not_verified',
  });

  const oldVersion = input();
  oldVersion.currentPlanVersion = 'v2';
  assert.deepEqual(await evaluateAchievement(oldVersion, deps([])), {
    ok: false,
    error: 'plan_version_not_current',
  });

  const optionalBlocked = input();
  optionalBlocked.plan.acceptanceCriteria.push({
    acceptanceId: 'acc-optional',
    requirementId: 'req-1',
    required: false,
    closureClass: 'deterministic',
    status: 'open',
    approvalStatus: 'not_required',
    blockers: ['upstream-open'],
    evidence: [],
  });
  assert.deepEqual(await evaluateAchievement(optionalBlocked, deps([])), {
    ok: false,
    error: 'plan_has_open_blockers',
  });

  const mismatch = input();
  mismatch.currentDependencies[1].digest = 'b'.repeat(64);
  assert.deepEqual(await evaluateAchievement(mismatch, deps([])), {
    ok: false,
    error: 'dependency_fingerprint_mismatch:evidence:artifact://task-2-report',
  });

  const stale = input();
  const result = await evaluateAchievement(stale, deps([], {
    inspectPointer: async () => ({ ok: false, error: 'evidence_stale' }),
  }));
  assert.deepEqual(result, { ok: false, error: 'evidence_stale' });
});

test('first achievement checkpoints, moves, then emits one achieved plan event', async () => {
  const calls: string[] = [];
  let checkpointRequest: Parameters<AchievementDeps['checkpoint']>[0] | undefined;
  let event: Parameters<AchievementDeps['appendEvent']>[0] | undefined;
  const result = await achieveLifecyclePlan(input(), deps(calls, {
    checkpoint: async (request) => {
      checkpointRequest = request;
      calls.push(`checkpoint:${request.idempotencyKey}`);
      return { ok: true, checkpointId: 'mem-1', deduped: false, mustRevalidate: true };
    },
    appendEvent: async (value) => {
      event = value;
      calls.push(`event:${value.idempotencyKey}`);
      return { ok: true, eventId: 'event-1', deduped: false };
    },
  }));

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(calls.map((call) => call.split(':')[0]), [
    'checkpoint',
    'move',
    'event',
  ]);
  assert.equal(result.checkpointId, 'mem-1');
  assert.equal(result.eventId, 'event-1');
  assert.equal(result.mustRevalidate, true);
  assert.match(
    checkpointRequest?.content ?? '',
    /nous-lifecycle@v1 verified snapshot; live revalidation required before achievement/,
  );
  assert.doesNotMatch(checkpointRequest?.content ?? '', /\bachieved\b/i);
  assert.deepEqual(checkpointRequest?.pointers, [pointer.uri]);
  assert.equal(checkpointRequest?.mustRevalidate, true);
  assert.equal(event?.type, 'lifecycle:plan:upserted');
  assert.equal((event?.payload.plan as LifecyclePlan).state, 'achieved');
  assert.deepEqual(event?.payload.checkpoint, { id: 'mem-1' });
});

test('checkpoint or move failure remains retryable and never emits achieved', async () => {
  const checkpointCalls: string[] = [];
  const checkpointFailure = await achieveLifecyclePlan(input(), deps(checkpointCalls, {
    checkpoint: async () => ({ ok: false, error: 'checkpoint_down' }),
  }));
  assert.deepEqual(checkpointFailure, {
    ok: false,
    phase: 'checkpoint',
    error: 'checkpoint_down',
  });
  assert.deepEqual(checkpointCalls, []);

  const moveCalls: string[] = [];
  const moveFailure = await achieveLifecyclePlan(input(), deps(moveCalls, {
    movePlan: async () => ({ ok: false, error: 'move_denied' }),
  }));
  assert.deepEqual(moveFailure, {
    ok: false,
    phase: 'movement',
    error: 'move_denied',
    checkpointId: 'mem-1',
  });
  assert.equal(moveCalls.some((call) => call.startsWith('event:')), false);
});

test('event failure compensates the plan move and replay keeps stable keys', async () => {
  const calls: string[] = [];
  const keys: string[] = [];
  const failure = await achieveLifecyclePlan(input(), deps(calls, {
    checkpoint: async (request) => {
      keys.push(request.idempotencyKey);
      return { ok: true, checkpointId: 'mem-1', deduped: true, mustRevalidate: true };
    },
    appendEvent: async (event) => {
      keys.push(event.idempotencyKey);
      return { ok: false, error: 'event_down' };
    },
  }));
  assert.deepEqual(failure, {
    ok: false,
    phase: 'event',
    error: 'event_down',
    checkpointId: 'mem-1',
    moveRolledBack: true,
  });
  assert.deepEqual(calls, ['move', 'rollback-move']);

  const replayCalls: string[] = [];
  const replayKeys: string[] = [];
  const replay = await achieveLifecyclePlan(input(), deps(replayCalls, {
    checkpoint: async (request) => {
      replayKeys.push(request.idempotencyKey);
      return { ok: true, checkpointId: 'mem-1', deduped: true, mustRevalidate: true };
    },
    movePlan: async () => {
      replayCalls.push('move');
      return { ok: true, status: 'already_moved' };
    },
    appendEvent: async (event) => {
      replayKeys.push(event.idempotencyKey);
      return { ok: true, eventId: 'event-1', deduped: true };
    },
  }));
  assert.equal(replay.ok, true);
  assert.deepEqual(replayKeys, keys);
  assert.equal(replayCalls.length, 1);
});

// ── Defect 1: fail closed for every non-closed approval state ─────────────

test('rejected approval status fails closed with plan_has_open_approvals', async () => {
  const rejected = input();
  rejected.plan.acceptanceCriteria[0].approvalStatus = 'rejected';
  assert.deepEqual(await evaluateAchievement(rejected, deps([])), {
    ok: false,
    error: 'plan_has_open_approvals',
  });
});

test('pending approval status still fails closed', async () => {
  const pending = input();
  pending.plan.acceptanceCriteria[0].approvalStatus = 'pending';
  assert.deepEqual(await evaluateAchievement(pending, deps([])), {
    ok: false,
    error: 'plan_has_open_approvals',
  });
});

// ── Defect 2: bounded git revision inspection + real nous:// evidence ────

test('production achievement adapter resolves git pointers via injected revision resolver', async () => {
  const resolved = await createAchievementWorkerDeps({
    nousRoot: workspaceRoot(),
    artifactRegistry: { getCase: () => null },
    resolveGitRevision: async (revision) => {
      if (revision !== 'a1b2c3d4e5f6') return { ok: false, error: 'git_revision_not_found' };
      return { ok: true, revision: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2' };
    },
  }).inspectPointer({
    ...pointer,
    uri: 'git://a1b2c3d4e5f6',
  }, 'nous');
  assert.equal(resolved.ok, true);
  if (!resolved.ok) return;
  assert.equal(resolved.mustRevalidate, true);
  assert.equal(
    resolved.checkpointRef.gitRevision,
    'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
  );
});

test('production achievement adapter validates git revision syntax without invoking git', async () => {
  let invoked = false;
  const worker = createAchievementWorkerDeps({
    nousRoot: workspaceRoot(),
    artifactRegistry: { getCase: () => null },
    resolveGitRevision: async () => {
      invoked = true;
      return { ok: true, revision: 'a'.repeat(40) };
    },
  });
  assert.deepEqual(await worker.inspectPointer({
    ...pointer,
    uri: 'git://;rm -rf /',
  }, 'nous'), { ok: false, error: 'invalid_git_revision:format' });
  assert.equal(invoked, false);
});

test('nous:// pointer rejects a forged promotion marker without an authoritative case', async () => {
  const root = workspaceRoot();
  const evidenceDir = join(
    root,
    'projects',
    'nous',
    'runtime',
    'evidence',
    'composer',
    '.registry',
    'R001',
    'evidence',
  );
  mkdirSync(evidenceDir, { recursive: true });
  writeFileSync(join(evidenceDir, 'manifest.json'), '{"status":"promoted"}\n', 'utf8');

  const worker = createAchievementWorkerDeps({
    nousRoot: root,
    artifactRegistry: { getCase: () => null },
  });

  assert.deepEqual(await worker.inspectPointer({
    ...pointer,
    uri: 'nous://nous/evidence/composer/.registry/R001/evidence/manifest.json',
  }, 'nous'), {
    ok: false,
    error: 'evidence_not_current:nous://nous/evidence/composer/.registry/R001/evidence/manifest.json',
  });
});

test('nous:// pointer rejects raw generated advisor draft under runtime/evidence', async () => {
  const root = workspaceRoot();
  const advisorDir = join(root, 'projects', 'nous', 'runtime', 'evidence', 'advisor', 'job-1');
  mkdirSync(advisorDir, { recursive: true });
  writeFileSync(join(advisorDir, 'architect_draft.md'), '# raw advisor draft\n', 'utf8');

  const worker = createAchievementWorkerDeps({
    nousRoot: root,
    artifactRegistry: { getCase: () => null },
  });

  const result = await worker.inspectPointer({
    ...pointer,
    uri: 'nous://nous/evidence/advisor/job-1/architect_draft.md',
  }, 'nous');
  assert.deepEqual(result, {
    ok: false,
    error: 'evidence_not_current:nous://nous/evidence/advisor/job-1/architect_draft.md',
  });
});

test('nous:// pointer rejects draft composer case evidence directory and arbitrary files in it', async () => {
  const root = workspaceRoot();
  const caseId = 'R001';
  const evidenceDir = join(root, 'projects', 'nous', 'runtime', 'evidence', 'composer', '.registry', caseId, 'evidence');
  mkdirSync(evidenceDir, { recursive: true });
  assert.equal(existsSync(evidenceDir), true);
  writeFileSync(join(evidenceDir, 'draft.md'), '# draft\n', 'utf8');

  const worker = createAchievementWorkerDeps({
    nousRoot: root,
    artifactRegistry: { getCase: () => ({
      caseId,
      questionDigest: `sha256:${'a'.repeat(64)}`,
      projectSlug: 'nous',
      status: 'draft',
      currentRole: null,
      artifacts: [],
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
    }) },
  });

  const bareDir = await worker.inspectPointer({
    ...pointer,
    uri: `nous://nous/evidence/composer/.registry/${caseId}/evidence`,
  }, 'nous');
  assert.equal(bareDir.ok, false);
  if (!bareDir.ok) {
    assert.match(bareDir.error, /evidence_not_current/);
  }

  const arbitrary = await worker.inspectPointer({
    ...pointer,
    uri: `nous://nous/evidence/composer/.registry/${caseId}/evidence/draft.md`,
  }, 'nous');
  assert.equal(arbitrary.ok, false);
  if (!arbitrary.ok) {
    assert.match(arbitrary.error, /evidence_not_current/);
  }
});

test('nous:// pointer rejects stale and missing runtime evidence through the real inspector', async () => {
  const root = workspaceRoot();
  const evidenceDir = join(root, 'projects', 'nous', 'runtime', 'evidence', 'lifecycle');
  mkdirSync(evidenceDir, { recursive: true });
  const staleFile = join(evidenceDir, 'stale.md');
  writeFileSync(staleFile, '# Stale evidence\n', 'utf8');
  const staleTime = new Date(Date.now() - STALE_MS - 60_000);
  utimesSync(staleFile, staleTime, staleTime);

  const worker = createAchievementWorkerDeps({
    nousRoot: root,
    artifactRegistry: { getCase: () => null },
  });

  const stale = await worker.inspectPointer({
    ...pointer,
    uri: 'nous://nous/evidence/lifecycle/stale.md',
  }, 'nous');
  assert.deepEqual(stale, {
    ok: false,
    error: 'evidence_not_current:nous://nous/evidence/lifecycle/stale.md',
  });

  const missing = await worker.inspectPointer({
    ...pointer,
    uri: 'nous://nous/evidence/lifecycle/missing.md',
  }, 'nous');
  assert.deepEqual(missing, {
    ok: false,
    error: 'evidence_not_current:nous://nous/evidence/lifecycle/missing.md',
  });
});