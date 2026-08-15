import { createHash } from 'node:crypto';
import { appendHermesEvent } from '../events/store.js';
import type { EventPersistResult } from '../events/types.js';
import {
  movePlanToAchieved,
  rollbackAchievedPlan,
} from '../persistence/artifact-lifecycle.js';
import {
  inspectEvidence,
  type EvidenceInspectDeps,
  type EvidenceInspectResult,
} from '../persistence/evidence-inspect.js';
import {
  memoryCheckpoint,
  type MemoryHybridDeps,
  type MemoryCheckpointInput,
} from '../persistence/memory-hybrid.js';
import { resolveGitRevision as nativeResolveGitRevision } from '../security/repo-tools.js';
import {
  validateDependencyFingerprint,
  validateEventEnvelope,
  validateLifecyclePlan,
  type DependencyFingerprint,
  type EvidencePointer,
  type LifecycleEventEnvelope,
  type LifecyclePlan,
} from './contracts.js';

export type AchievementInput = {
  projectId: string;
  projectSlug: string;
  sessionId: string;
  generation: number;
  currentPlanVersion: string;
  plan: LifecyclePlan;
  expectedDependencies: DependencyFingerprint[];
  currentDependencies: DependencyFingerprint[];
  planPath: string;
};

export type AchievementCheckpointRequest = {
  idempotencyKey: string;
  projectSlug: string;
  sessionId: string;
  content: string;
  pointers: string[];
  checkpointRef: Record<string, string>;
  mustRevalidate: true;
  metadata: Record<string, unknown>;
};

export type AchievementDeps = {
  inspectPointer(pointer: EvidencePointer): Promise<
    | {
        ok: true;
        pointer: EvidencePointer;
        checkpointRef: Record<string, string>;
        mustRevalidate: true;
      }
    | { ok: false; error: string }
  >;
  checkpoint(request: AchievementCheckpointRequest): Promise<
    | {
        ok: true;
        checkpointId: string;
        deduped: boolean;
        mustRevalidate: true;
      }
    | { ok: false; error: string }
  >;
  movePlan(input: {
    projectSlug: string;
    planPath: string;
  }): Promise<
    | { ok: true; status: 'moved' | 'already_moved' }
    | { ok: false; error: string }
  >;
  rollbackPlanMove(input: {
    projectSlug: string;
    planPath: string;
  }): Promise<{ ok: true } | { ok: false; error: string }>;
  appendEvent(event: LifecycleEventEnvelope): Promise<
    | { ok: true; eventId: string; deduped: boolean }
    | { ok: false; error: string }
  >;
  now?: () => Date;
};

export type AchievementWorkerDeps = {
  hermesRoot: string;
  artifactRegistry: EvidenceInspectDeps['artifactRegistry'];
  lookupArtifact?: EvidenceInspectDeps['lookupArtifact'];
  inspectEvidence?: typeof inspectEvidence;
  resolveGitRevision?: (revision: string) => Promise<
    { ok: true; revision: string } | { ok: false; error: string }
  >;
  memoryCheckpoint?: (
    input: MemoryCheckpointInput,
    deps: MemoryHybridDeps,
  ) => ReturnType<typeof memoryCheckpoint>;
  appendHermesEvent?: (
    event: LifecycleEventEnvelope,
  ) => Promise<EventPersistResult>;
  memory?: Pick<MemoryHybridDeps, 'getPool' | 'resolveProjectId'>;
  now?: () => Date;
};

function pointerInput(pointer: EvidencePointer):
  | { input: { path?: string; caseId?: string; artifactId?: string }; checkpointRef: Record<string, string> }
  | null {
  const match = /^(artifact|case|nous):\/\/(.+)$/.exec(pointer.uri);
  if (!match) return null;
  const value = match[2];
  if (match[1] === 'artifact') {
    return { input: { artifactId: value }, checkpointRef: { artifactId: value } };
  }
  if (match[1] === 'case') {
    const caseId = value.split('/')[0];
    if (!caseId) return null;
    return { input: { caseId }, checkpointRef: { caseId } };
  }
  if (match[1] === 'nous') {
    let path: string;
    if (value.startsWith('projects/')) {
      path = value;
    } else {
      const slash = value.indexOf('/');
      if (slash < 0) return null;
      const slug = value.slice(0, slash);
      const rest = value.slice(slash + 1);
      path = `projects/${slug}/runtime/${rest}`;
    }
    return { input: { path }, checkpointRef: { path } };
  }
  return null;
}

