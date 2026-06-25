#!/usr/bin/env tsx
/**
 * Hermes MCP Server — exposes Hermes governance + evidence to Nous hermes-agent.
 *
 * Read-only. Stdio transport (line-delimited JSON-RPC 2.0, MCP-compatible).
 * No SmartPOS source mutation. PM final gate. HERMES_AUTONOMOUS_ENABLED stays false.
 *
 * Tools exposed:
 *   classify_project_context(question, manualOverride?)
 *   reconcile_high_risk(question, evidenceHits?)
 *   task_index()
 *   registry_lookup(path)
 *   retrieval_failure_message(ctx)
 *   posture_footer(ctx)
 *
 * Tested via stdin/stdout JSON lines (one request per line, one response per line).
 */

// ── Fix: CWD is my-monorepo (not hermes dir) when launched via Cline MCP.
//    dotenv/config alone loads .env from CWD → misses hermes/.env.
//    HERMES_ROOT not set → llm.ts config path resolves to wrong directory.
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const __HERMES_MCP_DIR = dirname(fileURLToPath(import.meta.url)); // hermes/architecture/scripts/hermes
const HERMES_ROOT = process.env.HERMES_ROOT || resolve(__HERMES_MCP_DIR, '..', '..', '..'); // hermes/
process.env.HERMES_ROOT = HERMES_ROOT;
dotenv.config({ path: resolve(HERMES_ROOT, '.env') });
import { existsSync, readFileSync } from 'fs';
import { isAbsolute, join, normalize } from 'path';
import { classifyProjectContext, formatProjectContextFooter, projectContextRetrievalFailureMessage, type SubjectProject } from './lib/project-context-router.js';
import { reconcileHighRisk } from './lib/reconcile.js';
import { searchSourcesForTopic, searchSources, buildContext, aggregateConfidence } from './lib/search.js';
import { isSmallTalk } from './lib/small-talk.js';
import { getRegistryIndex, lookupRegistry, lookupClassification, isPathBlockedByClassification } from './lib/registry-index.js';
import { getTaskIndex, summarizeTaskIndex, buildProjectBrief, formatProjectBrief } from './lib/task-source.js';
import { actionGate, type ActionGateFlowConfig } from './lib/action-gate.js';
import { classifyMission } from './lib/mission-classifier.js';
import { runtimeStateSummary } from './lib/runtime-state.js';
import { buildPmPersona } from './lib/pm-persona.js';
import { quietMatchFor } from './lib/quiet-assistant.js';
import { getCodeIndex } from './lib/code-index.js';
import { critique } from './lib/critic.js';
import { createLlmClient } from './lib/llm.js';
import { recordLlmMetric } from './lib/llm-metrics.js';
import { storeFeedback, storeKnowledge, classifyDomain, recallMemory, scanPriorWork, trustTier, memoryStats } from './lib/memory.js';
import { buildContextPack, buildContextPackAsync, summarizeContextPack, type ContextPackRole } from './lib/context-pack.js';
import { repoStatus, repoDiffStat, repoDiffFiles, repoDiffHunks, repoShowCommit, repoRecentCommits, repoReadFile, repoSearch } from './lib/repo-tools.js';
import { routeTask } from './lib/task-router.js';
import { createArtifactRegistry, type ArtifactRegistry, type RoleOutput } from './lib/artifact-registry.js';
import { runComposerChain, runParallelComposerChain, evaluateQuality, selectBestModel, type QualityEvaluation, type QualityCriteria } from './lib/composer-chain.js';
import { aggregateResults } from './lib/aggregator.js';
import { resolveConflicts } from './lib/conflict-resolver.js';
import { detectSignal, deriveToolPolicy, formatPolicyRefusal } from './lib/signal-detector.js';
import { runExecutorPool, type WorkerPatch } from './lib/executor-pool.js';
import { parseTelegramEnv, DEFAULTS } from './lib/runtime-config.js';

// Self-contained flow config (mirrors telegram-assistant flowBriefs) for action_gate.
const PROJECT_REL = `projects/${process.env.HERMES_PROJECT_SLUG || DEFAULTS.PROJECT_SLUG}`;
const FLOW_BRIEFS: ActionGateFlowConfig = {
  rbac: { label: 'RBAC / Permission', file: `${PROJECT_REL}/business_flow_briefs/rbac-permission.md` },
  multi_tenant: { label: 'Multi-tenant / Context Card', file: `${PROJECT_REL}/business_flow_briefs/multi-tenant-context-card.md` },
  stock: { label: 'Stock / Inventory', file: `${PROJECT_REL}/business_flow_briefs/stock-inventory.md` },
  payment: { label: 'Payment / Financial / Billing', file: `${PROJECT_REL}/business_flow_briefs/payment-financial-billing.md` },
  pos: { label: 'POS / Cashier Session', file: `${PROJECT_REL}/business_flow_briefs/pos-cashier-session.md` },
  restaurant: { label: 'Restaurant Flow', file: `${PROJECT_REL}/business_flow_briefs/restaurant-flow.md` },
  laundry: { label: 'Laundry Flow', file: `${PROJECT_REL}/business_flow_briefs/laundry-flow.md` },
  sidebar: { label: 'Sidebar / Module Boundary', file: `${PROJECT_REL}/business_flow_briefs/sidebar-module-boundary.md` },
  owner_package: { label: 'Owner Package / Entitlement', file: `${PROJECT_REL}/business_flow_briefs/owner-package-entitlement.md` },
  notification: { label: 'Notification', file: `${PROJECT_REL}/business_flow_briefs/notification.md` },
};
const FLOW_ALIASES: Record<string, RegExp> = {
  rbac: /rbac|permission|role|kasir.*role|cashier.*role|delete role|hapus role/i,
  multi_tenant: /multi.?tenant|multi.?branch|context card|tenant.*branch|branch.*tenant/i,
  stock: /stock|stok|inventory|product\.stock|stockbalance/i,
  payment: /payment|financial|billing|fee payer|tax|pkp|gateway|invoice/i,
  pos: /\bpos\b|cashier|kasir|cashier session|sesi kasir/i,
  restaurant: /restaurant|resto|kds|table|meja/i,
  laundry: /laundry|kiloan|cucian/i,
  sidebar: /sidebar|module boundary|module|menu|boundary/i,
  owner_package: /owner package|entitlement|commercial package|package|addon|add-on/i,
  notification: /notification|notifikasi|telegram|whatsapp|wa/i,
};
function flowFromText(text: string): string | null {
  return Object.keys(FLOW_ALIASES).find((k) => FLOW_ALIASES[k].test(text)) || null;
}

const PROJECT_SLUG = process.env.HERMES_PROJECT_SLUG || DEFAULTS.PROJECT_SLUG;
const MONOREPO_ROOT = join(HERMES_ROOT, '..', PROJECT_SLUG);

// Hermes multi-model LLM client (8 roles via 9router) — lets Nous tap any Hermes model on demand.
const HERMES_LLM = createLlmClient(HERMES_ROOT, {
  default: process.env.HERMES_LLM_MODEL_DEFAULT || DEFAULTS.LLM_MODEL_DEFAULT,
  rag: process.env.HERMES_LLM_MODEL_RAG || DEFAULTS.LLM_MODEL_RAG,
  audit: process.env.HERMES_LLM_MODEL_AUDIT || DEFAULTS.LLM_MODEL_AUDIT,
  reviewer: process.env.HERMES_LLM_MODEL_REVIEWER || DEFAULTS.LLM_MODEL_REVIEWER,
  planner: process.env.HERMES_LLM_MODEL_PLANNER || DEFAULTS.LLM_MODEL_PLANNER,
  executor: process.env.HERMES_LLM_MODEL_EXECUTOR || DEFAULTS.LLM_MODEL_EXECUTOR,
  architect: process.env.HERMES_LLM_MODEL_ARCHITECT || DEFAULTS.LLM_MODEL_ARCHITECT,
}, { projectSlug: PROJECT_SLUG });
const HERMES_LLM_ROLES = ['architect', 'planner', 'audit', 'reviewer', 'rag', 'general', 'light', 'executor'];

const ARTIFACT_REGISTRY: ArtifactRegistry = createArtifactRegistry(HERMES_ROOT, MONOREPO_ROOT);

type JsonRpcRequest = { jsonrpc?: '2.0'; id?: number | string | null; method: string; params?: any };
type JsonRpcResponse = { jsonrpc: '2.0'; id: number | string | null; result?: unknown; error?: { code: number; message: string; data?: unknown } };

const SERVER_INFO = { name: 'hermes-governance', version: '0.1.0' };

