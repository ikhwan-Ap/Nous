import type { LlmClient, LlmRole } from '../core/llm.js';
import type { ContextPack } from '../context/context-pack.js';
import type { TaskRoute } from '../tools/task-router.js';
import { trimContextByTokens } from '../context/tokenizer.js';
import { recordLlmMetric } from '../server/llm-metrics.js';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { WORKER_JSON_CONTRACT_PROMPT, parseWorkerContract, writeWorkerArtifact, summarizeContract, runSafeExecutorCommands, applyWorkerPatches, restorePatchBackups, needsJudgeFromContracts, type PatchApplyResult, type WorkerContract } from '../integrations/worker-contract.js';
import { planExternalWorkerBatches, runExternalWorkerBatchAsync, summarizeExternalWorkerEvidence, type ExternalWorkerAsyncRunner, type ExternalWorkerTool } from '../integrations/external-worker.js';
import { digestLabel, projectDurableExternalWorkerEvidence } from './durable-executor-result.js';

export type AdvisorStageRole = 'architect' | 'planner' | 'reviewer' | 'qa' | 'audit' | 'executor' | 'composer' | 'general';

export type AdvisorStageConfig = {
  role: AdvisorStageRole;
  timeoutMs: number;
  required: boolean;
  fallback: 'skip' | 'escalate';
};

export type AdvisorStageAttempt = { model: string; status: string; durationMs: number; reason?: string; parseError?: string };

export type AdvisorStageOutcome =
  | { status: 'success'; role: AdvisorStageRole; model: string; answer: string; durationMs: number; contract?: WorkerContract; parseError?: string; artifactPath?: string; executorResults?: unknown[]; patchResults?: unknown[]; attempts?: AdvisorStageAttempt[] }
  | { status: 'timeout'; role: AdvisorStageRole; model: string; durationMs: number; required: boolean; artifactPath?: string; attempts?: AdvisorStageAttempt[] }
  | { status: 'error'; role: AdvisorStageRole; model: string; durationMs: number; reason: string; artifactPath?: string; attempts?: AdvisorStageAttempt[] }
  | { status: 'skipped'; role: AdvisorStageRole; model: string; reason: string; attempts?: AdvisorStageAttempt[] };

export type AdvisorVerdict = 'PASS' | 'NEEDS_PM_APPROVAL' | 'BLOCKED' | 'DISCUSS_FURTHER';

export type AdvisorRunResult = {
  verdict: AdvisorVerdict;
  reason: string;
  pack: ContextPack;
  stages: AdvisorStageOutcome[];
  blockedByMission: boolean;
};

export const PIPELINE_PRESETS: Record<'low' | 'medium' | 'high' | 'critical', AdvisorStageConfig[]> = (() => {
  const builtin: Record<'low' | 'medium' | 'high' | 'critical', AdvisorStageConfig[]> = {
    low: [
      { role: 'planner', timeoutMs: 30_000, required: true, fallback: 'escalate' },
      { role: 'reviewer', timeoutMs: 25_000, required: false, fallback: 'skip' },
    ],
    medium: [
      { role: 'planner', timeoutMs: 30_000, required: true, fallback: 'escalate' },
      { role: 'reviewer', timeoutMs: 30_000, required: true, fallback: 'escalate' },
      { role: 'qa', timeoutMs: 25_000, required: false, fallback: 'skip' },
    ],
    high: [
      { role: 'planner', timeoutMs: 30_000, required: true, fallback: 'escalate' },
      { role: 'reviewer', timeoutMs: 30_000, required: true, fallback: 'escalate' },
      { role: 'qa', timeoutMs: 25_000, required: true, fallback: 'escalate' },
      { role: 'audit', timeoutMs: 30_000, required: false, fallback: 'skip' },
    ],
    critical: [
      { role: 'planner', timeoutMs: 30_000, required: true, fallback: 'escalate' },
      { role: 'reviewer', timeoutMs: 30_000, required: true, fallback: 'escalate' },
      { role: 'qa', timeoutMs: 25_000, required: true, fallback: 'escalate' },
      { role: 'audit', timeoutMs: 30_000, required: true, fallback: 'escalate' },
    ],
  };
  // 5.8: optional overlay from config/pipeline-presets.json. Invalid/missing -> built-in defaults (no redeploy needed to add a preset).
  const root = process.env.HERMES_ROOT || process.cwd();
  const configPath = join(root, 'config', 'pipeline-presets.json');
  if (!existsSync(configPath)) return builtin;
  try {
    const raw = JSON.parse(readFileSync(configPath, 'utf8')) as Partial<Record<'low' | 'medium' | 'high' | 'critical', AdvisorStageConfig[]>>;
    const merged = { ...builtin };
    for (const key of ['low', 'medium', 'high', 'critical'] as const) {
      const stages = raw[key];
      if (!Array.isArray(stages) || !stages.length) continue;
      const valid = stages.every((s) =>
        s && typeof s === 'object' &&
        ['architect', 'planner', 'reviewer', 'qa', 'audit', 'executor', 'general'].includes(String(s.role)) &&
        typeof s.timeoutMs === 'number' && s.timeoutMs > 0 &&
        typeof s.required === 'boolean' &&
        (s.fallback === 'skip' || s.fallback === 'escalate')
      );
      if (valid) merged[key] = stages as AdvisorStageConfig[];
    }
    return merged;
  } catch {
    return builtin;
  }
})();

