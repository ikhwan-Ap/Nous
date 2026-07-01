import type { ConsolidatedAuditReport } from './audit-normalizer.js';

export type ConsolidationJudgeResult = {
  verdict: 'pass' | 'needs_review' | 'failed';
  confidence: number;
  reasons: string[];
};

export async function judgeConsolidatedAudit(input: { hermesRoot?: string; llm?: unknown; question?: string; timeoutMs?: number; report: ConsolidatedAuditReport }): Promise<ConsolidationJudgeResult> {
  const highRisk = input.report.allFindings.filter(f => f.severity === 'critical' || f.severity === 'high').length;
  const verdict = input.report.pipelineFailures.length ? 'needs_review' : highRisk ? 'needs_review' : 'pass';
  return {
    verdict,
    confidence: highRisk ? 70 : 80,
    reasons: highRisk ? [`${highRisk} high-risk finding(s)`] : ['heuristic audit consolidation'],
  };
}
