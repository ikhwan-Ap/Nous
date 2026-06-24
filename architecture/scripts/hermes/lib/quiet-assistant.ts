import type { PmPersona, PmDecision } from './pm-persona.js';

export type QuietUrgency = 'active' | 'deferred_or_blocked' | 'superseded' | 'unknown';

export type QuietMatch = {
  decision: PmDecision;
  reason: string;
  text: string;
  urgency: QuietUrgency;
};

const ID_PATTERN = /\b(DEC-\d{3}|C-?0?1[0-9]|C-\d{3})\b/i;

function extractIdToken(text: string): string | null {
  const m = text.match(ID_PATTERN);
  if (!m) return null;
  return m[1].toUpperCase().replace(/^(C)0?(\d)/, '$1-$2');
}

function decisionMentions(decision: PmDecision, idToken: string): boolean {
  const haystack = [decision.id, decision.scope || '', decision.decision || '', decision.reason || ''].join(' ').toUpperCase();
  return haystack.includes(idToken.toUpperCase());
}

function classifyUrgency(decision: PmDecision): QuietUrgency {
  const status = (decision.status || '').toLowerCase();
  const body = ((decision.decision || '') + ' ' + (decision.reason || '')).toLowerCase();
  if (status.includes('superseded') || status.includes('revoked')) return 'superseded';
  if (/defer|deferred|blocked|not started|tunda|tertunda|backlog|tanpa.*aktivasi|pm activation/.test(body) || /defer|blocked/.test(status)) return 'deferred_or_blocked';
  if (status.includes('active')) return 'active';
  return 'unknown';
}

export function quietMatchFor(question: string, persona: PmPersona): QuietMatch | null {
  const idToken = extractIdToken(question);
  if (!idToken) return null;
  const exact = persona.decisions.find((d) => d.id.toUpperCase() === idToken.toUpperCase());
  const candidate = exact ?? persona.decisions.find((d) => decisionMentions(d, idToken));
  if (candidate) {
    const urgency = classifyUrgency(candidate);
    return { decision: candidate, reason: candidate.reason || candidate.decision || '', text: formatQuietAnswer(candidate, urgency), urgency };
  }
  // Fallback: PM decision queue (pending/active context entries)
  const queued = persona.queue.find((q) => q.id.toUpperCase() === idToken.toUpperCase());
  if (queued) {
    const asDecision: PmDecision = {
      id: queued.id,
      status: queued.reviewStatus,
      scope: queued.topic,
      decision: queued.topic,
      reason: `Risk ${queued.risk || 'n/a'}; review status: ${queued.reviewStatus || 'n/a'}.`,
      source: 'PM_DECISION_QUEUE.md',
    };
    const urgency: QuietUrgency = /followup|required|pending/i.test(queued.reviewStatus || '') ? 'deferred_or_blocked' : 'active';
    return { decision: asDecision, reason: asDecision.reason || '', text: formatQuietAnswer(asDecision, urgency), urgency };
  }
  return null;
}

export function formatQuietAnswer(decision: PmDecision, urgency: QuietUrgency = classifyUrgency(decision)): string {
  const lines: string[] = [];
  const status = decision.status ? decision.status : 'tercatat';
  if (urgency === 'deferred_or_blocked') {
    lines.push(`${decision.id} — ${status}. Topik ini sudah dibahas dan ditahan.`);
    if (decision.reason) lines.push(`Alasan: ${decision.reason}`);
    lines.push('Kalau mau saya bisa siapkan activation proposal — belum saya jadikan task.');
  } else if (urgency === 'superseded') {
    lines.push(`${decision.id} — ${status}. Sudah di-supersede; gunakan keputusan terbaru sebagai authority.`);
    if (decision.reason) lines.push(`Catatan terakhir: ${decision.reason}`);
  } else if (urgency === 'active') {
    lines.push(`${decision.id} — active. Sudah tercatat sebagai authority operasional.`);
    if (decision.decision) lines.push(`Inti: ${decision.decision}`);
    if (decision.reason) lines.push(`Alasan: ${decision.reason}`);
  } else {
    lines.push(`${decision.id} sudah dibahas. Status: ${status}.`);
    if (decision.reason) lines.push(`Alasan: ${decision.reason}`);
    lines.push('Kalau perlu langkah lanjut, saya bisa siapkan plan — belum saya jadikan task.');
  }
  return lines.join('\n');
}
