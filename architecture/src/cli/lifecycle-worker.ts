#!/usr/bin/env npx tsx
/** One-shot CLI; the host or external scheduler owns repetition. */
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import dotenv from 'dotenv';
import { projectPendingLifecycleEvents } from '../lib/events/subscribers/host-event-projector.js';
import { repairPendingWorkspaceProjections } from '../lib/lifecycle/achievement.js';
import { projectPendingDecisionInvalidations } from '../lib/lifecycle/decision-invalidation-worker.js';
import { projectPendingMilestones } from '../lib/lifecycle/milestone-worker.js';
import { projectPendingRetention } from '../lib/lifecycle/retention-worker.js';
import { projectPendingPayloadDeletion } from '../lib/lifecycle/payload-janitor.js';
import { projectPendingGraphifySchedule } from '../lib/lifecycle/graphify-schedule-worker.js';
import { publishPreparedGraphify } from '../lib/lifecycle/graphify-publication-worker.js';
import { projectPendingMainResume } from '../lib/lifecycle/main-resume-worker.js';
import { projectPendingOrientation } from '../lib/lifecycle/orientation-projection-worker.js';
import {
  runEvidencePublicationOnce,
  runEvidenceRecoveryOnce,
} from '../lib/evidence/publication-worker.js';
import { projectPendingKnowledgeEligibility } from '../lib/knowledge/eligible-worker.js';
import { projectPendingKnowledgeFreshness } from '../lib/knowledge/reconciliation-worker.js';
import { projectPendingKnowledgePublications } from '../lib/knowledge/publication-bridge-worker.js';
import { resolveOrientationKnowledgeOverview } from '../lib/knowledge/orientation-overview.js';
import { composeMandatoryOrientationProjection } from '../lib/context/mandatory-orientation-projection.js';
import { projectRoot } from '../lib/core/domain.js';
import { normalizeProjectSlug } from '../lib/persistence/project-ensure.js';

export type LifecycleWorkerLane =
  | 'projection'
  | 'invalidation'
  | 'workspace_projection'
  | 'milestone'
  | 'retention'
  | 'payload_janitor'
  | 'graphify_schedule'
  | 'graphify_publication'
  | 'main_resume'
  | 'orientation_projection'
  // W. Two lanes rather than one because they answer different questions and
  // must be schedulable apart: `evidence_publication` is forward completion
  // only (finalize what is already verified, quarantine nothing), while
  // `evidence_recovery` is the grading pass that republishes or quarantines.
  // A routinely scheduled lane must never be the thing that marks a body
  // poison, which is exactly what merging them would produce.
  | 'evidence_publication'
  | 'evidence_recovery'
  | 'knowledge'
  // K3-B. Publishes admitted candidates a machine may attribute, and holds the
  // ones a person must still decide. The one scheduled lane that writes
  // authority, which it may do only because it mints no reviewer identity for
  // itself: see `publication-bridge-worker.ts`.
  | 'knowledge_publication'
  // K3 durable freshness. Separate from `knowledge` because they answer
  // different questions and must be schedulable apart: `knowledge` admits NEW
  // eligible work, while this lane recomputes what already-committed dependency
  // state implies about records that are already durable. It ratifies nothing.
  | 'knowledge_reconciliation';

