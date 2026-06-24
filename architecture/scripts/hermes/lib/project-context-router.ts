/**
 * Project Context Router v2 — Identity Card + Knowledge Source + Evidence Requirement.
 *
 * Pure, deterministic classifier. No LLM call here. Used by the orchestrator
 * BEFORE retrieval to:
 *   - identify which project the user is talking about
 *   - decide where Hermes is allowed to look for evidence
 *   - decide whether docs alone are enough, or repo/code/git diff are required
 *   - decide answer mode (answer vs review vs needs_evidence vs blocked)
 *   - state explicit posture so chat footer never lies
 *
 * The router prefers a manual override (PM picked "scope: smartpos") over heuristics.
 *
 * Read-only. Hermes stays asisten; no autonomous execution.
 */

export type SubjectProject = 'smartpos' | 'hermes' | 'general' | 'unknown';
export type TaskTarget =
  | 'smartpos_product'
  | 'smartpos_code'
  | 'hermes_runtime'
  | 'hermes_docs'
  | 'cross_project'
  | 'no_action';
export type KnowledgeSource =
  | 'smartpos_curated'
  | 'smartpos_raw_metadata'
  | 'smartpos_repo'
  | 'hermes_framework'
  | 'hermes_runtime_memory'
  | 'pm_memory'
  | 'llm_general';
export type EvidenceRequirement =
  | 'docs_ok'
  | 'repo_tree_required'
  | 'code_required'
  | 'git_diff_required'
  | 'general_allowed';
export type AnswerMode =
  | 'answer'
  | 'review'
  | 'challenge_recheck'
  | 'repo_context_check'
  | 'needs_evidence'
  | 'blocked_read_only';
export type LlmRoleHint = 'none' | 'synthesis_only' | 'general_allowed';

export type ProjectContext = {
  subjectProject: SubjectProject;
  taskTarget: TaskTarget;
  knowledgeSource: KnowledgeSource;
  evidenceRequirement: EvidenceRequirement;
  answerMode: AnswerMode;
  llmRole: LlmRoleHint;
  confidence: number; // 0..100
  manualOverride?: SubjectProject;
  reasons: string[];
};

const SMARTPOS_HARD = /\b(smart\s*pos|smartpos|my-?monorepo|cashier|kasir|cashiersession|moduleaccess|scopeassignment|tenant|branch|rbac|permission|role(?:s)?|seed\.js|prisma|schema\.prisma|laundry|restaurant|kds|serviceorder|table|tablesession|stockbalance|stockmovement|payment\s*gateway|paymentmethod|fonnte|whatsapp\s*notif|invoice|owner|admin|viewer|kitchen|staff|superadmin)\b/i;
const HERMES_HARD = /\b(hermes\s*(runtime|framework|self|own|core|brain|loop|critic|orchestrator|composer|registry|advisor)|hermes\b|telegram-assistant|hermes-v2|task[_\s]ledger|active[_\s]state|hermes_dashboard|policy[_\s]?matrix|phase\s*\d|dec-\d|p-0\d{2}|runtime\s*assistant|raw[_\s]?rag|answer\s*quality|retrieval\s*failure|dump\s*raw\s*snippet|context\s*engine|stage\s*\d)\b/i;
const REPO_REQ = /\b(repo|repository|tree|file\s*tree|frontend|backend|admin|notification|app(s)?\b|src\b|directory|folder|file\b|component|page|route)\b/i;
const CODE_REQ = /\b(code|kode|implement(?:ation|asi)?|function|class|module\s+(?:source|impl)|prisma|schema|seed\.js|middleware|guard|controller|service|repository|migration|impl\.md)\b/i;
const GIT_DIFF_REQ = /\b(git\s+diff|diff|recent\s+changes|baru\s+saja|ubah(?:an)?|commit|branch\b|merge|pull\s+request|pr\b)\b/i;
const GENERAL_OVERRIDE = /\b(secara umum|pada umumnya|umumnya|general(?:ly)?|best practice|praktik terbaik|teori|konsep umum|industri|standar industri)\b/i;
const DEFINITIONAL = /^\s*(apa itu|apa sih|apa yang dimaksud|jelaskan(?:\s+konsep)?|definisi|pengertian|what is|what are|explain the concept)\b/i;

