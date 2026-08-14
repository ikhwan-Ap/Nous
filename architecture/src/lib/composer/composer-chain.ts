import { buildContextPack, type ContextPackRole } from '../context/context-pack.js';
import { routeTask } from '../tools/task-router.js';
import { type LlmClient, type LlmResponse } from '../core/llm.js';
import { recallMemory, trustTier } from '../conversation/memory.js';
import { searchSourcesForTopic, searchSources, buildContext } from '../search/search.js';
import { getRegistryIndex } from '../search/registry-index.js';
import { type ArtifactRegistry, type RoleOutput } from '../persistence/artifact-registry.js';
import { prioritizedTrimDetailed } from '../context/tokenizer.js';
import { deriveContextIntegrity } from '../context/context-integrity.js';
import { scanProjectFiles, type ContextCompleteness } from '../search/file-scanner.js';
import { checkGraphifyStatus, graphifyEvidenceSnippet, runGraphifyQuery } from '../integrations/graphify.js';
import { planExternalWorkerBatches, runReadOnlyEvidenceWorker, summarizeExternalWorkerEvidence, type ExternalWorkerTool } from '../integrations/external-worker.js';
import { join } from 'path';

export type ChainOptions = {
  question: string;
  role: ContextPackRole;
  caseId?: string;
  context?: string;
  /** When true with non-empty context, skip live pack rebuild / file re-scan / re-trim. */
  frozenContext?: boolean;
  evidenceMode?: 'packet_only' | 'project_evidence' | 'hybrid';
  maxContextChars?: number;
  targets?: string[];
  includePaths?: string[];
  patterns?: string[];
  includeExtensions?: string[];
  excludePaths?: string[];
  maxFileChars?: number;
  autoWireExecutor?: boolean;
  allowedFiles?: string[];
  evidenceWorkers?: boolean;
  evidenceWorkerTools?: ExternalWorkerTool[];
  evidenceWorkerCount?: number;
  evidenceWorkerTimeoutMs?: number;
};

export type ChainResult = {
  caseId: string;
  role: ContextPackRole;
  status: 'complete' | 'blocked' | 'timeout' | 'error' | 'parse_error';
  output: RoleOutput | null;
  suggestedNext: ContextPackRole[];
  reasoning: string;
  evidenceGaps: string[];
  canGoToExecution: boolean;
  requiresPmApproval: boolean;
  pmNote: string;
  pmOverrideActive?: boolean;
  elapsedMs?: number;
  attemptedModels?: string[];
  fallbackUsed?: boolean;
  actualModel?: string;
  executorResult?: { patchesApplied: number; status: string };
  contextCompleteness?: ContextCompleteness;
  /** True when file evidence or pack budget clipped context for this role. */
  contextTruncated?: boolean;
  /** Alias honesty flag — truncated/compacted context is degraded evidence. */
  degraded?: boolean;
  clippedPaths?: string[];
  contextIntegrityReasons?: string[];
  /** Live evidence appended after frozen pack — forces degraded / blocks auto-promote. */
  liveEvidenceAppended?: boolean;
};

export type ChainDeps = {
  llm: LlmClient;
  artifactRegistry: ArtifactRegistry;
  hermesRoot: string;
  monorepoRoot: string;
  projectSlug: string;
  databaseUrl: string;
};

export type ParallelRunOptions = {
  timeoutMs?: number;
  staggerMs?: number;
  maxRetries?: number;
  enableFallback?: boolean;
};

function appendScannedEvidence(context: string, deps: ChainDeps, options: ChainOptions): { context: string; completeness?: ContextCompleteness } {
  const hasScanParams = (options.targets && options.targets.length > 0) ||
    (options.includePaths && options.includePaths.length > 0) ||
    (options.patterns && options.patterns.length > 0);
  if (!hasScanParams) return { context };
  const cumulativeBudgetChars = options.maxContextChars
    ? Math.max(6000, Math.floor(options.maxContextChars * 0.7))
    : 42000;
  const scanResult = scanProjectFiles(deps.monorepoRoot, {
    targets: options.targets,
    includePaths: options.includePaths,
    patterns: options.patterns,
    includeExtensions: options.includeExtensions,
    excludePaths: options.excludePaths,
    maxFileChars: options.maxFileChars || cumulativeBudgetChars,
    cumulativeBudgetChars,
    question: options.question,
  });
  const coverage = scanResult.completeness;
  const coverageBlock = `## Evidence Coverage\n${coverage.requestedFiles} requested; ${coverage.fullFiles} full; ${coverage.summarizedFiles} summarized; ${coverage.truncatedFiles} truncated; ${coverage.omittedFiles} omitted`;
  if (scanResult.files.length === 0) return { context: `${context}\n\n${coverageBlock}`, completeness: coverage };
  return { context: `${context}\n\n${coverageBlock}\n\n## Scanned Files Evidence\n\n${scanResult.evidence}`, completeness: coverage };
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function summaryForAggregator(text: string, maxChars = 600): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxChars) return compact;
  const cut = compact.slice(0, maxChars);
  const sentence = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '), cut.lastIndexOf(' - '));
  return (sentence > 200 ? cut.slice(0, sentence + 1) : cut).trimEnd() + ' [...see artifact]';
}

