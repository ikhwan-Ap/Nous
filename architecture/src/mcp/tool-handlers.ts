/**
 * R2B.1–R2B.4 — Extracted MCP tool handlers.
 *
 * Batch history:
 *   R2B.1: 8 low-dependency handlers (no LLM/artifact/executor)
 *   R2B.2: Wired into nous-mcp-server.ts via McpHandlerContext
 *   R2B.3: 8 repo tool handlers (repo_status..repo_search)
 *   R2B.4: 9 context/memory/LLM handlers (governance_memory_search..project_brief)
 *
 * Future batch: R2B.5 composer/executor handlers.
 */

import { resolve, join, normalize, isAbsolute } from 'path';
import type { McpHandlerContext, McpToolArgs, McpToolHandler } from './handler-context.js';
import type { SubjectProject } from '../lib/tools/project-context-router.js';
import { projectRoot, isKnownProject } from '../lib/core/domain.js';
import {
  classifyProjectContext,
  projectContextRetrievalFailureMessage,
} from '../lib/tools/project-context-router.js';
import {
  getRegistryIndex,
  lookupRegistry,
  lookupClassification,
  isPathBlockedByClassification,
} from '../lib/search/registry-index.js';
import { looksLikeSecretPath } from '../lib/security/redaction.js';
import { cliGate } from '../lib/tools/action-gate.js';
import { classifyMission } from '../lib/tools/mission-classifier.js';
import { runtimeStateSummary } from '../lib/core/runtime-state.js';
import {
  repoStatus,
  repoDiffStat,
  repoDiffFiles,
  repoDiffHunks,
  repoShowCommit,
  repoRecentCommits,
  repoReadFile,
  repoSearch,
} from '../lib/security/repo-tools.js';
// R2B.4 imports
import { searchSourcesForTopic, searchSources, buildContext, aggregateConfidence } from '../lib/search/search.js';
import { isSmallTalk } from '../lib/conversation/small-talk.js';
import { critique } from '../lib/composer/critic.js';
import { recordLlmMetric } from '../lib/server/llm-metrics.js';
import { storeFeedback, storeKnowledge, classifyDomain, recallMemory, trustTier, memoryStats } from '../lib/conversation/memory.js';
import { buildContextPack, buildContextPackAsync, summarizeContextPack, type ContextPackRole } from '../lib/context/context-pack.js';
import { routeTask } from '../lib/tools/task-router.js';
import { getTaskIndex, summarizeTaskIndex, buildProjectBrief, formatProjectBrief } from '../lib/tools/task-source.js';
import type { LlmRole } from '../lib/core/llm.js';
import { countTokens, trimContextByTokens, trimContextByTokensDetailed } from '../lib/context/tokenizer.js';
import { getCacheStats } from '../lib/context/compression-cache.js';
import { requestContextCompaction } from '../lib/context/context-budget.js';
import {
  buildDispatchContextLock,
  buildInProcessFrozenLock,
  buildAsyncFrozenLock,
  computeContextIntentDigest,
  freezeContextAtDispatch,
  loadContextSnapshot,
  modeConsumesAsyncFreeze,
  pinContextPack,
  type ContextLockInfo,
  type ContextSnapshotScanV1,
  type ContextSnapshotV1,
} from '../lib/context/context-lock.js';
import { scanProjectFiles } from '../lib/search/file-scanner.js';
import { reconcileHighRisk } from '../lib/tools/reconcile.js';
import { detectSignal, isWorkerFirstTier, synthesizeWorkerFirstRefusal } from '../lib/tools/signal-detector.js';
import { getCodeIndex } from '../lib/search/code-index.js';
import { runComposerChain, runParallelComposerChain, evaluateQuality, type QualityEvaluation, type QualityCriteria } from '../lib/composer/composer-chain.js';
import { runExecutorPool, type WorkerPatch } from '../lib/persistence/executor-pool.js';
import { dispatchExecutorJob, getExecutorJobStatus, listExecutorJobs } from '../lib/persistence/executor-dispatch.js';
import { dispatchComposerJob, getComposerJobStatus, listComposerJobs, cancelComposerJob } from '../lib/persistence/composer-dispatch.js';
import {
  mapAgentJobStatus,
  mergeAndSortJobs,
  normalizeAgentJobStatus,
  resolveJobLaneHint,
  type JobKindHint,
} from '../lib/persistence/job-status-facade.js';
import { inspectEvidence } from '../lib/persistence/evidence-inspect.js';
import { ensureProject } from '../lib/persistence/project-ensure.js';
import { mcpGraphifyQuery, mcpGraphifyStatus } from '../lib/integrations/graphify.js';
import {
  memoryRetain,
  memoryCheckpoint,
  memoryRecall,
  memoryStatus,
  memoryForgetPlan,
  memoryForgetApply,
} from '../lib/persistence/memory-hybrid.js';
import { getArtifactDetail } from '../lib/persistence/artifact-query.js';
import { recallDecisionAuthority } from '../lib/lifecycle/decision-invalidation-worker.js';
import { runProjectForensicsScan, type ProjectScanRole } from '../lib/analysis/project-forensics.js';
import { hooks } from '../lib/commands/hooks.js';

import { getPendingNotifications, clearPendingNotifications } from '../lib/events/subscribers/aggregator-queue.js';
import {
  connectBrowser,
  disconnectBrowser,
  browserStatus,
  navigateBrowser,
  clickElement,
  typeIntoElement,
  readPageContent,
  getSessionTargets,
} from '../lib/browser/engine.js';
import {
  getLatestUnconsumedSelection,
  getSelectionById,
  getSelectionsByTask,
  getSelectionsByJob,
} from '../lib/browser/store.js';
import {
  createTask,
  claimTask,
  releaseTask,
  updateTaskStatus,
  heartbeat,
  listTasks,
  getTask,
  reconcileStaleLocks,
} from '../lib/browser-tasks/store.js';
import { appendActivityEvent } from '../lib/browser-tasks/activity.js';

import { aggregateResults } from '../lib/composer/aggregator.js';
import { resolveConflicts, shouldAutoPromoteParallelAggregate } from '../lib/composer/conflict-resolver.js';
import { existsSync, readFileSync } from 'fs';
import type { RoleOutput } from '../lib/persistence/artifact-registry.js';
import { DEFAULTS } from '../lib/core/runtime-config.js';

