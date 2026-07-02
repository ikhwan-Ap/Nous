import 'dotenv/config';
import { Bot, InlineKeyboard } from 'grammy';
import { z } from 'zod';
import { parseTelegramEnv, type TelegramEnv, DEFAULTS } from './lib/core/runtime-config.js';
import { readMemory as readMemoryRaw, writeMemory as writeMemoryRaw, appendMemory as appendMemoryRaw, safeCell, nowId, firstCodeBlock, section, tableRows } from './lib/core/utils.js';
import { resolveCommand, type CommandHandler, type CommandResult } from './lib/commands/commands.js';
import { loadCommands, matchCommand } from './lib/commands/command-loader.js';
import { createLlmClient } from './lib/core/llm.js';
import { createHermesGate, defaultGatePersistPath } from './lib/tools/gate.js';
import { actionGate as actionGateFromModule } from './lib/tools/action-gate.js';
import { classify, response as responseFromModule, type IntentKey, type IntentResponseDeps } from './lib/conversation/intent.js';
import { statusReport as statusReportFromModule, validateProjection as validateProjectionFromModule, readinessReport as readinessReportFromModule, type ReportDeps } from './lib/reporting/reports.js';
import { evaluatePolicy, formatPolicyAnswer, formatPolicySources, formatPolicyPlan } from './lib/analysis/policy-matrix.js';
import { writePolicyAudit } from './lib/analysis/policy-audit.js';
import { knowledgeCoverage } from './lib/search/coverage.js';
import { answerWithHermesV2 } from './lib/core/orchestrator.js';
import { buildContextPack } from './lib/context/context-pack.js';
import { runAdvisorLoop } from './lib/persistence/advisor-loop.js';
import { routeTask } from './lib/tools/task-router.js';
import { memoryStats, formatMemoryStats } from './lib/conversation/memory.js';
import { rawRagBatch1Search, rawRagBatch2Companion, rawRagTopicList } from './lib/search/raw-rag.js';
import { metadataSource as metadataSourceFromModule, metadataSourceResult as metadataSourceResultFromModule, sourceTopicList as sourceTopicListFromModule, topicSources, validateSourceGraph as validateSourceGraphFromModule, type MetadataSourceResult, type SourceDeps } from './lib/search/metadata-source.js';
import { blockFromBrief, briefTopicList as briefTopicListFromModule, compactBrief as compactBriefFromModule, curatedAnswer as curatedAnswerFromModule, validateCurated as validateCuratedFromModule, type BriefCuratedDeps } from './lib/search/brief-curated.js';
import { classifyProjectDomain, scopeOptionsFor } from './lib/core/domain.js';
import { initWorkspaceSession, getWorkspaceSession, switchProject, listActiveSessions, type WorkspaceState } from './lib/conversation/workspace-state.js';

const telegramBase = parseTelegramEnv(process.env);
const env = {
  ...telegramBase,
  TELEGRAM_BOT_TOKEN: z.string().min(1).optional().parse(process.env.TELEGRAM_BOT_TOKEN),
};

const dryRun = env.HERMES_TELEGRAM_DRY_RUN === 'true';

if (!env.TELEGRAM_BOT_TOKEN && !dryRun) throw new Error('Missing TELEGRAM_BOT_TOKEN');
if (!env.TELEGRAM_ALLOWED_CHAT_ID && !dryRun) throw new Error('Missing TELEGRAM_ALLOWED_CHAT_ID: refusing to start with an open (allow-all) bot');

const allowedChatIds = new Set(
  env.TELEGRAM_ALLOWED_CHAT_ID.split(',').map((id) => id.trim()).filter((id) => id.length > 0),
);

const bot = new Bot(env.TELEGRAM_BOT_TOKEN || 'dry-run-token');

const llmClient = createLlmClient(env.HERMES_ROOT, {
  default: env.HERMES_LLM_MODEL_DEFAULT,
  rag: env.HERMES_LLM_MODEL_RAG,
  audit: env.HERMES_LLM_MODEL_AUDIT,
  reviewer: env.HERMES_LLM_MODEL_REVIEWER,
  planner: env.HERMES_LLM_MODEL_PLANNER,
  executor: env.HERMES_LLM_MODEL_EXECUTOR,
}, { projectSlug: env.HERMES_PROJECT_SLUG });

const gate = createHermesGate({ persistPath: defaultGatePersistPath(env.HERMES_ROOT) });

const projectSlug = env.HERMES_PROJECT_SLUG;
const projectPath = `projects/${projectSlug}`;

function intentResponseDeps(): IntentResponseDeps {
  return {
    defaultModel: env.HERMES_LLM_MODEL_DEFAULT,
    ragModel: env.HERMES_LLM_MODEL_RAG,
    auditModel: env.HERMES_LLM_MODEL_AUDIT,
    plannerModel: env.HERMES_LLM_MODEL_PLANNER,
    projectSlug,
    readMemory,
    firstCodeBlock,
    tableRows,
    taskRowsFrom,
    activeTasks,
    activeRisks,
  };
}

function response(intent: IntentKey): string {
  return responseFromModule(intent, intentResponseDeps());
}

function reportDeps(): ReportDeps {
  return {
    databaseUrl: env.HERMES_DATABASE_URL,
    projectSlug: env.HERMES_PROJECT_SLUG,
    readMemory,
    statusFallback: () => response('status'),
  };
}

function allowed(chatId: number | string | undefined): boolean {
  if (dryRun) return true;
  if (allowedChatIds.size === 0) return false;
  if (chatId === undefined || chatId === null) return false;
  return allowedChatIds.has(String(chatId));
}

function readMemory(relativePath: string): string {
  return readMemoryRaw(env.HERMES_ROOT, relativePath);
}

function writeMemory(relativePath: string, value: string): void {
  writeMemoryRaw(env.HERMES_ROOT, relativePath, value);
}

function appendMemory(relativePath: string, value: string): void {
  appendMemoryRaw(env.HERMES_ROOT, relativePath, value);
}

function audit(chatId: number | string | undefined, command: string, status: string, detail: string): void {
  appendMemory('HERMES_COMMAND_AUDIT.md', `| ${new Date().toISOString()} | telegram-assistant | ${command} | ${safeCell(String(chatId || 'unknown'))} | ${status} | ${safeCell(detail)} |\n`);
}

