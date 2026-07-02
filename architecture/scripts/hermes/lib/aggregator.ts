import { type ChainResult } from './composer-chain.js';

export type ParallelResult = {
  caseId: string;
  mode: 'light' | 'team_review' | 'execution';
  results: ChainResult[];
  merged: {
    verdict: 'PASS' | 'FAIL' | 'BLOCKED' | 'NEEDS_PM_REVIEW' | 'MIXED';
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
  };
  timestamp: string;
  pmNote: string;
};

export function aggregateResults(caseId: string, mode: 'light' | 'team_review' | 'execution', results: ChainResult[]): ParallelResult {
  const validResults = results.filter(r => 
    r.status === 'complete' || 
    r.status === 'blocked' || 
    (r.status === 'timeout' && r.output?.summary) // fallback success promoted
  );
  
  if (validResults.length === 0) {
    return {
      caseId,
      mode,
      results,
      merged: {
        verdict: 'BLOCKED',
        confidence: 0,
        blockers: ['All roles failed or blocked'],
        nonBlockers: [],
        nextAction: 'PM review: all roles failed',
        evidence: [],
        conflicts: [],
        suggestedNext: [],
        evidenceGaps: [],
        canGoToExecution: false,
        requiresPmApproval: true,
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
  
  let verdict: ParallelResult['merged']['verdict'];
  if (hasMixed) {
    verdict = 'MIXED';
  } else if (hasBlockers) {
    verdict = 'BLOCKED';
  } else {
    verdict = 'PASS';
  }

  // Calculate average confidence
  const avgConfidence = confidenceCount > 0 ? Math.round(totalConfidence / confidenceCount) : 0;

  // Detect conflicts
  const uniqueBlockers = [...new Set(allBlockers)];
  const uniqueNonBlockers = [...new Set(allNonBlockers)];
  
  // If we have both PASS and BLOCKED from different roles, that's a conflict
  if (hasMixed) {
    allConflicts.push('Mixed verdicts from roles: some PASS, some BLOCKED');
  }

  const requiresPmApproval = validResults.some(r => r.requiresPmApproval || r.output?.requiresPmApproval) || verdict !== 'PASS';
  const canGoToExecution = verdict === 'PASS' && !requiresPmApproval && validResults.some(r => r.canGoToExecution);

  // Determine next action
  let nextAction: string;
  if (verdict === 'BLOCKED') {
    nextAction = 'PM review required: blockers detected. Override or fix issues.';
  } else if (verdict === 'MIXED') {
    nextAction = 'PM review required: conflicting results. Review evidence and decide.';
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
    },
    timestamp: new Date().toISOString(),
    pmNote: verdict === 'PASS' 
      ? 'All roles agree: PASS. PM can approve.'
      : verdict === 'BLOCKED'
      ? 'Blockers detected. PM must review or override.'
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