export type LifecycleWorkerDeps = {
  projectLifecycle: typeof projectPendingLifecycleEvents;
  projectInvalidations: typeof projectPendingDecisionInvalidations;
  repairWorkspace: typeof repairPendingWorkspaceProjections;
  projectMilestones: typeof projectPendingMilestones;
  projectRetention: typeof projectPendingRetention;
  projectPayloadJanitor: typeof projectPendingPayloadDeletion;
  projectGraphifySchedule: typeof projectPendingGraphifySchedule;
  projectGraphifyPublication: typeof publishPreparedGraphify;
  projectMainResume: typeof projectPendingMainResume;
  projectOrientation: typeof projectPendingOrientation;
  projectEvidencePublication: typeof runEvidencePublicationOnce;
  projectEvidenceRecovery: typeof runEvidenceRecoveryOnce;
  projectKnowledge: typeof projectPendingKnowledgeEligibility;
  projectKnowledgePublication: typeof projectPendingKnowledgePublications;
  projectKnowledgeReconciliation: typeof projectPendingKnowledgeFreshness;
  /**
   * K4. Builds the bounded knowledge overview the orientation worker publishes.
   *
   * Injected as a dependency rather than called inline so the orientation lane
   * stays testable without a knowledge fixture, and so the lifecycle worker
   * never imports the resolution graph into its own decision path. It is
   * default-off inside the resolver itself, so an unconfigured deployment gets
   * exactly today's behavior.
   */
  resolveKnowledgeOverview: typeof resolveOrientationKnowledgeOverview;
  /**
   * K5. Compiles the mandatory orientation the projection worker publishes.
   *
   * Injected for the same reasons the K4 resolver is: the lane stays testable
   * without a ledger fixture, and the worker never imports the context
   * compilation graph into its own decision path. It is default-off inside the
   * composer itself, so an unconfigured deployment gets exactly today's
   * behavior and issues zero mandatory-context statements.
   */
  composeMandatoryOrientation: typeof composeMandatoryOrientationProjection;
};

type LifecycleWorkerLaneResult = {
  lane: LifecycleWorkerLane;
  /**
   * `degraded` = the lane committed and made progress, but skipped at least one
   * poison event. It is deliberately distinct from `failed` (no progress, retry)
   * and from `ok` — a fully quarantined batch must never look healthy.
   */
  status: 'ok' | 'degraded' | 'failed';
  workUnits: number;
  /** Count of events quarantined this batch. Omitted when zero. */
  quarantined?: number;
  /** The lane stopped early on a transient condition and did not drain. */
  halted?: boolean;
  errorCode?: 'lane_exception';
};

export type LifecycleWorkerResult =
  | { ok: true; lanes: LifecycleWorkerLaneResult[] }
  | { ok: false; error: string; lanes: LifecycleWorkerLaneResult[] };

const DEFAULT_DEPS: LifecycleWorkerDeps = {
  projectLifecycle: projectPendingLifecycleEvents,
  projectInvalidations: projectPendingDecisionInvalidations,
  repairWorkspace: repairPendingWorkspaceProjections,
  projectMilestones: projectPendingMilestones,
  projectRetention: projectPendingRetention,
  projectPayloadJanitor: projectPendingPayloadDeletion,
  projectGraphifySchedule: projectPendingGraphifySchedule,
  projectGraphifyPublication: publishPreparedGraphify,
  projectMainResume: projectPendingMainResume,
  projectOrientation: projectPendingOrientation,
  projectEvidencePublication: runEvidencePublicationOnce,
  projectEvidenceRecovery: runEvidenceRecoveryOnce,
  projectKnowledge: projectPendingKnowledgeEligibility,
  projectKnowledgePublication: projectPendingKnowledgePublications,
  projectKnowledgeReconciliation: projectPendingKnowledgeFreshness,
  resolveKnowledgeOverview: resolveOrientationKnowledgeOverview,
  composeMandatoryOrientation: composeMandatoryOrientationProjection,
};
export const LANES: LifecycleWorkerLane[] = [
  'projection',
  'invalidation',
  'workspace_projection',
  'milestone',
  'retention',
  'payload_janitor',
  'graphify_schedule',
  'graphify_publication',
  'orientation_projection',
  'main_resume',
  // Publication BEFORE recovery: completing an already-verified body is the
  // cheap, non-destructive resolution, so anything the forward lane can settle
  // never reaches the grading pass at all.
  'evidence_publication',
  'evidence_recovery',
  // Runs late: it consumes eligible events the promotion path emitted, so a
  // pass that just admitted evidence can enqueue it without waiting a cycle.
  'knowledge',
  // K3-B, and AFTER `knowledge` for the same reason: a candidate admitted
  // earlier in this pass can reach authority in the same drain instead of
  // waiting a cycle. It must stay BEFORE `knowledge_reconciliation`, which
  // grades the freshness of what is already durable — a publication written
  // after that lane ran would go a full cycle without a freshness verdict.
  'knowledge_publication',
  // K3, and AFTER `invalidation` on purpose. That lane is what marks a
  // knowledge dependent `stale_requires_revalidation` when its governing
  // decision moves; this one reads that verdict and persists what it implies
  // about freshness. Running it earlier in the same pass would recompute
  // against the PREVIOUS state and record a record as current microseconds
  // before the invalidation lane staled it — exactly the window a consumer
  // would read.
  //
  // The ordering is not merely a latency preference. Parent-summary staleness
  // works by comparing the current composition against a PRESERVED baseline
  // that only moves when the parent is regenerated, so a pass that captures a
  // baseline before dependency state has settled writes a durable premise that
  // later passes keep honoring. A mis-ordered lane is therefore not
  // self-correcting on the next cycle.
  'knowledge_reconciliation',
];

