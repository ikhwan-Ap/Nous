import { type ChainResult } from './composer-chain.js';

export type ParallelResult = {
  caseId: string;
  mode: 'light' | 'team_review' | 'execution';
  results: ChainResult[];
  merged: {
    verdict: 'PASS' | 'FAIL' | 'BLOCKED' | 'NEEDS_PM_REVIEW' | 'MIXED' | 'PASS_WITH_GAPS';
    confidence: number;
    blockers: string[];
    nonBlockers: string[];
    nextAction: string;
    evidence: string[];
    conflicts: string[];
    suggestedNext: string[];
    evidenceGaps: string[];
    canGoToExecution: boolean;
    requiresPmApproval: boolean;
    /** True when timeouts/errors/gaps prevent treating aggregate as healthy PASS. */
    degraded: boolean;
    /** True when any role ran on truncated/compacted/clipped context. */
    contextTruncated?: boolean;
    clippedPaths?: string[];
  };
  timestamp: string;
  pmNote: string;
};

const UNHEALTHY_STATUSES = new Set(['timeout', 'error', 'parse_error']);

export function aggregateResults(caseId: string, mode: 'light' | 'team_review' | 'execution', results: ChainResult[]): ParallelResult {
  // Timeouts/errors are NOT valid evidence (F-LLM-03). Partial timeout summaries must not enter PASS calculus.
  const validResults = results.filter(r =>
    r.status === 'complete' ||
    r.status === 'blocked',
  );
  const unhealthyResults = results.filter(r => UNHEALTHY_STATUSES.has(r.status));

  if (validResults.length === 0) {
    return {
      caseId,
      mode,
      results,
      merged: {
        verdict: 'BLOCKED',
        confidence: 0,
        blockers: unhealthyResults.length > 0
          ? [`All roles failed, timed out, or blocked (${unhealthyResults.map(r => `${r.role}:${r.status}`).join(', ')})`]
          : ['All roles failed or blocked'],
        nonBlockers: [],
        nextAction: 'PM review: all roles failed',
        evidence: [],
        conflicts: [],
        suggestedNext: [],
        evidenceGaps: unhealthyResults.map(r => `${r.role}: ${r.status}`),
        canGoToExecution: false,
        requiresPmApproval: true,
        degraded: unhealthyResults.length > 0,
        contextTruncated: false,
        clippedPaths: [],
      },
      timestamp: new Date().toISOString(),
      pmNote: 'All roles failed. PM must review.',
    };
  }

  // Collect all blockers and non-blockers
  const allBlockers: string[] = [];
  const allNonBlockers: string[] = [];
  const allEvidence: string[] = [];
  const allConflicts: string[] = [];
  const allSuggestedNext: string[] = [];
  const allEvidenceGaps: string[] = [];
  let totalConfidence = 0;
  let confidenceCount = 0;

  for (const result of unhealthyResults) {
    allEvidenceGaps.push(`${result.role}: ${result.status}${result.reasoning ? ` — ${result.reasoning}` : ''}`);
  }

  for (const result of validResults) {
    allSuggestedNext.push(...result.suggestedNext);
    allEvidenceGaps.push(...result.evidenceGaps);
    if (result.requiresPmApproval) allBlockers.push(`${result.role}: PM approval required`);
    const output = result.output;
    if (output?.summary) {
      try {
        const parsed = JSON.parse(output.summary);
        if (parsed.blockers) allBlockers.push(...parsed.blockers);
        if (parsed.non_blockers) allNonBlockers.push(...parsed.non_blockers);
        if (parsed.evidence) allEvidence.push(...parsed.evidence);
        if (typeof parsed.confidence === 'number') {
          totalConfidence += parsed.confidence;
          confidenceCount += 1;
        }
      } catch {
        // Non-structured output, extract text
        if (result.status === 'blocked') {
          allBlockers.push(`${result.role}: ${result.reasoning}`);
        } else {
          allNonBlockers.push(`${result.role}: ${result.reasoning}`);
        }
      }
    }
  }

  // Determine verdict
  const hasBlockers = allBlockers.length > 0;
  const hasMixed = validResults.some(r => r.status === 'blocked') && validResults.some(r => r.status === 'complete');
  const hasUnhealthy = unhealthyResults.length > 0;
  const contextTruncated = results.some(r => r.contextTruncated === true || r.degraded === true);
  const clippedPaths = [...new Set(results.flatMap(r => r.clippedPaths || []))];
  const degraded = hasUnhealthy || contextTruncated;

  if (contextTruncated) {
    allEvidenceGaps.push('Context truncated/compacted for one or more roles — verdict cannot be clean PASS');
  }

  let verdict: ParallelResult['merged']['verdict'];
  if (hasMixed) {
    verdict = 'MIXED';
  } else if (hasBlockers) {
    verdict = 'BLOCKED';
  } else if (hasUnhealthy || contextTruncated) {
    // Completes exist but timeouts/errors/truncation left gaps — never clean PASS.
    verdict = 'PASS_WITH_GAPS';
  } else {
    verdict = 'PASS';
  }

  // Calculate average confidence
  const avgConfidence = confidenceCount > 0 ? Math.round(totalConfidence / confidenceCount) : 0;

  // Detect conflicts
  const uniqueBlockers = [...new Set(allBlockers)];
  const uniqueNonBlockers = [...new Set(allNonBlockers)];

  // Role disagreement is a conflict. Timeouts/errors are gaps (degraded), not majority-PASS fuel.
  if (hasMixed) {
    allConflicts.push('Mixed verdicts from roles: some PASS, some BLOCKED');
  }

  const requiresPmApproval =
    validResults.some(r => r.requiresPmApproval || r.output?.requiresPmApproval)
    || verdict !== 'PASS'
    || degraded;
  const canGoToExecution = verdict === 'PASS' && !requiresPmApproval && !degraded && validResults.some(r => r.canGoToExecution);

  // Determine next action
  let nextAction: string;
  if (verdict === 'BLOCKED') {
    nextAction = 'PM review required: blockers detected. Override or fix issues.';
  } else if (verdict === 'MIXED') {
    nextAction = 'PM review required: conflicting results. Review evidence and decide.';
  } else if (verdict === 'PASS_WITH_GAPS') {
    nextAction = contextTruncated
      ? 'Context truncated. Do not trust clean PASS. Re-run with smaller targets or higher maxFileChars after PM approve.'
      : 'PM review required: some roles timed out or errored. Do not treat as clean PASS.';
  } else {
    nextAction = 'PM approve: all roles passed. Ready for next step.';
  }

  return {
    caseId,
    mode,
    results,
    merged: {
      verdict,
      confidence: avgConfidence,
      blockers: uniqueBlockers,
      nonBlockers: uniqueNonBlockers,
      nextAction,
      evidence: [...new Set(allEvidence)],
      conflicts: allConflicts,
      suggestedNext: [...new Set(allSuggestedNext)],
      evidenceGaps: [...new Set(allEvidenceGaps)],
      canGoToExecution,
      requiresPmApproval,
      degraded,
      contextTruncated,
      clippedPaths,
    },
    timestamp: new Date().toISOString(),
    pmNote: verdict === 'PASS'
      ? 'All roles agree: PASS. PM can approve.'
      : verdict === 'BLOCKED'
      ? 'Blockers detected. PM must review or override.'
      : verdict === 'PASS_WITH_GAPS'
      ? (contextTruncated
        ? 'Roles ran on truncated/compacted context. Treat as gaps — not a clean PASS.'
        : 'Partial results only (timeouts/errors). PM must review; not a clean PASS.')
      : 'Conflicting results. PM must review and decide.',
  };
}

