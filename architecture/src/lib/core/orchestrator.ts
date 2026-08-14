import { join } from 'path';
import { existsSync, readFileSync } from 'fs';
import type { LlmClient } from './llm.js';
import { isSmallTalk } from '../conversation/small-talk.js';
import { aggregateConfidence, buildContext, searchSourcesForTopic, searchSources, type SearchHit, type SearchTopic } from '../search/search.js';
import { critique, detectChallenge, type CriticReport } from '../composer/critic.js';
import { recallMemory, scanPriorWork, storeFeedback, storeKnowledge, storeGeneralKnowledge, supersedeKnowledge, rejectKnowledgeById, classifyDomain, type MemoryDeps, type MemoryHit, type PriorWorkHit } from '../conversation/memory.js';
import { resolveOwnership, formatOwnershipBlock, type OwnershipResolution } from '../tools/ownership.js';
import { classifyProjectDomain, formatProjectScopeHeader, formatScopeChoice, type DomainClassification } from './domain.js';
import { resolveConversationTopic, formatTopicShiftBanner, type ConversationMessage, type ConversationTopicState } from '../conversation/conversation.js';
import { classifyMission, type ResponsePosture } from '../tools/mission-classifier.js';
import { buildPmPersona } from '../conversation/pm-persona.js';
import { quietMatchFor } from '../conversation/quiet-assistant.js';
import { routeTask } from '../tools/task-router.js';
import { getRegistryIndex } from '../search/registry-index.js';
import { reconcileHighRisk, formatReconcileDetail, type ReconcileSummary } from '../tools/reconcile.js';
import { getTaskIndex, isTaskQuery, formatTaskAnswer } from '../tools/task-source.js';
import { classifyProjectContext, formatProjectContextFooter, projectContextRetrievalFailureMessage, type ProjectContext, type SubjectProject } from '../tools/project-context-router.js';
import { HermesCacheManager } from '../context/cache-manager.js';
import { EssenceGenerator } from '../context/essence-generator.js';
import { detectSignal, type SignalTier, type SignalDetectionResult } from '../tools/signal-detector.js';
import { recordSignalDetection, recordCacheEvent, recordCompressionEvent, type AuditTrailDeps } from '../analysis/audit-trail.js';
import { runParallelComposerChain, evaluateQuality, selectBestModel, makeFinalDecision, type QualityEvaluation, type QualityCriteria, type FinalDecision } from '../composer/composer-chain.js';
import { aggregateResults } from '../composer/aggregator.js';
import { resolveConflicts } from '../composer/conflict-resolver.js';
import { collectEvidence } from '../search/evidence-collector.js';
import type { BudgetMode } from '../context/context-budget.js';
import { createSharedContext, isContextExpired } from '../context/context-builder.js';
import { createArtifactRegistry, type ContextPackRole } from '../persistence/artifact-registry.js';
import { cleanLlmAnswer, deriveAwareness, hasRawSnippetLeak, isLowInformationAnswer, mapRouteRoleToOrchestratorRole, type HermesAwareness } from './orchestrator-answer-utils.js';
import { formatFallbackAnswer, formatFinalAnswer, formatFinalCompact, formatMemoryAnswer, formatNeedsEvidence, isLifecycleStatusQuestion, isUnsafeAbsoluteAbsence, pmGateNote, sourceFooter, userRequestedDetail } from './orchestrator-formatters.js';
export { cleanLlmAnswer, deriveAwareness, hasRawSnippetLeak, isLowInformationAnswer, mapRouteRoleToOrchestratorRole } from './orchestrator-answer-utils.js';
export type { HermesAwareness } from './orchestrator-answer-utils.js';

export type OrchestratorDeps = {
  hermesRoot: string;
  databaseUrl: string;
  projectSlug: string;
  llm: LlmClient;
  compact?: boolean;
  showEvidence?: boolean;
  messages?: ConversationMessage[];
  maxLlmIterations?: number;
  fastLlm?: boolean;
  manualScope?: SubjectProject;
  pmApproved?: boolean;
};

export type OrchestratorResult = {
  answer: string;
  memoryHit: boolean;
  llmUsed: boolean;
  iterations: number;
  confidence: number;
  hits: SearchHit[];
  ownership?: OwnershipResolution;
  scope?: DomainClassification;
  topic?: ConversationTopicState;
  needsScopeChoice?: boolean;
  awareness?: HermesAwareness;
  sourceType?: 'data_project' | 'llm_general' | 'memory' | 'mixed' | 'none';
  posture?: ResponsePosture;
  postureReason?: string;
  route?: { complexity: string; primaryRole: string | null; verdict: string; reason: string };
  reconcile?: ReconcileSummary;
  projectContext?: ProjectContext;
  signal?: {
    tier: SignalTier;
    handler: SignalDetectionResult['handler'];
    reason: string;
  };
  compression?: {
    isCompressed: boolean;
    originalSize: number;
    compressedSize: number;
    ratio: number;
  };
  quality?: {
    evaluations: Record<string, { score: number; criteria: Record<string, number>; feedback: string; recommendation: string }>;
    lowQualityRoles: string[];
    averageScore: number;
  };
  cost?: {
    modelUsage: Record<string, { tokens: number; cost: number }>;
    totalTokens: number;
    totalCost: number;
    budgetUtilization: number;
  };
  finalDecision?: FinalDecision;
  verification?: {
    attempts: number;
    maxRetries: number;
    rolesRetried: string[];
  };
};

function conversationTopicTag(state: ConversationTopicState): SearchTopic {
  if (state.currentTopic === 'hermes_meta') return 'hermes_meta';
  if (state.currentTopic === 'project') return 'project';
  return 'general_tech';
}

function domainFrom(text: string): string {
  return classifyDomain(text);
}

function intentFrom(text: string): string {
  const lower = text.toLowerCase();
  if (/review|audit|cek|periksa/.test(lower)) return 'review';
  if (/brainstorm|ide|gimana kalau|opsi/.test(lower)) return 'brainstorm';
  if (/yakin|kok|setau saya|salah|beda|harusnya|bukannya/.test(lower)) return 'challenge';
  if (/task|kerjaan|harus saya kerjakan/.test(lower)) return 'task_overview';
  if (/block|blocked|hambatan|penghambat/.test(lower)) return 'blocker_review';
  return 'answer';
}


function pickRoleForIteration(intent: string, iteration: number, challengeSignal: string | null): 'architect' | 'planner' | 'executor' | 'reviewer' | 'audit' {
  if (challengeSignal) return iteration === 1 ? 'reviewer' : 'audit';
  // Full pipeline: architecture -> planner -> executor -> reviewer -> audit
  if (intent === 'review' || intent === 'blocker_review') {
    if (iteration === 1) return 'architect';
    if (iteration === 2) return 'planner';
    if (iteration === 3) return 'executor';
    if (iteration === 4) return 'reviewer';
    return 'audit';
  }
  if (intent === 'task_overview') {
    if (iteration === 1) return 'architect';
    if (iteration === 2) return 'planner';
    if (iteration === 3) return 'reviewer';
    return 'audit';
  }
  if (intent === 'brainstorm') {
    if (iteration === 1) return 'architect';
    if (iteration === 2) return 'planner';
    return 'reviewer';
  }
  if (intent === 'answer') {
    if (iteration === 1) return 'architect';
    if (iteration === 2) return 'planner';
    if (iteration === 3) return 'reviewer';
    return 'audit';
  }
  return 'architect';
}

