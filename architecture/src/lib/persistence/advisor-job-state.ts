import { existsSync, readFileSync, mkdirSync, appendFileSync } from 'fs';
import { join } from 'path';
import { buildContextPack, summarizeContextPack, type ContextPackRole } from '../context/context-pack.js';
import { routeTask } from '../tools/task-router.js';
import { runAdvisorLoop, type AdvisorStageRole } from './advisor-loop.js';
import { createLlmClient, type LlmClient } from '../core/llm.js';
import { runtimeStateSummary } from '../core/runtime-state.js';

export type AdvisorJobStatus = 'accepted' | 'running' | 'partial' | 'complete' | 'error';

export type AdvisorJobState = {
  id: string;
  status: AdvisorJobStatus;
  input: string;
  mode: 'team_review' | 'execution' | 'custom';
  roles: string[];
  parallel: boolean;
  createdAt: string;
  updatedAt: string;
  projectSlug: string;
  source: string;
  pmApproved?: boolean;
  approvalScope?: string;
  strictWorkerJson?: boolean;
  artifactOnly?: boolean;
  safeExecutor?: boolean;
  applyPatches?: boolean;
  allowedFiles?: string[];
  autoLoop?: boolean;
  maxLoops?: number;
  forcedCommands?: string[];
  externalWorkers?: boolean;
  caseId?: string;
  requestedModelOverrides?: Record<string, string>;
  summary?: string;
  route?: Record<string, unknown>;
  verdict?: string;
  reason?: string;
  blockedByMission?: boolean;
  stages: Array<Record<string, unknown>>;
  authority?: Record<string, unknown>;
  runtime?: ReturnType<typeof runtimeStateSummary>;
  error?: string;
  queuedAt?: string;
  startedAt?: string;
  finishedAt?: string;
  queuePosition?: number;
  concurrency?: { maxActiveBatches: number; activeBatches: number; queueDepth: number };
  slotIndex?: number;
  modelOverrides?: Record<string, string>;
};

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface AdvisorJobManagerDeps {
  hermesRoot: string;
  llmModels: {
    default: string;
    rag: string;
    audit: string;
    reviewer: string;
    planner: string;
    executor: string;
  };
}

export class AdvisorJobManager {
  private jobs = new Map<string, AdvisorJobState>();
  private activeAdvisorBatches = 0;
  private activeAdvisorProjectLocks = new Set<string>();
  private advisorQueue: Array<{ job: AdvisorJobState; role: ContextPackRole; timeoutMs: number }> = [];
  private readonly JOB_TTL_MS: number;
  private cleanupInterval: NodeJS.Timeout | null = null;

  constructor(private deps: AdvisorJobManagerDeps, jobTtlMs?: number) {
    this.JOB_TTL_MS = Math.max(60_000, jobTtlMs || 3_600_000);
  }

  start(): void {
    if (this.cleanupInterval) return;
    this.cleanupInterval = setInterval(() => this.cleanupJobs(), 60_000);
  }

  stop(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
  }

  getJob(id: string): AdvisorJobState | undefined {
    return this.jobs.get(id);
  }

  getAllJobs(): Map<string, AdvisorJobState> {
    return this.jobs;
  }

  private cleanupJobs(): void {
    const cutoff = Date.now() - this.JOB_TTL_MS;
    for (const [id, job] of this.jobs.entries()) {
      if (Date.parse(job.updatedAt) < cutoff) this.jobs.delete(id);
    }
  }

  concurrencyConfig(): { maxActiveBatches: number; maxQueueDepth: number } {
    let configured: { maxActiveBatches?: unknown; maxQueueDepth?: unknown } = {};
    try {
      const configPath = join(this.deps.hermesRoot, 'config', 'hermes-llm.json');
      if (existsSync(configPath)) {
        const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as { parallel?: { maxActiveBatches?: unknown; maxQueueDepth?: unknown } };
        configured = parsed.parallel || {};
      }
    } catch {
      configured = {};
    }
    const maxActiveBatches = Math.max(1, Math.min(3, Number(process.env.HERMES_ADVISOR_MAX_ACTIVE_BATCHES || configured.maxActiveBatches) || 2));
    const maxQueueDepth = Math.max(0, Math.min(50, Number(process.env.HERMES_ADVISOR_MAX_QUEUE_DEPTH || configured.maxQueueDepth) || 20));
    return { maxActiveBatches, maxQueueDepth };
  }

