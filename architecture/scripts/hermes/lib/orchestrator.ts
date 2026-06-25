import { join } from 'path';
import { existsSync, readFileSync } from 'fs';
import type { LlmClient } from './llm.js';
import { isSmallTalk } from './small-talk.js';
import { aggregateConfidence, buildContext, searchSourcesForTopic, searchSources, type SearchHit, type SearchTopic } from './search.js';
import { critique, detectAntiRepeatHints, detectChallenge, type CriticReport } from './critic.js';
import { recallMemory, scanPriorWork, storeFeedback, storeKnowledge, storeGeneralKnowledge, supersedeKnowledge, rejectKnowledgeById, classifyDomain, type MemoryDeps, type MemoryHit, type PriorWorkHit } from './memory.js';
import { resolveOwnership, formatOwnershipBlock, type OwnershipResolution } from './ownership.js';
import { classifyProjectDomain, formatProjectScopeHeader, formatScopeChoice, type DomainClassification } from './domain.js';
import { resolveConversationTopic, formatTopicShiftBanner, type ConversationMessage, type ConversationTopicState } from './conversation.js';
import { classifyMission, type ResponsePosture } from './mission-classifier.js';
import { buildPmPersona } from './pm-persona.js';
import { quietMatchFor } from './quiet-assistant.js';
import { routeTask } from './task-router.js';
import { getRegistryIndex } from './registry-index.js';
import { reconcileHighRisk, formatReconcileDetail, type ReconcileSummary } from './reconcile.js';
import { getTaskIndex, isTaskQuery, formatTaskAnswer } from './task-source.js';
import { classifyProjectContext, formatProjectContextFooter, projectContextRetrievalFailureMessage, type ProjectContext, type SubjectProject } from './project-context-router.js';
import { HermesCacheManager } from './cache-manager.js';
import { EssenceGenerator } from './essence-generator.js';
import { detectSignal, type SignalTier, type SignalDetectionResult } from './signal-detector.js';
import { recordSignalDetection, recordCacheEvent, recordCompressionEvent, type AuditTrailDeps } from './audit-trail.js';
import { runParallelComposerChain, evaluateQuality, selectBestModel, makeFinalDecision, type QualityEvaluation, type QualityCriteria, type FinalDecision } from './composer-chain.js';
import { aggregateResults } from './aggregator.js';
import { resolveConflicts } from './conflict-resolver.js';
import { collectEvidence } from './evidence-collector.js';
import { checkBudget, type BudgetMode } from './context-budget.js';
import { createSharedContext, isContextExpired } from './context-builder.js';
import { createArtifactRegistry, type ContextPackRole } from './artifact-registry.js';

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

export type HermesAwareness = 'KNOWS' | 'PARTIALLY' | 'DOESNT_KNOW' | 'GENERAL_KNOWLEDGE' | 'MEMORY_HIT' | 'CHALLENGE' | 'NEEDS_CLARIFICATION' | 'SMALL_TALK';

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

export function deriveAwareness(input: {
  memoryHit: boolean;
  challengeSignal: boolean;
  llmUsed: boolean;
  hitCount: number;
  confidence: number;
}): HermesAwareness {
  if (input.challengeSignal) return 'CHALLENGE';
  if (input.memoryHit) return 'MEMORY_HIT';
  if (input.hitCount >= 3 && input.confidence >= 70) return 'KNOWS';
  if (input.hitCount > 0) return 'PARTIALLY';
  if (input.llmUsed) return 'GENERAL_KNOWLEDGE';
  return 'DOESNT_KNOW';
}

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

function pmGateNote(ownership: OwnershipResolution): string {
  if (ownership.blocked) return `Catatan: aksi ini BLOCKED (${ownership.blockedReason}). Hanya analisis read-only.`;
  if (ownership.pmGateRequired) {
    const owner = ownership.ownerRoles[0] ?? 'unassigned';
    return `Catatan: perubahan ini perlu approval PM (owner: ${owner}, risk: ${ownership.riskLevel}).`;
  }
  return '';
}