/** Exhaustive typed lane-handler registry. Source-of-truth boundary for #472. */
type LaneHandler = (deps: LifecycleWorkerDeps, input: {
  databaseUrl: string;
  nousRoot: string;
  projectId: string;
  registeredProjectSlug: string;
  limit: number;
}) => Promise<LifecycleWorkerLaneResult>;

const LANE_HANDLERS: Record<LifecycleWorkerLane, LaneHandler> = {
  projection: async (deps, input) => {
    const result = await deps.projectLifecycle({
      databaseUrl: input.databaseUrl,
      limit: input.limit,
    });
    // A lane holding behind an unsettled watermark does zero work, exactly
    // like an idle one. Surface `halted` so an operator can tell "nothing
    // to do" from "waiting on commit visibility".
    return {
      lane: 'projection',
      status: result.ok ? 'ok' : 'failed',
      workUnits: result.ok ? result.eventsProcessed : 0,
      ...(result.ok && result.halted ? { halted: true } : {}),
    };
  },
  invalidation: async (deps, input) => {
    const result = await deps.projectInvalidations({
      projectId: input.projectId,
      databaseUrl: input.databaseUrl,
      limit: input.limit,
    });
    // Quarantined events are dead-lettered, not applied. Reporting only
    // `ok` + eventsProcessed made a batch that dead-lettered EVERY event
    // look like healthy throughput. Surface the count, and mark a run that
    // quarantined anything as degraded so it is visibly not a clean pass.
    //
    // `halted` is equally invisible otherwise: a lane waiting on an
    // unsettled watermark, or stopped at a supersession whose predecessor
    // never arrives, reports zero work — identical to an idle lane. An
    // operator must be able to tell "nothing to do" from "stuck".
    return {
      lane: 'invalidation',
      status: result.ok ? (result.quarantined > 0 || result.halted ? 'degraded' : 'ok') : 'failed',
      workUnits: result.ok ? result.eventsProcessed : 0,
      ...(result.ok ? { quarantined: result.quarantined, halted: result.halted } : {}),
    };
  },
  workspace_projection: async (deps, input) => {
    const result = await deps.repairWorkspace({
      nousRoot: input.nousRoot,
      databaseUrl: input.databaseUrl,
      limit: input.limit,
    });
    return {
      lane: 'workspace_projection',
      status: result.ok && result.failed === 0 ? 'ok' : 'failed',
      workUnits: result.ok ? result.repaired : 0,
    };
  },
  milestone: async (deps, input) => {
    const result = await deps.projectMilestones({
      projectId: input.projectId,
      databaseUrl: input.databaseUrl,
      limit: input.limit,
    });
    const quarantined = result.ok ? result.quarantined : 0;
    return {
      lane: 'milestone',
      status: !result.ok ? 'failed' : quarantined > 0 ? 'degraded' : 'ok',
      workUnits: result.ok ? result.eventsProcessed : 0,
      ...(quarantined > 0 ? { quarantined } : {}),
      ...(result.ok && result.halted ? { halted: true } : {}),
    };
  },
  retention: async (deps, input) => {
    const result = await deps.projectRetention({
      projectId: input.projectId,
      databaseUrl: input.databaseUrl,
      limit: input.limit,
    });
    return {
      lane: 'retention',
      status: result.ok ? 'ok' : 'failed',
      workUnits: result.ok ? result.scanned : 0,
    };
  },
  payload_janitor: async (deps, input) => {
    // Path-bound containment is keyed by the REGISTERED slug, never the
    // lifecycle event/state projectId.
    const result = await deps.projectPayloadJanitor({
      projectId: input.registeredProjectSlug,
      nousRoot: input.nousRoot,
      databaseUrl: input.databaseUrl,
      limit: input.limit,
    });
    return {
      lane: 'payload_janitor',
      status: result.ok ? 'ok' : 'failed',
      workUnits: result.ok ? result.payloadsDeleted + result.payloadsAlreadyAbsent : 0,
    };
  },
  graphify_schedule: async (deps, input) => {
    if (!ID_RE.test(input.projectId)) {
      return { lane: 'graphify_schedule', status: 'failed', workUnits: 0 };
    }
    const sourceRoot = projectRoot(input.registeredProjectSlug) ?? '';
    const result = await deps.projectGraphifySchedule({
      lifecycleProjectId: input.projectId,
      registeredProjectSlug: input.registeredProjectSlug,
      nousRoot: input.nousRoot,
      sourceRoot,
      databaseUrl: input.databaseUrl,
      limit: input.limit,
    });
    return {
      lane: 'graphify_schedule',
      status: result.ok ? 'ok' : 'failed',
      workUnits: result.ok ? result.workUnits : 0,
    };
  },
  graphify_publication: async (deps, input) => {
    if (!ID_RE.test(input.projectId)) {
      return { lane: 'graphify_publication', status: 'failed', workUnits: 0 };
    }
    const result = await deps.projectGraphifyPublication({
      lifecycleProjectId: input.projectId,
      registeredProjectSlug: input.registeredProjectSlug,
      nousRoot: input.nousRoot,
      databaseUrl: input.databaseUrl,
      limit: input.limit,
    });
    return {
      lane: 'graphify_publication',
      status: result.ok ? 'ok' : 'failed',
      workUnits: result.ok ? result.workUnits : 0,
    };
  },
  orientation_projection: async (deps, input) => {
    // K4. The overview is built HERE, before delivery, because the
    // orientation worker sits on the SessionStart path and K4 requires that
    // path to inject "only a precomputed bounded orientation projection".
    // The worker therefore resolves nothing; it receives a finished value.
    //
    // Fail-soft on purpose, and only here. Orientation is lifecycle
    // continuity; the overview is an OPTIONAL, non-authoritative summary
    // that ratifies nothing and widens no permission. A knowledge lane that
    // is unreachable, unregistered, or simply switched off must not make
    // lifecycle orientation unavailable — so a refusal degrades to the same
    // `null` the manifest already publishes today, and the lane proceeds.
    let resolvedOverview: {
      overview: unknown;
      knowledgeProjectId: string;
      listingTruncated: boolean;
    } | null = null;
    try {
      resolvedOverview = await deps.resolveKnowledgeOverview({
        databaseUrl: input.databaseUrl,
        // Lifecycle identity is TEXT and stays TEXT. The caller resolves the
        // REGISTERED SLUG to the durable `projects.id` itself and returns
        // that binding alongside the body; the two identifier spaces are
        // never required to be equal.
        lifecycleProjectId: input.projectId,
        registeredProjectSlug: input.registeredProjectSlug,
      });
    } catch {
      resolvedOverview = null;
    }
    // K5. Compiled AFTER the overview, because the composer maps that
    // already-resolved overview into the P2 tier; composing first would
    // silently drop the whole tier the lane just paid to resolve.
    //
    // NOT fail-soft, and deliberately unlike the overview above. The
    // mandatory floor is the position a reader orients FROM — an active
    // task, its acceptance, its scope, its stop condition. A lane that
    // degraded a refusal to `null` would publish an orientation whose
    // mandatory contract had silently vanished, which is exactly the
    // truncated contract the ladder exists to prevent. So `false` fails the
    // lane and `projectOrientation` is never reached.
    let mandatoryOrientation: unknown = null;
    try {
      const composed = await deps.composeMandatoryOrientation({
        projectId: input.projectId,
        databaseUrl: input.databaseUrl,
      }, {
        knowledgeOverview: resolvedOverview?.overview,
      });
      if (composed === false) {
        return { lane: 'orientation_projection', status: 'failed', workUnits: 0 };
      }
      mandatoryOrientation = composed;
    } catch {
      return { lane: 'orientation_projection', status: 'failed', workUnits: 0 };
    }
    const result = await deps.projectOrientation({
      projectId: input.projectId,
      registeredProjectSlug: input.registeredProjectSlug,
      nousRoot: input.nousRoot,
      databaseUrl: input.databaseUrl,
      knowledgeOverview: resolvedOverview?.overview,
      knowledgeProjectId: resolvedOverview?.knowledgeProjectId,
      knowledgeListingTruncated: resolvedOverview?.listingTruncated,
      mandatoryOrientation,
    });
    return {
      lane: 'orientation_projection',
      status: result.ok ? 'ok' : 'failed',
      workUnits: result.ok ? result.workUnits : 0,
    };
  },
  main_resume: async (deps, input) => {
    const result = await deps.projectMainResume({
      projectId: input.projectId,
      registeredProjectSlug: input.registeredProjectSlug,
      databaseUrl: input.databaseUrl,
    });
    return {
      lane: 'main_resume',
      status: result.ok ? 'ok' : 'failed',
      workUnits: result.ok ? result.workUnits : 0,
    };
  },
  evidence_publication: async (deps, input) => {
    const result = await deps.projectEvidencePublication({
      nousRoot: input.nousRoot,
      projectId: input.projectId,
      projectSlug: input.registeredProjectSlug,
      limit: input.limit,
    }, { databaseUrl: input.databaseUrl });
    const quarantined = result.ok ? result.quarantined : 0;
    return {
      lane: 'evidence_publication',
      status: !result.ok ? 'failed' : quarantined > 0 ? 'degraded' : 'ok',
      workUnits: result.ok ? result.finalized : 0,
      ...(quarantined > 0 ? { quarantined } : {}),
      ...(result.ok && (result.remaining > 0 || result.deferred > 0) ? { halted: true } : {}),
    };
  },
  evidence_recovery: async (deps, input) => {
    const result = await deps.projectEvidenceRecovery({
      nousRoot: input.nousRoot,
      projectId: input.projectId,
      projectSlug: input.registeredProjectSlug,
      limit: input.limit,
    }, { databaseUrl: input.databaseUrl });
    const quarantined = result.ok ? result.quarantined : 0;
    return {
      lane: 'evidence_recovery',
      status: !result.ok ? 'failed' : quarantined > 0 ? 'degraded' : 'ok',
      workUnits: result.ok ? result.finalized : 0,
      ...(quarantined > 0 ? { quarantined } : {}),
      ...(result.ok && (result.remaining > 0 || result.deferred > 0) ? { halted: true } : {}),
    };
  },
  knowledge: async (deps, input) => {
    const result = await deps.projectKnowledge({
      databaseUrl: input.databaseUrl,
      registeredProjectSlug: input.registeredProjectSlug,
      limit: input.limit,
    });
    const quarantined = result.ok ? result.quarantined : 0;
    return {
      lane: 'knowledge',
      status: !result.ok ? 'failed' : quarantined > 0 ? 'degraded' : 'ok',
      workUnits: result.ok ? result.workUnits : 0,
      ...(quarantined > 0 ? { quarantined } : {}),
    };
  },
  knowledge_publication: async (deps, input) => {
    const result = await deps.projectKnowledgePublication({
      databaseUrl: input.databaseUrl,
      registeredProjectSlug: input.registeredProjectSlug,
      limit: input.limit,
    });
    // `held` is deliberately NOT surfaced as degradation: a candidate awaiting
    // a person is the review gate working. `failed` is — the rules admitted it
    // and the publication gate refused it, which means the two disagree.
    return {
      lane: 'knowledge_publication',
      status: !result.ok ? 'failed' : result.status,
      workUnits: result.ok ? result.workUnits : 0,
      ...(result.ok && result.truncated ? { halted: true } : {}),
    };
  },
  knowledge_reconciliation: async (deps, input) => {
    const result = await deps.projectKnowledgeReconciliation({
      databaseUrl: input.databaseUrl,
      registeredProjectSlug: input.registeredProjectSlug,
      limit: input.limit,
    });
    const degradedCount = result.ok ? result.degraded : 0;
    return {
      lane: 'knowledge_reconciliation',
      status: !result.ok ? 'failed' : degradedCount > 0 ? 'degraded' : 'ok',
      workUnits: result.ok ? result.workUnits : 0,
      ...(result.ok && result.truncated ? { halted: true } : {}),
    };
  },
};

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;

