import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { scanProjectFiles } from '../search/file-scanner.js';
import { prioritizedTrimDetailed, trimContextByTokensDetailed } from '../context/tokenizer.js';
import {
  deriveContextIntegrity,
  shouldBlockAutoPromote,
  downgradeVerdictForTruncation,
} from '../context/context-integrity.js';
import { aggregateResults } from '../composer/aggregator.js';
import { shouldAutoPromoteParallelAggregate, resolveConflicts } from '../composer/conflict-resolver.js';
import type { ChainResult } from '../composer/composer-chain.js';

function fakeRepoWithLargeFile(): string {
  const repo = mkdtempSync(join(tmpdir(), 'hermes-ctx-trunc-'));
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src/big.ts'), 'export const x = 1;\n'.repeat(400));
  execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' });
  return repo;
}

test('file-scanner: truncated evidence is not complete', () => {
  const repo = fakeRepoWithLargeFile();
  try {
    const result = scanProjectFiles(repo, { targets: ['src/big.ts'], maxFileChars: 40 });
    assert.equal(result.completeness.complete, false);
    assert.ok(result.completeness.truncatedFiles + result.completeness.summarizedFiles > 0);
    const integrity = deriveContextIntegrity(result.completeness);
    assert.equal(integrity.contextTruncated, true);
    assert.equal(integrity.degraded, true);
    assert.ok(integrity.clippedPaths.includes('src/big.ts'));
    assert.equal(shouldBlockAutoPromote(integrity), true);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('tokenizer: detailed trim reports truncated=true', () => {
  const detailed = trimContextByTokensDetailed(
    Array.from({ length: 100 }, (_, i) => `row ${i} content`).join('\n'),
    10,
  );
  assert.equal(detailed.truncated, true);
  assert.match(detailed.text, /\[trimmed\]/);
  assert.ok(detailed.originalTokens > detailed.keptTokens);
  assert.ok((detailed.reasons || []).length > 0);

  const sections = [
    '## Case Packet\nimportant',
    '## Scanned Files Evidence\n' + Array.from({ length: 80 }, (_, i) => `ev ${i}`).join('\n'),
    '## Memory Recall\nold',
  ].join('\n\n');
  const prioritized = prioritizedTrimDetailed(sections, 50, 'important');
  assert.equal(prioritized.truncated, true);
  assert.ok((prioritized.reasons || []).length > 0);
});

test('deriveContextIntegrity: pack trim alone is degraded', () => {
  const integrity = deriveContextIntegrity(undefined, { packTrimmed: true });
  assert.equal(integrity.contextTruncated, true);
  assert.equal(downgradeVerdictForTruncation('PASS', integrity), 'PASS_WITH_GAPS');
});

test('aggregator: contextTruncated forces PASS_WITH_GAPS and degraded', () => {
  const results: ChainResult[] = [
    {
      caseId: 'c1',
      role: 'reviewer',
      status: 'complete',
      output: { role: 'reviewer', status: 'complete', needsNextRole: false, requiresPmApproval: false, artifactPath: '', artifactJson: '{}', summary: 'ok', evidenceLinks: [], trustLabel: 'candidate', createdAt: new Date().toISOString(), caseId: 'c1', question: 'q' },
      suggestedNext: [],
      reasoning: 'ok',
      evidenceGaps: [],
      canGoToExecution: true,
      requiresPmApproval: false,
      pmNote: 'ok',
      contextTruncated: true,
      degraded: true,
      clippedPaths: ['src/a.ts'],
    },
    {
      caseId: 'c1',
      role: 'audit',
      status: 'complete',
      output: { role: 'audit', status: 'complete', needsNextRole: false, requiresPmApproval: false, artifactPath: '', artifactJson: '{}', summary: 'ok', evidenceLinks: [], trustLabel: 'candidate', createdAt: new Date().toISOString(), caseId: 'c1', question: 'q' },
      suggestedNext: [],
      reasoning: 'ok',
      evidenceGaps: [],
      canGoToExecution: true,
      requiresPmApproval: false,
      pmNote: 'ok',
    },
  ];
  const aggregated = aggregateResults('c1', 'team_review', results);
  assert.equal(aggregated.merged.verdict, 'PASS_WITH_GAPS');
  assert.equal(aggregated.merged.degraded, true);
  assert.equal(aggregated.merged.contextTruncated, true);
  assert.deepEqual(aggregated.merged.clippedPaths, ['src/a.ts']);

  const resolution = resolveConflicts(aggregated);
  assert.equal(resolution.verdict, 'PASS_WITH_GAPS');
  assert.equal(resolution.requiresPmDecision, true);
  assert.equal(shouldAutoPromoteParallelAggregate({
    evidenceComplete: false,
    resolution,
    aggregatedVerdict: aggregated.merged.verdict,
    averageScore: 90,
    conflicts: [],
    roleStatuses: ['complete', 'complete'],
    degraded: true,
    contextTruncated: true,
  }), false);
});

test('shouldAutoPromoteParallelAggregate: blocks contextTruncated even if otherwise PASS', () => {
  const ok = shouldAutoPromoteParallelAggregate({
    evidenceComplete: true,
    resolution: { resolved: true, verdict: 'PASS', reasoning: 'ok', requiresPmDecision: false, pmNote: 'ok' },
    aggregatedVerdict: 'PASS',
    averageScore: 90,
    conflicts: [],
    roleStatuses: ['complete', 'complete'],
    degraded: false,
    contextTruncated: true,
  });
  assert.equal(ok, false);
});
