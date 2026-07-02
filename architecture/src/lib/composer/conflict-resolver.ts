import { type ParallelResult } from './aggregator.js';

export type ConflictResolution = {
  resolved: boolean;
  verdict: 'PASS' | 'FAIL' | 'BLOCKED' | 'NEEDS_PM_REVIEW';
  reasoning: string;
  requiresPmDecision: boolean;
  pmNote: string;
};

export function resolveConflicts(result: ParallelResult): ConflictResolution {
  const { merged, results } = result;
  
  // If no conflicts, just pass through but preserve PM gate from role outputs.
  if (merged.conflicts.length === 0 && merged.verdict !== 'MIXED') {
    return {
      resolved: true,
      verdict: merged.requiresPmApproval ? 'NEEDS_PM_REVIEW' : merged.verdict,
      reasoning: merged.requiresPmApproval ? 'No conflicts, but at least one role requires PM approval.' : 'No conflicts detected. All roles agree.',
      requiresPmDecision: merged.requiresPmApproval,
      pmNote: merged.requiresPmApproval ? 'PM approval required by role output.' : 'All roles agree. PM can approve.',
    };
  }

  // If we have conflicts, we need to resolve them
  const validResults = results.filter(r => r.status === 'complete' || r.status === 'blocked');
  const blockedCount = validResults.filter(r => r.status === 'blocked').length;
  const passCount = validResults.filter(r => r.status === 'complete').length;
  
  // Majority vote
  if (passCount > blockedCount) {
    return {
      resolved: true,
      verdict: 'PASS',
      reasoning: `Majority vote: ${passCount} roles PASS vs ${blockedCount} BLOCKED. Blockers treated as non-blockers.`,
      requiresPmDecision: true, // Still PM decision because there were conflicts
      pmNote: `Majority PASS (${passCount} vs ${blockedCount}). But conflicts exist. PM review recommended.`,
    };
  } else if (blockedCount > passCount) {
    return {
      resolved: true,
      verdict: 'BLOCKED',
      reasoning: `Majority vote: ${blockedCount} roles BLOCKED vs ${passCount} PASS.`,
      requiresPmDecision: false,
      pmNote: `Majority BLOCKED (${blockedCount} vs ${passCount}). PM must override to continue.`,
    };
  } else {
    // Tie
    return {
      resolved: false,
      verdict: 'NEEDS_PM_REVIEW',
      reasoning: 'Tie vote: equal PASS and BLOCKED. PM must decide.',
      requiresPmDecision: true,
      pmNote: 'Tie vote. PM must decide: override or fix blockers.',
    };
  }
}

export function formatConflictResolution(resolution: ConflictResolution): string {
  return [
    '=== CONFLICT RESOLUTION ===',
    `Resolved: ${resolution.resolved ? 'YES' : 'NO'}`,
    `Verdict: ${resolution.verdict}`,
    `Reasoning: ${resolution.reasoning}`,
    `Requires PM Decision: ${resolution.requiresPmDecision ? 'YES' : 'NO'}`,
    `PM Note: ${resolution.pmNote}`,
  ].join('\n');
}
