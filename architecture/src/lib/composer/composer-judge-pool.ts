import type { LlmClient } from '../core/llm.js';
import { existsSync, readFileSync } from 'fs';
import type { ContextCompleteness } from '../search/file-scanner.js';

export type ComposerJudgeVote = 'pass' | 'needs_review' | 'failed';

export type ComposerJudgePoolResult = {
  verdict: ComposerJudgeVote;
  confidence: number;
  consensus: boolean;
  votes: Record<ComposerJudgeVote, number>;
  reasons: string[];
  judges: Array<{ role: string; verdict: ComposerJudgeVote; confidence: number; summary: string }>;
  mode: 'llm' | 'heuristic';
  degraded: boolean;
  fallbackUsed: boolean;
  error?: string;
  coverage?: string;
};

type ParsedJudge = { verdict: ComposerJudgeVote; confidence: number; reasons: string[]; summary: string };

function votesFor(verdict: ComposerJudgeVote): Record<ComposerJudgeVote, number> {
  return { pass: verdict === 'pass' ? 1 : 0, needs_review: verdict === 'needs_review' ? 1 : 0, failed: verdict === 'failed' ? 1 : 0 };
}

function heuristicJudge(input: { question: string; context: string; fallbackConfidence?: number }, fallbackReason?: string): ComposerJudgePoolResult {
  const text = `${input.question}\n${input.context}`.toLowerCase();
  const failed = /\b(fail|failed|blocked|critical)\b/.test(text);
  const needsReview = failed || /\b(needs_review|risk|conflict|missing|error)\b/.test(text);
  const verdict: ComposerJudgeVote = failed ? 'failed' : needsReview ? 'needs_review' : 'pass';
  const confidence = Math.max(0, Math.min(100, Math.round(input.fallbackConfidence ?? (verdict === 'pass' ? 75 : 60))));
  const degraded = Boolean(fallbackReason);
  const reasons = [fallbackReason, verdict === 'pass' ? 'heuristic pass' : 'heuristic review signal'].filter(Boolean) as string[];
  return {
    verdict,
    confidence: degraded ? Math.min(confidence, 60) : confidence,
    consensus: true,
    votes: votesFor(verdict),
    reasons,
    judges: [{ role: 'heuristic', verdict, confidence: degraded ? Math.min(confidence, 60) : confidence, summary: degraded ? `Local heuristic fallback: ${fallbackReason}` : 'Local heuristic judge fallback.' }],
    mode: 'heuristic',
    degraded,
    fallbackUsed: degraded,
    error: fallbackReason,
  };
}

function contextWithArtifacts(context: string, artifactPaths?: string[]): string {
  const artifacts: string[] = [];
  const warnings: string[] = [];
  for (const path of (artifactPaths || []).filter((p) => typeof p === 'string' && p.trim()).slice(0, 12)) {
    if (!existsSync(path)) {
      warnings.push(`missing artifact: ${path}`);
      continue;
    }
    try {
      const content = readFileSync(path, 'utf8');
      if (!content.trim()) {
        warnings.push(`empty artifact: ${path}`);
        continue;
      }
      artifacts.push([`## Artifact: ${path}`, content.slice(0, 20_000)].join('\n'));
    } catch (err) {
      warnings.push(`unreadable artifact: ${path} (${err instanceof Error ? err.message : String(err)})`);
    }
  }
  if (!artifacts.length && !warnings.length) return context;
  return [
    context,
    warnings.length ? `## Artifact Read Warnings\n${warnings.map((w) => `- ${w}`).join('\n')}` : '',
    artifacts.length ? '## Full Role Artifacts' : '',
    ...artifacts,
  ].filter(Boolean).join('\n\n').slice(0, 120_000);
}

function isLlmClient(value: unknown): value is Pick<LlmClient, 'chat' | 'chatWithMeta'> {
  return !!value && typeof value === 'object' && typeof (value as { chat?: unknown }).chat === 'function';
}

function normalizeVerdict(value: unknown): ComposerJudgeVote | null {
  const text = String(value || '').trim().toLowerCase();
  if (['pass', 'passed', 'ok'].includes(text)) return 'pass';
  if (['needs_review', 'needs-review', 'needs review', 'needs_pm_review', 'needs-pm-review'].includes(text)) return 'needs_review';
  if (['failed', 'fail', 'blocked'].includes(text)) return 'failed';
  return null;
}