const TOOLS = [
  {
    name: 'classify_project_context',
    description: 'Classify question -> subjectProject/knowledgeSource/llmRole. No LLM. Use first.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Mechanical task for external workers. Max 4000 chars.' },
        question: { type: 'string' },
        manualOverride: { type: 'string', enum: ['smartpos', 'hermes', 'general', 'unknown'] },
      },
      required: ['question'],
    },
  },
  {
    name: 'reconcile_high_risk',
    description: 'MD vs code reconcile (rbac/tenant/stock/payment). Verdicts: CONFIRMED_BY_CODE/MD_ONLY/CONFLICT/STALE.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        evidenceHits: { type: 'array' },
      },
      required: ['question'],
    },
  },
  {
    name: 'task_index',
    description: 'Task list. Default mode=active (in_progress+planned, slim). Pakai project_brief untuk ringkasan presentasi. mode=full hanya jika perlu semua row.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['summary', 'active', 'full'] },
        status: { type: 'string', enum: ['in_progress', 'planned', 'completed', 'cancelled', 'unknown'] },
        layer: { type: 'string', enum: ['hermes', 'smartpos', 'all'] },
        q: { type: 'string', description: 'Filter substring id/title/rawStatus.' },
        limit: { type: 'number', description: 'Default 20, max 100.' },
      },
    },
  },
  {
    name: 'registry_lookup',
    description: 'Cek path di registry: level/sensitivity/authority/blocked.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
    },
  },
  {
    name: 'retrieval_failure_message',
    description: 'NEEDS_EVIDENCE message + footer untuk pertanyaan project tanpa hits.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        manualOverride: { type: 'string', enum: ['smartpos', 'hermes', 'general', 'unknown'] },
      },
      required: ['question'],
    },
  },
  {
    name: 'posture_footer',
    description: 'Footer subjectProject/knowledgeSource/confidence/llmRole untuk jawaban high-risk.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        manualOverride: { type: 'string', enum: ['smartpos', 'hermes', 'general', 'unknown'] },
      },
      required: ['question'],
    },
  },
  // Stage F — safety
  {
    name: 'action_gate',
    description: 'Action verdict: allowed_read_only / needs_pm_review / blocked. WAJIB sebelum propose action.',
    inputSchema: {
      type: 'object',
      properties: { action: { type: 'string' } },
      required: ['action'],
    },
  },
  {
    name: 'mission_boundary_check',
    description: 'Cek mission boundary: posture/scope/verdict/pmActivationRequired. C-013/14/15 closed; C-016 backlog.',
    inputSchema: {
      type: 'object',
      properties: { question: { type: 'string' } },
      required: ['question'],
    },
  },
  {
    name: 'runtime_state',
    description: 'Snapshot: runtime/mode/autonomous/writeAccess. Default autonomous=false.',
    inputSchema: { type: 'object', properties: {} },
  },
  // Stage G — quick wins
  {
    name: 'quiet_decision_lookup',
    description: 'Lookup DEC-xxx / C-xxx decision summary tanpa LLM.',
    inputSchema: {
      type: 'object',
      properties: { question: { type: 'string' } },
      required: ['question'],
    },
  },
  {
    name: 'code_index_summary',
    description: 'SmartPOS code index agregat: roles/scopes/permissions/models/file count.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'registry_overview',
    description: 'Registry agregat: domain, level/sensitivity counts, hard_blocks.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_briefs',
    description: 'Daftar 10 curated business flow briefs SmartPOS.',
    inputSchema: { type: 'object', properties: {} },
  },
  // Stage H — governance memory (read-only)
  {
    name: 'governance_memory_search',
    description: 'Cari di curated/clean summary/drafts/TASK_LEDGER/ACTIVE_STATE/FINAL_DECISIONS. No LLM.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'number' },
      },
      required: ['query'],
    },
  },
  // Stage I — critic
  {
    name: 'critique_answer',
    description: 'Validasi answer vs evidence: verdict (usable/needs_review/discuss_further) + confidence.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        answer: { type: 'string' },
        iterations: { type: 'number' },
      },
      required: ['question', 'answer'],
    },
  },
  {
    name: 'synthesize_with_role',
    description: 'Hermes role model (architect/planner/audit/reviewer/rag/general/light) untuk deep reasoning. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        role: { type: 'string', enum: ['architect', 'planner', 'audit', 'reviewer', 'rag', 'general', 'light', 'executor'] },
        useProjectEvidence: { type: 'boolean' },
        context: { type: 'string', description: 'Pre-built context from compose_context (optional). When provided, synthesize_with_role will skip internal search and use this context directly.' },
        chunked: { type: 'boolean', description: 'Split large context into smaller LLM calls, then synthesize final answer.' },
        chunkSizeChars: { type: 'number', description: 'Context chunk size. Default 10000, min 4000, max 16000.' },
        chunkRole: { type: 'string', enum: ['light', 'reviewer', 'audit'], description: 'Role used to summarize each chunk. Default light.' },
        disableFallback: { type: 'boolean', description: 'Disable automatic fallback when selected role returns null.' },
      },
      required: ['question', 'role'],
    },
  },
  {
    name: 'record_answer_learning',
    description: 'Critique + simpan answer ke memory (assistant_knowledge/feedback) jika usable.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        answer: { type: 'string' },
        source: { type: 'string' },
      },
      required: ['question', 'answer'],
    },
  },
  {
    name: 'llm_models',
    description: 'Map role -> 9router model dari config/hermes-llm.json.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'compose_context',
    description: 'Composer: context pack + routing plan (complexity/primaryRole/escalateTo/verdict). Untuk task kompleks lalu lanjut synthesize_with_role.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        role: { type: 'string', enum: ['architect', 'planner', 'reviewer', 'qa', 'general'] },
      },
      required: ['question'],
    },
  },
  {
    name: 'project_brief',
    description: 'Pre-processed task summary (active/waiting_pm/actionable/blocked + top tasks, <=500 token). Pakai INI untuk pertanyaan task aktif, bukan task_index full.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Top tasks. Default 5, max 10.' },
      },
    },
  },
  // ========================================
  // TOPIC-0 Phase 3: Repo Tools (git status / diff / file read / search)
  // Scope-locked to active project. Read-only. Registry-gated for sensitive paths.
  // ========================================
  {
    name: 'repo_status',
    description: 'Git status snapshot dari project aktif (branch, ahead/behind, modified/staged/untracked counts). Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectSlug: { type: 'string', description: 'Override project slug. Default: active project (HERMES_PROJECT_SLUG).' },
      },
    },
  },
  {
    name: 'repo_diff_stat',
    description: 'Ringkasan diff (files / insertions / deletions). Default vs HEAD. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectSlug: { type: 'string' },
        base: { type: 'string', description: 'Base ref (mis. "main" atau commit hash). Default: HEAD (working tree changes).' },
      },
    },
  },
  {
    name: 'repo_diff_files',
    description: 'Daftar file yang berubah dengan numstat per file. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectSlug: { type: 'string' },
        base: { type: 'string' },
      },
    },
  },
  {
    name: 'repo_diff_hunks',
    description: 'Diff hunks (actual lines added/removed). Bisa filter ke file tertentu. maxLines default 200. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectSlug: { type: 'string' },
        files: { type: 'array', items: { type: 'string' }, description: 'Filter ke file tertentu.' },
        maxLines: { type: 'number', description: 'Max lines per hunk. Default 200, max 1000.' },
      },
    },
  },
  {
    name: 'repo_show_commit',
    description: 'Detail commit (hash, author, date, subject, body, files). Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectSlug: { type: 'string' },
        hash: { type: 'string', description: 'Commit hash atau ref.' },
      },
      required: ['hash'],
    },
  },
  {
    name: 'repo_recent_commits',
    description: 'List commit terakhir. Default 10. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectSlug: { type: 'string' },
        limit: { type: 'number', description: 'Default 10, max 50.' },
      },
    },
  },
  {
    name: 'repo_read_file',
    description: 'Baca isi file dari project aktif. Registry-gated (blocked path tidak bisa dibaca). Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectSlug: { type: 'string' },
        path: { type: 'string', description: 'Path relatif terhadap repo root project.' },
        maxChars: { type: 'number', description: 'Max chars (default 60000).' },
      },
      required: ['path'],
    },
  },
  {
    name: 'repo_search',
    description: 'Git grep di project aktif (case-insensitive). Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectSlug: { type: 'string' },
        query: { type: 'string', description: 'Kata kunci.' },
        limit: { type: 'number', description: 'Default 50, max 200.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'detect_signal',
    description: 'Deteksi signal tier (LIGHT/MEDIUM/HEAVY/CRITICAL) untuk routing optimal. Panggil SEBELUM memutuskan tool apa yang akan dipakai. Return: tier, handler recommendation, reason, estimated tokens.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'Pertanyaan user.' },
      },
      required: ['question'],
    },
  },
  {
    name: 'composer_chain',
    description: 'Jalankan composer role (PM-driven). Input role apa saja: architect|planner|reviewer|audit|general. PM masuk di titik mana saja. Output: result + suggested next role + evidence gaps.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        role: { type: 'string', enum: ['architect', 'planner', 'reviewer', 'audit', 'general'], default: 'planner' },
        caseId: { type: 'string', description: 'Case ID untuk melanjutkan case yang sudah ada.' },
      },
      required: ['question'],
    },
  },
  {
    name: 'parallel_composer_chain',
    description: 'Jalankan BEBERAPA role composer SECARA PARALEL. Gunakan untuk TEAM_REVIEW (reviewer+audit+qa) atau EXECUTION (architect+planner+reviewer+audit). Lebih cepat dari composer_chain satu per satu. Output: aggregated results + conflict check.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        roles: {
          type: 'array',
          items: { type: 'string', enum: ['architect', 'planner', 'reviewer', 'audit', 'qa', 'general'] },
          description: 'Roles yang akan dijalankan paralel. Contoh: ["reviewer","audit","qa"] untuk team_review, atau ["architect","planner","reviewer","audit"] untuk execution.',
        },
        mode: { type: 'string', enum: ['team_review', 'execution'], default: 'team_review', description: 'Mode menentukan role default jika roles tidak diisi.' },
        evidenceMode: { type: 'string', enum: ['packet_only', 'project_evidence', 'hybrid'], default: 'packet_only', description: 'packet_only untuk worker hemat; project_evidence untuk judge/final; hybrid untuk packet + capped context.' },
        timeoutMs: { type: 'number', description: 'Per-role hard timeout in ms. Default 45000, min 5000, max 180000.' },
        staggerMs: { type: 'number', description: 'Delay antar role in ms. Default 2000.' },
        maxRetries: { type: 'number', description: 'Retry loops per role after model list exhausted. Default 0, max 3.' },
        enableFallback: { type: 'boolean', description: 'Try configured fallback models when primary times out/errors. Default true.' },
        maxContextChars: { type: 'number', description: 'Cap context passed to each role. Default 8000 for packet_only, 24000 otherwise.' },
        pmApproved: { type: 'boolean', description: 'PM explicit approval — bypass session identity check. Pass true when calling from external MCP client (Cline, VS Code extension) where PM session is not auto-detected. Equivalent to PM "lanjut/ok" from Telegram.' },
        projectSlug: { type: 'string', description: 'Project slug for multiproject routing. Default: HERMES_PROJECT_SLUG env or "hermes".' },
        applyPatches: { type: 'boolean', description: 'Allow bounded executor to apply patches. Default false. Requires pmApproved + approvalScope + allowedFiles.' },
        safeExecutor: { type: 'boolean', description: 'Enable safe executor mode (allowlisted commands only). Default false.' },
        allowedFiles: { type: 'array', items: { type: 'string' }, description: 'File paths executor may modify. Max 50 entries. Required if applyPatches=true.' },
        approvalScope: { type: 'string', description: 'Scope description for PM approval. Max 200 chars. Required if applyPatches=true.' },
        strictWorkerJson: { type: 'boolean', description: 'Enforce strict JSON contract for worker output. Default false.' },
        autoLoop: { type: 'boolean', description: 'Enable auto-loop for executor iterations. Default false.' },
        maxLoops: { type: 'number', description: 'Max executor loop iterations. 0-3, default 1.' },
        externalWorkers: { type: 'boolean', description: 'Dispatch to external worker processes. Default false.' },
      },
      required: ['question'],
    },
  },
  {
    name: 'pm_approve_next_role',
    description: 'PM menyetujui langkah composer. Buka gate awaiting_pm → in_progress.',
    inputSchema: {
      type: 'object',
      properties: {
        caseId: { type: 'string', description: 'Case ID dari composer_chain.' },
      },
      required: ['caseId'],
    },
  },
  {
    name: 'promote_to_evidence',
    description: 'Promote composer chain output ke evidence. Artifacts disalin ke Hermes/evidence/.',
    inputSchema: {
      type: 'object',
      properties: {
        caseId: { type: 'string', description: 'Case ID dari composer_chain.' },
      },
      required: ['caseId'],
    },
  },
  {
    name: 'governance_health_check',
    description: 'Read-only health check for governance seams: compression cache, memory stats/recall, and parallel context-sharing readiness.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'Optional representative question for context/recall checks.' },
      },
    },
  },
  // EXECUTOR lane (Rule 15) — external worker LLM lane + bounded patch apply
  {
    name: 'executor_pool',
    description: 'Batch mechanical/semi-mechanical transformation via external LLM workers (OpenCode/Claude Code) or direct patches. Deterministic parts: PM gate, strict JSON contract, allowedFiles patch apply, safe command allowlist, Worker Judge. JANGAN pakai untuk analysis/audit/planning.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Mechanical task for external workers. Required when externalWorkers=true and patches empty.' },
        patches: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Relative file path.' },
              oldString: { type: 'string', description: 'Exact text to find (must be unique in file).' },
              newString: { type: 'string', description: 'Replacement text.' },
            },
            required: ['path', 'oldString', 'newString'],
          },
          description: 'Array of patches to apply. Max 10.',
        },
        allowedFiles: {
          type: 'array',
          items: { type: 'string' },
          description: 'File paths executor may modify. Max 50 entries. Required if pmApproved=true.',
        },
        pmApproved: { type: 'boolean', description: 'PM explicit approval. Default false. MUST be true to execute.' },
        approvalScope: { type: 'string', description: 'Scope description for PM approval. Max 200 chars.' },
        safeExecutor: { type: 'boolean', description: 'Enable safe executor mode (allowlisted commands only). Default false.' },
        externalWorkers: { type: 'boolean', description: 'Dispatch external LLM workers to produce WorkerContract JSON. Default false.' },
        workerCount: { type: 'number', description: 'Max external worker batches. Current clamp from config/code max 8.' },
        workerTools: { type: 'array', items: { type: 'string', enum: ['opencode', 'claude-code'] }, description: 'Preferred external worker tools.' },
        projectSlug: { type: 'string', description: 'Project slug for artifact/safe-command scoping. Defaults to MCP runtime project.' },
        commands: {
          type: 'array',
          items: { type: 'string' },
          description: 'Allowlisted commands to run after patches. Max 5.',
        },
      },
      required: ['allowedFiles', 'pmApproved'],
    },
  },
  {
    name: 'request_context_compaction',
    description: 'Request context compaction when input exceeds budget. Agent can call this to compact active context safely. Returns compacted context summary.',
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'Reason for compaction request.' },
        targetRatio: { type: 'number', description: 'Target compression ratio (optional).' },
        preserve: { type: 'array', items: { type: 'string' }, description: 'Array of context sections to preserve (optional).' },
      },
      required: ['reason'],
    },
  },
];