function formatMemoryAnswer(question: string, memory: MemoryHit, ownership: OwnershipResolution, scope: DomainClassification, compact = false): string {
  const note = pmGateNote(ownership);
  if (compact) {
    const summary = memory.answer.split(/\n\n+/).filter(Boolean).slice(0, 1).join('\n\n');
    return [
      summary,
      note,
      '',
      `(jawaban dari memori, sudah dipakai ${memory.reusedCount}x — ketik "detail" untuk evaluasi ulang)`,
    ].filter(Boolean).join('\n').slice(0, 1800);
  }
  return [
    memory.answer,
    note ? `\n${note}` : '',
    '',
    '— Jawaban ini diambil dari memori. Kalau ada perubahan terbaru, ketik "challenge" untuk re-check dengan corpus + LLM.',
  ].filter(Boolean).join('\n').slice(0, 3900);
}

function truncateWithMarker(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return text.slice(0, limit - 80) + '\n\n[…truncated; output limited to ' + limit + ' chars]';
}

export function cleanLlmAnswer(raw: string): string {
  const withoutTag = raw.replace(/^\[LLM:[^\n]+\]\n?/, '').trim();
  const lines = withoutTag.split('\n');
  const metaKeywords = '(project|domain|intent|base confidence|prior work(?: hits)?|owner|risk|review|pm gate|runtime|scope|scopeconf|ownership)';
  const bullet = new RegExp(`^-\\s*${metaKeywords}\\b`, 'i');
  const bare = new RegExp(`^${metaKeywords}\\s*:`, 'i');
  while (lines.length) {
    const line = lines[0].trim();
    if (!line) { lines.shift(); continue; }
    if (/^(the user is asking|i am acting|context provided:?|context:|berdasarkan instruksi|berdasarkan prompt)/i.test(line)) { lines.shift(); continue; }
    if (bullet.test(line) || bare.test(line)) { lines.shift(); continue; }
    break;
  }
  return lines.join('\n').trim();
}