function failureResult(
  caseId: string | undefined,
  role: ContextPackRole,
  status: 'timeout' | 'error' | 'parse_error',
  reason: string,
  elapsedMs?: number,
  attemptedModels?: string[],
): ChainResult {
  return {
    caseId: caseId || 'unknown',
    role,
    status,
    output: null,
    suggestedNext: [],
    reasoning: reason + (elapsedMs ? ` (elapsed: ${elapsedMs}ms)` : ''),
    evidenceGaps: [],
    canGoToExecution: false,
    requiresPmApproval: false,
    pmNote: status === 'timeout'
      ? 'Role timed out in parallel execution; partial results are still usable.'
      : 'Role call finished but did not produce usable parsed output; inspect provider response/parser.',
    elapsedMs,
    attemptedModels,
    fallbackUsed: false,
  };
}

function timeoutResult(
  caseId: string | undefined,
  role: ContextPackRole,
  reason: string,
  elapsedMs?: number,
  attemptedModels?: string[],
): ChainResult {
  return failureResult(caseId, role, 'timeout', reason, elapsedMs, attemptedModels);
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, onTimeout: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(onTimeout()), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function buildRichContext(question: string, role: ContextPackRole, deps: ChainDeps, ctxPack: ReturnType<typeof buildContextPack>): Promise<string> {
  let context = ctxPack.context.trimmed?.context || '';
  if (!context) {
    const sources = searchSourcesForTopic({
      hermesRoot: deps.hermesRoot,
      monorepoRoot: deps.monorepoRoot,
      hermesMappingRoot: join(deps.hermesRoot, '..', 'hermes-mapping', 'mapping'),
      projectSlug: deps.projectSlug,
    }, 'project');
    const idx = getRegistryIndex(deps.hermesRoot, deps.projectSlug);
    const hits = searchSources(question, sources, 8, idx);
    const budgetChars = role === 'planner' ? 48000 : (role === 'architect' ? 60000 : 24000);
    context = buildContext(hits, budgetChars, { meta: false }) || 'No internal context found.';
  }
  if (deps.databaseUrl) {
    try {
      const memoryHit = await recallMemory({ databaseUrl: deps.databaseUrl, projectSlug: deps.projectSlug, topic: 'project', minTrustTier: trustTier('promoted') }, question);
      if (memoryHit) {
        context += '\n\n## Memory Recall\n' + ['Topic: ' + memoryHit.topic, 'Q: ' + memoryHit.question, 'A: ' + memoryHit.answer].join('\n');
      }
    } catch { /* silent */ }
  }
  return context;
}

async function gatherReadOnlyWorkerEvidence(question: string, role: ContextPackRole, context: string, deps: ChainDeps, options: ChainOptions, caseId: string): Promise<{ text: string; summary: string; count: number; skippedForFreeze?: boolean }> {
  if (!options.evidenceWorkers) return { text: '', summary: '', count: 0 };
  // PRODUCTION honesty: under frozenContext, do not live-append worker evidence.
  if (options.frozenContext === true) {
    return { text: '', summary: 'skipped_under_frozen_context', count: 0, skippedForFreeze: true };
  }
  const batches = planExternalWorkerBatches({
    hermesRoot: deps.hermesRoot,
    role,
    task: question,
    tools: options.evidenceWorkerTools,
    maxBatches: options.evidenceWorkerCount || 1,
  }).slice(0, 3);
  if (!batches.length) return { text: '', summary: '', count: 0 };
  const task = [
    `Gather missing evidence for ${role} role.`,
    `Question: ${question}`,
    options.targets?.length ? `Targets: ${options.targets.join(', ')}` : '',
    options.includePaths?.length ? `Include paths: ${options.includePaths.join(', ')}` : '',
    options.patterns?.length ? `Patterns: ${options.patterns.join(', ')}` : '',
  ].filter(Boolean).join('\n');
  const timeoutMs = clampInt(options.evidenceWorkerTimeoutMs, 45_000, 5_000, 120_000);
  const results = await Promise.all(batches.map((batch) => runReadOnlyEvidenceWorker({
    batch,
    task,
    context: context.slice(0, 12000),
    cwd: deps.monorepoRoot,
    timeoutMs,
    runId: `${caseId}_readonly_${role}_${batch.batchIndex + 1}`,
  })));
  const usable = results.filter(r => !r.skipped && r.clean && r.evidence.exitCode === 0 && r.content.trim());
  const text = usable.map((r, index) => `### Evidence worker ${index + 1}: ${r.evidence.batch.id}\n${r.content.trim()}`).join('\n\n');
  const summary = summarizeExternalWorkerEvidence(results.map(r => r.evidence));
  return { text: text ? `## Read-only Worker Evidence\n\n${text}` : '', summary, count: usable.length };
}

async function graphifyEvidence(question: string, deps: ChainDeps): Promise<string> {
  const snippet = graphifyEvidenceSnippet(deps.hermesRoot, deps.projectSlug, question);
  if (snippet) return snippet;
  try {
    const status = await checkGraphifyStatus(deps.hermesRoot, deps.projectSlug);
    if (!status.available || !status.nodes) return '';
    const result = await runGraphifyQuery(deps.hermesRoot, deps.projectSlug, question, 10000);
    if (!result.answer) return '';
    return ['## Graphify Evidence', `Graph: ${result.graphPath}`, result.nodes.length ? `Nodes: ${result.nodes.slice(0, 20).join(', ')}` : '', result.answer].filter(Boolean).join('\n');
  } catch {
    return '';
  }
}

function suggestNext(role: ContextPackRole, evidenceCount: number, contextLength: number): {
  suggestedNext: ContextPackRole[];
  reasoning: string;
  evidenceGaps: string[];
  canGoToExecution: boolean;
  requiresPmApproval: boolean;
  pmNote: string;
} {
  const hasEvidence = evidenceCount > 0;

  if (role === 'compressor') {
    return {
      suggestedNext: ['architect', 'planner'],
      reasoning: 'Compression complete. Essence ready for next role.',
      evidenceGaps: [],
      canGoToExecution: false,
      requiresPmApproval: false,
      pmNote: 'Input compressed. Continue with architect or planner.',
    };
  }

  if (role === 'planner') {
    const gaps: string[] = [];
    if (!hasEvidence) gaps.push('No evidence files found in governance index.');
    if (contextLength < 2000) gaps.push('Context too small for meaningful plan.');

    const next: ContextPackRole[] = [];
    if (!hasEvidence || contextLength < 2000) next.push('architect');
    next.push('reviewer');
    next.push('audit');

    return {
      suggestedNext: next,
      reasoning: 'Planner output ready. PM review lalu decide: execute manual, validasi reviewer, atau escalate ke architect kalau butuh structural analysis ulang.',
      evidenceGaps: gaps,
      canGoToExecution: hasEvidence,
      requiresPmApproval: true,
      pmNote: 'Planner draft plan di tangan PM. PM bisa: (1) approve & execute manual, (2) jalankan reviewer untuk validasi, (3) escalate ke architect kalau struktur kurang jelas.',
    };
  }

  if (role === 'architect') {
    const gaps: string[] = [];
    if (!hasEvidence) gaps.push('No evidence — architect only analyzed intent.');
    return {
      suggestedNext: ['planner'],
      reasoning: 'Architect sudah analisis struktur. Kalau perlu phase plan detail, lanjut ke planner.',
      evidenceGaps: gaps,
      canGoToExecution: false,
      requiresPmApproval: hasEvidence ? false : true,
      pmNote: 'Architect selesai. Kalau PM setuju dengan struktur, lanjut composer_chain(role=planner, caseId=ini) untuk phase plan.',
    };
  }

  if (role === 'reviewer') {
    return {
      suggestedNext: ['architect', 'planner'],
      reasoning: 'Review selesai. Kalau butuh revisi, PM bisa jalankan architect atau planner lagi.',
      evidenceGaps: [],
      canGoToExecution: true,
      requiresPmApproval: false,
      pmNote: 'Review complete. Kalau approved, promote_to_evidence(caseId). Kalau revisi, ulangi role yang diperlukan.',
    };
  }

  if (role === 'audit') {
    return {
      suggestedNext: ['architect', 'planner', 'reviewer'],
      reasoning: 'Audit selesai. Kalau ada gap, PM bisa jalankan role yang diperlukan untuk perbaiki.',
      evidenceGaps: [],
      canGoToExecution: false,
      requiresPmApproval: false,
      pmNote: 'Audit complete. Gap dilaporkan. PM bisa panggil role lain untuk perbaikan atau execute manual.',
    };
  }

  return {
    suggestedNext: [],
    reasoning: 'Query complete.',
    evidenceGaps: [],
    canGoToExecution: false,
    requiresPmApproval: false,
    pmNote: 'Done.',
  };
}

export async function runComposerChain(deps: ChainDeps, options: ChainOptions): Promise<ChainResult> {
  const registry = deps.artifactRegistry;
  const caseId = options.caseId || registry.createCase(options.question, deps.projectSlug);
  const role = options.role || 'planner';

  const ctxPack = buildContextPack({
    hermesRoot: deps.hermesRoot,
    monorepoRoot: deps.monorepoRoot,
    hermesMappingRoot: join(deps.hermesRoot, '..', 'hermes-mapping', 'mapping'),
    projectSlug: deps.projectSlug,
    userInput: options.question,
    role,
  });

  const route = routeTask({ userInput: options.question, mission: ctxPack.mission.classification, evidence: ctxPack.evidence.hits, memoryHit: false });

  if (route.verdict === 'blocked') {
    const blockedOutput: RoleOutput = {
      role,
      status: 'blocked',
      needsNextRole: false,
      requiresPmApproval: true,
      pmApprovalReason: route.reason || 'BLOCKED by policy gate',
      artifactPath: '',
      artifactJson: '',
      summary: route.reason || 'Blocked',
      evidenceLinks: [],
      trustLabel: 'draft',
      createdAt: new Date().toISOString(),
      caseId,
      question: options.question,
      summaryForAggregator: summaryForAggregator(route.reason || 'Blocked'),
    };
    registry.registerArtifact(blockedOutput);
    return {
      caseId,
      role,
      status: 'blocked',
      output: blockedOutput,
      suggestedNext: [],
      reasoning: 'Blocked by composer routing: ' + (route.reason || 'unknown'),
      evidenceGaps: [],
      canGoToExecution: false,
      requiresPmApproval: true,
      pmNote: 'PM must open gate before continuing.',
    };
  }

  const evidenceMode = options.evidenceMode || 'project_evidence';
  let context: string;
  if (typeof options.context === 'string' && options.context.trim()) {
    context = options.context.trim();
  } else if (evidenceMode === 'packet_only') {
    context = ['## Case Packet', options.question.trim()].join('\n');
  } else {
    context = await buildRichContext(options.question, role, deps, ctxPack);
  }

  const scanned = appendScannedEvidence(context, deps, options);
  context = scanned.context;

  const graphEvidence = await graphifyEvidence(options.question, deps);
  if (graphEvidence) context = `${context}\n\n${graphEvidence}`;

  const workerEvidence = await gatherReadOnlyWorkerEvidence(options.question, role, context, deps, options, caseId);
  if (workerEvidence.text) context = `${context}\n\n${workerEvidence.text}`;

  let packTrimmed = false;
  if (options.maxContextChars && options.maxContextChars > 0) {
    const trimmed = prioritizedTrimDetailed(context, Math.floor(options.maxContextChars / 4), options.question);
    context = trimmed.text;
    packTrimmed = trimmed.truncated;
  }
  const integrity = deriveContextIntegrity(scanned.completeness, { packTrimmed });

  const singleRoleTimeoutMs = clampInt(Number(process.env.HERMES_COMPOSER_SINGLE_TIMEOUT_MS), 60_000, 5_000, 180_000);
  const singleRoleCtrl = new AbortController();
  const singleRoleStart = Date.now();
  const llmPromise = deps.llm.chatWithMeta
    ? deps.llm.chatWithMeta(options.question, context, role, { signal: singleRoleCtrl.signal, timeoutMs: singleRoleTimeoutMs, maxRetries: 1 })
    : deps.llm.chat(options.question, context, role).then(content => ({ content, model: deps.llm.modelFor(role), elapsedMs: Date.now() - singleRoleStart }));
  const llmResult = await withTimeout(llmPromise, singleRoleTimeoutMs, () => {
    singleRoleCtrl.abort();
    return { content: null, model: deps.llm.modelFor(role), elapsedMs: Date.now() - singleRoleStart };
  });

  const latencyMs = llmResult.elapsedMs;
  const answer = llmResult.content;
  const actualModel = llmResult.model;
  const llmTruncated = Boolean(
    (llmResult as LlmResponse).contextTruncated === true || (llmResult as LlmResponse).degraded === true,
  );
  const contextTruncated = integrity.contextTruncated || llmTruncated;
  const degraded = integrity.degraded || llmTruncated;

  if (!answer) {
    const timeoutOutput: RoleOutput = {
      role,
      status: 'timeout',
      needsNextRole: false,
      requiresPmApproval: false,
      artifactPath: '',
      artifactJson: JSON.stringify({ question: options.question, role, route_verdict: route.verdict, contextLength: context.length, latencyMs, evidenceMode, actualModel, evidenceWorkers: { enabled: Boolean(options.evidenceWorkers), count: workerEvidence.count, summary: workerEvidence.summary } }),
      summary: 'LLM timeout or no response',
      evidenceLinks: [],
      trustLabel: 'draft',
      createdAt: new Date().toISOString(),
      caseId,
      question: options.question,
      summaryForAggregator: 'LLM timeout or no response',
    };
    registry.registerArtifact(timeoutOutput);
    return {
      caseId,
      role,
      status: 'timeout',
      output: timeoutOutput,
      suggestedNext: [],
      reasoning: `LLM tidak merespon dalam ${latencyMs}ms. Coba lagi atau ganti role.`,
      evidenceGaps: [],
      canGoToExecution: false,
      requiresPmApproval: false,
      pmNote: 'Retry dengan role yang sama atau pilih role berbeda.',
      elapsedMs: latencyMs,
      actualModel,
    };
  }

  const output: RoleOutput = {
    role,
    status: 'complete',
    needsNextRole: false,
    requiresPmApproval: role === 'planner',
    pmApprovalReason: role === 'planner' ? 'Planner output needs PM approval before execution.' : undefined,
    artifactPath: '',
    artifactJson: JSON.stringify({ question: options.question, role, route_verdict: route.verdict, contextLength: context.length, latencyMs, evidenceMode, actualModel, evidenceWorkers: { enabled: Boolean(options.evidenceWorkers), count: workerEvidence.count, summary: workerEvidence.summary }, contextTruncated, degraded, clippedPaths: integrity.clippedPaths }),
    summary: answer,
    evidenceLinks: ctxPack.evidence.hits.map(h => h.path),
    trustLabel: route.verdict === 'needs_pm_review' ? 'draft' : 'candidate',
    createdAt: new Date().toISOString(),
    caseId,
    question: options.question,
    summaryForAggregator: summaryForAggregator(answer),
  };
  registry.registerArtifact(output);

  const suggestion = suggestNext(role, ctxPack.evidence.hits.length, context.length);

  const result: ChainResult = {
    caseId,
    role,
    status: 'complete',
    output,
    elapsedMs: latencyMs,
    actualModel,
    contextCompleteness: scanned.completeness,
    contextTruncated,
    degraded,
    clippedPaths: integrity.clippedPaths,
    contextIntegrityReasons: [
      ...integrity.reasons,
      ...(llmTruncated ? ['llm_input_context_sliced'] : []),
    ],
    ...suggestion,
  };

  // ponytail: autoWireExecutor hook — when patches extractable from output, wire to executor_pool here
  // Upgrade path: parse structured LLM output for patches array, call runExecutorPool if autoWireExecutor && allowedFiles

  return result;
}

// Quality Evaluation — evaluate quality of results
export type QualityCriteria = 'completeness' | 'accuracy' | 'relevance' | 'clarity';

export type QualityEvaluation = {
  score: number; // 0-100
  criteria: Record<QualityCriteria, number>;
  feedback: string;
  recommendation: 'use' | 'revise' | 'try_another' | 'fallback';
};

function evaluateCompleteness(result: string): number {
  // Check if result has structure (headings, bullets, paragraphs)
  const hasHeadings = /^#+\s/.test(result) || /\*\*.*\*\*/.test(result);
  const hasBullets = /^[-*]\s/.test(result) || /^\d+\.\s/.test(result);
  const hasParagraphs = result.split('\n\n').length > 1;
  const length = result.length;
  
  let score = 50; // Base score
  if (hasHeadings) score += 15;
  if (hasBullets) score += 15;
  if (hasParagraphs) score += 10;
  if (length > 500) score += 10;
  
  return Math.min(100, score);
}

function evaluateAccuracy(result: string): number {
  // Check for evidence-based content
  const hasEvidence = /evidence|bukti|referensi|sumber|source/i.test(result);
  const hasData = /\d+%|\d+\.\d+|data|statistik|metric/i.test(result);
  const hasCitations = /\[.*\]|file:|path:|line:/i.test(result);
  const noSpeculation = !(/mungkin|kemungkinan|perhaps|maybe|might/i.test(result));
  
  let score = 50; // Base score
  if (hasEvidence) score += 20;
  if (hasData) score += 15;
  if (hasCitations) score += 10;
  if (noSpeculation) score += 5;
  
  return Math.min(100, score);
}

function evaluateRelevance(result: string, question?: string): number {
  // Check if result is relevant (not generic)
  const isSpecific = !(/generic|umum|general|secara umum/i.test(result));
  const hasActionable = /action|step|langkah|implementasi|solusi|rekomendasi/i.test(result);
  const hasContext = /smartpos|hermes|project|sistem/i.test(result);
  
  let score = 50; // Base score
  if (isSpecific) score += 20;
  if (hasActionable) score += 15;
  if (hasContext) score += 15;
  
  return Math.min(100, score);
}

function evaluateClarity(result: string): number {
  // Check if result is clear and well-formatted
  const hasStructure = /\n\n/.test(result) && result.split('\n\n').length > 2;
  const hasFormatting = /\*\*|__|`/.test(result);
  const avgLineLength = result.split('\n').reduce((sum, line) => sum + line.length, 0) / result.split('\n').length;
  const goodLineLength = avgLineLength > 20 && avgLineLength < 200;
  
  let score = 50; // Base score
  if (hasStructure) score += 20;
  if (hasFormatting) score += 15;
  if (goodLineLength) score += 15;
  
  return Math.min(100, score);
}

export function evaluateQuality(result: string, criteria: QualityCriteria[] = ['completeness', 'accuracy', 'relevance', 'clarity']): QualityEvaluation {
  const criteriaScores: Record<QualityCriteria, number> = {
    completeness: 0,
    accuracy: 0,
    relevance: 0,
    clarity: 0,
  };
  
  for (const criterion of criteria) {
    switch (criterion) {
      case 'completeness':
        criteriaScores.completeness = evaluateCompleteness(result);
        break;
      case 'accuracy':
        criteriaScores.accuracy = evaluateAccuracy(result);
        break;
      case 'relevance':
        criteriaScores.relevance = evaluateRelevance(result);
        break;
      case 'clarity':
        criteriaScores.clarity = evaluateClarity(result);
        break;
    }
  }
  
  const avgScore = criteria.reduce((sum, c) => sum + criteriaScores[c], 0) / criteria.length;
  
  let feedback: string;
  let recommendation: QualityEvaluation['recommendation'];
  
  if (avgScore >= 80) {
    feedback = 'Hasil berkualitas tinggi. Lanjutkan.';
    recommendation = 'use';
  } else if (avgScore >= 60) {
    feedback = 'Hasil cukup. Perlu perbaikan minor.';
    recommendation = 'revise';
  } else if (avgScore >= 40) {
    feedback = 'Hasil kurang. Coba model lain atau revisi.';
    recommendation = 'try_another';
  } else {
    feedback = 'Hasil sangat kurang. Fallback ke model frontier.';
    recommendation = 'fallback';
  }
  
  return {
    score: Math.round(avgScore),
    criteria: criteriaScores,
    feedback,
    recommendation,
  };
}

// Model Selection — select best model based on quality
export function selectBestModel(results: Map<string, QualityEvaluation>): string {
  let bestModel = '';
  let bestScore = 0;
  
  for (const [model, evaluation] of results) {
    if (evaluation.score > bestScore) {
      bestModel = model;
      bestScore = evaluation.score;
    }
  }
  
  return bestModel;
}

// Final Decision — make final decision based on quality evaluations
export type FinalDecision = {
  verdict: 'PASS' | 'FAIL' | 'NEEDS_PM_REVIEW';
  confidence: number;
  reasoning: string;
  bestModel: string;
  bestScore: number;
  recommendations: string[];
};

export function makeFinalDecision(
  qualityEvaluations: Map<string, QualityEvaluation>,
  aggregatedVerdict?: string,
  aggregatedConfidence?: number
): FinalDecision {
  const bestModel = selectBestModel(qualityEvaluations);
  const bestEvaluation = qualityEvaluations.get(bestModel);
  const bestScore = bestEvaluation?.score || 0;
  
  // Calculate average score
  const scores = Array.from(qualityEvaluations.values()).map(e => e.score);
  const avgScore = scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
  
  // Determine verdict based on quality
  let verdict: FinalDecision['verdict'];
  let confidence: number;
  let reasoning: string;
  const recommendations: string[] = [];
  
  if (bestScore >= 80 && avgScore >= 70) {
    // High quality — PASS
    verdict = 'PASS';
    confidence = Math.min(95, avgScore + 10);
    reasoning = `Quality evaluation passed. Best model: ${bestModel} (score: ${bestScore}). Average score: ${avgScore.toFixed(1)}.`;
    recommendations.push('Hasil berkualitas tinggi. Lanjutkan ke PM approval.');
  } else if (bestScore >= 60 && avgScore >= 50) {
    // Medium quality — NEEDS_PM_REVIEW
    verdict = 'NEEDS_PM_REVIEW';
    confidence = avgScore;
    reasoning = `Quality evaluation needs review. Best model: ${bestModel} (score: ${bestScore}). Average score: ${avgScore.toFixed(1)}.`;
    recommendations.push('Hasil cukup. Perlu PM review sebelum lanjut.');
    
    // Add specific recommendations based on low scores
    for (const [role, evaluation] of qualityEvaluations) {
      if (evaluation.score < 60) {
        recommendations.push(`Role ${role}: ${evaluation.feedback}`);
      }
    }
  } else {
    // Low quality — FAIL
    verdict = 'FAIL';
    confidence = Math.max(0, avgScore - 10);
    reasoning = `Quality evaluation failed. Best model: ${bestModel} (score: ${bestScore}). Average score: ${avgScore.toFixed(1)}.`;
    recommendations.push('Hasil kurang berkualitas. Perlu revisi atau coba model lain.');
    
    // Add specific recommendations
    for (const [role, evaluation] of qualityEvaluations) {
      if (evaluation.score < 40) {
        recommendations.push(`Role ${role}: ${evaluation.feedback} — ${evaluation.recommendation}`);
      }
    }
  }
  
  // Override with aggregated verdict if available — never let quality alone wash gaps/conflicts into PASS.
  if (aggregatedVerdict === 'FAIL') {
    verdict = 'FAIL';
    confidence = Math.min(confidence, aggregatedConfidence || 0);
    reasoning += ' Aggregated verdict: FAIL.';
  } else if (
    aggregatedVerdict === 'NEEDS_PM_REVIEW'
    || aggregatedVerdict === 'PASS_WITH_GAPS'
    || aggregatedVerdict === 'MIXED'
    || aggregatedVerdict === 'BLOCKED'
  ) {
    if (verdict === 'PASS') {
      verdict = 'NEEDS_PM_REVIEW';
      reasoning += ` Aggregated verdict: ${aggregatedVerdict} (clean PASS forbidden).`;
    }
  }
  
  return {
    verdict,
    confidence: Math.round(confidence),
    reasoning,
    bestModel,
    bestScore,
    recommendations,
  };
}

// Parallel execution support — with stagger, per-role timeout, fallback, partial results
export async function runParallelComposerChain(
  deps: ChainDeps,
  options: ChainOptions,
  roles: ContextPackRole[],
  pmOverrideActive = false,
  modelMapping?: Record<string, string>,
  modelFallbacks?: Record<string, string[]>,
  runOptions: ParallelRunOptions = {}
): Promise<ChainResult[]> {
  const multiRoleDefaultStagger = roles.length > 1 ? 2000 : 0;
  const STAGGER_DELAY_MS = typeof runOptions.staggerMs === 'number'
    ? clampInt(runOptions.staggerMs, 0, 0, 30_000)
    : multiRoleDefaultStagger;
  const MAX_RETRIES = clampInt(runOptions.maxRetries, 0, 0, 3);
  const ROLE_TIMEOUT_MS = clampInt(runOptions.timeoutMs, 45_000, 5_000, 180_000);
  const fallbackEnabled = runOptions.enableFallback !== false;
  const caseId = options.caseId || deps.artifactRegistry.createCase(options.question, deps.projectSlug);

  // When frozen snapshot drives LLM context, skip live pack rebuild for routing too (use minimal stub).
  const useFrozenPack = options.frozenContext === true
    && typeof options.context === 'string'
    && Boolean(options.context.trim());
  const sharedCtxPack = useFrozenPack
    ? null
    : buildContextPack({
      hermesRoot: deps.hermesRoot,
      monorepoRoot: deps.monorepoRoot,
      hermesMappingRoot: join(deps.hermesRoot, '..', 'hermes-mapping', 'mapping'),
      projectSlug: deps.projectSlug,
      userInput: options.question,
      role: 'planner', // base role for shared context; role-specific budget applied later if needed
    });
  const sharedRoute = useFrozenPack
    ? {
        complexity: 'medium' as const,
        primaryRole: 'planner',
        maxIterations: 1,
        contextBudget: 24_000,
        skipIfConfidence: 0,
        verdict: 'auto_answer' as const,
        reason: 'frozen_context_snapshot',
        shouldCompress: false,
        mode: 'team_review' as const,
      }
    : routeTask({ userInput: options.question, mission: sharedCtxPack!.mission.classification, evidence: sharedCtxPack!.evidence.hits, memoryHit: false });

  async function runOneRole(role: ContextPackRole, delayMs: number): Promise<ChainResult> {
    if (delayMs > 0) await new Promise(r => setTimeout(r, delayMs));

    const primaryModel = modelMapping?.[role];
    const fallbacks = fallbackEnabled ? (modelFallbacks?.[role] || []) : [];
    const modelsToTry = primaryModel ? [primaryModel, ...fallbacks] : [deps.llm.modelFor(role)];
    const attemptedModels: string[] = [];
    const startTime = Date.now();

    for (let attempt = 0; attempt <= 0; attempt++) {
      for (const model of modelsToTry) {
        let originalModel: string | null = null;
        try {
          originalModel = deps.llm.modelFor(role);
          deps.llm.overrideModel?.(role, model);
          attemptedModels.push(model);

          // A1-FIX: Use shared context pack and route (built once above) — or frozen snapshot path
          const ctxPack = sharedCtxPack;
          const route = sharedRoute;

          if (route.verdict === 'blocked') {
            // Handle blocked immediately, no LLM call needed
            const blockedResult = await runComposerChain(deps, { ...options, role });
            if (pmOverrideActive && blockedResult.status === 'blocked') {
              return {
                ...blockedResult,
                status: 'complete' as const,
                output: blockedResult.output ? {
                  ...blockedResult.output,
                  status: 'complete',
                  summary: `[PM OVERRIDE] ${blockedResult.output.summary}`,
                } : null,
                reasoning: '[PM OVERRIDE] Blocked verdict overridden by PM.',
                attemptedModels,
                fallbackUsed: false,
              };
            }
            return { ...blockedResult, attemptedModels, fallbackUsed: false };
          }

          // Build context — frozen snapshot wins: no live rebuild / re-scan / re-trim
          const evidenceMode = options.evidenceMode || 'project_evidence';
          const useFrozen = useFrozenPack;
          let context: string;
          let scanned: { context: string; completeness?: ContextCompleteness };
          let packTrimmed = false;
          if (useFrozen) {
            context = options.context!.trim();
            scanned = { context };
          } else {
            if (typeof options.context === 'string' && options.context.trim()) {
              context = options.context.trim();
            } else if (evidenceMode === 'packet_only') {
              context = ['## Case Packet', options.question.trim()].join('\n');
            } else {
              context = await buildRichContext(options.question, role, deps, ctxPack!);
            }
            scanned = appendScannedEvidence(context, deps, options);
            context = scanned.context;
            if (options.maxContextChars && options.maxContextChars > 0) {
              const trimmed = prioritizedTrimDetailed(context, Math.floor(options.maxContextChars / 4), options.question);
              context = trimmed.text;
              packTrimmed = trimmed.truncated;
            }
          }
          const workerEvidence = await gatherReadOnlyWorkerEvidence(options.question, role, context, deps, options, caseId);
          const liveEvidenceAppended = Boolean(workerEvidence.text) && options.frozenContext === true;
          // Defense: even if freeze skip failed, never silently append under frozen.
          if (workerEvidence.text && !options.frozenContext) context = `${context}\n\n${workerEvidence.text}`;
          const integrity = deriveContextIntegrity(scanned.completeness, { packTrimmed });

          // Apply timeout ONLY to LLM call, not context building
          const llmStartTime = Date.now();
          const ctrl = new AbortController();
          const llmPromise: Promise<LlmResponse> = deps.llm.chatWithMeta 
            ? deps.llm.chatWithMeta(options.question, context, role, {
                signal: ctrl.signal,
                timeoutMs: ROLE_TIMEOUT_MS,
                maxRetries: MAX_RETRIES,
              })
            : (async (): Promise<LlmResponse> => {
                const content = await deps.llm.chat(options.question, context, role);
                return { content, model: deps.llm.modelFor(role), elapsedMs: Date.now() - llmStartTime, status: content ? 'ok' : 'no_content' };
              })();
          const result: LlmResponse = await withTimeout(
            llmPromise,
            ROLE_TIMEOUT_MS,
            () => {
              ctrl.abort();
              return { content: null, model, elapsedMs: Date.now() - llmStartTime, status: 'timeout' as const, error: `timeout after ${ROLE_TIMEOUT_MS}ms` };
            },
          );

          if (result.content) {
            // LLM returned output — process it
            const llmResult = result;
            const llmTruncated = Boolean(llmResult.contextTruncated === true || llmResult.degraded === true);
            const contextTruncated = integrity.contextTruncated || llmTruncated || liveEvidenceAppended;
            const degraded = integrity.degraded || llmTruncated || liveEvidenceAppended;
            const evidenceHits = ctxPack?.evidence?.hits || [];
            const output: RoleOutput = {
              role,
              status: 'complete',
              needsNextRole: false,
              requiresPmApproval: role === 'planner',
              pmApprovalReason: role === 'planner' ? 'Planner output needs PM approval before execution.' : undefined,
              artifactPath: '',
              artifactJson: JSON.stringify({ 
                question: options.question, 
                role, 
                route_verdict: route.verdict, 
                contextLength: context.length, 
                latencyMs: llmResult.elapsedMs, 
                evidenceMode,
                actualModel: llmResult.model,
                evidenceWorkers: { enabled: Boolean(options.evidenceWorkers) && !options.frozenContext, count: workerEvidence.count, summary: workerEvidence.summary, skippedForFreeze: workerEvidence.skippedForFreeze === true },
                contextTruncated,
                degraded,
                liveEvidenceAppended,
                clippedPaths: integrity.clippedPaths,
              }),
              summary: llmResult.content || '',
              evidenceLinks: evidenceHits.map(h => h.path),
              trustLabel: route.verdict === 'needs_pm_review' ? 'draft' : 'candidate',
              createdAt: new Date().toISOString(),
              caseId,
                question: options.question,
                summaryForAggregator: summaryForAggregator(llmResult.content || ''),
              };
            deps.artifactRegistry.registerArtifact(output);

            const suggestion = suggestNext(role, evidenceHits.length, context.length);

            return {
              caseId,
              role,
              status: 'complete',
              output,
              elapsedMs: llmResult.elapsedMs,
              actualModel: llmResult.model,
              attemptedModels,
              fallbackUsed: modelsToTry.indexOf(model) > 0,
              contextCompleteness: scanned.completeness,
              contextTruncated,
              degraded,
              liveEvidenceAppended,
              clippedPaths: integrity.clippedPaths,
              contextIntegrityReasons: [
                ...integrity.reasons,
                ...(llmTruncated ? ['llm_input_context_sliced'] : []),
                ...(liveEvidenceAppended ? ['live_evidence_appended_under_freeze'] : []),
                ...(workerEvidence.skippedForFreeze ? ['evidence_workers_skipped_under_frozen_context'] : []),
              ],
              ...suggestion,
            };
          } else {
            // No usable content — distinguish real timeout/abort from completed provider response parse failures.
            if (fallbackEnabled && modelsToTry.indexOf(model) < modelsToTry.length - 1) {
              continue;
            }
            
            const elapsedMs = Date.now() - startTime;
            const status = result.status === 'timeout' || result.status === 'aborted' ? 'timeout' : 'parse_error';
            const reason = status === 'timeout'
              ? `Role ${role} timeout: no model returned usable output after ${attemptedModels.length} attempts (${result.error || result.status || 'timeout'})`
              : `Role ${role} parse_error: provider completed but no parsable content after ${attemptedModels.length} attempts (${result.error || result.status || 'no_content'})`;
            return failureResult(
              caseId,
              role,
              status,
              reason,
              elapsedMs,
              attemptedModels,
            );
          }
        } catch (error) {
          const isRateLimit = error instanceof Error && /429|rate.?limit/i.test(error.message);
          if ((isRateLimit || fallbackEnabled) && modelsToTry.indexOf(model) < modelsToTry.length - 1) {
            continue;
          }
          if (attempt < MAX_RETRIES) {
            const backoff = 3000 * (attempt + 1);
            await new Promise(r => setTimeout(r, backoff));
            break;
          }

          const elapsedMs = Date.now() - startTime;
          return timeoutResult(
            caseId,
            role,
            `Parallel execution failed${isRateLimit ? ' (rate limited)' : ''}: ${error instanceof Error ? error.message : 'Unknown error'}`,
            elapsedMs,
            attemptedModels,
          );
        } finally {
          if (originalModel) {
            deps.llm.overrideModel?.(role, originalModel);
          }
        }
      }
    }

    const elapsedMs = Date.now() - startTime;
    return timeoutResult(caseId, role, 'Max retries exceeded', elapsedMs, attemptedModels);
  }

  const promises = roles.map((role, index) => runOneRole(role, index * STAGGER_DELAY_MS));
  const settledResults = await Promise.allSettled(promises);

  const results: ChainResult[] = [];
  for (let i = 0; i < settledResults.length; i++) {
    const settled = settledResults[i];
    const role = roles[i] || 'planner';
    if (settled.status === 'fulfilled') {
      results.push(settled.value);
    } else {
      results.push(timeoutResult(caseId, role, `Parallel execution rejected: ${settled.reason}`));
    }
  }

  // Persist failure artifacts too. Successful role outputs already register inside runOneRole.
  // Without this, timeout/parse-error evidence only exists in the MCP response and is lost after context compaction.
  if (caseId) {
    for (const result of results) {
      if (result.output) continue;
      const status = result.status === 'timeout' ? 'timeout' : 'incomplete';
      const failureOutput: RoleOutput = {
        role: result.role,
        status,
        needsNextRole: false,
        requiresPmApproval: false,
        artifactPath: '',
        artifactJson: JSON.stringify({
          type: 'parallel_role_failure',
          question: options.question,
          role: result.role,
          status: result.status,
          reasoning: result.reasoning,
          elapsedMs: result.elapsedMs ?? null,
          attemptedModels: result.attemptedModels ?? [],
          actualModel: result.actualModel ?? null,
          fallbackUsed: result.fallbackUsed ?? false,
        }),
        summary: result.reasoning || `Parallel role ${result.role} failed with status ${result.status}`,
        evidenceLinks: [],
        trustLabel: 'draft',
        createdAt: new Date().toISOString(),
        caseId,
        question: options.question,
        summaryForAggregator: summaryForAggregator(result.reasoning || `Parallel role ${result.role} failed with status ${result.status}`),
      };
      try {
        deps.artifactRegistry.registerArtifact(failureOutput);
        result.output = failureOutput;
      } catch {
        // Keep parallel response usable even if artifact registry is unavailable.
      }
    }
  }

  return results;
}