export function classifyProjectContext(input: { question: string; manualOverride?: SubjectProject | null }): ProjectContext {
  const reasons: string[] = [];
  const q = input.question.trim();
  const lower = q.toLowerCase();

  // 1) manual override always wins (PM pressed scope button).
  if (input.manualOverride && input.manualOverride !== 'unknown') {
    const subject: SubjectProject = input.manualOverride;
    reasons.push(`Manual scope override: ${subject}`);
    return finalize({
      subject,
      query: q,
      lower,
      reasons,
      manualOverride: subject,
      confidenceBoost: 25,
    });
  }

  // 2) Heuristic decisions.
  const smartposHits = (q.match(SMARTPOS_HARD) || []).length;
  const hermesHits = (q.match(HERMES_HARD) || []).length;
  const isGeneral = GENERAL_OVERRIDE.test(q);
  const isDefinitional = DEFINITIONAL.test(q);

  let subject: SubjectProject;
  if (isGeneral) { subject = 'general'; reasons.push('general/best-practice phrasing'); }
  else if (smartposHits > 0 && hermesHits > 0 && smartposHits === hermesHits) { subject = 'unknown'; reasons.push('mixed smartpos+hermes signals (equal)'); }
  else if (smartposHits > 0 && smartposHits >= hermesHits) { subject = 'smartpos'; reasons.push(`smartpos signals: ${smartposHits}`); }
  else if (hermesHits > 0) { subject = 'hermes'; reasons.push(`hermes signals: ${hermesHits}`); }
  else if (isDefinitional) { subject = 'general'; reasons.push('definitional without project signal'); }
  else { subject = 'unknown'; reasons.push('no strong signal'); }

  return finalize({
    subject,
    query: q,
    lower,
    reasons,
    manualOverride: input.manualOverride && input.manualOverride !== 'unknown' ? input.manualOverride : undefined,
    confidenceBoost: 0,
  });
}

