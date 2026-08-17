/**
 * Task-Level Swarm — micro-swarm model for parallel multi-file review.
 * 
 * Concept:
 * - Each target file = 1 task
 * - Each task spawns N roles in parallel (reviewer+audit+qa)
 * - Each task gets judge synthesis after roles complete
 * - Concurrency window: max K tasks running at once
 * - Final output: array of TaskResult (no global aggregation)
 */

import type { LlmClient, LlmRole } from '../core/llm.js';
import { randomUUID } from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join, normalize } from 'path';
import { scanProjectFiles } from '../search/file-scanner.js';
import { buildContextPack, type ContextPackRole } from '../context/context-pack.js';
import { trimContextByTokensDetailed } from '../context/tokenizer.js';
import { runComposerJudgePool } from '../composer/composer-judge-pool.js';
import { runExecutorPool } from '../persistence/executor-pool.js';
import { digestLabel } from '../persistence/durable-executor-result.js';
import { clamp } from '../core/utils.js';

export type TaskSwarmRole = 'reviewer' | 'audit' | 'qa';

export type TaskSwarmJudgeMode = 'heuristic' | 'llm' | 'hybrid' | 'both';

export type TaskSwarmOptions = {
  question: string;
  targets: string[];
  roles?: TaskSwarmRole[];
  concurrencyWindow?: number;
  timeoutMs?: number;
  staggerMs?: number;
  maxFileChars?: number;
  maxContextChars?: number;
  evidenceMode?: 'packet_only' | 'project_evidence';
  judgeMode?: TaskSwarmJudgeMode;
  judge?: boolean;
  runId?: string;
  persistAggregate?: boolean;
  autoWireExecutor?: boolean;
  allowedFiles?: string[];
  /** When set with frozenScan/frozenContext, skip live pack rebuild / file re-scan. */
  frozenContext?: boolean;
  /** Frozen project pack text (optional; used when evidenceMode=project_evidence). */
  frozenProjectContext?: string;
  /** Structured frozen scan from async dispatch snapshot. */
  frozenScan?: {
    files: string[];
    evidence: string;
    completeness: {
      complete: boolean;
      requestedFiles: number;
      fullFiles: number;
      summarizedFiles: number;
      truncatedFiles: number;
      omittedFiles: number;
    };
    fileBlocks: Array<{ path: string; content: string; status: string }>;
  };
};

export type TaskSwarmDeps = {
  llm: LlmClient;
  hermesRoot: string;
  monorepoRoot: string;
  projectSlug: string;
};

export type RoleResult = {
  role: TaskSwarmRole;
  status: 'ok' | 'timeout' | 'error';
  model?: string;
  modelSlot?: string;
  actualModel?: string;
  attemptedModels?: string[];
  fallbackUsed?: boolean;
  elapsedMs?: number;
  summary: string;
  parseError?: string;
  findings: Array<{
    severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
    issue: string;
    recommendation: string;
    confidence: number;
  }>;
  coverage?: {
    filesSeen: string[];
    diagnostics: string[];
    limits: { maxFileChars: number; maxFiles: number };
    complete?: boolean;
    truncatedFiles?: number;
    contextTruncated?: boolean;
  };
};

export type TaskJudge = {
  verdict: 'pass' | 'needs_review' | 'failed';
  confidence: number;
  synthesis: string;
  conflicts: string[];
  blockers: string[];
  allowedFiles: string[];
  mode: 'skipped' | 'heuristic' | 'llm';
  judgeMode: Exclude<TaskSwarmJudgeMode, 'both'>;
  skipped: boolean;
  degraded: boolean;
  fallbackUsed: boolean;
};

export type TaskResult = {
  target: string;
  roles: RoleResult[];
  judge: TaskJudge;
  elapsedMs: number;
};