function parseJudgeResponse(content: string): ParsedJudge | null {
  const cleaned = content.replace(/```json|```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
    const verdict = normalizeVerdict(parsed.verdict || parsed.decision || parsed.status);
    if (!verdict) return null;
    const rawConfidence = Number(parsed.confidence ?? parsed.score ?? 50);
    const confidence = Math.max(0, Math.min(100, Math.round(rawConfidence <= 1 ? rawConfidence * 100 : rawConfidence)));
    const reasons = Array.isArray(parsed.reasons)
      ? parsed.reasons.map(String).filter(Boolean).slice(0, 5)
      : [String(parsed.reason || parsed.summary || verdict)].filter(Boolean);
    const summary = String(parsed.summary || reasons.join(' | ') || verdict).slice(0, 500);
    return { verdict, confidence, reasons, summary };
  } catch {
    return null;
  }
}

function formatCoverage(completeness?: ContextCompleteness): string {
  if (!completeness) return '';
  return `Evidence Coverage: ${completeness.requestedFiles} requested; ${completeness.fullFiles} full; ${completeness.summarizedFiles} summarized; ${completeness.truncatedFiles} truncated; ${completeness.omittedFiles} omitted. Complete=${completeness.complete}`;
}

export async function runComposerJudgePool(input: {
  hermesRoot?: string;
  llm?: unknown;
  question: string;
  context: string;
  artifactPaths?: string[];
  fallbackConfidence?: number;
  timeoutMs?: number;
  completeness?: ContextCompleteness;
}): Promise<ComposerJudgePoolResult> {
  const judgeContext = contextWithArtifacts(input.context, input.artifactPaths);
  const coverage = formatCoverage(input.completeness);

  if (input.completeness && !input.completeness.complete) {
    const blockReason = `Evidence incomplete: truncated=${input.completeness.truncatedFiles}, summarized=${input.completeness.summarizedFiles}, omitted=${input.completeness.omittedFiles}. PASS blocked.`;
    const result = heuristicJudge({ ...input, context: judgeContext }, blockReason);
    return { ...result, coverage, degraded: true, verdict: result.verdict === 'pass' ? 'needs_review' : result.verdict };
  }

  if (isLlmClient(input.llm)) {
    const prompt = [
      'Judge the supplied multi-role audit evidence.',
      'Return JSON only with shape:',
      '{"verdict":"pass|needs_review|failed","confidence":0-100,"reasons":["..."],"summary":"..."}',
      'Use pass only when evidence is complete, consistent, and no blocker exists.',
      'Use needs_review for conflicts, missing evidence, uncertainty, or non-critical blockers.',
      'Use failed for hard failures, critical blockers, or unusable role output.',
      coverage ? `\n${coverage}` : '',
      '',
      input.question,
    ].join('\n');
    try {
      const role = 'reviewer';
      const content = input.llm.chatWithMeta
        ? (await input.llm.chatWithMeta(prompt, judgeContext, role, { timeoutMs: input.timeoutMs, maxRetries: 0 })).content
        : await input.llm.chat(prompt, judgeContext, role, { timeoutMs: input.timeoutMs, maxRetries: 0 });
      const parsed = content ? parseJudgeResponse(content) : null;
      if (parsed) {
        return {
          verdict: parsed.verdict,
          confidence: parsed.confidence,
          consensus: true,
          votes: votesFor(parsed.verdict),
          reasons: parsed.reasons,
          judges: [{ role: 'composer_judge', verdict: parsed.verdict, confidence: parsed.confidence, summary: parsed.summary }],
          mode: 'llm',
          degraded: false,
          fallbackUsed: false,
        };
      }
      return heuristicJudge({ ...input, context: judgeContext }, 'llm_judge_parse_failed');
    } catch (err) {
      return heuristicJudge({ ...input, context: judgeContext }, `llm_judge_call_failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return heuristicJudge({ ...input, context: judgeContext }, 'llm_client_unavailable');
}