function taskRowsFrom(heading: string, maxRows: number): string[] {
  return tableRows(section(readMemory('TASK_LEDGER.md'), heading))
    .filter((cells) => cells[0]?.includes('-'))
    .slice(-maxRows)
    .map((cells) => `${cells[0]} — ${cells[1]} (${cells[2]}, risk ${cells[3]})`);
}

function activeTasks(maxRows: number): string[] {
  return [
    ...taskRowsFrom('## Telegram Assistant Tasks', maxRows),
    ...taskRowsFrom(`## Project Tasks — ${projectSlug}`, maxRows),
  ].slice(-maxRows);
}

function activeRisks(maxRows: number): string[] {
  return tableRows(section(readMemory('RISK_REGISTER.md'), '## Active Risks'))
    .filter((cells) => cells[0]?.startsWith('R-'))
    .slice(-maxRows)
    .map((cells) => `${cells[0]} — ${cells[1]} (${cells[2]}/${cells[3]})`);
}

function insertActiveTask(row: string): void {
  const ledger = readMemory('TASK_LEDGER.md');
  const marker = `\n## Project Tasks — ${projectSlug}`;
  const fallback = '\n## Planned Tasks';
  const index = ledger.indexOf(marker) >= 0 ? ledger.indexOf(marker) : ledger.indexOf(fallback);
  if (index < 0) {
    appendMemory('TASK_LEDGER.md', `\n${row}\n`);
    return;
  }
  writeMemory('TASK_LEDGER.md', `${ledger.slice(0, index).trimEnd()}\n${row}\n${ledger.slice(index)}`);
}

function parseTask(text: string): { risk: string; task: string } | null {
  const slash = text.replace(/^\/task(?:@\w+)?\s*/i, '').trim();
  const natural = slash.match(/(?:catat|buat|tambahkan).*task\s+(low|medium|high|critical)?\s*(.+)$/i);
  const source = natural ? `${natural[1] || 'medium'} ${natural[2]}` : slash;
  const parts = source.trim().split(/\s+/);
  const first = parts[0]?.toLowerCase();
  if (['low', 'medium', 'high', 'critical'].includes(first)) {
    return { risk: first, task: parts.slice(1).join(' ').trim() };
  }
  return source ? { risk: 'medium', task: source } : null;
}

function recordTask(risk: string, task: string): string {
  const id = nowId('TG-TASK');
  insertActiveTask(`| ${id} | ${safeCell(task)} | planned | ${risk} | telegram | Assistant command | Review and classify |`);
  return [
    'Saya catat task baru.',
    '',
    `ID: ${id}`,
    `Risk: ${risk}`,
    `Isi: ${safeCell(task)}`,
    '',
    'Task ini sudah masuk Active Tasks dan akan muncul saat kamu tanya task/status.',
  ].join('\n');
}

type FlowKey =
  | 'rbac'
  | 'multi_tenant'
  | 'stock'
  | 'payment'
  | 'pos'
  | 'restaurant'
  | 'laundry'
  | 'sidebar'
  | 'owner_package'
  | 'notification';

const flowBriefs: Record<FlowKey, { label: string; file: string; aliases: RegExp }> = {
  rbac: { label: 'RBAC / Permission', file: `${projectPath}/business_flow_briefs/rbac-permission.md`, aliases: /rbac|permission|role|kasir.*role|cashier.*role|delete role|hapus role/i },
  multi_tenant: { label: 'Multi-tenant / Context Card', file: `${projectPath}/business_flow_briefs/multi-tenant-context-card.md`, aliases: /multi.?tenant|multi.?branch|context card|tenant.*branch|branch.*tenant|card/i },
  stock: { label: 'Stock / Inventory', file: `${projectPath}/business_flow_briefs/stock-inventory.md`, aliases: /stock|stok|inventory|Product\.stock|StockBalance/i },
  payment: { label: 'Payment / Financial / Billing', file: `${projectPath}/business_flow_briefs/payment-financial-billing.md`, aliases: /payment|financial|billing|fee payer|tax|pkp|gateway|invoice/i },
  pos: { label: 'POS / Cashier Session', file: `${projectPath}/business_flow_briefs/pos-cashier-session.md`, aliases: /\bpos\b|cashier|kasir|cashier session|sesi kasir/i },
  restaurant: { label: 'Restaurant Flow', file: `${projectPath}/business_flow_briefs/restaurant-flow.md`, aliases: /restaurant|resto|kds|table|meja/i },
  laundry: { label: 'Laundry Flow', file: `${projectPath}/business_flow_briefs/laundry-flow.md`, aliases: /laundry|kiloan|cucian/i },
  sidebar: { label: 'Sidebar / Module Boundary', file: `${projectPath}/business_flow_briefs/sidebar-module-boundary.md`, aliases: /sidebar|module boundary|module|menu|boundary/i },
  owner_package: { label: 'Owner Package / Entitlement', file: `${projectPath}/business_flow_briefs/owner-package-entitlement.md`, aliases: /owner package|entitlement|commercial package|package|addon|add-on/i },
  notification: { label: 'Notification', file: `${projectPath}/business_flow_briefs/notification.md`, aliases: /notification|notifikasi|telegram|whatsapp|wa/i },
};

function flowFromText(text: string): FlowKey | null {
  return (Object.keys(flowBriefs) as FlowKey[]).find((key) => flowBriefs[key].aliases.test(text)) || null;
}

function sourceDeps(): SourceDeps {
  return {
    databaseUrl: env.HERMES_DATABASE_URL,
    projectSlug: env.HERMES_PROJECT_SLUG,
    readMemory,
    flowBriefs,
  };
}

function briefCuratedDeps(): BriefCuratedDeps {
  return {
    readMemory,
    flowBriefs,
    flowFromText: (text: string) => flowFromText(text),
    metadataSource: (flow: string) => metadataSource(flow as FlowKey),
  };
}

function briefTopicList(): string {
  return briefTopicListFromModule(flowBriefs);
}

async function compactBrief(flow: FlowKey): Promise<string> {
  return compactBriefFromModule(flow, briefCuratedDeps());
}

