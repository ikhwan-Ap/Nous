import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  appendNousEvent,
  withNousEventClient,
} from '../events/store.js';
import {
  validStoredProjection,
  type LifecycleProjectionState,
} from '../events/subscribers/host-event-projector.js';
import type { EventPersistResult } from '../events/types.js';
import {
  movePlanToAchieved,
  rollbackAchievedPlan,
} from './plan-achievement-paths.js';
import {
  inspectEvidence,
  type EvidenceInspectDeps,
  type EvidenceInspectResult,
} from '../persistence/evidence-inspect.js';
import {
  insertValidatedMemoryCheckpointWithClient,
  memoryCheckpoint,
  type MemoryHybridDeps,
  type MemoryCheckpointInput,
  type MemoryQueryClient,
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

export type QueryClient = MemoryQueryClient;

export type AchievementDeps = {
  inspectPointer(pointer: EvidencePointer, projectSlug: string): Promise<
    | {
        ok: true;
        pointer: EvidencePointer;
        checkpointRef: Record<string, string>;
        mustRevalidate: true;
      }
    | { ok: false; error: string }
  >;
  checkpoint(
    request: AchievementCheckpointRequest,
    opts?: { client?: QueryClient },
  ): Promise<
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
  appendEvent(
    event: LifecycleEventEnvelope,
    opts?: { client?: QueryClient },
  ): Promise<
    | { ok: true; eventId: string; deduped: boolean }
    | { ok: false; error: string }
  >;
  /**
   * Optional PostgreSQL QueryClient (REL-05). When supplied, `achieveLifecyclePlan`
   * runs `checkpoint` and `appendEvent` inside a single `BEGIN`..`COMMIT`/`ROLLBACK`
   * transaction on this client so an event or plan-move failure never leaves an
   * orphaned checkpoint behind.
   */
  client?: QueryClient;
  now?: () => Date;
};

export type AchievementWorkerDeps = {
  nousRoot: string;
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
  appendNousEvent?: (
    event: LifecycleEventEnvelope,
    opts?: { client?: QueryClient },
  ) => Promise<EventPersistResult>;
  memory?: Pick<MemoryHybridDeps, 'getPool' | 'resolveProjectId'>;
  client?: QueryClient;
  now?: () => Date;
};

function pointerInput(pointer: EvidencePointer):
  | { input: { path?: string; caseId?: string; artifactId?: string }; checkpointRef: Record<string, string> }
  | null {
  const match = /^(artifact|nous):\/\/(.+)$/.exec(pointer.uri);
  if (!match) return null;
  const value = match[2];
  if (match[1] === 'artifact') {
    return { input: { artifactId: value }, checkpointRef: { artifactId: value } };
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
  const append = deps.appendNousEvent ?? appendNousEvent;
  const resolveGitRev = deps.resolveGitRevision ?? (async (revision: string) => {
    const result = nativeResolveGitRevision(deps.nousRoot, revision);
    if (!result.ok) return result;
    return { ok: true, revision: result.revision };
  });
  return {
    inspectPointer: async (pointer, projectSlug) => {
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
        { ...parsed.input, claimClass: 'historical', projectSlug },
        {
          nousRoot: deps.nousRoot,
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
    checkpoint: async (request, opts) => {
      const txClient = opts?.client ?? deps.client;
      if (txClient && !deps.memoryCheckpoint) {
        const inserted = await insertValidatedMemoryCheckpointWithClient({
          idempotencyKey: request.idempotencyKey,
          projectSlug: request.projectSlug,
          sessionId: request.sessionId,
          content: request.content,
          ...request.checkpointRef,
          evidenceFreshness: 'fresh',
          recordClass: 'briefing',
          metadata: {
            ...request.metadata,
            evidencePointers: request.pointers,
            mustRevalidate: true,
          },
        }, {
          nousRoot: deps.nousRoot,
          defaultProjectSlug: request.projectSlug,
          artifactRegistry: deps.artifactRegistry,
          lookupArtifact: deps.lookupArtifact,
          inspectEvidence: inspect,
          resolveGitRevision: resolveGitRev,
          resolveProjectId: deps.memory?.resolveProjectId,
          now: deps.now,
        }, txClient);
        if (!inserted.ok) return { ok: false, error: inserted.error };
        return {
          ok: true,
          checkpointId: inserted.record.id,
          deduped: inserted.deduped,
          mustRevalidate: true,
        };
      }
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
        nousRoot: deps.nousRoot,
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
      movePlanToAchieved(deps.nousRoot, projectSlug, planPath),
    rollbackPlanMove: async ({ projectSlug, planPath }) =>
      rollbackAchievedPlan(deps.nousRoot, projectSlug, planPath),
    appendEvent: async (event, opts) => {
      const txClient = opts?.client ?? deps.client;
      const result = txClient
        ? await append(event, { client: txClient })
        : await append(event);
      if (!result.ok) return { ok: false, error: result.error };
      return {
        ok: true,
        eventId: result.eventId,
        deduped: result.status === 'deduped',
      };
    },
    client: deps.client,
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
    const inspected = await deps.inspectPointer(pointer, input.projectSlug);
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

type AchievementQueryClient = QueryClient;

export type AtomicAchievementDeps = AchievementWorkerDeps & {
  databaseUrl?: string;
  client?: AchievementQueryClient;
};

type AtomicAchievementResult =
  | {
      ok: true;
      eventId: string;
      checkpointId: string;
      eventDeduped: boolean;
      checkpointDeduped: boolean;
      workspaceProjection: 'moved' | 'pending';
      projectionError?: string;
      mustRevalidate: true;
    }
  | {
      ok: false;
      phase: 'validation' | 'checkpoint' | 'event' | 'transaction';
      error: string;
    };

function achievementCheckpointRequest(
  input: AchievementInput,
  identity: string,
  gate: AchievementGate,
): AchievementCheckpointRequest {
  return {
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
  };
}

function achievedEnvelope(
  input: AchievementInput,
  identity: string,
  checkpointId: string,
  time: string,
): LifecycleEventEnvelope {
  return {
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
      plan: { ...structuredClone(input.plan), state: 'achieved' },
      checkpoint: { id: checkpointId },
    },
  };
}

function projectionValidationError(
  input: AchievementInput,
  row: Record<string, unknown> | undefined,
): string | null {
  if (!row) return 'lifecycle_projection_missing';
  const state = row.state;
  if (!validStoredProjection(state, input.projectId, row.last_event_id)) {
    return 'corrupt_lifecycle_projection';
  }
  const projected = (state as LifecycleProjectionState)
    .plans[`${input.plan.planId}@${input.plan.planVersion}`];
  if (!projected) return 'plan_version_not_current';
  if (projected.lastGeneration !== input.generation) return 'generation_stale';
  if (projected.plan.state !== 'verified') return 'plan_not_verified';
  if (!isDeepStrictEqual(projected.plan, input.plan)) return 'plan_snapshot_stale';
  return null;
}

export async function achieveLifecyclePlanAtomic(
  input: AchievementInput,
  deps: AtomicAchievementDeps,
): Promise<AtomicAchievementResult> {
  const worker = createAchievementWorkerDeps(deps);
  const gate = await evaluateAchievement(input, worker);
  if (!gate.ok) return { ...gate, phase: 'validation' };

  const identity = achievementIdentity(input);
  const request = achievementCheckpointRequest(input, identity, gate);
  const time = (deps.now ?? (() => new Date()))().toISOString();
  const preflight = validateEventEnvelope(achievedEnvelope(
    input,
    identity,
    'x'.repeat(80),
    time,
  ));
  if (!preflight.ok) {
    return {
      ok: false,
      phase: 'validation',
      error: preflight.errors.map((item) => item.code).join(','),
    };
  }

  const result = await withNousEventClient(async (client) => {
    await client.query('BEGIN');
    try {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('nous:lifecycle-achievement:v1'), hashtext($1))",
        [`${input.projectId}\0${input.plan.planId}`],
      );
      const projection = await client.query(
        `SELECT state, last_event_id::text AS last_event_id
         FROM lifecycle_projection_state
         WHERE project_id = $1
         FOR UPDATE`,
        [input.projectId],
      );
      const projectionError = projectionValidationError(input, projection.rows[0]);
      if (projectionError) throw new Error(`achievement_validation:${projectionError}`);

      const checkpoint = await insertValidatedMemoryCheckpointWithClient({
        ...request,
        ...request.checkpointRef,
        evidenceFreshness: 'fresh',
        recordClass: 'briefing',
        metadata: {
          ...request.metadata,
          evidencePointers: request.pointers,
          mustRevalidate: true,
        },
      }, {
        nousRoot: deps.nousRoot,
        defaultProjectSlug: input.projectSlug,
        artifactRegistry: deps.artifactRegistry,
        lookupArtifact: deps.lookupArtifact,
        resolveProjectId: deps.memory?.resolveProjectId,
        now: deps.now,
      }, client);
      if (!checkpoint.ok) {
        throw new Error(`achievement_checkpoint:${checkpoint.error}`);
      }

      const envelope = achievedEnvelope(
        input,
        identity,
        checkpoint.record.id,
        time,
      );
      const finalValidation = validateEventEnvelope(envelope);
      if (!finalValidation.ok) {
        throw new Error(`achievement_checkpoint:${finalValidation.errors.map(
          (item) => item.code,
        ).join(',')}`);
      }
      const event = await appendNousEvent(envelope, { client });
      if (!event.ok) throw new Error(`achievement_event:${event.error}`);

      await client.query(
        `INSERT INTO workspace_projection_pending (
           idempotency_key, project_id, project_slug, plan_id,
           plan_version, plan_path, event_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7::bigint)
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [
          `workspace-projection:${identity}`,
          input.projectId,
          input.projectSlug,
          input.plan.planId,
          input.plan.planVersion,
          input.planPath,
          event.eventId,
        ],
      );
      await client.query('COMMIT');
      return {
        checkpointId: checkpoint.record.id,
        checkpointDeduped: checkpoint.deduped,
        eventId: event.eventId,
        eventDeduped: event.status === 'deduped',
        projectionKey: `workspace-projection:${identity}`,
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }, deps.databaseUrl ?? process.env.NOUS_WORKER_DATABASE_URL ?? '', deps.client);

  if (!result.ok) {
    if (result.error.startsWith('achievement_validation:')) {
      return {
        ok: false,
        phase: 'validation',
        error: result.error.slice('achievement_validation:'.length),
      };
    }
    if (result.error.startsWith('achievement_checkpoint:')) {
      return {
        ok: false,
        phase: 'checkpoint',
        error: result.error.slice('achievement_checkpoint:'.length),
      };
    }
    if (result.error.startsWith('achievement_event:')) {
      return { ok: false, phase: 'event', error: 'event_append_failed' };
    }
    return { ok: false, phase: 'transaction', error: 'achievement_transaction_failed' };
  }

  const moved = await worker.movePlan({
    projectSlug: input.projectSlug,
    planPath: input.planPath,
  });
  if (moved.ok) {
    const acknowledged = await withNousEventClient(async (client) => {
      await client.query(
        `UPDATE workspace_projection_pending
         SET moved_at = clock_timestamp(), last_error = NULL
         WHERE idempotency_key = $1`,
        [result.value.projectionKey],
      );
    }, deps.databaseUrl ?? process.env.NOUS_WORKER_DATABASE_URL ?? '', deps.client);
    return acknowledged.ok
      ? {
          ok: true,
          ...result.value,
          workspaceProjection: 'moved',
          mustRevalidate: true,
        }
      : {
          ok: true,
          ...result.value,
          workspaceProjection: 'pending',
          projectionError: 'workspace_projection_ack_failed',
          mustRevalidate: true,
        };
  }

  await withNousEventClient(async (client) => {
    await client.query(
      `UPDATE workspace_projection_pending
       SET attempts = attempts + 1, last_error = $2
       WHERE idempotency_key = $1`,
      [result.value.projectionKey, moved.error],
    );
  }, deps.databaseUrl ?? process.env.NOUS_WORKER_DATABASE_URL ?? '', deps.client);
  return {
    ok: true,
    ...result.value,
    workspaceProjection: 'pending',
    projectionError: moved.error,
    mustRevalidate: true,
  };
}

export async function repairPendingWorkspaceProjections(
  deps: {
    nousRoot: string;
    databaseUrl?: string;
    client?: AchievementQueryClient;
    limit?: number;
  },
): Promise<
  | { ok: true; inspected: number; repaired: number; failed: number }
  | { ok: false; error: string }
> {
  const limit = Math.max(1, Math.min(deps.limit ?? 100, 500));
  const result = await withNousEventClient(async (client) => {
    await client.query('BEGIN');
    try {
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('nous:workspace-projection:v1'))",
      );
      const selected = await client.query(
        `SELECT idempotency_key, project_id, project_slug, plan_id,
                plan_version, plan_path, attempts
         FROM workspace_projection_pending
         WHERE moved_at IS NULL AND attempts < 10
         ORDER BY created_at ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [limit],
      );
      let repaired = 0;
      let failed = 0;
      for (const row of selected.rows) {
        const moved = movePlanToAchieved(
          deps.nousRoot,
          String(row.project_slug),
          String(row.plan_path),
        );
        if (moved.ok) {
          repaired += 1;
          await client.query(
            `UPDATE workspace_projection_pending
             SET moved_at = clock_timestamp(), last_error = NULL
             WHERE idempotency_key = $1`,
            [row.idempotency_key],
          );
        } else {
          failed += 1;
          await client.query(
            `UPDATE workspace_projection_pending
             SET attempts = attempts + 1, last_error = $2
             WHERE idempotency_key = $1`,
            [row.idempotency_key, moved.error],
          );
        }
      }
      await client.query('COMMIT');
      return { inspected: selected.rows.length, repaired, failed };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }, deps.databaseUrl ?? process.env.NOUS_WORKER_DATABASE_URL ?? '', deps.client);
  return result.ok
    ? { ok: true, ...result.value }
    : { ok: false, error: 'workspace_projection_repair_failed' };
}

export async function achieveLifecyclePlan(
  input: AchievementInput,
  deps: AchievementDeps,
  opts?: { client?: QueryClient },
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

  const checkpointRequest = achievementCheckpointRequest(input, identity, gate);
  const txClient = opts?.client ?? deps.client;
  if (txClient) {
    let txPhase: 'checkpoint' | 'movement' | 'event' = 'checkpoint';
    let checkpointId: string | undefined;
    let movedPlan = false;
    try {
      await txClient.query('BEGIN');
    } catch {
      return { ok: false, phase: 'checkpoint', error: 'checkpoint_transaction_failed' };
    }
    try {
      const checkpoint = await deps.checkpoint(checkpointRequest, { client: txClient });
      if (!checkpoint.ok) {
        await txClient.query('ROLLBACK').catch(() => undefined);
        return { ok: false, phase: 'checkpoint', error: checkpoint.error };
      }
      if (checkpoint.mustRevalidate !== true) {
        await txClient.query('ROLLBACK').catch(() => undefined);
        return {
          ok: false,
          phase: 'checkpoint',
          error: 'checkpoint_revalidation_contract_missing',
        };
      }
      checkpointId = checkpoint.checkpointId;

      const finalEnvelope: LifecycleEventEnvelope = {
        ...preflightEnvelope,
        payload: {
          plan: achievedPlan,
          checkpoint: { id: checkpoint.checkpointId },
        },
      };
      const finalValidation = validateEventEnvelope(finalEnvelope);
      if (!finalValidation.ok) {
        await txClient.query('ROLLBACK').catch(() => undefined);
        return {
          ok: false,
          phase: 'checkpoint',
          error: finalValidation.errors.map((item) => item.code).join(','),
          checkpointId: checkpoint.checkpointId,
        };
      }

      txPhase = 'event';
      const event = await deps.appendEvent(finalEnvelope, { client: txClient });
      if (!event.ok) {
        await txClient.query('ROLLBACK').catch(() => undefined);
        return {
          ok: false,
          phase: 'event',
          error: event.error,
          checkpointId: checkpoint.checkpointId,
        };
      }

      txPhase = 'movement';
      const moved = await deps.movePlan({
        projectSlug: input.projectSlug,
        planPath: input.planPath,
      });
      if (!moved.ok) {
        await txClient.query('ROLLBACK').catch(() => undefined);
        return {
          ok: false,
          phase: 'movement',
          error: moved.error,
          checkpointId: checkpoint.checkpointId,
        };
      }
      movedPlan = true;

      txPhase = 'event';
      await txClient.query('COMMIT');
      return {
        ok: true,
        eventId: event.eventId,
        checkpointId: checkpoint.checkpointId,
        eventDeduped: event.deduped,
        checkpointDeduped: checkpoint.deduped,
        mustRevalidate: true,
      };
    } catch {
      await txClient.query('ROLLBACK').catch(() => undefined);
      if (movedPlan) {
        const rollback = await deps.rollbackPlanMove({
          projectSlug: input.projectSlug,
          planPath: input.planPath,
        });
        return {
          ok: false,
          phase: txPhase,
          error: `${txPhase}_transaction_failed`,
          checkpointId,
          moveRolledBack: rollback.ok,
        };
      }
      return {
        ok: false,
        phase: txPhase,
        error: `${txPhase}_transaction_failed`,
        ...(checkpointId ? { checkpointId } : {}),
      };
    }
  }

  const checkpoint = await deps.checkpoint(checkpointRequest);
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
