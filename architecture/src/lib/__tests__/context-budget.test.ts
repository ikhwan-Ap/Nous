import { checkToolOutputBudget, storeToolOutputArtifact, TOOL_OUTPUT_LIMITS, requestContextCompaction, shouldAutoCompact } from '../context/context-budget.js';
import { __resetTokenizerForTests } from '../context/tokenizer.js';
import { strict as assert } from 'assert';
import { existsSync, readFileSync } from 'fs';

console.log('🧪 Running Context Budget Tests...\n');

// Test 1: Pass for small output
console.log('Test 1: Small output passes');
const smallOutput = 'a'.repeat(1000);
const check1 = checkToolOutputBudget(smallOutput, 'test_tool');
assert.strictEqual(check1.action, 'pass', 'Small output should pass');
assert.strictEqual(check1.allowed, true, 'Small output should be allowed');
console.log('✅ Small output passes\n');

// Test 2: Summarize for output > 12K
console.log('Test 2: Output > 12K gets summarized with artifact');
const mediumOutput = 'a'.repeat(15_000);
const check2 = checkToolOutputBudget(mediumOutput, 'test_tool');
assert.strictEqual(check2.action, 'summarize', 'Medium output should be summarized');
assert.strictEqual(check2.allowed, true, 'Medium output should be allowed');
assert.ok(check2.artifactPath, 'Medium output should have artifact path');
assert.ok(existsSync(check2.artifactPath), 'Medium artifact file should exist');
assert.ok(check2.summary?.includes('lines'), 'Summary should mention lines');
console.log('✅ Medium output summarized with artifact pointer\n');

// Test 3: Artifact only for output > 30K
console.log('Test 3: Output > 30K gets artifact only');
const largeOutput = 'a'.repeat(35_000);
const check3 = checkToolOutputBudget(largeOutput, 'test_tool');
assert.strictEqual(check3.action, 'artifact_only', 'Large output should be artifact only');
assert.strictEqual(check3.allowed, true, 'Large output should still be allowed (not blocked)');
assert.ok(check3.artifactPath, 'Large output should have artifact path');
assert.ok(existsSync(check3.artifactPath), 'Large artifact file should exist');
assert.ok(!check3.summary?.includes('lines:'), 'Artifact only should not include raw content');
console.log('✅ Large output stored as artifact only\n');

// Test 4: Tool output artifact generation
console.log('Test 4: Artifact generation creates correct structure');
const testOutput = 'Line 1\nLine 2\nLine 3\n' + 'More content\n'.repeat(25);
const artifact = storeToolOutputArtifact(testOutput, 'my_tool');
assert.ok(artifact.path.includes('my_tool'), 'Artifact path should include tool name');
assert.ok(artifact.path.includes('tool-output-'), 'Artifact path should have prefix');
assert.ok(artifact.path.includes('projects'), 'Artifact path should be project-scoped');
assert.ok(artifact.path.includes('runtime'), 'Artifact path should be under runtime');
assert.ok(artifact.summary.includes('my_tool'), 'Summary should mention tool name');
assert.ok(artifact.summary.includes('Total size:'), 'Summary should have size info');
assert.ok(existsSync(artifact.path), 'Artifact path should point to a real file');
const artifactJson = JSON.parse(readFileSync(artifact.path, 'utf8'));
assert.strictEqual(artifactJson.source, 'my_tool', 'Artifact file should include source tool');
assert.strictEqual(artifactJson.content, testOutput, 'Artifact file should contain full output');
console.log('✅ Artifact generation correct\n');

// Test 5: Context compaction request (honest flags)
console.log('Test 5: Context compaction request');
const compaction = requestContextCompaction(
  [
    '## Authority\nkeep this authority block',
    '## Noise\n' + Array.from({ length: 400 }, (_, i) => `noise line ${i} with varied tokens abc def`).join('\n'),
  ].join('\n\n'),
  { reason: 'Context too large', targetRatio: 0.15, preserve: ['Authority'] },
);
assert.strictEqual(compaction.compacted, true, 'Large context should be compacted');
assert.strictEqual(compaction.contextTruncated, true, 'Compaction must set contextTruncated');
assert.strictEqual(compaction.degraded, true, 'Compaction must set degraded');
assert.ok(compaction.summary.includes('Compacted'), 'Summary should mention compaction');
assert.ok(compaction.summary.includes('contextTruncated'), 'Summary should mention honesty flag');
assert.ok(compaction.originalTokens > compaction.compactedTokens, 'Should reduce token count');
console.log('✅ Context compaction works with honesty flags\n');

// Test 6: Should auto compact (heuristic path for speed; threshold is token-based)
console.log('Test 6: Auto-compact detection');
__resetTokenizerForTests({ forceHeuristic: true });
const largeContext = 'x'.repeat((50_000 + 1) * 4);
assert.strictEqual(shouldAutoCompact(largeContext), true, 'Large context should trigger auto-compact');
const smallContext = 'a'.repeat(1000);
assert.strictEqual(shouldAutoCompact(smallContext), false, 'Small context should not trigger auto-compact');
__resetTokenizerForTests();
console.log('✅ Auto-compact detection works\n');

console.log('🎉 All context budget tests passed!');