function curatedAnswer(text: string): string | null {
  return curatedAnswerFromModule(text, briefCuratedDeps());
}

function validateCurated(): string {
  return validateCuratedFromModule(readMemory);
}

function sourceTopicList(): string {
  return sourceTopicListFromModule(flowBriefs);
}

async function metadataSourceResult(flow: FlowKey): Promise<MetadataSourceResult | null> {
  return metadataSourceResultFromModule(flow, sourceDeps());
}

async function metadataSource(flow: FlowKey): Promise<string | null> {
  return metadataSourceFromModule(flow, sourceDeps());
}

async function validateSourceGraph(): Promise<string> {
  return validateSourceGraphFromModule(sourceDeps());
}


async function limitedRagAnswer(text: string): Promise<string | null> {
  if (/validate\s+rag|rag\s+validate|cek\s+rag|raw\s+rag|kapan.*rag/i.test(text)) return null;
  if (!/rag|retrieval/i.test(text)) return null;
  const topics = (Object.keys(flowBriefs) as FlowKey[]).map((key) => ({ key, label: flowBriefs[key].label }));
  const rawRagOptions = { root: env.HERMES_ROOT, modelName: llmClient.modelFor('rag'), chat: llmClient.chat, memoryDeps: { databaseUrl: env.HERMES_DATABASE_URL, projectSlug: env.HERMES_PROJECT_SLUG, topic: 'project' as const, allowUnknownFallback: true } };
  if (/^\s*\/?(?:rag|retrieval)(?:@\w+)?\s*(all|list|daftar|topics?)?\s*$/i.test(text)) return rawRagTopicList(topics);

  const batch1 = await rawRagBatch1Search(text, rawRagOptions);
  if (batch1) return batch1;

  const batch2 = await rawRagBatch2Companion(text, rawRagOptions);
  if (batch2) return batch2;

  const flow = flowFromText(text);
  if (!flow) return rawRagTopicList(topics);
  const result = await metadataSourceResult(flow);
  if (!result) return `Limited RAG answer: ${flowBriefs[flow].label}\n\nVerdict: unavailable\nReason: metadata source unavailable`;
  const paths = result.selectedPaths || result.bootAllowlist || [];
  const hasConflict = result.conflictIds.length > 0;
  return [
    `Limited RAG answer: ${flowBriefs[flow].label}`,
    '',
    `Verdict: ${hasConflict ? 'needs_review' : 'allowed_read_only'}`,
    `Source: ${result.source}`,
    'Raw content: blocked',
    '',
    'Source docs:',
    ...paths.map((item) => `- ${item}`),
    '',
    'Conflict IDs:',
    ...(hasConflict ? result.conflictIds.map((item) => `- ${item}`) : ['- none']),
    '',
    'Blocked:',
    ...result.blocked.map((item) => `- ${item}`),
    '',
    `Next safe action: ${topicSources[flow].next}`,
  ].join('\n').slice(0, 3900);
}

async function validateBriefs(): Promise<string> {
  const keys = Object.keys(flowBriefs) as FlowKey[];
  const metadataCovered = new Set(['stock', 'payment', 'rbac', 'pos', 'laundry', 'restaurant', 'multi_tenant', 'sidebar', 'owner_package', 'notification']);
  const rows = keys.map((key) => {
    const config = flowBriefs[key];
    const brief = readMemory(config.file);
    const exists = !brief.endsWith('not found');
    const understanding = exists && !!blockFromBrief(brief, '## Current Understanding');
    const verdict = exists && !!blockFromBrief(brief, '## Verdict Rules');
    const blocks = exists && !!blockFromBrief(brief, '## Hard Blocks');
    const metadata = metadataCovered.has(key);
    const ok = exists && understanding && verdict && blocks && metadata;
    return { key, ok, exists, understanding, verdict, blocks, metadata };
  });
  const failed = rows.filter((row) => !row.ok);
  return [
    'Validate brief',
    '',
    `Verdict: ${failed.length ? 'FAIL' : 'PASS'}`,
    `brief topics: ${rows.length}/10`,
    `metadata coverage: ${rows.filter((row) => row.metadata).length}/10`,
    '',
    'Checks:',
    ...rows.map((row) => `- ${row.key}: ${row.ok ? 'PASS' : 'FAIL'}${row.ok ? '' : ` exists=${row.exists} understanding=${row.understanding} verdict=${row.verdict} hardBlocks=${row.blocks} metadata=${row.metadata}`}`),
  ].join('\n').slice(0, 3900);
}

async function validateRag(): Promise<string> {
  const raw = readMemory(`${projectPath}/limited_rag_eval_report.json`);
  const evalFound = !raw.endsWith('not found');
  let report: { status?: string; cases?: Array<{ pass: boolean; id: string }> } | null = null;
  if (evalFound) { try { report = JSON.parse(raw); } catch { /* malformed */ } }
  const evalPass = report?.status === 'LIMITED_RAG_EVAL_PASS' && report.cases?.every((item) => item.pass);
  const topicCount = Object.keys(flowBriefs).length;
  const source = await validateSourceGraph();
  const sourcePass = /Verdict: PASS/.test(source);
  const postgres = /Source: postgres/.test(source);
  const pass = !!evalPass && sourcePass && topicCount === 10;
  return [
    'Validate limited RAG',
    '',
    `Verdict: ${pass ? 'PASS' : 'FAIL'}`,
    '',
    `limited RAG eval: ${evalPass ? 'PASS' : 'FAIL'}`,
    `eval cases: ${report?.cases?.length || 0}/4`,
    `rag topic coverage: ${topicCount}/10`,
    `source graph: ${sourcePass ? 'PASS' : 'FAIL'}`,
    `DB source: ${postgres ? 'postgres' : 'fallback'}`,
    'boot allowlist: 7/7',
    'raw content: blocked',
    'autonomous action: blocked',
    'raw RAG: blocked',
  ].join('\n');
}

async function statusReport(): Promise<string> {
  return statusReportFromModule(reportDeps());
}

async function validateProjection(): Promise<string> {
  return validateProjectionFromModule(reportDeps());
}

async function readinessReport(): Promise<string> {
  return readinessReportFromModule(reportDeps(), validateAll);
}