export function formatParallelResult(result: ParallelResult): string {
  const lines: string[] = [
    `=== PARALLEL RESULTS ===`,
    `Case: ${result.caseId}`,
    `Mode: ${result.mode}`,
    `Timestamp: ${result.timestamp}`,
    '',
    `Verdict: ${result.merged.verdict}`,
    `Confidence: ${result.merged.confidence}%`,
    `Degraded: ${result.merged.degraded ? 'YES' : 'NO'}`,
    '',
    `Blockers:`,
    ...(result.merged.blockers.length > 0
      ? result.merged.blockers.map(b => `- ${b}`)
      : ['- None']),
    '',
    `Non-Blockers:`,
    ...(result.merged.nonBlockers.length > 0
      ? result.merged.nonBlockers.map(n => `- ${n}`)
      : ['- None']),
    '',
    `Evidence:`,
    ...(result.merged.evidence.length > 0
      ? result.merged.evidence.map(e => `- ${e}`)
      : ['- None']),
    '',
    `Conflicts:`,
    ...(result.merged.conflicts.length > 0
      ? result.merged.conflicts.map(c => `- ${c}`)
      : ['- None']),
    '',
    `Next Action: ${result.merged.nextAction}`,
    `Requires PM Approval: ${result.merged.requiresPmApproval ? 'YES' : 'NO'}`,
    `Can Go To Execution: ${result.merged.canGoToExecution ? 'YES' : 'NO'}`,
    result.merged.suggestedNext.length ? `Suggested Next: ${result.merged.suggestedNext.join(', ')}` : 'Suggested Next: None',
    '',
    `PM Note: ${result.pmNote}`,
    '',
    `=== INDIVIDUAL RESULTS ===`,
  ];

  for (const r of result.results) {
    const meta = [];
    if (r.elapsedMs) meta.push(`${r.elapsedMs}ms`);
    if (r.actualModel) meta.push(`model: ${r.actualModel}`);
    if (r.fallbackUsed) meta.push('fallback');
    if (r.attemptedModels && r.attemptedModels.length > 1) meta.push(`tried: ${r.attemptedModels.join(', ')}`);
    const metaStr = meta.length > 0 ? ` [${meta.join(', ')}]` : '';
    lines.push(`- ${r.role}: ${r.status}${metaStr} (confidence: ${r.output?.summary ? 'see evidence' : 'N/A'})`);
  }

  return lines.join('\n');
}