export type TaskSwarmResult = {
  question: string;
  tasks: TaskResult[];
  totalElapsedMs: number;
  summary: {
    totalTasks: number;
    passedTasks: number;
    needsReviewTasks: number;
    failedTasks: number;
  };
  aggregate: {
    conflicts: string[];
    blockerTargets: string[];
    allowedFiles: string[];
    executorReady: boolean;
    judgeHealth: {
      skippedTasks: number;
      degradedTasks: number;
      fallbackTasks: number;
      llmJudgedTasks: number;
      heuristicJudgedTasks: number;
      findingTasks: number;
    };
  };
  scheduler: {
    concurrencyWindow: number;
    targetCount: number;
    roleCount: number;
    modelSlotCount: number;
    providerCap: number;
    explicitOverride: boolean;
  };
  artifactPath?: string;
  persistence?: { ok: boolean; error?: string; artifactId?: string };
  executorResult?: { patchesApplied: number; status: string };
  /** True when this run consumed a frozen dispatch snapshot for file evidence. */
  frozenContext?: boolean;
  /** True when any target fell back to live re-scan despite freeze request. */
  liveEvidenceAppended?: boolean;
  contextTruncated?: boolean;
  degraded?: boolean;
};

type SharedSwarmContext = {
  projectContext?: string;
  frozenScan?: TaskSwarmOptions['frozenScan'];
  frozenContext?: boolean;
  liveEvidenceAppended?: boolean;
};

async function withAbortableTimeout<T>(run: (signal: AbortSignal) => Promise<T>, timeoutMs: number): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await run(ctrl.signal);
  } catch (err) {
    if (ctrl.signal.aborted) throw new Error('timeout');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function sanitizeTargets(monorepoRoot: string, targets: string[]): string[] {
  const seen = new Set<string>();
  const safe: string[] = [];
  for (const raw of targets) {
    const target = String(raw || '').trim().replace(/\\/g, '/');
    if (!target || target.startsWith('/') || /^[a-z]:/i.test(target) || target.split('/').includes('..')) continue;
    const normalized = normalize(target).replace(/\\/g, '/');
    if (!normalized || normalized.startsWith('..') || seen.has(normalized)) continue;
    if (!existsSync(join(monorepoRoot, normalized))) continue;
    seen.add(normalized);
    safe.push(normalized);
    if (safe.length >= 50) break;
  }
  return safe;
}

function readRoleModels(hermesRoot: string, role: TaskSwarmRole, primary: string): string[] {
  try {
    const raw = JSON.parse(readFileSync(join(hermesRoot, 'config', 'hermes-llm.json'), 'utf8')) as { parallel?: { roles?: Record<string, string[]> } };
    const pool = raw.parallel?.roles?.[role] || [];
    return Array.from(new Set([primary, ...pool].filter(Boolean))).slice(0, MAX_TASK_SWARM_ROLE_MODELS);
  } catch {
    return [primary].filter(Boolean);
  }
}

function roleModelSlot(role: TaskSwarmRole, taskIndex: number, roleIndex: number, models: string[]): { modelSlot: string; models: string[] } {
  if (models.length <= 1) return { modelSlot: `${role}:0`, models };
  const slot = (taskIndex + roleIndex) % models.length;
  return { modelSlot: `${role}:${slot}`, models: [...models.slice(slot), ...models.slice(0, slot)] };
}

function providerKey(model: string): string {
  if (model.startsWith('vps/kiro-vps')) return 'vps/kiro-vps';
  if (model.startsWith('vps/vps-')) return 'vps/vps';
  return model.includes('/') ? model.split('/')[0] : model;
}

const MAX_TASK_SWARM_FILE_CHARS = 80_000;
const MAX_TASK_SWARM_CONTEXT_CHARS = 120_000;
const MAX_TASK_SWARM_ROLE_MODELS = 6;

function taskContextBudget(requested: number): number {
  return clamp(requested, 16_000, 1_000, MAX_TASK_SWARM_CONTEXT_CHARS);
}

function computeSchedulerWindow(deps: TaskSwarmDeps, targets: string[], roles: TaskSwarmRole[], opts: TaskSwarmOptions): TaskSwarmResult['scheduler'] {
  const explicitOverride = typeof opts.concurrencyWindow === 'number' && Number.isFinite(opts.concurrencyWindow);
  const primaryModels = roles.map(role => deps.llm.modelFor(role as LlmRole));
  const roleModelPools = roles.map((role, index) => readRoleModels(deps.hermesRoot, role, primaryModels[index] || role));
  const modelSlotCount = Math.max(1, roleModelPools.reduce((sum, models) => sum + Math.max(1, models.length), 0));
  const providerCount = Math.max(1, new Set(roleModelPools.flat().map(providerKey)).size);
  const providerCap = providerCount * 4;
  const dynamicWindow = Math.min(targets.length || 1, Math.max(1, modelSlotCount), providerCap, 50);
  return {
    concurrencyWindow: clamp(explicitOverride ? opts.concurrencyWindow : dynamicWindow, 1, 1, 50),
    targetCount: targets.length,
    roleCount: roles.length,
    modelSlotCount,
    providerCap,
    explicitOverride,
  };
}

function normalizeParsedFindings(items: Array<any>): RoleResult['findings'] {
  return items.slice(0, 10).map(f => ({
    severity: (['critical', 'high', 'medium', 'low', 'info'].includes(String(f.severity).toLowerCase())
      ? String(f.severity).toLowerCase()
      : 'info') as RoleResult['findings'][number]['severity'],
    issue: String(f.title || f.issue || f.evidence || f.summary || 'unspecified').slice(0, 300),
    recommendation: String(f.recommendedFix || f.recommendation || '').slice(0, 300),
    confidence: typeof f.confidence === 'number' ? Math.max(0, Math.min(100, f.confidence <= 1 ? f.confidence * 100 : f.confidence)) : 50,
  }));
}

function parseRoleFindings(summary: string): { findings: RoleResult['findings']; parseError?: string } {
  const findings: RoleResult['findings'] = [];
  const jsonLike = summary.includes('{') && summary.includes('}');

  try {
    const cleaned = summary.replace(/```json|```/g, '').trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      const parsed = JSON.parse(cleaned.slice(start, end + 1)) as { findings?: Array<any>; visible_findings?: Array<any> };
      const items = Array.isArray(parsed.findings) ? parsed.findings : (Array.isArray(parsed.visible_findings) ? parsed.visible_findings : []);
      return { findings: normalizeParsedFindings(items) };
    }
  } catch {
    return { findings, parseError: 'invalid findings JSON' };
  }

  if (jsonLike) return { findings };

  for (const line of summary.split('\n')) {
    const text = line.trim();
    if (!text || text.length < 15 || /^"?(severity|issue|recommendation|confidence)"?\s*:/i.test(text)) continue;
    const sevMatch = text.match(/\b(critical|high|medium|low|info)\b/i);
    if (sevMatch || /issue|problem|risk|violation/i.test(text)) {
      findings.push({
        severity: (sevMatch?.[1]?.toLowerCase() || 'info') as RoleResult['findings'][number]['severity'],
        issue: text.slice(0, 300),
        recommendation: '',
        confidence: 50,
      });
    }
  }

  return { findings: findings.slice(0, 10) };
}