export async function runLifecycleWorkerOnce(
  input: {
    databaseUrl: string;
    nousRoot: string;
    projectId: string;
    registeredProjectSlug?: string;
    lane: LifecycleWorkerLane | 'all';
    limit: number;
  },
  deps: LifecycleWorkerDeps = DEFAULT_DEPS,
): Promise<LifecycleWorkerResult> {
  if (!input.databaseUrl) {
    return { ok: false, error: 'no_database_url', lanes: [] };
  }
  const requiresLifecycleId = input.lane === 'graphify_schedule'
    || input.lane === 'graphify_publication'
    || input.lane === 'main_resume'
    || input.lane === 'orientation_projection'
    || input.lane === 'evidence_publication'
    || input.lane === 'evidence_recovery'
    || input.lane === 'all';
  const projectId = input.projectId ?? '';
  if (
    !input.nousRoot
    || (requiresLifecycleId && !ID_RE.test(projectId))
    || (!requiresLifecycleId && input.lane !== 'all' && projectId !== '' && !ID_RE.test(projectId))
    || (input.lane !== 'all' && !LANES.includes(input.lane))
  ) return { ok: false, error: 'invalid_worker_input', lanes: [] };

  const needsSlug = input.lane === 'all'
    || input.lane === 'graphify_schedule'
    || input.lane === 'graphify_publication'
    || input.lane === 'payload_janitor'
    || input.lane === 'main_resume'
    || input.lane === 'orientation_projection'
    || input.lane === 'evidence_publication'
    || input.lane === 'evidence_recovery'
    || input.lane === 'knowledge'
    || input.lane === 'knowledge_publication'
    || input.lane === 'knowledge_reconciliation';
  let registeredProjectSlug = '';
  if (needsSlug && input.registeredProjectSlug) {
    try {
      registeredProjectSlug = normalizeProjectSlug(input.registeredProjectSlug);
    } catch {
      return { ok: false, error: 'invalid_worker_input', lanes: [] };
    }
  }
  if (needsSlug && !registeredProjectSlug) {
    return { ok: false, error: 'invalid_worker_input', lanes: [] };
  }

  const limit = Math.max(1, Math.min(
    Number.isSafeInteger(input.limit) ? input.limit : 100,
    500,
  ));
  const selected = input.lane === 'all' ? LANES : [input.lane];
  const lanes: LifecycleWorkerLaneResult[] = [];

  // Typed exhaustive dispatcher using LANE_HANDLERS registry (#472)
  for (const lane of selected) {
    try {
      lanes.push(await LANE_HANDLERS[lane](deps, {
        databaseUrl: input.databaseUrl,
        nousRoot: input.nousRoot,
        projectId,
        registeredProjectSlug,
        limit,
      }));
    } catch {
      lanes.push({ lane, status: 'failed', workUnits: 0, errorCode: 'lane_exception' });
    }
  }
  const crashed = lanes.some((lane) => lane.errorCode === 'lane_exception');
  const anyFailed = lanes.some((lane) => lane.status === 'failed');
  if (crashed || anyFailed) {
    return { ok: false, error: crashed ? 'lifecycle_worker_crashed' : 'lifecycle_worker_failed', lanes };
  }
  // `degraded` keeps ok=true: the run made correct, committed progress and the
  // scheduler should not treat it as a failure to retry. The signal lives in
  // the lane rows so a quarantine storm is visible rather than silent.
  return { ok: true, lanes };
}