  queueSnapshot(): { maxActiveBatches: number; activeBatches: number; queueDepth: number } {
    const { maxActiveBatches } = this.concurrencyConfig();
    return { maxActiveBatches, activeBatches: this.activeAdvisorBatches, queueDepth: this.advisorQueue.length };
  }

  rolesFromBody(body: { roles?: unknown; mode?: unknown }): { mode: 'team_review' | 'execution' | 'custom'; roles: string[] } {
    const allowed = new Set(['architect', 'planner', 'executor', 'reviewer', 'qa', 'audit', 'general', 'composer', 'composer_judge_primary', 'composer_judge_secondary', 'composer_judge_tertiary']);
    if (Array.isArray(body.roles) && body.roles.length) {
      const roles = body.roles.map((r) => String(r)).filter((r) => allowed.has(r)).slice(0, 6);
      if (!roles.length) throw new HttpError(400, 'roles must include at least one allowed role');
      return { mode: 'custom', roles };
    }
    const mode = body.mode === 'execution' ? 'execution' : 'team_review';
    return { mode, roles: mode === 'execution' ? ['architect', 'planner', 'executor', 'reviewer', 'audit'] : ['reviewer', 'audit', 'qa'] };
  }

  private jobNeedsProjectLock(job: AdvisorJobState): boolean {
    return Boolean(job.pmApproved && (job.applyPatches || job.safeExecutor));
  }