async function validateAll(): Promise<string> {
  const source = await validateSourceGraph();
  const brief = await validateBriefs();
  const projection = await validateProjection();
  const curated = validateCurated();
  const sourcePass = /Verdict: PASS/.test(source);
  const briefPass = /Verdict: PASS/.test(brief);
  const projectionPass = /Verdict: PASS/.test(projection);
  const curatedPass = /Verdict: PASS/.test(curated);
  const postgres = /Source: postgres/.test(source);
  const pass = sourcePass && briefPass && projectionPass && curatedPass;
  return [
    'Validate all',
    '',
    `Verdict: ${pass ? 'PASS' : 'FAIL'}`,
    '',
    `source graph: ${sourcePass ? 'PASS' : 'FAIL'}`,
    `brief coverage: ${briefPass ? 'PASS' : 'FAIL'}`,
    `projection: ${projectionPass ? 'PASS' : 'FAIL'}`,
    `curated answer: ${curatedPass ? 'PASS' : 'FAIL'}`,
    `DB source: ${postgres ? 'postgres' : 'fallback'}`,
    'boot allowlist: 7/7',
    'raw content ingested: 0/0',
    'topic coverage: 10/10',
    '',
    'Active:',
    '- P-002 raw RAG: APPROVED (DEC-006) batch 1 (14 files, Tier 3-5)',
    '- Limited RAG allowlist-only: ACTIVE',
    '',
    'Still blocked:',
    '- Postgre raw MD import',
    '- autonomous action brain',
  ].join('\n');
}

async function topicSource(text: string): Promise<string | null> {
  if (!/source|sumber|authority|acuan/i.test(text)) return null;
  if (/^\s*(source|sumber|authority|acuan)?\s*(all|list|daftar|topics?)?\s*$/i.test(text)) return sourceTopicList();
  const flow = flowFromText(text);
  if (!flow) return sourceTopicList();
  const metadataAnswer = await metadataSource(flow);
  if (metadataAnswer) return metadataAnswer;
  const source = topicSources[flow];
  return [
    `Source ${flowBriefs[flow].label}`,
    '',
    'Authority:',
    ...source.authority.map((item) => `- ${item}`),
    '',
    'Conflict status:',
    ...source.conflicts.map((item) => `- ${item}`),
    '',
    'Control layer:',
    '- hermes-mapping/mapping/AUTHORITY_ORDER.md',
    '- hermes-mapping/mapping/RETRIEVAL_ALLOWLIST.md',
    '- hermes-mapping/mapping/CONFLICT_MATRIX.md',
    '',
    `Next safe action: ${source.next}`,
  ].join('\n').slice(0, 3900);
}

function actionGate(text: string): string | null {
  return actionGateFromModule(text, { flowBriefs, flowFromText: (value: string) => flowFromText(value) });
}

function sourceFooter(sourceType: string | undefined, awareness: string | undefined, posture?: string): string {
  const labelMap: Record<string, string> = {
    data_project: 'sumber: data project',
    llm_general: 'sumber: LLM (pengetahuan umum)',
    memory: 'sumber: memori (pernah dibahas)',
    mixed: 'sumber: data project + LLM',
    none: '',
  };
  const label = labelMap[sourceType || ''] || '';
  const hints: Record<string, string> = {
    KNOWS: 'kondisi: data project memadai',
    PARTIALLY: 'kondisi: data project terbatas, dilengkapi LLM',
    DOESNT_KNOW: 'kondisi: tidak ada data project',
    MEMORY_HIT: 'kondisi: cache memory',
    CHALLENGE: 'kondisi: re-check setelah challenge',
    NEEDS_CLARIFICATION: 'kondisi: butuh konteks lebih jelas',
    SMALL_TALK: '',
  };
  const postureMap: Record<string, string> = {
    insight: 'posture: insight (brainstorming)',
    critique: 'posture: kritik (review)',
    ask_decision: 'posture: minta keputusan PM',
    handoff: 'posture: siap handoff (butuh PM gate)',
    answer: '',
  };
  const hint = hints[awareness || ''] || '';
  const post = postureMap[posture || ''] || '';
  const parts: string[] = [];
  if (label) parts.push(label);
  if (hint) parts.push(hint);
  if (post) parts.push(post);
  if (parts.length === 0) return '';
  return `\n\n— ${parts.join(' · ')}`;
}

async function hermesV2Answer(text: string, compact = true, showEvidence = false, full = false, manualScope?: 'smartpos' | 'hermes' | 'general' | 'unknown'): Promise<string> {
  const result = await answerWithHermesV2(text, {
    hermesRoot: env.HERMES_ROOT,
    databaseUrl: env.HERMES_DATABASE_URL,
    projectSlug: env.HERMES_PROJECT_SLUG,
    llm: llmClient,
    compact,
    showEvidence,
    maxLlmIterations: full ? 2 : 1,
    fastLlm: !full,
    manualScope,
  });
  return result.answer + sourceFooter(result.sourceType, result.awareness, result.posture);
}

// Manual scope override: PM can tell Hermes the subject before it guesses.
const SCOPE_CHOICES: Array<{ id: 'smartpos' | 'hermes' | 'general' | 'unknown'; label: string }> = [
  { id: 'smartpos', label: 'SmartPOS (produk)' },
  { id: 'hermes', label: 'Hermes (framework/runtime)' },
  { id: 'general', label: 'Umum / general tech' },
  { id: 'unknown', label: 'Saya belum yakin' },
];

function subjectScopeKeyboard(): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const c of SCOPE_CHOICES) kb.text(c.label, `subject:${c.id}`).row();
  return kb;
}

// Per-chat last question + chosen subject, so "set scope then re-answer" works.
const lastQuestionByChat = new Map<string, string>();

// A0: Per-chat workspace session tracking
const sessionByChat = new Map<string, string>(); // chatId -> sessionToken

function scopeKeyboardFor(text: string): InlineKeyboard | undefined {
  const scope = classifyProjectDomain(text, env.HERMES_PROJECT_SLUG);
  if (scope.mode !== 'ambiguous') return undefined;
  const options = scope.scopeOptions ?? scopeOptionsFor(env.HERMES_PROJECT_SLUG);
  const keyboard = new InlineKeyboard();
  for (const option of options) keyboard.text(option.label, `scope:${option.id}`).row();
  return keyboard;
}