async function runTaskRoles(
  target: string,
  taskIndex: number,
  roles: TaskSwarmRole[],
  question: string,
  deps: TaskSwarmDeps,
  opts: TaskSwarmOptions,
  shared: SharedSwarmContext,
): Promise<RoleResult[]> {
  const maxFileChars = clamp(opts.maxFileChars, 6000, 1000, MAX_TASK_SWARM_FILE_CHARS);
  const maxContextChars = opts.maxContextChars || 16000;
  const timeoutMs = opts.timeoutMs || 30000;
  const staggerMs = opts.staggerMs ?? (roles.length > 1 ? 2000 : 0);

  // Scan target file — prefer frozen dispatch snapshot (no live re-scan).
  let scanResult: ReturnType<typeof scanProjectFiles>;
  let usedFrozenBlock = false;
  if (shared.frozenContext && shared.frozenScan) {
    const want = target.replace(/\\/g, '/').replace(/^\.\//, '');
    const block = shared.frozenScan.fileBlocks.find(
      (b) => b.path.replace(/\\/g, '/').replace(/^\.\//, '') === want,
    );
    if (block) {
      usedFrozenBlock = true;
      const status = (['full', 'summary', 'truncated', 'omitted', 'unreadable', 'not_found'].includes(block.status)
        ? block.status
        : 'full') as 'full' | 'summary' | 'truncated' | 'omitted' | 'unreadable' | 'not_found';
      const incomplete = status !== 'full';
      scanResult = {
        files: [target],
        evidence: block.content,
        scope: {
          cwd: deps.monorepoRoot,
          requested: { targets: [target], includePaths: [], excludePaths: [], patterns: [], includeExtensions: [] },
          normalized: { includePaths: [], excludePaths: [], patterns: [], includeExtensions: [] },
          limits: { maxFileChars, maxFiles: 1 },
          files: [target],
          skipped: [],
          diagnostics: ['frozen_dispatch_snapshot'],
          manifest: [{ path: target, requestedBy: 'target', status }],
          completeness: {
            complete: !incomplete,
            requestedFiles: 1,
            fullFiles: status === 'full' ? 1 : 0,
            summarizedFiles: status === 'summary' ? 1 : 0,
            truncatedFiles: status === 'truncated' ? 1 : 0,
            omittedFiles: (status === 'omitted' || status === 'unreadable' || status === 'not_found') ? 1 : 0,
            entries: [{ path: target, requestedBy: 'target', status }],
          },
        },
        manifest: [{ path: target, requestedBy: 'target', status }],
        completeness: {
          complete: !incomplete,
          requestedFiles: 1,
          fullFiles: status === 'full' ? 1 : 0,
          summarizedFiles: status === 'summary' ? 1 : 0,
          truncatedFiles: status === 'truncated' ? 1 : 0,
          omittedFiles: (status === 'omitted' || status === 'unreadable' || status === 'not_found') ? 1 : 0,
          entries: [{ path: target, requestedBy: 'target', status }],
        },
        fileBlocks: [{ path: target, content: block.content, status }],
      };
    } else {
      shared.liveEvidenceAppended = true;
      scanResult = scanProjectFiles(deps.monorepoRoot, {
        targets: [target],
        maxFileChars,
        maxFiles: 1,
        cumulativeBudgetChars: maxContextChars,
        question,
      });
    }
  } else {
    scanResult = scanProjectFiles(deps.monorepoRoot, {
      targets: [target],
      maxFileChars,
      maxFiles: 1,
      cumulativeBudgetChars: maxContextChars,
      question,
    });
  }
  void usedFrozenBlock;

  const targetContext = `# Target File\n\n${scanResult.evidence}`;
  let rawContext = targetContext;
  if (opts.evidenceMode === 'project_evidence' && shared.projectContext) {
    rawContext = `${targetContext}\n\n# Project Evidence\n\n${shared.projectContext}`;
  }

  const roleLens: Record<TaskSwarmRole, string> = {
    reviewer: 'Focus on correctness, maintainability, and minimal safe fixes.',
    audit: 'Focus on security, governance, risk, and PM-gated boundaries.',
    qa: 'Focus on tests, regressions, edge cases, and verification.',
  };

  const scanIncomplete = scanResult.completeness.complete === false;
  const rolePromises = roles.map(async (role, idx): Promise<RoleResult> => {
    // Stagger role starts
    if (idx > 0 && staggerMs > 0) {
      await new Promise(resolve => setTimeout(resolve, staggerMs * idx));
    }

    const started = Date.now();
    const prompt = `${question}\n\n${roleLens[role]}\nAnalyze the supplied file. Return findings in JSON format.`;
    const originalModel = deps.llm.modelFor(role as LlmRole);
    const slot = roleModelSlot(role, taskIndex, idx, readRoleModels(deps.hermesRoot, role, originalModel));
    const attemptedModels: string[] = [];
    let lastError = 'no content';

    for (const model of slot.models) {
      attemptedModels.push(model);
      try {
        const trimmed = trimContextByTokensDetailed(rawContext, Math.floor(taskContextBudget(maxContextChars) / 3));
        const context = trimmed.text;
        const response = await withAbortableTimeout(async (signal) => deps.llm.chatWithMeta
          ? deps.llm.chatWithMeta(prompt, context, role as LlmRole, { modelOverride: model, timeoutMs, maxRetries: 0, signal })
          : { content: await deps.llm.chat(prompt, context, role as LlmRole, { timeoutMs, maxRetries: 0, signal }), model }, timeoutMs);
        const summary = response.content;
        const contextTruncated = scanIncomplete || trimmed.truncated
          || ('contextTruncated' in response && response.contextTruncated === true)
          || ('degraded' in response && response.degraded === true);

        if (!summary) {
          lastError = 'no content';
          continue;
        }

        const parsedFindings = parseRoleFindings(summary);
        return {
          role,
          status: 'ok',
          model,
          modelSlot: slot.modelSlot,
          actualModel: response.model || model,
          attemptedModels,
          fallbackUsed: attemptedModels.length > 1,
          elapsedMs: Date.now() - started,
          summary: summary.slice(0, 4000),
          parseError: parsedFindings.parseError,
          findings: parsedFindings.findings,
          coverage: {
            filesSeen: scanResult.files,
            diagnostics: scanResult.scope.diagnostics,
            limits: scanResult.scope.limits,
            complete: !contextTruncated,
            truncatedFiles: scanResult.completeness.truncatedFiles + scanResult.completeness.summarizedFiles,
            contextTruncated,
          },
        };
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'unknown error';
      } finally {
        if (model !== originalModel) deps.llm.clearOverride?.(role);
      }
    }

    const elapsedMs = Date.now() - started;
    return {
      role,
      status: lastError === 'timeout' ? 'timeout' : 'error',
      modelSlot: slot.modelSlot,
      actualModel: attemptedModels[attemptedModels.length - 1],
      attemptedModels,
      fallbackUsed: attemptedModels.length > 1,
      elapsedMs,
      summary: `[${lastError}]`,
      findings: [],
      coverage: {
        filesSeen: scanResult.files,
        diagnostics: scanResult.scope.diagnostics,
        limits: scanResult.scope.limits,
        complete: !scanIncomplete,
        truncatedFiles: scanResult.completeness.truncatedFiles + scanResult.completeness.summarizedFiles,
        contextTruncated: scanIncomplete,
      },
    };
  });

  return Promise.all(rolePromises);
}

function normalizeJudgeMode(mode?: TaskSwarmJudgeMode): Exclude<TaskSwarmJudgeMode, 'both'> {
  return mode === 'both' ? 'hybrid' : (mode || 'heuristic');
}

function findingKey(issue: string): string {
  return issue.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').slice(0, 8).join(' ');
}

function detectRoleConflicts(roles: RoleResult[]): string[] {
  const conflicts: string[] = [];
  if (roles.length >= 2 && new Set(roles.map(r => r.findings.length > 0)).size > 1) {
    conflicts.push('roles disagree on whether findings exist');
  }
  const severityRank = { info: 0, low: 1, medium: 2, high: 3, critical: 4 } as const;
  const byIssue = new Map<string, Array<{ role: TaskSwarmRole; severity: RoleResult['findings'][number]['severity'] }>>();
  for (const role of roles) {
    for (const finding of role.findings) {
      const key = findingKey(finding.issue);
      if (!key) continue;
      byIssue.set(key, [...(byIssue.get(key) || []), { role: role.role, severity: finding.severity }]);
    }
  }
  for (const [key, items] of byIssue) {
    if (items.length < 2) continue;
    const ranks = items.map(item => severityRank[item.severity]);
    if (Math.max(...ranks) - Math.min(...ranks) >= 2) {
      conflicts.push(`severity disagreement for "${key}": ${items.map(item => `${item.role}=${item.severity}`).join(', ')}`);
    }
  }
  return conflicts.slice(0, 10);
}

async function judgeTask(
  target: string,
  roles: RoleResult[],
  question: string,
  deps: TaskSwarmDeps,
  timeoutMs: number,
  judgeMode: TaskSwarmJudgeMode = 'heuristic',
): Promise<TaskJudge> {
  const criticals = roles.flatMap(r => r.findings.filter(f => f.severity === 'critical')).length;
  const highs = roles.flatMap(r => r.findings.filter(f => f.severity === 'high')).length;
  const hardFailed = roles.filter(r => r.status !== 'ok' && !r.parseError).length;
  const failed = roles.filter(r => r.status !== 'ok' || r.parseError).length;
  const noFindings = roles.every(r => r.findings.length === 0);
  const detectedConflicts = detectRoleConflicts(roles);
  const hasConflicts = detectedConflicts.length > 0;

  const normalizedJudgeMode = normalizeJudgeMode(judgeMode);
  const needsLlm = normalizedJudgeMode === 'llm' || (normalizedJudgeMode === 'hybrid' && (hasConflicts || criticals > 0));

  if (needsLlm) {
    const judgeContext = [
      `# Task: ${target}`,
      '',
      '## Question',
      question,
      '',
      '## Role Outputs',
      ...roles.map(r => [
        `### ${r.role} (${r.status})`,
        'Normalized findings:',
        JSON.stringify(r.findings.slice(0, 10)),
        'Coverage:',
        JSON.stringify(r.coverage || null),
        'Summary excerpt:',
        r.summary.slice(0, 1000),
      ].join('\n')),
      '',
      '## Deterministic conflict signals',
      JSON.stringify(detectedConflicts),
      '',
      '## Required Judgment',
      'Synthesize findings from all roles.',
      'Identify conflicts between role outputs.',
      'List blockers that prevent safe execution.',
      'Return one allowed verdict value.',
      'Include confidence 0-100.',
    ].join('\n');

    try {
      const judged = await runComposerJudgePool({
        hermesRoot: deps.hermesRoot,
        llm: deps.llm,
        question,
        context: judgeContext,
        fallbackConfidence: 50,
        timeoutMs,
      });

      return {
        verdict: failed > 0 ? 'needs_review' : judged.verdict,
        confidence: failed > 0 ? Math.min(50, judged.confidence) : judged.confidence,
        synthesis: (failed > 0 ? [`Heuristic fallback: ${failed} failed roles, noFindings=${noFindings}`] : []).concat(judged.reasons).join(' | '),
        conflicts: [...detectedConflicts, ...judged.reasons.filter(r => /conflict|disagree/i.test(r))].slice(0, 10),
        blockers: roles.flatMap(r => 
          r.findings
            .filter(f => f.severity === 'critical' || f.severity === 'high')
            .map(f => f.issue)
        ).slice(0, 5),
        allowedFiles: [target],
        mode: judged.mode,
        judgeMode: normalizedJudgeMode,
        skipped: false,
        degraded: judged.degraded,
        fallbackUsed: judged.fallbackUsed,
      };
    } catch {
      // Fall through to heuristic
    }
  }

  const verdict = hardFailed >= roles.length ? 'failed'
    : criticals > 0 ? 'needs_review'
    : highs > 2 ? 'needs_review'
    : failed > 0 ? 'needs_review'
    : 'pass';

  return {
    verdict,
    confidence: 50,
    synthesis: `Heuristic: ${failed} failed roles, ${criticals} critical, ${highs} high findings`,
    conflicts: detectedConflicts,
    blockers: roles.flatMap(r => 
      r.findings
        .filter(f => f.severity === 'critical')
        .map(f => f.issue)
    ).slice(0, 5),
    allowedFiles: [target],
    mode: 'heuristic',
    judgeMode: normalizedJudgeMode,
    skipped: false,
    degraded: false,
    fallbackUsed: false,
  };
}

async function runTask(
  target: string,
  taskIndex: number,
  question: string,
  roles: TaskSwarmRole[],
  deps: TaskSwarmDeps,
  opts: TaskSwarmOptions,
  shared: SharedSwarmContext,
): Promise<TaskResult> {
  const started = Date.now();
  
  // Run all roles in parallel for this task
  const roleResults = await runTaskRoles(target, taskIndex, roles, question, deps, opts, shared);
  const contextTruncated = roleResults.some(r => r.coverage?.contextTruncated === true || r.coverage?.complete === false);
  
  const judge = opts.judge === false
    ? {
      verdict: (contextTruncated ? 'needs_review' : 'pass') as 'pass' | 'needs_review',
      confidence: contextTruncated ? 40 : 100,
      synthesis: contextTruncated ? 'skipped_with_truncated_context' : 'skipped',
      conflicts: [],
      blockers: contextTruncated ? ['context_truncated'] : [],
      allowedFiles: [target],
      mode: 'skipped' as const,
      judgeMode: normalizeJudgeMode(opts.judgeMode),
      skipped: true,
      degraded: contextTruncated,
      fallbackUsed: false,
    }
    : await judgeTask(target, roleResults, question, deps, opts.timeoutMs || 30000, opts.judgeMode || 'heuristic');

  if (contextTruncated && judge.verdict === 'pass') {
    judge.verdict = 'needs_review';
    judge.degraded = true;
    judge.blockers = [...new Set([...judge.blockers, 'context_truncated'])];
    judge.synthesis = `${judge.synthesis} [contextTruncated]`.trim();
  }
  
  return {
    target,
    roles: roleResults,
    judge,
    elapsedMs: Date.now() - started,
  };
}

function writeTaskSwarmArtifact(deps: TaskSwarmDeps, opts: TaskSwarmOptions, result: TaskSwarmResult): string | undefined {
  if (!opts.persistAggregate) return undefined;
  const runId = (opts.runId || `task_swarm_${Date.now()}`).replace(/[^a-z0-9_.-]/gi, '_');
  const projectSlug = deps.projectSlug.replace(/[^a-z0-9_-]/gi, '_');
  const dir = join(deps.hermesRoot, 'projects', projectSlug, 'runtime', 'evidence', 'composer', 'file-review');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${runId}.json`);
  writeFileSync(file, JSON.stringify({
    schemaVersion: '1',
    questionDigest: digestLabel(result.question),
    summary: result.summary,
    aggregate: {
      conflictCount: result.aggregate.conflicts.length,
      blockerTargetCount: result.aggregate.blockerTargets.length,
      allowedFileCount: result.aggregate.allowedFiles.length,
      executorReady: result.aggregate.executorReady,
      judgeHealth: result.aggregate.judgeHealth,
    },
    scheduler: result.scheduler,
    totalElapsedMs: result.totalElapsedMs,
    frozenContext: result.frozenContext === true,
    liveEvidenceAppended: result.liveEvidenceAppended === true,
    contextTruncated: result.contextTruncated === true,
    degraded: result.degraded === true,
  }, null, 2));
  return file;
}

async function persistTaskSwarmArtifact(deps: TaskSwarmDeps, opts: TaskSwarmOptions, result: TaskSwarmResult): Promise<TaskSwarmResult['persistence']> {
  if (!result.artifactPath) return undefined;
  const { getPool, resolveProjectId, computeFileDigest, getFileSizeBytes, computeRetentionUntil } = await import('../persistence/executor-persistence-internal.js');
  const pool = await getPool();
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: any = null;
  try {
    client = await (pool as any).connect();
    const projectId = await resolveProjectId(client, deps.projectSlug);
    const jobId = (opts.runId || `task_swarm_${Date.now()}`).replace(/[^a-z0-9_.-]/gi, '_');
    const artifactId = `art_${randomUUID()}`;
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO advisor_jobs (id, project_id, project_slug, question, pipeline, status, verdict, reason, pm_approved, run_mode, total_duration_ms, started_at, finished_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, 'finished', $6, $7, false, 'parallel', $8, now(), now())
       ON CONFLICT (id) DO UPDATE SET status='finished', verdict=EXCLUDED.verdict, reason=EXCLUDED.reason, total_duration_ms=EXCLUDED.total_duration_ms, finished_at=now()`,
      [jobId, projectId, deps.projectSlug, digestLabel(opts.question), JSON.stringify([{ role: 'task_swarm', targets: result.summary.totalTasks }]), result.aggregate.executorReady ? 'pass' : 'needs_review', digestLabel(JSON.stringify(result.summary)), result.totalElapsedMs],
    );
    await client.query(
      `INSERT INTO artifact_registry (id, project_id, project_slug, job_id, job_type, artifact_type, lifecycle_state, path, digest, size_bytes, retention_until, metadata)
       VALUES ($1, $2, $3, $4, 'advisor_jobs', 'advisor', 'generated', $5, $6, $7, $8, $9::jsonb)`,
      [artifactId, projectId, deps.projectSlug, jobId, result.artifactPath, computeFileDigest(result.artifactPath), getFileSizeBytes(result.artifactPath), computeRetentionUntil('advisor'), JSON.stringify({
        source: 'task_swarm',
        conflictCount: result.aggregate.conflicts.length,
        blockerTargetCount: result.aggregate.blockerTargets.length,
        allowedFileCount: result.aggregate.allowedFiles.length,
        executorReady: result.aggregate.executorReady,
        judgeHealth: result.aggregate.judgeHealth,
      })],
    );
    await client.query(
      `INSERT INTO artifact_events (id, artifact_id, job_id, job_type, event_type, metadata) VALUES ($1, $2, $3, 'advisor_jobs', 'generated', $4::jsonb)`,
      [`artevt_${randomUUID()}`, artifactId, jobId, JSON.stringify({ path: result.artifactPath, source: 'task_swarm' })],
    );
    await client.query('COMMIT');
    return { ok: true, artifactId };
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => undefined);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    if (client) try { client.release(); } catch { /* */ }
  }
}