function ok(id: number | string | null, result: unknown): JsonRpcResponse { return { jsonrpc: '2.0', id, result }; }
function err(id: number | string | null, code: number, message: string): JsonRpcResponse { return { jsonrpc: '2.0', id, error: { code, message } }; }

function projectSlugFromArgs(args: Record<string, unknown>): string {
  const slug = typeof args.projectSlug === 'string' ? args.projectSlug.trim() : '';
  return slug || PROJECT_SLUG;
}

function resolveProjectCwd(projectSlug: string): string {
  // Prefer sibling project root (../my-monorepo). Fall back to Hermes managed project folder.
  const sibling = resolve(HERMES_ROOT, '..', projectSlug);
  const managed = resolve(HERMES_ROOT, 'projects', projectSlug);
  // Do not use fs here; repo-tools will return null if not a git repo.
  return projectSlug === PROJECT_SLUG ? MONOREPO_ROOT : sibling || managed;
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

function registryGatePath(path: string, projectSlug: string): { blocked: boolean; reason?: string; classification?: unknown } {
  const idx = getRegistryIndex(HERMES_ROOT, projectSlug);
  const classification = lookupClassification(idx, path);
  const allowSensitive = (classification?.authorityLevel ?? 99) <= 2 && classification?.lifecycle === 'active';
  const blocked = isPathBlockedByClassification(classification, { allowSensitive });
  if (blocked) return { blocked: true, reason: 'blocked_by_registry', classification };
  return { blocked: false, classification };
}

function safeFilesList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => sanitizeRepoPath(String(item ?? ''))).filter(Boolean).slice(0, 50);
}

function chunkText(text: string, size: number): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
  return chunks;
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}


