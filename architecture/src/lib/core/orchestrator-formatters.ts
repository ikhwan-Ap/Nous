import type { CriticReport } from '../composer/critic.js';
import { detectAntiRepeatHints } from '../composer/critic.js';
import type { SearchHit } from '../search/search.js';
import type { MemoryHit, PriorWorkHit } from '../conversation/memory.js';
import type { OwnershipResolution } from '../tools/ownership.js';
import { formatOwnershipBlock } from '../tools/ownership.js';
import type { DomainClassification } from './domain.js';
import { cleanLlmAnswer, hasRawSnippetLeak, isLowInformationAnswer } from './orchestrator-answer-utils.js';

export function pmGateNote(ownership: OwnershipResolution): string {
  if (ownership.blocked) return `Catatan: aksi ini BLOCKED (${ownership.blockedReason}). Hanya analisis read-only.`;
  if (ownership.pmGateRequired) {
    const owner = ownership.ownerRoles[0] ?? 'unassigned';
    return `Catatan: perubahan ini perlu approval PM (owner: ${owner}, risk: ${ownership.riskLevel}).`;
  }
  return '';
}

export function formatMemoryAnswer(question: string, memory: MemoryHit, ownership: OwnershipResolution, scope: DomainClassification, compact = false): string {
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

export function truncateWithMarker(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return text.slice(0, limit - 80) + '\n\n[…truncated; output limited to ' + limit + ' chars]';
}

function cleanSnippet(snippet: string): string {
  return snippet.replace(/^[#>\-*\s]+/, '').replace(/\s+/g, ' ').trim();
}

export function userRequestedDetail(question: string): boolean {
  return /\b(detail|detailed|rinci|lengkap|full|mendalam|sumber|bukti|evidence|apa saja|role yang tersedia|rolenya|role.*apa|modul.*tersedia|module.*available|module.*detail|modul.*detail)\b/i.test(question);
}

export function isLifecycleStatusQuestion(question: string): boolean {
  return /\b(saat ini|sekarang|current(?:ly)?|ada belum|sudah ada|aktif|active|implemented|implementasi|spec|spesifikasi|desain|design|planned|rencana|backlog|blocked|deferred|tertunda|pm activation|aktivasi pm|hasil|terbaru|terbarunya|dari c-?\d{3}|c-?\d{3})\b/i.test(question);
}

function hasLifecycleEvidence(hits: SearchHit[], priorWork: PriorWorkHit[]): boolean {
  const text = [
    ...hits.map((hit) => `${hit.path}\n${hit.snippet}`),
    ...priorWork.map((hit) => `${hit.source}\n${hit.line}`),
  ].join('\n').toLowerCase();
  return /\b(c-?\d{3}|active|implemented|implementasi|spec|spesifikasi|design|desain|planned|rencana|backlog|blocked|deferred|tertunda|not started|closed|done|verified|pm activation|aktivasi pm|planning only|implementation steps|mission|handoff|decision|keputusan)\b/i.test(text);
}

export function isUnsafeAbsoluteAbsence(answer: string, question: string, hits: SearchHit[], priorWork: PriorWorkHit[]): boolean {
  if (!isLifecycleStatusQuestion(question)) return false;
  if (!hasLifecycleEvidence(hits, priorWork)) return false;
  return /^\s*(tidak\.?|tidak ada|belum ada|nggak ada|gak ada|no\.?|none\b)/i.test(answer.trim());
}

function authoritativeHits(hits: SearchHit[]): SearchHit[] {
  return hits.filter((hit) => hit.trust === 'canonical' || hit.trust === 'code' || hit.trust === 'curated' || hit.trust === 'governance');
}

export function sourceFooter(hits: SearchHit[], confidence: number): string[] {
  const top = hits.slice(0, 5);
  if (!top.length) return ['Sumber: tidak ada evidence project yang cukup.'];
  return [
    'Sumber:',
    ...top.map((hit) => `- ${hit.path} (trust=${hit.trust}, score=${Math.round(hit.score * 10) / 10})`),
    `Confidence: ${confidence}%`,
  ];
}

export function formatNeedsEvidence(question: string, hits: SearchHit[], ownership: OwnershipResolution, scope: DomainClassification, showEvidence: boolean, confidence: number): string {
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

export function formatFallbackAnswer(question: string, hits: SearchHit[], critic: CriticReport, priorWork: PriorWorkHit[], iterations: number, ownership: OwnershipResolution, scope: DomainClassification, compact = false, showEvidence = false): string {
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

export function formatFinalCompact(input: {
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
  const lines = [summary, note].filter(Boolean);
  if (input.priorWork.length) lines.push('', `(catatan: sudah pernah dibahas di ${input.priorWork.slice(0, 2).map((hit) => hit.source).join(', ')} — pertimbangkan audit delta, bukan ulang dari nol)`);
  return truncateWithMarker(lines.join('\n'), 1800);
}

export function formatFinalAnswer(input: {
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