function parseArgs(args: string[]): {
  lane: LifecycleWorkerLane | 'all';
  limit: number;
} | null {
  let lane: LifecycleWorkerLane | 'all' = 'all';
  let limit = 100;
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    const value = args[index + 1];
    if (flag === '--lane' && value && (value === 'all' || LANES.includes(value as LifecycleWorkerLane))) {
      lane = value as LifecycleWorkerLane | 'all';
      index += 1;
    } else if (flag === '--limit' && value && /^\d+$/.test(value) && Number(value) > 0) {
      limit = Number(value);
      index += 1;
    } else {
      return null;
    }
  }
  return { lane, limit };
}

export async function runLifecycleWorkerCli(
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  deps: LifecycleWorkerDeps = DEFAULT_DEPS,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const parsed = parseArgs(args);
  if (!parsed) {
    return {
      exitCode: 2,
      stdout: '',
      stderr: 'lifecycle_worker_failed:invalid_arguments\n',
    };
  }
  const lifecycleProjectId = env.NOUS_PROJECT_ID ?? '';
  const registeredProjectSlug = env.NOUS_PROJECT_SLUG ?? '';
  // The knowledge lanes need only the registered slug: they resolve projects.id
  // themselves and never consume the TEXT lifecycle id. Checked separately
  // rather than folded into the condition below, which also demands a
  // lifecycle id.
  if (
    (parsed.lane === 'knowledge'
      || parsed.lane === 'knowledge_publication'
      || parsed.lane === 'knowledge_reconciliation')
    && !registeredProjectSlug
  ) {
    return {
      exitCode: 1,
      stdout: '{"ok":false,"error":"invalid_worker_input","lanes":[]}\n',
      stderr: '',
    };
  }
  if ((parsed.lane === 'graphify_schedule' || parsed.lane === 'graphify_publication' || parsed.lane === 'main_resume' || parsed.lane === 'orientation_projection' || parsed.lane === 'evidence_publication' || parsed.lane === 'evidence_recovery') && (!lifecycleProjectId || !registeredProjectSlug)) {
    return {
      exitCode: 1,
      stdout: '{"ok":false,"error":"invalid_worker_input","lanes":[]}\n',
      stderr: '',
    };
  }
  if (parsed.lane === 'all' && (!lifecycleProjectId || !registeredProjectSlug)) {
    return {
      exitCode: 1,
      stdout: '{"ok":false,"error":"invalid_worker_input","lanes":[]}\n',
      stderr: '',
    };
  }
  const result = await runLifecycleWorkerOnce({
    // Isolation guard: the worker only accepts an explicitly worker-scoped URL.
    // It must never inherit the shared developer NOUS_DATABASE_URL from .env.
    databaseUrl: env.NOUS_WORKER_DATABASE_URL ?? '',
    nousRoot: env.NOUS_ROOT ?? '',
    // lifecycleProjectId is the TEXT key for events/state/lock.
    // registeredProjectSlug is used only for source root + bundle path + janitor containment.
    projectId: lifecycleProjectId || (parsed.lane === 'graphify_schedule' ? '' : registeredProjectSlug),
    registeredProjectSlug,
    ...parsed,
  }, deps);
  return {
    exitCode: result.ok ? 0 : 1,
    stdout: `${JSON.stringify(result)}\n`,
    stderr: '',
  };
}

async function main(): Promise<void> {
  dotenv.config({
    path: resolve(process.env.NOUS_ROOT ?? process.cwd(), '.env'),
    quiet: true,
  });
  const output = await runLifecycleWorkerCli(process.argv.slice(2));
  if (output.stdout) process.stdout.write(output.stdout);
  if (output.stderr) process.stderr.write(output.stderr);
  process.exitCode = output.exitCode;
}

if (
  process.argv[1]
  && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])
) void main();