function hermesV2BaseUrl(): string {
  const bind = process.env.HERMES_V2_BIND && process.env.HERMES_V2_BIND !== '0.0.0.0' ? process.env.HERMES_V2_BIND : '127.0.0.1';
  const port = process.env.HERMES_V2_PORT || DEFAULTS.V2_PORT;
  return `http://${bind}:${port}`;
}

function heavyMcpRedirect(toolName: string, body: Record<string, unknown>): Record<string, unknown> {
  const endpoint = `${hermesV2BaseUrl()}/api/advisor/run`;
  const bodyJson = JSON.stringify(body);
  return {
    redirected: true,
    toolName,
    reason: 'Heavy composer/advisor pipeline must run through Hermes v2 runtime, not MCP stdio. MCP remains preflight/read-only bridge only.',
    endpoint,
    method: 'POST',
    body,
    pmApproved: body.pmApproved === true,
    note: 'Call endpoint with Authorization: Bearer $HERME...KEN, then poll /api/advisor/jobs/:jobId. Evidence/job state lives in Hermes v2, so MCP timeout cannot hide completed work.',
    curlCommand: `curl -s -X POST "${endpoint}" -H "Authorization: Bearer $HERMES_V2_API_TOKEN" -H "Content-Type: application/json" -d '${bodyJson}'`,
    executorUnlocked: body.pmApproved === true,
  };
}

function fallbackRolesFor(role: string): string[] {
  if (role === 'planner') return ['reviewer', 'audit', 'light'];
  if (role === 'architect') return ['light'];
  return [];
}

async function summarizeContextChunks(question: string, context: string, finalRole: string, chunkRole: string, chunkSize: number): Promise<{ context: string; chunks: number; failedChunks: number; chunkRole: string }> {
  const chunks = chunkText(context, chunkSize).slice(0, 8);
  const summaries: string[] = [];
  let failedChunks = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    const chunkQuestion = [
      `Ringkas chunk ${i + 1}/${chunks.length} untuk persiapan jawaban final role ${finalRole}.`,
      'Fokus: fakta, keputusan, risiko, dependency, blocker, dan evidence path.',
      'Jangan tambah klaim di luar context.',
      `Pertanyaan final: ${question.slice(0, 1200)}`,
    ].join('\n');
    const answer = await HERMES_LLM.chat(chunkQuestion, chunks[i], chunkRole as any);
    if (answer) summaries.push(`## Chunk ${i + 1}\n${answer}`);
    else failedChunks += 1;
  }
  return { context: summaries.join('\n\n') || context.slice(0, chunkSize), chunks: chunks.length, failedChunks, chunkRole };
}