function cleanSnippet(snippet: string): string {
  return snippet.replace(/^[#>\-*\s]+/, '').replace(/\s+/g, ' ').trim();
}

function userRequestedDetail(question: string): boolean {
  return /\b(detail|detailed|rinci|lengkap|full|mendalam|sumber|bukti|evidence|apa saja|role yang tersedia|rolenya|role.*apa|modul.*tersedia|module.*available|module.*detail|modul.*detail)\b/i.test(question);
}

function isLifecycleStatusQuestion(question: string): boolean {
  return /\b(saat ini|sekarang|current(?:ly)?|ada belum|sudah ada|aktif|active|implemented|implementasi|spec|spesifikasi|desain|design|planned|rencana|backlog|blocked|deferred|tertunda|pm activation|aktivasi pm|hasil|terbaru|terbarunya|dari c-?\d{3}|c-?\d{3})\b/i.test(question);
}

function hasLifecycleEvidence(hits: SearchHit[], priorWork: PriorWorkHit[]): boolean {
  const text = [
    ...hits.map((hit) => `${hit.path}\n${hit.snippet}`),
    ...priorWork.map((hit) => `${hit.source}\n${hit.line}`),
  ].join('\n').toLowerCase();
  return /\b(c-?\d{3}|active|implemented|implementasi|spec|spesifikasi|design|desain|planned|rencana|backlog|blocked|deferred|tertunda|not started|closed|done|verified|pm activation|aktivasi pm|planning only|implementation steps|mission|handoff|decision|keputusan)\b/i.test(text);
}

function isUnsafeAbsoluteAbsence(answer: string, question: string, hits: SearchHit[], priorWork: PriorWorkHit[]): boolean {
  if (!isLifecycleStatusQuestion(question)) return false;
  if (!hasLifecycleEvidence(hits, priorWork)) return false;
  return /^\s*(tidak\.?|tidak ada|belum ada|nggak ada|gak ada|no\.?|none\b)/i.test(answer.trim());
}

export function isLowInformationAnswer(answer: string): boolean {
  const text = answer.toLowerCase();
  return /tidak cukup informasi|belum cukup bukti|context kurang|data project terbatas|tidak punya data internal/.test(text);
}

export function hasRawSnippetLeak(answer: string): boolean {
  return /processed_reference_candidate|draft_domain_registry|source_batch|retrieval_policy|authority_level|context yang diberikan mencakup|path fragment|draft marker|raw snippet|```txt|\.{3,}\s*$|###\s+.*\.(md|yaml|ts|js)|^\s*\d+\.\s+.*\.(md|yaml|ts|js)\s*:/im.test(answer);
}

function authoritativeHits(hits: SearchHit[]): SearchHit[] {
  return hits.filter((hit) => hit.trust === 'canonical' || hit.trust === 'code' || hit.trust === 'curated' || hit.trust === 'governance');
}

function sourceFooter(hits: SearchHit[], confidence: number): string[] {
  const top = hits.slice(0, 5);
  if (!top.length) return ['Sumber: tidak ada evidence project yang cukup.'];
  return [
    'Sumber:',
    ...top.map((hit) => `- ${hit.path} (trust=${hit.trust}, score=${Math.round(hit.score * 10) / 10})`),
    `Confidence: ${confidence}%`,
  ];
}

function formatNeedsEvidence(question: string, hits: SearchHit[], ownership: OwnershipResolution, scope: DomainClassification, showEvidence: boolean, confidence: number): string {
  const note = pmGateNote(ownership);
  const asked = userRequestedDetail(question);
  const liveHint = /git\s+diff|diff|commit|branch|ubah(?:an)?|baru\s+saja|file|folder|path|kode|code|implement/i.test(question)
    ? 'Untuk pertanyaan state sekarang (code/git/path), jalur yang benar adalah membaca repo live: repo_status → repo_diff_files/repo_search → repo_read_file/repo_diff_hunks, bukan menjawab dari memory lama.'
    : 'Yang perlu dicek: sumber canonical/code/curated yang relevan dengan scope pertanyaan.';
  const lines = [
    'NEEDS_EVIDENCE',
    '',
    asked
      ? 'Saya belum punya evidence otoritatif yang cukup untuk merinci data yang diminta tanpa menebak.'
      : 'Saya belum punya evidence otoritatif yang cukup untuk menjawab dengan yakin.',
    liveHint,
    note ? `\n${note}` : '',
    '',
    ...sourceFooter(hits, confidence),
    ...(showEvidence ? ['', 'Evidence kandidat:', ...evidenceLines(hits.slice(0, 5), true)] : []),
  ].filter((line) => line !== '');
  return truncateWithMarker(lines.join('\n'), 3900);
}

function evidenceLines(hits: SearchHit[], showPath: boolean): string[] {
  return hits.map((hit) => {
    const snippet = cleanSnippet(hit.snippet);
    const quote = snippet ? `"${snippet.slice(0, 180)}"` : '(tidak ada kutipan teks; kemungkinan match di nama/struktur file)';
    const source = showPath ? ` — ${hit.path}` : '';
    return `- ${quote}${source}`;
  });
}

function formatFallbackAnswer(question: string, hits: SearchHit[], critic: CriticReport, priorWork: PriorWorkHit[], iterations: number, ownership: OwnershipResolution, scope: DomainClassification, compact = false, showEvidence = false): string {
  const note = pmGateNote(ownership);
  const auth = authoritativeHits(hits);
  if (!auth.length || userRequestedDetail(question)) {
    return formatNeedsEvidence(question, hits, ownership, scope, showEvidence, critic.confidence);
  }
  const lines: string[] = [
    'Ringkasan sementara berdasarkan evidence yang tersedia:',
    '- Evidence otoritatif ditemukan, tetapi belum cukup untuk merinci seluruh struktur tanpa berisiko menebak.',
    '- Saya bisa menjawab bagian yang eksplisit di sumber; bagian lain harus ditandai NEEDS_EVIDENCE.',
    note ? `\n${note}` : '',
    '',
    ...priorWorkSection(priorWork),
    ...escalationSection(critic, iterations),
    ...sourceFooter(auth, critic.confidence),
    ...(showEvidence ? ['', 'Evidence kandidat:', ...evidenceLines(auth.slice(0, 5), true)] : []),
  ].filter((line) => line !== '');
  return truncateWithMarker(lines.join('\n'), compact ? 1800 : 3900);
}

function priorWorkSection(priorWork: PriorWorkHit[]): string[] {
  if (!priorWork.length) return [];
  return [
    'Anti-ulang / prior work:',
    ...priorWork.slice(0, 5).map((hit) => `- ${hit.source}: ${hit.line}`),
    '',
  ];
}

function escalationSection(critic: CriticReport, iterations: number): string[] {
  if (critic.verdict !== 'discuss_further' && critic.confidence >= 45) return [];
  return [
    'Perlu diskusi lanjut:',
    `- Confidence tetap rendah setelah ${iterations} loop.`,
    '- Hermes tidak akan memaksa jawaban sebagai benar.',
    '- Pilihan: lanjut cari evidence tambahan / ubah scope pertanyaan / putuskan sebagai PM decision.',
    '',
  ];
}

function formatFinalCompact(input: {
  question: string;
  domain: string;
  intent: string;
  llmAnswer: string;
  hits: SearchHit[];
  critic: CriticReport;
  challengeSignal: string | null;
  iterations: number;
  priorWork: PriorWorkHit[];
  ownership: OwnershipResolution;
  scope: DomainClassification;
}): string {
  const cleaned = cleanLlmAnswer(input.llmAnswer);
  if (hasRawSnippetLeak(cleaned) || (isLowInformationAnswer(cleaned) && input.hits.length > 0) || isUnsafeAbsoluteAbsence(cleaned, input.question, input.hits, input.priorWork) || /^\s*(Pertanyaan|Context yang diberikan|Context provided)\s*:/i.test(cleaned)) {
    return formatNeedsEvidence(input.question, input.hits, input.ownership, input.scope, false, input.critic.confidence);
  }
  const summary = cleaned.split(/\n\n+/).filter(Boolean).slice(0, 2).join('\n\n');
  const note = pmGateNote(input.ownership);
  const lines = [
    summary,
    note,
  ].filter(Boolean);
  if (input.priorWork.length) lines.push('', `(catatan: sudah pernah dibahas di ${input.priorWork.slice(0, 2).map((hit) => hit.source).join(', ')} — pertimbangkan audit delta, bukan ulang dari nol)`);
  return truncateWithMarker(lines.join('\n'), 1800);
}

function formatFinalAnswer(input: {
  question: string;
  domain: string;
  intent: string;
  llmAnswer: string;
  hits: SearchHit[];
  critic: CriticReport;
  challengeSignal: string | null;
  iterations: number;
  priorWork: PriorWorkHit[];
  ownership: OwnershipResolution;
  scope: DomainClassification;
  showEvidence?: boolean;
}): string {
  const showFullEvidence = input.showEvidence === true;
  const hints = detectAntiRepeatHints(input.llmAnswer);
  const answer = cleanLlmAnswer(input.llmAnswer);
  if (hasRawSnippetLeak(answer) || (isLowInformationAnswer(answer) && input.hits.length > 0) || isUnsafeAbsoluteAbsence(answer, input.question, input.hits, input.priorWork) || /^\s*(Pertanyaan|Context yang diberikan|Context provided)\s*:/i.test(answer)) {
    return formatNeedsEvidence(input.question, input.hits, input.ownership, input.scope, showFullEvidence, input.critic.confidence);
  }
  const note = pmGateNote(input.ownership);
  const evidenceTop = authoritativeHits(input.hits).filter((hit) => cleanSnippet(hit.snippet).length > 0).slice(0, 5);
  const wantsDetail = userRequestedDetail(input.question);
  const lines = [
    answer,
    note ? `\n${note}` : '',
    '',
    ...priorWorkSection(input.priorWork),
    ...sourceFooter(evidenceTop.length ? evidenceTop : input.hits, input.critic.confidence),
    ...(showFullEvidence ? ['', 'Evidence kandidat:', ...evidenceLines(evidenceTop.length ? evidenceTop : input.hits.slice(0, 5), true)] : []),
    ...(showFullEvidence ? ['', 'Critic:', ...(input.critic.notes.length ? input.critic.notes.map((note) => `- ${note}`) : ['- Answer passed evidence/authority check.'])] : []),
    ...(showFullEvidence && input.critic.conflicts.length ? ['Conflicts:', ...input.critic.conflicts.map((item) => `- ${item}`)] : []),
    ...(showFullEvidence && hints.length ? ['Reminder:', ...hints.map((hint) => `- ${hint}`)] : []),
    ...(showFullEvidence ? ['', formatOwnershipBlock(input.ownership)] : []),
    ...(showFullEvidence ? ['', ...escalationSection(input.critic, input.iterations)] : []),
    ...(showFullEvidence || wantsDetail ? [] : ['', '(ketik "detail" untuk sumber lengkap + analisis ownership/critic)']),
  ].filter((line) => line !== '');
  return truncateWithMarker(lines.join('\n'), 3900);
}

export function mapRouteRoleToOrchestratorRole(routeRole: string | null | undefined): 'architect' | 'planner' | 'reviewer' | 'audit' | 'executor' | null {
  if (!routeRole) return null;
  switch (routeRole) {
    case 'architect':
      return 'architect';
    case 'planner':
      return 'planner';
    case 'light_rag':
    case 'light_simple':
    case 'light':
      return 'reviewer';
    case 'reviewer':
      return 'reviewer';
    case 'audit':
      return 'audit';
    case 'executor':
      return 'executor';
    default:
      return null;
  }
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

  // Parallel modes: skip inner pipeline entirely, go straight to parallel execution.
  // Inner pipeline results would be discarded anyway — no point burning LLM calls.
  const explicitExecutionIntent = /\b(execute|jalankan|implement|implementasi|kerjakan|apply|patch|deploy|handoff|eksekusi)\b/i.test(question);
  if ((mode === 'team_review' || mode === 'execution') && mission.verdict !== 'ALLOW_READ_ONLY' && explicitExecutionIntent) {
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

  // Budget check
  const budgetCheck = checkBudget(0, mode);

  // Resolve monorepo root properly (not empty string)
  const monorepoRoot = join(deps.hermesRoot, '..', deps.projectSlug);

  // Build shared context ONCE for all parallel roles (avoids redundant search per role)
  const sharedSources = searchSourcesForTopic({
    hermesRoot: deps.hermesRoot,
    monorepoRoot,
    hermesMappingRoot: join(deps.hermesRoot, '..', 'hermes-mapping', 'mapping'),
    projectSlug: deps.projectSlug,
  }, 'project');
  const sharedRegistry = getRegistryIndex(deps.hermesRoot, deps.projectSlug);
  const sharedHits = searchSources(question, sharedSources, 10, sharedRegistry);
  const sharedContext = buildContext(sharedHits, 24000, { meta: false }) || 'No internal context found.';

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
    averageScore: Array.from(qualityEvaluations.values()).reduce((sum, e) => sum + e.score, 0) / qualityEvaluations.size,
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
  // Project Context Router v2: if subject is project-specific (smartpos/hermes), block the LLM-general path
  // entirely so we never invent answers when project evidence should be used. Falls through to project search.
  const projectSpecific = projectContext.subjectProject === 'smartpos' || projectContext.subjectProject === 'hermes';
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
      if (taskIdx.hermes.length || taskIdx.smartpos.length) {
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