export function createAchievementWorkerDeps(
  deps: AchievementWorkerDeps,
): AchievementDeps {
  const inspect = deps.inspectEvidence ?? inspectEvidence;
  const checkpoint = deps.memoryCheckpoint ?? memoryCheckpoint;
  const append = deps.appendHermesEvent ?? appendHermesEvent;
  const resolveGitRev = deps.resolveGitRevision ?? (async (revision: string) => {
    const result = nativeResolveGitRevision(deps.hermesRoot, revision);
    if (!result.ok) return result;
    return { ok: true, revision: result.revision };
  });
  return {
    inspectPointer: async (pointer) => {
      const gitMatch = /^git:\/\/([0-9a-fA-F]{7,64})$/.exec(pointer.uri);
      if (gitMatch) {
        const resolved = await resolveGitRev(gitMatch[1]);
        if (!resolved.ok) return resolved;
        return {
          ok: true,
          pointer,
          checkpointRef: { gitRevision: resolved.revision },
          mustRevalidate: true,
        };
      }
      if (pointer.uri.startsWith('git://')) {
        return { ok: false, error: 'invalid_git_revision:format' };
      }
      const parsed = pointerInput(pointer);
      if (!parsed) {
        const scheme = pointer.uri.split('://', 1)[0] || 'unknown';
        return { ok: false, error: `unsupported_achievement_pointer:${scheme}` };
      }
      const result: EvidenceInspectResult = await inspect(
        { ...parsed.input, claimClass: 'historical' },
        {
          hermesRoot: deps.hermesRoot,
          artifactRegistry: deps.artifactRegistry,
          lookupArtifact: deps.lookupArtifact,
          now: deps.now?.(),
        },
      );
      if (!result.exists || result.freshness !== 'fresh' || result.mustRevalidate !== true) {
        return {
          ok: false,
          error: `evidence_not_current:${pointer.uri}`,
        };
      }
      return {
        ok: true,
        pointer,
        checkpointRef: parsed.checkpointRef,
        mustRevalidate: true,
      };
    },
    checkpoint: async (request) => {
      const result = await checkpoint({
        idempotencyKey: request.idempotencyKey,
        projectSlug: request.projectSlug,
        sessionId: request.sessionId,
        content: request.content,
        ...request.checkpointRef,
        recordClass: 'briefing',
        metadata: {
          ...request.metadata,
          evidencePointers: request.pointers,
          mustRevalidate: true,
        },
      }, {
        hermesRoot: deps.hermesRoot,
        defaultProjectSlug: request.projectSlug,
        artifactRegistry: deps.artifactRegistry,
        lookupArtifact: deps.lookupArtifact,
        inspectEvidence: inspect,
        resolveGitRevision: resolveGitRev,
        now: deps.now,
        ...deps.memory,
      });
      if (!result.ok) return { ok: false, error: result.error };
      return {
        ok: true,
        checkpointId: result.record.id,
        deduped: result.deduped,
        mustRevalidate: true,
      };
    },
    movePlan: async ({ projectSlug, planPath }) =>
      movePlanToAchieved(deps.hermesRoot, projectSlug, planPath),
    rollbackPlanMove: async ({ projectSlug, planPath }) =>
      rollbackAchievedPlan(deps.hermesRoot, projectSlug, planPath),
    appendEvent: async (event) => {
      const result = await append(event);
      if (!result.ok) return { ok: false, error: result.error };
      return {
        ok: true,
        eventId: result.eventId,
        deduped: result.status === 'deduped',
      };
    },
    now: deps.now,
  };
}

type AchievementGate = {
  ok: true;
  pointers: EvidencePointer[];
  checkpointRef: Record<string, string>;
};

function achievementIdentity(input: AchievementInput): string {
  // Bind identity to the validated current dependency snapshot so changed
  // dependencies produce a new checkpoint/event key. Canonicalize by sorting
  // on (kind, ref) so reordered input arrays preserve identity.
  const canonical = [...input.currentDependencies]
    .sort((a, b) => {
      const ka = `${a.kind}:${a.ref}`;
      const kb = `${b.kind}:${b.ref}`;
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    })
    .map((d) => `${d.kind}:${d.ref}:${d.digest}`)
    .join('\0');
  return createHash('sha256')
    .update(`${input.projectId}\0${input.plan.planId}\0${input.plan.planVersion}\0${canonical}`)
    .digest('hex');
}