export type AdvisorLoopOptions = {
  pack: ContextPack;
  llm: LlmClient;
  pipeline?: AdvisorStageConfig[];
  parallel?: boolean;
  route?: TaskRoute;
  pmApproved?: boolean;
  approvalScope?: string;
  strictWorkerJson?: boolean;
  artifactOnly?: boolean;
  runId?: string;
  safeExecutor?: boolean;
  applyPatches?: boolean;
  allowedFiles?: string[];
  autoLoop?: boolean;
  maxLoops?: number;
  // Deterministic executor: allowlisted commands run after the pipeline regardless of
  // whether the LLM emitted any `commands` in its worker contract. Fixes the
  // non-determinism where safe-command execution depended on LLM output.
  forcedCommands?: string[];
  // External CLI executor lane: Hermes v2 keeps model lineup in config/hermes-llm.json,
  // spawns CLI harnesses (OpenCode / Claude Code), then feeds parsed WorkerContract
  // back through the same patch/command/judge path.
  externalWorkers?: boolean;
  externalWorkerTools?: ExternalWorkerTool[];
  externalWorkerMaxBatches?: number;
  externalWorkerRunner?: ExternalWorkerAsyncRunner;
  caseId?: string;
  timeoutMs?: number;
};

function pickPipeline(pack: ContextPack): AdvisorStageConfig[] {
  const risk = pack.mission.ownership.riskLevel;
  return PIPELINE_PRESETS[risk] ?? PIPELINE_PRESETS.low;
}

function buildContextString(pack: ContextPack): string {
  const lines: string[] = [];
  lines.push(`Mission: ${pack.mission.classification.category} | Verdict: ${pack.mission.classification.verdict}`);
  lines.push(`Project: ${pack.repo.project} | Scope: ${pack.mission.scope.mode}`);
  lines.push(`Policy gates: ${pack.authority.policyGates.join(', ') || 'none'}`);
  lines.push(`PM activation required: ${pack.authority.pmActivationRequired ? 'yes' : 'no'}`);
  lines.push('');
  lines.push('Forbidden actions:');
  for (const f of pack.authority.forbiddenActions) lines.push(`- ${f}`);
  lines.push('');
  if (pack.repo.recentChanges.length) {
    lines.push('Recent changes (read-only):');
    for (const c of pack.repo.recentChanges) lines.push(`- ${c.path} [${c.status}]${c.riskTags.length ? ' risk=' + c.riskTags.join(',') : ''}`);
    lines.push('');
  }
  if (pack.evidence.hits.length) {
    lines.push('Evidence:');
    for (const h of pack.evidence.hits) {
      lines.push(`Bukti dari "${h.path}":`);
      lines.push(h.snippet);
      lines.push('');
    }
  } else {
    lines.push('No internal evidence; this is a read-only analysis.');
  }
  const raw = lines.join('\n');
  return trimContextByTokens(raw, Math.floor(pack.constraints.budget.maxInputTokens * 0.9));
}