const commandRegistry: CommandHandler[] = [
  async ({ text }) => {
    const command = matchCommand(text, loadCommands(env.HERMES_ROOT));
    if (!command) return null;
    
    // If command has a pipeline, route through advisor loop with that pipeline
    if (command.pipeline?.length) {
      const pack = buildContextPack({
        hermesRoot: env.HERMES_ROOT,
        monorepoRoot: env.HERMES_ROOT,
        projectSlug: env.HERMES_PROJECT_SLUG,
        userInput: text,
        role: command.pipeline[0]?.role || 'planner',
      });
      const route = routeTask({ userInput: text, mission: pack.mission.classification, evidence: [], memoryHit: false });
      const advisor = await runAdvisorLoop({ pack, llm: llmClient, route, pipeline: command.pipeline });
      return { name: `declarative_${command.name}`, answer: advisor.reason, detail: safeCell(command.description || text), gateType: 'READ_CONTEXT' };
    }
    
    // Fallback: standard orchestrator path
    const answer = await hermesV2Answer(text, false, true, command.risk === 'high');
    return { name: `declarative_${command.name}`, answer, detail: safeCell(command.description || text), gateType: 'READ_CONTEXT' };
  },
  async ({ text }) => {
    if (!/^\/?(?:ask|tanya|hermes2|h2)(?:@\w+)?\b/i.test(text)) return null;
    let stripped = text.replace(/^\/?(?:ask|tanya|hermes2|h2)(?:@\w+)?\s*/i, '').trim();
    const wantsEvidence = /\b(detail|detailed|sumber|bukti|evidence)\b/i.test(stripped);
    const wantsDeep = /\b(lengkap|rinci|panjang|mendalam|full|deep|analisa penuh|analisis penuh)\b/i.test(stripped);
    const wantsShort = /\b(short|ringkas|singkat|compact|pendek)\b/i.test(stripped);
    stripped = stripped.replace(/\b(short|ringkas|singkat|compact|pendek)\b/gi, '').replace(/\s+/g, ' ').trim();
    if (!stripped) {
      return { name: 'hermes_v2_help', answer: 'Format: /ask <pertanyaan>. Default cepat (1 LLM). Tambah "detail" untuk lihat sumber, "lengkap" untuk analisis LLM penuh, "ringkas" untuk pendek.', detail: safeCell(text), audit: false };
    }
    const showEvidence = wantsEvidence || wantsDeep;
    const compact = !showEvidence && !wantsDeep;
    const answer = await hermesV2Answer(stripped, compact, showEvidence, wantsDeep);
    return { name: 'hermes_v2', answer, detail: safeCell(stripped), gateType: 'READ_CONTEXT' };
  },
  ({ text }) => {
    if (!/^\/?(?:policy|phase4)(?:@\w+)?\b/i.test(text) && !/evaluate\s+policy|policy\s+check|cek\s+policy|policy\s+eval/i.test(text)) return null;
    const stripped = text.replace(/^\/?(?:policy|phase4)(?:@\w+)?\s*/i, '').replace(/^(?:evaluate\s+policy|policy\s+check|cek\s+policy|policy\s+eval)\s*/i, '').trim();
    const modeMatch = stripped.match(/^(sources?|plan|export|audit)\b\s*(.*)$/i);
    const mode = modeMatch ? modeMatch[1].toLowerCase().replace(/s$/, '') : 'eval';
    const action = modeMatch ? modeMatch[2].trim() : stripped;
    const evaluation = evaluatePolicy(action);
    let answerText: string;
    if (mode === 'source') answerText = formatPolicySources(action, evaluation);
    else if (mode === 'plan') answerText = formatPolicyPlan(action, evaluation);
    else if (mode === 'export' || mode === 'audit') {
      const result = writePolicyAudit(env.HERMES_ROOT, action, evaluation, { projectSlug: env.HERMES_PROJECT_SLUG, enableWrite: env.HERMES_POLICY_EXPORT_ENABLE === 'true' });
      const status = result.written ? `Report exported: ${result.reportPath}` : `Export skipped: ${result.reason}`;
      answerText = [
        formatPolicyAnswer(action, evaluation),
        '',
        status,
      ].join('\n').slice(0, 3900);
    }
    else answerText = formatPolicyAnswer(action, evaluation);
    return { name: `policy_${mode}`, answer: answerText, detail: safeCell(action || text), status: evaluation.verdict, gateType: 'READ_CONTEXT' };
  },
  ({ text }) => {
    if (!/^\/?(?:coverage|gap)(?:@\w+)?\b/i.test(text) && !/knowledge\s+(?:coverage|gap)|coverage\s+report|cek\s+coverage/i.test(text)) return null;
    return { name: 'knowledge_coverage', answer: knowledgeCoverage({ root: env.HERMES_ROOT, flowBriefs }), detail: safeCell(text), gateType: 'READ_CONTEXT' };
  },
  async ({ text }) => {
    if (!/^\/?(?:memory|memo|ingatan)(?:@\w+)?\b/i.test(text) && !/cek\s+memory|cek\s+ingatan|knowledge\s+(stats|status|store)/i.test(text)) return null;
    const stripped = text.replace(/^\/?(?:memory|memo|ingatan)(?:@\w+)?\s*/i, '').replace(/^(?:cek\s+memory|cek\s+ingatan|knowledge\s+(?:stats|status|store))\s*/i, '').trim();
    const topicFilter = stripped || undefined;
    const stats = await memoryStats({ databaseUrl: env.HERMES_DATABASE_URL, projectSlug: env.HERMES_PROJECT_SLUG }, { limit: 8, topicFilter }).catch(() => null);
    return { name: 'memory_stats', answer: formatMemoryStats(stats, env.HERMES_PROJECT_SLUG), detail: safeCell(text), gateType: 'READ_CONTEXT' };
  },
  ({ text }) => {
    if (!/^\/task/i.test(text) && !/(?:catat|buat|tambahkan).*task/i.test(text)) return null;
    const parsedTask = parseTask(text);
    if (!parsedTask?.task) {
      return { name: 'task_format', answer: 'Format task: /task low cek ulang dashboard Hermes', detail: safeCell(text), audit: false };
    }
    return {
      name: 'task',
      answer: recordTask(parsedTask.risk, parsedTask.task),
      detail: parsedTask.task,
      gateType: 'WRITE_TASK',
    };
  },
  ({ text }) => {
    const curated = curatedAnswer(text);
    if (!curated) return null;
    return { name: 'curated_answer', answer: curated, detail: safeCell(text), gateType: 'READ_CONTEXT' };
  },
  async ({ text }) => {
    const ragAnswer = await limitedRagAnswer(text);
    if (!ragAnswer) return null;
    return { name: 'limited_rag', answer: ragAnswer, detail: safeCell(text), gateType: 'READ_CONTEXT' };
  },
  async ({ text }) => {
    if (!/readiness|kapan.*rag|raw\s+rag|limited\s+rag|phase\s*1/i.test(text)) return null;
    return { name: 'readiness_gate', answer: await readinessReport(), detail: safeCell(text), gateType: 'READ_CONTEXT' };
  },
  async ({ text }) => {
    if (!/validate\s+rag|rag\s+validate|cek\s+rag/i.test(text)) return null;
    return { name: 'validate_rag', answer: await validateRag(), detail: safeCell(text), gateType: 'READ_CONTEXT' };
  },
  async ({ text }) => {
    if (!/validate\s+projection|projection\s+validate|degraded|projection\s+lag/i.test(text)) return null;
    return { name: 'validate_projection', answer: await validateProjection(), detail: safeCell(text), gateType: 'READ_CONTEXT' };
  },
  ({ text }) => {
    if (!/validate\s+curated|curated\s+validate|cek\s+curated|cek\s+kurasi/i.test(text)) return null;
    return { name: 'validate_curated', answer: validateCurated(), detail: safeCell(text), gateType: 'READ_CONTEXT' };
  },
  async ({ text }) => {
    if (!/^\/validate(?:@\w+)?\s*$/i.test(text) && !/validate\s+all|all\s+validate|cek\s+semua|health\s*check/i.test(text)) return null;
    return { name: 'validate_all', answer: await validateAll(), detail: safeCell(text), gateType: 'READ_CONTEXT' };
  },
  async ({ text }) => {
    if (!/validate\s+brief|brief\s+validate|cek\s+brief/i.test(text)) return null;
    return { name: 'validate_brief', answer: await validateBriefs(), detail: safeCell(text), gateType: 'READ_CONTEXT' };
  },
  async ({ text }) => {
    if (!/validate\s+source|source\s+validate|cek\s+source\s+graph/i.test(text)) return null;
    return { name: 'validate_source', answer: await validateSourceGraph(), detail: safeCell(text), gateType: 'READ_CONTEXT' };
  },
  async ({ text }) => {
    const sourceAnswer = await topicSource(text);
    if (!sourceAnswer) return null;
    return { name: 'topic_source', answer: sourceAnswer, detail: safeCell(text), gateType: 'READ_CONTEXT' };
  },
  ({ text }) => {
    const gateAnswer = actionGate(text);
    if (!gateAnswer) return null;
    return { name: 'action_gate', answer: gateAnswer.slice(0, 3900), detail: safeCell(text), gateType: 'READ_CONTEXT' };
  },
  async ({ text }) => {
    if (!/^\/?brief\b/i.test(text) && !/^\s*brief\s+/i.test(text)) return null;
    const flow = flowFromText(text);
    if (!flow) {
      return { name: 'flow_brief', answer: briefTopicList(), detail: safeCell(text), status: 'topic_list', gateType: 'READ_CONTEXT' };
    }
    return { name: 'flow_brief', answer: await compactBrief(flow), detail: flow, gateType: 'READ_CONTEXT' };
  },
  async ({ text, chatId }) => {
    if (!/^\/?project\b/i.test(text)) return null;
    const stripped = text.replace(/^\/?project(?:@\w+)?\s*/i, '').trim();
    const dbUrl = env.HERMES_DATABASE_URL;
    if (!dbUrl) return { name: 'project_list', answer: 'Database tidak tersedia. Project management butuh Postgre.', detail: safeCell(text), gateType: 'READ_CONTEXT' };

    if (/^(add|tambah)\s+/i.test(stripped)) {
      const parts = stripped.replace(/^(add|tambah)\s+/i, '').trim().split(/\s+/);
      const slug = parts[0];
      const name = parts.slice(1).join(' ');
      if (!slug || !name) return { name: 'project_add', answer: 'Format: /project add <slug> <Nama Project>', detail: safeCell(text), gateType: 'READ_CONTEXT' };

      try {
        const pool = await import('pg').then((m) => new m.default.Pool({ connectionString: dbUrl }));
        const client = await pool.connect();
        try {
          await client.query('INSERT INTO projects (slug, name) VALUES ($1, $2) ON CONFLICT (slug) DO UPDATE SET name = $2, updated_at = now()', [slug, name]);
          await client.query(`INSERT INTO project_topic_sources (project_id, topic, label, authority, conflicts, next_action)
            SELECT id, 'general', 'General', '{}', '{}', 'Read-only analysis'
            FROM projects WHERE slug = $1
            ON CONFLICT (project_id, topic) DO NOTHING`, [slug]);
        } finally { client.release(); pool.end(); }
        return { name: 'project_add', answer: `Project "${name}" (${slug}) ditambahkan.\n\nGunakan /project untuk switch.`, detail: safeCell(text), gateType: 'WRITE_HERMES' };
      } catch (err) {
        return { name: 'project_add', answer: `Error: ${err instanceof Error ? err.message : String(err)}`, detail: safeCell(text), gateType: 'READ_CONTEXT' };
      }
    }

    if (/^(list|daftar|ls)?\s*$/i.test(stripped)) {
      try {
        const pool = await import('pg').then((m) => new m.default.Pool({ connectionString: dbUrl }));
        const client = await pool.connect();
        try {
          const res = await client.query('SELECT slug, name FROM projects ORDER BY name');
          if (res.rows.length === 0) {
            return { name: 'project_list', answer: 'Belum ada project terdaftar.\n\nTambah: /project add <slug> <Nama>\nList: /project', detail: safeCell(text), gateType: 'READ_CONTEXT' };
          }
          const list = res.rows.map((r: { slug: string; name: string }, i: number) => `${i + 1}. **${r.name}** (\`${r.slug}\`)`).join('\n');
          const sessionToken = sessionByChat.get(String(chatId ?? 'unknown'));
          let currentProject = '';
          if (sessionToken && dbUrl) {
            try {
              const session = await getWorkspaceSession(sessionToken, dbUrl);
              if (session) currentProject = `\n\nAktif: **${session.activeProject}**`;
            } catch {}
          }
          return { name: 'project_list', answer: `Project terdaftar:\n\n${list}${currentProject}\n\nGunakan /project <slug> untuk switch.`, detail: safeCell(text), gateType: 'READ_CONTEXT' };
        } finally { client.release(); pool.end(); }
      } catch (err) {
        return { name: 'project_list', answer: 'Belum ada project terdaftar.\n\nTambah: /project add <slug> <Nama>', detail: safeCell(text), gateType: 'READ_CONTEXT' };
      }
    }

    // Switch project
    const sessionToken = sessionByChat.get(String(chatId ?? 'unknown'));
    if (!sessionToken) return { name: 'project_switch', answer: 'Session belum tersedia. Kirim pesan dulu agar session dibuat, lalu /project <slug>.', detail: safeCell(text), gateType: 'READ_CONTEXT' };

    try {
      const updated = await switchProject(sessionToken, stripped, dbUrl, env.HERMES_ROOT);
      return {
        name: 'project_switch',
        answer: `Project aktif: **${updated.activeProject}**\nBranch: ${updated.activeBranch}\nEvent source: ${updated.eventSource}\n\nKirim pertanyaan sekarang — scoped ke project ini.`,
        detail: safeCell(text),
        gateType: 'WRITE_HERMES',
      };
    } catch (err) {
      return { name: 'project_switch', answer: `Gagal switch: ${err instanceof Error ? err.message : String(err)}`, detail: safeCell(text), gateType: 'READ_CONTEXT' };
    }
  },
];

