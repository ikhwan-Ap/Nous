import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, type AddressInfo } from 'node:net';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { after } from 'node:test';
import {
  achieveLifecyclePlan,
  achieveLifecyclePlanAtomic,
  createAchievementWorkerDeps,
  evaluateAchievement,
  repairPendingWorkspaceProjections,
  type AchievementDeps,
  type AchievementInput,
  type AtomicAchievementDeps,
  type QueryClient,
} from '../achievement.js';
import {
  movePlanToAchieved,
  rollbackAchievedPlan,
} from '../../persistence/artifact-lifecycle.js';
import {
  inspectEvidence,
  STALE_MS,
} from '../../persistence/evidence-inspect.js';
import type {
  MemoryCheckpointInput,
} from '../../persistence/memory-hybrid.js';
import type {
  DependencyFingerprint,
  EvidencePointer,
  LifecyclePlan,
  LifecycleEventEnvelope,
} from '../contracts.js';

const roots: string[] = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function workspaceRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'nous-achievement-'));
  roots.push(root);
  return root;
}

function sha256(contents: string): string {
  return createHash('sha256').update(contents).digest('hex');
}

function writeCanonicalArtifact(
  root: string,
  slug: string,
  kind: 'runtime' | 'nous-workspace',
  relPath: string,
  contents: string,
): { pointer: string; digest: string; sizeBytes: number; abs: string } {
  const abs = join(root, 'projects', slug, kind, ...relPath.split('/'));
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, contents);
  return {
    pointer: `nous://project/${slug}/${kind}/${encodeURIComponent(relPath)}`,
    digest: sha256(contents),
    sizeBytes: Buffer.byteLength(contents),
    abs,
  };
}

const now = '2026-08-14T12:00:00.000Z';
const pointer: EvidencePointer = {
  uri: 'artifact://task-2-report',
  trust: 'evidence',
  freshness: 'current',
  durable: true,
  maySupportCurrentState: true,
};

function plan(): LifecyclePlan {
  return {
    schemaVersion: '1',
    planId: 'nous-lifecycle',
    planVersion: 'v1',
    state: 'verified',
    requirements: [{ requirementId: 'req-1', title: 'Achievement' }],
    acceptanceCriteria: [{
      acceptanceId: 'acc-1',
      requirementId: 'req-1',
      required: true,
      closureClass: 'deterministic',
      status: 'verified',
      approvalStatus: 'not_required',
      blockers: [],
      evidence: [pointer],
    }],
  };
}

function fingerprint(
  kind: DependencyFingerprint['kind'],
  ref: string,
  digest = 'a'.repeat(64),
): DependencyFingerprint {
  return { kind, ref, digest, observedAt: now };
}

function input(): AchievementInput {
  const dependencies = [
    fingerprint('plan_version', 'nous-lifecycle@v1'),
    fingerprint('evidence', pointer.uri),
  ];
  return {
    projectId: 'nous',
    projectSlug: 'nous',
    sessionId: 'session-1',
    generation: 2,
    currentPlanVersion: 'v1',
    plan: plan(),
    expectedDependencies: dependencies,
    currentDependencies: structuredClone(dependencies),
    planPath: 'projects/nous/nous-workspace/plans/NOUS_LIFECYCLE_MVP.md',
  };
}

function deps(
  calls: string[],
  overrides: Partial<AchievementDeps> = {},
): AchievementDeps {
  return {
    inspectPointer: async (value) => ({
      ok: true,
      pointer: value,
      checkpointRef: { artifactId: 'task-2-report' },
      mustRevalidate: true,
    }),
    checkpoint: async (request) => {
      calls.push(`checkpoint:${request.idempotencyKey}`);
      return {
        ok: true,
        checkpointId: 'mem-1',
        deduped: false,
        mustRevalidate: true,
      };
    },
    movePlan: async () => {
      calls.push('move');
      return { ok: true, status: 'moved' };
    },
    rollbackPlanMove: async () => {
      calls.push('rollback-move');
      return { ok: true };
    },
    appendEvent: async (event) => {
      calls.push(`event:${event.idempotencyKey}`);
      return { ok: true, eventId: 'event-1', deduped: false };
    },
    now: () => new Date(now),
    ...overrides,
  };
}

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

// ── Defect 3: idempotency identity bound to canonicalized dependency snapshot ─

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

type AchievementSqlCall = { sql: string; params: unknown[] };

function projectedState(overrides: Partial<{ generation: number; state: LifecyclePlan['state'] }> = {}) {
  const projectedPlan = plan();
  projectedPlan.state = overrides.state ?? 'verified';
  return {
    schemaVersion: '1',
    projectId: 'nous',
    lastEventId: '10',
    plans: {
      'nous-lifecycle@v1': {
        plan: projectedPlan,
        lastEventId: '10',
        lastGeneration: overrides.generation ?? 2,
      },
    },
    tasks: {},
    hostSessions: {},
  };
}

function atomicClient(
  calls: AchievementSqlCall[],
  projection = projectedState(),
): { query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }> } {
  const created = new Date(now);
  return {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes('FROM lifecycle_projection_state')) {
        return { rows: [{ state: projection, last_event_id: '10' }] };
      }
      if (sql.includes('INSERT INTO memory_records')) {
        return { rows: [{ id: 'mem-atomic-1' }], rowCount: 1 };
      }
      if (sql.includes('SELECT * FROM memory_records')) {
        return {
          rows: [{
            id: 'mem-atomic-1', project_slug: 'nous', project_id: 'project-uuid',
            kind: 'checkpoint', content: String(params[0] ?? ''),
            evidence_ref: { artifactId: 'task-2-report' },
            trust_tier: 'checkpoint_pointer', session_id: 'session-1',
            metadata: {}, forgotten_at: null, created_at: created, updated_at: created,
          }],
        };
      }
      if (sql.includes('INSERT INTO nous_events')) {
        return { rows: [{ id: '11' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
  };
}

function atomicDeps(
  root: string,
  client: ReturnType<typeof atomicClient>,
): AtomicAchievementDeps {
  return {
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
  };
}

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
