import type { SearchHit } from '../search/search.js';

export type CriticVerdict = 'usable' | 'needs_review' | 'discuss_further';

export type CriticReport = {
  verdict: CriticVerdict;
  evidenceOk: boolean;
  authorityOk: boolean;
  groundedOk: boolean;
  conflicts: string[];
  notes: string[];
  confidence: number;
  /**
   * Always false. A deterministic (lexical/heuristic) critic can verify that a
   * trusted source EXISTS and that the answer talks about the retrieved terms
   * (groundingCoverage); it cannot prove the answer is ENTAILED by that source.
   * `usable` therefore never means acceptance-authoritative PASS — it means
   * "no deterministic objection found". Per AGENTS.md, a `usable`/`PASS` critic
   * result cannot close acceptance or become current proof.
   */
  authoritative: boolean;
  /** A provable answer-vs-trusted-source contradiction was detected. */
  contradictionDetected: boolean;
};

// Deterministic grounding: share of the answer's content words that actually appear in the
// retrieved evidence (hit paths + snippets). Not entailment — it only proves the answer talks
// about what was retrieved, which is enough to stop 'usable' being claimed on unchecked evidence.
const GROUNDING_MIN_COVERAGE = 0.5;

function contentTokens(text: string): string[] {
  return [...new Set(text.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [])];
}

function groundingCoverage(answer: string, hits: SearchHit[]): number {
  const claims = contentTokens(answer);
  if (!claims.length) return 0;
  const evidence = hits.map((hit) => `${hit.path} ${hit.snippet}`).join(' ').toLowerCase();
  if (!evidence.trim()) return 0;
  return claims.filter((claim) => evidence.includes(claim)).length / claims.length;
}

const RULE_DOC_PATTERNS = [
  /authority_order|authority\s+order/i,
  /conflict[_\s-]?matrix/i,
  /final_decision|final\s+decisions/i,
];

const TRUSTED_LABELS = new Set(['curated', 'governance', 'reference']);

// Provable contradiction detection — deterministic only, no LLM.
// Neither detector pretends lexical overlap proves entailment: each requires a
// concrete disagreement (different number on the same noun, or negated vs
// affirmed entity) between the answer and trusted source text.

const NUM_NOUN_RE = /\b(\d+)\s+([a-z][a-z-]{2,})\b/gi;

function stem(word: string): string {
  return word.toLowerCase().slice(0, 5);
}

function numericAssertions(text: string): Map<string, number> {
  const byStem = new Map<string, number>();
  for (const match of text.matchAll(NUM_NOUN_RE)) {
    const value = Number(match[1]);
    const nounStem = stem(match[2]);
    const existing = byStem.get(nounStem);
    // Keep the first value per noun stem; a source citing both 7 and 3 statuses
    // is ambiguous, not provably contradicted by the other side.
    if (existing === undefined) byStem.set(nounStem, value);
  }
  return byStem;
}

// Negation detection. Indonesian has two relevant patterns:
//   (A) object after: "tidak ada <X>" / "tidak memiliki <X>" / "belum ada <X>"
//   (B) subject before: "<X> tidak ada" (e.g. "Role asisten owner tidak ada")
// Optional prepositions (di/ke/dari) may sit between the marker and the object.
const NEGATION_AFTER_RE = /(?:tidak\s+ada|tidak\s+memiliki|belum\s+ada|bukan)\s+(?:(?:di|ke|dari)\s+)?([a-z][a-z-]{2,}(?:\s+[a-z][a-z-]{2,}){0,2})/gi;
const NEGATION_BEFORE_RE = /([a-z][a-z-]{2,}(?:\s+[a-z][a-z-]{2,}){0,2})\s+(?:tidak\s+ada|tidak\s+memiliki|belum\s+ada)/gi;

// Generic words that should not carry a negation claim on their own.
const STOPWORD_STEMS = new Set(['yang', 'ini', 'itu', 'the', 'and', 'for', 'with', 'ada', 'tidak', 'role', 'saya', 'kita']);

function negatedEntityStems(text: string): Set<string> {
  const stems = new Set<string>();
  const addPhrase = (phrase: string) => {
    for (const word of phrase.split(/\s+/)) {
      const s = stem(word);
      if (!STOPWORD_STEMS.has(s) && word.length >= 3) stems.add(s);
    }
  };
  for (const match of text.matchAll(NEGATION_AFTER_RE)) addPhrase(match[1]);
  for (const match of text.matchAll(NEGATION_BEFORE_RE)) addPhrase(match[1]);
  return stems;
}

