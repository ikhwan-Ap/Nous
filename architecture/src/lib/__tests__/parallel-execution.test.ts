import { existsSync, mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { aggregateResults, formatParallelResult } from '../composer/aggregator.js';
import { resolveConflicts, formatConflictResolution } from '../composer/conflict-resolver.js';
import { runParallelComposerChain } from '../composer/composer-chain.js';
import { createSharedContext, isContextExpired } from '../context/context-builder.js';
import { checkBudget } from '../context/context-budget.js';
import { validateStructuredOutput } from '../reporting/structured-output.js';
import { extractLlmContent } from '../core/llm.js';
import { createArtifactRegistry, type RoleOutput } from '../persistence/artifact-registry.js';

// Helper function to check conditions
function check(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ FAILED: ${message}`);
    process.exit(1);
  }
  console.log(`✅ ${message}`);
}

// Mock data
const mockChainResult = (role: string, status: string, summary: string) => ({
  caseId: 'TEST-001',
  role: role as any,
  status: status as any,
  output: {
    role: role as any,
    status: status as any,
    needsNextRole: false,
    requiresPmApproval: false,
    artifactPath: '',
    artifactJson: '',
    summary,
    evidenceLinks: [],
    trustLabel: 'candidate' as const,
    createdAt: new Date().toISOString(),
    caseId: 'TEST-001',
    question: 'Test question',
  },
  suggestedNext: [],
  reasoning: `${role} reasoning`,
  evidenceGaps: [],
  canGoToExecution: status === 'complete',
  requiresPmApproval: false,
  pmNote: `${role} note`,
});

console.log('🧪 Running Parallel Execution Tests...\n');

// Test 1: Aggregate results
console.log('Test 1: Aggregate results');
const results = [
  mockChainResult('architect', 'complete', JSON.stringify({
    verdict: 'PASS',
    blockers: [],
    non_blockers: ['Structure OK'],
    next_action: 'Continue',
    confidence: 90,
    evidence: ['File A'],
  })),
  mockChainResult('planner', 'complete', JSON.stringify({
    verdict: 'PASS',
    blockers: [],
    non_blockers: ['Plan valid'],
    next_action: 'Continue',
    confidence: 85,
    evidence: ['File B'],
  })),
  mockChainResult('reviewer', 'complete', JSON.stringify({
    verdict: 'PASS',
    blockers: [],
    non_blockers: ['Review passed'],
    next_action: 'Continue',
    confidence: 95,
    evidence: ['File C'],
  })),
];

const aggregated = aggregateResults('TEST-001', 'team_review', results);
check(aggregated.merged.verdict === 'PASS', 'Aggregate results: PASS');
check(aggregated.merged.confidence === 90, 'Average confidence: 90');

// Test 2: Conflict resolution
console.log('\nTest 2: Conflict resolution');
const conflictResults = [
  mockChainResult('architect', 'complete', JSON.stringify({
    verdict: 'PASS',
    blockers: [],
    non_blockers: ['Structure OK'],
    next_action: 'Continue',
    confidence: 90,
    evidence: ['File A'],
  })),
  mockChainResult('reviewer', 'blocked', JSON.stringify({
    verdict: 'BLOCKED',
    blockers: ['Security issue'],
    non_blockers: [],
    next_action: 'Fix first',
    confidence: 70,
    evidence: ['File B'],
  })),
];

const conflictAggregated = aggregateResults('TEST-002', 'team_review', conflictResults);
check(conflictAggregated.merged.verdict === 'MIXED', 'Conflict detected: MIXED');

const resolution = resolveConflicts(conflictAggregated);
check(resolution.verdict === 'NEEDS_PM_REVIEW', 'Conflict resolution: NEEDS_PM_REVIEW');
check(resolution.requiresPmDecision === true, 'PM decision required: true');
check(resolution.verdict !== 'PASS', 'Conflict resolution never silent PASS');

// Test 2b: Majority complete with conflicts still never PASS (F-LLM-02)
console.log('\nTest 2b: Majority complete with conflicts never PASS');
const majorityConflictResults = [
  mockChainResult('architect', 'complete', JSON.stringify({
    verdict: 'PASS', blockers: [], non_blockers: ['ok'], next_action: 'Continue', confidence: 90, evidence: ['A'],
  })),
  mockChainResult('planner', 'complete', JSON.stringify({
    verdict: 'PASS', blockers: [], non_blockers: ['ok'], next_action: 'Continue', confidence: 85, evidence: ['B'],
  })),
  mockChainResult('reviewer', 'blocked', JSON.stringify({
    verdict: 'BLOCKED', blockers: ['Security issue'], non_blockers: [], next_action: 'Fix', confidence: 70, evidence: ['C'],
  })),
];
const majorityAggregated = aggregateResults('TEST-002b', 'team_review', majorityConflictResults);
check(majorityAggregated.merged.verdict === 'MIXED', 'Majority conflict aggregate: MIXED');
const majorityResolution = resolveConflicts(majorityAggregated);
check(majorityResolution.verdict !== 'PASS', 'Majority complete with conflicts is not PASS');
check(majorityResolution.verdict === 'NEEDS_PM_REVIEW', 'Majority complete with conflicts → NEEDS_PM_REVIEW');

// Test 2c: Timeout excluded from clean PASS (F-LLM-03)
console.log('\nTest 2c: Timeout does not yield clean PASS');
const timeoutAgg = aggregateResults('TEST-002c', 'team_review', [
  mockChainResult('architect', 'complete', JSON.stringify({
    verdict: 'PASS', blockers: [], non_blockers: ['ok'], next_action: 'Continue', confidence: 90, evidence: ['A'],
  })),
  mockChainResult('reviewer', 'timeout', JSON.stringify({
    verdict: 'PASS', blockers: [], non_blockers: ['partial'], next_action: 'Continue', confidence: 40, evidence: ['B'],
  })),
]);
check(timeoutAgg.merged.verdict !== 'PASS', 'Timeout aggregate is not PASS');
check(timeoutAgg.merged.degraded === true, 'Timeout aggregate marked degraded');
check(timeoutAgg.merged.verdict === 'PASS_WITH_GAPS', 'Timeout aggregate: PASS_WITH_GAPS');

// Test 3: Shared context
console.log('\nTest 3: Shared context');
const shared = createSharedContext([], { maxInputTokens: 1000, maxContextChars: 4000 });
check(shared.usedTokens === 0, 'Shared context created with 0 tokens');
check(isContextExpired(shared, 300000) === false, 'Context not expired');

// Test 4: Budget check
console.log('\nTest 4: Budget check');
const budgetResult = checkBudget(5000, 'light');
check(budgetResult.withinBudget === true, 'Light mode budget: within budget');
check(budgetResult.needsCompact === false, 'Light mode budget: no compact needed');

const budgetResultOver = checkBudget(9000, 'light');
check(budgetResultOver.blockHeavy === true, 'Light mode over budget: block heavy');

// Test 5: Structured output validation
console.log('\nTest 5: Structured output validation');
const validOutput = {
  verdict: 'PASS',
  blockers: [],
  non_blockers: ['Test passed'],
  next_action: 'Continue',
  confidence: 95,
  evidence: ['File A'],
};
const validation = validateStructuredOutput(validOutput);
check(validation.valid === true, 'Valid structured output: accepted');

const invalidOutput = {
  verdict: 'INVALID',
  blockers: [],
  non_blockers: [],
  next_action: '',
  confidence: 150,
  evidence: [],
};
const invalidValidation = validateStructuredOutput(invalidOutput);
check(invalidValidation.valid === false, 'Invalid structured output: rejected');

// Test 6: Format output
console.log('\nTest 6: Format output');
const formatted = formatParallelResult(aggregated);
check(formatted.includes('PARALLEL RESULTS'), 'Format includes header');
check(formatted.includes('PASS'), 'Format includes verdict');

// Test 7: Parallel timeout aborts in-flight LLM call
console.log('\nTest 7: Parallel timeout aborts in-flight LLM call');
const abortState = { observed: false };
const slowLlm = {
  chat: async () => null,
  chatWithMeta: async (_question: string, _context: string, role: string, options?: { signal?: AbortSignal }) => {
    return await new Promise<{ content: string | null; model: string; elapsedMs: number }>((resolve) => {
      const finish = (content: string | null) => resolve({ content, model: 'slow-model', elapsedMs: 100 });
      if (options?.signal?.aborted) {
        abortState.observed = true;
        finish(null);
        return;
      }
      options?.signal?.addEventListener('abort', () => {
        abortState.observed = true;
        finish(null);
      }, { once: true });
      setTimeout(() => finish('late answer that should be aborted'), 6_000);
    });
  },
  modelFor: () => 'slow-model',
  hasConfig: () => true,
  overrideModel: () => undefined,
};
const timeoutResults = await runParallelComposerChain({
  llm: slowLlm as any,
  artifactRegistry: { createCase: () => 'TEST-ABORT', registerArtifact: () => undefined } as any,
  hermesRoot: process.cwd(),
  monorepoRoot: process.cwd(),
  projectSlug: 'test-project',
  databaseUrl: '',
}, {
  question: 'force timeout abort regression',
  role: 'reviewer' as any,
  caseId: 'TEST-ABORT',
  evidenceMode: 'packet_only',
}, ['reviewer' as any], false, { reviewer: 'slow-model' }, {}, {
  timeoutMs: 20,
  staggerMs: 0,
  maxRetries: 0,
  enableFallback: false,
});
check(timeoutResults[0]?.status === 'timeout', 'Parallel timeout result returned');
check(abortState.observed, 'Parallel timeout aborts in-flight LLM request');

// Test 8: LLM content extraction supports alternate provider shapes
console.log('\nTest 8: LLM content extraction supports alternate provider shapes');
check(extractLlmContent({ choices: [{ message: { content: [{ type: 'text', text: 'array content' }] } }] }) === 'array content', 'Extracts array message content');
check(extractLlmContent({ choices: [{ message: { reasoning_content: 'reasoning-only content' } }] }) === 'reasoning-only content', 'Extracts reasoning_content fallback');
check(extractLlmContent({ output_text: 'responses API content' }) === 'responses API content', 'Extracts output_text fallback');

// Test 9: Completed provider response without content is not mislabeled timeout
console.log('\nTest 9: Completed provider response without content is parse_error');
const noContentLlm = {
  chat: async () => null,
  chatWithMeta: async () => ({ content: null, model: 'no-content-model', elapsedMs: 25, status: 'no_content', error: 'no parsable content' }),
  modelFor: () => 'no-content-model',
  hasConfig: () => true,
  overrideModel: () => undefined,
};
const noContentResults = await runParallelComposerChain({
  llm: noContentLlm as any,
  artifactRegistry: { createCase: () => 'TEST-NO-CONTENT', registerArtifact: () => undefined } as any,
  hermesRoot: process.cwd(),
  monorepoRoot: process.cwd(),
  projectSlug: 'test-project',
  databaseUrl: '',
}, {
  question: 'force no content parse regression',
  role: 'reviewer' as any,
  caseId: 'TEST-NO-CONTENT',
  evidenceMode: 'packet_only',
}, ['reviewer' as any], false, { reviewer: 'no-content-model' }, {}, {
  timeoutMs: 5_000,
  staggerMs: 0,
  maxRetries: 0,
  enableFallback: false,
});
check(noContentResults[0]?.status === 'parse_error', 'No-content provider completion returns parse_error, not timeout');

// Test 10: Parallel results become durable artifacts and promotable evidence
console.log('\nTest 10: Parallel durable artifacts and evidence promotion');
const durableRoot = mkdtempSync(join(tmpdir(), 'hermes-parallel-durable-test-'));
try {
  const hermesRoot = join(durableRoot, 'HermesRuntime');
  const monorepoRoot = join(durableRoot, 'repo');
  const registry = createArtifactRegistry(hermesRoot, monorepoRoot);
  const caseId = registry.createCase('durable parallel regression', 'test-project');
  const durableLlm = {
    chat: async () => 'fallback durable answer',
    chatWithMeta: async (_question: string, _context: string, role: string) => ({
      content: `durable ${role} answer with evidence and action`,
      model: `fake/${role}`,
      elapsedMs: 1,
      status: 'ok' as const,
    }),
    modelFor: (role: string) => `fake/${role}`,
    hasConfig: () => true,
    overrideModel: () => undefined,
  };
  const durableResults = await runParallelComposerChain({
    llm: durableLlm as any,
    artifactRegistry: registry,
    hermesRoot,
    monorepoRoot,
    projectSlug: 'test-project',
    databaseUrl: '',
  }, {
    question: 'durable parallel regression',
    role: 'planner' as any,
    caseId,
    evidenceMode: 'packet_only',
    maxContextChars: 2000,
  }, ['reviewer' as any, 'audit' as any], false, { reviewer: 'fake/reviewer', audit: 'fake/audit' }, {}, {
    timeoutMs: 5000,
    staggerMs: 0,
    maxRetries: 0,
    enableFallback: false,
  });
  const durableAggregated = aggregateResults(caseId, 'team_review', durableResults);
  const durableResolution = resolveConflicts(durableAggregated);
  const aggregateArtifact: RoleOutput = {
    role: 'judge',
    status: 'complete',
    needsNextRole: false,
    requiresPmApproval: durableResolution.requiresPmDecision,
    pmApprovalReason: durableResolution.requiresPmDecision ? durableResolution.pmNote : undefined,
    artifactPath: '',
    artifactJson: JSON.stringify({ type: 'parallel_composer_aggregate_test', aggregated: durableAggregated.merged, durableResolution }),
    summary: `Parallel composer aggregate durable test: ${durableAggregated.merged.verdict}`,
    evidenceLinks: durableResults.flatMap(r => r.output?.evidenceLinks ?? []),
    trustLabel: durableResolution.requiresPmDecision ? 'draft' : 'candidate',
    createdAt: new Date().toISOString(),
    caseId,
    question: 'durable parallel regression',
  };
  registry.registerArtifact(aggregateArtifact);

  const manifest = registry.getCase(caseId);
  check(Boolean(manifest), 'Durable manifest exists');
  check(manifest?.artifacts.length === 3, 'Role artifacts plus aggregate artifact registered');
  const promotion = await registry.promoteToEvidence(caseId);
  check(Boolean(promotion), 'Durable parallel case promotes to evidence');
  check(Boolean(promotion && promotion.evidencePath.includes(join('projects', 'test-project', 'runtime', 'evidence'))), 'Evidence path is project-scoped runtime evidence');
  check(Boolean(promotion && existsSync(join(promotion.evidencePath, 'manifest.json'))), 'Evidence manifest written');
  check((promotion ? readdirSync(promotion.evidencePath).length : 0) >= 7, 'Evidence files include role and aggregate artifacts');
} finally {
  rmSync(durableRoot, { recursive: true, force: true });
}

console.log('\n🎉 All parallel execution tests passed!');
console.log('\n📊 Summary:');
console.log(`   - Aggregate results: ✅`);
console.log(`   - Conflict resolution: ✅`);
console.log(`   - Shared context: ✅`);
console.log(`   - Budget check: ✅`);
console.log(`   - Structured output: ✅`);
console.log(`   - Format output: ✅`);
console.log(`   - Timeout abort: ✅`);
