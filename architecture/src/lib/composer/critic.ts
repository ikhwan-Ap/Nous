import type { SearchHit } from '../search/search.js';

export type CriticVerdict = 'usable' | 'needs_review' | 'discuss_further';

export type CriticReport = {
  verdict: CriticVerdict;
  evidenceOk: boolean;
  authorityOk: boolean;
  conflicts: string[];
  notes: string[];
  confidence: number;
};

const RULE_DOC_PATTERNS = [
  /authority_order|authority\s+order/i,
  /conflict[_\s-]?matrix/i,
  /final_decision|final\s+decisions/i,
];

export function critique(input: {
  question: string;
  answer: string;
  hits: SearchHit[];
  iterations: number;
  baseConfidence: number;
}): CriticReport {
  const notes: string[] = [];
  const conflicts: string[] = [];
  const evidenceOk = input.hits.some((hit) => hit.trust === 'curated' || hit.trust === 'governance' || hit.trust === 'reference');
  const authorityOk = input.hits.some((hit) => RULE_DOC_PATTERNS.some((re) => re.test(hit.path)) || hit.trust === 'governance');
  if (!evidenceOk) notes.push('No supporting evidence in trusted sources.');
  if (!authorityOk) notes.push('No authority/governance source matched; treat as advisory.');
  const lower = input.answer.toLowerCase();
  if (/tidak cukup informasi|tidak ada data|insufficient/i.test(lower)) notes.push('Answer reports insufficient information.');
  if (/lorem ipsum|placeholder|todo:/i.test(lower)) notes.push('Answer looks like placeholder.');
  if (/blocked|do not/.test(lower) && /policy|p-00\d|p-01\d/i.test(lower)) notes.push('Answer references policy code; expand for user.');
  for (const hit of input.hits) {
    if (/conflict[_\s-]?matrix/i.test(hit.path)) {
      conflicts.push(`Cross-check with ${hit.path}`);
    }
  }
  let confidence = input.baseConfidence;
  if (!evidenceOk) confidence -= 30;
  if (!authorityOk) confidence -= 10;
  // Iteration penalty only when answer reports insufficient/placeholder, not for healthy retries.
  const iterationStruggle = input.iterations > 1 && /tidak cukup informasi|tidak ada data|insufficient|lorem ipsum|placeholder|todo:/i.test(lower);
  if (iterationStruggle) confidence -= (input.iterations - 1) * 3;
  if (input.iterations === 0 && evidenceOk && authorityOk) confidence += 5;
  confidence = Math.max(0, Math.min(100, Math.round(confidence)));
  let verdict: CriticVerdict;
  if (confidence >= 70 && evidenceOk) verdict = 'usable';
  else if (confidence >= 45) verdict = 'needs_review';
  else verdict = 'discuss_further';
  return { verdict, evidenceOk, authorityOk, conflicts, notes, confidence };
}

export function mapCriticVerdict(verdict: CriticVerdict): 'PASS' | 'FAIL' | 'BLOCKED' | 'NEEDS_PM_REVIEW' {
  switch (verdict) {
    case 'usable':
      return 'PASS';
    case 'needs_review':
      return 'NEEDS_PM_REVIEW';
    case 'discuss_further':
      return 'FAIL';
    default:
      return 'FAIL';
  }
}

export function generateFinalVerdict(critic: CriticReport, checklistResults: { overall: string }[]): {
  verdict: 'PASS' | 'FAIL' | 'BLOCKED' | 'NEEDS_PM_REVIEW';
  confidence: number;
  recommendation: string;
} {
  const baseVerdict = mapCriticVerdict(critic.verdict);
  
  // Check if any checklist failed
  const hasFailedChecks = checklistResults.some(r => r.overall === 'FAIL');
  const hasPendingChecks = checklistResults.some(r => r.overall === 'PENDING');
  
  if (hasFailedChecks) {
    return {
      verdict: 'FAIL',
      confidence: Math.max(0, critic.confidence - 20),
      recommendation: 'Checklist failed. Fix issues before proceeding.',
    };
  }
  
  if (hasPendingChecks) {
    return {
      verdict: 'NEEDS_PM_REVIEW',
      confidence: Math.max(0, critic.confidence - 10),
      recommendation: 'Some checks pending. PM review required.',
    };
  }
  
  return {
    verdict: baseVerdict,
    confidence: critic.confidence,
    recommendation: baseVerdict === 'PASS' 
      ? 'All checks passed. Ready for PM approval.'
      : baseVerdict === 'NEEDS_PM_REVIEW'
      ? 'Needs review. PM decision required.'
      : 'Blocked. Cannot proceed.',
  };
}

export function detectChallenge(text: string): string | null {
  const lower = text.toLowerCase();
  const triggers: Array<{ pattern: RegExp; signal: string }> = [
    { pattern: /\byakin\b|\byakin\?\b/, signal: 'are_you_sure' },
    { pattern: /\bkok\s+(begitu|gitu|gini)\b/, signal: 'why_so' },
    { pattern: /\bemang(nya)?\b/, signal: 'really' },
    { pattern: /\bsetau\s+saya\b|\bbukannya\b|\bmasa\s+iya\b/, signal: 'i_thought' },
    { pattern: /\bsalah\b|\bgak\s+sesuai\b|\bbeda\b/, signal: 'wrong' },
    { pattern: /\bharusnya\b|\bseharusnya\b/, signal: 'should_be' },
  ];
  for (const trigger of triggers) {
    if (trigger.pattern.test(lower)) return trigger.signal;
  }
  return null;
}

export function detectAntiRepeatHints(answer: string): string[] {
  const hints: string[] = [];
  if (/already (done|fixed|resolved)|sudah (selesai|done|fixed|resolved|dikerjakan)/i.test(answer)) hints.push('answer claims work already done');
  if (/no change(s)? needed|tidak perlu (di)?ubah/i.test(answer)) hints.push('answer claims no change needed');
  return hints;
}