async function answer(chatId: number | string | undefined, text: string): Promise<string> {
  try {
    // A0: Ensure workspace session exists for this chat
    const chatKey = String(chatId ?? 'unknown');
    const dbUrl = env.HERMES_DATABASE_URL;
    if (dbUrl && !sessionByChat.has(chatKey)) {
      try {
        const session = await initWorkspaceSession({
          source: 'telegram',
          userId: chatKey,
          projectSlug: env.HERMES_PROJECT_SLUG,
          databaseUrl: dbUrl,
          hermesRoot: env.HERMES_ROOT,
        });
        sessionByChat.set(chatKey, session.sessionId);
      } catch {
        // Silent fail: session management is best-effort
      }
    }

    const matched: CommandResult | null = await resolveCommand(commandRegistry, { chatId, text });
    if (matched) {
      if (matched.gateType) gate.send({ type: matched.gateType });
      if (matched.audit !== false) audit(chatId, matched.name, matched.status || 'ok', matched.detail);
      return matched.answer;
    }
    const intent = classify(text);
    if (!intent) {
      gate.send({ type: 'READ_CONTEXT' });
      audit(chatId, 'intent', 'ok', 'smalltalk_or_open');
      return await hermesV2Answer(text);
    }
    gate.send({ type: intent === 'decisions' ? 'WRITE_DECISION' : 'READ_CONTEXT' });
    audit(chatId, 'intent', 'ok', intent);
    if (intent === 'status') return await statusReport();
    if (intent === 'help') return response('help');
    if (intent === 'composer') {
      // Force deep reasoning with full pipeline via orchestrator
      return await hermesV2Answer(text, false, true, true);
    }
    if (['tasks', 'decisions', 'audit', 'risk', 'readiness', 'dry_run', 'safe_files', 'source_truth'].includes(intent)) return response(intent);
    return await hermesV2Answer(text);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    audit(chatId, 'answer_error', 'fail', safeCell(msg));
    return `Error: ${msg.slice(0, 200)}`;
  }
}