async function handleToolCall(name: string, args: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case 'detect_signal': {
      const question = String(args.question ?? '').trim();
      if (!question) throw new Error('question is required');
      const mission = classifyMission(question, { projectSlug: PROJECT_SLUG });
      const route = routeTask({ userInput: question, mission, evidence: [], memoryHit: false });
      const result = detectSignal({ question, inputSize: question.length, mission, route, projectSlug: PROJECT_SLUG, sessionToken: 'mcp' });
      try {
        const { recordSignalDetection } = await import('./lib/audit-trail.js');
        const dbUrl = process.env.HERMES_DATABASE_URL || '';
        if (dbUrl) await recordSignalDetection({ databaseUrl: dbUrl, projectSlug: PROJECT_SLUG, sessionToken: 'mcp' }, result, question);
      } catch { /* audit non-blocking */ }
      return result;
    }
    case 'classify_project_context': {
      const question = String(args.question ?? '').trim();
      if (!question) throw new Error('question is required');
      const manualOverride = args.manualOverride as SubjectProject | undefined;
      return classifyProjectContext({ question, manualOverride: manualOverride ?? null });
    }
    case 'reconcile_high_risk': {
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
          hermesRoot: HERMES_ROOT,
          monorepoRoot: MONOREPO_ROOT,
          hermesMappingRoot: join(HERMES_ROOT, '..', 'hermes-mapping', 'mapping'),
          projectSlug: PROJECT_SLUG,
        }, 'project');
        const idx = getRegistryIndex(HERMES_ROOT, PROJECT_SLUG);
        normalizedHits = searchSources(question, sources, 12, idx);
      }
      return reconcileHighRisk({ question, hits: normalizedHits, monorepoRoot: MONOREPO_ROOT });
    }
    case 'task_index': {
      const idx = getTaskIndex({ hermesRoot: HERMES_ROOT, monorepoRoot: MONOREPO_ROOT });
      const summary = summarizeTaskIndex(idx);
      const mode = (typeof args.mode === 'string' ? args.mode : 'active').toLowerCase();
      const layer = (typeof args.layer === 'string' ? args.layer : 'all').toLowerCase();
      const statusFilter = typeof args.status === 'string' ? args.status : '';
      const q = typeof args.q === 'string' ? args.q.trim().toLowerCase() : '';
      const limit = Math.max(1, Math.min(100, Number(args.limit) || 20));
      const summaryBlock = {
        hermes: summary.hermes,
        smartpos: summary.smartpos,
        smartposActiveCount: summary.smartposActive.length,
        smartposDanglingCount: summary.smartposDangling.length,
        hermesActiveCount: idx.hermes.filter((r) => r.status === 'in_progress' || r.status === 'planned').length,
        duplicatesCount: idx.duplicates.length,
      };
      if (mode === 'summary') {
        return { mode: 'summary', summary: summaryBlock, hint: 'Pakai mode=active untuk lihat task aktif, mode=full untuk semua. Tambah q="kata" untuk filter.' };
      }
      const passQ = (r: { id: string; title: string; rawStatus: string }) => !q || r.id.toLowerCase().includes(q) || r.title.toLowerCase().includes(q) || r.rawStatus.toLowerCase().includes(q);
      const passStatus = (r: { status: string }) => !statusFilter || r.status === statusFilter;
      const slim = (r: any) => ({ id: r.id, title: r.title, status: r.status, rawStatus: r.rawStatus, owner: r.owner, layer: r.layer, recommended: r.recommended });
      if (mode === 'full') {
        // FIX: limit per layer = limit / 2 supaya tidak truncated salah satu layer
        const perLayerLimit = Math.max(1, Math.floor(limit / 2));
        const hermesList = (layer === 'smartpos' ? [] : idx.hermes).filter(passStatus).filter(passQ).slice(0, perLayerLimit).map(slim);
        const smartposList = (layer === 'hermes' ? [] : idx.smartpos).filter(passStatus).filter(passQ).slice(0, perLayerLimit).map(slim);
        return { mode: 'full', summary: summaryBlock, hermes: hermesList, smartpos: smartposList, duplicates: idx.duplicates, filters: { status: statusFilter || null, layer, q: q || null, limit }, truncated: { hermes: idx.hermes.length > hermesList.length, smartpos: idx.smartpos.length > smartposList.length } };
      }
      // default: active (in_progress + planned), token-light
      // FIX: limit per layer = limit / 2 supaya tidak truncated salah satu layer
      const perLayerLimit = Math.max(1, Math.floor(limit / 2));
      const hermesActive = (layer === 'smartpos' ? [] : idx.hermes).filter((r) => r.status === 'in_progress' || r.status === 'planned').filter(passQ).slice(0, perLayerLimit).map(slim);
      const smartposActive = (layer === 'hermes' ? [] : summary.smartposActive).filter(passQ).slice(0, perLayerLimit).map(slim);
      return { mode: 'active', summary: summaryBlock, hermesActive, smartposActive, hint: q ? null : 'Hasil disaring ke task aktif (in_progress + planned). Pakai mode=full untuk semua, atau q="kata" untuk filter.' };
    }
    case 'registry_lookup': {
      const path = String(args.path ?? '').trim();
      if (!path) throw new Error('path is required');
      const idx = getRegistryIndex(HERMES_ROOT, PROJECT_SLUG);
      const entry = lookupRegistry(idx, path);
      const classification = lookupClassification(idx, path);
      const allowSensitive = (classification?.authorityLevel ?? 99) <= 2 && classification?.lifecycle === 'active';
      const blocked = isPathBlockedByClassification(classification, { allowSensitive });
      return { entry, classification, blocked, hardBlocks: idx.hardBlocks };
    }
    case 'retrieval_failure_message': {
      const question = String(args.question ?? '').trim();
      const manualOverride = args.manualOverride as SubjectProject | undefined;
      const ctx = classifyProjectContext({ question, manualOverride: manualOverride ?? null });
      return { message: projectContextRetrievalFailureMessage(ctx), context: ctx };
    }
    case 'posture_footer': {
      const question = String(args.question ?? '').trim();
      const manualOverride = args.manualOverride as SubjectProject | undefined;
      const ctx = classifyProjectContext({ question, manualOverride: manualOverride ?? null });
      return { footer: formatProjectContextFooter(ctx), context: ctx };
    }
    // Stage F
    case 'action_gate': {
      const action = String(args.action ?? '').trim();
      if (!action) throw new Error('action is required');
      const verdict = actionGate(action, { flowBriefs: FLOW_BRIEFS, flowFromText });
      return { verdict: verdict ?? 'no_match', input: action };
    }
    case 'mission_boundary_check': {
      const question = String(args.question ?? '').trim();
      if (!question) throw new Error('question is required');
      const m = classifyMission(question, { projectSlug: PROJECT_SLUG });
      return m;
    }
    case 'runtime_state': {
      return runtimeStateSummary();
    }
    // Stage G
    case 'quiet_decision_lookup': {
      const question = String(args.question ?? '').trim();
      if (!question) throw new Error('question is required');
      try {
        const persona = buildPmPersona(HERMES_ROOT);
        const quiet = quietMatchFor(question, persona);
        if (!quiet) return { match: null };
        return { match: { id: quiet.decision.id, source: quiet.decision.source, status: quiet.decision.status ?? null, text: quiet.text } };
      } catch (e) {
        return { match: null, error: (e as Error)?.message };
      }
    }
    case 'code_index_summary': {
      const code = getCodeIndex(MONOREPO_ROOT);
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
    }
    case 'registry_overview': {
      const idx = getRegistryIndex(HERMES_ROOT, PROJECT_SLUG);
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
    }
    case 'list_briefs': {
      return Object.entries(FLOW_BRIEFS).map(([key, v]) => ({
        topic: key,
        label: v.label,
        file: v.file,
        aliases: FLOW_ALIASES[key]?.source ?? null,
      }));
    }
    // Stage H
    case 'governance_memory_search': {
      const query = String(args.query ?? '').trim();
      if (!query) throw new Error('query is required');
      const limit = Math.max(1, Math.min(20, Number(args.limit ?? 8)));
      const sources = searchSourcesForTopic({
        hermesRoot: HERMES_ROOT,
        monorepoRoot: MONOREPO_ROOT,
        hermesMappingRoot: join(HERMES_ROOT, '..', 'hermes-mapping', 'mapping'),
        projectSlug: PROJECT_SLUG,
      }, 'project');
      const idx = getRegistryIndex(HERMES_ROOT, PROJECT_SLUG);
      const all = searchSources(query, sources, limit * 2, idx);
      // Authority-only: drop unverified; prefer canonical/code/curated/governance/reference.
      const authoritative = all.filter((h) => h.trust !== 'unverified').slice(0, limit);
      return {
        query,
        confidence: aggregateConfidence(authoritative),
        hits: authoritative.map((h) => ({ path: h.path, trust: h.trust, score: h.score, snippet: h.snippet.slice(0, 600) })),
        previewContext: buildContext(authoritative, 4000, { meta: false }),
      };
    }
    // Stage I
    case 'critique_answer': {
      const question = String(args.question ?? '').trim();
      const answer = String(args.answer ?? '').trim();
      if (!question || !answer) throw new Error('question and answer are required');
      const iterations = Math.max(0, Math.min(5, Number(args.iterations ?? 1)));
      const sources = searchSourcesForTopic({
        hermesRoot: HERMES_ROOT,
        monorepoRoot: MONOREPO_ROOT,
        hermesMappingRoot: join(HERMES_ROOT, '..', 'hermes-mapping', 'mapping'),
        projectSlug: PROJECT_SLUG,
      }, 'project');
      const idx = getRegistryIndex(HERMES_ROOT, PROJECT_SLUG);
      const hits = searchSources(question, sources, 10, idx);
      const baseConfidence = aggregateConfidence(hits);
      const report = critique({ question, answer, hits, iterations, baseConfidence });
      return { ...report, baseConfidence, hitCount: hits.length };
    }
    case 'synthesize_with_role': {
      const question = String(args.question ?? '').trim();
      const role = String(args.role ?? '').trim();
      if (!question || !role) throw new Error('question and role are required');
      if (!HERMES_LLM_ROLES.includes(role)) throw new Error(`role must be one of ${HERMES_LLM_ROLES.join(', ')}`);
      if (!HERMES_LLM.hasConfig()) throw new Error('Hermes LLM config (config/hermes-llm.json) not loaded');
      // F0 triage gate: small-talk bypass LLM (reuse small-talk.ts, deterministik)
      if (isSmallTalk(question)) {
        return {
          role,
          model: HERMES_LLM.modelFor(role as any),
          answer: 'Halo! Saya Hermes Assistant. Ada yang bisa saya bantu terkait project?',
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
          hermesRoot: HERMES_ROOT,
          monorepoRoot: MONOREPO_ROOT,
          hermesMappingRoot: join(HERMES_ROOT, '..', 'hermes-mapping', 'mapping'),
          projectSlug: PROJECT_SLUG,
        }, 'project');
        const idx = getRegistryIndex(HERMES_ROOT, PROJECT_SLUG);
        const hits = searchSources(question, sources, 8, idx);
        const budgetChars = role === 'planner' ? 48000 : (role === 'architect' ? 60000 : 24000);
        context = buildContext(hits, budgetChars, { meta: false }) || 'No internal context found.';
        // Memory recall: append past knowledge if available
        const dbUrl = process.env.HERMES_DATABASE_URL || '';
        if (dbUrl) {
          try {
            const memoryDeps = { databaseUrl: dbUrl, projectSlug: PROJECT_SLUG, topic: 'project', minTrustTier: trustTier('promoted') };
            const memoryHit = await recallMemory(memoryDeps, question);
            if (memoryHit) {
              context += '\n\n## Memory Recall\n' + `Topic: ${memoryHit.topic}\nQ: ${memoryHit.question}\nA: ${memoryHit.answer}`;
            }
          } catch { /* silently skip if DB fails */ }
        }
        if (args.includePriorWork === true) {
          const priorWork = scanPriorWork(HERMES_ROOT, question);
          if (priorWork.length) {
            context += '\n\n## Prior Work\n' + priorWork.map(p => `- ${p.source}: ${p.line}`).join('\n');
          }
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
      let answer = await HERMES_LLM.chat(question, context, role as any);
      const fallbackTried: string[] = [];
      const fallbackEnabled = args.disableFallback !== true;
      if (!answer && fallbackEnabled) {
        for (const candidate of fallbackRolesFor(role)) {
          fallbackTried.push(candidate);
          const fallbackAnswer = await HERMES_LLM.chat(question, context, candidate as any);
          if (fallbackAnswer) {
            answer = fallbackAnswer;
            usedRole = candidate;
            break;
          }
        }
      }
      const latencyMs = Date.now() - startTime;
      const model = HERMES_LLM.modelFor(usedRole as any);
      
      const chunkingSignal = (() => {
        if (!chunkInfo) return null;
        const originalChars = originalContextLength;
        const chunkCount = chunkInfo.chunks;
        const estimatedTimeSec = chunkCount * 15; // 15s per chunk
        const cost = chunkCount <= 2 ? 'low' : chunkCount <= 4 ? 'medium' : 'high';
        return {
          active: true,
          chunks: chunkCount,
          originalChars,
          chunkSize: chunkSize,
          estimatedTime: `${estimatedTimeSec}s`,
          cost,
          suggestion: cost === 'high' 
            ? 'Context > 100k. Consider narrowing scope or disabling includePriorWork.'
            : cost === 'medium'
            ? 'Context > 40k. Chunking active for stability.'
            : 'Chunking active for large context.',
          autoAction: cost === 'high' && args.includePriorWork === true
            ? { type: 'reduce_scope', action: 'retry_with_includePriorWork_false', reason: 'Large context caused heavy chunking. Prior work added significant overhead.' }
            : null,
        };
      })();
      const inputTokensEst = Math.round((question.length + context.length) / 4);
      const outputLength = answer?.length || 0;
      const outputTokensEst = Math.round(outputLength / 4);
      const status = answer ? 'ok' : 'error';
      
      // Record token usage for tracking
      recordLlmMetric({
        role: usedRole,
        model,
        provider: 'hermes-composer',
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
        tokens: {
          inputTokensEst,
          outputTokensEst,
          totalTokensEst: inputTokensEst + outputTokensEst,
        },
        latencyMs,
      };
    }
    case 'record_answer_learning': {
      const question = String(args.question ?? '').trim();
      const answer = String(args.answer ?? '').trim();
      const source = String(args.source ?? 'nous').trim() || 'nous';
      if (!question || !answer) throw new Error('question and answer are required');
      const sources = searchSourcesForTopic({
        hermesRoot: HERMES_ROOT,
        monorepoRoot: MONOREPO_ROOT,
        hermesMappingRoot: join(HERMES_ROOT, '..', 'hermes-mapping', 'mapping'),
        projectSlug: PROJECT_SLUG,
      }, 'project');
      const idx = getRegistryIndex(HERMES_ROOT, PROJECT_SLUG);
      const hits = searchSources(question, sources, 10, idx);
      const baseConfidence = aggregateConfidence(hits);
      const report = critique({ question, answer, hits, iterations: 0, baseConfidence });
      const deps = { databaseUrl: process.env.HERMES_DATABASE_URL || '', projectSlug: PROJECT_SLUG, topic: 'project' as const };
      let stored = false;
      if (report.verdict !== 'discuss_further' && report.confidence >= 50) {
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
        stored = Boolean(process.env.HERMES_DATABASE_URL);
      } else {
        await storeFeedback(deps, { question, priorAnswer: answer, feedbackType: 'reject', detail: `record_answer_learning rejected: ${report.verdict}/${report.confidence}` });
      }
      return { stored, source, critique: report, baseConfidence, hitCount: hits.length, memoryConfigured: Boolean(process.env.HERMES_DATABASE_URL) };
    }
    case 'llm_models': {
      const roles: Record<string, string> = {};
      for (const r of HERMES_LLM_ROLES) roles[r] = HERMES_LLM.modelFor(r as any);
      return { hasConfig: HERMES_LLM.hasConfig(), roles };
    }
    case 'compose_context': {
      const question = String(args.question ?? '').trim();
      if (!question) throw new Error('question is required');
      const role = (typeof args.role === 'string' ? args.role : 'planner') as ContextPackRole;
      // Use async version with timeout guard to prevent MCP from hanging on slow file I/O.
      const pack = await buildContextPackAsync({
        hermesRoot: HERMES_ROOT,
        monorepoRoot: MONOREPO_ROOT,
        hermesMappingRoot: join(HERMES_ROOT, '..', 'hermes-mapping', 'mapping'),
        projectSlug: PROJECT_SLUG,
        userInput: question,
        role,
      });
      const route = routeTask({ userInput: question, mission: pack.mission.classification, evidence: pack.evidence.hits, memoryHit: false });
      const suggestedModel = route.primaryRole ? HERMES_LLM.modelFor(route.primaryRole as any) : null;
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
          note: process.env.HERMES_P003_OPEN === 'true'
            ? 'Read-only routing plan. P-003 OPEN — execution allowed with review gate. Full pipeline active: architect -> planner -> executor -> reviewer -> audit.'
            : 'Read-only routing plan. Execution stays BLOCKED (P-003); call synthesize_with_role(role) for the actual answer. When context is needed, pass `context` from this response to synthesize_with_role.',
        };
    }
    case 'project_brief': {
      const idx = getTaskIndex({ hermesRoot: HERMES_ROOT, monorepoRoot: MONOREPO_ROOT });
      const limit = Math.max(1, Math.min(10, Number(args.limit) || 5));
      const brief = buildProjectBrief(idx, limit);
      const formatted = formatProjectBrief(brief);
      return {
        mode: 'project_brief',
        summary: brief.summary,
        formatted: formatted,
        stats: {
          activeCount: brief.activeCount,
          waitingPmCount: brief.waitingPmCount,
          actionableCount: brief.actionableCount,
          blockedCount: brief.blockedCount,
          uncategorizedCount: brief.uncategorizedCount,
        },
        topTasks: brief.topTasks,
        note: 'Hermes pre-processed task summary. Nous tinggal presentasi dengan bahasa natural. Jauh lebih hemat dari task_index(mode=full).',
      };
    }
    // ========================================
    // TOPIC-0 Phase 3: Repo Tool Handlers
    // ========================================
    case 'repo_status': {
      const slug = projectSlugFromArgs(args);
      const cwd = resolveProjectCwd(slug);
      const status = repoStatus(cwd);
      return { projectSlug: slug, cwd, status: status ?? null };
    }
    case 'repo_diff_stat': {
      const slug = projectSlugFromArgs(args);
      const base = typeof args.base === 'string' ? args.base.trim() : undefined;
      const cwd = resolveProjectCwd(slug);
      const stat = repoDiffStat(cwd, base);
      return { projectSlug: slug, base: base || 'HEAD', stat: stat ?? null };
    }
    case 'repo_diff_files': {
      const slug = projectSlugFromArgs(args);
      const base = typeof args.base === 'string' ? args.base.trim() : undefined;
      const cwd = resolveProjectCwd(slug);
      const files = repoDiffFiles(cwd, base);
      return { projectSlug: slug, base: base || 'HEAD', files: files ?? [] };
    }
    case 'repo_diff_hunks': {
      const slug = projectSlugFromArgs(args);
      const files = safeFilesList(args.files);
      const maxLines = Math.max(1, Math.min(1000, Number(args.maxLines) || 200));
      const cwd = resolveProjectCwd(slug);
      const hunks = repoDiffHunks(cwd, files.length ? files : undefined, maxLines);
      return { projectSlug: slug, files, maxLines, hunks: hunks ?? [] };
    }
    case 'repo_show_commit': {
      const slug = projectSlugFromArgs(args);
      const hash = String(args.hash ?? '').trim();
      if (!hash) throw new Error('hash is required');
      const cwd = resolveProjectCwd(slug);
      const commit = repoShowCommit(cwd, hash);
      return { projectSlug: slug, hash, commit: commit ?? null };
    }
    case 'repo_recent_commits': {
      const slug = projectSlugFromArgs(args);
      const limit = Math.max(1, Math.min(50, Number(args.limit) || 10));
      const cwd = resolveProjectCwd(slug);
      const commits = repoRecentCommits(cwd, limit);
      return { projectSlug: slug, limit, commits: commits ?? [] };
    }
    case 'repo_read_file': {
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
    }
    case 'repo_search': {
      const slug = projectSlugFromArgs(args);
      const query = String(args.query ?? '').trim();
      if (!query) throw new Error('query is required');
      const limit = Math.max(1, Math.min(200, Number(args.limit) || 50));
      const cwd = resolveProjectCwd(slug);
      const results = repoSearch(cwd, query);
      const hits = (results ?? []).slice(0, limit);
      return { projectSlug: slug, query, limit, hits, total: (results ?? []).length };
    }
    case 'composer_chain': {
      const question = String(args.question ?? '').trim();
      if (!question) throw new Error('question is required');
      const role = (typeof args.role === 'string' ? args.role : 'planner') as ContextPackRole;
      const caseId = typeof args.caseId === 'string' ? args.caseId.trim() : undefined;
      const dbUrl = process.env.HERMES_DATABASE_URL || '';
      const result = await runComposerChain({
        llm: HERMES_LLM,
        artifactRegistry: ARTIFACT_REGISTRY,
        hermesRoot: HERMES_ROOT,
        monorepoRoot: MONOREPO_ROOT,
        projectSlug: PROJECT_SLUG,
        databaseUrl: dbUrl,
      }, { question, role, caseId });
      return {
        caseId: result.caseId,
        role: result.role,
        status: result.status,
        output: result.output ? { summary: result.output.summary.slice(0, 600), evidenceCount: result.output.evidenceLinks.length } : null,
        suggestedNext: result.suggestedNext,
        reasoning: result.reasoning,
        evidenceGaps: result.evidenceGaps,
        canGoToExecution: result.canGoToExecution,
        requiresPmApproval: result.requiresPmApproval,
        pmNote: result.pmNote,
        nextAction: result.suggestedNext.length
          ? 'PM decide: ' + result.suggestedNext.map(r => 'composer_chain(role=' + r + ', caseId=' + result.caseId + ')').join(' | ')
          : 'No further role needed. promote_to_evidence(caseId) if ready.',
      };
    }
    case 'parallel_composer_chain': {
      const question = String(args.question ?? '').trim();
      if (!question) throw new Error('question is required');
      const mode = (typeof args.mode === 'string' ? args.mode : 'team_review') as 'team_review' | 'execution';
      const pmApproved = args.pmApproved === true;
      const projectSlug = projectSlugFromArgs(args);
      
      // Redirect only if NOT pmApproved AND NOT allowMcpHeavy (internal flag)
      // When pmApproved=true, run locally — MCP process IS Hermes runtime
      if (!pmApproved && args.allowMcpHeavy !== true) {
        const roles = Array.isArray(args.roles) && args.roles.length > 0
          ? args.roles.map((r: unknown) => String(r)).filter(Boolean)
          : (mode === 'team_review' ? ['reviewer', 'audit', 'qa'] : ['architect', 'planner', 'reviewer', 'audit']);
        return heavyMcpRedirect('parallel_composer_chain', { 
          input: question, 
          mode, 
          roles, 
          parallel: true, 
          source: `mcp-${projectSlug}`,
          projectSlug,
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
        });
      }
      const evidenceModeRaw = String(args.evidenceMode ?? 'packet_only');
      const evidenceMode = ['packet_only', 'project_evidence', 'hybrid'].includes(evidenceModeRaw)
        ? evidenceModeRaw as 'packet_only' | 'project_evidence' | 'hybrid'
        : 'packet_only';
      const timeoutMs = clampNumber(args.timeoutMs, 45_000, 5_000, 180_000);
      const staggerMs = clampNumber(args.staggerMs, 2_000, 0, 30_000);
      const maxRetries = clampNumber(args.maxRetries, 0, 0, 3);
      const enableFallback = args.enableFallback !== false;
      const maxContextChars = clampNumber(args.maxContextChars, evidenceMode === 'packet_only' ? 8_000 : 24_000, 1_000, 60_000);

      // Determine roles from args or mode defaults
      let roles: string[];
      if (Array.isArray(args.roles) && args.roles.length > 0) {
        roles = args.roles.map((r: unknown) => String(r)).filter(Boolean);
      } else {
        roles = mode === 'team_review'
          ? ['reviewer', 'audit', 'qa']
          : ['architect', 'planner', 'reviewer', 'audit'];
      }

      // Read parallel model mapping from config
      const configPath = join(HERMES_ROOT, 'config', 'hermes-llm.json');
      let parallelConfig: Record<string, string[]> = {};
      try {
        if (existsSync(configPath)) {
          const configJson = JSON.parse(readFileSync(configPath, 'utf8'));
          if (configJson.parallel && configJson.parallel.roles) {
            parallelConfig = configJson.parallel.roles;
          }
        }
      } catch { /* fallback */ }

      // Build model mapping — each role gets a DIFFERENT model (spread load)
      const modelMapping: Record<string, string> = {};
      const modelFallbacks: Record<string, string[]> = {};
      const usedModels = new Set<string>();
      for (let i = 0; i < roles.length; i++) {
        const role = roles[i];
        const roleModels = parallelConfig[role] || [];
        // Pick first unused model for this role to avoid duplicate backends
        let picked = 'Op/deepseek-v4-flash';
        for (const candidate of roleModels) {
          if (!usedModels.has(candidate)) {
            picked = candidate;
            break;
          }
        }
        // Fallback: if all candidates used, pick by index
        if (usedModels.has(picked)) {
          picked = roleModels[i % roleModels.length] || 'Op/deepseek-v4-flash';
        }
        usedModels.add(picked);
        modelMapping[role] = picked;
        modelFallbacks[role] = roleModels.filter((candidate) => candidate !== picked);
      }

      const dbUrl = process.env.HERMES_DATABASE_URL || '';
      const caseId = ARTIFACT_REGISTRY.createCase(question, PROJECT_SLUG);

      let sharedContext: string | undefined;
      if (evidenceMode !== 'packet_only') {
        try {
          const sharedPack = buildContextPack({
            hermesRoot: HERMES_ROOT,
            monorepoRoot: MONOREPO_ROOT,
            hermesMappingRoot: join(HERMES_ROOT, '..', 'hermes-mapping', 'mapping'),
            projectSlug: PROJECT_SLUG,
            userInput: question,
            role: 'general',
          });
          sharedContext = (sharedPack.context.trimmed?.context || '').slice(0, maxContextChars);
        } catch { /* fall back to per-role context */ }
      }

      // Run all roles in parallel
      const chainResults = await runParallelComposerChain({
        llm: HERMES_LLM,
        artifactRegistry: ARTIFACT_REGISTRY,
        hermesRoot: HERMES_ROOT,
        monorepoRoot: MONOREPO_ROOT,
        projectSlug: PROJECT_SLUG,
        databaseUrl: dbUrl,
      }, {
        question,
        role: 'planner',
        caseId,
        evidenceMode,
        maxContextChars,
        context: sharedContext,
      }, roles as any, false, modelMapping, modelFallbacks, {
        timeoutMs,
        staggerMs,
        maxRetries,
        enableFallback,
      });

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
      
      // Quality metrics for monitoring
      const qualityMetrics = {
        evaluations: Object.fromEntries(qualityEvaluations),
        lowQualityRoles,
        averageScore: qualityEvaluations.size > 0
          ? Array.from(qualityEvaluations.values()).reduce((sum, e) => sum + e.score, 0) / qualityEvaluations.size
          : 0,
      };

      // Aggregate results
      const aggregated = aggregateResults(caseId, mode, chainResults);

      // Conflict check
      const resolution = resolveConflicts(aggregated);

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
          execution: { evidenceMode, timeoutMs, staggerMs, maxRetries, enableFallback, maxContextChars, sharedContext: Boolean(sharedContext), sharedContextChars: sharedContext?.length ?? 0 },
          quality: qualityMetrics,
          aggregated: aggregated.merged,
          resolution,
          roleStatuses: chainResults.map(r => ({
            role: r.role,
            status: r.status,
            actualModel: r.actualModel ?? null,
            attemptedModels: r.attemptedModels ?? [],
            elapsedMs: r.elapsedMs ?? null,
            fallbackUsed: r.fallbackUsed ?? false,
          })),
        }),
        summary: [
          `Parallel composer aggregate (${mode})`,
          `Verdict: ${aggregated.merged.verdict}`,
          `Confidence: ${aggregated.merged.confidence}`,
          `Resolution: ${resolution.verdict}`,
          `PM decision required: ${resolution.requiresPmDecision ? 'yes' : 'no'}`,
          '',
          '## Role Statuses',
          ...chainResults.map(r => `- ${r.role}: ${r.status}${r.actualModel ? ` (${r.actualModel})` : ''} — ${r.reasoning || r.output?.summary?.slice(0, 160) || 'no summary'}`),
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
      ARTIFACT_REGISTRY.registerArtifact(aggregateArtifact);

      return {
        caseId,
        mode,
        roles,
        modelMapping,
        modelFallbacks,
        execution: { evidenceMode, timeoutMs, staggerMs, maxRetries, enableFallback, maxContextChars, sharedContext: Boolean(sharedContext), sharedContextChars: sharedContext?.length ?? 0 },
        results: chainResults.map(r => ({
          role: r.role,
          status: r.status,
          summary: r.output?.summary?.slice(0, 400) || null,
          confidence: r.output?.summary ? 'see evidence' : 'N/A',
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
          promotable: true,
          promotionTool: `promote_to_evidence(caseId=${caseId})`,
        },
        nextAction: resolution.resolved
          ? 'PM approve: all roles agree. promote_to_evidence(caseId) if ready.'
          : 'Conflict detected. PM review required.',
      };
    }
    case 'pm_approve_next_role': {
      const caseId = String(args.caseId ?? '').trim();
      if (!caseId) throw new Error('caseId is required');
      const beforeManifest = ARTIFACT_REGISTRY.getCase(caseId);
      ARTIFACT_REGISTRY.approveNextRole(caseId);
      const manifest = ARTIFACT_REGISTRY.getCase(caseId);
      try {
        const dbUrl = process.env.HERMES_DATABASE_URL || '';
        if (dbUrl && beforeManifest) {
          const { recordPmOverrideEvent } = await import('./lib/audit-trail.js');
          await recordPmOverrideEvent({ databaseUrl: dbUrl, projectSlug: PROJECT_SLUG, sessionToken: 'mcp' }, {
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
    }
    case 'promote_to_evidence': {
      const caseId = String(args.caseId ?? '').trim();
      if (!caseId) throw new Error('caseId is required');
      const dbUrl = process.env.HERMES_DATABASE_URL || '';
      const memoryDeps = dbUrl ? { databaseUrl: dbUrl, projectSlug: PROJECT_SLUG } : undefined;
      const result = await ARTIFACT_REGISTRY.promoteToEvidence(caseId, memoryDeps);
      if (!result) throw new Error('Promotion failed. Case must be complete.');
      return {
        caseId,
        evidencePath: result.evidencePath,
        hermesV2Injected: result.hermesV2Injected,
        promoted: true,
        memory: { inserted: result.inserted, superseded: result.superseded },
        manifest: { status: result.manifest.status, promotedAt: result.manifest.promotedAt, artifactCount: result.manifest.artifacts.length },
        note: result.hermesV2Injected
          ? 'Evidence disimpan ke Hermes v2 memory. RecallMemory dan compose_context akan membaca di sesi berikutnya.'
          : 'Evidence disalin ke file. Hermes v2 memory tidak bisa di-inject (databaseUrl missing).',
      };
    }
    case 'governance_health_check': {
      const question = String(args.question ?? 'Hermes governance health check').trim();
      const dbUrl = process.env.HERMES_DATABASE_URL || '';
      const { getCacheStats } = await import('./lib/compression-cache.js');
      const cache = getCacheStats();
      const mem = dbUrl ? await memoryStats({ databaseUrl: dbUrl, projectSlug: PROJECT_SLUG, topic: 'hermes_meta' }, { limit: 5 }) : null;
      const recalled = dbUrl ? await recallMemory({ databaseUrl: dbUrl, projectSlug: PROJECT_SLUG, topic: 'hermes_meta', allowUnknownFallback: true, minTrustTier: trustTier('llm_general') }, question) : null;
      const pack = buildContextPack({
        hermesRoot: HERMES_ROOT,
        monorepoRoot: MONOREPO_ROOT,
        hermesMappingRoot: join(HERMES_ROOT, '..', 'hermes-mapping', 'mapping'),
        projectSlug: PROJECT_SLUG,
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
    }
    case 'executor_pool': {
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
      const safeExecutor = args.safeExecutor === true;
      const commands = Array.isArray(args.commands) ? args.commands.filter((v: any) => typeof v === 'string').slice(0, 5) as string[] : [];
      const workerTools = Array.isArray(args.workerTools) ? args.workerTools.filter((v: any) => v === 'opencode' || v === 'claude-code').slice(0, 2) as any : undefined;
      const projectSlug = typeof args.projectSlug === 'string' && args.projectSlug.trim()
        ? args.projectSlug.trim().slice(0, 80)
        : PROJECT_SLUG;
      return runExecutorPool({
        task,
        patches,
        allowedFiles,
        pmApproved,
        approvalScope,
        safeExecutor,
        commands,
        repoRoot: MONOREPO_ROOT,
        hermesRoot: HERMES_ROOT,
        projectSlug,
        externalWorkers: args.externalWorkers === true,
        workerCount: typeof args.workerCount === 'number' ? args.workerCount : undefined,
        workerTools,
      });
    }
    case 'request_context_compaction': {
      const reason = String(args.reason ?? '').trim();
      if (!reason) throw new Error('reason is required');
      const targetRatio = typeof args.targetRatio === 'number' ? args.targetRatio : undefined;
      const preserve = Array.isArray(args.preserve) ? args.preserve.filter((s: unknown) => typeof s === 'string') : [];
      const activeContext = [
        `reason=${reason}`,
        `targetRatio=${targetRatio ?? 'default'}`,
        `preserve=${preserve.join(', ')}`,
        `project=${PROJECT_SLUG}`,
        `runtime=mcp`,
      ].join('\n');
      const { requestContextCompaction } = await import('./lib/context-budget.js');
      const result = requestContextCompaction(activeContext, { reason, targetRatio, preserve });
      return {
        requested: true,
        reason,
        targetRatio,
        preserve,
        status: result.compacted ? 'compacted' : 'accepted',
        result,
        note: result.compacted
          ? 'MCP-local context payload compacted. Host agent/runtime must apply returned summary to active model context.'
          : 'Compaction request accepted. Current MCP-local payload already within budget; host agent/runtime may still compact outer conversation context.',
      };
    }
    default:
      throw new Error(`unknown tool: ${name}`);
  }
}

function asMcpContent(result: unknown): { content: Array<{ type: 'text'; text: string }>; isError?: boolean } {
  return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
}

function questionFromArgs(args: Record<string, unknown>): string {
  const raw = typeof args.question === 'string'
    ? args.question
    : typeof args.query === 'string'
      ? args.query
      : typeof args.action === 'string'
        ? args.action
        : JSON.stringify(args).slice(0, 4000);
  return raw.trim();
}

function enforceSignalToolPolicy(name: string, args: Record<string, unknown>): { allowed: true } | { allowed: false; reason: string; signal: ReturnType<typeof detectSignal> } {
  if (name === 'detect_signal' || name === 'request_context_compaction') return { allowed: true };
  // G-005: PM override bypasses signal-tier heuristic gate
  if (args.pmApproved === true) return { allowed: true };
  const question = questionFromArgs(args) || name;
  const mission = classifyMission(question, { projectSlug: PROJECT_SLUG });
  const route = routeTask({ userInput: question, mission, evidence: [], memoryHit: false });
  const signal = detectSignal({ question, inputSize: question.length, mission, route, projectSlug: PROJECT_SLUG, sessionToken: 'mcp-preflight' });
  const policy = deriveToolPolicy(signal);
  if (!policy.allows(name)) {
    return { allowed: false, reason: formatPolicyRefusal(name, signal.tier), signal };
  }
  return { allowed: true };
}

async function dispatch(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
  const id = req.id ?? null;
  const method = req.method;
  if (!method) return err(id, -32600, 'invalid request: missing method');
  if (method === 'initialize') {
    return ok(id, { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: SERVER_INFO });
  }
  if (method === 'initialized' || method === 'notifications/initialized') {
    return null; // notification, no response
  }
  if (method === 'tools/list') {
    return ok(id, { tools: TOOLS });
  }
  if (method === 'tools/call') {
    const name = String((req.params?.name ?? ''));
    const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
    try {
      const policy = enforceSignalToolPolicy(name, args);
      if (!policy.allowed) {
        return ok(id, {
          content: [{
            type: 'text',
            text: JSON.stringify({ blocked: true, reason: policy.reason, signal: policy.signal }, null, 2),
          }],
          isError: true,
        });
      }
      const result = await handleToolCall(name, args);
      // G-004: Tool output budget guard
      const resultText = JSON.stringify(result, null, 2);
      const { checkToolOutputBudget, formatToolOutputCheck } = await import('./lib/context-budget.js');
      const check = checkToolOutputBudget(resultText, name);
      
      if (check.action === 'pass') {
        return ok(id, asMcpContent(result));
      } else if (check.action === 'summarize') {
        // Return summarized version with artifact pointer
        return ok(id, { 
          content: [{ 
            type: 'text', 
            text: check.summary || resultText.slice(0, 12_000) + '\n\n[...output truncated...]' 
          }],
          metadata: { 
            originalSize: check.chars, 
            action: 'summarized',
            tool: name,
            artifactPath: check.artifactPath 
          }
        });
      } else if (check.action === 'artifact_only') {
        // >30K: Only artifact pointer, no raw content
        return ok(id, { 
          content: [{ 
            type: 'text', 
            text: check.summary || `Output stored as artifact (${check.chars.toLocaleString()} chars). Use artifact retrieval.` 
          }],
          metadata: { 
            originalSize: check.chars, 
            action: 'artifact_only',
            tool: name,
            artifactPath: check.artifactPath 
          }
        });
      } else {
        // Fallback (should not reach here)
        return ok(id, { 
          content: [{ 
            type: 'text', 
            text: `Error: Tool output too large (${check.chars.toLocaleString()} chars). Use more specific query or increase limit.` 
          }], 
          isError: true 
        });
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return ok(id, { content: [{ type: 'text', text: `Error: ${message}` }], isError: true });
    }
  }
  if (method === 'shutdown') {
    return ok(id, null);
  }
  return err(id, -32601, `method not found: ${method}`);
}

async function main() {
  process.stdin.setEncoding('utf8');
  let buffer = '';
  let chain: Promise<void> = Promise.resolve();
  let pending = 0;
  let ended = false;

  const enqueue = (line: string) => {
    pending += 1;
    chain = chain.then(async () => {
      let req: JsonRpcRequest;
      try { req = JSON.parse(line) as JsonRpcRequest; }
      catch {
        process.stdout.write(JSON.stringify(err(null, -32700, 'parse error')) + '\n');
        return;
      }
      try {
        const res = await dispatch(req);
        if (res) process.stdout.write(JSON.stringify(res) + '\n');
      } catch (e) {
        process.stdout.write(JSON.stringify(err(req.id ?? null, -32603, (e as Error)?.message ?? 'internal error')) + '\n');
      }
    }).finally(() => {
      pending -= 1;
      // Only exit once stdin closed AND all in-flight requests resolved.
      if (ended && pending === 0) process.exit(0);
    });
  };

  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) enqueue(line);
    }
  });
  process.stdin.on('end', () => {
    const rest = buffer.trim();
    if (rest) enqueue(rest);
    ended = true;
    // If nothing pending, exit after the microtask queue drains.
    if (pending === 0) chain.then(() => process.exit(0));
  });
  // Announce on stderr so Nous can show the agent picked us up; stdout is reserved for JSON-RPC.
  process.stderr.write(`hermes-mcp ready (project=${PROJECT_SLUG}, root=${HERMES_ROOT})\n`);
}

main().catch((e) => { process.stderr.write('hermes-mcp fatal: ' + (e?.message ?? String(e)) + '\n'); process.exit(1); });
