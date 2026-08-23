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
  | 'orientation_projection';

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
};
const LANES: LifecycleWorkerLane[] = [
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
];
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
    || input.lane === 'orientation_projection';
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
  for (const lane of selected) {
    try {
      if (lane === 'projection') {
        const result = await deps.projectLifecycle({
          databaseUrl: input.databaseUrl,
          limit,
        });
        // A lane holding behind an unsettled watermark does zero work, exactly
        // like an idle one. Surface `halted` so an operator can tell "nothing
        // to do" from "waiting on commit visibility".
        lanes.push({
          lane,
          status: result.ok ? 'ok' : 'failed',
          workUnits: result.ok ? result.eventsProcessed : 0,
          ...(result.ok && result.halted ? { halted: true } : {}),
        });
      } else if (lane === 'invalidation') {
        const result = await deps.projectInvalidations({
          projectId: input.projectId,
          databaseUrl: input.databaseUrl,
          limit,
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
        lanes.push({
          lane,
          status: result.ok ? (result.quarantined > 0 || result.halted ? 'degraded' : 'ok') : 'failed',
          workUnits: result.ok ? result.eventsProcessed : 0,
          ...(result.ok ? { quarantined: result.quarantined, halted: result.halted } : {}),
        });
      } else if (lane === 'milestone') {
        const result = await deps.projectMilestones({
          projectId: input.projectId,
          databaseUrl: input.databaseUrl,
          limit,
        });
        const quarantined = result.ok ? result.quarantined : 0;
        lanes.push({
          lane,
          status: !result.ok ? 'failed' : quarantined > 0 ? 'degraded' : 'ok',
          workUnits: result.ok ? result.eventsProcessed : 0,
          ...(quarantined > 0 ? { quarantined } : {}),
          ...(result.ok && result.halted ? { halted: true } : {}),
        });
      } else if (lane === 'payload_janitor') {
        // Path-bound containment is keyed by the REGISTERED slug, never the
        // lifecycle event/state projectId.
        const janitorProjectId = registeredProjectSlug;
        const result = await deps.projectPayloadJanitor({
          projectId: janitorProjectId,
          nousRoot: input.nousRoot,
          databaseUrl: input.databaseUrl,
          limit,
        });
        lanes.push({
          lane,
          status: result.ok ? 'ok' : 'failed',
          workUnits: result.ok ? result.payloadsDeleted + result.payloadsAlreadyAbsent : 0,
        });
      } else if (lane === 'retention') {
        const result = await deps.projectRetention({
          projectId: input.projectId,
          databaseUrl: input.databaseUrl,
          limit,
        });
        lanes.push({
          lane,
          status: result.ok ? 'ok' : 'failed',
          workUnits: result.ok ? result.scanned : 0,
        });
      } else if (lane === 'orientation_projection') {
        const result = await deps.projectOrientation({
          projectId: input.projectId,
          registeredProjectSlug,
          nousRoot: input.nousRoot,
          databaseUrl: input.databaseUrl,
        });
        lanes.push({
          lane,
          status: result.ok ? 'ok' : 'failed',
          workUnits: result.ok ? result.workUnits : 0,
        });
      } else if (lane === 'main_resume') {
        const result = await deps.projectMainResume({
          projectId: input.projectId,
          registeredProjectSlug,
          databaseUrl: input.databaseUrl,
        });
        lanes.push({
          lane,
          status: result.ok ? 'ok' : 'failed',
          workUnits: result.ok ? result.workUnits : 0,
        });
      } else if (lane === 'graphify_schedule') {
        if (!ID_RE.test(input.projectId ?? '')) {
          lanes.push({ lane, status: 'failed', workUnits: 0 });
          continue;
        }
        const sourceRoot = projectRoot(registeredProjectSlug) ?? '';
        const result = await deps.projectGraphifySchedule({
          lifecycleProjectId: input.projectId,
          registeredProjectSlug,
          nousRoot: input.nousRoot,
          sourceRoot,
          databaseUrl: input.databaseUrl,
          limit,
        });
        lanes.push({
          lane,
          status: result.ok ? 'ok' : 'failed',
          workUnits: result.ok ? result.workUnits : 0,
        });
      } else if (lane === 'graphify_publication') {
        if (!ID_RE.test(input.projectId ?? '')) {
          lanes.push({ lane, status: 'failed', workUnits: 0 });
          continue;
        }
        const result = await deps.projectGraphifyPublication({
          lifecycleProjectId: input.projectId,
          registeredProjectSlug,
          nousRoot: input.nousRoot,
          databaseUrl: input.databaseUrl,
          limit,
        });
        lanes.push({
          lane,
          status: result.ok ? 'ok' : 'failed',
          workUnits: result.ok ? result.workUnits : 0,
        });
      } else {
        const result = await deps.repairWorkspace({
          nousRoot: input.nousRoot,
          databaseUrl: input.databaseUrl,
          limit,
        });
        lanes.push({
          lane,
          status: result.ok && result.failed === 0 ? 'ok' : 'failed',
          workUnits: result.ok ? result.repaired : 0,
        });
      }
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
  if ((parsed.lane === 'graphify_schedule' || parsed.lane === 'graphify_publication' || parsed.lane === 'main_resume' || parsed.lane === 'orientation_projection') && (!lifecycleProjectId || !registeredProjectSlug)) {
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