async function askGeneralTech(question: string, llm: LlmClient): Promise<string | null> {
  const prompt = [
    `Pertanyaan: ${question}`,
    '',
    'Jawab sebagai bantuan software engineering umum.',
    'Jangan klaim tahu kondisi project internal.',
    'Maksimal 8 bullet atau 2 paragraf pendek.',
  ].join('\n');
  return llm.chat(prompt, 'General software engineering question. No project evidence is loaded.', 'general');
}

async function askSenior(question: string, context: string, llm: LlmClient, iteration: number, challengeSignal: string | null, intent: string, roleOverride?: 'architect' | 'planner' | 'reviewer' | 'audit' | 'executor' | null): Promise<{ answer: string | null; role: string; model: string }> {
  const role = roleOverride ?? pickRoleForIteration(intent, iteration, challengeSignal);
  const prompt = [
    `Pertanyaan user: ${question}`,
    challengeSignal ? `User sedang challenge jawaban sebelumnya: ${challengeSignal}` : '',
    '',
    'Tulis JAWABAN FINAL untuk user, bukan analisis tentang prompt.',
    'Aturan output:',
    '- Bahasa Indonesia.',
    '- Jangan mengulang Project/Domain/Intent/Base confidence/OWNERSHIP/context.',
    '- Jangan mulai dengan "The user is asking", "Context provided", atau "Berdasarkan instruksi".',
    '- Sintesis isi context menjadi jawaban praktis. Jangan hanya menyebut path file.',
    '- Jangan menampilkan raw snippet, metadata dokumen, marker status, path fragment, atau potongan context sebagai isi utama.',
    '- Jangan mengarang atau hardcode role/module/scope/permission/tenant/branch yang tidak eksplisit di evidence.',
    '- Retrieval result bukan jawaban final: sintesis evidence menjadi jawaban manusia, jangan dump snippet/path/metadata.',
    '- Bedakan status lifecycle: ACTIVE/IMPLEMENTED vs SPEC_DEFINED/DESIGN vs BACKLOG_BLOCKED/DEFERRED vs NEEDS_CODE_VERIFICATION.',
    '- Untuk pertanyaan "saat ini/current/ada belum/hasil C-xxx", jangan jawab absolut hanya dari matrix aktif jika prior work/draft/backlog menyebut spec atau follow-up terkait.',
    '- Jika evidence kurang untuk data yang diminta, mulai jawaban dengan NEEDS_EVIDENCE dan sebutkan jenis sumber yang harus dicek.',
    '- Jika user sudah meminta detail/rinci/lengkap, jangan menyuruh user mengetik detail lagi.',
    '- Panjang ideal: 4-8 bullet atau 2-4 paragraf pendek.',
  ].filter(Boolean).join('\n');
  const answer = await llm.chat(prompt, context, role);
  return { answer, role, model: llm.modelFor(role) };
}

