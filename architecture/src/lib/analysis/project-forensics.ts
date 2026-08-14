import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { prioritizedTrim } from '../context/tokenizer.js';
import { consolidateReports, normalizeAuditReport, type ConsolidatedAuditReport, type NormalizedAuditReport } from './audit-normalizer.js';
import { buildExecutorTaskPack, buildPatchPlan, type ExecutorTaskPack, type PatchPlan } from './audit-patch-planner.js';
import { judgeConsolidatedAudit, type ConsolidationJudgeResult } from './audit-consolidation-judge.js';
import { runComposerJudgePool, type ComposerJudgePoolResult } from '../composer/composer-judge-pool.js';
import { scanProjectFiles, resolveScanScope, type ScanScopeResult, type ContextCompleteness } from '../search/file-scanner.js';
import { runExecutorPool, type ExecutorPoolInput } from '../persistence/executor-pool.js';
import type { LlmClient, LlmRole } from '../core/llm.js';
import { readRoleModels, providerKey, estimatedTokens, capacitySkipReason, loadHermesLlmConfig, type ModelMetadata } from '../core/provider-limits.js';

export type ProjectScanRole = 'architect' | 'planner' | 'qa' | 'reviewer' | 'audit';

export type ProjectScanInput = {
  question: string;
  projectSlug: string;
  hermesRoot: string;
  monorepoRoot: string;
  llm: LlmClient;
  targets?: string[];
  includePaths?: string[];
  excludePaths?: string[];
  patterns?: string[];
  includeExtensions?: string[];
  roles?: ProjectScanRole[];
  rolePrompts?: Partial<Record<ProjectScanRole, string>>;
  judgeMode?: 'heuristic' | 'llm' | 'both';
  batchSize?: number;
  maxBatches?: number;
  maxFileChars?: number;
  maxContextChars?: number;
  timeoutMs?: number;
  prepareExecutorPack?: boolean;
  judgeConsolidation?: boolean;
  autoWireExecutor?: boolean;
  allowedFiles?: string[];
  /** When true with frozenScan, skip live resolveScanScope / scanProjectFiles for batch evidence. */
  frozenContext?: boolean;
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

export type ProjectScanFinding = {
  batch: number;
  role: ProjectScanRole;
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
  file?: string;
  summary: string;
  sourceStatus?: 'confirmed' | 'unverified' | 'false_positive';
  confidence?: number;
};

export type ProjectScanPipelineNote = {
  batch: number;
  role: ProjectScanRole;
  type: string;
  message: string;
};

export type ProjectScanResult = {
  projectSlug: string;
  cwd: string;
  scope: { includePaths: string[]; excludePaths: string[]; patterns: string[]; extensions: string[]; targets?: string[]; diagnostics?: string[]; skipped?: ScanScopeResult['skipped']; limits?: ScanScopeResult['limits'] };
  roles: ProjectScanRole[];
  filesMatched: number;
  totalFilesInScope: number;
  batches: Array<{
    index: number;
    files: string[];
    results: Array<{ role: ProjectScanRole; status: string; model?: string; elapsedMs?: number; summary: string }>;
    judge: { verdict: 'pass' | 'needs_review' | 'failed'; score: number; confidence?: number; votes?: ComposerJudgePoolResult['votes']; consensus?: boolean; judges?: ComposerJudgePoolResult['judges']; reasons: string[]; mode?: string; llmSummary?: string; degraded?: boolean };
  }>;
  findings: ProjectScanFinding[];
  pipelineNotes: ProjectScanPipelineNote[];
  severityCounts: Record<string, number>;
  modelStats?: Record<string, { attempted: number; succeeded: number; skipped: number; errors: number }>;
  finalJudge: { verdict: 'pass' | 'needs_review' | 'failed'; score: number; confidence?: number; votes?: ComposerJudgePoolResult['votes']; consensus?: boolean; judges?: ComposerJudgePoolResult['judges']; reasons: string[]; mode?: string; degraded?: boolean; contextTruncated?: boolean };
  normalizedReport?: NormalizedAuditReport;
  consolidatedReport?: ConsolidatedAuditReport;
  consolidationJudge?: ConsolidationJudgeResult;
  patchPlan?: PatchPlan;
  executorTaskPack?: ExecutorTaskPack;
  executorResult?: { patchesApplied: number; status: string };
  artifactPath?: string;
  frozenContext?: boolean;
  liveEvidenceAppended?: boolean;
};

const DEFAULT_EXCLUDES = ['node_modules/', '.next/', 'dist/', 'build/', 'coverage/', '.git/'];
const DEFAULT_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.md', '.json'];

type LlmModelOverride = LlmClient & { overrideModel?: (role: string, model: string) => void; clearOverride?: (role: string) => void };

function sliceFrozenBatchEvidence(
  scan: NonNullable<ProjectScanInput['frozenScan']>,
  paths: string[],
): { evidence: string; missing: string[]; found: string[] } {
  const found: string[] = [];
  const missing: string[] = [];
  const blocks: string[] = [];
  for (const path of paths) {
    const want = path.replace(/\\/g, '/').replace(/^\.\//, '');
    const block = scan.fileBlocks.find((b) => b.path.replace(/\\/g, '/').replace(/^\.\//, '') === want);
    if (block) {
      found.push(path);
      blocks.push(block.content);
    } else {
      missing.push(path);
    }
  }
  return { evidence: blocks.join('\n\n---\n\n'), missing, found };
}

function spreadRoleModelQueues(roleModels: Array<{ role: ProjectScanRole; models: string[] }>): Record<ProjectScanRole, string[]> {
  const usedModels = new Set<string>();
  const usedProviders = new Set<string>();
  const queues: Partial<Record<ProjectScanRole, string[]>> = {};
  for (const entry of roleModels) {
    const uniqueModels = Array.from(new Set(entry.models.filter(Boolean)));
    const availableModels = uniqueModels.filter((model) => !usedModels.has(model));
    const picked = availableModels.find((model) => !usedProviders.has(providerKey(model)))
      || availableModels[0]
      || uniqueModels.find((model) => !usedProviders.has(providerKey(model)))
      || uniqueModels[0];
    if (!picked) {
      queues[entry.role] = [];
      continue;
    }
    usedModels.add(picked);
    usedProviders.add(providerKey(picked));
    queues[entry.role] = [picked, ...uniqueModels.filter((model) => model !== picked)];
  }
  return queues as Record<ProjectScanRole, string[]>;
}

function clamp(n: unknown, fallback: number, min: number, max: number): number {
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(v)));
}

function norm(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '');
}

const JSON_INSTRUCTION = `\n\nReturn ONLY valid JSON, no markdown fences, no prose. Schema:\n{"findings":[{"id":"string","status":"confirmed|unverified|false_positive","severity":"critical|high|medium|low|info","file":"string","lines":"string|null","title":"string","evidence":"string","risk":"string","recommendedFix":"string","standardizationPattern":"string|null","confidence":0}],"pipelineNotes":[{"type":"truncated_file|no_content|low_evidence|role_failed","message":"string"}]}`;

function defaultRolePrompt(role: ProjectScanRole): string {
  const base = 'Analyze only the supplied files. Do not assume framework, runtime, domain, routes, UI, DB, tests, or deployment. Return concrete findings only. Cite file paths. No generic advice. Include severity (critical/high/medium/low/info) and recommended fix.';
  const focus: Record<ProjectScanRole, string> = {
    architect: ' Focus structural consistency, boundaries, coupling, duplication, ownership, dependency direction, naming, and cross-file patterns.',
    planner: ' Produce an evidence-based fix/verification plan only for findings visible in this batch; include safe ordering and unresolved questions.',
    qa: ' Focus observable behavior, validation gaps, regression risk, edge cases, error handling, and checks that can be run from available evidence.',
    reviewer: ' Focus correctness, maintainability, readability, type/API contracts, state/data flow, and implementation consistency.',
    audit: ' Focus security, authorization, isolation, data integrity, destructive operations, secrets, compliance, and boundary risks when evidence exists.',
  };
  return base + focus[role] + JSON_INSTRUCTION;
}

function judgeBatch(results: Array<{ role: string; summary: string; status: string }>): { verdict: 'pass' | 'needs_review' | 'failed'; score: number; reasons: string[]; mode: string } {
  const joined = results.map((r) => r.summary).join('\n').toLowerCase();
  const failures = results.filter((r) => r.status !== 'ok').length;
  const criticals = results.reduce((n, r) => n + r.summary.split('\n').filter((line) => /^(?:[-*]\s*)?(?:severity:\s*)?critical\b/i.test(line.trim())).length, 0);
  const highs = results.reduce((n, r) => n + r.summary.split('\n').filter((line) => /^(?:[-*]\s*)?(?:severity:\s*)?high\b/i.test(line.trim())).length, 0);
  const specifics = (joined.match(/`[^`]+`|["'][^"']+["']|\/[^\s]+\.(tsx?|jsx?)/g) || []).length;
  let score = 80 - failures * 20 - criticals * 5 - highs * 2 + Math.min(20, specifics);
  score = Math.max(0, Math.min(100, score));
  const verdict = failures > results.length / 2 ? 'failed' : score < 60 || criticals > 2 ? 'needs_review' : 'pass';
  const reasons: string[] = [];
  if (failures) reasons.push(`${failures}/${results.length} roles failed`);
  if (criticals) reasons.push(`${criticals} critical finding(s)`);
  if (!specifics) reasons.push('low path-specific evidence in summaries');
  return { verdict, score, reasons, mode: 'heuristic' };
}

async function composerJudgeBatch(input: {
  hermesRoot: string;
  projectSlug: string;
  llm: LlmClient;
  question: string;
  context: string;
  files: string[];
  results: Array<{ role: ProjectScanRole; status: string; summary: string }>;
  heuristic: ReturnType<typeof judgeBatch>;
  timeoutMs: number;
  completeness?: ContextCompleteness;
}): Promise<ProjectScanResult['batches'][number]['judge']> {
  const judgeContext = [
    '=== PROJECT FORENSICS BATCH ===',
    `Files:\n${input.files.map((f) => `- ${f}`).join('\n')}`,
    '',
    '=== ORIGINAL TASK ===',
    input.question,
    '',
    '=== WORKER ROLE OUTPUTS ===',
    ...input.results.map((r) => [`## ${r.role} (${r.status})`, r.summary].join('\n')),
    '',
    '=== HEURISTIC PRECHECK ===',
    JSON.stringify(input.heuristic),
    '',
    '=== REQUIRED JUDGMENT ===',
    'Judge whether worker findings are supported by supplied evidence/context.',
    'Detect hallucinated paths, role conflicts, invalid severity, and missing evidence.',
    'Return final verdict: PASS, FAIL, or NEEDS_PM_REVIEW. Include confidence 0-100 and 1-3 reasons.',
  ].join('\n');
  const projectSlug = input.projectSlug.replace(/[^a-z0-9_-]/gi, '_');
  const safeBatch = input.files.join('_').replace(/[^a-z0-9_.-]/gi, '_').slice(0, 80);
  const judgeInputDir = join(input.hermesRoot, 'projects', projectSlug, 'runtime', 'evidence', 'composer', 'judge-inputs', `batch_audit_${Date.now()}_${safeBatch}`);
  const artifactPaths: string[] = [];
  try {
    mkdirSync(judgeInputDir, { recursive: true });
    for (const r of input.results) {
      const filePath = join(judgeInputDir, `${r.role}.md`);
      writeFileSync(filePath, [`# ${r.role} batch output`, `Status: ${r.status}`, '', r.summary].join('\n'), 'utf8');
      artifactPaths.push(filePath);
    }
  } catch {
    // Non-fatal: judge falls back to context string.
  }

const judged = await runComposerJudgePool({
    hermesRoot: input.hermesRoot,
    llm: input.llm,
    question: input.question,
    context: input.context,
    fallbackConfidence: 50,
    timeoutMs: input.timeoutMs,
    completeness: input.completeness,
  });
  return {
    verdict: judged.verdict,
    score: judged.confidence,
    confidence: judged.confidence,
    votes: judged.votes,
    consensus: judged.consensus,
    judges: judged.judges,
    reasons: judged.reasons,
    mode: 'composer_judge_pool',
    llmSummary: JSON.stringify({ votes: judged.votes, consensus: judged.consensus }),
  };
}

function parseWorkerJson(summary: string): unknown | null {
  const jsonStart = summary.search(/\{[\s\S]*"findings"[\s\S]*\}/);
  if (jsonStart < 0) return null;
  try {
    const candidate = summary.slice(jsonStart).replace(/```json|```/g, '').trim();
    const endIdx = candidate.lastIndexOf('}');
    return endIdx > 0 ? JSON.parse(candidate.slice(0, endIdx + 1)) : null;
  } catch { return null; }
}

function extractPipelineNotes(batch: number, role: ProjectScanRole, summary: string): ProjectScanPipelineNote[] {
  const parsed = parseWorkerJson(summary) as { pipelineNotes?: Array<Record<string, unknown>> } | null;
  if (!parsed || !Array.isArray(parsed.pipelineNotes)) return [];
  return parsed.pipelineNotes.slice(0, 20).map((n) => ({
    batch,
    role,
    type: String(n.type || 'unknown').slice(0, 80),
    message: String(n.message || '').slice(0, 500),
  }));
}

function writeBatchAuditArtifact(hermesRoot: string, projectSlug: string, result: ProjectScanResult): string {
  const safeSlug = projectSlug.replace(/[^a-z0-9_-]/gi, '_') || '_hermes';
  const dir = join(hermesRoot, 'projects', safeSlug, 'runtime', 'evidence', 'composer', 'batch-audit');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `batch_audit_${Date.now()}_${randomUUID().slice(0, 8)}.json`);
  writeFileSync(file, JSON.stringify(result, null, 2), 'utf8');
  return file;
}

