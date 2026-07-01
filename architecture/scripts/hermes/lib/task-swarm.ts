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

import type { LlmClient, LlmRole } from './llm.js';
import { scanProjectFiles } from './file-scanner.js';
import { buildContextPack, type ContextPackRole } from './context-pack.js';
import { trimContextByTokens } from './tokenizer.js';
import { runComposerJudgePool } from './composer-judge-pool.js';
import { clamp } from './utils.js';

export type TaskSwarmRole = 'reviewer' | 'audit' | 'qa';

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
  elapsedMs?: number;
  summary: string;
  findings: Array<{
    severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
    issue: string;
    recommendation: string;
    confidence: number;
  }>;
};

export type TaskJudge = {
  verdict: 'pass' | 'needs_review' | 'failed';
  confidence: number;
  synthesis: string;
  conflicts: string[];
  blockers: string[];
  allowedFiles: string[];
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
};

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  // ponytail: LlmClient has no AbortSignal; this clears timer but cannot cancel provider request.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function parseRoleFindings(summary: string): RoleResult['findings'] {
  const findings: RoleResult['findings'] = [];
  
  // Try JSON parse first
  try {
    const jsonMatch = summary.match(/\{[\s\S]*"findings"[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]) as { findings?: Array<any> };
      if (Array.isArray(parsed.findings)) {
        return parsed.findings.slice(0, 10).map(f => ({
          severity: (['critical', 'high', 'medium', 'low', 'info'].includes(String(f.severity).toLowerCase())
            ? String(f.severity).toLowerCase()
            : 'info') as RoleResult['findings'][number]['severity'],
          issue: String(f.title || f.issue || f.evidence || 'unspecified').slice(0, 300),
          recommendation: String(f.recommendedFix || f.recommendation || '').slice(0, 300),
          confidence: typeof f.confidence === 'number' ? Math.max(0, Math.min(100, f.confidence)) : 50,
        }));
      }
    }
  } catch {
    // fallback to text parsing
  }

  // Fallback: line-by-line extraction
  for (const line of summary.split('\n')) {
    const text = line.trim();
    if (!text || text.length < 15) continue;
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

  return findings.slice(0, 10);
}

async function runTaskRoles(
  target: string,
  roles: TaskSwarmRole[],
  question: string,
  deps: TaskSwarmDeps,
  opts: TaskSwarmOptions,
): Promise<RoleResult[]> {
  const maxFileChars = opts.maxFileChars || 6000;
  const maxContextChars = opts.maxContextChars || 16000;
  const timeoutMs = opts.timeoutMs || 30000;
  const staggerMs = opts.staggerMs || 500;

  // Scan target file
  const scanResult = scanProjectFiles(deps.monorepoRoot, {
    includePaths: [target],
    maxFileChars,
    maxFiles: 1,
  });

  let context = '';
  if (opts.evidenceMode === 'project_evidence') {
    const pack = buildContextPack({
      hermesRoot: deps.hermesRoot,
      monorepoRoot: deps.monorepoRoot,
      projectSlug: deps.projectSlug,
      userInput: question,
      role: 'reviewer',
    });
    context = trimContextByTokens(pack.context.trimmed?.context || '', Math.floor(maxContextChars / 3));
  } else {
    context = `# Target File\n\n${scanResult.evidence}`;
  }

  const prompt = `${question}\n\nAnalyze the supplied file. Return findings in JSON format.`;

  const rolePromises = roles.map(async (role, idx): Promise<RoleResult> => {
    // Stagger role starts
    if (idx > 0 && staggerMs > 0) {
      await new Promise(resolve => setTimeout(resolve, staggerMs * idx));
    }

    const started = Date.now();
    try {
      const summary = await withTimeout(
        deps.llm.chat(prompt, context, role as LlmRole),
        timeoutMs,
      );

      const elapsedMs = Date.now() - started;
      
      if (!summary) {
        return {
          role,
          status: 'error',
          elapsedMs,
          summary: '[no content]',
          findings: [],
        };
      }

      return {
        role,
        status: 'ok',
        model: deps.llm.modelFor(role as LlmRole),
        elapsedMs,
        summary: summary.slice(0, 4000),
        findings: parseRoleFindings(summary),
      };
    } catch (err) {
      const elapsedMs = Date.now() - started;
      return {
        role,
        status: err instanceof Error && err.message === 'timeout' ? 'timeout' : 'error',
        elapsedMs,
        summary: `[${err instanceof Error ? err.message : 'unknown error'}]`,
        findings: [],
      };
    }
  });

  return Promise.all(rolePromises);
}

