/**
 * Project Context Router v2 — Identity Card + Knowledge Source + Evidence Requirement.
 *
 * Pure, deterministic classifier used by diagnostic facades before retrieval
 * guidance to:
 *   - identify which project the user is talking about
 *   - decide where Nous is allowed to look for evidence
 *   - decide whether docs alone are enough, or repo/code/git diff are required
 *   - decide answer mode (answer vs review vs needs_evidence vs blocked)
 *   - state explicit posture so diagnostic output never lies
 *
 * The router prefers a manual override (PM picked scope) over heuristics.
 *
 * Read-only. Nous stays asisten; no autonomous execution.
 */

import { listKnownProjects, projectProfile, resolveProjectAlias, countKeywordHits, NOUS_META_SLUG } from '../core/domain.js';

export type SubjectProject = string;
export type TaskTarget =
  | 'project_product'
  | 'project_code'
  | 'nous_runtime'
  | 'nous_docs'
  | 'cross_project'
  | 'no_action';
export type KnowledgeSource =
  | 'project_curated'
  | 'project_raw_metadata'
  | 'project_repo'
  | 'nous_framework'
  | 'nous_runtime'
  | 'memory_continuity'
  | 'host_general';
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
export type AnswerPosture = 'blocked' | 'grounded_only' | 'general_allowed';

export type ProjectContext = {
  subjectProject: SubjectProject;
  taskTarget: TaskTarget;
  knowledgeSource: KnowledgeSource;
  evidenceRequirement: EvidenceRequirement;
  answerMode: AnswerMode;
  answerPosture: AnswerPosture;
  confidence: number;
  manualOverride?: SubjectProject;
  reasons: string[];
};

const NOUS_HARD = /\bnous\b/i;
const REPO_REQ = /\b(repo|repository|tree|file\s*tree|frontend|backend|admin|notification|app(s)?\b|src\b|directory|folder|file\b|component|page|route)\b/i;
const CODE_REQ = /\b(code|kode|implement(?:ation|asi)?|function|class|module\s+(?:source|impl)|prisma|schema|seed\.js|middleware|guard|controller|service|repository|migration|impl\.md)\b/i;
const GIT_DIFF_REQ = /\b(git\s+diff|diff|recent\s+changes|baru\s+saja|ubah(?:an)?|commit|branch\b|merge|pull\s+request|pr\b)\b/i;
const GENERAL_OVERRIDE = /\b(secara umum|pada umumnya|umumnya|general(?:ly)?|best practice|praktik terbaik|teori|konsep umum|industri|standar industri)\b/i;
const DEFINITIONAL = /^\s*(apa itu|apa sih|apa yang dimaksud|jelaskan(?:\s+konsep)?|definisi|pengertian|what is|what are|explain the concept)\b/i;

function detectProjectByKeywords(q: string): { slug: string; hits: number } | null {
  const projects = listKnownProjects();
  let best: { slug: string; hits: number } | null = null;
  for (const { slug } of projects) {
    const profile = projectProfile(slug);
    if (!profile?.keywords?.length) continue;
    const hits = countKeywordHits(profile.keywords, q);
    if (hits > 0 && (!best || hits > best.hits)) {
      best = { slug, hits };
    }
  }
  return best;
}

export function classifyProjectContext(input: { question: string; manualOverride?: SubjectProject | null }): ProjectContext {
  const reasons: string[] = [];
  const q = input.question.trim();

  if (input.manualOverride && input.manualOverride !== 'unknown') {
    const resolved = resolveProjectAlias(input.manualOverride) ?? input.manualOverride;
    const subject: SubjectProject = resolved;
    reasons.push(`Manual scope override: ${input.manualOverride}${resolved !== input.manualOverride ? ` → resolved to ${resolved}` : ''}`);
    return finalize({
      subject,
      query: q,
      reasons,
      manualOverride: resolved,
      confidenceBoost: 25,
    });
  }

  const nousHits = (q.match(NOUS_HARD) || []).length;
  const projectMatch = detectProjectByKeywords(q);
  const isGeneral = GENERAL_OVERRIDE.test(q);
  const isDefinitional = DEFINITIONAL.test(q);

  let subject: SubjectProject;
  if (isGeneral) { subject = 'general'; reasons.push('general/best-practice phrasing'); }
  else if (nousHits > 0) { subject = NOUS_META_SLUG; reasons.push(`nous signals: ${nousHits}`); }
  else if (projectMatch) { subject = projectMatch.slug; reasons.push(`${projectMatch.slug} signals: ${projectMatch.hits}`); }
  else if (isDefinitional) { subject = 'general'; reasons.push('definitional without project signal'); }
  else { subject = 'unknown'; reasons.push('no strong signal'); }

  return finalize({
    subject,
    query: q,
    reasons,
    manualOverride: input.manualOverride && input.manualOverride !== 'unknown' ? input.manualOverride : undefined,
    confidenceBoost: 0,
  });
}