function extractFindings(batch: number, role: ProjectScanRole, summary: string): ProjectScanFinding[] {
  const parsed = parseWorkerJson(summary) as { findings?: Array<Record<string, unknown>> } | null;
  if (parsed && Array.isArray(parsed.findings)) {
    return parsed.findings.slice(0, 30).map((f) => ({
      batch, role,
      severity: (['critical', 'high', 'medium', 'low', 'info'].includes(String(f.severity).toLowerCase()) ? String(f.severity).toLowerCase() : 'info') as ProjectScanFinding['severity'],
      file: f.file ? String(f.file) : undefined,
      summary: String(f.title || f.evidence || f.risk || 'unspecified').slice(0, 500),
      sourceStatus: (['confirmed', 'unverified', 'false_positive'].includes(String(f.status).toLowerCase()) ? String(f.status).toLowerCase() : 'unverified') as ProjectScanFinding['sourceStatus'],
      confidence: typeof f.confidence === 'number' ? f.confidence : undefined,
    }));
  }
  const findings: ProjectScanFinding[] = [];
  for (const line of summary.split('\n')) {
    const text = line.trim();
    if (!text || text.length < 15) continue;
    const sev = (text.match(/\b(critical|high|medium|low|info)\b/i)?.[1]?.toLowerCase() || 'info') as ProjectScanFinding['severity'];
    const file = text.match(/([\w./()\[\]-]+\.(?:tsx|ts|jsx|js))/)?.[1];
    if (file || /critical|high|medium|low|inconsistent|mismatch|missing|duplicate|risk/i.test(text)) {
      findings.push({ batch, role, severity: sev, file, summary: text.slice(0, 500) });
    }
  }
  return findings.slice(0, 30);
}