  private appendJobLog(event: Record<string, unknown>): void {
    try {
      const dir = join(this.deps.hermesRoot, 'projects', 'hermes', 'runtime', 'evidence', 'advisor-runs');
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, 'job-log.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n', 'utf8');
    } catch {
      // best-effort
    }
  }

  private refreshQueuePositions(): void {
    this.advisorQueue.forEach((entry, index) => {
      entry.job.queuePosition = index + 1;
      entry.job.concurrency = this.queueSnapshot();
      entry.job.updatedAt = new Date().toISOString();
    });
  }

  private drainQueue(): void {
    const { maxActiveBatches } = this.concurrencyConfig();
    while (this.activeAdvisorBatches < maxActiveBatches && this.advisorQueue.length > 0) {
      const index = this.advisorQueue.findIndex((entry) => !this.jobNeedsProjectLock(entry.job) || !this.activeAdvisorProjectLocks.has(entry.job.projectSlug));
      if (index < 0) break;
      const [next] = this.advisorQueue.splice(index, 1);
      if (!next) break;
      next.job.queuePosition = undefined;
      this.runJob(next.job, next.role, next.timeoutMs);
    }
    this.refreshQueuePositions();
  }

  enqueueJob(job: AdvisorJobState, role: ContextPackRole, timeoutMs: number): void {
    this.jobs.set(job.id, job);
    const { maxActiveBatches, maxQueueDepth } = this.concurrencyConfig();
    job.queuedAt = new Date().toISOString();
    const locked = this.jobNeedsProjectLock(job) && this.activeAdvisorProjectLocks.has(job.projectSlug);
    if (!locked && this.activeAdvisorBatches < maxActiveBatches) {
      this.runJob(job, role, timeoutMs);
      return;
    }
    if (this.advisorQueue.length >= maxQueueDepth) {
      job.status = 'error';
      job.error = 'advisor queue full';
      job.concurrency = this.queueSnapshot();
      job.updatedAt = new Date().toISOString();
      return;
    }
    this.advisorQueue.push({ job, role, timeoutMs });
    job.status = 'accepted';
    job.queuePosition = this.advisorQueue.length;
    job.concurrency = this.queueSnapshot();
    job.updatedAt = new Date().toISOString();
  }

  private roleModelOverrides(roles: string[], slotIndex: number): Record<string, string> {
    try {
      const configPath = join(this.deps.hermesRoot, 'config', 'hermes-llm.json');
      if (!existsSync(configPath)) return {};
      const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as { parallel?: { roles?: Record<string, string[]> } };
      const pools = parsed.parallel?.roles || {};
      const out: Record<string, string> = {};
      for (const r of roles) {
        const pool = Array.isArray(pools[r]) ? pools[r].filter((m): m is string => typeof m === 'string' && m.trim().length > 0) : [];
        if (pool.length) out[r] = pool[slotIndex % pool.length];
      }
      return out;
    } catch {
      return {};
    }
  }

  private runJob(job: AdvisorJobState, role: ContextPackRole, timeoutMs: number): void {
    const slotIndex = this.activeAdvisorBatches;
    this.activeAdvisorBatches += 1;
    const lockedProject = this.jobNeedsProjectLock(job) ? job.projectSlug : null;
    if (lockedProject) this.activeAdvisorProjectLocks.add(lockedProject);
    job.concurrency = this.queueSnapshot();

    setTimeout(async () => {
      try {
        job.status = 'running';
        job.startedAt = new Date().toISOString();
        job.updatedAt = job.startedAt;
        job.concurrency = this.queueSnapshot();
        const pack = buildContextPack({ hermesRoot: this.deps.hermesRoot, projectSlug: job.projectSlug, userInput: job.input, role, pmApproved: job.pmApproved, approvalScope: job.approvalScope ?? undefined });
        const route = routeTask({ userInput: job.input, mission: pack.mission.classification, evidence: pack.evidence.hits, memoryHit: false });
        job.summary = summarizeContextPack(pack);
        job.route = { complexity: route.complexity, primaryRole: route.primaryRole, escalateTo: route.escalateTo, maxIterations: route.maxIterations, verdict: route.verdict, reason: route.reason };
        job.authority = pack.authority;
        job.runtime = runtimeStateSummary();
        const pipeline = job.roles.map((r) => ({ role: r as AdvisorStageRole, timeoutMs, required: true, fallback: 'escalate' as const }));
        const jobLlm = createLlmClient(this.deps.hermesRoot, this.deps.llmModels, { projectSlug: job.projectSlug });
        const modelOverrides = Object.keys(job.requestedModelOverrides || {}).length
          ? job.requestedModelOverrides || {}
          : this.roleModelOverrides(job.roles, slotIndex);
        job.slotIndex = slotIndex;
        job.modelOverrides = modelOverrides;
        job.updatedAt = new Date().toISOString();
        console.info(`[advisor-job] ${job.id} slot=${slotIndex} roles=${job.roles.join(',')} models=${JSON.stringify(modelOverrides)}`);
        this.appendJobLog({ event: 'start', jobId: job.id, projectSlug: job.projectSlug, slotIndex, roles: job.roles, modelOverrides, concurrency: job.concurrency });
        for (const [overrideRole, model] of Object.entries(modelOverrides)) jobLlm.overrideModel?.(overrideRole, model);
        const result = await runAdvisorLoop({
          pack,
          llm: jobLlm,
          pipeline,
          parallel: job.parallel,
          pmApproved: job.pmApproved,
          approvalScope: job.approvalScope,
          strictWorkerJson: job.strictWorkerJson,
          artifactOnly: job.artifactOnly,
          safeExecutor: job.safeExecutor,
          applyPatches: job.applyPatches,
          allowedFiles: job.allowedFiles,
          autoLoop: job.autoLoop,
          maxLoops: job.maxLoops,
          forcedCommands: job.forcedCommands,
          externalWorkers: job.externalWorkers,
          caseId: job.caseId,
          runId: job.id,
        });
        job.verdict = result.verdict;
        job.reason = result.reason;
        job.blockedByMission = result.blockedByMission;
        job.stages = result.stages.map((stage) => ({ ...stage }));
        const degraded = result.stages.some((stage) => stage.status === 'timeout' || stage.status === 'error');
        job.status = degraded ? 'partial' : 'complete';
        job.finishedAt = new Date().toISOString();
        job.updatedAt = job.finishedAt;
        this.appendJobLog({
          event: 'finish',
          jobId: job.id,
          projectSlug: job.projectSlug,
          slotIndex: job.slotIndex,
          status: job.status,
          verdict: job.verdict,
          stages: job.stages.map((stage) => ({
            role: stage.role,
            status: stage.status,
            model: stage.model,
            durationMs: stage.durationMs,
            attempts: stage.attempts,
          })),
        });
      } catch (err) {
        job.status = 'error';
        job.error = err instanceof Error ? err.message : String(err);
        job.finishedAt = new Date().toISOString();
        job.updatedAt = job.finishedAt;
        this.appendJobLog({ event: 'error', jobId: job.id, projectSlug: job.projectSlug, slotIndex: job.slotIndex, error: job.error });
      } finally {
        this.activeAdvisorBatches = Math.max(0, this.activeAdvisorBatches - 1);
        if (lockedProject) this.activeAdvisorProjectLocks.delete(lockedProject);
        job.concurrency = this.queueSnapshot();
        this.drainQueue();
      }
    }, 0);
  }
}