export async function runTaskSwarm(
  deps: TaskSwarmDeps,
  opts: TaskSwarmOptions,
): Promise<TaskSwarmResult> {
  const started = Date.now();
  
  const targets = sanitizeTargets(deps.monorepoRoot, opts.targets);
  const roles: TaskSwarmRole[] = opts.roles?.length 
    ? opts.roles 
    : ['reviewer', 'audit', 'qa'];
  
  const scheduler = computeSchedulerWindow(deps, targets, roles, opts);
  const concurrencyWindow = scheduler.concurrencyWindow;
  const shared: SharedSwarmContext = {
    frozenContext: opts.frozenContext === true && Boolean(opts.frozenScan),
    frozenScan: opts.frozenScan,
    liveEvidenceAppended: false,
  };
  if (opts.evidenceMode === 'project_evidence') {
    if (opts.frozenContext && typeof opts.frozenProjectContext === 'string' && opts.frozenProjectContext.trim()) {
      shared.projectContext = opts.frozenProjectContext.trim();
    } else {
      const pack = buildContextPack({
        hermesRoot: deps.hermesRoot,
        monorepoRoot: deps.monorepoRoot,
        projectSlug: deps.projectSlug,
        userInput: opts.question,
        role: 'reviewer',
      });
      shared.projectContext = pack.context.trimmed?.context || '';
    }
  }
  
  const tasks: TaskResult[] = [];
  const pending = targets.map((target, index) => ({ target, index }));
  
  // Windowed execution: max K tasks at once
  while (pending.length > 0) {
    const batch = pending.splice(0, concurrencyWindow);
    const batchResults = await Promise.all(
      batch.map(task => runTask(task.target, task.index, opts.question, roles, deps, opts, shared))
    );
    tasks.push(...batchResults);
  }
  
  const summary = {
    totalTasks: tasks.length,
    passedTasks: tasks.filter(t => t.judge.verdict === 'pass').length,
    needsReviewTasks: tasks.filter(t => t.judge.verdict === 'needs_review').length,
    failedTasks: tasks.filter(t => t.judge.verdict === 'failed').length,
  };
  const blockerTargets = tasks.filter(t => t.judge.blockers.length > 0 || t.judge.verdict === 'failed').map(t => t.target);
  const conflicts = tasks.flatMap(t => t.judge.conflicts.map(c => `${t.target}: ${c}`));
  const allowedFiles = Array.from(new Set(tasks.flatMap(t => t.judge.allowedFiles)));
  const judgeHealth = {
    skippedTasks: tasks.filter(t => t.judge.skipped).length,
    degradedTasks: tasks.filter(t => t.judge.degraded).length,
    fallbackTasks: tasks.filter(t => t.judge.fallbackUsed).length,
    llmJudgedTasks: tasks.filter(t => t.judge.mode === 'llm').length,
    heuristicJudgedTasks: tasks.filter(t => t.judge.mode === 'heuristic').length,
    findingTasks: tasks.filter(t => t.roles.some(r => r.findings.length > 0)).length,
  };
  const liveEvidenceAppended = shared.liveEvidenceAppended === true;
  const contextTruncated = liveEvidenceAppended
    || tasks.some(t => t.roles.some(r => r.coverage?.contextTruncated === true || r.coverage?.complete === false))
    || (opts.frozenScan?.completeness.complete === false);
  const aggregate = {
    conflicts,
    blockerTargets,
    allowedFiles,
    executorReady: tasks.length > 0
      && tasks.every(t => t.judge.verdict === 'pass')
      && conflicts.length === 0
      && blockerTargets.length === 0
      && judgeHealth.skippedTasks === 0
      && judgeHealth.degradedTasks === 0
      && judgeHealth.findingTasks === 0
      && !liveEvidenceAppended
      && !contextTruncated,
    judgeHealth,
  };
  
  const result: TaskSwarmResult = {
    question: opts.question,
    tasks,
    totalElapsedMs: Date.now() - started,
    summary,
    aggregate,
    scheduler,
    frozenContext: shared.frozenContext === true,
    liveEvidenceAppended,
    contextTruncated,
    degraded: contextTruncated || liveEvidenceAppended,
  };

  // Auto-wire to executor if all pass + no conflicts + allowedFiles provided
  if (opts.autoWireExecutor && aggregate.executorReady && opts.allowedFiles?.length) {
    // Collect patches from task findings (role recommendations that look like patches)
    // ponytail: task roles don't output structured patches yet — wire when they do
    // For now, allowedFiles from judges can be used by caller to run executor_pool separately
  }

  result.artifactPath = writeTaskSwarmArtifact(deps, opts, result);
  result.persistence = await persistTaskSwarmArtifact(deps, opts, result);
  return result;
}