export async function runProjectForensicsScan(input: ProjectScanInput): Promise<ProjectScanResult> {
  const targets = (input.targets?.length ? input.targets : []).map(norm);
  const includePaths = (input.includePaths?.length ? input.includePaths : []).map(norm);
  if (!targets.length && !includePaths.length) throw new Error('targets or includePaths is required. Pass explicit project-relative scope; use ["."] only when intentionally scanning the full project.');
  const excludePaths = [...DEFAULT_EXCLUDES, ...(input.excludePaths || [])].map(norm);
  const patterns = input.patterns?.length ? input.patterns : [];
  const explicitFileScope = targets.length > 0 && targets.every((p) => /\.\w+$/.test(p) && !p.includes('*'));
  if (!patterns.length && !explicitFileScope) throw new Error('patterns is required for broad scans. Explicit file targets may omit patterns.');
  const roles: ProjectScanRole[] = (input.roles?.length ? input.roles : []) as ProjectScanRole[];
  if (!roles.length) throw new Error('roles is required. Pass explicit roles to run (architect/planner/qa/reviewer/audit).');
  const extensions = input.includeExtensions?.length ? input.includeExtensions : DEFAULT_EXTENSIONS;
  const batchSize = clamp(input.batchSize, 12, 1, 40);
  const maxBatches = clamp(input.maxBatches, 8, 1, 50);
  const maxFileChars = clamp(input.maxFileChars, 6000, 500, 20000);
  const maxContextChars = clamp(input.maxContextChars, 50000, 4000, 120000);
  const timeoutMs = clamp(input.timeoutMs, 60000, 5000, 180000);
  const roleOverrides = input.rolePrompts || {};
  const judgeMode = input.judgeMode || 'both';
  const modelMetadata = loadHermesLlmConfig(input.hermesRoot).modelMetadata || {};
  const modelStats: NonNullable<ProjectScanResult['modelStats']> = {};
  const noteModel = (model: string, field: 'attempted' | 'succeeded' | 'skipped' | 'errors') => {
    const stat = modelStats[model] || { attempted: 0, succeeded: 0, skipped: 0, errors: 0 };
    stat[field] += 1;
    modelStats[model] = stat;
  };

  const cwd = input.monorepoRoot;
  if (!existsSync(cwd)) throw new Error(`project root not found: ${cwd}`);

  const useFrozen = input.frozenContext === true && Boolean(input.frozenScan?.fileBlocks?.length);
  let liveEvidenceAppended = false;
  let scopeResult: ScanScopeResult;
  let selected: string[];

  if (useFrozen && input.frozenScan) {
    selected = input.frozenScan.files.slice(0, batchSize * maxBatches);
    scopeResult = {
      cwd,
      requested: { targets, includePaths, excludePaths, patterns, includeExtensions: extensions },
      normalized: { includePaths, excludePaths, patterns, includeExtensions: extensions },
      limits: { maxFileChars, maxFiles: batchSize * maxBatches },
      files: selected,
      skipped: [],
      diagnostics: ['frozen_dispatch_snapshot'],
      manifest: input.frozenScan.fileBlocks.map((b) => ({
        path: b.path,
        requestedBy: 'target' as const,
        status: (['full', 'summary', 'truncated', 'omitted', 'unreadable', 'not_found'].includes(b.status)
          ? b.status
          : 'full') as 'full' | 'summary' | 'truncated' | 'omitted' | 'unreadable' | 'not_found',
      })),
      completeness: {
        complete: input.frozenScan.completeness.complete,
        requestedFiles: input.frozenScan.completeness.requestedFiles,
        fullFiles: input.frozenScan.completeness.fullFiles,
        summarizedFiles: input.frozenScan.completeness.summarizedFiles,
        truncatedFiles: input.frozenScan.completeness.truncatedFiles,
        omittedFiles: input.frozenScan.completeness.omittedFiles,
        entries: [],
      },
    };
  } else {
    scopeResult = resolveScanScope(cwd, {
      targets,
      includePaths,
      excludePaths,
      patterns,
      includeExtensions: extensions,
      maxFiles: batchSize * maxBatches,
    });
    selected = scopeResult.files;
  }

  const batches: ProjectScanResult['batches'] = [];
  const findings: ProjectScanFinding[] = [];
  const pipelineNotes: ProjectScanPipelineNote[] = [];

  for (let i = 0; i < selected.length; i += batchSize) {
    const index = Math.floor(i / batchSize) + 1;
    const batchFiles = selected.slice(i, i + batchSize);
    let evidence: string;
    let batchCompleteness: ContextCompleteness;
    if (useFrozen && input.frozenScan) {
      const sliced = sliceFrozenBatchEvidence(input.frozenScan, batchFiles);
      if (sliced.missing.length) {
        liveEvidenceAppended = true;
        const live = scanProjectFiles(cwd, {
          targets: sliced.missing,
          maxFileChars,
          maxFiles: sliced.missing.length,
          cumulativeBudgetChars: maxContextChars,
          question: input.question,
        });
        evidence = [sliced.evidence, live.evidence].filter(Boolean).join('\n\n---\n\n');
        batchCompleteness = {
          complete: false,
          requestedFiles: batchFiles.length,
          fullFiles: 0,
          summarizedFiles: 0,
          truncatedFiles: 0,
          omittedFiles: 0,
          entries: [],
        };
        pipelineNotes.push({
          batch: index,
          role: 'audit',
          type: 'live_evidence_appended',
          message: `Frozen snapshot missing ${sliced.missing.length} file(s); live re-scan appended (liveEvidenceAppended).`,
        });
      } else {
        evidence = sliced.evidence;
        const statuses = batchFiles.map((f) => {
          const block = input.frozenScan!.fileBlocks.find(
            (b) => b.path.replace(/\\/g, '/') === f.replace(/\\/g, '/'),
          );
          return block?.status || 'full';
        });
        batchCompleteness = {
          complete: statuses.every((s) => s === 'full'),
          requestedFiles: batchFiles.length,
          fullFiles: statuses.filter((s) => s === 'full').length,
          summarizedFiles: statuses.filter((s) => s === 'summary').length,
          truncatedFiles: statuses.filter((s) => s === 'truncated').length,
          omittedFiles: statuses.filter((s) => s === 'omitted' || s === 'unreadable' || s === 'not_found').length,
          entries: [],
        };
      }
    } else {
      const batchScan = scanProjectFiles(cwd, {
        targets: batchFiles,
        maxFileChars,
        maxFiles: batchFiles.length,
        cumulativeBudgetChars: maxContextChars,
        question: input.question,
      });
      evidence = batchScan.evidence;
      batchCompleteness = batchScan.completeness;
    }
    const hasTruncatedEvidence = batchCompleteness.truncatedFiles > 0 || batchCompleteness.omittedFiles > 0;
    if (hasTruncatedEvidence) pipelineNotes.push({ batch: index, role: 'audit', type: 'truncated_file', message: 'Batch evidence contains truncated or unreadable file content; confirmed findings will be downgraded to unverified.' });
    const batchContext = prioritizedTrim([
      `## Batch ${index} — Project: ${input.projectSlug}`,
      `Scope: ${includePaths.join(', ')}`,
      `Files (${batchFiles.length}):`,
      batchFiles.map((f) => `- ${f}`).join('\n'),
      `## Task`,
      input.question,
      `## Evidence`,
      evidence,
    ].join('\n\n'), Math.floor(maxContextChars / 4), input.question);
    const roleModelQueues = spreadRoleModelQueues(roles.map((role) => ({
      role,
      models: readRoleModels(input.hermesRoot, role, input.llm.modelFor(role)),
    })));
    const results = await Promise.all(roles.map(async (role): Promise<{ role: ProjectScanRole; status: string; model?: string; elapsedMs?: number; summary: string }> => {
      const prompt = (roleOverrides[role] || defaultRolePrompt(role)) + '\n\n' + input.question;
      const started = Date.now();
      const models = roleModelQueues[role] || readRoleModels(input.hermesRoot, role, input.llm.modelFor(role));
      let last: { status?: string; model?: string; elapsedMs?: number; error?: string } = {};
      const contextTokens = estimatedTokens(batchContext);
      for (const model of models) {
        const llm = input.llm as LlmModelOverride;
        const skipReason = capacitySkipReason(model, contextTokens, modelMetadata);
        if (skipReason) {
          noteModel(model, 'skipped');
          pipelineNotes.push({ batch: index, role, type: 'capacity_skip', message: skipReason.slice(0, 500) });
          last = { status: 'capacity_skip', model, elapsedMs: Date.now() - started, error: skipReason };
          continue;
        }
        noteModel(model, 'attempted');
        try {
          llm.overrideModel?.(role, model);
          const res = input.llm.chatWithMeta
            ? await input.llm.chatWithMeta(prompt, batchContext, role as LlmRole, { timeoutMs, maxRetries: 2 })
            : { content: await input.llm.chat(prompt, batchContext, role as LlmRole), model: input.llm.modelFor(role), elapsedMs: Date.now() - started, status: 'ok' as const };
          last = { status: res.status, model: res.model, elapsedMs: res.elapsedMs, error: res.error };
          if (!res.content) {
            noteModel(model, 'errors');
            continue;
          }
          noteModel(model, 'succeeded');
          const summary = res.content;
          const roleFindings = extractFindings(index, role, summary).map((finding) => hasTruncatedEvidence && finding.sourceStatus === 'confirmed' ? { ...finding, sourceStatus: 'unverified' as const, confidence: Math.min(finding.confidence || 70, 70) } : finding);
          findings.push(...roleFindings);
          pipelineNotes.push(...extractPipelineNotes(index, role, summary));
          return { role, status: 'ok', model: res.model, elapsedMs: res.elapsedMs, summary: summary.slice(0, 6000) };
        } catch (err) {
          noteModel(model, 'errors');
          last = { status: 'error', model, elapsedMs: Date.now() - started, error: err instanceof Error ? err.message : 'unknown error' };
        } finally {
          (input.llm as LlmModelOverride).clearOverride?.(role);
        }
      }
      const summary = `[no content] attempted_models=${models.join(', ')} error=${last.error || last.status || 'unknown'}`;
      pipelineNotes.push({ batch: index, role, type: 'no_content', message: summary.slice(0, 500) });
      return { role, status: last.status || 'no_content', model: last.model, elapsedMs: last.elapsedMs, summary };
    }));

    const heuristic = judgeBatch(results.map((r) => ({ role: r.role, status: r.status === 'ok' ? 'ok' : r.status, summary: r.summary })));
    const judge = judgeMode === 'heuristic'
      ? heuristic
      : await composerJudgeBatch({ hermesRoot: input.hermesRoot, projectSlug: input.projectSlug, llm: input.llm, question: input.question, context: batchContext, files: batchFiles, results, heuristic, timeoutMs, completeness: batchCompleteness });
    const finalJudgeForBatch: ProjectScanResult['batches'][number]['judge'] = judgeMode === 'both' && judge.mode === 'composer_judge_pool' ? { ...judge, mode: 'composer_judge_pool+heuristic' } : judge;
    if (results.some((r) => r.status !== 'ok') && finalJudgeForBatch.judges?.length) {
      for (const vote of finalJudgeForBatch.judges) {
        findings.push(...extractFindings(index, 'audit', vote.summary).map((f) => ({ ...f, sourceStatus: f.sourceStatus || 'unverified' as const, confidence: Math.min(f.confidence || vote.confidence || 50, 70) })));
      }
    }
    batches.push({ index, files: batchFiles, results, judge: finalJudgeForBatch });
  }

  const severityCounts = findings.reduce<Record<string, number>>((acc, f) => {
    acc[f.severity] = (acc[f.severity] || 0) + 1;
    return acc;
  }, {});
  const avgScore = batches.length ? Math.round(batches.reduce((sum, b) => sum + b.judge.score, 0) / batches.length) : 0;
  const finalVotes = batches.reduce<ComposerJudgePoolResult['votes']>((acc, batch) => {
    acc.pass += batch.judge.votes?.pass || 0;
    acc.needs_review += batch.judge.votes?.needs_review || 0;
    acc.failed += batch.judge.votes?.failed || 0;
    return acc;
  }, { pass: 0, needs_review: 0, failed: 0 });
  const zeroMatch = selected.length === 0;
  const degraded = zeroMatch
    || liveEvidenceAppended
    || pipelineNotes.some((n) => n.type === 'truncated_file' || n.type === 'capacity_skip' || n.type === 'live_evidence_appended')
    || batches.some((b) => b.judge.degraded)
    || (useFrozen && input.frozenScan?.completeness.complete === false);
  // F-LLM-01 / F-LLM-09: degraded or heuristic theater must not surface as clean pass.
  let finalVerdict: ProjectScanResult['finalJudge']['verdict'] = zeroMatch
    ? 'needs_review'
    : (batches.some((b) => b.judge.verdict === 'failed')
      ? 'failed'
      : (avgScore < 70 || findings.some((f) => f.severity === 'critical' || f.severity === 'high')
        ? 'needs_review'
        : 'pass'));
  if (degraded && finalVerdict === 'pass') {
    finalVerdict = 'needs_review';
  }
  const finalJudge = {
    verdict: finalVerdict,
    score: zeroMatch ? 0 : avgScore,
    confidence: zeroMatch ? 0 : avgScore,
    votes: finalVotes.pass || finalVotes.needs_review || finalVotes.failed ? finalVotes : undefined,
    consensus: batches.length ? batches.every((b) => b.judge.consensus !== false) : false,
    judges: batches.flatMap((b) => b.judge.judges || []),
    reasons: [
      ...(zeroMatch ? ['no files matched scan scope'] : batches.flatMap((b, bi) => b.judge.reasons.map((r) => `batch ${bi + 1}: ${r}`))),
      ...(degraded && finalVerdict !== 'pass' ? ['degraded_aggregate: clean pass forbidden'] : []),
    ].slice(0, 20),
    mode: judgeMode,
    degraded,
    contextTruncated: degraded,
  };

  const baseResult = {
    projectSlug: input.projectSlug,
    cwd,
    scope: { includePaths: scopeResult.normalized.includePaths, excludePaths: scopeResult.normalized.excludePaths, patterns: scopeResult.normalized.patterns, extensions: scopeResult.normalized.includeExtensions, targets, diagnostics: scopeResult.diagnostics, skipped: scopeResult.skipped.slice(0, 100), limits: scopeResult.limits },
    roles,
    filesMatched: selected.length,
    totalFilesInScope: selected.length,
    batches,
    findings: findings.slice(0, 300),
    pipelineNotes: pipelineNotes.slice(0, 300),
    severityCounts,
    modelStats,
    finalJudge,
  };
  const normalizedReport = normalizeAuditReport(baseResult);
  const consolidatedReport = input.prepareExecutorPack || input.judgeConsolidation ? consolidateReports([normalizedReport], input.projectSlug) : undefined;
  const consolidationJudge = input.judgeConsolidation && consolidatedReport
    ? await judgeConsolidatedAudit({ hermesRoot: input.hermesRoot, llm: input.llm, question: input.question, report: consolidatedReport, timeoutMs })
    : undefined;
  const patchPlan = input.prepareExecutorPack && consolidatedReport ? buildPatchPlan(consolidatedReport) : undefined;
  const executorTaskPack = patchPlan ? buildExecutorTaskPack(patchPlan) : undefined;

  let executorResult: ProjectScanResult['executorResult'];
  if (input.autoWireExecutor && executorTaskPack && finalJudge.verdict === 'pass' && input.allowedFiles?.length) {
    // ExecutorTaskPack has tasks with expectedFix, not patches — convert
    const patches = executorTaskPack.tasks.flatMap(t => 
      t.files.map(f => ({ path: f, oldString: '', newString: t.expectedFix }))
    ).filter(p => p.path && p.newString);
    // ponytail: real patches need oldString from file scan — this is placeholder structure
    // Upgrade path: audit-patch-planner outputs actual oldString/newString pairs
    if (patches.length > 0 && patches.every(p => p.oldString)) {
      const poolResult = await runExecutorPool({
        task: `Auto-wire from forensics: ${input.question}`,
        patches,
        allowedFiles: input.allowedFiles,
        pmApproved: true,
        approvalScope: `forensics auto-wire: ${input.question.slice(0, 100)}`,
        safeExecutor: false,
        repoRoot: input.monorepoRoot,
        hermesRoot: input.hermesRoot,
        projectSlug: input.projectSlug,
      });
      executorResult = { patchesApplied: poolResult.patchesApplied.length, status: poolResult.status };
    }
  }

  const result: ProjectScanResult = {
    ...baseResult,
    normalizedReport,
    consolidatedReport,
    consolidationJudge,
    patchPlan,
    executorTaskPack,
    executorResult,
    frozenContext: useFrozen,
    liveEvidenceAppended,
  };
  result.artifactPath = writeBatchAuditArtifact(input.hermesRoot, input.projectSlug, result);
  return result;
}
