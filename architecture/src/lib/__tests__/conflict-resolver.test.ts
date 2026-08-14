import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateResults, type ParallelResult } from '../composer/aggregator.js';
import {
  resolveConflicts,
  shouldAutoPromoteParallelAggregate,
} from '../composer/conflict-resolver.js';
import type { ChainResult } from '../composer/composer-chain.js';

function mockResult(partial: Partial<ChainResult> & Pick<ChainResult, 'role' | 'status'>): ChainResult {
  return {
    caseId: 'CASE-1',
    suggestedNext: [],
    reasoning: `${partial.role} ${partial.status}`,
    evidenceGaps: [],
    canGoToExecution: partial.status === 'complete',
    requiresPmApproval: false,
    pmNote: '',
    output: partial.output ?? (partial.status === 'complete' || partial.status === 'blocked'
      ? {
          role: partial.role,
          status: partial.status === 'blocked' ? 'blocked' : 'complete',
          needsNextRole: false,
          requiresPmApproval: false,
          artifactPath: '',
          artifactJson: '',
          summary: JSON.stringify({
            verdict: partial.status === 'blocked' ? 'BLOCKED' : 'PASS',
            blockers: partial.status === 'blocked' ? ['blocker'] : [],
            non_blockers: partial.status === 'complete' ? ['ok'] : [],
            next_action: 'continue',
            confidence: 80,
            evidence: ['e1'],
          }),
          evidenceLinks: [],
          trustLabel: 'candidate',
          createdAt: new Date().toISOString(),
          caseId: 'CASE-1',
          question: 'q',
        }
      : null),
    ...partial,
  };
}

test('resolveConflicts: majority complete with conflicts is NEVER PASS', () => {
  const aggregated: ParallelResult = {
    caseId: 'C',
    mode: 'team_review',
    results: [
      mockResult({ role: 'architect', status: 'complete' }),
      mockResult({ role: 'planner', status: 'complete' }),
      mockResult({ role: 'reviewer', status: 'blocked' }),
    ],
    merged: {
      verdict: 'MIXED',
      confidence: 70,
      blockers: ['blocker'],
      nonBlockers: ['ok'],
      nextAction: 'review',
      evidence: [],
      conflicts: ['Mixed verdicts from roles: some PASS, some BLOCKED'],
      suggestedNext: [],
      evidenceGaps: [],
      canGoToExecution: false,
      requiresPmApproval: true,
      degraded: false,
    },
    timestamp: new Date().toISOString(),
    pmNote: 'conflict',
  };

  const resolution = resolveConflicts(aggregated);
  assert.notEqual(resolution.verdict, 'PASS');
  assert.equal(resolution.verdict, 'NEEDS_PM_REVIEW');
  assert.equal(resolution.requiresPmDecision, true);
  assert.equal(resolution.resolved, false);
});

test('resolveConflicts: majority blocked stays BLOCKED', () => {
  const aggregated: ParallelResult = {
    caseId: 'C',
    mode: 'team_review',
    results: [
      mockResult({ role: 'architect', status: 'complete' }),
      mockResult({ role: 'reviewer', status: 'blocked' }),
      mockResult({ role: 'audit', status: 'blocked' }),
    ],
    merged: {
      verdict: 'MIXED',
      confidence: 50,
      blockers: ['a', 'b'],
      nonBlockers: [],
      nextAction: 'review',
      evidence: [],
      conflicts: ['Mixed verdicts from roles: some PASS, some BLOCKED'],
      suggestedNext: [],
      evidenceGaps: [],
      canGoToExecution: false,
      requiresPmApproval: true,
      degraded: false,
    },
    timestamp: new Date().toISOString(),
    pmNote: 'conflict',
  };

  const resolution = resolveConflicts(aggregated);
  assert.equal(resolution.verdict, 'BLOCKED');
  assert.notEqual(resolution.verdict, 'PASS');
});

test('aggregateResults: timeout with summary does not yield clean PASS', () => {
  const aggregated = aggregateResults('CASE-1', 'team_review', [
    mockResult({ role: 'architect', status: 'complete' }),
    mockResult({
      role: 'reviewer',
      status: 'timeout',
      output: {
        role: 'reviewer',
        status: 'incomplete',
        needsNextRole: false,
        requiresPmApproval: false,
        artifactPath: '',
        artifactJson: '',
        summary: JSON.stringify({ verdict: 'PASS', blockers: [], non_blockers: ['partial'], confidence: 60, evidence: [] }),
        evidenceLinks: [],
        trustLabel: 'draft',
        createdAt: new Date().toISOString(),
        caseId: 'CASE-1',
        question: 'q',
      },
    }),
  ]);

  assert.notEqual(aggregated.merged.verdict, 'PASS');
  assert.equal(aggregated.merged.verdict, 'PASS_WITH_GAPS');
  assert.equal(aggregated.merged.degraded, true);
  assert.equal(aggregated.merged.requiresPmApproval, true);
  assert.equal(aggregated.merged.canGoToExecution, false);
  assert.ok(aggregated.merged.evidenceGaps.some((g) => g.includes('reviewer: timeout')));

  const resolution = resolveConflicts(aggregated);
  assert.equal(resolution.verdict, 'PASS_WITH_GAPS');
  assert.equal(resolution.requiresPmDecision, true);
  assert.notEqual(resolution.verdict, 'PASS');
});

test('aggregateResults: all complete still PASS and not degraded', () => {
  const aggregated = aggregateResults('CASE-1', 'team_review', [
    mockResult({ role: 'architect', status: 'complete' }),
    mockResult({ role: 'planner', status: 'complete' }),
  ]);
  assert.equal(aggregated.merged.verdict, 'PASS');
  assert.equal(aggregated.merged.degraded, false);
  assert.equal(aggregated.merged.conflicts.length, 0);

  const resolution = resolveConflicts(aggregated);
  assert.equal(resolution.verdict, 'PASS');
  assert.equal(resolution.requiresPmDecision, false);
});

test('shouldAutoPromoteParallelAggregate blocks conflicts, degraded, timeouts', () => {
  const clean = {
    evidenceComplete: true,
    resolution: {
      resolved: true,
      verdict: 'PASS' as const,
      reasoning: 'ok',
      requiresPmDecision: false,
      pmNote: 'ok',
    },
    aggregatedVerdict: 'PASS' as const,
    averageScore: 80,
    conflicts: [] as string[],
    roleStatuses: ['complete', 'complete'],
    degraded: false,
  };
  assert.equal(shouldAutoPromoteParallelAggregate(clean), true);

  assert.equal(shouldAutoPromoteParallelAggregate({
    ...clean,
    conflicts: ['Mixed verdicts'],
  }), false);

  assert.equal(shouldAutoPromoteParallelAggregate({
    ...clean,
    degraded: true,
  }), false);

  assert.equal(shouldAutoPromoteParallelAggregate({
    ...clean,
    roleStatuses: ['complete', 'timeout'],
  }), false);

  assert.equal(shouldAutoPromoteParallelAggregate({
    ...clean,
    resolution: { ...clean.resolution, verdict: 'PASS_WITH_GAPS', requiresPmDecision: true, resolved: false },
    aggregatedVerdict: 'PASS_WITH_GAPS',
  }), false);

  assert.equal(shouldAutoPromoteParallelAggregate({
    ...clean,
    averageScore: 69,
  }), false);
});