function finalize(args: { subject: SubjectProject; query: string; lower: string; reasons: string[]; manualOverride?: SubjectProject; confidenceBoost: number }): ProjectContext {
  const { subject, query, lower, reasons } = args;
  const repoSignal = REPO_REQ.test(query);
  const codeSignal = CODE_REQ.test(query);
  const diffSignal = GIT_DIFF_REQ.test(query);

  // Defaults
  let taskTarget: TaskTarget = 'no_action';
  let knowledgeSource: KnowledgeSource = 'llm_general';
  let evidenceRequirement: EvidenceRequirement = 'general_allowed';
  let answerMode: AnswerMode = 'answer';
  let llmRole: LlmRoleHint = 'general_allowed';
  let confidence = 50;

  if (subject === 'smartpos') {
    confidence = 80;
    if (codeSignal) {
      taskTarget = 'smartpos_code';
      knowledgeSource = 'smartpos_repo';
      evidenceRequirement = 'code_required';
      answerMode = 'repo_context_check';
      llmRole = 'synthesis_only';
      reasons.push('SmartPOS code/impl question -> repo evidence required');
    } else if (repoSignal) {
      taskTarget = 'smartpos_code';
      knowledgeSource = 'smartpos_repo';
      evidenceRequirement = 'repo_tree_required';
      answerMode = 'repo_context_check';
      llmRole = 'synthesis_only';
      reasons.push('SmartPOS repo/tree question -> repo tree required');
    } else if (diffSignal) {
      taskTarget = 'smartpos_code';
      knowledgeSource = 'smartpos_repo';
      evidenceRequirement = 'git_diff_required';
      answerMode = 'review';
      llmRole = 'synthesis_only';
      reasons.push('SmartPOS diff/recent-changes question -> git diff required');
    } else {
      taskTarget = 'smartpos_product';
      knowledgeSource = 'smartpos_curated';
      evidenceRequirement = 'docs_ok';
      answerMode = 'answer';
      llmRole = 'synthesis_only';
      reasons.push('SmartPOS product question -> curated MD/metadata');
    }
  } else if (subject === 'hermes') {
    confidence = 80;
    taskTarget = /\b(runtime|server|orchestrator|composer|critic|router|search|memory|advisor|policy|registry|sensitivity|raw\s*snippet|dump|hardcode)\b/i.test(query) ? 'hermes_runtime' : 'hermes_docs';
    knowledgeSource = taskTarget === 'hermes_runtime' ? 'hermes_runtime_memory' : 'hermes_framework';
    if (diffSignal) {
      evidenceRequirement = 'git_diff_required';
      answerMode = 'repo_context_check';
      reasons.push('Hermes diff/recent-changes question -> git diff required');
    } else if (codeSignal) {
      evidenceRequirement = 'code_required';
      answerMode = 'repo_context_check';
      reasons.push('Hermes code/impl question -> repo evidence required');
    } else if (repoSignal) {
      evidenceRequirement = 'repo_tree_required';
      answerMode = 'repo_context_check';
      reasons.push('Hermes repo/tree question -> repo tree required');
    } else {
      evidenceRequirement = 'docs_ok';
      answerMode = 'answer';
      reasons.push('Hermes question -> hermes framework / runtime memory');
    }
    llmRole = 'synthesis_only';
  } else if (subject === 'general') {
    confidence = 65;
    taskTarget = 'no_action';
    knowledgeSource = 'llm_general';
    evidenceRequirement = 'general_allowed';
    answerMode = 'answer';
    llmRole = 'general_allowed';
  } else {
    // unknown -> ask scope, do not invent
    confidence = 35;
    taskTarget = 'no_action';
    knowledgeSource = 'pm_memory';
    evidenceRequirement = 'docs_ok';
    answerMode = 'needs_evidence';
    llmRole = 'none';
    reasons.push('Unknown subject -> ask user to choose scope (manual button) before retrieval');
  }

  // Manual override boosts confidence and also pins subject.
  confidence = Math.min(95, confidence + args.confidenceBoost);

  return {
    subjectProject: subject,
    taskTarget,
    knowledgeSource,
    evidenceRequirement,
    answerMode,
    llmRole,
    confidence,
    manualOverride: args.manualOverride,
    reasons,
  };
}

export function formatProjectContextFooter(ctx: ProjectContext): string {
  return [
    `subjectProject : ${ctx.subjectProject}${ctx.manualOverride ? ' (manual)' : ''}`,
    `knowledgeSource: ${ctx.knowledgeSource}`,
    `evidenceReq    : ${ctx.evidenceRequirement}`,
    `confidence     : ${ctx.confidence}%`,
    `LLM role       : ${ctx.llmRole}`,
  ].join('\n');
}

export function shouldUseLlmGeneral(ctx: ProjectContext): boolean {
  return ctx.llmRole === 'general_allowed';
}

export function projectContextRetrievalFailureMessage(ctx: ProjectContext): string {
  const action = ctx.evidenceRequirement === 'git_diff_required'
    ? 'Saya perlu membaca state git terbaru. Jalur yang benar: panggil repo_status(), repo_diff_files(), lalu repo_diff_hunks(files) sebelum menyimpulkan.'
    : ctx.evidenceRequirement === 'code_required'
      ? 'Saya perlu membaca kode aktual. Jalur yang benar: panggil repo_search(query) atau repo_read_file(path) sebelum menyimpulkan.'
      : ctx.evidenceRequirement === 'repo_tree_required'
        ? 'Saya perlu membaca struktur repo/path aktual. Jalur yang benar: panggil repo_status() dan repo_search(query), lalu pilih file relevan.'
        : 'Yang perlu dicek: sumber MD/metadata yang relevan, atau pakai tombol scope untuk mengarahkan saya.';
  return [
    'NEEDS_EVIDENCE',
    '',
    'Saya belum punya evidence project yang cukup untuk menjawab dengan yakin. Saya tidak akan menebak dari LLM umum untuk scope project-specific.',
    action,
    '',
    formatProjectContextFooter(ctx),
  ].join('\n');
}