export function createToolHandlers(ctx: McpHandlerContext): Record<string, McpToolHandler> {

  // ── Repo-tool helpers (extracted from nous-mcp-server.ts) ──

  function projectSlugFromArgs(args: McpToolArgs): string {
    const slug = typeof args.projectSlug === 'string' ? args.projectSlug.trim() : '';
    const projectSlug = slug || ctx.projectSlug;
    if (!/^[a-zA-Z0-9_-]+$/.test(projectSlug)) throw new Error('invalid projectSlug');
    return projectSlug;
  }

  function resolveProjectCwd(projectSlug: string): string {
    if (projectSlug === ctx.projectSlug) return ctx.monorepoRoot;
    // Registered projects only — otherwise any sibling checkout name resolves.
    if (!isKnownProject(projectSlug)) throw new Error(`unknown projectSlug: ${projectSlug}`);
    // Check runtime profile first (supports external paths)
    const profileRoot = projectRoot(projectSlug);
    if (profileRoot && existsSync(profileRoot)) return profileRoot;
    // Fallback: sibling or projects subfolder
    const candidates = [
      resolve(ctx.nousRoot, '..', projectSlug),
      resolve(ctx.nousRoot, 'projects', projectSlug),
    ];
    const found = candidates.find((p) => existsSync(p));
    if (!found) throw new Error(`project root not found for slug: ${projectSlug}`);
    return found;
  }

  function sanitizeRepoPath(raw: string): string {
    const path = raw.trim().replace(/\\/g, '/');
    if (!path) throw new Error('path is required');
    if (isAbsolute(path)) throw new Error('absolute paths are not allowed');
    const normalized = normalize(path).replace(/\\/g, '/');
    if (normalized === '..' || normalized.startsWith('../') || normalized.includes('/../')) {
      throw new Error('path traversal is not allowed');
    }
    return normalized.replace(/^\.\//, '');
  }

  function safeFilesList(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value.map((item) => sanitizeRepoPath(String(item ?? ''))).filter(Boolean).slice(0, 50);
  }

  function registryGatePath(path: string, projectSlug: string): { blocked: boolean; reason?: string; classification?: unknown } {
    // Registry classification fails open for unregistered paths, so deny secret-shaped paths first.
    if (looksLikeSecretPath(path)) return { blocked: true, reason: 'blocked_secret_path' };
    const idx = getRegistryIndex(ctx.nousRoot, projectSlug);
    const classification = lookupClassification(idx, path);
    const allowSensitive = (classification?.authorityLevel ?? 99) <= 2 && classification?.lifecycle === 'active';
    const blocked = isPathBlockedByClassification(classification, { allowSensitive });
    if (blocked) return { blocked: true, reason: 'blocked_by_registry', classification };
    return { blocked: false, classification };
  }

  // ── R2B.4 helpers (extracted from nous-mcp-server.ts) ──

  function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }

  function fallbackRolesFor(role: string): string[] {
    if (role === 'planner') return ['reviewer', 'audit', 'light'];
    if (role === 'architect') return ['planner', 'reviewer', 'light'];
    if (role === 'reviewer') return ['audit', 'light'];
    if (role === 'audit') return ['reviewer', 'light'];
    return ['light'];
  }

  function chunkText(text: string, size: number): string[] {
    // Token-aware chunking: split by paragraphs, merge until token budget exceeded.
    // `size` is treated as max tokens per chunk.
    const paragraphs = text.split(/\n\n+/).filter((p) => p.trim().length > 0);
    const chunks: string[] = [];
    let current: string[] = [];
    let currentTokens = 0;
    for (const para of paragraphs) {
      const tk = countTokens(para);
      if (currentTokens + tk > size && current.length > 0) {
        chunks.push(current.join('\n\n'));
        current = [para];
        currentTokens = tk;
      } else {
        current.push(para);
        currentTokens += tk;
      }
    }
    if (current.length > 0) chunks.push(current.join('\n\n'));
    return chunks.length > 0 ? chunks : [text];
  }

  async function summarizeContextChunks(question: string, context: string, finalRole: string, chunkRole: string, chunkSizeChars: number): Promise<{ context: string; chunks: number; failedChunks: number; chunkRole: string }> {
    const chunkSizeTokens = Math.floor(chunkSizeChars / 4);
    const chunks = chunkText(context, chunkSizeTokens).slice(0, 8);
    const summaries: string[] = [];
    let failedChunks = 0;
    for (const chunk of chunks) {
      try {
        const summary = await ctx.llm.chat(question, chunk, chunkRole as LlmRole);
        if (summary) summaries.push(summary);
        else failedChunks++;
      } catch { failedChunks++; }
    }
    const merged = summaries.join('\n\n');
    if (!merged) return { context: trimContextByTokens(context, Math.floor(chunkSizeChars / 3)), chunks: chunks.length, failedChunks, chunkRole };
    // Second pass: synthesize merged summaries into final role context
    if (summaries.length > 1) {
      try {
        const finalSummary = await ctx.llm.chat(question, merged, finalRole as LlmRole);
        if (finalSummary) return { context: finalSummary, chunks: chunks.length, failedChunks, chunkRole };
      } catch { /* use merged */ }
    }
    return { context: merged, chunks: chunks.length, failedChunks, chunkRole };
  }

  function contextPackOpts() {
    return {
      nousRoot: ctx.nousRoot,
      monorepoRoot: ctx.monorepoRoot,
      nousMappingRoot: join(ctx.nousRoot, '..', 'nous-mapping', 'mapping'),
      projectSlug: ctx.projectSlug,
    };
  }

  // ── Handlers ──

  return {
    // R2B.1 — Classification / gateway
    runtime_state: () => runtimeStateSummary(),

    classify_project_context: (args: McpToolArgs) => {
      const question = String(args.question ?? '').trim();
      if (!question) throw new Error('question is required');
      const manualOverride = args.manualOverride as SubjectProject | undefined;
      return classifyProjectContext({ question, manualOverride: manualOverride ?? null });
    },

    retrieval_failure_message: (args: McpToolArgs) => {
      const question = String(args.question ?? '').trim();
      const manualOverride = args.manualOverride as SubjectProject | undefined;
      const c = classifyProjectContext({ question, manualOverride: manualOverride ?? null });
      return { message: projectContextRetrievalFailureMessage(c), context: c };
    },

    // R2B.1 — Safety / gate
    action_gate: (args: McpToolArgs) => {
      const action = String(args.action ?? '').trim();
      if (!action) throw new Error('action is required');
      return { verdict: cliGate(action), input: action };
    },

    mission_boundary_check: (args: McpToolArgs) => {
      const question = String(args.question ?? '').trim();
      if (!question) throw new Error('question is required');
      return classifyMission(question, { projectSlug: ctx.projectSlug, pmApproved: args.pmApproved === true });
    },

    // R2B.1 — Registry
    registry_lookup: (args: McpToolArgs) => {
      const path = String(args.path ?? '').trim();
      if (!path) throw new Error('path is required');
      const idx = getRegistryIndex(ctx.nousRoot, ctx.projectSlug);
      const entry = lookupRegistry(idx, path);
      const classification = lookupClassification(idx, path);
      const allowSensitive = (classification?.authorityLevel ?? 99) <= 2 && classification?.lifecycle === 'active';
      const blocked = isPathBlockedByClassification(classification, { allowSensitive });
      return { entry, classification, blocked, hardBlocks: idx.hardBlocks };
    },

    // R2B.3 — Repo tools
    repo_status: (args: McpToolArgs) => {
      const slug = projectSlugFromArgs(args);
      const cwd = resolveProjectCwd(slug);
      const status = repoStatus(cwd);
      return { projectSlug: slug, cwd, status: status ?? null };
    },

    repo_diff_stat: (args: McpToolArgs) => {
      const slug = projectSlugFromArgs(args);
      const base = typeof args.base === 'string' ? args.base.trim() : undefined;
      const cwd = resolveProjectCwd(slug);
      const stat = repoDiffStat(cwd, base);
      return { projectSlug: slug, base: base || 'HEAD', stat: stat ?? null };
    },

    repo_diff_files: (args: McpToolArgs) => {
      const slug = projectSlugFromArgs(args);
      const base = typeof args.base === 'string' ? args.base.trim() : undefined;
      const cwd = resolveProjectCwd(slug);
      const files = repoDiffFiles(cwd, base);
      return { projectSlug: slug, base: base || 'HEAD', files: files ?? [] };
    },

    repo_diff_hunks: (args: McpToolArgs) => {
      const slug = projectSlugFromArgs(args);
      const files = safeFilesList(args.files);
      const maxLines = Math.max(1, Math.min(1000, Number(args.maxLines) || 200));
      const cwd = resolveProjectCwd(slug);
      const hunks = repoDiffHunks(cwd, files.length ? files : undefined, maxLines);
      return { projectSlug: slug, files, maxLines, hunks: hunks ?? [] };
    },

    repo_show_commit: (args: McpToolArgs) => {
      const slug = projectSlugFromArgs(args);
      const hash = String(args.hash ?? '').trim();
      if (!hash) throw new Error('hash is required');
      const cwd = resolveProjectCwd(slug);
      const commit = repoShowCommit(cwd, hash);
      return { projectSlug: slug, hash, commit: commit ?? null };
    },

    repo_recent_commits: (args: McpToolArgs) => {
      const slug = projectSlugFromArgs(args);
      const limit = Math.max(1, Math.min(50, Number(args.limit) || 10));
      const cwd = resolveProjectCwd(slug);
      const commits = repoRecentCommits(cwd, limit);
      return { projectSlug: slug, limit, commits: commits ?? [] };
    },

    repo_read_file: (args: McpToolArgs) => {
      const slug = projectSlugFromArgs(args);
      const path = sanitizeRepoPath(String(args.path ?? ''));
      const maxChars = Math.max(1, Math.min(100000, Number(args.maxChars) || 60000));
      const gate = registryGatePath(path, slug);
      if (gate.blocked) {
        return { projectSlug: slug, path, blocked: true, reason: gate.reason, classification: gate.classification, content: null };
      }
      const cwd = resolveProjectCwd(slug);
      const content = repoReadFile(cwd, path);
      if (content && content.length > maxChars) {
        return { projectSlug: slug, path, truncated: true, maxChars, totalChars: content.length, content: content.slice(0, maxChars) + '\n\n[... truncated ...]' };
      }
      return { projectSlug: slug, path, truncated: false, content: content ?? null };
    },

    repo_search: (args: McpToolArgs) => {
      const slug = projectSlugFromArgs(args);
      const query = String(args.query ?? '').trim();
      if (!query) throw new Error('query is required');
      const limit = Math.max(1, Math.min(200, Number(args.limit) || 50));
      const cwd = resolveProjectCwd(slug);
      const results = repoSearch(cwd, query);
      const hits = (results ?? []).slice(0, limit);
      return { projectSlug: slug, query, limit, hits, total: (results ?? []).length };
    },

    // ── R2B.4 — Context / Memory / LLM handlers ──

    governance_memory_search: async (args: McpToolArgs) => {
      const query = String(args.query ?? '').trim();
      if (!query) throw new Error('query is required');
      const limit = Math.max(1, Math.min(20, Number(args.limit ?? 8)));
      /** Default false — memory hybrid turns are continuity only, not evidence/PASS. */
      const includeMemoryTurns = args.includeMemoryTurns === true;
      const sources = searchSourcesForTopic({
        nousRoot: ctx.nousRoot,
        monorepoRoot: ctx.monorepoRoot,
        nousMappingRoot: join(ctx.nousRoot, '..', 'nous-mapping', 'mapping'),
        projectSlug: ctx.projectSlug,
      }, 'project');
      const idx = getRegistryIndex(ctx.nousRoot, ctx.projectSlug);
      const fileHits = searchSources(query, sources, limit * 2, idx);
      const authoritative = fileHits.filter((h) => h.trust !== 'unverified').slice(0, limit);

      // Hybrid: also search DB assistant_knowledge
      let dbHits: Array<{ path: string; trust: string; score: number; snippet: string; source: 'db' }> = [];
      const dbUrl = process.env.NOUS_DATABASE_URL;
      if (dbUrl) {
        try {
          const { searchKnowledge } = await import('../lib/conversation/memory.js');
          const dbResults = await searchKnowledge({ databaseUrl: dbUrl, projectSlug: ctx.projectSlug }, query, Math.min(limit, 10));
          dbHits = dbResults.map((r) => ({
            path: `db:assistant_knowledge:${r.id}`,
            trust: r.trust_label || 'unverified',
            score: Number(r.confidence) / 100,
            snippet: `Q: ${r.question}\nA: ${r.answer?.slice(0, 400) || ''}`,
            source: 'db' as const,
          }));
        } catch { /* non-blocking */ }
      }

      // Optional: memory_records turns (continuity only — never treat as PASS)
      let memoryTurnHits: Array<{ path: string; trust: string; score: number; snippet: string; source: 'memory_turn' }> = [];
      if (includeMemoryTurns) {
        try {
          const recall = await memoryRecall(
            { query, projectSlug: ctx.projectSlug, kind: 'turn', limit: Math.min(limit, 8) },
            {
              nousRoot: ctx.nousRoot,
              defaultProjectSlug: ctx.projectSlug,
              artifactRegistry: ctx.artifactRegistry,
            },
          );
          if (recall.ok) {
            memoryTurnHits = recall.hits.map((h) => ({
              path: `memory_turn:${h.id}`,
              trust: 'continuity',
              score: h.score,
              snippet: `[continuity only — not PASS] ${h.contentPreview}`,
              source: 'memory_turn' as const,
            }));
          }
        } catch { /* non-blocking */ }
      }

      // Merge: file hits first, then DB hits, then optional memory turns
      const allHits = [
        ...authoritative.map((h) => ({ ...h, source: 'file' as const })),
        ...dbHits,
        ...memoryTurnHits,
      ];
      const merged = allHits.slice(0, limit);

      return {
        query,
        confidence: aggregateConfidence(authoritative),
        hits: merged.map((h) => ({ path: h.path, trust: h.trust, score: h.score, snippet: h.snippet.slice(0, 600), source: (h as any).source || 'file' })),
        previewContext: buildContext(authoritative, 4000, { meta: false }),
        dbSearched: Boolean(dbUrl),
        dbHitCount: dbHits.length,
        includeMemoryTurns,
        memoryTurnHitCount: memoryTurnHits.length,
        notes: includeMemoryTurns
          ? ['includeMemoryTurns=true: memory turns are continuity only — not live PASS / current-state proof.']
          : ['includeMemoryTurns=false (default): memory hybrid turns excluded from search.'],
      };
    },

    critique_answer: async (args: McpToolArgs) => {
      const question = String(args.question ?? '').trim();
      const answer = String(args.answer ?? '').trim();
      if (!question || !answer) throw new Error('question and answer are required');
      const iterations = Math.max(0, Math.min(5, Number(args.iterations ?? 1)));
      const sources = searchSourcesForTopic({
        nousRoot: ctx.nousRoot,
        monorepoRoot: ctx.monorepoRoot,
        nousMappingRoot: join(ctx.nousRoot, '..', 'nous-mapping', 'mapping'),
        projectSlug: ctx.projectSlug,
      }, 'project');
      const idx = getRegistryIndex(ctx.nousRoot, ctx.projectSlug);
      const hits = searchSources(question, sources, 10, idx);
      const baseConfidence = aggregateConfidence(hits);
      const report = critique({ question, answer, hits, iterations, baseConfidence });
      await hooks.emit('post_critic', {
        nousRoot: ctx.nousRoot,
        question,
        answer,
        report,
        findings: [...report.notes, ...report.conflicts].map((issue) => ({ issue, severity: report.verdict === 'discuss_further' ? 'high' : 'medium' })),
      });
      return { ...report, baseConfidence, hitCount: hits.length };
    },

    synthesize_with_role: async (args: McpToolArgs) => {
      const question = String(args.question ?? '').trim();
      const role = String(args.role ?? '').trim();
      if (!question || !role) throw new Error('question and role are required');
      if (!ctx.llmRoles.includes(role as any)) throw new Error(`role must be one of ${ctx.llmRoles.join(', ')}`);
      // Worker-first hard-block: HEAVY/CRITICAL/MECHANICAL must use composer/executor — no LLM.
      const synthSignal = detectSignal({
        question,
        inputSize: question.length,
        projectSlug: ctx.projectSlug,
        sessionToken: 'mcp',
      });
      if (isWorkerFirstTier(synthSignal.tier) || synthSignal.avoidDirectLlm) {
        return synthesizeWorkerFirstRefusal(synthSignal);
      }
      if (!ctx.llm.hasConfig()) throw new Error('Nous LLM config (config/nous-llm.json) not loaded');
      if (isSmallTalk(question)) {
        return {
          role,
          model: ctx.llm.modelFor(role as any),
          answer: 'Halo! Saya Nous Assistant. Ada yang bisa saya bantu terkait project?',
          hadEvidence: false,
          llmUsed: false,
          awareness: 'SMALL_TALK',
        };
      }
      const useEvidence = args.useProjectEvidence !== false;
      const providedContext = typeof args.context === 'string' ? args.context.trim() : '';
      let context = '';
      let contextSource = 'none';
      if (providedContext && providedContext.length > 30) {
        context = providedContext;
        contextSource = 'compose_context';
      } else if (useEvidence) {
        const sources = searchSourcesForTopic({
          nousRoot: ctx.nousRoot,
          monorepoRoot: ctx.monorepoRoot,
          nousMappingRoot: join(ctx.nousRoot, '..', 'nous-mapping', 'mapping'),
          projectSlug: ctx.projectSlug,
        }, 'project');
        const idx = getRegistryIndex(ctx.nousRoot, ctx.projectSlug);
        const hits = searchSources(question, sources, 8, idx);
        const budgetChars = role === 'planner' ? 48000 : (role === 'architect' ? 60000 : 24000);
        context = buildContext(hits, budgetChars, { meta: false }) || 'No internal context found.';
        const dbUrl = process.env.NOUS_DATABASE_URL || '';
        if (dbUrl) {
          try {
            const memoryDeps = { databaseUrl: dbUrl, projectSlug: ctx.projectSlug, topic: 'project' as const, minTrustTier: trustTier('promoted') };
            const memoryHit = await recallMemory(memoryDeps, question);
            if (memoryHit) {
              context += '\n\n## Memory Recall\n' + `Topic: ${memoryHit.topic}\nQ: ${memoryHit.question}\nA: ${memoryHit.answer}`;
            }
          } catch { /* silently skip if DB fails */ }
        }
        contextSource = 'internal';
      } else {
        context = 'General software engineering question. No project evidence is loaded.';
      }
      const chunkSize = clampNumber(args.chunkSizeChars, 10000, 4000, 16000);
      const chunkRoleRaw = String(args.chunkRole ?? 'light').trim();
      const chunkRole = ['light', 'reviewer', 'audit'].includes(chunkRoleRaw) ? chunkRoleRaw : 'light';
      const shouldChunk = args.chunked === true || context.length > 16000;
      const originalContextLength = context.length;
      let chunkInfo: { chunks: number; failedChunks: number; chunkRole: string } | null = null;
      const startTime = Date.now();
      if (shouldChunk && context.length > chunkSize) {
        const summarized = await summarizeContextChunks(question, context, role, chunkRole, chunkSize);
        context = summarized.context;
        chunkInfo = { chunks: summarized.chunks, failedChunks: summarized.failedChunks, chunkRole: summarized.chunkRole };
      }
      let usedRole = role;
      let answer = await ctx.llm.chat(question, context, role as any);
      const fallbackTried: string[] = [];
      const fallbackEnabled = args.disableFallback !== true;
      if (!answer && fallbackEnabled) {
        for (const candidate of fallbackRolesFor(role)) {
          fallbackTried.push(candidate);
          const fallbackAnswer = await ctx.llm.chat(question, context, candidate as any);
          if (fallbackAnswer) {
            answer = fallbackAnswer;
            usedRole = candidate;
            break;
          }
        }
      }
      const latencyMs = Date.now() - startTime;
      const model = ctx.llm.modelFor(usedRole as any);
      const chunkingSignal = (() => {
        if (!chunkInfo) return null;
        const originalChars = originalContextLength;
        const chunkCount = chunkInfo.chunks;
        const estimatedTimeSec = chunkCount * 15;
        const cost = chunkCount <= 2 ? 'low' : chunkCount <= 4 ? 'medium' : 'high';
        return {
          active: true,
          chunks: chunkCount,
          originalChars,
          chunkSize,
          estimatedTime: `${estimatedTimeSec}s`,
          cost,
          suggestion: cost === 'high'
            ? 'Context > 100k. Consider narrowing scope.'
            : cost === 'medium'
            ? 'Context > 40k. Chunking active for stability.'
            : 'Chunking active for large context.',
          autoAction: null,
        };
      })();
      const inputTokensEst = Math.round((question.length + context.length) / 4);
      const outputLength = answer?.length || 0;
      const outputTokensEst = Math.round(outputLength / 4);
      const status = answer ? 'ok' : 'error';
      recordLlmMetric({
        role: usedRole,
        model,
        provider: 'nous-composer',
        inputTokensEst,
        outputLength: outputTokensEst,
        latencyMs,
        status: status as any,
        escalationHops: 0,
        at: new Date().toISOString(),
      });
      return {
        role,
        actualRole: usedRole,
        model,
        answer,
        hadEvidence: useEvidence && context.length > 30,
        llmUsed: true,
        contextSource,
        contextLength: context.length,
        originalContextLength,
        chunked: Boolean(chunkInfo),
        chunkInfo,
        chunking: chunkingSignal,
        fallback: { enabled: fallbackEnabled, tried: fallbackTried, used: usedRole !== role ? usedRole : null },
        handoff: {
          needsNextRole: role === 'architect',
          nextRole: role === 'architect' ? 'planner' : undefined,
          requiresPmApproval: false,
        },
        tokens: { inputTokensEst, outputTokensEst, totalTokensEst: inputTokensEst + outputTokensEst },
        latencyMs,
      };
    },

    record_answer_learning: async (args: McpToolArgs) => {
      const question = String(args.question ?? '').trim();
      const answer = String(args.answer ?? '').trim();
      const source = String(args.source ?? 'nous').trim() || 'nous';
      if (!question || !answer) throw new Error('question and answer are required');
      const sources = searchSourcesForTopic({
        nousRoot: ctx.nousRoot,
        monorepoRoot: ctx.monorepoRoot,
        nousMappingRoot: join(ctx.nousRoot, '..', 'nous-mapping', 'mapping'),
        projectSlug: ctx.projectSlug,
      }, 'project');
      const idx = getRegistryIndex(ctx.nousRoot, ctx.projectSlug);
      const hits = searchSources(question, sources, 10, idx);
      const baseConfidence = aggregateConfidence(hits);
      const report = critique({ question, answer, hits, iterations: 0, baseConfidence });
      const deps = { databaseUrl: process.env.NOUS_DATABASE_URL || '', projectSlug: ctx.projectSlug, topic: 'project' as const };
      let stored = false;
      if (report.verdict !== 'discuss_further' && !report.contradictionDetected && report.confidence >= 50) {
        await storeKnowledge(deps, {
          question,
          answer,
          domain: classifyDomain(question),
          evidence: hits,
          sources: hits.map((h) => h.path),
          confidence: report.confidence,
          trustLabel: report.verdict,
          llmModel: source,
          llmIterations: 0,
        });
        stored = Boolean(process.env.NOUS_DATABASE_URL);
      } else {
        await storeFeedback(deps, { question, priorAnswer: answer, feedbackType: 'reject', detail: `record_answer_learning rejected: ${report.verdict}/${report.confidence}` });
      }
      return { stored, source, critique: report, baseConfidence, hitCount: hits.length, memoryConfigured: Boolean(process.env.NOUS_DATABASE_URL) };
    },

    llm_models: () => {
      const roles: Record<string, string> = {};
      for (const r of ctx.llmRoles) roles[r] = ctx.llm.modelFor(r as any);
      const configPath = join(ctx.nousRoot, 'config', 'nous-llm.json');
      let configShape: Record<string, boolean> | null = null;
      try {
        const raw = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>;
        configShape = { providers: Boolean(raw.providers), models: Boolean(raw.models), limits: Boolean(raw.limits) };
      } catch { /* diagnostic only */ }
      return { hasConfig: ctx.llm.hasConfig(), nousRoot: ctx.nousRoot, configPath, configShape, roles };
    },

    compose_context: async (args: McpToolArgs) => {
      const question = String(args.question ?? '').trim();
      if (!question) throw new Error('question is required');
      const role = (typeof args.role === 'string' ? args.role : 'planner') as ContextPackRole;
      await hooks.emit('pre_context', { question, role, nousRoot: ctx.nousRoot, projectSlug: ctx.projectSlug });
      const pack = await buildContextPackAsync({
        ...contextPackOpts(),
        userInput: question,
        role,
      });
      await hooks.emit('compose_context', { question, role, nousRoot: ctx.nousRoot, projectSlug: ctx.projectSlug, pack });
      const route = routeTask({ userInput: question, mission: pack.mission.classification, evidence: pack.evidence.hits, memoryHit: false });
      const signal = detectSignal({
        question,
        inputSize: question.length,
        mission: pack.mission.classification,
        route,
        projectSlug: ctx.projectSlug,
        sessionToken: 'mcp',
      });
      const suggestedModel = route.primaryRole ? ctx.llm.modelFor(route.primaryRole as any) : null;
      const workerFirstNote =
        'Worker-first: pack OK for HEAVY/CRITICAL/MECHANICAL, but incomplete without composer/executor. synthesize_with_role is hard-blocked — escalate to composer_chain / parallel_composer_chain / executor_* (poll job_status).';
      const mediumNote =
        process.env.NOUS_P003_OPEN === 'true'
          ? 'Read-only routing plan. P-003 OPEN — execution allowed with review gate. MEDIUM single Q&A may use synthesize_with_role; escalate multi-file/audit/feature work to composer/executor.'
          : 'Read-only routing plan. Execution stays BLOCKED (P-003). MEDIUM single-perspective: pass `context` to synthesize_with_role. Multi-file review, audits, or “selesaikan fitur” → escalate to composer_chain / parallel_composer_chain / executor_*.';
      return {
        summary: summarizeContextPack(pack),
        mission: pack.mission.classification,
        posture: pack.mission.classification.responsePosture,
        authority: pack.authority,
        scope: pack.mission.scope.mode,
        evidenceCount: pack.evidence.hits.length,
        confidenceBase: pack.evidence.confidenceBase,
        route: {
          complexity: route.complexity,
          primaryRole: route.primaryRole,
          escalateTo: route.escalateTo,
          maxIterations: route.maxIterations,
          verdict: route.verdict,
          reason: route.reason,
        },
        suggestedModel,
        context: pack.context.trimmed?.context ?? '',
        contextSource: 'compose_context',
        contextLength: pack.context.trimmed?.context?.length ?? 0,
        signalTier: signal.tier,
        preferredTools: signal.preferredTools,
        avoidDirectLlm: signal.avoidDirectLlm,
        lane: signal.lane,
        oneLiner: signal.oneLiner,
        note: signal.avoidDirectLlm ? workerFirstNote : mediumNote,
      };
    },

    project_brief: (args: McpToolArgs) => {
      const idx = getTaskIndex({ nousRoot: ctx.nousRoot, monorepoRoot: ctx.monorepoRoot });
      const limit = Math.max(1, Math.min(10, Number(args.limit) || 5));
      const brief = buildProjectBrief(idx, limit);
      const formatted = formatProjectBrief(brief);
      return {
        mode: 'project_brief',
        summary: brief.summary,
        formatted,
        stats: {
          activeCount: brief.activeCount,
          waitingPmCount: brief.waitingPmCount,
          actionableCount: brief.actionableCount,
          blockedCount: brief.blockedCount,
          uncategorizedCount: brief.uncategorizedCount,
        },
        topTasks: brief.topTasks,
        note: 'Nous pre-processed task summary. Nous tinggal presentasi dengan bahasa natural. Jauh lebih hemat dari task_index(mode=full).',
      };
    },

    feedback_rules: async (args: McpToolArgs) => {
      const { getFeedbackStats, listPendingProposals, approveProposal, rejectProposal } = await import('../lib/composer/feedback-loop.js');
      const candidates = await import('../lib/persistence/decision-candidates.js');
      const action = String(args.action || 'stats');
      const proposalId = String(args.proposalId || '').trim();
      const reviewedBy = String(args.reviewedBy || 'PM');
      const projectSlug = String(args.projectSlug || ctx.projectSlug);

      if (action === 'stats') return getFeedbackStats(ctx.nousRoot);
      if (action === 'list') return { proposals: listPendingProposals(ctx.nousRoot), candidates: await candidates.listDecisionCandidates({ projectSlug, status: typeof args.status === 'string' ? args.status : undefined, limit: Number(args.limit) || 50 }).catch((err) => ({ unavailable: true, error: err instanceof Error ? err.message : String(err) })) };

      if (action === 'approve') {
        if (!proposalId) throw new Error('proposalId is required');
        return approveProposal(ctx.nousRoot, proposalId, reviewedBy);
      }

      if (action === 'reject') {
        if (!proposalId) throw new Error('proposalId is required');
        return rejectProposal(ctx.nousRoot, proposalId, reviewedBy);
      }

      if (action === 'detect') {
        const text = String(args.text || '').trim();
        if (!text) throw new Error('text is required');
        return candidates.detectAndSaveDecisionCandidate({ text, projectSlug, sourceKind: args.sourceKind as any, sourceId: args.sourceId as string | undefined, scope: args.scope as any, type: args.type as any });
      }

      if (action === 'detail') {
        if (!proposalId) throw new Error('proposalId is required');
        return { candidate: await candidates.getDecisionCandidate(proposalId) };
      }

      if (action === 'approve_new' || action === 'approve_update' || action === 'approve_supersede' || action === 'defer' || action === 'retire') {
        if (!proposalId) throw new Error('proposalId is required');
        return candidates.updateDecisionCandidateStatus(proposalId, action, reviewedBy);
      }

      if (action === 'edit') {
        if (!proposalId) throw new Error('proposalId is required');
        return candidates.editDecisionCandidate(proposalId, { title: args.title as string | undefined, summary: args.summary as string | undefined, proposedAction: args.proposedAction as string | undefined });
      }

      if (action === 'migrate_legacy') return candidates.migrateLegacyFeedbackCandidates(ctx.nousRoot, projectSlug);

      if (action === 'link_artifact') {
        if (!proposalId) throw new Error('proposalId is required');
        const artifactId = String(args.artifactId || '').trim();
        if (!artifactId) throw new Error('artifactId is required');
        return candidates.linkDecisionCandidateArtifact(proposalId, artifactId, String(args.relation || 'source'));
      }

      throw new Error(`unknown action: ${action}`);
    },

    governance_health_check: async (args: McpToolArgs) => {
      const question = String(args.question ?? 'Nous governance health check').trim();
      const dbUrl = process.env.NOUS_DATABASE_URL || '';
      const cache = getCacheStats();
      const mem = dbUrl ? await memoryStats({ databaseUrl: dbUrl, projectSlug: ctx.projectSlug, topic: 'nous_meta' }, { limit: 5 }) : null;
      const recalled = dbUrl ? await recallMemory({ databaseUrl: dbUrl, projectSlug: ctx.projectSlug, topic: 'nous_meta', allowUnknownFallback: true, minTrustTier: trustTier('llm_general') }, question) : null;
      const pack = buildContextPack({
        ...contextPackOpts(),
        userInput: question,
        role: 'general',
      });
      const sharedContextChars = pack.context.trimmed?.context.length ?? 0;
      return {
        status: 'ok',
        seams: {
          compressionCache: {
            available: true,
            totalEntries: cache.totalEntries,
            totalSaved: cache.totalSaved,
            avgCompression: cache.avgCompression,
          },
          memory: {
            databaseConfigured: Boolean(dbUrl),
            statsAvailable: Boolean(mem),
            totalKnowledge: mem?.totalKnowledge ?? null,
            activeKnowledge: mem?.activeKnowledge ?? null,
            recentCount: mem?.recent.length ?? null,
            recallHit: Boolean(recalled),
            recallTrust: recalled?.trustLabel ?? null,
          },
          parallelContextSharing: {
            ready: sharedContextChars > 0,
            sharedContextChars,
            evidenceHits: pack.evidence.hits.length,
            note: 'parallel_composer_chain prebuilds shared context once for hybrid/project_evidence and passes it to all roles; packet_only stays lean.',
          },
        },
      };
    },

    request_context_compaction: (args: McpToolArgs) => {
      const reason = String(args.reason ?? '').trim();
      if (!reason) throw new Error('reason is required');
      const targetRatio = typeof args.targetRatio === 'number' ? args.targetRatio : undefined;
      const preserve = Array.isArray(args.preserve) ? args.preserve.filter((s: unknown) => typeof s === 'string') as string[] : [];
      const activeContext = [
        `reason=${reason}`,
        `targetRatio=${targetRatio ?? 'default'}`,
        `preserve=${preserve.join(', ')}`,
        `project=${ctx.projectSlug}`,
        `runtime=mcp`,
      ].join('\n');
      const result = requestContextCompaction(activeContext, { reason, targetRatio, preserve });
      const contextTruncated = result.contextTruncated === true;
      const degraded = result.degraded === true || contextTruncated;
      return {
        requested: true,
        reason,
        targetRatio,
        preserve,
        status: result.compacted ? 'compacted' : 'accepted',
        result,
        contextTruncated,
        degraded,
        note: result.compacted
          ? 'MCP-local context payload compacted (contextTruncated/degraded). Host agent must apply returned text and must NOT treat as complete evidence.'
          : 'Compaction request accepted. Current MCP-local payload already within budget; host agent/runtime may still compact outer conversation context.',
      };
    },

    // ── R2B.5a — Mid-tier handlers (detect_signal, reconcile_high_risk, task_index, quiet_decision_lookup, code_index_summary, registry_overview) ──

    detect_signal: async (args: McpToolArgs) => {
      const question = String(args.question ?? '').trim();
      if (!question) throw new Error('question is required');
      const mission = classifyMission(question, { projectSlug: ctx.projectSlug });
      const route = routeTask({ userInput: question, mission, evidence: [], memoryHit: false });
      const result = detectSignal({ question, inputSize: question.length, mission, route, projectSlug: ctx.projectSlug, sessionToken: 'mcp' });
      try {
        const { recordSignalDetection } = await import('../lib/analysis/audit-trail.js');
        const dbUrl = process.env.NOUS_DATABASE_URL || '';
        if (dbUrl) await recordSignalDetection({ databaseUrl: dbUrl, projectSlug: ctx.projectSlug, sessionToken: 'mcp' }, result, question);
      } catch { /* audit non-blocking */ }
      return result;
    },

    reconcile_high_risk: (args: McpToolArgs) => {
      const question = String(args.question ?? '').trim();
      if (!question) throw new Error('question is required');
      const hits = Array.isArray(args.evidenceHits) ? args.evidenceHits as any[] : [];
      let normalizedHits = hits.map((h) => ({
        path: String(h?.path ?? ''),
        trust: String(h?.trust ?? 'reference') as any,
        score: Number(h?.score ?? 0),
        size: Number(h?.size ?? 0),
        snippet: String(h?.snippet ?? ''),
      })).filter((h) => h.path);
      if (!normalizedHits.length) {
        const sources = searchSourcesForTopic({
          nousRoot: ctx.nousRoot,
          monorepoRoot: ctx.monorepoRoot,
          nousMappingRoot: join(ctx.nousRoot, '..', 'nous-mapping', 'mapping'),
          projectSlug: ctx.projectSlug,
        }, 'project');
        const idx = getRegistryIndex(ctx.nousRoot, ctx.projectSlug);
        normalizedHits = searchSources(question, sources, 12, idx);
      }
      return reconcileHighRisk({ question, hits: normalizedHits, monorepoRoot: ctx.monorepoRoot, nousRoot: ctx.nousRoot, projectSlug: ctx.projectSlug });
    },

    task_index: (args: McpToolArgs) => {
      const idx = getTaskIndex({ nousRoot: ctx.nousRoot, monorepoRoot: ctx.monorepoRoot });
      const summary = summarizeTaskIndex(idx);
      const mode = (typeof args.mode === 'string' ? args.mode : 'active').toLowerCase();
      const layer = (typeof args.layer === 'string' ? args.layer : 'all').toLowerCase();
      const statusFilter = typeof args.status === 'string' ? args.status : '';
      const q = typeof args.q === 'string' ? args.q.trim().toLowerCase() : '';
      const limit = Math.max(1, Math.min(100, Number(args.limit) || 20));
      const summaryBlock = {
        nous: summary.nous,
        project: summary.project,
        projectActiveCount: summary.projectActive.length,
        projectDanglingCount: summary.projectDangling.length,
        nousActiveCount: idx.nous.filter((r) => r.status === 'in_progress' || r.status === 'planned').length,
        duplicatesCount: idx.duplicates.length,
      };
      if (mode === 'summary') {
        return { mode: 'summary', summary: summaryBlock, hint: 'Pakai mode=active untuk lihat task aktif, mode=full untuk semua. Tambah q="kata" untuk filter.' };
      }
      const passQ = (r: { id: string; title: string; rawStatus: string }) => !q || r.id.toLowerCase().includes(q) || r.title.toLowerCase().includes(q) || r.rawStatus.toLowerCase().includes(q);
      const passStatus = (r: { status: string }) => !statusFilter || r.status === statusFilter;
      const slim = (r: any) => ({ id: r.id, title: r.title, status: r.status, rawStatus: r.rawStatus, owner: r.owner, layer: r.layer, recommended: r.recommended });
      if (mode === 'full') {
        const perLayerLimit = Math.max(1, Math.floor(limit / 2));
        const nousList = (layer === 'project' ? [] : idx.nous).filter(passStatus).filter(passQ).slice(0, perLayerLimit).map(slim);
        const projectList = (layer === 'nous' ? [] : idx.project).filter(passStatus).filter(passQ).slice(0, perLayerLimit).map(slim);
        return { mode: 'full', summary: summaryBlock, nous: nousList, project: projectList, duplicates: idx.duplicates, filters: { status: statusFilter || null, layer, q: q || null, limit }, truncated: { nous: idx.nous.length > nousList.length, project: idx.project.length > projectList.length } };
      }
      const perLayerLimit = Math.max(1, Math.floor(limit / 2));
      const nousActive = (layer === 'project' ? [] : idx.nous).filter((r) => r.status === 'in_progress' || r.status === 'planned').filter(passQ).slice(0, perLayerLimit).map(slim);
      const projectActive = (layer === 'nous' ? [] : summary.projectActive).filter(passQ).slice(0, perLayerLimit).map(slim);
      return { mode: 'active', summary: summaryBlock, nousActive, projectActive, hint: q ? null : 'Hasil disaring ke task aktif (in_progress + planned). Pakai mode=full untuk semua, atau q="kata" untuk filter.' };
    },

    quiet_decision_lookup: async (args: McpToolArgs) => {
      const question = String(args.question ?? '').trim();
      if (!question) throw new Error('question is required');
      const decisionId = question.match(/\bDEC-\d{3}\b/i)?.[0]?.toUpperCase();
      if (decisionId) {
        const authority = await (ctx.recallDecisionAuthority ?? recallDecisionAuthority)({
          projectId: ctx.projectSlug,
          decisionId,
        });
        if (authority.ok) {
          const current = authority.activeAuthority;
          return {
            match: {
              id: current.decisionId,
              requestedId: authority.requested.decisionId,
              source: 'decision_authority_store',
              status: current.state,
              isActive: authority.isActive,
              rationale: current.rationale,
              text: authority.isActive
                ? `${current.decisionId} — active. ${current.rationale}`
                : `${authority.requested.decisionId} was superseded by ${current.decisionId}. Current rationale: ${current.rationale}`,
              predecessorChain: authority.predecessorChain,
              supersedingDecision: authority.supersedingDecision,
            },
          };
        }
        return {
          match: null,
          error: authority.error,
          currentAuthorityVerified: false,
        };
      }
      return { match: null };
    },

    code_index_summary: () => {
      const code = getCodeIndex(ctx.monorepoRoot);
      const byKind: Record<string, number> = {};
      for (const [k, v] of code.byKind) byKind[k] = v.size;
      const byDomain: Record<string, number> = {};
      for (const [k, v] of code.byDomain) byDomain[k] = v.size;
      return {
        fileCount: code.fileCount,
        symbolCount: code.symbols.length,
        byKind,
        byDomain,
        roleSlugs: [...(code.byKind.get('role_slug') ?? [])].sort(),
        scopeRoles: [...(code.byKind.get('scope_role') ?? [])].sort(),
      };
    },

    registry_overview: () => {
      const idx = getRegistryIndex(ctx.nousRoot, ctx.projectSlug);
      const counts: Record<string, number> = { allow_default: 0, allow_task_specific: 0, block_default: 0, context_only: 0 };
      const sens: Record<string, number> = { restricted: 0, sensitive_topic: 0, internal: 0 };
      for (const cls of idx.byPathClass.values()) {
        if (cls.level && counts[cls.level] !== undefined) counts[cls.level] += 1;
        if (cls.sensitivity && sens[cls.sensitivity] !== undefined) sens[cls.sensitivity] += 1;
      }
      return {
        domains: idx.domains,
        levelCounts: counts,
        sensitivityCounts: sens,
        sensitivityCategories: idx.sensitivityCategories,
        hardBlocks: idx.hardBlocks,
        totalPathsClassified: idx.byPathClass.size,
      };
    },

    // ── R2B.5b — Composer / Executor handlers ──

    composer_chain: async (args: McpToolArgs) => {
      const question = String(args.question ?? '').trim();
      if (!question) throw new Error('question is required');
      const role = (typeof args.role === 'string' ? args.role : 'planner') as ContextPackRole;
      const caseId = typeof args.caseId === 'string' ? args.caseId.trim() : undefined;
      const dbUrl = process.env.NOUS_DATABASE_URL || '';
      const projectSlug = projectSlugFromArgs(args);
      const result = await runComposerChain({
        llm: ctx.llm,
        artifactRegistry: ctx.artifactRegistry,
        nousRoot: ctx.nousRoot,
        monorepoRoot: resolveProjectCwd(projectSlug),
        projectSlug,
        databaseUrl: dbUrl,
      }, {
        question,
        role,
        caseId,
        targets: Array.isArray(args.targets) ? args.targets.map(String) : undefined,
        includePaths: Array.isArray(args.includePaths) ? args.includePaths.map(String) : undefined,
        patterns: Array.isArray(args.patterns) ? args.patterns.map(String) : undefined,
        includeExtensions: Array.isArray(args.includeExtensions) ? args.includeExtensions.map(String) : undefined,
        excludePaths: Array.isArray(args.excludePaths) ? args.excludePaths.map(String) : undefined,
        maxFileChars: typeof args.maxFileChars === 'number' ? args.maxFileChars : undefined,
        evidenceWorkers: args.evidenceWorkers === true,
        evidenceWorkerTools: Array.isArray(args.evidenceWorkerTools) ? args.evidenceWorkerTools.map(String).filter((t): t is 'opencode' | 'claude-code' => ['opencode', 'claude-code'].includes(t)) : undefined,
        evidenceWorkerCount: typeof args.evidenceWorkerCount === 'number' ? args.evidenceWorkerCount : undefined,
        evidenceWorkerTimeoutMs: typeof args.evidenceWorkerTimeoutMs === 'number' ? args.evidenceWorkerTimeoutMs : undefined,
      });
      return {
        caseId: result.caseId,
        role: result.role,
        status: result.status,
        output: result.output ? { summary: result.output.summary.slice(0, 600), evidenceCount: result.output.evidenceLinks.length } : null,
        suggestedNext: result.suggestedNext,
        reasoning: result.reasoning,
        evidenceGaps: result.evidenceGaps,
        canGoToExecution: result.canGoToExecution && !result.contextTruncated,
        requiresPmApproval: result.requiresPmApproval || Boolean(result.contextTruncated),
        pmNote: result.contextTruncated
          ? `Context truncated/degraded. Do not trust as clean PASS. ${result.pmNote}`
          : result.pmNote,
        contextTruncated: result.contextTruncated === true,
        degraded: result.degraded === true || result.contextTruncated === true,
        clippedPaths: result.clippedPaths || [],
        contextCompleteness: result.contextCompleteness ? {
          complete: result.contextCompleteness.complete && !result.contextTruncated,
          requestedFiles: result.contextCompleteness.requestedFiles,
          fullFiles: result.contextCompleteness.fullFiles,
          summarizedFiles: result.contextCompleteness.summarizedFiles,
          truncatedFiles: result.contextCompleteness.truncatedFiles,
          omittedFiles: result.contextCompleteness.omittedFiles,
        } : undefined,
        nextAction: result.contextTruncated
          ? 'Context truncated. Re-run with smaller targets or higher maxFileChars after PM approve. Do not promote as clean PASS.'
          : result.suggestedNext.length
            ? 'PM decide: ' + result.suggestedNext.map(r => 'composer_chain(role=' + r + ', caseId=' + result.caseId + ')').join(' | ')
            : 'No further role needed. promote_to_evidence(caseId) if ready.',
      };
    },

    pm_approve_next_role: async (args: McpToolArgs) => {
      const caseId = String(args.caseId ?? '').trim();
      if (!caseId) throw new Error('caseId is required');
      const beforeManifest = ctx.artifactRegistry.getCase(caseId);
      ctx.artifactRegistry.approveNextRole(caseId);
      const manifest = ctx.artifactRegistry.getCase(caseId);
      try {
        const dbUrl = process.env.NOUS_DATABASE_URL || '';
        if (dbUrl && beforeManifest) {
          const { recordPmOverrideEvent } = await import('../lib/analysis/audit-trail.js');
          await recordPmOverrideEvent({ databaseUrl: dbUrl, projectSlug: ctx.projectSlug, sessionToken: 'mcp' }, {
            question: beforeManifest.question,
            caseId,
            originalStatus: beforeManifest.status,
            currentRole: String(beforeManifest.currentRole ?? ''),
            overridePhrase: String(args.overridePhrase ?? 'pm_approve_next_role'),
            source: 'mcp.pm_approve_next_role',
            effect: 'advance_composer_role_only_no_execution_unlock',
          });
        }
      } catch { /* audit non-blocking */ }
      return {
        caseId,
        status: manifest?.status || 'unknown',
        approved: true,
        overrideRecorded: Boolean(beforeManifest),
        executionUnlocked: false,
        note: 'PM approved. Lanjutkan composer_chain dari role berikutnya. Override tidak membuka executor.',
      };
    },

    promote_to_evidence: async (args: McpToolArgs) => {
      const caseId = String(args.caseId ?? '').trim();
      if (!caseId) throw new Error('caseId is required');
      const dbUrl = process.env.NOUS_DATABASE_URL || '';
      const memoryDeps = dbUrl ? { databaseUrl: dbUrl, projectSlug: ctx.projectSlug } : undefined;
      const result = await ctx.artifactRegistry.promoteToEvidence(caseId, memoryDeps);
      if (!result) throw new Error('Promotion failed. Case must be complete.');
      return {
        caseId,
        evidencePath: result.evidencePath,
        nousV2Injected: result.nousV2Injected,
        promoted: true,
        memory: { inserted: result.inserted, superseded: result.superseded },
        manifest: { status: result.manifest.status, promotedAt: result.manifest.promotedAt, artifactCount: result.manifest.artifacts.length },
        note: result.nousV2Injected
          ? 'Evidence disimpan ke Nous v2 memory. RecallMemory dan compose_context akan membaca di sesi berikutnya.'
          : 'Evidence disalin ke project evidence registry. Nous v2 memory tidak bisa di-inject (databaseUrl missing).',
      };
    },

    evidence_inspect: async (args: McpToolArgs) => {
      const caseId = typeof args.caseId === 'string' ? args.caseId.trim() : undefined;
      const path = typeof args.path === 'string' ? args.path.trim() : undefined;
      const artifactId = typeof args.artifactId === 'string' ? args.artifactId.trim() : undefined;
      const projectSlug = typeof args.projectSlug === 'string' ? args.projectSlug.trim() : undefined;
      const claimClass =
        args.claimClass === 'historical' || args.claimClass === 'planning'
          ? args.claimClass
          : 'current_state';
      return inspectEvidence(
        { caseId, path, artifactId, projectSlug, claimClass },
        {
          nousRoot: ctx.nousRoot,
          artifactRegistry: ctx.artifactRegistry,
          lookupArtifact: async (id) => {
            try {
              return await getArtifactDetail(id);
            } catch {
              return null;
            }
          },
        },
      );
    },

    graphify_status: async (args: McpToolArgs) => {
      const projectSlug =
        typeof args.projectSlug === 'string' && args.projectSlug.trim()
          ? args.projectSlug.trim()
          : ctx.projectSlug;
      return mcpGraphifyStatus(ctx.nousRoot, projectSlug);
    },

    graphify_query: async (args: McpToolArgs) => {
      const projectSlug =
        typeof args.projectSlug === 'string' && args.projectSlug.trim()
          ? args.projectSlug.trim()
          : ctx.projectSlug;
      const path = typeof args.path === 'string' ? args.path : undefined;
      const prefix = typeof args.prefix === 'string' ? args.prefix : undefined;
      const folder = typeof args.folder === 'string' ? args.folder : undefined;
      const keyword = typeof args.keyword === 'string' ? args.keyword : undefined;
      const limit = typeof args.limit === 'number' ? args.limit : undefined;
      return mcpGraphifyQuery(ctx.nousRoot, { projectSlug, path, prefix, folder, keyword, limit });
    },

    project_ensure: async (args: McpToolArgs) => {
      const slug = typeof args.slug === 'string' ? args.slug : '';
      const displayName = typeof args.displayName === 'string' ? args.displayName : undefined;
      const sourceRoot = typeof args.sourceRoot === 'string' ? args.sourceRoot : undefined;
      const manualOverride = typeof args.manualOverride === 'string' ? args.manualOverride : undefined;
      return ensureProject(
        { slug, displayName, sourceRoot, manualOverride },
        { nousRoot: ctx.nousRoot },
      );
    },

    memory_retain: async (args: McpToolArgs) => {
      const content = typeof args.content === 'string' ? args.content : '';
      const projectSlug = typeof args.projectSlug === 'string' ? args.projectSlug : undefined;
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : undefined;
      const recordClass =
        args.recordClass === 'briefing' ||
        args.recordClass === 'decision' ||
        args.recordClass === 'continuity' ||
        args.recordClass === 'unknown'
          ? args.recordClass
          : undefined;
      const title = typeof args.title === 'string' ? args.title : undefined;
      const metadata =
        args.metadata && typeof args.metadata === 'object' && !Array.isArray(args.metadata)
          ? (args.metadata as Record<string, unknown>)
          : undefined;
      return memoryRetain(
        { content, projectSlug, sessionId, recordClass, title, metadata },
        { nousRoot: ctx.nousRoot, defaultProjectSlug: ctx.projectSlug, artifactRegistry: ctx.artifactRegistry },
      );
    },

    memory_checkpoint: async (args: McpToolArgs) => {
      const content = typeof args.content === 'string' ? args.content : '';
      const projectSlug = typeof args.projectSlug === 'string' ? args.projectSlug : undefined;
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : undefined;
      const path = typeof args.path === 'string' ? args.path : undefined;
      const evidencePath = typeof args.evidencePath === 'string' ? args.evidencePath : undefined;
      const caseId = typeof args.caseId === 'string' ? args.caseId : undefined;
      const artifactId = typeof args.artifactId === 'string' ? args.artifactId : undefined;
      const recordClass =
        args.recordClass === 'briefing' ||
        args.recordClass === 'decision' ||
        args.recordClass === 'continuity' ||
        args.recordClass === 'unknown'
          ? args.recordClass
          : undefined;
      const title = typeof args.title === 'string' ? args.title : undefined;
      const metadata =
        args.metadata && typeof args.metadata === 'object' && !Array.isArray(args.metadata)
          ? (args.metadata as Record<string, unknown>)
          : undefined;
      return memoryCheckpoint(
        { content, projectSlug, sessionId, path, evidencePath, caseId, artifactId, recordClass, title, metadata },
        {
          nousRoot: ctx.nousRoot,
          defaultProjectSlug: ctx.projectSlug,
          artifactRegistry: ctx.artifactRegistry,
          lookupArtifact: async (id) => {
            try {
              return await getArtifactDetail(id);
            } catch {
              return null;
            }
          },
        },
      );
    },

    memory_recall: async (args: McpToolArgs) => {
      const query = typeof args.query === 'string' ? args.query : undefined;
      const projectSlug = typeof args.projectSlug === 'string' ? args.projectSlug : undefined;
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : undefined;
      const kind =
        args.kind === 'turn' || args.kind === 'checkpoint' || args.kind === 'any' ? args.kind : undefined;
      const limit = typeof args.limit === 'number' ? args.limit : undefined;
      const includeForgotten = args.includeForgotten === true;
      const includeSupersededDecisionAuthority = args.includeSupersededDecisionAuthority === true;
      return memoryRecall(
        { query, projectSlug, sessionId, kind, limit, includeForgotten, includeSupersededDecisionAuthority },
        { nousRoot: ctx.nousRoot, defaultProjectSlug: ctx.projectSlug, artifactRegistry: ctx.artifactRegistry },
      );
    },

    memory_status: async (args: McpToolArgs) => {
      const projectSlug = typeof args.projectSlug === 'string' ? args.projectSlug : undefined;
      const lastN = typeof args.lastN === 'number' ? args.lastN : undefined;
      return memoryStatus(
        { projectSlug, lastN },
        { nousRoot: ctx.nousRoot, defaultProjectSlug: ctx.projectSlug, artifactRegistry: ctx.artifactRegistry },
      );
    },

    memory_forget_plan: async (args: McpToolArgs) => {
      const projectSlug = typeof args.projectSlug === 'string' ? args.projectSlug : undefined;
      const recordIds = Array.isArray(args.recordIds)
        ? args.recordIds.filter((v): v is string => typeof v === 'string')
        : undefined;
      const olderThanDays = typeof args.olderThanDays === 'number' ? args.olderThanDays : undefined;
      const kind =
        args.kind === 'turn' || args.kind === 'checkpoint' || args.kind === 'any' ? args.kind : undefined;
      return memoryForgetPlan(
        { projectSlug, recordIds, olderThanDays, kind },
        { nousRoot: ctx.nousRoot, defaultProjectSlug: ctx.projectSlug, artifactRegistry: ctx.artifactRegistry },
      );
    },

    memory_forget_apply: async (args: McpToolArgs) => {
      const projectSlug = typeof args.projectSlug === 'string' ? args.projectSlug : undefined;
      const recordIds = Array.isArray(args.recordIds)
        ? args.recordIds.filter((v): v is string => typeof v === 'string')
        : undefined;
      const olderThanDays = typeof args.olderThanDays === 'number' ? args.olderThanDays : undefined;
      const kind =
        args.kind === 'turn' || args.kind === 'checkpoint' || args.kind === 'any' ? args.kind : undefined;
      return memoryForgetApply(
        { projectSlug, recordIds, olderThanDays, kind },
        { nousRoot: ctx.nousRoot, defaultProjectSlug: ctx.projectSlug, artifactRegistry: ctx.artifactRegistry },
      );
    },

    executor_pool: (args: McpToolArgs) => {
      const patchesRaw = Array.isArray(args.patches) ? args.patches : [];
      const patches: WorkerPatch[] = patchesRaw.slice(0, 10).map((p: any) => ({
        path: String(p?.path ?? ''),
        oldString: String(p?.oldString ?? ''),
        newString: String(p?.newString ?? ''),
      })).filter((p: WorkerPatch) => p.path && p.oldString);
      const allowedFiles = safeFilesList(args.allowedFiles);
      const task = typeof args.task === 'string' ? args.task.trim().slice(0, 4000) : '';
      const pmApproved = args.pmApproved === true;
      const approvalScope = String(args.approvalScope ?? '').slice(0, 200);
      const safeExec = args.safeExecutor === true;
      const commands = Array.isArray(args.commands) ? args.commands.filter((v: any) => typeof v === 'string').slice(0, 5) as string[] : [];
      const workerTools = Array.isArray(args.workerTools) ? args.workerTools.filter((v: any) => v === 'opencode' || v === 'claude-code').slice(0, 2) as any : undefined;
      const slug = typeof args.projectSlug === 'string' && args.projectSlug.trim()
        ? args.projectSlug.trim().slice(0, 80)
        : ctx.projectSlug;
      const targetRepoRoot = resolveProjectCwd(slug);
      return runExecutorPool({
        task,
        patches,
        allowedFiles,
        pmApproved,
        approvalScope,
        safeExecutor: safeExec,
        commands,
        repoRoot: targetRepoRoot,
        nousRoot: ctx.nousRoot,
        projectSlug: slug,
        externalWorkers: args.externalWorkers === true,
        workerCount: typeof args.workerCount === 'number' ? args.workerCount : undefined,
        workerTools,
      });
    },


    // ── R2B.5d — async executor dispatch/status/list ──

    executor_dispatch: async (args: McpToolArgs) => {
      const patchesRaw = Array.isArray(args.patches) ? args.patches : [];
      const patches: WorkerPatch[] = patchesRaw.slice(0, 10).map((p: any) => ({
        path: String(p?.path ?? ''),
        oldString: String(p?.oldString ?? ''),
        newString: String(p?.newString ?? ''),
      })).filter((p: WorkerPatch) => p.path && p.oldString);
      const allowedFiles = safeFilesList(args.allowedFiles);
      const task = typeof args.task === 'string' ? args.task.trim().slice(0, 4000) : '';
      const pmApproved = args.pmApproved === true;
      const approvalScope = String(args.approvalScope ?? '').slice(0, 200);
      const safeExec = args.safeExecutor === true;
      const commands = Array.isArray(args.commands) ? args.commands.filter((v: any) => typeof v === 'string').slice(0, 5) as string[] : [];
      const workerTools = Array.isArray(args.workerTools) ? args.workerTools.filter((v: any) => v === 'opencode' || v === 'claude-code').slice(0, 2) : undefined;
      const slug = typeof args.projectSlug === 'string' && args.projectSlug.trim()
        ? args.projectSlug.trim().slice(0, 80)
        : ctx.projectSlug;
      const targetRepoRoot = resolveProjectCwd(slug);
      if (!pmApproved) return { error: 'pmApproved must be true for executor_dispatch.' };
      if (!approvalScope.trim()) return { error: 'approvalScope is required.' };
      if (!allowedFiles.length) return { error: 'allowedFiles is required (max 50).' };
      return dispatchExecutorJob({
        task,
        patches,
        allowedFiles,
        pmApproved,
        approvalScope,
        safeExecutor: safeExec,
        commands,
        repoRoot: targetRepoRoot,
        nousRoot: ctx.nousRoot,
        projectSlug: slug,
        externalWorkers: args.externalWorkers === true,
        workerCount: typeof args.workerCount === 'number' ? args.workerCount : undefined,
        workerTools,
      });
    },

    executor_status: async (args: McpToolArgs) => {
      const jobId = String(args.jobId ?? '').trim();
      if (!jobId) throw new Error('jobId is required');
      return getExecutorJobStatus(jobId, ctx.nousRoot);
    },

    executor_list: async (args: McpToolArgs) => {
      const limit = Math.max(1, Math.min(100, Number(args.limit) || 20));
      return listExecutorJobs(ctx.nousRoot, limit);
    },

    parallel_composer_status: async (args: McpToolArgs) => {
      const jobId = String(args.jobId ?? '').trim();
      if (jobId) return await getComposerJobStatus(ctx.nousRoot, jobId, { verbose: args.verbose === true });
      const limit = Math.max(1, Math.min(100, Number(args.limit) || 20));
      return { jobs: await listComposerJobs(ctx.nousRoot, limit) };
    },

    cancel_composer_job: async (args: McpToolArgs) => {
      const jobId = String(args.jobId ?? '').trim();
      if (!jobId) throw new Error('jobId is required');
      return cancelComposerJob(ctx.nousRoot, jobId);
    },

    job_status: async (args: McpToolArgs) => {
      const jobId = String(args.jobId ?? '').trim();
      const kind = (typeof args.kind === 'string' ? args.kind : 'auto') as JobKindHint;
      const action = typeof args.action === 'string' ? args.action : 'status';
      const mode = typeof args.mode === 'string' ? args.mode : (jobId ? 'status' : 'list');
      const limit = Math.max(1, Math.min(100, Number(args.limit) || 20));
      const verbose = args.verbose === true;
      const includeNotifications = args.includeNotifications === true;

      const withNotifications = <T extends Record<string, unknown>>(payload: T): T & { notifications?: unknown } => {
        if (!includeNotifications) return payload;
        // Do not clear by default — status polls should not drain the queue.
        const pending = getPendingNotifications({
          limit: 100,
          clear: false,
        });
        return { ...payload, notifications: pending.notifications };
      };

      if (action === 'cancel') {
        if (!jobId) throw new Error('jobId is required for cancel');
        const laneHint = resolveJobLaneHint(jobId, kind);
        if (kind === 'executor' || laneHint === 'executor') {
          return withNotifications({
            ok: false,
            errorCode: 'cancel_unsupported' as const,
            status: 'failed' as const,
            message: 'executor cancel not supported yet',
            terminal: true,
            stopPolling: true,
            percent: null,
            phase: null,
            pollIntervalMs: 5000,
            lane: 'executor' as const,
            jobId,
            task: null,
          });
        }
        const cancelled = cancelComposerJob(ctx.nousRoot, jobId);
        const status = mapAgentJobStatus(cancelled.status);
        const terminal = status === 'succeeded' || status === 'failed' || status === 'cancelled' || status === 'not_found';
        const errorCode =
          status === 'not_found'
            ? ('not_found' as const)
            : cancelled.ok === false
              ? ('already_terminal' as const)
              : undefined;
        return withNotifications({
          ok: cancelled.ok,
          ...(errorCode ? { errorCode } : {}),
          status,
          // not_found must never look like success (matches normalizeAgentJobStatus).
          percent: terminal && status !== 'not_found' ? 100 : null,
          phase: null,
          message: cancelled.message,
          terminal,
          stopPolling: terminal,
          pollIntervalMs: 5000,
          lane: 'composer' as const,
          jobId,
          task: null,
        });
      }

      if (mode === 'list' || !jobId) {
        const [composerJobs, executorJobs] = await Promise.all([
          listComposerJobs(ctx.nousRoot, limit),
          Promise.resolve(listExecutorJobs(ctx.nousRoot, limit)),
        ]);
        const jobs = mergeAndSortJobs(composerJobs, executorJobs, limit);
        return withNotifications({ jobs, mode: 'list' as const, limit });
      }

      const laneHint = resolveJobLaneHint(jobId, kind);
      if (laneHint === 'executor') {
        return withNotifications(normalizeAgentJobStatus(getExecutorJobStatus(jobId, ctx.nousRoot), 'executor'));
      }
      if (laneHint === 'composer') {
        return withNotifications(normalizeAgentJobStatus(
          await getComposerJobStatus(ctx.nousRoot, jobId, { verbose }),
          'composer',
        ));
      }

      // auto: composer first, then executor if missing
      const composer = await getComposerJobStatus(ctx.nousRoot, jobId, { verbose });
      if (composer.status !== 'missing') {
        return withNotifications(normalizeAgentJobStatus(composer, 'composer'));
      }
      return withNotifications(normalizeAgentJobStatus(getExecutorJobStatus(jobId, ctx.nousRoot), 'executor'));
    },

    // ── R2B.5c — parallel_composer_chain ──
    parallel_composer_chain: async (args: McpToolArgs) => {

      const question = String(args.question ?? '').trim();
      if (!question) throw new Error('question is required');
      const pmApproved = args.pmApproved === true;
      const projectSlug = projectSlugFromArgs(args);
      const requestedMode = typeof args.mode === 'string' ? args.mode : 'team_review';
      if (requestedMode === 'batch_audit' && !pmApproved) {
        throw new Error('batch_audit requires pmApproved=true and explicit includePaths/patterns/roles; expensive PM-gated rare mode.');
      }
      const asyncComposer = args.async === true || args.dispatch === true;
      const targetCountForDispatch = Array.isArray(args.targets) ? args.targets.length : (Array.isArray(args.includePaths) ? args.includePaths.length : 0);
      const roleCountForDispatch = Array.isArray(args.roles) && args.roles.length
        ? args.roles.length
        : (requestedMode === 'team_review' || requestedMode === 'file_review' ? 3 : 5);
      const estimatedRoleCalls = targetCountForDispatch * roleCountForDispatch;
      const heavyReviewMode = ['team_review', 'execution', 'file_review', 'batch_audit'].includes(requestedMode);
      const autoDispatch = args.__composerJobSync !== true && heavyReviewMode && estimatedRoleCalls > 10;
      if ((asyncComposer || autoDispatch) && heavyReviewMode) {
        // Create caseId before dispatch for bidirectional lineage
        const dispatchCaseId = ctx.artifactRegistry.createCase(question, projectSlug);
        const intentDigest = computeContextIntentDigest({
          question,
          mode: requestedMode,
          projectSlug,
          targets: args.targets,
          includePaths: args.includePaths,
          patterns: args.patterns,
          roles: args.roles,
          evidenceMode: args.evidenceMode,
          maxContextChars: args.maxContextChars,
        });
        // F-LLM-07: freeze pack(+scan) snapshot at dispatch — runner must load it.
        // Consumable: team_review / execution / file_review / batch_audit.
        const consumableFreeze = modeConsumesAsyncFreeze(requestedMode);
        let contextLock: ContextLockInfo = buildDispatchContextLock(intentDigest);
        let freezeSnapshotPath: string | undefined;
        let freezeContextTruncated: boolean | undefined;
        if (consumableFreeze) {
          try {
            // file_review defaults packet_only for swarm; still freeze target file scans for pin.
            // batch_audit / team_review / execution default project_evidence unless packet_only.
            const evidenceModeFreeze = (args.evidenceMode === 'packet_only' || args.evidenceMode === 'hybrid' || args.evidenceMode === 'project_evidence')
              ? args.evidenceMode
              : (requestedMode === 'file_review' ? 'packet_only' : 'project_evidence');
            const maxContextCharsFreeze = typeof args.maxContextChars === 'number'
              ? Math.max(1_000, Math.min(60_000, Math.floor(args.maxContextChars)))
              : (evidenceModeFreeze === 'packet_only' ? 8_000 : 24_000);
            let freezeText = '';
            let freezeTruncated = false;
            if (evidenceModeFreeze === 'packet_only') {
              freezeText = ['## Case Packet', question.trim()].join('\n');
            } else {
              const sharedPack = buildContextPack({
                ...contextPackOpts(),
                projectSlug,
                monorepoRoot: resolveProjectCwd(projectSlug),
                userInput: question,
                role: 'general',
              });
              const trimmedShared = trimContextByTokensDetailed(
                sharedPack.context.trimmed?.context || '',
                Math.floor(maxContextCharsFreeze / 3),
              );
              freezeText = trimmedShared.text;
              freezeTruncated = trimmedShared.truncated;
            }
            const targetsFreeze = Array.isArray(args.targets) ? args.targets.map(String) : undefined;
            const includePathsFreeze = Array.isArray(args.includePaths) ? args.includePaths.map(String) : undefined;
            const patternsFreeze = Array.isArray(args.patterns) ? args.patterns.map(String) : undefined;
            const hasScan = Boolean(
              (targetsFreeze && targetsFreeze.length)
              || (includePathsFreeze && includePathsFreeze.length)
              || (patternsFreeze && patternsFreeze.length),
            );
            let freezeScan: ContextSnapshotScanV1 | undefined;
            // Always scan when targets/paths present — including packet_only file_review —
            // so per-file / per-batch runners can slice frozen blocks without live re-scan.
            if (hasScan) {
              const cumulativeBudgetChars = Math.max(6000, Math.floor(maxContextCharsFreeze * 0.7));
              const maxFilesFreeze = requestedMode === 'batch_audit'
                ? Math.max(1, (typeof args.batchSize === 'number' ? args.batchSize : 12) * (typeof args.maxBatches === 'number' ? args.maxBatches : 8))
                : undefined;
              const scanResult = scanProjectFiles(resolveProjectCwd(projectSlug), {
                targets: targetsFreeze,
                includePaths: includePathsFreeze,
                patterns: patternsFreeze,
                includeExtensions: Array.isArray(args.includeExtensions) ? args.includeExtensions.map(String) : undefined,
                excludePaths: Array.isArray(args.excludePaths) ? args.excludePaths.map(String) : undefined,
                maxFileChars: typeof args.maxFileChars === 'number' ? args.maxFileChars : (requestedMode === 'file_review' ? 6000 : cumulativeBudgetChars),
                maxFiles: maxFilesFreeze,
                cumulativeBudgetChars,
                question,
              });
              const coverage = scanResult.completeness;
              if (!coverage.complete) freezeTruncated = true;
              const coverageBlock = `## Evidence Coverage\n${coverage.requestedFiles} requested; ${coverage.fullFiles} full; ${coverage.summarizedFiles} summarized; ${coverage.truncatedFiles} truncated; ${coverage.omittedFiles} omitted`;
              freezeText = scanResult.files.length === 0
                ? `${freezeText}\n\n${coverageBlock}`
                : `${freezeText}\n\n${coverageBlock}\n\n## Scanned Files Evidence\n\n${scanResult.evidence}`;
              freezeScan = {
                files: scanResult.files,
                evidence: scanResult.evidence,
                completeness: {
                  complete: coverage.complete,
                  requestedFiles: coverage.requestedFiles,
                  fullFiles: coverage.fullFiles,
                  summarizedFiles: coverage.summarizedFiles,
                  truncatedFiles: coverage.truncatedFiles,
                  omittedFiles: coverage.omittedFiles,
                },
                fileBlocks: scanResult.fileBlocks,
              };
            }
            const frozen = freezeContextAtDispatch({
              nousRoot: ctx.nousRoot,
              projectSlug,
              caseId: dispatchCaseId,
              intentDigest,
              context: freezeText,
              contextTruncated: freezeTruncated,
              evidenceMode: evidenceModeFreeze,
              mode: requestedMode,
              question,
              scan: freezeScan,
            });
            contextLock = frozen.contextLock;
            if (frozen.ok) {
              freezeSnapshotPath = frozen.snapshotPath;
              freezeContextTruncated = freezeTruncated || undefined;
            }
          } catch (freezeErr) {
            const msg = freezeErr instanceof Error ? freezeErr.message : String(freezeErr);
            contextLock = buildDispatchContextLock(intentDigest, `Async context freeze failed: ${msg}. Job will rebuild at start (frozen=false).`);
          }
        } else {
          contextLock = buildDispatchContextLock(
            intentDigest,
            `Mode ${requestedMode} async dispatch does not consume a shared pack snapshot (architectural). Intent digest recorded only. frozen=false.`,
          );
        }
        const dispatchResult = dispatchComposerJob({
          nousRoot: ctx.nousRoot,
          projectSlug,
          mode: requestedMode,
          question,
          caseId: dispatchCaseId,
          run: () => Promise.resolve(createToolHandlers(ctx).parallel_composer_chain({
            ...args,
            async: false,
            dispatch: false,
            __composerJobSync: true,
            allowMcpHeavy: true,
            caseId: dispatchCaseId,
            ...(freezeSnapshotPath ? { __frozenContextSnapshotPath: freezeSnapshotPath } : {}),
          })) as Promise<unknown>,
        });
        // Link jobId back to case manifest
        ctx.artifactRegistry.linkJobId?.(dispatchCaseId, dispatchResult.jobId);
        return {
          ...dispatchResult,
          caseId: dispatchCaseId,
          autoDispatched: autoDispatch,
          dispatchReason: autoDispatch ? `estimatedRoleCalls=${estimatedRoleCalls} exceeds sync threshold 10` : 'explicit async/dispatch requested',
          estimatedRoleCalls,
          contextLock,
          ...(freezeContextTruncated ? { contextTruncated: true, degraded: true } : {}),
        };
      }

      // Redirect to v2 HTTP server unless pmApproved or allowMcpHeavy
      if (!pmApproved && args.allowMcpHeavy !== true) {
        const bind = process.env.NOUS_V2_BIND && process.env.NOUS_V2_BIND !== '0.0.0.0' ? process.env.NOUS_V2_BIND : '127.0.0.1';
        const port = process.env.NOUS_V2_PORT || DEFAULTS.V2_PORT;
        const endpoint = `http://${bind}:${port}/api/advisor/run`;
        const rolesRedirect = Array.isArray(args.roles) && args.roles.length > 0
          ? args.roles.map((r: unknown) => String(r)).filter(Boolean)
          : ((typeof args.mode === 'string' ? args.mode : 'team_review') === 'team_review'
            ? ['reviewer', 'audit', 'qa']
            : ['architect', 'planner', 'reviewer', 'audit']);
        const body = {
          input: question,
          mode: requestedMode,
          roles: rolesRedirect,
          parallel: true,
          source: `mcp-${projectSlugFromArgs(args)}`,
          projectSlug: projectSlugFromArgs(args),
          timeoutMs: args.timeoutMs ?? 30000,
          pmApproved,
          applyPatches: args.applyPatches === true,
          safeExecutor: args.safeExecutor === true,
          allowedFiles: safeFilesList(args.allowedFiles),
          approvalScope: typeof args.approvalScope === 'string' ? args.approvalScope.slice(0, 200) : undefined,
          strictWorkerJson: args.strictWorkerJson === true,
          autoLoop: args.autoLoop === true,
          maxLoops: clampNumber(args.maxLoops, 1, 0, 3),
          externalWorkers: args.externalWorkers === true,
          targets: Array.isArray(args.targets) ? args.targets.map(String) : undefined,
          includePaths: Array.isArray(args.includePaths) ? args.includePaths.map(String) : undefined,
          patterns: Array.isArray(args.patterns) ? args.patterns.map(String) : undefined,
          includeExtensions: Array.isArray(args.includeExtensions) ? args.includeExtensions.map(String) : undefined,
          excludePaths: Array.isArray(args.excludePaths) ? args.excludePaths.map(String) : undefined,
          maxFileChars: typeof args.maxFileChars === 'number' ? args.maxFileChars : undefined,
        };
        const fetchTimeoutMs = clampNumber(args.timeoutMs, 60_000, 5_000, 180_000);
        const ctrl = new AbortController();
        const fetchTimer = setTimeout(() => ctrl.abort(), fetchTimeoutMs);
        let response: Response;
        try {
          response = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(process.env.NOUS_V2_API_TOKEN ? { Authorization: `Bearer ${process.env.NOUS_V2_API_TOKEN}` } : {}),
            },
            body: JSON.stringify(body),
            signal: ctrl.signal,
          });
        } catch (fetchErr) {
          clearTimeout(fetchTimer);
          const isTimeout = fetchErr instanceof Error && fetchErr.name === 'AbortError';
          const msg = isTimeout
            ? `parallel_composer_chain redirect timed out after ${fetchTimeoutMs}ms — v2 server at ${endpoint} unreachable or slow. Start v2 server: npm run nous:v2:server, or pass allowMcpHeavy: true to run in-process.`
            : `parallel_composer_chain redirect failed: ${fetchErr instanceof Error ? fetchErr.message : 'unknown error'}. Start v2 server or pass allowMcpHeavy: true.`;
          throw new Error(msg);
        }
        clearTimeout(fetchTimer);
        if (!response.ok) {
          const errorText = await response.text().catch(() => 'Unknown error');
          throw new Error(`parallel_composer_chain redirect failed (${response.status}): ${errorText.slice(0, 500)}`);
        }
        return response.json();
      }

      if (requestedMode === 'batch_audit') {
        const targets = Array.isArray(args.targets) ? args.targets.map(String).filter(Boolean) : [];
        const includePaths = Array.isArray(args.includePaths) ? args.includePaths.map(String).filter(Boolean) : [];
        const patterns = Array.isArray(args.patterns) ? args.patterns.map(String).filter(Boolean) : [];
        const roles = Array.isArray(args.roles) ? args.roles.map(String).filter((r): r is ProjectScanRole => ['architect', 'planner', 'qa', 'reviewer', 'audit'].includes(r)) : [];
        const explicitFileScope = targets.length > 0 && targets.every((p) => /\.\w+$/.test(p) && !p.includes('*'));
        if (!targets.length && !includePaths.length) throw new Error('batch_audit requires targets or includePaths; use ["."] only for intentional full-project scan.');
        if (!patterns.length && !explicitFileScope) throw new Error('batch_audit requires patterns for broad scans; explicit file targets may omit patterns.');
        if (!roles.length) throw new Error('batch_audit requires roles.');
        const projectSlug = projectSlugFromArgs(args);
        const snapshotPathArg = typeof args.__frozenContextSnapshotPath === 'string'
          ? args.__frozenContextSnapshotPath.trim()
          : '';
        let frozenSnap: ContextSnapshotV1 | null = null;
        let freezeLoadFailed = false;
        if (snapshotPathArg) {
          frozenSnap = loadContextSnapshot(snapshotPathArg);
          if (!frozenSnap) freezeLoadFailed = true;
        }
        const usedFrozen = Boolean(frozenSnap?.scan?.fileBlocks?.length);
        const intentDigest = computeContextIntentDigest({
          question,
          mode: 'batch_audit',
          projectSlug,
          targets: args.targets,
          includePaths: args.includePaths,
          patterns: args.patterns,
          roles,
          evidenceMode: args.evidenceMode,
          maxContextChars: args.maxContextChars,
        });
        const result = await runProjectForensicsScan({
          question,
          projectSlug,
          nousRoot: ctx.nousRoot,
          monorepoRoot: resolveProjectCwd(projectSlug),
          llm: ctx.llm,
          targets,
          includePaths,
          excludePaths: Array.isArray(args.excludePaths) ? args.excludePaths.map(String) : undefined,
          patterns,
          includeExtensions: Array.isArray(args.includeExtensions) ? args.includeExtensions.map(String) : undefined,
          roles,
          judgeMode: ['heuristic', 'llm', 'both'].includes(String(args.judgeMode)) ? String(args.judgeMode) as 'heuristic' | 'llm' | 'both' : 'both',
          batchSize: typeof args.batchSize === 'number' ? args.batchSize : undefined,
          maxBatches: typeof args.maxBatches === 'number' ? args.maxBatches : undefined,
          maxFileChars: typeof args.maxFileChars === 'number' ? args.maxFileChars : undefined,
          maxContextChars: typeof args.maxContextChars === 'number' ? args.maxContextChars : undefined,
          timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
          prepareExecutorPack: args.prepareExecutorPack === true || args.executor === true,
          judgeConsolidation: args.judgeConsolidation === true || args.judge === true,
          frozenContext: usedFrozen,
          frozenScan: usedFrozen && frozenSnap?.scan ? frozenSnap.scan : undefined,
        });
        const liveAppended = result.liveEvidenceAppended === true;
        const contextTruncated = result.finalJudge.contextTruncated === true
          || result.finalJudge.degraded === true
          || liveAppended
          || freezeLoadFailed
          || (frozenSnap?.contextTruncated === true);
        const contextLock: ContextLockInfo = usedFrozen && frozenSnap && snapshotPathArg
          ? buildAsyncFrozenLock({
            intentDigest,
            digest: frozenSnap.digest,
            snapshotPath: snapshotPathArg,
            contextTruncated: frozenSnap.contextTruncated === true || contextTruncated,
            liveEvidenceAppended: liveAppended,
          })
          : freezeLoadFailed
            ? buildDispatchContextLock(
              intentDigest,
              `Frozen snapshot was required but failed to load (${snapshotPathArg}). Rebuilt live — treat as degraded, not frozen.`,
            )
            : buildDispatchContextLock(
              intentDigest,
              snapshotPathArg
                ? 'Frozen snapshot loaded but lacked structured scan.fileBlocks; batch_audit rebuilt live (frozen=false).'
                : undefined,
            );
        const requestedCommands = Array.isArray(args.commands) ? args.commands.map(String).filter(Boolean).slice(0, 5) : [];
        const requestedAllowedFiles = safeFilesList(args.allowedFiles);
        const packAllowedFiles = Array.from(new Set((result.executorTaskPack?.tasks || []).flatMap(t => t.files))).slice(0, 50);
        const effectiveAllowedFiles = requestedAllowedFiles.length ? requestedAllowedFiles : packAllowedFiles;
        const shouldRunExecutor = args.executor === true || args.applyPatches === true || (args.safeExecutor === true && requestedCommands.length > 0);
        const batchExecutorReady = result.finalJudge.verdict === 'pass'
          && result.finalJudge.degraded !== true
          && !liveAppended
          && !contextTruncated
          && effectiveAllowedFiles.length > 0;
        const batchExecutorResult = shouldRunExecutor && !batchExecutorReady
          ? { status: 'skipped', reason: `judge_not_ready:${result.finalJudge.verdict}`, patchesApplied: 0 }
          : shouldRunExecutor ? await runExecutorPool({
            task: `parallel_composer_chain batch_audit executor follow-up: ${question}`,
            patches: [],
            allowedFiles: effectiveAllowedFiles,
            pmApproved,
            approvalScope: typeof args.approvalScope === 'string' ? args.approvalScope.slice(0, 200) : 'parallel_composer_chain batch_audit executor follow-up',
            safeExecutor: args.safeExecutor === true || requestedCommands.length > 0,
            externalWorkers: false,
            workerCount: 1,
            workerTools: ['opencode'],
            projectSlug,
            repoRoot: resolveProjectCwd(projectSlug),
            nousRoot: ctx.nousRoot,
            commands: requestedCommands,
          }) : undefined;
        return {
          mode: 'batch_audit',
          pmGated: true,
          expensive: true,
          projectSlug: result.projectSlug,
          scope: result.scope,
          roles: result.roles,
          filesMatched: result.filesMatched,
          batches: result.batches.length,
          severityCounts: result.severityCounts,
          finalJudge: result.finalJudge,
          contextLock,
          contextTruncated,
          degraded: result.finalJudge.degraded === true || contextTruncated || liveAppended,
          liveEvidenceAppended: liveAppended,
          artifactPath: result.artifactPath,
          fullArtifactPath: result.artifactPath,
          findings: result.findings.slice(0, 100),
          pipelineNotes: result.pipelineNotes.slice(0, 100),
          normalizedReport: result.normalizedReport,
          consolidatedReport: result.consolidatedReport,
          consolidationJudge: result.consolidationJudge,
          patchPlan: result.patchPlan,
          executorTaskPack: result.executorTaskPack,
          executorResult: batchExecutorResult,
          note: batchExecutorResult
            ? 'One-gate batch_audit completed and executor_pool follow-up ran.'
            : (result.finalJudge.degraded || liveAppended
              ? 'Batch audit degraded (truncated/capacity/liveEvidenceAppended). Do not treat finalJudge.verdict as clean PASS; re-run with smaller batches or higher maxFileChars.'
              : (result.executorTaskPack ? 'Executor pack prepared; pass executor=true + allowedFiles + approvalScope to run executor_pool from this gate.' : 'Read-only batch audit complete. Prepare executor pack only with PM approval.')),
        };
      }

      // file_review mode: per-file swarm (internally calls runTaskSwarm)
      if (requestedMode === 'file_review') {
        const targets = Array.isArray(args.targets) ? args.targets.map(String).filter(Boolean) : [];
        if (!targets.length) throw new Error('file_review requires targets array (file paths to review).');
        const roles: Array<'reviewer' | 'audit' | 'qa'> = Array.isArray(args.roles)
          ? args.roles.map(String).filter((r): r is 'reviewer' | 'audit' | 'qa' => ['reviewer', 'audit', 'qa'].includes(r))
          : ['reviewer', 'audit', 'qa'];
        const { runTaskSwarm } = await import('../lib/tools/task-swarm.js');
        const projectSlug = projectSlugFromArgs(args);
        const snapshotPathArg = typeof args.__frozenContextSnapshotPath === 'string'
          ? args.__frozenContextSnapshotPath.trim()
          : '';
        let frozenSnap: ContextSnapshotV1 | null = null;
        let freezeLoadFailed = false;
        if (snapshotPathArg) {
          frozenSnap = loadContextSnapshot(snapshotPathArg);
          if (!frozenSnap) freezeLoadFailed = true;
        }
        const usedFrozen = Boolean(frozenSnap?.scan?.fileBlocks?.length);
        const intentDigest = computeContextIntentDigest({
          question,
          mode: 'file_review',
          projectSlug,
          targets: args.targets,
          includePaths: args.includePaths,
          patterns: args.patterns,
          roles,
          evidenceMode: args.evidenceMode,
          maxContextChars: args.maxContextChars,
        });
        // Extract project pack portion from frozen context (before scanned evidence section).
        let frozenProjectContext: string | undefined;
        if (usedFrozen && frozenSnap && args.evidenceMode === 'project_evidence') {
          const marker = '\n\n## Scanned Files Evidence\n\n';
          const idx = frozenSnap.context.indexOf(marker);
          frozenProjectContext = idx >= 0 ? frozenSnap.context.slice(0, idx).trim() : frozenSnap.context;
        }
        const result = await runTaskSwarm({
          nousRoot: ctx.nousRoot,
          monorepoRoot: resolveProjectCwd(projectSlug),
          projectSlug,
          llm: ctx.llm,
        }, {
          question,
          targets,
          roles,
          concurrencyWindow: typeof args.concurrencyWindow === 'number' ? args.concurrencyWindow : undefined,
          timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : 30000,
          staggerMs: typeof args.staggerMs === 'number' ? args.staggerMs : (roles.length > 1 ? 2000 : 0),
          maxFileChars: typeof args.maxFileChars === 'number' ? args.maxFileChars : 6000,
          maxContextChars: typeof args.maxContextChars === 'number' ? args.maxContextChars : 16000,
          evidenceMode: args.evidenceMode === 'project_evidence' ? 'project_evidence' : 'packet_only',
          judgeMode: ['heuristic', 'llm', 'hybrid', 'both'].includes(String(args.judgeMode))
            ? String(args.judgeMode) as 'heuristic' | 'llm' | 'hybrid' | 'both'
            : 'heuristic',
          judge: args.judge !== false,
          persistAggregate: args.persistAggregate !== false,
          autoWireExecutor: args.autoWireExecutor === true,
          allowedFiles: safeFilesList(args.allowedFiles),
          frozenContext: usedFrozen,
          frozenProjectContext,
          frozenScan: usedFrozen && frozenSnap?.scan ? frozenSnap.scan : undefined,
        });
        const liveAppended = result.liveEvidenceAppended === true;
        const contextTruncated = result.contextTruncated === true
          || result.degraded === true
          || liveAppended
          || freezeLoadFailed
          || (frozenSnap?.contextTruncated === true);
        const contextLock: ContextLockInfo = usedFrozen && frozenSnap && snapshotPathArg
          ? buildAsyncFrozenLock({
            intentDigest,
            digest: frozenSnap.digest,
            snapshotPath: snapshotPathArg,
            contextTruncated: frozenSnap.contextTruncated === true || contextTruncated,
            liveEvidenceAppended: liveAppended,
          })
          : freezeLoadFailed
            ? buildDispatchContextLock(
              intentDigest,
              `Frozen snapshot was required but failed to load (${snapshotPathArg}). Rebuilt live — treat as degraded, not frozen.`,
            )
            : buildDispatchContextLock(
              intentDigest,
              snapshotPathArg
                ? 'Frozen snapshot loaded but lacked structured scan.fileBlocks; file_review rebuilt live (frozen=false).'
                : undefined,
            );
        const requestedCommands = Array.isArray(args.commands) ? args.commands.map(String).filter(Boolean).slice(0, 5) : [];
        const requestedAllowedFiles = safeFilesList(args.allowedFiles);
        const effectiveAllowedFiles = requestedAllowedFiles.length ? requestedAllowedFiles : result.aggregate.allowedFiles.slice(0, 50);
        const shouldRunExecutor = args.executor === true || args.applyPatches === true || (args.safeExecutor === true && requestedCommands.length > 0);
        const fileReviewExecutorReady = result.aggregate.executorReady
          && result.tasks.length > 0
          && result.tasks.every(t => t.judge.verdict === 'pass')
          && result.tasks.every(t => !t.judge.skipped && !t.judge.degraded)
          && result.tasks.every(t => t.roles.every(r => r.findings.length === 0))
          && !liveAppended
          && !contextTruncated;
        const fileReviewExecutorResult = shouldRunExecutor && !fileReviewExecutorReady
          ? { status: 'skipped', reason: 'judge_not_ready', patchesApplied: 0 }
          : shouldRunExecutor ? await runExecutorPool({
            task: `parallel_composer_chain file_review executor follow-up: ${question}`,
            patches: [],
            allowedFiles: effectiveAllowedFiles,
            pmApproved,
            approvalScope: typeof args.approvalScope === 'string' ? args.approvalScope.slice(0, 200) : 'parallel_composer_chain file_review executor follow-up',
            safeExecutor: args.safeExecutor === true || requestedCommands.length > 0,
            externalWorkers: false,
            workerCount: 1,
            workerTools: ['opencode'],
            projectSlug,
            repoRoot: resolveProjectCwd(projectSlug),
            nousRoot: ctx.nousRoot,
            commands: requestedCommands,
          }) : undefined;
        const fileReviewAggregate = { ...result.aggregate, executorReady: fileReviewExecutorReady };
        return {
          mode: 'file_review',
          question: result.question,
          totalTasks: result.tasks.length,
          totalElapsedMs: result.totalElapsedMs,
          summary: result.summary,
          aggregate: fileReviewAggregate,
          scheduler: result.scheduler,
          contextLock,
          contextTruncated,
          degraded: result.degraded === true || contextTruncated || liveAppended,
          liveEvidenceAppended: liveAppended,
          artifactPath: result.artifactPath,
          fullArtifactPath: result.artifactPath,
          persistence: result.persistence,
          tasks: result.tasks.map(t => ({
            target: t.target,
            verdict: t.judge.verdict,
            confidence: t.judge.confidence,
            synthesis: t.judge.synthesis,
            conflicts: t.judge.conflicts,
            blockers: t.judge.blockers,
            allowedFiles: t.judge.allowedFiles,
            judgeMode: t.judge.judgeMode,
            judgeEngine: t.judge.mode,
            judgeSkipped: t.judge.skipped,
            judgeDegraded: t.judge.degraded,
            judgeFallbackUsed: t.judge.fallbackUsed,
            roleCount: t.roles.length,
            findings: t.roles.flatMap(r => r.findings.map(f => ({ ...f, role: r.role, target: t.target }))).slice(0, 50),
            roles: t.roles.map(r => ({
              role: r.role,
              status: r.status,
              modelSlot: r.modelSlot,
              actualModel: r.actualModel || r.model,
              attemptedModels: r.attemptedModels,
              fallbackUsed: r.fallbackUsed,
              parseError: r.parseError,
              summary: r.summary,
              findings: r.findings,
              coverage: r.coverage,
            })),
          })),
          executorReady: fileReviewAggregate.executorReady,
          executorPack: fileReviewAggregate.executorReady ? {
            allowedFiles: fileReviewAggregate.allowedFiles,
            tasks: result.tasks.map(t => ({ target: t.target, verdict: t.judge.verdict, blockers: t.judge.blockers })),
          } : undefined,
          executorResult: fileReviewExecutorResult,
          note: fileReviewExecutorResult
            ? 'One-gate file_review completed and executor_pool follow-up ran.'
            : (fileReviewAggregate.executorReady ? 'Aggregate clean. Pass executor=true + commands/allowedFiles to run executor_pool from this gate.' : 'Some tasks need review. Check tasks array for details.'),
        };
      }

      const mode = requestedMode as 'team_review' | 'execution';
      const evidenceModeRaw = String(args.evidenceMode ?? 'packet_only');
      const evidenceMode = ['packet_only', 'project_evidence', 'hybrid'].includes(evidenceModeRaw)
        ? evidenceModeRaw as 'packet_only' | 'project_evidence' | 'hybrid'
        : 'packet_only';
      // Default 25s per-role; honor explicit caller timeout up to 180s for slow model pools.
      const timeoutMs = clampNumber(args.timeoutMs, 25_000, 5_000, 180_000);
      const maxRetries = clampNumber(args.maxRetries, 0, 0, 1);
      const enableFallback = args.enableFallback !== false;
      const maxContextChars = clampNumber(args.maxContextChars, evidenceMode === 'packet_only' ? 8_000 : 24_000, 1_000, 60_000);

      const composerRoles = new Set<ContextPackRole>(['architect', 'planner', 'reviewer', 'audit', 'qa', 'executor', 'compressor', 'general']);
      let roles: ContextPackRole[];
      if (Array.isArray(args.roles) && args.roles.length > 0) {
        roles = args.roles.map((r: unknown) => String(r)).filter((r): r is ContextPackRole => composerRoles.has(r as ContextPackRole));
      } else {
        roles = mode === 'team_review'
          ? ['reviewer', 'audit', 'qa']
          : ['architect', 'planner', 'reviewer', 'audit'];
      }
      if (!roles.length) roles = ['reviewer', 'audit', 'qa'];
      // F-LLM-06: multi-role default stagger 2000ms; explicit 0 still allowed.
      const staggerMs = typeof args.staggerMs === 'number'
        ? clampNumber(args.staggerMs, 0, 0, 5_000)
        : (roles.length > 1 ? 2000 : 0);

      // Read parallel model mapping from config
      const configPath = join(ctx.nousRoot, 'config', 'nous-llm.json');
      let parallelConfig: Record<string, string[]> = {};
      try {
        if (existsSync(configPath)) {
          const configJson = JSON.parse(readFileSync(configPath, 'utf8'));
          if (configJson.parallel && configJson.parallel.roles) {
            parallelConfig = configJson.parallel.roles;
          }
        }
      } catch { /* fallback */ }

      const modelMapping: Record<string, string> = {};
      const modelFallbacks: Record<string, string[]> = {};
      const usedModels = new Set<string>();
      const usedProviders = new Set<string>();
      const providerKey = (model: string) => {
        if (model.startsWith('vps/kiro-vps')) return 'vps/kiro-vps';
        if (model.startsWith('vps/vps-')) return 'vps/vps';
        return model.split('/')[0] || model;
      };
      for (let i = 0; i < roles.length; i++) {
        const role = roles[i];
        const roleModels = parallelConfig[role] || [];
        const availableModels = roleModels.filter((candidate) => !usedModels.has(candidate));
        let picked = availableModels.find((candidate) => !usedProviders.has(providerKey(candidate)))
          || availableModels[0]
          || roleModels.find((candidate) => !usedProviders.has(providerKey(candidate)))
          || roleModels[i % roleModels.length]
          || 'Op/deepseek-v4-flash';
        usedModels.add(picked);
        usedProviders.add(providerKey(picked));
        modelMapping[role] = picked;
        const fallbackCandidates = roleModels.filter((candidate) => candidate !== picked);
        const pickedProvider = providerKey(picked);
        const diverseFallback = fallbackCandidates.find((candidate) => providerKey(candidate) !== pickedProvider);
        const remainingFallback = fallbackCandidates.find((candidate) => candidate !== diverseFallback);
        modelFallbacks[role] = [diverseFallback, remainingFallback].filter((candidate): candidate is string => Boolean(candidate));
      }

      const dbUrl = process.env.NOUS_DATABASE_URL || '';
      const caseId = typeof args.caseId === 'string' && args.caseId.trim()
        ? args.caseId.trim()
        : ctx.artifactRegistry.createCase(question, ctx.projectSlug);
      const intentDigest = computeContextIntentDigest({
        question,
        mode,
        projectSlug,
        targets: args.targets,
        includePaths: args.includePaths,
        patterns: args.patterns,
        roles,
        evidenceMode,
        maxContextChars,
      });

      let sharedContext: string | undefined;
      let sharedContextTrimmed = false;
      let packDigest: string | undefined;
      let usedFrozenSnapshot = false;
      let frozenSnapshotPath: string | undefined;
      let freezeLoadFailed = false;
      const snapshotPathArg = typeof args.__frozenContextSnapshotPath === 'string'
        ? args.__frozenContextSnapshotPath.trim()
        : '';
      if (snapshotPathArg) {
        const snap = loadContextSnapshot(snapshotPathArg);
        if (snap) {
          const pinned = pinContextPack(caseId, snap.context);
          sharedContext = pinned.context;
          packDigest = pinned.digest;
          sharedContextTrimmed = snap.contextTruncated === true;
          usedFrozenSnapshot = true;
          frozenSnapshotPath = snapshotPathArg;
        } else {
          freezeLoadFailed = true;
        }
      }
      if (!usedFrozenSnapshot) {
        if (evidenceMode !== 'packet_only') {
          try {
            const sharedPack = buildContextPack({
              ...contextPackOpts(),
              userInput: question,
              role: 'general',
            });
            const trimmedShared = trimContextByTokensDetailed(
              sharedPack.context.trimmed?.context || '',
              Math.floor(maxContextChars / 3),
            );
            const pinned = pinContextPack(caseId, trimmedShared.text);
            sharedContext = pinned.context;
            packDigest = pinned.digest;
            sharedContextTrimmed = trimmedShared.truncated || freezeLoadFailed;
          } catch { /* fall back to per-role context */ }
        } else {
          // Packet-only: pin the question packet so roles cannot diverge mid-run.
          const packet = ['## Case Packet', question.trim()].join('\n');
          const pinned = pinContextPack(caseId, packet);
          sharedContext = pinned.context;
          packDigest = pinned.digest;
          if (freezeLoadFailed) sharedContextTrimmed = true;
        }
      }

      const chainStartMs = Date.now();
      const maxAttemptsPerRole = enableFallback ? 1 + Math.max(0, ...Object.values(modelFallbacks).map(models => models.length)) : 1;
      const globalTimeoutMs = Math.min(180_000, (timeoutMs * maxAttemptsPerRole) + (staggerMs * Math.max(0, roles.length - 1)) + 10_000);
      let globalTimeout: ReturnType<typeof setTimeout> | undefined;
      const chainResults = await Promise.race([
        runParallelComposerChain({
          llm: ctx.llm,
          artifactRegistry: ctx.artifactRegistry,
          nousRoot: ctx.nousRoot,
          monorepoRoot: resolveProjectCwd(projectSlug),
          projectSlug,
          databaseUrl: dbUrl,
        }, {
          question,
          role: 'planner',
          caseId,
          evidenceMode,
          maxContextChars,
          context: sharedContext,
          frozenContext: usedFrozenSnapshot,
          targets: Array.isArray(args.targets) ? args.targets.map(String) : undefined,
          includePaths: Array.isArray(args.includePaths) ? args.includePaths.map(String) : undefined,
          patterns: Array.isArray(args.patterns) ? args.patterns.map(String) : undefined,
          includeExtensions: Array.isArray(args.includeExtensions) ? args.includeExtensions.map(String) : undefined,
          excludePaths: Array.isArray(args.excludePaths) ? args.excludePaths.map(String) : undefined,
          maxFileChars: typeof args.maxFileChars === 'number' ? args.maxFileChars : undefined,
          evidenceWorkers: args.evidenceWorkers === true,
          evidenceWorkerTools: Array.isArray(args.evidenceWorkerTools) ? args.evidenceWorkerTools.map(String).filter((t): t is 'opencode' | 'claude-code' => ['opencode', 'claude-code'].includes(t)) : undefined,
          evidenceWorkerCount: typeof args.evidenceWorkerCount === 'number' ? args.evidenceWorkerCount : undefined,
          evidenceWorkerTimeoutMs: typeof args.evidenceWorkerTimeoutMs === 'number' ? args.evidenceWorkerTimeoutMs : undefined,
        }, roles, false, modelMapping, modelFallbacks, {
          timeoutMs,
          staggerMs,
          maxRetries,
          enableFallback,
        }).finally(() => {
          if (globalTimeout) clearTimeout(globalTimeout);
        }),
        new Promise<never>((_, reject) => {
          globalTimeout = setTimeout(() => reject(new Error(`parallel_composer_chain global timeout after ${(Date.now() - chainStartMs) / 1000}s (limit ${globalTimeoutMs}ms). Reduce roles or increase LLM speed.`)), globalTimeoutMs);
        }),
      ]);

      // Quality evaluation
      const qualityEvaluations = new Map<string, QualityEvaluation>();
      const qualityCriteria: QualityCriteria[] = ['completeness', 'accuracy', 'relevance', 'clarity'];
      for (const result of chainResults) {
        if (result.output?.summary) {
          qualityEvaluations.set(result.role, evaluateQuality(result.output.summary, qualityCriteria));
        }
      }
      const qualityThresholds = { good: 80, acceptable: 60, poor: 40 };
      const lowQualityRoles: string[] = [];
      for (const [role, evaluation] of qualityEvaluations) {
        if (evaluation.score < qualityThresholds.acceptable) lowQualityRoles.push(role);
      }
      const qualityMetrics = {
        evaluations: Object.fromEntries(qualityEvaluations),
        lowQualityRoles,
        averageScore: qualityEvaluations.size > 0
          ? Array.from(qualityEvaluations.values()).reduce((sum, e) => sum + e.score, 0) / qualityEvaluations.size
          : 0,
      };

      const aggregated = aggregateResults(caseId, mode, chainResults);
      const resolution = resolveConflicts(aggregated);
      const contextCompleteness = chainResults.map(r => r.contextCompleteness).find(Boolean);
      const liveEvidenceAppended = chainResults.some(r => r.liveEvidenceAppended === true);
      const contextTruncated = sharedContextTrimmed
        || aggregated.merged.contextTruncated === true
        || chainResults.some(r => r.contextTruncated === true || r.degraded === true)
        || liveEvidenceAppended
        || (contextCompleteness ? contextCompleteness.complete === false : false);
      const clippedPaths = [...new Set([
        ...(aggregated.merged.clippedPaths || []),
        ...chainResults.flatMap(r => r.clippedPaths || []),
      ])];
      // Missing completeness (no scan) is OK; incomplete/truncated scan is not.
      const evidenceComplete = contextCompleteness ? contextCompleteness.complete === true && !contextTruncated : !contextTruncated;

      const aggregateArtifact: RoleOutput = {
        role: 'judge',
        status: 'complete',
        needsNextRole: false,
        requiresPmApproval: resolution.requiresPmDecision,
        pmApprovalReason: resolution.requiresPmDecision ? resolution.pmNote : undefined,
        artifactPath: '',
        artifactJson: JSON.stringify({
          type: 'parallel_composer_aggregate',
          mode,
          roles,
          modelMapping,
          modelFallbacks,
          execution: { evidenceMode, timeoutMs, globalTimeoutMs, staggerMs, maxRetries, enableFallback, maxContextChars, sharedContext: Boolean(sharedContext), sharedContextChars: sharedContext?.length ?? 0 },
          quality: qualityMetrics,
          aggregated: aggregated.merged,
          resolution,
          contextTruncated,
          clippedPaths,
          roleStatuses: chainResults.map(r => ({
            role: r.role,
            status: r.status,
            actualModel: r.actualModel ?? null,
            attemptedModels: r.attemptedModels ?? [],
            elapsedMs: r.elapsedMs ?? null,
            fallbackUsed: r.fallbackUsed ?? false,
            contextTruncated: r.contextTruncated === true,
            degraded: r.degraded === true,
          })),
        }),
        summary: [
          `Parallel composer aggregate (${mode})`,
          `Verdict: ${aggregated.merged.verdict}`,
          `Confidence: ${aggregated.merged.confidence}`,
          `Resolution: ${resolution.verdict}`,
          `Context truncated: ${contextTruncated ? 'yes' : 'no'}`,
          `PM decision required: ${resolution.requiresPmDecision ? 'yes' : 'no'}`,
          '',
          '## Role Statuses',
          ...chainResults.map(r => {
            const elapsed = r.elapsedMs ? ` [${(r.elapsedMs / 1000).toFixed(1)}s]` : '';
            const trunc = r.contextTruncated ? ' [contextTruncated]' : '';
            return `- ${r.role}: ${r.status}${elapsed}${trunc}${r.actualModel ? ` (${r.actualModel})` : ''} — ${r.reasoning || r.output?.summary?.slice(0, 160) || 'no summary'}`;
          }),
          '',
          '## Blockers',
          ...(aggregated.merged.blockers.length ? aggregated.merged.blockers.map(b => `- ${b}`) : ['- none']),
          '',
          '## Conflicts',
          ...(aggregated.merged.conflicts.length ? aggregated.merged.conflicts.map(c => `- ${c}`) : ['- none']),
        ].join('\n'),
        evidenceLinks: chainResults.flatMap(r => r.output?.evidenceLinks ?? []),
        trustLabel: resolution.requiresPmDecision ? 'draft' : 'candidate',
        createdAt: new Date().toISOString(),
        caseId,
        question,
      };
      ctx.artifactRegistry.registerArtifact(aggregateArtifact);

      // Auto-promote only on clean PASS — never when degraded, truncated, conflicts, or timeout/error roles (F-LLM-05).
      let autoPromoted = false;
      if (shouldAutoPromoteParallelAggregate({
        evidenceComplete,
        resolution,
        aggregatedVerdict: aggregated.merged.verdict,
        averageScore: qualityMetrics.averageScore,
        conflicts: aggregated.merged.conflicts,
        roleStatuses: chainResults.map(r => r.status),
        degraded: aggregated.merged.degraded === true || contextTruncated || liveEvidenceAppended,
        contextTruncated,
        liveEvidenceAppended,
      })) {
        try {
          const memoryDeps = dbUrl ? { databaseUrl: dbUrl, projectSlug } : undefined;
          const promoResult = await ctx.artifactRegistry.promoteToEvidence(caseId, memoryDeps);
          if (promoResult) autoPromoted = true;
        } catch { /* non-blocking */ }
      }

      return {
        caseId,
        mode,
        roles,
        modelMapping,
        modelFallbacks,
        execution: { evidenceMode, timeoutMs, globalTimeoutMs, staggerMs, maxRetries, enableFallback, maxContextChars, sharedContext: Boolean(sharedContext), sharedContextChars: sharedContext?.length ?? 0 },
        contextLock: usedFrozenSnapshot && packDigest && frozenSnapshotPath
          ? buildAsyncFrozenLock({
            intentDigest,
            digest: packDigest,
            snapshotPath: frozenSnapshotPath,
            contextTruncated: sharedContextTrimmed || liveEvidenceAppended,
            liveEvidenceAppended,
          })
          : freezeLoadFailed
            ? buildDispatchContextLock(
              intentDigest,
              `Frozen snapshot was required but failed to load (${snapshotPathArg}). Rebuilt live — treat as degraded, not frozen.`,
            )
            : packDigest
              ? buildInProcessFrozenLock({ intentDigest, digest: packDigest })
              : buildDispatchContextLock(intentDigest),
        contextTruncated,
        degraded: aggregated.merged.degraded === true || contextTruncated || liveEvidenceAppended,
        liveEvidenceAppended,
        clippedPaths,
        contextCompleteness: contextCompleteness ? {
          complete: contextCompleteness.complete && !contextTruncated,
          requestedFiles: contextCompleteness.requestedFiles,
          fullFiles: contextCompleteness.fullFiles,
          summarizedFiles: contextCompleteness.summarizedFiles,
          truncatedFiles: contextCompleteness.truncatedFiles,
          omittedFiles: contextCompleteness.omittedFiles,
        } : undefined,
        results: chainResults.map(r => ({
          role: r.role,
          status: r.status,
          summary: r.output?.summary?.slice(0, 400) || null,
          confidence: r.output?.summary ? 'see evidence' : 'N/A',
          contextTruncated: r.contextTruncated === true,
          degraded: r.degraded === true || r.contextTruncated === true,
          clippedPaths: r.clippedPaths || [],
        })),
        quality: {
          evaluations: Object.fromEntries(qualityEvaluations),
          lowQualityRoles,
          averageScore: qualityMetrics.averageScore,
        },
        aggregated: {
          verdict: aggregated.merged.verdict,
          confidence: aggregated.merged.confidence,
          blockers: aggregated.merged.blockers,
          conflicts: aggregated.merged.conflicts,
          degraded: aggregated.merged.degraded,
          contextTruncated,
          clippedPaths,
        },
        resolution: {
          resolved: resolution.resolved,
          verdict: resolution.verdict,
          requiresPmDecision: resolution.requiresPmDecision,
          pmNote: resolution.pmNote,
        },
        durability: {
          artifactCase: true,
          aggregateArtifact: true,
          promotable: !autoPromoted && !contextTruncated,
          autoPromoted,
          promotionTool: autoPromoted ? null : `promote_to_evidence(caseId=${caseId})`,
          autoPromoteBlockedReason: contextTruncated
            ? 'contextTruncated'
            : (aggregated.merged.degraded ? 'degraded' : null),
        },
        nextAction: autoPromoted
          ? 'Auto-promoted to evidence + assistant_knowledge. No further action needed.'
          : contextTruncated
            ? 'Context truncated. Do not trust verdict. Re-run with smaller targets or higher maxFileChars after PM approve.'
          : resolution.resolved && resolution.verdict === 'PASS'
            ? 'PM approve: all roles agree. promote_to_evidence(caseId) if ready.'
            : 'Gaps/conflicts detected. PM review required.',
      };
    },

    // ── Event / Browser / Control Layer handlers ──

    get_pending_notifications: (args) => {
      const limit = typeof args.limit === 'number' ? args.limit : 100;
      const clear = args.clear !== false;
      return getPendingNotifications({ limit, clear });
    },

    browser_connect: async (args) => {
      if (Object.keys(args).some(k => ['host', 'port', 'wsEndpoint', 'controlledMarker'].includes(k))) {
        return { ok: false, error: { code: 'BROWSER_INVALID_ARGUMENT', message: 'legacy attach arguments rejected', where: 'browser_connect' } };
      }
      return connectBrowser({ nousRoot: ctx.nousRoot, projectSlug: ctx.projectSlug });
    },

    browser_disconnect: async (args) => {
      const sid = typeof args.sessionId === 'string' && args.sessionId.trim() ? args.sessionId : null;
      if (!sid) return { ok: false, error: { code: 'SESSION_INVALID_ARGUMENT', message: 'sessionId is required for disconnect', where: 'browser_disconnect' } };
      return disconnectBrowser({ sessionId: sid });
    },

    browser_status: () => browserStatus(),

    browser_get_selected: async (args) => {
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : 'mcp-default';
      return getLatestUnconsumedSelection(sessionId);
    },

    browser_get_selection_by_id: async (args) => {
      const id = typeof args.id === 'string' ? args.id : '';
      if (!id) return { ok: false, error: { code: 'BROWSER_INVALID_ARGUMENT', message: 'id is required', where: 'browser_get_selection_by_id' } };
      return getSelectionById(id);
    },

    browser_get_evidence_by_task: async (args) => {
      const taskId = typeof args.taskId === 'string' ? args.taskId : '';
      if (!taskId) return { ok: false, error: { code: 'BROWSER_INVALID_ARGUMENT', message: 'taskId is required', where: 'browser_get_evidence_by_task' } };
      return getSelectionsByTask(taskId);
    },

    browser_get_evidence_by_job: async (args) => {
      const jobId = typeof args.jobId === 'string' ? args.jobId : '';
      if (!jobId) return { ok: false, error: { code: 'BROWSER_INVALID_ARGUMENT', message: 'jobId is required', where: 'browser_get_evidence_by_job' } };
      return getSelectionsByJob(jobId);
    },

    browser_screenshot: async (args) => {
      // Not implemented in stable MVP — uses digest capture instead
      return { ok: false, error: { code: 'BROWSER_INVALID_ARGUMENT', message: 'Screenshot durable write removed. Use evidence digest via browser_read.', where: 'browser_screenshot' } };
    },

    browser_navigate: async (args) => {
      const url = typeof args.url === 'string' ? args.url : '';
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
      const targetId = typeof args.targetId === 'string' ? args.targetId : '';
      if (!url) return { ok: false, error: { code: 'BROWSER_INVALID_ARGUMENT', message: 'url is required', where: 'browser_navigate' } };
      if (!sessionId) return { ok: false, error: { code: 'BROWSER_INVALID_ARGUMENT', message: 'sessionId is required', where: 'browser_navigate' } };
      if (!targetId) return { ok: false, error: { code: 'BROWSER_INVALID_ARGUMENT', message: 'targetId is required', where: 'browser_navigate' } };
      const approval = typeof args.approvalId === 'string' && args.approvalId &&
        typeof args.approvalOrigin === 'string' && args.approvalOrigin &&
        typeof args.approvalAction === 'string' && args.approvalAction === 'navigate' &&
        typeof args.approvalExpiresAt === 'string' && args.approvalExpiresAt ? {
        approvalId: args.approvalId as string,
        origin: args.approvalOrigin as string,
        action: 'navigate' as const,
        expiresAt: args.approvalExpiresAt as string,
      } : undefined;
      return navigateBrowser(url, { sessionId, targetId, approval });
    },

    browser_click: async (args) => {
      const selector = typeof args.selector === 'string' ? args.selector : '';
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
      const targetId = typeof args.targetId === 'string' ? args.targetId : '';
      if (!selector) return { ok: false, error: { code: 'BROWSER_INVALID_ARGUMENT', message: 'selector is required', where: 'browser_click' } };
      if (!sessionId) return { ok: false, error: { code: 'BROWSER_INVALID_ARGUMENT', message: 'sessionId is required', where: 'browser_click' } };
      if (!targetId) return { ok: false, error: { code: 'BROWSER_INVALID_ARGUMENT', message: 'targetId is required', where: 'browser_click' } };
      const approval = typeof args.approvalId === 'string' && args.approvalId &&
        typeof args.approvalOrigin === 'string' && args.approvalOrigin &&
        typeof args.approvalAction === 'string' && args.approvalAction === 'click' &&
        typeof args.approvalExpiresAt === 'string' && args.approvalExpiresAt ? {
        approvalId: args.approvalId as string,
        origin: args.approvalOrigin as string,
        action: 'click' as const,
        expiresAt: args.approvalExpiresAt as string,
      } : undefined;
      return clickElement(selector, { sessionId, targetId, approval });
    },

    browser_type: async (args) => {
      const selector = typeof args.selector === 'string' ? args.selector : '';
      const text = typeof args.text === 'string' ? args.text : '';
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
      const targetId = typeof args.targetId === 'string' ? args.targetId : '';
      if (!selector) return { ok: false, error: { code: 'BROWSER_INVALID_ARGUMENT', message: 'selector is required', where: 'browser_type' } };
      if (!sessionId) return { ok: false, error: { code: 'BROWSER_INVALID_ARGUMENT', message: 'sessionId is required', where: 'browser_type' } };
      if (!targetId) return { ok: false, error: { code: 'BROWSER_INVALID_ARGUMENT', message: 'targetId is required', where: 'browser_type' } };
      const approval = typeof args.approvalId === 'string' && args.approvalId &&
        typeof args.approvalOrigin === 'string' && args.approvalOrigin &&
        typeof args.approvalAction === 'string' && args.approvalAction === 'fill' &&
        typeof args.approvalExpiresAt === 'string' && args.approvalExpiresAt ? {
        approvalId: args.approvalId as string,
        origin: args.approvalOrigin as string,
        action: 'fill' as const,
        expiresAt: args.approvalExpiresAt as string,
      } : undefined;
      return typeIntoElement(selector, text, { sessionId, targetId, approval });
    },

    browser_read: async (args) => {
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
      const targetId = typeof args.targetId === 'string' ? args.targetId : '';
      if (!sessionId) return { ok: false, error: { code: 'BROWSER_INVALID_ARGUMENT', message: 'sessionId is required', where: 'browser_read' } };
      if (!targetId) return { ok: false, error: { code: 'BROWSER_INVALID_ARGUMENT', message: 'targetId is required', where: 'browser_read' } };
      return readPageContent({ sessionId, targetId });
    },

    task_create: async (args) => {
      const selectionId = typeof args.selectionId === 'string' ? args.selectionId : '';
      const instruction = typeof args.instruction === 'string' ? args.instruction : '';
      const createdBy = typeof args.createdBy === 'string' ? args.createdBy : '';
      const priority = typeof args.priority === 'string' ? (args.priority as 'low' | 'normal' | 'high') : 'normal';
      const aggregatorCaseId = typeof args.aggregatorCaseId === 'string' ? args.aggregatorCaseId : undefined;
      const executorJobId = typeof args.executorJobId === 'string' ? args.executorJobId : undefined;
      return createTask({ selectionId, instruction, createdBy, priority, aggregatorCaseId, executorJobId, projectSlug: ctx.projectSlug });
    },

    task_claim: async (args) => {
      const taskId = typeof args.taskId === 'string' ? args.taskId : '';
      const agentId = typeof args.agentId === 'string' ? args.agentId : '';
      const agentName = typeof args.agentName === 'string' ? args.agentName : '';
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
      const lockTtlMs = typeof args.lockTtlMs === 'number' ? args.lockTtlMs : undefined;
      return claimTask({ taskId, agentId, agentName, sessionId, lockTtlMs, projectSlug: ctx.projectSlug });
    },

    task_release: async (args) => {
      const taskId = typeof args.taskId === 'string' ? args.taskId : '';
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
      return releaseTask(taskId, sessionId, ctx.projectSlug);
    },

    task_update_status: async (args) => {
      const taskId = typeof args.taskId === 'string' ? args.taskId : '';
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
      const status = typeof args.status === 'string' ? (args.status as 'pending' | 'in_progress' | 'done' | 'problem' | 'blocked' | 'cancelled') : 'pending';
      const currentStep = typeof args.currentStep === 'string' ? args.currentStep : undefined;
      const stepIndex = typeof args.stepIndex === 'number' ? args.stepIndex : undefined;
      const stepTotal = typeof args.stepTotal === 'number' ? args.stepTotal : undefined;
      return updateTaskStatus({ taskId, sessionId, status, currentStep, stepIndex, stepTotal, projectSlug: ctx.projectSlug });
    },

    task_heartbeat: async (args) => {
      const taskId = typeof args.taskId === 'string' ? args.taskId : '';
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
      return heartbeat(taskId, sessionId, ctx.projectSlug);
    },

    task_get: async (args) => {
      const taskId = typeof args.taskId === 'string' ? args.taskId : '';
      return getTask(taskId, ctx.projectSlug);
    },

    task_list: async (args) => {
      const status = typeof args.status === 'string' ? (args.status as 'pending' | 'in_progress' | 'done' | 'problem' | 'blocked' | 'cancelled') : undefined;
      const limit = typeof args.limit === 'number' ? args.limit : 20;
      return listTasks({ status, limit, projectSlug: ctx.projectSlug });
    },

    task_append_activity: async (args) => {
      const taskId = typeof args.taskId === 'string' ? args.taskId : '';
      const agentId = typeof args.agentId === 'string' ? args.agentId : undefined;
      const agentName = typeof args.agentName === 'string' ? args.agentName : undefined;
      const type = typeof args.type === 'string' ? (args.type as 'thinking' | 'tool_call' | 'status' | 'finding' | 'done' | 'problem') : 'status';
      const message = typeof args.message === 'string' ? args.message : '';
      const toolName = typeof args.toolName === 'string' ? args.toolName : undefined;
      const toolInputSummary = typeof args.toolInputSummary === 'string' ? args.toolInputSummary : undefined;
      const toolOutputSummary = typeof args.toolOutputSummary === 'string' ? args.toolOutputSummary : undefined;
      const artifactPath = typeof args.artifactPath === 'string' ? args.artifactPath : undefined;
      return appendActivityEvent({ taskId, agentId, agentName, type, message, toolName, toolInputSummary, toolOutputSummary, artifactPath });
    },

    task_reconcile_stale_locks: async () => reconcileStaleLocks(),

  };
}
