import { type ParallelResult } from './aggregator.js';

export type ConflictResolution = {
  resolved: boolean;
  verdict: 'PASS' | 'FAIL' | 'BLOCKED' | 'NEEDS_PM_REVIEW' | 'PASS_WITH_GAPS';
  reasoning: string;
  requiresPmDecision: boolean;
  pmNote: string;
};

export type AutoPromoteGateInput = {
  evidenceComplete: boolean;
  resolution: ConflictResolution;
  aggregatedVerdict: ParallelResult['merged']['verdict'];
  averageScore: number;
  conflicts: string[];
  roleStatuses: Array<string | undefined | null>;
  degraded?: boolean;
  contextTruncated?: boolean;
  /** Live evidence appended under a frozen pack — never auto-promote. */
  liveEvidenceAppended?: boolean;
};

/**
 * Auto-promote must never fire on conflict, timeout/error roles, degraded aggregate,
 * truncated context, liveEvidenceAppended, or anything other than a clean unanimous PASS with quality ≥70.
 */
export function shouldAutoPromoteParallelAggregate(input: AutoPromoteGateInput): boolean {
  const unhealthyRole = input.roleStatuses.some((status) =>
    status === 'timeout' || status === 'error' || status === 'parse_error' || status === 'blocked',
  );
  if (!input.evidenceComplete) return false;
  if (!input.resolution.resolved) return false;
  if (input.resolution.requiresPmDecision) return false;
  if (input.resolution.verdict !== 'PASS') return false;
  if (input.aggregatedVerdict !== 'PASS') return false;
  if (input.averageScore < 70) return false;
  if (input.conflicts.length > 0) return false;
  if (input.degraded === true) return false;
  if (input.contextTruncated === true) return false;
  if (input.liveEvidenceAppended === true) return false;
  if (unhealthyRole) return false;
  return true;
}

export function resolveConflicts(result: ParallelResult): ConflictResolution {
  const { merged, results } = result;

  // If no role conflicts / MIXED, pass through (including PASS_WITH_GAPS / degraded gaps).
  if (merged.conflicts.length === 0 && merged.verdict !== 'MIXED') {
    const mappedVerdict =
      merged.verdict === 'PASS_WITH_GAPS' || merged.degraded
        ? 'PASS_WITH_GAPS'
        : merged.requiresPmApproval
          ? 'NEEDS_PM_REVIEW'
          : merged.verdict === 'FAIL'
            ? 'FAIL'
            : merged.verdict === 'BLOCKED'
              ? 'BLOCKED'
              : merged.verdict === 'NEEDS_PM_REVIEW'
                ? 'NEEDS_PM_REVIEW'
                : 'PASS';
    const needsPm =
      mappedVerdict !== 'PASS'
      && mappedVerdict !== 'BLOCKED'
      && mappedVerdict !== 'FAIL';
    return {
      resolved: mappedVerdict === 'PASS' || mappedVerdict === 'BLOCKED' || mappedVerdict === 'FAIL',
      verdict: mappedVerdict,
      reasoning:
        mappedVerdict === 'PASS'
          ? 'No conflicts detected. All roles agree.'
          : mappedVerdict === 'PASS_WITH_GAPS'
            ? 'No role conflicts, but gaps/timeouts/truncated context prevent a clean PASS.'
            : merged.requiresPmApproval
              ? 'No conflicts, but at least one role requires PM approval.'
              : `Aggregate verdict ${mappedVerdict} without role conflicts.`,
      requiresPmDecision: needsPm,
      pmNote:
        mappedVerdict === 'PASS'
          ? 'All roles agree. PM can approve.'
          : mappedVerdict === 'PASS_WITH_GAPS'
            ? (merged.contextTruncated
              ? 'Context truncated. Do not auto-promote. Re-run with smaller targets or higher maxFileChars after PM approve.'
              : 'Gaps present. PM must review before treating as PASS.')
            : 'PM approval required by role output.',
    };
  }

  // Unresolved conflicts / MIXED / degraded: never silent PASS (F-LLM-02).
  const validResults = results.filter(r => r.status === 'complete' || r.status === 'blocked');
  const blockedCount = validResults.filter(r => r.status === 'blocked').length;
  const passCount = validResults.filter(r => r.status === 'complete').length;
  const conflictCount = merged.conflicts.length;

  if (blockedCount > passCount) {
    return {
      resolved: true,
      verdict: 'BLOCKED',
      reasoning: `Majority blocked (${blockedCount} BLOCKED vs ${passCount} PASS) with ${conflictCount} conflict(s).`,
      requiresPmDecision: false,
      pmNote: `Majority BLOCKED (${blockedCount} vs ${passCount}). PM must override to continue.`,
    };
  }

  // Majority complete-or-tie with conflicts: escalate — never map to PASS.
  return {
    resolved: false,
    verdict: 'NEEDS_PM_REVIEW',
    reasoning:
      conflictCount > 0
        ? `Unresolved conflicts (${conflictCount}). Majority complete does not imply PASS.`
        : merged.degraded
          ? 'Aggregate degraded (timeouts/gaps). Clean PASS forbidden.'
          : 'Mixed or conflicted role outputs. PM must decide.',
    requiresPmDecision: true,
    pmNote:
      conflictCount > 0
        ? `Conflicts exist (${conflictCount}). Do not treat as PASS. PM review required.`
        : 'Degraded or mixed aggregate. PM review required.',
  };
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
