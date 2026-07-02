export type ComposerJudgeVote = 'pass' | 'needs_review' | 'failed';

export type ComposerJudgePoolResult = {
  verdict: ComposerJudgeVote;
  confidence: number;
  consensus: boolean;
  votes: Record<ComposerJudgeVote, number>;
  reasons: string[];
  judges: Array<{ role: string; verdict: ComposerJudgeVote; confidence: number; summary: string }>;
};

export async function runComposerJudgePool(input: {
  hermesRoot?: string;
  llm?: unknown;
  question: string;
  context: string;
  fallbackConfidence?: number;
  timeoutMs?: number;
}): Promise<ComposerJudgePoolResult> {
  const text = `${input.question}\n${input.context}`.toLowerCase();
  const failed = /\b(fail|failed|blocked|critical)\b/.test(text);
  const needsReview = failed || /\b(needs_review|risk|conflict|missing|error)\b/.test(text);
  const verdict: ComposerJudgeVote = failed ? 'failed' : needsReview ? 'needs_review' : 'pass';
  const confidence = Math.max(0, Math.min(100, Math.round(input.fallbackConfidence ?? (verdict === 'pass' ? 75 : 60))));
  return {
    verdict,
    confidence,
    consensus: true,
    votes: { pass: verdict === 'pass' ? 1 : 0, needs_review: verdict === 'needs_review' ? 1 : 0, failed: verdict === 'failed' ? 1 : 0 },
    reasons: [verdict === 'pass' ? 'heuristic pass' : 'heuristic review signal'],
    judges: [{ role: 'heuristic', verdict, confidence, summary: 'Local heuristic judge fallback.' }],
  };
}