async function judgeTask(
  target: string,
  roles: RoleResult[],
  question: string,
  deps: TaskSwarmDeps,
  timeoutMs: number,
): Promise<TaskJudge> {
  const judgeContext = [
    `# Task: ${target}`,
    '',
    '## Question',
    question,
    '',
    '## Role Outputs',
    ...roles.map(r => [
      `### ${r.role} (${r.status})`,
      r.summary.slice(0, 1000),
    ].join('\n')),
    '',
    '## Required Judgment',
    'Synthesize findings from all roles.',
    'Identify conflicts between role outputs.',
    'List blockers that prevent safe execution.',
    'Return verdict: pass / needs_review / failed.',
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
      verdict: judged.verdict,
      confidence: judged.confidence,
      synthesis: judged.reasons.join(' | '),
      conflicts: judged.reasons.filter(r => /conflict|disagree/i.test(r)),
      blockers: roles.flatMap(r => 
        r.findings
          .filter(f => f.severity === 'critical' || f.severity === 'high')
          .map(f => f.issue)
      ).slice(0, 5),
      allowedFiles: [target],
    };
  } catch {
    // Fallback heuristic judge
    const criticals = roles.flatMap(r => r.findings.filter(f => f.severity === 'critical')).length;
    const highs = roles.flatMap(r => r.findings.filter(f => f.severity === 'high')).length;
    const failed = roles.filter(r => r.status !== 'ok').length;

    const verdict = failed > roles.length / 2 ? 'failed'
      : criticals > 0 ? 'needs_review'
      : highs > 2 ? 'needs_review'
      : 'pass';

    return {
      verdict,
      confidence: 50,
      synthesis: `Heuristic: ${failed} failed roles, ${criticals} critical, ${highs} high findings`,
      conflicts: [],
      blockers: roles.flatMap(r => 
        r.findings
          .filter(f => f.severity === 'critical')
          .map(f => f.issue)
      ).slice(0, 5),
      allowedFiles: [target],
    };
  }
}

async function runTask(
  target: string,
  question: string,
  roles: TaskSwarmRole[],
  deps: TaskSwarmDeps,
  opts: TaskSwarmOptions,
): Promise<TaskResult> {
  const started = Date.now();
  
  // Run all roles in parallel for this task
  const roleResults = await runTaskRoles(target, roles, question, deps, opts);
  
  // Judge task
  const judge = await judgeTask(target, roleResults, question, deps, opts.timeoutMs || 30000);
  
  return {
    target,
    roles: roleResults,
    judge,
    elapsedMs: Date.now() - started,
  };
}

export async function runTaskSwarm(
  deps: TaskSwarmDeps,
  opts: TaskSwarmOptions,
): Promise<TaskSwarmResult> {
  const started = Date.now();
  
  const targets = opts.targets.slice(0, 50); // Safety cap
  const roles: TaskSwarmRole[] = opts.roles?.length 
    ? opts.roles 
    : ['reviewer', 'audit', 'qa'];
  
  const concurrencyWindow = clamp(opts.concurrencyWindow, 3, 1, 10);
  
  const tasks: TaskResult[] = [];
  const pending = [...targets];
  
  // Windowed execution: max K tasks at once
  while (pending.length > 0) {
    const batch = pending.splice(0, concurrencyWindow);
    const batchResults = await Promise.all(
      batch.map(target => runTask(target, opts.question, roles, deps, opts))
    );
    tasks.push(...batchResults);
  }
  
  const summary = {
    totalTasks: tasks.length,
    passedTasks: tasks.filter(t => t.judge.verdict === 'pass').length,
    needsReviewTasks: tasks.filter(t => t.judge.verdict === 'needs_review').length,
    failedTasks: tasks.filter(t => t.judge.verdict === 'failed').length,
  };
  
  return {
    question: opts.question,
    tasks,
    totalElapsedMs: Date.now() - started,
    summary,
  };
}