function dependencyKey(item: DependencyFingerprint): string {
  return `${item.kind}:${item.ref}`;
}

function validateDependencies(input: AchievementInput): string | null {
  const expected = new Map<string, DependencyFingerprint>();
  const current = new Map<string, DependencyFingerprint>();
  for (const [items, target] of [
    [input.expectedDependencies, expected],
    [input.currentDependencies, current],
  ] as const) {
    for (const item of items) {
      if (!validateDependencyFingerprint(item).ok) return 'invalid_dependency_fingerprint';
      const key = dependencyKey(item);
      if (target.has(key)) return `duplicate_dependency_fingerprint:${key}`;
      target.set(key, item);
    }
  }

  if (
    expected.get(`plan_version:${input.plan.planId}@${input.plan.planVersion}`)
      === undefined
  ) return 'missing_plan_version_fingerprint';

  const pointers = input.plan.acceptanceCriteria
    .filter((criterion) => criterion.required)
    .flatMap((criterion) => criterion.evidence);
  for (const pointer of pointers) {
    if (!expected.has(`evidence:${pointer.uri}`)) {
      return `missing_evidence_fingerprint:${pointer.uri}`;
    }
  }

  if (expected.size !== current.size) return 'dependency_fingerprint_set_mismatch';
  for (const [key, wanted] of expected) {
    const observed = current.get(key);
    if (!observed || observed.digest !== wanted.digest) {
      return `dependency_fingerprint_mismatch:${key}`;
    }
  }
  return null;
}

export async function evaluateAchievement(
  input: AchievementInput,
  deps: Pick<AchievementDeps, 'inspectPointer'>,
): Promise<AchievementGate | { ok: false; error: string }> {
  if (input.plan.state !== 'verified') return { ok: false, error: 'plan_not_verified' };
  if (input.currentPlanVersion !== input.plan.planVersion) {
    return { ok: false, error: 'plan_version_not_current' };
  }
  const validation = validateLifecyclePlan(input.plan);
  if (!validation.ok) {
    return {
      ok: false,
      error: validation.errors.map((item) => item.code).join(','),
    };
  }
  if (!Number.isSafeInteger(input.generation) || input.generation < 0) {
    return { ok: false, error: 'invalid_generation' };
  }
  if (input.plan.acceptanceCriteria.some(
    (criterion) => criterion.blockers.length > 0,
  )) return { ok: false, error: 'plan_has_open_blockers' };
  if (input.plan.acceptanceCriteria.some(
    (criterion) => criterion.approvalStatus !== 'approved' && criterion.approvalStatus !== 'not_required',
  )) return { ok: false, error: 'plan_has_open_approvals' };

  const dependencyError = validateDependencies(input);
  if (dependencyError) return { ok: false, error: dependencyError };

  const pointers = [
    ...new Map(
      input.plan.acceptanceCriteria
        .filter((criterion) => criterion.required)
        .flatMap((criterion) => criterion.evidence)
        .map((pointer) => [pointer.uri, pointer]),
    ).values(),
  ];
  let checkpointRef: Record<string, string> | null = null;
  for (const pointer of pointers) {
    const inspected = await deps.inspectPointer(pointer);
    if (!inspected.ok) return inspected;
    if (inspected.mustRevalidate !== true) {
      return { ok: false, error: `evidence_revalidation_contract_missing:${pointer.uri}` };
    }
    checkpointRef ??= inspected.checkpointRef;
  }
  if (!checkpointRef || Object.keys(checkpointRef).length === 0) {
    return { ok: false, error: 'checkpoint_pointer_missing' };
  }
  return { ok: true, pointers, checkpointRef };
}

export async function achieveLifecyclePlan(
  input: AchievementInput,
  deps: AchievementDeps,
): Promise<
  | {
      ok: true;
      eventId: string;
      checkpointId: string;
      eventDeduped: boolean;
      checkpointDeduped: boolean;
      mustRevalidate: true;
    }
  | {
      ok: false;
      phase: 'validation' | 'checkpoint' | 'movement' | 'event';
      error: string;
      checkpointId?: string;
      moveRolledBack?: boolean;
    }