const TOPIC_INTRO_OPENERS = /^(ok(?:e|ey|ay)?|oke|sip|baik|baiklah|yuk|ayo|ayok|mari|let'?s|nah|gas|lanjut|udah|sudah|halo|hai|saya\s+(?:ingin|mau|pengen|hendak)|aku\s+(?:ingin|mau|pengen)|mau|ingin|pengen)\b/i;
const TOPIC_INTRO_BRIDGES = /\b(soal|tentang|bertanya|tanya|bahas|membahas|bicara|ngomong(?:in)?|topik|fokus(?:in)?|mau(?:nya)? bahas|mau(?:nya)? ngomong)\b/i;
const CONCRETE_QUESTION_SIGNALS = /[?]|\b(gimana|bagaimana|kenapa|mengapa|apa(?:kah)?|kapan|siapa|berapa|dimana|dimana|cara|how|why|what|when|who|where|which|cek|periksa|review|audit|jelaskan|jabarkan|bandingkan|list|daftar|tampilkan|tunjukkan|show|list|design|rancang|fix|perbaiki|debug|trace|analisis|analyze|implement|buat|bikin|tambah|hapus|ubah|update|migrate|deploy)\b/i;

function isTopicIntro(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;
  if (CONCRETE_QUESTION_SIGNALS.test(trimmed)) return false;
  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  if (wordCount > 8) return false;
  if (TOPIC_INTRO_OPENERS.test(trimmed) && TOPIC_INTRO_BRIDGES.test(trimmed)) return true;
  if (TOPIC_INTRO_OPENERS.test(trimmed) && wordCount <= 5) return true;
  return false;
}

function topicIntroAnswer(question: string, scope: DomainClassification, llm: LlmClient): string {
  const isProject = scope.mode === 'project';
  const isMeta = scope.mode === 'hermes_meta';
  const lines = [
    isProject ? `Oke, scope dikunci ke project ${scope.projectSlug}.`
      : isMeta ? 'Oke, scope dikunci ke Hermes meta (runtime/governance).'
      : 'Oke, scope sementara: general / belum spesifik.',
    'Mau fokus ke apa? Contoh pertanyaan konkret:',
    isProject
      ? '- "cek role rbac cashier"\n- "list permissions.json untuk cashier"\n- "review stock cutover terakhir"\n- "kenapa restaurant flow blocked"'
      : isMeta
        ? '- "jelaskan project isolation + topic lock"\n- "status DEC-007 runtime enable"\n- "phase gate sekarang di mana"'
        : '- "cek role rbac cashier"\n- "review laundry status doc"',
    '',
    'Saya tidak akan jalan search/LLM penuh sampai pertanyaanmu konkret — biar gak buang token.',
  ];
  return lines.join('\n');
}

function smallTalkAnswer(question: string, projectSlug: string, llm: LlmClient): string {
  const projectName = projectSlug === '_hermes' ? 'Hermes runtime' : projectSlug;
  return [
    `Halo. Saya Hermes — asisten analisis untuk project ${projectName}.`,
    '',
    'Coba kasih topik konkret, contoh:',
    '- "review laundry"',
    '- "cek status superadmin breadcrumb"',
    '- "policy stock final cutover"',
    '- "memory" untuk cek apa yang sudah saya pelajari',
  ].join('\n');
}

export async function answerWithHermesV2(question: string, deps: OrchestratorDeps): Promise<OrchestratorResult> {
  // Determine route/mode FIRST — before expensive inner pipeline.
  // This avoids wasting LLM calls when parallel execution will discard them anyway.
  const mission = classifyMission(question, { projectSlug: deps.projectSlug, pmApproved: deps.pmApproved });
  const quickRoute = routeTask({
    userInput: question,
    mission,
    evidence: [],
    memoryHit: false,
  });
  const mode = quickRoute.mode || 'light';
  const deepReasoningEnabled = (process.env.HERMES_DEEP_REASONING_IN_CHAT ?? 'true').toLowerCase() !== 'false';

  // Parallel modes: skip inner pipeline entirely, go straight to parallel execution.
  // Inner pipeline results would be discarded anyway — no point burning LLM calls.
  if ((mode === 'team_review' || mode === 'execution') && deps.llm.hasConfig() && deepReasoningEnabled) {
    return runParallelExecution(question, deps, quickRoute, mode);
  }

  // Light mode: run inner pipeline as before (single LLM path, no parallel overhead)
  const result = await answerWithHermesV2Inner(question, deps);
  const route = routeTask({
    userInput: question,
    mission,
    evidence: result.hits.map((h) => ({ path: h.path, trust: h.trust, score: h.score, snippet: h.snippet, size: h.size })),
    memoryHit: Boolean(result.memoryHit),
    memoryConfidence: result.memoryHit ? result.confidence : undefined,
  });
  const routeSummary = { complexity: route.complexity, primaryRole: route.primaryRole, verdict: route.verdict, reason: route.reason };
  const withContext = result.projectContext ? result : { ...result, projectContext: classifyProjectContext({ question, manualOverride: deps.manualScope ?? null }) };

  if (!withContext.posture) {
    return { ...withContext, posture: mission.responsePosture, postureReason: mission.postureReason, route: routeSummary };
  }
  return { ...withContext, route: routeSummary };
}

async function runParallelExecution(question: string, deps: OrchestratorDeps, route: any, mode: BudgetMode): Promise<OrchestratorResult> {
  // Generate unique case/task IDs (no more hardcoded CASE-001/TASK-001)
  const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const caseId = `PAR-${uid}`;
  const taskId = `TASK-${uid}`;

  // Determine roles based on mode (per AGENTS.md rule 15)
  // TEAM_REVIEW → 3 roles: reviewer + audit + qa
  // EXECUTION → 4 roles: architect + planner + reviewer + audit
  const roles = mode === 'team_review'
    ? ['reviewer', 'audit', 'qa'] as ContextPackRole[]
    : ['architect', 'planner', 'reviewer', 'audit'] as ContextPackRole[];

  // Read parallel model mapping from config
  const configPath = join(deps.hermesRoot, 'config', 'hermes-llm.json');
  let parallelConfig: Record<string, string[]> = {};
  try {
    if (existsSync(configPath)) {
      const config = JSON.parse(readFileSync(configPath, 'utf8'));
      if (config.parallel && config.parallel.roles) {
        parallelConfig = config.parallel.roles;
      }
    }
  } catch {
    // Fallback to defaults if config read fails
  }

  // Build model mapping — each role gets a DIFFERENT model (spread load)
  // With fallback: if primary model fails, try next model in pool
  const modelMapping: Record<string, string> = {};
  const modelFallbacks: Record<string, string[]> = {};
  const usedModels = new Set<string>();
  for (let i = 0; i < roles.length; i++) {
    const role = roles[i];
    const roleModels = parallelConfig[role] || [];
    let picked = 'Op/deepseek-v4-flash';
    const fallbacks: string[] = [];
    
    for (const candidate of roleModels) {
      if (!usedModels.has(candidate)) {
        if (!picked || picked === 'Op/deepseek-v4-flash') {
          picked = candidate;
        } else {
          fallbacks.push(candidate);
        }
      }
    }
    
    if (usedModels.has(picked)) {
      picked = roleModels[i % roleModels.length] || 'Op/deepseek-v4-flash';
    }
    
    usedModels.add(picked);
    modelMapping[role] = picked;
    modelFallbacks[role] = fallbacks;
  }

  const monorepoRoot = join(deps.hermesRoot, '..', deps.projectSlug);
  const sharedSources = searchSourcesForTopic({
    hermesRoot: deps.hermesRoot,
    monorepoRoot,
    hermesMappingRoot: join(deps.hermesRoot, '..', 'hermes-mapping', 'mapping'),
    projectSlug: deps.projectSlug,
  }, 'project');
  const sharedRegistry = getRegistryIndex(deps.hermesRoot, deps.projectSlug);
  const sharedHits = searchSources(question, sharedSources, 10, sharedRegistry);

  // Run parallel composer chain with model override + shared context
  const chainDeps = {
    llm: deps.llm,
    artifactRegistry: createArtifactRegistry(deps.hermesRoot, monorepoRoot),
    hermesRoot: deps.hermesRoot,
    monorepoRoot,
    projectSlug: deps.projectSlug,
    databaseUrl: deps.databaseUrl,
  };

  const chainResults = await runParallelComposerChain(chainDeps, {
    question,
    role: 'planner',
  }, roles, false, modelMapping, modelFallbacks);

  // QUALITY EVALUATION: evaluate quality of each role's result
  const qualityEvaluations = new Map<string, QualityEvaluation>();
  const qualityCriteria: QualityCriteria[] = ['completeness', 'accuracy', 'relevance', 'clarity'];
  
  for (const result of chainResults) {
    if (result.output?.summary) {
      const evaluation = evaluateQuality(result.output.summary, qualityCriteria);
      qualityEvaluations.set(result.role, evaluation);
    }
  }
  
  // QUALITY ROUTING: determine if results need revision
  const qualityThresholds = { good: 80, acceptable: 60, poor: 40 };
  const lowQualityRoles: string[] = [];
  
  for (const [role, evaluation] of qualityEvaluations) {
    if (evaluation.score < qualityThresholds.acceptable) {
      lowQualityRoles.push(role);
    }
  }
  
  // Log quality metrics for monitoring
  const qualityMetrics = {
    evaluations: Object.fromEntries(qualityEvaluations),
    lowQualityRoles,
    averageScore: qualityEvaluations.size > 0 ? Array.from(qualityEvaluations.values()).reduce((sum, e) => sum + e.score, 0) / qualityEvaluations.size : 0,
  };

  // FINAL DECISION: make final decision based on quality evaluations
  const finalDecision = makeFinalDecision(qualityEvaluations);

  // COST OPTIMIZATION: track token usage and cost
  const costMetrics = {
    modelUsage: {} as Record<string, { tokens: number; cost: number }>,
    totalTokens: 0,
    totalCost: 0,
    budgetUtilization: 0,
  };
  
  // Estimate cost per model (simplified — in production, use actual pricing)
  const modelCostPer1kTokens: Record<string, number> = {
    'Thinking-agent': 0.015, // Frontier model
    'Planner': 0.010,        // Mid-tier model
    'Auditor': 0.008,        // Mid-tier model
    'Reviewer': 0.006,       // Mid-tier model
    'mimo-v2.5': 0.002,      // Cheap model
    'mimo-v2.5-free': 0.0,   // Free model
    'Op/deepseek-v4-flash': 0.003,
    'default': 0.005,
  };
  
  // Track cost per role
  for (const result of chainResults) {
    const model = modelMapping[result.role] || 'default';
    const estimatedTokens = result.output?.summary?.length ? Math.ceil(result.output.summary.length / 4) : 0; // Rough estimate: 1 token ≈ 4 chars
    const costPer1k = modelCostPer1kTokens[model] || modelCostPer1kTokens['default'];
    const estimatedCost = (estimatedTokens / 1000) * costPer1k;
    
    costMetrics.modelUsage[model] = costMetrics.modelUsage[model] || { tokens: 0, cost: 0 };
    costMetrics.modelUsage[model].tokens += estimatedTokens;
    costMetrics.modelUsage[model].cost += estimatedCost;
    costMetrics.totalTokens += estimatedTokens;
    costMetrics.totalCost += estimatedCost;
  }
  
  // Budget check — default budget is 1000 tokens per request
  const budgetLimit = 1000;
  costMetrics.budgetUtilization = (costMetrics.totalTokens / budgetLimit) * 100;

  // AGGREGATOR: merge hasil parallel
  const aggregated = aggregateResults(caseId, mode, chainResults);

  // CONFLICT CHECK: only escalate to composer pool on genuine conflicts (not every NEEDS_PM_REVIEW)
  const resolution = resolveConflicts(aggregated);

  let finalVerdict = resolution.verdict;
  let finalConfidence = aggregated.merged.confidence;
  let composerResult: string | null = null;

  // Composer pool (judge) — only when there's a REAL conflict (mixed verdicts, tie vote)
  // NOT when resolution.resolved === true (majority decided, no need for judge)
  const hasGenuineConflict = !resolution.resolved && aggregated.merged.conflicts.length > 0;
  if (hasGenuineConflict) {
    // Run composer pool as judge — strongest provider-diverse judges from config.
    let composerPool = ['composer_judge_primary', 'composer_judge_secondary', 'composer_judge_tertiary'];
    try {
      const llmConfigPath = join(deps.hermesRoot, 'config', 'hermes-llm.json');
      const llmConfig = JSON.parse(readFileSync(llmConfigPath, 'utf8')) as { parallel?: { judges?: string[] } };
      if (Array.isArray(llmConfig.parallel?.judges) && llmConfig.parallel.judges.length) {
        composerPool = llmConfig.parallel.judges.slice(0, 5).map(String);
      }
    } catch {
      // Keep built-in judge role names.
    }
    const composerResults: string[] = [];

    const composerContext = [
      '=== PARALLEL EXECUTION RESULTS ===',
      `Case: ${caseId}`,
      `Verdict: ${aggregated.merged.verdict}`,
      `Confidence: ${aggregated.merged.confidence}%`,
      '',
      '=== BLOCKERS ===',
      ...(aggregated.merged.blockers.length > 0 ? aggregated.merged.blockers : ['None']),
      '',
      '=== NON-BLOCKERS ===',
      ...(aggregated.merged.nonBlockers.length > 0 ? aggregated.merged.nonBlockers : ['None']),
      '',
      '=== CONFLICTS ===',
      ...(aggregated.merged.conflicts.length > 0 ? aggregated.merged.conflicts : ['None']),
      '',
      '=== TASK ===',
      'You are a judge. Review the parallel execution results above.',
      'Give FINAL VERDICT: PASS, FAIL, or NEEDS_PM_REVIEW.',
      'Explain your reasoning in 1-2 sentences.',
    ].join('\n');

    const composerPromises = composerPool.map(async (model) => {
      try {
        const result = await deps.llm.chat(question, composerContext, model as any);
        return result || 'No response';
      } catch {
        return `${model}: Error`;
      }
    });

    const settledComposers = await Promise.allSettled(composerPromises);
    let passCount = 0;
    let failCount = 0;
    let needsReviewCount = 0;

    for (const settled of settledComposers) {
      if (settled.status === 'fulfilled' && settled.value) {
        composerResults.push(settled.value);
        const lowerResult = settled.value.toLowerCase();
        if (lowerResult.includes('pass')) passCount++;
        else if (lowerResult.includes('fail')) failCount++;
        else if (lowerResult.includes('needs_pm_review') || lowerResult.includes('review')) needsReviewCount++;
      }
    }

    // Majority vote from composer pool
    let composerVerdict: string;
    let composerConfidence: number;
    if (passCount > failCount && passCount > needsReviewCount) {
      composerVerdict = 'PASS';
      composerConfidence = Math.min(95, aggregated.merged.confidence + 10);
    } else if (failCount > passCount && failCount > needsReviewCount) {
      composerVerdict = 'FAIL';
      composerConfidence = Math.max(0, aggregated.merged.confidence - 10);
    } else {
      composerVerdict = 'NEEDS_PM_REVIEW';
      composerConfidence = aggregated.merged.confidence;
    }

    finalVerdict = composerVerdict as any;
    finalConfidence = composerConfidence;

    composerResult = [
      '=== COMPOSER POOL JUDGMENT ===',
      `Active Models: ${composerPool.join(', ')}`,
      `Votes: ${passCount} PASS, ${failCount} FAIL, ${needsReviewCount} NEEDS_REVIEW`,
      `Final Verdict: ${composerVerdict}`,
      '',
      '=== INDIVIDUAL RESULTS ===',
      ...composerResults,
    ].join('\n');
  }

  // Collect evidence
  const evidence = collectEvidence(
    taskId,
    caseId,
    mode,
    chainResults,
    undefined, // smoke test
    undefined, // critic
    [] // audit events
  );

  // Build final answer
  let finalAnswer: string;
  if (composerResult) {
    finalAnswer = [
      '=== PARALLEL EXECUTION COMPLETE ===',
      '',
      'CONFLICT DETECTED — Composer Pool resolved:',
      '',
      composerResult,
      '',
      `Final Verdict: ${finalVerdict}`,
      `Confidence: ${finalConfidence}%`,
      '',
      resolution.pmNote,
    ].join('\n');
  } else {
    finalAnswer = [
      '=== PARALLEL EXECUTION COMPLETE ===',
      '',
      `Verdict: ${finalVerdict}`,
      `Confidence: ${finalConfidence}%`,
      '',
      resolution.pmNote,
    ].join('\n');
  }

  // VERIFICATION LOOP: retry if quality is low (max 2 retries)
  const MAX_VERIFICATION_RETRIES = 2;
  let verificationAttempt = 0;
  let finalResults = chainResults;
  let finalQualityEvaluations = qualityEvaluations;
  let finalDecisionResult = finalDecision;
  
  while (finalDecisionResult.verdict === 'FAIL' && verificationAttempt < MAX_VERIFICATION_RETRIES) {
    verificationAttempt++;
    
    // Identify low quality roles
    const rolesToRetry: ContextPackRole[] = [];
    for (const [role, evaluation] of finalQualityEvaluations) {
      if (evaluation.score < 40) {
        rolesToRetry.push(role as ContextPackRole);
      }
    }
    
    // If no roles to retry, break
    if (rolesToRetry.length === 0) break;
    
    // Re-run only low quality roles with different models
    const retryResults = await runParallelComposerChain(chainDeps, {
      question,
      role: 'planner',
    }, rolesToRetry, false, modelMapping, modelFallbacks);
    
    // Merge retry results with original results
    const mergedResults = [...finalResults];
    for (const retryResult of retryResults) {
      const existingIndex = mergedResults.findIndex(r => r.role === retryResult.role);
      if (existingIndex >= 0) {
        mergedResults[existingIndex] = retryResult;
      } else {
        mergedResults.push(retryResult);
      }
    }
    
    // Re-evaluate quality
    const retryQualityEvaluations = new Map<string, QualityEvaluation>();
    for (const result of mergedResults) {
      if (result.output?.summary) {
        const evaluation = evaluateQuality(result.output.summary, qualityCriteria);
        retryQualityEvaluations.set(result.role, evaluation);
      }
    }
    
    // Re-make final decision
    const retryFinalDecision = makeFinalDecision(retryQualityEvaluations);
    
    // Update for next iteration
    finalResults = mergedResults;
    finalQualityEvaluations = retryQualityEvaluations;
    finalDecisionResult = retryFinalDecision;
  }

  return {
    answer: finalAnswer,
    memoryHit: false,
    llmUsed: true,
    iterations: 1 + verificationAttempt,
    confidence: finalConfidence,
    hits: sharedHits,
    sourceType: 'mixed',
    route: { complexity: route.complexity, primaryRole: route.primaryRole, verdict: route.verdict, reason: route.reason },
    quality: {
      evaluations: Object.fromEntries(finalQualityEvaluations),
      lowQualityRoles: Array.from(finalQualityEvaluations.entries()).filter(([_, e]) => e.score < 60).map(([role]) => role),
      averageScore: Array.from(finalQualityEvaluations.values()).reduce((sum, e) => sum + e.score, 0) / finalQualityEvaluations.size,
    },
    cost: costMetrics,
    finalDecision: finalDecisionResult,
    verification: {
      attempts: verificationAttempt,
      maxRetries: MAX_VERIFICATION_RETRIES,
      rolesRetried: verificationAttempt > 0 ? Array.from(finalQualityEvaluations.entries()).filter(([_, e]) => e.score < 40).map(([role]) => role) : [],
    },
  };
}

async function answerWithHermesV2Inner(question: string, deps: OrchestratorDeps): Promise<OrchestratorResult> {
  const cacheManager = new HermesCacheManager(deps.databaseUrl);
  const essenceGenerator = new EssenceGenerator(deps.llm);
  const auditDeps: AuditTrailDeps = {
    databaseUrl: deps.databaseUrl,
    projectSlug: deps.projectSlug,
    sessionToken: 'default',
  };

  let processedQuestion = question;
  let isCompressed = false;
  let compressionMetadata: { originalSize: number; compressedSize: number; ratio: number } | null = null;

  const missionForSignal = classifyMission(question, { projectSlug: deps.projectSlug, pmApproved: deps.pmApproved });
  const routeForSignal = routeTask({
    userInput: question,
    mission: missionForSignal,
    evidence: [],
    memoryHit: false,
  });

  const isCompressCandidate = cacheManager.shouldCompress(question);
  const cachedCompression = isCompressCandidate
    ? await cacheManager.getCompressed(question, deps.projectSlug, 'default')
    : null;

  const signal = detectSignal({
    question,
    inputSize: question.length,
    mission: missionForSignal,
    route: routeForSignal,
    cacheHit: Boolean(cachedCompression),
    projectSlug: deps.projectSlug,
    sessionToken: 'default',
  });

  await recordSignalDetection(auditDeps, signal, question);

  if (cachedCompression) {
    await recordCacheEvent(auditDeps, true, question, cachedCompression.originalSize / cachedCompression.compressedSize);
    processedQuestion = cachedCompression.compressedContent;
    isCompressed = true;
    compressionMetadata = {
      originalSize: cachedCompression.originalSize,
      compressedSize: cachedCompression.compressedSize,
      ratio: cachedCompression.originalSize / cachedCompression.compressedSize,
    };
  } else if (isCompressCandidate) {
    await recordCacheEvent(auditDeps, false, question);
    const essence = await essenceGenerator.generate(question, 'light');
    processedQuestion = JSON.stringify(essence);
    isCompressed = true;
    compressionMetadata = {
      originalSize: question.length,
      compressedSize: processedQuestion.length,
      ratio: question.length / processedQuestion.length,
    };
    await cacheManager.storeCompressed(question, processedQuestion, deps.projectSlug, 'default', 'user_input');
    await recordCompressionEvent(auditDeps, question, question.length, processedQuestion.length);
  }

  const signalMetadata = {
    tier: signal.tier,
    handler: signal.handler,
    reason: signal.reason,
  };

  question = processedQuestion;

  // A12 quiet assistant: if question references a recorded decision id, answer briefly.
  try {
    const persona = buildPmPersona(deps.hermesRoot);
    const quiet = quietMatchFor(question, persona);
    if (quiet) {
      const note = `\n\n— sumber: keputusan tercatat (${quiet.decision.source})`;
      return withCompressionMetadata({
        answer: quiet.text + note,
        memoryHit: true,
        llmUsed: false,
        iterations: 0,
        confidence: 90,
        hits: [],
        awareness: 'MEMORY_HIT',
        sourceType: 'memory',
      }, isCompressed, compressionMetadata, signalMetadata);
    }
  } catch (err) {
    if (process.env.HERMES_DEBUG) console.warn('Hermes: buildPmPersona/quietMatchFor failed', (err as Error)?.message);
  }
  const topicState = resolveConversationTopic({ messages: deps.messages, question, projectSlug: deps.projectSlug });
  const scope = topicState.scope ?? classifyProjectDomain(question, deps.projectSlug);
  const projectContext = classifyProjectContext({ question, manualOverride: deps.manualScope ?? null });
  const memoryDeps: MemoryDeps = { databaseUrl: deps.databaseUrl, projectSlug: scope.projectSlug, topic: topicState.currentTopic, allowUnknownFallback: !topicState.topicShifted };
  // Phase 2.1: a turn is a follow-up when there is a prior locked topic in the conversation window.
  const hasPriorTopic = Boolean(topicState.priorTopic && topicState.priorTopic !== 'off_topic' && topicState.priorTopic !== 'ambiguous');
  const isFollowUp = hasPriorTopic && !topicState.topicShifted;
  if (isSmallTalk(question) && !isFollowUp) {
    return withCompressionMetadata({ answer: smallTalkAnswer(question, deps.projectSlug, deps.llm), memoryHit: false, llmUsed: false, iterations: 0, confidence: 100, hits: [], scope, topic: topicState, awareness: 'SMALL_TALK', sourceType: 'none' }, isCompressed, compressionMetadata, signalMetadata);
  }
  if (isTopicIntro(question) && !isFollowUp) {
    return withCompressionMetadata({ answer: topicIntroAnswer(question, scope, deps.llm), memoryHit: false, llmUsed: false, iterations: 0, confidence: scope.confidence, hits: [], scope, topic: topicState, awareness: 'NEEDS_CLARIFICATION', sourceType: 'none' }, isCompressed, compressionMetadata, signalMetadata);
  }
  if (topicState.ambiguous && !isFollowUp) {
    return withCompressionMetadata({ answer: formatScopeChoice(scope), memoryHit: false, llmUsed: false, iterations: 0, confidence: scope.confidence, hits: [], scope, topic: topicState, needsScopeChoice: true, awareness: 'NEEDS_CLARIFICATION', sourceType: 'none' }, isCompressed, compressionMetadata, signalMetadata);
  }
  // When following up an established topic but the current turn is ambiguous/intro-like,
  // inherit the prior topic so retrieval continues instead of resetting to a template.
  const effectiveScope: DomainClassification = (isFollowUp && (topicState.ambiguous || scope.mode === 'off_topic') && topicState.priorTopic)
    ? { ...scope, mode: topicState.priorTopic, projectSlug: topicState.priorTopic === 'hermes_meta' ? '_hermes' : scope.projectSlug }
    : scope;
  const earlyChallengeSignal = detectChallenge(question);
  const detailRequest = userRequestedDetail(question);
  const lifecycleStatusQuestion = isLifecycleStatusQuestion(question);
  // Project Context Router v2: if subject is a known project slug (or hermes), block the LLM-general path
  // entirely so we never invent answers when project evidence should be used. Falls through to project search.
  // Note: SmartPOS override resolves to my-monorepo via resolveProjectAlias — never compare literal "smartpos".
  const projectSpecific =
    projectContext.subjectProject !== 'general' && projectContext.subjectProject !== 'unknown';
  const isGeneralPath = !projectSpecific && (effectiveScope.mode === 'off_topic' || effectiveScope.mode === 'general_tech');
  if (isGeneralPath) {
    if (!earlyChallengeSignal && !detailRequest && !lifecycleStatusQuestion) {
      const generalRecall = await recallMemory(memoryDeps, question).catch(() => null);
      if (generalRecall) {
        await storeFeedback(memoryDeps, { question, priorAnswer: generalRecall.answer, feedbackType: 'reuse', detail: 'general path memory hit' }).catch(() => undefined);
        const ownershipForRecall = resolveOwnership(question, domainFrom(question));
        const renderedRecall = formatMemoryAnswer(question, generalRecall, ownershipForRecall, effectiveScope, deps.compact === true);
        return withCompressionMetadata({ answer: renderedRecall, memoryHit: true, llmUsed: false, iterations: 0, confidence: generalRecall.confidence, hits: [], ownership: ownershipForRecall, scope: effectiveScope, topic: topicState, awareness: 'MEMORY_HIT', sourceType: 'memory' }, isCompressed, compressionMetadata, signalMetadata);
      }
    }
    // Phase 2.2: before pure-LLM general answer, try a limited project-context retrieval.
    // If trusted project evidence exists for this query, answer from it instead of hallucinating.
    const limitedSources = searchSourcesForTopic({
      hermesRoot: deps.hermesRoot,
      monorepoRoot: join(deps.hermesRoot, '..', deps.projectSlug),
      hermesMappingRoot: join(deps.hermesRoot, '..', 'hermes-mapping', 'mapping'),
      projectSlug: deps.projectSlug,
    }, 'project');
    const limitedRegistry = getRegistryIndex(deps.hermesRoot, deps.projectSlug);
    const limitedHits = (!earlyChallengeSignal && scope.mode === 'general_tech')
      ? searchSources(question, limitedSources, 6, limitedRegistry).filter((h) => h.trust === 'canonical' || h.trust === 'code' || h.trust === 'curated' || h.trust === 'governance')
      : [];
    if (limitedHits.length >= 2 && aggregateConfidence(limitedHits) >= 55) {
      const limitedContext = buildContext(limitedHits, 6000, { meta: false });
      const limitedAnswer = deps.llm.hasConfig() ? await deps.llm.chat(question, limitedContext, 'rag').catch(() => null) : null;
      const cleanedLimited = limitedAnswer ? cleanLlmAnswer(limitedAnswer) : '';
      if (cleanedLimited && !hasRawSnippetLeak(cleanedLimited) && !isLowInformationAnswer(cleanedLimited)) {
        const ownershipLimited = resolveOwnership(question, domainFrom(question));
        const footer = sourceFooter(limitedHits.slice(0, 5), aggregateConfidence(limitedHits));
        const body = ['Sumber: data project (konteks terbatas) — bukan jawaban umum.', '', cleanedLimited, '', ...footer].join('\n');
        return withCompressionMetadata({ answer: body, memoryHit: false, llmUsed: true, iterations: 1, confidence: aggregateConfidence(limitedHits), hits: limitedHits, ownership: ownershipLimited, scope: { ...scope, mode: 'project' }, topic: topicState, awareness: 'PARTIALLY', sourceType: 'mixed' }, isCompressed, compressionMetadata, signalMetadata);
      }
    }
    const shiftBanner = formatTopicShiftBanner(topicState);
    const llmAnswer = deps.llm.hasConfig() ? await askGeneralTech(question, deps.llm).catch(() => null) : null;
    const labelHeader = earlyChallengeSignal
      ? 'Sumber: LLM (re-check setelah challenge) — pengetahuan umum, bukan otoritas project.'
      : effectiveScope.mode === 'off_topic'
        ? 'Sumber: LLM (pengetahuan umum) — tidak ada data internal project untuk topik ini.'
        : 'Sumber: LLM (pengetahuan umum) — bukan otoritas project.';
    const pmFooter = 'Keputusan ada di tangan Anda sebagai PM. Kalau ini relevan untuk project, saya bisa bantu mapping ke roadmap.';
    const cleanedAnswer = llmAnswer ? cleanLlmAnswer(llmAnswer) : '';
    const renderedBody = cleanedAnswer
      ? `${labelHeader}\n\n${cleanedAnswer}\n\n${pmFooter}`
      : 'Tidak cukup informasi: saya tidak punya data internal soal ini dan LLM tidak tersedia/timeout. Coba ulangi atau cek service LLM lokal.';
    if (cleanedAnswer && !earlyChallengeSignal) {
      const generalDomain = effectiveScope.mode === 'off_topic' ? 'general_off_topic' : 'general_tech';
      await storeGeneralKnowledge(memoryDeps, { question, answer: cleanedAnswer, domain: generalDomain, llmModel: deps.llm.modelFor('default'), confidence: 55 }).catch(() => undefined);
    }
    const awareness: HermesAwareness = earlyChallengeSignal ? 'CHALLENGE' : (cleanedAnswer ? 'GENERAL_KNOWLEDGE' : 'DOESNT_KNOW');
    return withCompressionMetadata({ answer: [shiftBanner, renderedBody].filter(Boolean).join('\n\n'), memoryHit: false, llmUsed: Boolean(llmAnswer), iterations: llmAnswer ? 1 : 0, confidence: cleanedAnswer ? 55 : 0, hits: [], scope: effectiveScope, topic: topicState, awareness, sourceType: cleanedAnswer ? 'llm_general' : 'none' }, isCompressed, compressionMetadata, signalMetadata);
  }

  const shiftBanner = formatTopicShiftBanner(topicState);
  const challengeSignal = detectChallenge(question);
  const domain = domainFrom(question);
  const ownership = resolveOwnership(question, domain);

  // Stage D: task-query short-circuit. When user asks about tasks/status/active/blocker,
  // resolve directly from the task-source layer (TASK_LEDGER + final_agent/tasks + tasks/)
  // instead of fuzzy-matching .md text. Hermes stays in assistant posture (no execution).
  if (isTaskQuery(question) && !detailRequest) {
    try {
      const monorepoForTasks = join(deps.hermesRoot, '..', deps.projectSlug);
      const taskIdx = getTaskIndex({ hermesRoot: deps.hermesRoot, monorepoRoot: monorepoForTasks });
      if (taskIdx.hermes.length || taskIdx.project.length) {
        const taskAnswer = formatTaskAnswer({ question, index: taskIdx, compact: !deps.showEvidence, limit: 8 });
        const note = pmGateNote(ownership);
        const finalAnswer = [shiftBanner, taskAnswer, note].filter(Boolean).join('\n\n');
        return withCompressionMetadata({
          answer: finalAnswer,
          memoryHit: false,
          llmUsed: false,
          iterations: 0,
          confidence: 75,
          hits: [],
          ownership,
          scope: effectiveScope,
          topic: topicState,
          awareness: 'KNOWS',
          sourceType: 'data_project',
        }, isCompressed, compressionMetadata, signalMetadata);
      }
    } catch (err) {
      if (process.env.HERMES_DEBUG) console.warn('Hermes: getTaskIndex failed', (err as Error)?.message);
    }
  }

  const memory = challengeSignal || detailRequest || lifecycleStatusQuestion ? null : await recallMemory(memoryDeps, question).catch(() => null);
  if (memory) {
    if (isLowInformationAnswer(memory.answer) || hasRawSnippetLeak(memory.answer)) {
      await rejectKnowledgeById(memoryDeps, memory.id, 'memory quality gate rejected low-information/raw answer').catch(() => undefined);
      await storeFeedback(memoryDeps, { question, priorAnswer: memory.answer, feedbackType: 'reject', detail: 'memory quality gate rejected low-information/raw answer' }).catch(() => undefined);
    } else {
      await storeFeedback(memoryDeps, { question, priorAnswer: memory.answer, feedbackType: 'reuse', detail: 'exact memory hit' }).catch(() => undefined);
      const answer = [shiftBanner, formatMemoryAnswer(question, memory, ownership, scope, deps.compact === true)].filter(Boolean).join('\n\n');
      return withCompressionMetadata({ answer, memoryHit: true, llmUsed: false, iterations: 0, confidence: memory.confidence, hits: [], ownership, scope, topic: topicState, awareness: 'MEMORY_HIT', sourceType: 'memory' }, isCompressed, compressionMetadata, signalMetadata);
    }
  }

  if (challengeSignal) {
    await storeFeedback(memoryDeps, { question, feedbackType: 'challenge', signal: challengeSignal, detail: 'challenge lowers confidence; supersede only after counter-evidence or low confidence is confirmed' }).catch(() => undefined);
  }

  const sources = searchSourcesForTopic({
    hermesRoot: deps.hermesRoot,
    monorepoRoot: join(deps.hermesRoot, '..', deps.projectSlug),
    hermesMappingRoot: join(deps.hermesRoot, '..', 'hermes-mapping', 'mapping'),
    projectSlug: deps.projectSlug,
  }, conversationTopicTag(topicState));
  const registryIndex = getRegistryIndex(deps.hermesRoot, deps.projectSlug);
  const hits = searchSources(question, sources, 10, registryIndex);
  const monorepoRootForReconcile = join(deps.hermesRoot, '..', deps.projectSlug);
  const reconcile: ReconcileSummary = reconcileHighRisk({ question, hits, monorepoRoot: monorepoRootForReconcile });
  const priorWork = scanPriorWork(deps.hermesRoot, question);
  const baseConfidence = challengeSignal ? Math.max(0, aggregateConfidence(hits) - 30) : aggregateConfidence(hits);
  const context = buildContext(hits, 10000, { meta: false });
  const intent = intentFrom(question);

  let llmAnswer: string | null = null;
  let critic = critique({ question, answer: context || 'Tidak cukup informasi', hits, iterations: 0, baseConfidence });
  let iterations = 0;

  const needsLlm = baseConfidence < 85 || challengeSignal || hits.length < 3;
  const ITERATION_HARD_CAP = 3;
  const envRequest = Number(process.env.HERMES_LLM_MAX_ITERATIONS);
  const envCap = Number.isFinite(envRequest) && envRequest > 0 ? Math.min(ITERATION_HARD_CAP, Math.floor(envRequest)) : ITERATION_HARD_CAP;
  const requested = deps.maxLlmIterations ?? 2;
  const baseMax = Math.max(1, Math.min(envCap, requested));
  const earlyMission = classifyMission(question, { projectSlug: deps.projectSlug, pmApproved: deps.pmApproved });
  const earlyRoute = routeTask({
    userInput: question,
    mission: earlyMission,
    evidence: hits.map((h) => ({ path: h.path, trust: h.trust, score: h.score, snippet: h.snippet, size: h.size })),
    memoryHit: false,
  });
  // Phase 4: deep-reasoning in chat — high/execution complexity gets extra bounded iterations.
  const deepReasoningEnabled = (process.env.HERMES_DEEP_REASONING_IN_CHAT ?? 'true').toLowerCase() !== 'false';
  const isDeepComplexity = earlyRoute.complexity === 'high' || earlyRoute.complexity === 'execution';
  const deepMax = deepReasoningEnabled && isDeepComplexity ? Math.min(ITERATION_HARD_CAP, Math.max(baseMax, 3)) : baseMax;
  const maxIterations = challengeSignal ? Math.max(2, Math.min(ITERATION_HARD_CAP, deepMax)) : deepMax;
  const earlyStopConfidence = Math.max(45, Math.min(80, Number(process.env.HERMES_LLM_EARLY_STOP_CONFIDENCE) || 60));
  let usedModel = deps.llm.hasConfig() ? deps.llm.modelFor('audit') : 'no-llm';
  const routeRoleOverride = mapRouteRoleToOrchestratorRole(earlyRoute.primaryRole);
  if (needsLlm && deps.llm.hasConfig()) {
    for (let i = 1; i <= maxIterations; i++) {
      iterations = i;
      const priorWorkLine = priorWork.length ? `Prior work hits: ${priorWork.length} (${priorWork.slice(0, 3).map((hit) => hit.source).join(', ')})` : 'Prior work hits: none';
      const taskContext = [
        formatProjectScopeHeader(scope),
        `Domain: ${domain}`,
        `Intent: ${intent}`,
        `Base confidence: ${baseConfidence}`,
        priorWorkLine,
        ...(priorWork.length ? ['Prior work details:', ...priorWork.slice(0, 8).map((hit) => `- ${hit.source}: ${hit.line}`)] : []),
        '',
        formatOwnershipBlock(ownership),
        '',
        context || 'No internal context found.',
      ].join('\n');
      const iterationOverride = i === 1 && !challengeSignal ? routeRoleOverride : null;
      const senior = deps.fastLlm && !challengeSignal
        ? await (async () => { const answer = await deps.llm.chat(question, taskContext, 'audit'); return { answer, role: 'audit', model: deps.llm.modelFor('audit') }; })()
        : await askSenior(question, taskContext, deps.llm, i, challengeSignal, intent, iterationOverride);
      llmAnswer = senior.answer;
      usedModel = `${senior.model} (${senior.role})`;
      if (!llmAnswer) continue;
      // Accept "Tidak cukup informasi" as valid answer from architect/planner — don't treat as failure
      const isInsufficientInfo = isLowInformationAnswer(llmAnswer);
      critic = critique({ question, answer: llmAnswer, hits, iterations, baseConfidence: Math.max(baseConfidence, 45) });
      if (critic.verdict === 'usable' || critic.confidence >= 70) break;
      if (isInsufficientInfo && i >= 2) break; // Accept after 2nd iteration
      if (i === 1 && hits.length >= 3 && critic.confidence >= earlyStopConfidence && critic.verdict !== 'discuss_further') break;
    }
  }

  if (challengeSignal && (critic.verdict !== 'usable' || critic.confidence < 60)) {
    await supersedeKnowledge(memoryDeps, question, `challenge ${challengeSignal} confirmed by counter-evidence (verdict=${critic.verdict}, confidence=${critic.confidence})`).catch(() => undefined);
  }

  if (!llmAnswer) {
    const compactFallback = deps.showEvidence !== true;
    const fallback = formatFallbackAnswer(question, hits, critic, priorWork, iterations, ownership, scope, compactFallback, deps.showEvidence === true);
    const reconcileBlock = reconcile.applies && reconcile.oneLine
      ? (deps.showEvidence ? [reconcile.oneLine, formatReconcileDetail(reconcile)].filter(Boolean).join('\n') : reconcile.oneLine)
      : '';
    // Project Context Router: if subject is project-specific and we have zero authoritative hits,
    // do NOT pretend with general phrasing — emit retrieval failure with footer.
    const authoritativeCount = hits.filter((h) => h.trust === 'canonical' || h.trust === 'code' || h.trust === 'curated' || h.trust === 'governance').length;
    const projectFailure = projectSpecific && authoritativeCount === 0;
    const ctxFooter = formatProjectContextFooter(projectContext);
    const body = projectFailure
      ? projectContextRetrievalFailureMessage(projectContext)
      : [shiftBanner, fallback, reconcileBlock].filter(Boolean).join('\n\n');
    const answer = [body, ctxFooter].filter(Boolean).join('\n\n');
    return withCompressionMetadata({ answer, memoryHit: false, llmUsed: false, iterations, confidence: critic.confidence, hits, ownership, scope, topic: topicState, awareness: deriveAwareness({ memoryHit: false, challengeSignal: Boolean(challengeSignal), llmUsed: false, hitCount: hits.length, confidence: critic.confidence }), sourceType: hits.length ? 'data_project' : 'none', reconcile, projectContext }, isCompressed, compressionMetadata, signalMetadata);
  }

  const finalBody = deps.compact
    ? formatFinalCompact({ question, domain, intent, llmAnswer, hits, critic, challengeSignal, iterations, priorWork, ownership, scope })
    : formatFinalAnswer({ question, domain, intent, llmAnswer, hits, critic, challengeSignal, iterations, priorWork, ownership, scope, showEvidence: deps.showEvidence === true });
  const reconcileBlock = reconcile.applies && reconcile.oneLine
    ? (deps.showEvidence ? [reconcile.oneLine, formatReconcileDetail(reconcile)].filter(Boolean).join('\n') : reconcile.oneLine)
    : '';
  const ctxFooter = formatProjectContextFooter(projectContext);
  const answer = [shiftBanner, finalBody, reconcileBlock, ctxFooter].filter(Boolean).join('\n\n');
  if (critic.verdict !== 'discuss_further' && critic.confidence >= 50 && !isLowInformationAnswer(answer) && !hasRawSnippetLeak(answer) && !isUnsafeAbsoluteAbsence(answer, question, hits, priorWork)) {
    await storeKnowledge(memoryDeps, { question, answer, domain, evidence: hits, sources: hits.map((hit) => hit.path), confidence: critic.confidence, trustLabel: critic.verdict, llmModel: usedModel, llmIterations: iterations }).catch(() => undefined);
  }
  return withCompressionMetadata({ answer, memoryHit: false, llmUsed: true, iterations, confidence: critic.confidence, hits, ownership, scope, topic: topicState, awareness: deriveAwareness({ memoryHit: false, challengeSignal: Boolean(challengeSignal), llmUsed: true, hitCount: hits.length, confidence: critic.confidence }), sourceType: hits.length ? 'mixed' : 'llm_general', reconcile, projectContext }, isCompressed, compressionMetadata, signalMetadata);
}

// Helper function to add compression and signal metadata
function withCompressionMetadata(result: OrchestratorResult, isCompressed: boolean, compressionMetadata: { originalSize: number; compressedSize: number; ratio: number } | null, signalMeta?: { tier: SignalTier; handler: SignalDetectionResult['handler']; reason: string }): OrchestratorResult {
  const enriched = { ...result };
  if (isCompressed && compressionMetadata) {
    enriched.compression = {
      isCompressed,
      originalSize: compressionMetadata.originalSize,
      compressedSize: compressionMetadata.compressedSize,
      ratio: compressionMetadata.ratio,
    };
  }
  if (signalMeta) {
    enriched.signal = signalMeta;
  }
  return enriched;
}