function detectContradiction(answer: string, hits: SearchHit[]): boolean {
  const trustedSnippets = hits.filter((hit) => TRUSTED_LABELS.has(hit.trust)).map((hit) => hit.snippet).filter((s) => s.length > 0);
  if (!trustedSnippets.length) return false;
  // 1. Numeric mismatch: same noun stem, different count.
  const answerNums = numericAssertions(answer);
  if (answerNums.size > 0) {
    for (const snippet of trustedSnippets) {
      const snippetNums = numericAssertions(snippet);
      for (const [nounStem, answerValue] of answerNums) {
        const snippetValue = snippetNums.get(nounStem);
        if (snippetValue !== undefined && snippetValue !== answerValue) return true;
      }
    }
  }
  // 2. Polarity flip: answer negates an entity a trusted snippet affirms.
  const answerNegations = negatedEntityStems(answer);
  if (answerNegations.size > 0) {
    for (const snippet of trustedSnippets) {
      for (const negatedStem of answerNegations) {
        // Affirmed = entity stem present WITHOUT a negation marker on it.
        const affirmed = new RegExp(`\\b${negatedStem}[a-z-]*\\b`, 'i').test(snippet)
          && !new RegExp(`(?:tidak\\s+ada|tidak\\s+memiliki|belum\\s+ada|bukan)\\s+[a-z\\s-]*\\b${negatedStem}`, 'i').test(snippet);
        if (affirmed) return true;
      }
    }
  }
  return false;
}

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
  const coverage = groundingCoverage(input.answer, input.hits);
  const groundedOk = coverage >= GROUNDING_MIN_COVERAGE;
  if (!evidenceOk) notes.push('No supporting evidence in trusted sources.');
  if (!authorityOk) notes.push('No authority/governance source matched; treat as advisory.');
  if (!groundedOk) notes.push(`Answer not grounded in retrieved evidence (${Math.round(coverage * 100)}% term coverage); cannot be marked usable.`);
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
  const contradictionDetected = detectContradiction(input.answer, input.hits);
  if (contradictionDetected) {
    notes.push('Answer contradicts trusted evidence (numeric mismatch or negation flip).');
    confidence -= 25;
  }
  confidence = Math.max(0, Math.min(100, Math.round(confidence)));
  let verdict: CriticVerdict;
  if (confidence >= 70 && evidenceOk && groundedOk) verdict = 'usable';
  else if (confidence >= 45) verdict = 'needs_review';
  else verdict = 'discuss_further';
  // Fail-closed: a provable contradiction can never yield `usable`, regardless
  // of how strong the lexical evidence presence looked.
  if (contradictionDetected && verdict === 'usable') verdict = 'needs_review';
  return { verdict, evidenceOk, authorityOk, groundedOk, conflicts, notes, confidence, authoritative: false, contradictionDetected };
}

export function mapCriticVerdict(verdict: CriticVerdict | CriticReport): 'PASS' | 'FAIL' | 'BLOCKED' | 'NEEDS_PM_REVIEW' {
  // Accept a full CriticReport so callers cannot bypass the contradiction gate
  // by passing only the verdict string. A contradicted report never maps to PASS.
  if (typeof verdict !== 'string' && verdict.contradictionDetected) {
    return 'NEEDS_PM_REVIEW';
  }
  const v = typeof verdict === 'string' ? verdict : verdict.verdict;
  switch (v) {
    // The deterministic (lexical/heuristic) critic never proves entailment:
    // its strongest result `usable` means only "no deterministic objection
    // found". It is therefore an advisory review outcome — NEVER an
    // acceptance-authoritative PASS (see the `authoritative` doc on
    // CriticReport). `needs_review` and `usable` both route to PM review; the
    // report's notes/confidence still carry the distinction for the caller.
    case 'usable':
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
  const baseVerdict = mapCriticVerdict(critic);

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

  // A deterministic critic can never produce an acceptance-authoritative PASS,
  // so the PASS branch below is effectively unreachable; it is kept for enum
  // completeness. A lexical `usable` verdict reads as advisory review instead.
  const advisoryPASS = baseVerdict === 'NEEDS_PM_REVIEW' && critic.verdict === 'usable';
  return {
    verdict: baseVerdict,
    confidence: critic.confidence,
    recommendation: advisoryPASS
      ? 'Lexical review found no adversarial objection — advisory only, not acceptance-authoritative. PM decision required.'
      : baseVerdict === 'PASS'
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