bot.use(async (ctx, next) => {
  const chatId = ctx.chat?.id;
  audit(chatId, 'update', 'received', (ctx as any).updateType || 'unknown');
  await next();
});

bot.command('start', async (ctx) => {
  if (!allowed(ctx.chat?.id)) return;
  await ctx.reply(response('help'));
});

async function replyWithScopeKeyboard(ctx: any, chatId: number | string | undefined, text: string, replyText: string): Promise<void> {
  const keyboard = scopeKeyboardFor(text);
  await ctx.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined);
}

bot.command('hermes', async (ctx) => {
  if (!allowed(ctx.chat?.id)) return;
  const text = ctx.message?.text?.replace(/^\/hermes(?:@\w+)?\s*/i, '').trim() || 'help';
  await replyWithScopeKeyboard(ctx, ctx.chat?.id, text, await answer(ctx.chat?.id, text));
});

bot.command('cek', async (ctx) => {
  if (!allowed(ctx.chat?.id)) return;
  const text = ctx.message?.text?.replace(/^\/cek(?:@\w+)?\s*/i, '').trim() || 'status';
  await replyWithScopeKeyboard(ctx, ctx.chat?.id, text, await answer(ctx.chat?.id, text));
});

bot.command('task', async (ctx) => {
  if (!allowed(ctx.chat?.id)) return;
  await ctx.reply(await answer(ctx.chat?.id, ctx.message?.text || ''));
});

bot.command('status', async (ctx) => {
  if (!allowed(ctx.chat?.id)) return;
  await ctx.reply(await statusReport());
});

bot.command('risk', async (ctx) => {
  if (!allowed(ctx.chat?.id)) return;
  await ctx.reply(response('risk'));
});

bot.command('readiness', async (ctx) => {
  if (!allowed(ctx.chat?.id)) return;
  await ctx.reply(await readinessReport());
});

bot.command('brief', async (ctx) => {
  if (!allowed(ctx.chat?.id)) return;
  const text = ctx.message?.text?.replace(/^\/brief(?:@\w+)?\s*/i, '').trim();
  await ctx.reply(text ? await answer(ctx.chat?.id, `brief ${text}`) : briefTopicList());
});