function makesConcreteCodeClaim(answer: string): boolean {
  return /(?:^|\s)(?:src|apps|architecture|lib|components|pages|prisma)\/[^\s`]+\.(?:ts|tsx|js|jsx|prisma)\b/i.test(answer)
    || /`[^`]*\.(?:ts|tsx|js|jsx|prisma):\d+[^`]*`/i.test(answer)
    || /\b(?:function|class|const|interface|type)\s+[A-Za-z_$][\w$]*\s*(?:\(|[:={])/i.test(answer);
}

function isPmApproved(opts: AdvisorLoopOptions): boolean {
  return opts.pmApproved === true && typeof opts.approvalScope === 'string' && opts.approvalScope.trim().length > 0;
}

function modelPoolForRole(role: string): string[] {
  try {
    const root = process.env.HERMES_ROOT || process.cwd();
    const raw = JSON.parse(readFileSync(join(root, 'config', 'hermes-llm.json'), 'utf8')) as { parallel?: { roles?: Record<string, string[]> }, models?: Record<string, string> };
    const pool = raw.parallel?.roles?.[role] || raw.parallel?.roles?.[role === 'composer' ? 'composer_judge' : role] || [];
    const primary = raw.models?.[role];
    return [...new Set([primary, ...pool].filter((m): m is string => Boolean(m)))].slice(0, 3);
  } catch {
    return [];
  }
}

function shouldRetryOutcome(outcome: AdvisorStageOutcome): boolean {
  if (outcome.status === 'timeout' || outcome.status === 'error') return true;
  if (outcome.status === 'success' && outcome.parseError) return true;
  return false;
}

function externalWorkersEnabledForStage(stage: AdvisorStageConfig, opts: AdvisorLoopOptions): boolean {
  return Boolean(opts.externalWorkers && stage.role === 'executor' && isPmApproved(opts));
}

async function runExternalWorkerStage(stage: AdvisorStageConfig, question: string, context: string, opts: AdvisorLoopOptions): Promise<AdvisorStageOutcome[]> {
  const root = process.env.HERMES_ROOT || process.cwd();
  const repoRoot = opts.pack.workspace.activeRepoRoot || process.cwd();
  const batches = planExternalWorkerBatches({
    hermesRoot: root,
    role: stage.role,
    task: question,
    tools: opts.externalWorkerTools,
    maxBatches: opts.externalWorkerMaxBatches,
  });
  if (!batches.length) {
    return [{ status: 'error', role: stage.role, model: 'external-workers', durationMs: 0, reason: 'external_worker_no_batches' }];
  }
  return Promise.all(batches.map(async (batch, index): Promise<AdvisorStageOutcome> => {
    const evidence = await runExternalWorkerBatchAsync({
      batch,
      task: question,
      context,
      cwd: repoRoot,
      timeoutMs: opts.timeoutMs || stage.timeoutMs,
      runId: opts.runId,
      runner: opts.externalWorkerRunner,
    });
    const parsed = evidence.parsed;
    const patchResults = parsed.ok
      ? applyWorkerPatches(parsed.contract.patches, repoRoot, opts.allowedFiles || [], Boolean(opts.applyPatches), opts.runId || 'manual', opts.pack.repo.project || 'default')
      : [];
    const executorResults = parsed.ok
      ? runSafeExecutorCommands(parsed.contract.commands || [], repoRoot, Boolean(opts.safeExecutor), opts.pack.repo.project || 'default')
      : [];
    const artifactPath = opts.artifactOnly && opts.runId
      ? writeWorkerArtifact(root, opts.runId, `${stage.role}_${batch.id}`, index, {
          status: 'external-worker',
          evidence: projectDurableExternalWorkerEvidence(evidence),
          patchCount: patchResults.length,
          commandCount: executorResults.length,
        }, opts.pack.repo.project)
      : undefined;
    if (!parsed.ok) {
      if (evidence.exitCode !== 0) {
        return {
          status: 'error',
          role: stage.role,
          model: batch.model,
          durationMs: evidence.durationMs,
          reason: `external_worker_failed:${parsed.reason}`,
          artifactPath,
        };
      }
      return {
        status: 'success',
        role: stage.role,
        model: batch.model,
        answer: summarizeExternalWorkerEvidence([evidence]),
        durationMs: evidence.durationMs,
        parseError: parsed.reason,
        artifactPath,
        executorResults,
        patchResults,
      };
    }
    return {
      status: 'success',
      role: stage.role,
      model: batch.model,
      answer: opts.artifactOnly ? summarizeContract(parsed.contract) : summarizeExternalWorkerEvidence([evidence]),
      durationMs: evidence.durationMs,
      contract: parsed.contract,
      artifactPath,
      executorResults,
      patchResults,
    };
  }));
}

async function runStageWithFallback(stage: AdvisorStageConfig, llm: LlmClient, question: string, context: string, opts: AdvisorLoopOptions): Promise<AdvisorStageOutcome> {
  const currentModel = llm.modelFor(stage.role as LlmRole);
  const pool = modelPoolForRole(stage.role);
  // Preserve scheduler slot override as first candidate. Fallback pool only after slot model fails.
  const candidates = [...new Set([currentModel, ...pool].filter((m): m is string => Boolean(m)))];
  let last: AdvisorStageOutcome | null = null;
  const attempts: AdvisorStageAttempt[] = [];
  for (let attempt = 0; attempt < candidates.length; attempt++) {
    const model = candidates[attempt];
    llm.overrideModel?.(stage.role, model);
    if (opts.runId) console.info(`[advisor-stage] ${opts.runId} role=${stage.role} attempt=${attempt} model=${model}`);
    const runOpts = { ...opts, runId: opts.runId ? `${opts.runId}` : undefined };
    const outcome = await runStage(stage, llm, question, context, attempt, runOpts);
    attempts.push({
      model,
      status: outcome.status,
      durationMs: outcome.status === 'skipped' ? 0 : outcome.durationMs,
      reason: outcome.status === 'error' ? outcome.reason : undefined,
      parseError: outcome.status === 'success' ? outcome.parseError : undefined,
    });
    last = { ...outcome, attempts } as AdvisorStageOutcome;
    if (!shouldRetryOutcome(outcome)) break;
  }
  llm.clearOverride?.(stage.role);
  return last ?? { status: 'error', role: stage.role, model: llm.modelFor(stage.role as LlmRole), durationMs: 0, reason: 'no_attempt', attempts };
}

async function runStage(stage: AdvisorStageConfig, llm: LlmClient, question: string, context: string, hops = 0, opts?: AdvisorLoopOptions): Promise<AdvisorStageOutcome> {
  const start = Date.now();
  const model = llm.modelFor(stage.role as LlmRole);
  const inputTokensEst = Math.round(Math.min(context.length, 600000) / 4);
  const databaseUrl = process.env.HERMES_DATABASE_URL || '';
  const projectSlug = opts?.pack?.repo?.project;
  const missionId = opts?.runId ? `${projectSlug || 'default'}:${opts.runId}` : undefined;
  const record = (status: 'ok' | 'timeout' | 'error', outputLength: number) => {
    const metric = {
      role: String(stage.role),
      model,
      provider: 'advisor',
      inputTokensEst,
      outputLength,
      latencyMs: Date.now() - start,
      status,
      escalationHops: hops,
      at: new Date().toISOString(),
    };
    if (databaseUrl && projectSlug) {
      // Persist to in-memory buffer (live view) AND DB by-slug (so dashboard
      // token-metrics tab populates per project). Background, non-throwing.
      recordLlmMetric(metric);
      void (async () => {
        try {
          const { persistTokenBurnBySlug } = await import('../conversation/workspace-state.js');
          await persistTokenBurnBySlug({
            missionId,
            projectSlug,
            role: metric.role,
            model: metric.model,
            provider: metric.provider,
            inputTokensEst: metric.inputTokensEst,
            outputTokens: metric.outputLength,
            latencyMs: metric.latencyMs,
            status: metric.status,
            escalationHops: metric.escalationHops,
          }, databaseUrl);
        } catch {
          // best-effort persistence; live buffer already updated above
        }
      })();
    } else {
      recordLlmMetric(metric);
    }
  };
  try {
    const strictQuestion = opts?.strictWorkerJson
      ? `${question}\n\n${WORKER_JSON_CONTRACT_PROMPT}`
      : question;
    const result = await Promise.race([
      llm.chat(strictQuestion, context, stage.role as LlmRole).then((answer) => ({ kind: 'answer' as const, answer })),
      new Promise<{ kind: 'timeout' }>((resolve) => setTimeout(() => resolve({ kind: 'timeout' }), stage.timeoutMs)),
    ]);
    const durationMs = Date.now() - start;
    if (result.kind === 'timeout') {
      record('timeout', 0);
      const artifactPath = opts?.artifactOnly && opts.runId
        ? writeWorkerArtifact(process.env.HERMES_ROOT || process.cwd(), opts.runId, stage.role, hops, { status: 'timeout', role: stage.role, model, durationMs }, opts.pack.repo.project)
        : undefined;
      return { status: 'timeout', role: stage.role, model, durationMs, required: stage.required, artifactPath };
    }
    if (!result.answer) {
      record('error', 0);
      const artifactPath = opts?.artifactOnly && opts.runId
        ? writeWorkerArtifact(process.env.HERMES_ROOT || process.cwd(), opts.runId, stage.role, hops, { status: 'error', role: stage.role, model, durationMs, reason: 'empty_response' }, opts.pack.repo.project)
        : undefined;
      return { status: 'error', role: stage.role, model, durationMs, reason: 'empty_response', artifactPath };
    }
    record('ok', result.answer.length);
    const parsed = opts?.strictWorkerJson ? parseWorkerContract(result.answer, stage.role) : null;
    const repoRoot = opts?.pack.workspace.activeRepoRoot || process.cwd();
    const canExecute = Boolean(opts?.pmApproved && stage.role === 'executor');
    const patchResults = parsed?.ok
      ? applyWorkerPatches(parsed.contract.patches, repoRoot, opts?.allowedFiles || [], Boolean(opts?.applyPatches && canExecute), opts?.runId || 'manual', opts?.pack.repo.project || 'default')
      : [];
    const executorResults = parsed?.ok
      ? runSafeExecutorCommands(parsed.contract.commands || [], repoRoot, Boolean(opts?.safeExecutor && canExecute), opts?.pack.repo.project || 'default')
      : [];
    const artifactPath = opts?.artifactOnly && opts.runId
      ? writeWorkerArtifact(process.env.HERMES_ROOT || process.cwd(), opts.runId, stage.role, hops, {
          status: 'success',
          role: stage.role,
          model,
          durationMs,
          answerDigest: digestLabel(result.answer),
          parseStatus: parsed?.ok === true ? 'ok' : parsed ? 'error' : 'not_requested',
          patchCount: patchResults.length,
          commandCount: executorResults.length,
        }, opts.pack.repo.project)
      : undefined;
    const answer = opts?.artifactOnly && parsed?.ok ? summarizeContract(parsed.contract) : result.answer;
    return { status: 'success', role: stage.role, model, answer, durationMs, contract: parsed?.ok ? parsed.contract : undefined, parseError: parsed && !parsed.ok ? parsed.reason : undefined, artifactPath, executorResults, patchResults };
  } catch (err) {
    const durationMs = Date.now() - start;
    const reason = err instanceof Error ? err.message : String(err);
    record('error', 0);
    const artifactPath = opts?.artifactOnly && opts.runId
      ? writeWorkerArtifact(process.env.HERMES_ROOT || process.cwd(), opts.runId, stage.role, hops, { status: 'error', role: stage.role, model, durationMs, errorCode: 'advisor_stage_failed', errorDigest: digestLabel(reason) }, opts.pack.repo.project)
      : undefined;
    return { status: 'error', role: stage.role, model, durationMs, reason, artifactPath };
  }
}


async function runAdvisorLoopInner(opts: AdvisorLoopOptions): Promise<AdvisorRunResult> {
  const pack = opts.pack;
  const mission = pack.mission.classification;
  const pmApproved = isPmApproved(opts);

  if (mission.verdict === 'BLOCKED' && !pmApproved) {
    return {
      verdict: 'BLOCKED',
      reason: `Mission classifier BLOCKED: ${mission.reasons.join(' ')}`.trim(),
      pack,
      stages: [],
      blockedByMission: true,
    };
  }

  if (!opts.llm.hasConfig()) {
    return {
      verdict: pack.authority.pmActivationRequired ? 'NEEDS_PM_APPROVAL' : 'DISCUSS_FURTHER',
      reason: 'LLM tidak tersedia; jalankan analysis dengan evidence search saja.',
      pack,
      stages: [],
      blockedByMission: false,
    };
  }

  // Route-driven escalation chain (S2): follow config escalation from primaryRole.
  if (opts.route && opts.route.primaryRole) {
    const question = pack.mission.input;
    // M8: budget enforcement — trim context to route budget so light_simple/light_rag
    // never receives a 200K planner-sized context dump.
    const fullContext = buildContextString(pack);
    const routeBudgetTokens = Math.max(500, opts.route.contextBudget ? Math.floor(opts.route.contextBudget / 3) : pack.constraints.budget.maxInputTokens);
    const context = trimContextByTokens(fullContext, Math.floor(routeBudgetTokens * 0.9));
    const outcomes: AdvisorStageOutcome[] = [];
    const maxHops = Math.max(1, opts.route.maxIterations);
    let role: string | null = opts.route.primaryRole;
    let hops = 0;
    let produced = false;
    const visited = new Set<string>();
    while (role && hops < maxHops && !visited.has(role)) {
      visited.add(role);
      const stage: AdvisorStageConfig = { role: role as AdvisorStageRole, timeoutMs: 30_000, required: hops === 0, fallback: 'escalate' };
      const outcome = await runStageWithFallback(stage, opts.llm, question, context, opts);
      outcomes.push(outcome);
      if (outcome.status === 'success') { produced = true; break; }
      const next: string | null = opts.llm.escalationFor ? opts.llm.escalationFor(role as LlmRole) : null;
      role = next;
      hops += 1;
    }
    if (!pmApproved && (mission.verdict === 'NEEDS_PM_ACTIVATION' || pack.authority.pmActivationRequired)) {
      return { verdict: 'NEEDS_PM_APPROVAL', reason: 'Mission butuh aktivasi PM eksplisit; advisor jalan untuk konteks.', pack, stages: outcomes, blockedByMission: false };
    }
    if (!produced) {
      return { verdict: 'NEEDS_PM_APPROVAL', reason: 'Escalation chain habis tanpa jawaban usable; escalate ke PM.', pack, stages: outcomes, blockedByMission: false };
    }
    return { verdict: 'PASS', reason: `Route ${opts.route.complexity} selesai (${hops + 1} hop). PM tetap gate untuk eksekusi.`, pack, stages: outcomes, blockedByMission: false };
  }

  const pipeline = opts.pipeline ?? pickPipeline(pack);
  const question = pack.mission.input;
  const context = buildContextString(pack);

  const outcomes: AdvisorStageOutcome[] = [];
  if (opts.parallel) {
    const settled = await Promise.all(pipeline.map(async (stage) =>
      externalWorkersEnabledForStage(stage, opts)
        ? runExternalWorkerStage(stage, question, context, opts)
        : [await runStageWithFallback(stage, opts.llm, question, context, opts)]
    ));
    outcomes.push(...settled.flat());
  } else {
    for (const stage of pipeline) {
      const stageOutcomes = externalWorkersEnabledForStage(stage, opts)
        ? await runExternalWorkerStage(stage, question, context, opts)
        : [await runStageWithFallback(stage, opts.llm, question, context, opts)];
      outcomes.push(...stageOutcomes);
      const failedRequired = stageOutcomes.some((outcome) => (outcome.status === 'timeout' || outcome.status === 'error') && stage.required);
      if (failedRequired) break;
    }
  }

  // Deterministic forced commands: PM-approved + safeExecutor + executor stage in pipeline.
  // Bypasses LLM non-determinism — runs allowlisted commands regardless of contract output.
  const forced = Array.isArray(opts.forcedCommands) ? opts.forcedCommands.filter((c) => typeof c === 'string' && c.length > 0).slice(0, 5) : [];
  if (forced.length && pmApproved && opts.safeExecutor && pipeline.some((p) => p.role === 'executor')) {
    const repoRoot = opts.pack.workspace.activeRepoRoot || process.cwd();
    const forcedResults = runSafeExecutorCommands(forced, repoRoot, true, pack.repo.project || 'default');
    outcomes.push({
      status: 'success',
      role: 'executor',
      model: 'forced-commands',
      answer: `forcedCommands=${forced.length} ran=${forcedResults.length}`,
      durationMs: 0,
      executorResults: forcedResults,
    });
    if (opts.runId) {
      try {
        writeWorkerArtifact(process.env.HERMES_ROOT || process.cwd(), opts.runId, 'executor', 99, {
          status: 'forced-commands',
          commandDigests: forced.map(digestLabel),
          results: forcedResults.map((result) => ({
            commandDigest: digestLabel(String(result.command ?? '')),
            exitCode: result.exitCode,
            allowed: result.allowed,
          })),
        }, pack.repo.project);
      } catch {
        // best-effort artifact only
      }
    }
  }

  if (opts.autoLoop && (opts.maxLoops ?? 1) > 0) {
    const appliedPatchResults = outcomes.flatMap((o) =>
      o.status === 'success' && Array.isArray(o.patchResults)
        ? (o.patchResults as PatchApplyResult[]).filter((r) => r.applied)
        : [],
    );
    if (appliedPatchResults.length) {
      const verifyStages: AdvisorStageConfig[] = [
        { role: 'reviewer', timeoutMs: 30_000, required: true, fallback: 'escalate' },
        { role: 'audit', timeoutMs: 30_000, required: true, fallback: 'escalate' },
      ];
      const loopContext = `${context}\n\nAUTOLOOP verifier: executor patch applied. Review only changed files and worker artifacts for this runId=${opts.runId || 'unknown'}. Project=${pack.repo.project}.`;
      const loopOutcomes = opts.parallel
        ? await Promise.all(verifyStages.map((stage) => runStageWithFallback(stage, opts.llm, question, loopContext, { ...opts, maxLoops: 0, applyPatches: false, safeExecutor: false })))
        : [];
      outcomes.push(...loopOutcomes);
      const verifierContracts = loopOutcomes
        .filter((o): o is Extract<AdvisorStageOutcome, { status: 'success' }> => o.status === 'success' && Boolean(o.contract))
        .map((o) => o.contract as WorkerContract);
      const verifierBad = loopOutcomes.some((o) => o.status === 'timeout' || o.status === 'error' || (o.status === 'success' && Boolean(o.parseError)))
        || verifierContracts.some((c) => c.verdict !== 'PASS' || (c.confidence ?? 0) < 0.75 || c.needsJudge);
      if (verifierBad) {
        const rollbackResults = restorePatchBackups(appliedPatchResults, opts.pack.workspace.activeRepoRoot || process.cwd());
        outcomes.push({ status: 'success', role: 'audit', model: 'autoloop-rollback', answer: `rollback=${rollbackResults.length}`, durationMs: 0, patchResults: rollbackResults });
      }
    }
  }

  const contracts = outcomes
    .filter((o): o is Extract<AdvisorStageOutcome, { status: 'success' }> => o.status === 'success' && Boolean(o.contract))
    .map((o) => o.contract as WorkerContract);
  const badContractStatuses = outcomes.filter((o) => o.status === 'timeout' || o.status === 'error' || (o.status === 'success' && Boolean(o.parseError))).length;
  if (opts.strictWorkerJson && needsJudgeFromContracts(contracts, badContractStatuses) && !pipeline.some((p) => p.role === 'composer')) {
    const judgeStage: AdvisorStageConfig = { role: 'composer' as AdvisorStageRole, timeoutMs: 45_000, required: true, fallback: 'escalate' };
    const judge = await runStageWithFallback(judgeStage, opts.llm, question, `${context}\n\nWorker contracts:\n${JSON.stringify(contracts, null, 2)}`, opts);
    outcomes.push(judge);
    const judgeContract = judge.status === 'success' ? judge.contract : undefined;
    if (!judgeContract || judgeContract.verdict !== 'PASS' || (judgeContract.confidence ?? 0) < 0.75) {
      return { verdict: 'NEEDS_PM_APPROVAL', reason: 'Hard judge criteria triggered; composer judge did not return confident PASS.', pack, stages: outcomes, blockedByMission: false };
    }
  }

  // A2/A6: Tiered escalation logic
  // Tiered escalation only applies to execution/high-risk missions.
  // Read-only missions use the existing mission-classifier verdict (preserving backwards compat).
  const { determineEscalationTier, getEscalationVerdict } = await import('../analysis/escalation-tier.js');

  const retryCount = outcomes.filter((o) => o.status === 'success').length;
  const requiredFailed = outcomes.find((o) => (o.status === 'timeout' || o.status === 'error') && (('required' in o && o.required) || pipeline.find((p) => p.role === o.role)?.required));

  if (requiredFailed) {
    return {
      verdict: 'NEEDS_PM_APPROVAL',
      reason: `Required stage ${requiredFailed.role} ${requiredFailed.status}; escalate ke PM.`,
      pack,
      stages: outcomes,
      blockedByMission: false,
    };
  }

  // Persist token burn to DB
  try {
    const { persistTokenBurn } = await import('../conversation/workspace-state.js');
    const dbUrl = process.env.HERMES_DATABASE_URL || '';
    if (dbUrl) {
      const totalInput = outcomes.reduce((sum, o) => sum + (o.status === 'success' ? Math.ceil(o.answer.length / 4) : 0), 0);
      const totalOutput = outcomes.reduce((sum, o) => sum + (o.status === 'success' ? o.answer.length : 0), 0);
      const totalLatency = outcomes.reduce((sum, o) => sum + (o.status === 'skipped' ? 0 : o.durationMs), 0);
      await persistTokenBurn({
        missionId: `${pack.repo.project}:${Date.now()}`,
        role: pack.constraints.role,
        model: outcomes[0]?.model || 'unknown',
        inputTokensEst: totalInput,
        outputTokens: totalOutput,
        latencyMs: totalLatency,
        status: 'ok',
        escalationHops: outcomes.length - 1,
      }, dbUrl);
    }
  } catch {
    // Silent fail
  }

  // For read-only missions: use mission classifier verdict directly (backwards compat).
  // Tiered escalation (A2/A6) only activates for execution/high-risk missions.
  const isReadOnly = mission.verdict === 'ALLOW_READ_ONLY' || mission.verdict === 'ALLOW';
  if (isReadOnly) {
    if (!pmApproved && (mission.verdict === 'NEEDS_PM_ACTIVATION' || pack.authority.pmActivationRequired)) {
      return { verdict: 'NEEDS_PM_APPROVAL', reason: 'Mission butuh aktivasi PM eksplisit.', pack, stages: outcomes, blockedByMission: false };
    }
    return { verdict: 'PASS', reason: 'Read-only analysis completed; verifikasi PM tetap diperlukan untuk eksekusi.', pack, stages: outcomes, blockedByMission: false };
  }

  // For execution/high-risk missions: apply tiered escalation
  const lastOutcome = outcomes[outcomes.length - 1];
  const makesCodeClaims = lastOutcome?.status === 'success'
    ? makesConcreteCodeClaim(lastOutcome.answer)
    : false;
  const hasLineRefs = lastOutcome && lastOutcome.status === 'success'
    ? /:\d+|line\s+\d+|L\d+/i.test(lastOutcome.answer)
    : true;

  const isExecutionIntent = mission.category === 'project_execution' || pack.authority.pmActivationRequired;
  const policyViolated = isExecutionIntent
    ? pack.authority.policyGates.filter((p) => p.startsWith('P-'))
    : [];

  const tierInput = {
    missingLineRef: makesCodeClaims && !hasLineRefs && lastOutcome?.status === 'success',
    formatError: false,
    evidenceConfidence: pack.evidence.confidenceBase,
    authorityConflict: false,
    policyViolated,
    writeIntent: mission.category === 'project_execution',
    pmActivated: pmApproved || !pack.authority.pmActivationRequired,
    retryCount,
  };

  const escalation = determineEscalationTier(tierInput);

  if (escalation.tier >= 2) {
    return { verdict: getEscalationVerdict(escalation.tier), reason: escalation.action, pack, stages: outcomes, blockedByMission: false };
  }

  if (!pmApproved && (mission.verdict === 'NEEDS_PM_ACTIVATION' || pack.authority.pmActivationRequired)) {
    return { verdict: 'NEEDS_PM_APPROVAL', reason: 'Mission butuh aktivasi PM eksplisit.', pack, stages: outcomes, blockedByMission: false };
  }

  return { verdict: getEscalationVerdict(escalation.tier), reason: escalation.action, pack, stages: outcomes, blockedByMission: false };
}

export async function runAdvisorLoop(opts: AdvisorLoopOptions): Promise<AdvisorRunResult> {
  const { persistJobQueued, persistJobRunning, persistJobFinished, persistJobFailed, persistAllStages } = await import('./advisor-persistence.js');
  const { hooks } = await import('../commands/hooks.js');
  const jobId = opts.runId || `adv_${Date.now()}`;
  const pipeline = opts.pipeline ?? (PIPELINE_PRESETS[opts.pack.mission.ownership.riskLevel] ?? PIPELINE_PRESETS.low);
  const projectSlug = opts.pack.repo.project || 'hermes';
  
  await hooks.emit('session_start', { sessionId: jobId });
  
  // 1. QUEUED — persist SYNC before pipeline starts (fixes race: poll before DB insert)
  const queueResult = await persistJobQueued({
    jobId, projectSlug, question: opts.pack.mission.input, pipeline,
    pmApproved: Boolean(opts.pmApproved), runMode: opts.parallel ? 'parallel' : 'sequential',
    caseId: opts.caseId,
  });
  if (!queueResult.ok) console.warn('[advisor-loop] persistJobQueued failed:', queueResult.error);
  // 2. RUNNING — transition after queued persisted
  const runResult = await persistJobRunning(jobId);
  if (!runResult.ok) console.warn('[advisor-loop] persistJobRunning failed:', runResult.error);
  try {
    const result = await runAdvisorLoopInner(opts);
    // 3. FINISHED — persist verdict + all stages
    void persistJobFinished(jobId, result).then((r) => { if (!r.ok) console.warn('[advisor-loop] persistJobFinished failed:', r.error); });
    void persistAllStages(jobId, projectSlug, result.stages).then((r) => { if (!r.ok) console.warn('[advisor-loop] persistAllStages failed:', r.error); });
    // 4. ARTIFACT REGISTRY — register advisor artifacts + patch backups into global artifact_registry
    const { registerAdvisorArtifacts } = await import('./executor-persistence.js');
    const stagesWithArtifacts = result.stages
      .filter((s: any) => s.artifactPath || (s.patchResults && s.patchResults.length > 0))
      .map((s: any) => ({ role: s.role, artifactPath: s.artifactPath ?? null, patchResults: s.patchResults }));
    if (stagesWithArtifacts.length > 0) {
      void registerAdvisorArtifacts(jobId, projectSlug, stagesWithArtifacts).then((r) => {
        if (!r.ok) console.warn('[advisor-loop] registerAdvisorArtifacts failed:', r.error);
        else if (r.count) console.info(`[advisor-loop] registered ${r.count} artifacts for job ${jobId}`);
      });
    }
    return result;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    // 4. FAILED — unhandled exception
    void persistJobFailed(jobId, reason).then((r) => { if (!r.ok) console.warn('[advisor-loop] persistJobFailed failed:', r.error); });
    throw err;
  }
}