function finalize(args: { subject: SubjectProject; query: string; reasons: string[]; manualOverride?: SubjectProject; confidenceBoost: number }): ProjectContext {
  const { subject, query, reasons } = args;
  const repoSignal = REPO_REQ.test(query);
  const codeSignal = CODE_REQ.test(query);
  const diffSignal = GIT_DIFF_REQ.test(query);

  let taskTarget: TaskTarget = 'no_action';
  let knowledgeSource: KnowledgeSource = 'host_general';
  let evidenceRequirement: EvidenceRequirement = 'general_allowed';
  let answerMode: AnswerMode = 'answer';
  let answerPosture: AnswerPosture = 'general_allowed';
  let confidence = 50;

  const isNous = subject === NOUS_META_SLUG || subject === 'nous';
  const isProject = subject !== 'general' && subject !== 'unknown' && !isNous;

  if (isProject) {
    confidence = 80;
    if (codeSignal) {
      taskTarget = 'project_code';
      knowledgeSource = 'project_repo';
      evidenceRequirement = 'code_required';
      answerMode = 'repo_context_check';
      answerPosture = 'grounded_only';
      reasons.push(`${subject} code/impl question -> repo evidence required`);
    } else if (repoSignal) {
      taskTarget = 'project_code';
      knowledgeSource = 'project_repo';
      evidenceRequirement = 'repo_tree_required';
      answerMode = 'repo_context_check';
      answerPosture = 'grounded_only';
      reasons.push(`${subject} repo/tree question -> repo tree required`);
    } else if (diffSignal) {
      taskTarget = 'project_code';
      knowledgeSource = 'project_repo';
      evidenceRequirement = 'git_diff_required';
      answerMode = 'review';
      answerPosture = 'grounded_only';
      reasons.push(`${subject} diff/recent-changes question -> git diff required`);
    } else {
      taskTarget = 'project_product';
      knowledgeSource = 'project_curated';
      evidenceRequirement = 'docs_ok';
      answerMode = 'answer';
      answerPosture = 'grounded_only';
      reasons.push(`${subject} product question -> curated MD/metadata`);
    }
  } else if (isNous) {
    confidence = 80;
    taskTarget = /\b(runtime|server|critic|router|search|memory|policy|registry|sensitivity|raw\s*snippet|dump|hardcode)\b/i.test(query) ? 'nous_runtime' : 'nous_docs';
    knowledgeSource = taskTarget === 'nous_runtime' ? 'nous_runtime' : 'nous_framework';
    if (diffSignal) {
      evidenceRequirement = 'git_diff_required';
      answerMode = 'repo_context_check';
      reasons.push('Nous diff/recent-changes question -> git diff required');
    } else if (codeSignal) {
      evidenceRequirement = 'code_required';
      answerMode = 'repo_context_check';
      reasons.push('Nous code/impl question -> repo evidence required');
    } else if (repoSignal) {
      evidenceRequirement = 'repo_tree_required';
      answerMode = 'repo_context_check';
      reasons.push('Nous repo/tree question -> repo tree required');
    } else {
      evidenceRequirement = 'docs_ok';
      answerMode = 'answer';
      reasons.push('Nous question -> framework or runtime evidence');
    }
    answerPosture = 'grounded_only';
  } else if (subject === 'general') {
    confidence = 65;
    taskTarget = 'no_action';
    knowledgeSource = 'host_general';
    evidenceRequirement = 'general_allowed';
    answerMode = 'answer';
    answerPosture = 'general_allowed';
  } else {
    confidence = 35;
    taskTarget = 'no_action';
    knowledgeSource = 'memory_continuity';
    evidenceRequirement = 'docs_ok';
    answerMode = 'needs_evidence';
    answerPosture = 'blocked';
    reasons.push('Unknown subject -> ask user to choose scope (manual button) before retrieval');
  }

  confidence = Math.min(95, confidence + args.confidenceBoost);

  return {
    subjectProject: subject,
    taskTarget,
    knowledgeSource,
    evidenceRequirement,
    answerMode,
    answerPosture,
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
    `answerPosture  : ${ctx.answerPosture}`,
  ].join('\n');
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
    'Saya belum punya evidence project yang cukup untuk menjawab dengan yakin. Saya tidak akan menebak dari pengetahuan umum untuk scope project-specific.',
    action,
    '',
    formatProjectContextFooter(ctx),
  ].join('\n');
}