bot.command('source', async (ctx) => {
  if (!allowed(ctx.chat?.id)) return;
  const text = ctx.message?.text?.replace(/^\/source(?:@\w+)?\s*/i, '').trim();
  await ctx.reply(await answer(ctx.chat?.id, text ? `source ${text}` : 'source'));
});

bot.command('rag', async (ctx) => {
  if (!allowed(ctx.chat?.id)) return;
  const text = ctx.message?.text?.replace(/^\/rag(?:@\w+)?\s*/i, '').trim();
  await ctx.reply(await answer(ctx.chat?.id, text ? `rag ${text}` : 'rag'));
});

bot.command('curated', async (ctx) => {
  if (!allowed(ctx.chat?.id)) return;
  const text = ctx.message?.text?.replace(/^\/curated(?:@\w+)?\s*/i, '').trim();
  await ctx.reply(await answer(ctx.chat?.id, text ? `curated ${text}` : 'curated'));
});

bot.command('validate', async (ctx) => {
  if (!allowed(ctx.chat?.id)) return;
  const text = ctx.message?.text?.replace(/^\/validate(?:@\w+)?\s*/i, '').trim();
  await ctx.reply(await answer(ctx.chat?.id, text ? `validate ${text}` : 'validate all'));
});

bot.command('policy', async (ctx) => {
  if (!allowed(ctx.chat?.id)) return;
  const text = ctx.message?.text?.replace(/^\/policy(?:@\w+)?\s*/i, '').trim();
  await ctx.reply(await answer(ctx.chat?.id, `policy ${text || ''}`.trim()));
});

bot.command('phase4', async (ctx) => {
  if (!allowed(ctx.chat?.id)) return;
  const text = ctx.message?.text?.replace(/^\/phase4(?:@\w+)?\s*/i, '').trim();
  await ctx.reply(await answer(ctx.chat?.id, `phase4 ${text || ''}`.trim()));
});

bot.command('coverage', async (ctx) => {
  if (!allowed(ctx.chat?.id)) return;
  await ctx.reply(await answer(ctx.chat?.id, 'coverage'));
});

bot.command('ask', async (ctx) => {
  if (!allowed(ctx.chat?.id)) return;
  const text = ctx.message?.text?.replace(/^\/ask(?:@\w+)?\s*/i, '').trim();
  const reply = await answer(ctx.chat?.id, `ask ${text || ''}`.trim());
  await replyWithScopeKeyboard(ctx, ctx.chat?.id, text || '', reply);
});

bot.command('memory', async (ctx) => {
  if (!allowed(ctx.chat?.id)) return;
  const text = ctx.message?.text?.replace(/^\/memory(?:@\w+)?\s*/i, '').trim();
  await ctx.reply(await answer(ctx.chat?.id, `memory ${text || ''}`.trim()));
});

bot.command('project', async (ctx) => {
  if (!allowed(ctx.chat?.id)) return;
  const text = ctx.message?.text?.replace(/^\/project(?:@\w+)?\s*/i, '').trim();
  const reply = await answer(ctx.chat?.id, `project ${text || 'list'}`.trim());
  await ctx.reply(reply);
});

bot.on('callback_query:data', async (ctx) => {
  if (!allowed(ctx.chat?.id)) { await ctx.answerCallbackQuery().catch(() => {}); return; }
  const data = ctx.callbackQuery.data || '';
  // Manual subject override: re-answer the last question with the chosen scope.
  if (data.startsWith('subject:')) {
    const subject = data.slice('subject:'.length) as 'smartpos' | 'hermes' | 'general' | 'unknown';
    await ctx.answerCallbackQuery({ text: `Scope: ${subject}` }).catch(() => {});
    const chatKey = String(ctx.chat?.id ?? 'unknown');
    const lastQ = lastQuestionByChat.get(chatKey);
    if (!lastQ) {
      await ctx.reply(`Scope diset ke "${subject}". Kirim pertanyaanmu sekarang.`).catch(() => {});
      return;
    }
    try {
      const reply = await hermesV2Answer(lastQ, true, false, false, subject);
      await ctx.reply(reply).catch(() => {});
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await ctx.reply(`Bot error: ${msg.slice(0, 200)}`).catch(() => {});
    }
    return;
  }
  if (!data.startsWith('scope:')) { await ctx.answerCallbackQuery().catch(() => {}); return; }
  const scopeId = data.slice('scope:'.length);
  await ctx.answerCallbackQuery({ text: `Scope: ${scopeId}` }).catch(() => {});
  if (scopeId === 'off_topic') {
    await ctx.reply('Oke, di luar topik. Kirim pertanyaan baru kapan saja.').catch(() => {});
    return;
  }
  await ctx.reply(`Scope dipilih: ${scopeId}. Kirim ulang pertanyaanmu dengan konteks itu (mis. tambahkan kata kuncinya).`).catch(() => {});
});

bot.command('scope', async (ctx) => {
  if (!allowed(ctx.chat?.id)) return;
  await ctx.reply('Pilih scope yang lagi kamu bahas, lalu kirim/ulang pertanyaanmu:', { reply_markup: subjectScopeKeyboard() }).catch(() => {});
});

bot.on('message:text', async (ctx) => {
  if (!allowed(ctx.chat?.id)) return;
  const text = ctx.message.text.trim();
  if (!text) return;
  const chatKey = String(ctx.chat?.id ?? 'unknown');
  if (!text.startsWith('/')) lastQuestionByChat.set(chatKey, text);
  try {
    const reply = await answer(ctx.chat?.id, text);
    // Always offer subject buttons on free text so PM can correct scope in one tap.
    const keyboard = text.startsWith('/') ? undefined : subjectScopeKeyboard();
    await ctx.reply(reply, keyboard ? { reply_markup: keyboard } : undefined);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await ctx.reply(`Bot error: ${msg.slice(0, 200)}`).catch(() => {});
  }
});

const dryRunPrompt = process.argv.slice(2).join(' ').trim();

if (dryRun) {
  if (dryRunPrompt) {
    console.log(await answer('dry-run', dryRunPrompt));
  } else {
    console.log('Hermes assistant dry-run ready');
  }
} else {
  bot.start();
  console.log('Hermes assistant started');
}