> {
  const gate = await evaluateAchievement(input, deps);
  if (!gate.ok) return { ...gate, phase: 'validation' };

  const identity = achievementIdentity(input);
  const achievedPlan: LifecyclePlan = {
    ...structuredClone(input.plan),
    state: 'achieved',
  };
  const time = (deps.now ?? (() => new Date()))().toISOString();
  // Preflight the payload size before any side effect.  Use a placeholder
  // checkpoint id that is the maximum plausible length so the size check is
  // conservative.  The real checkpoint id is inserted for the final envelope.
  const preflightEnvelope: LifecycleEventEnvelope = {
    schemaVersion: '1',
    idempotencyKey: `achievement-event:${identity}`,
    projectId: input.projectId,
    sessionId: input.sessionId,
    hostEventId: `achievement:${identity}`,
    eventClass: 'ACTION_EVENT',
    source: 'nous-worker',
    type: 'lifecycle:plan:upserted',
    subject: { type: 'lifecycle_plan', id: input.plan.planId },
    generation: input.generation,
    trustLevel: 'canonical',
    correlationId: input.plan.planId,
    occurredAt: time,
    receivedAt: time,
    payload: {
      plan: achievedPlan,
      checkpoint: { id: 'x'.repeat(80) },
    },
  };

  const preflightValidation = validateEventEnvelope(preflightEnvelope);
  if (!preflightValidation.ok) {
    return {
      ok: false,
      phase: 'validation',
      error: preflightValidation.errors.map((item) => item.code).join(','),
    };
  }

  const checkpoint = await deps.checkpoint({
    idempotencyKey: `achievement-checkpoint:${identity}`,
    projectSlug: input.projectSlug,
    sessionId: input.sessionId,
    content: `${input.plan.planId}@${input.plan.planVersion} verified snapshot; live revalidation required before achievement.`,
    pointers: gate.pointers.map((pointer) => pointer.uri),
    checkpointRef: gate.checkpointRef,
    mustRevalidate: true,
    metadata: {
      planId: input.plan.planId,
      planVersion: input.plan.planVersion,
      dependencyFingerprints: input.currentDependencies.map((item) => ({
        kind: item.kind,
        ref: item.ref,
        digest: item.digest,
      })),
      claimsLivePass: false,
    },
  });
  if (!checkpoint.ok) {
    return { ok: false, phase: 'checkpoint', error: checkpoint.error };
  }
  if (checkpoint.mustRevalidate !== true) {
    return {
      ok: false,
      phase: 'checkpoint',
      error: 'checkpoint_revalidation_contract_missing',
    };
  }

  // Construct the exact final envelope with the real checkpoint ID and
  // re-validate before any irreversible side effect (movePlan).
  const finalEnvelope: LifecycleEventEnvelope = {
    ...preflightEnvelope,
    payload: {
      plan: achievedPlan,
      checkpoint: { id: checkpoint.checkpointId },
    },
  };
  const finalValidation = validateEventEnvelope(finalEnvelope);
  if (!finalValidation.ok) {
    return {
      ok: false,
      phase: 'checkpoint',
      error: finalValidation.errors.map((item) => item.code).join(','),
      checkpointId: checkpoint.checkpointId,
    };
  }

  const moved = await deps.movePlan({
    projectSlug: input.projectSlug,
    planPath: input.planPath,
  });
  if (!moved.ok) {
    return {
      ok: false,
      phase: 'movement',
      error: moved.error,
      checkpointId: checkpoint.checkpointId,
    };
  }

  // Append the exact validated envelope unmodified.
  const event = await deps.appendEvent(finalEnvelope);
  if (!event.ok) {
    const rollback = await deps.rollbackPlanMove({
      projectSlug: input.projectSlug,
      planPath: input.planPath,
    });
    return {
      ok: false,
      phase: 'event',
      error: event.error,
      checkpointId: checkpoint.checkpointId,
      moveRolledBack: rollback.ok,
    };
  }

  return {
    ok: true,
    eventId: event.eventId,
    checkpointId: checkpoint.checkpointId,
    eventDeduped: event.deduped,
    checkpointDeduped: checkpoint.deduped,
    mustRevalidate: true,
  };
}
