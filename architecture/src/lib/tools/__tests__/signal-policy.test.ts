import { strict as assert } from 'assert';
import { detectSignal } from '../signal-detector.js';

console.log('🧪 Running Signal Policy Tests...\n');

const light = detectSignal({ question: 'ok', inputSize: 2 });
assert.strictEqual(light.tier, 'SIGNAL_LIGHT', 'Short query should be SIGNAL_LIGHT');

const gatewayRuntime = detectSignal({ question: 'restart mcp gateway', inputSize: 'restart mcp gateway'.length });
assert.notStrictEqual(gatewayRuntime.tier, 'SIGNAL_CRITICAL', 'Runtime gateway should not be treated as payment gateway');

const projectDomain = detectSignal({ question: 'review project billing flow', inputSize: 'review project billing flow'.length });
assert.notStrictEqual(projectDomain.tier, 'SIGNAL_CRITICAL', 'Project business domains require project configuration');

const toolResetLog = 'No tool call found for function call output with call_id toolu (reset after 18s)';
const toolResetSignal = detectSignal({ question: toolResetLog, inputSize: toolResetLog.length });
assert.notStrictEqual(toolResetSignal.tier, 'SIGNAL_CRITICAL', 'Tool-call reset logs should not be critical actions');

const planModeLog = 'system-reminder: operational mode changed from plan to build, detect signal anggep heavy';
const planModeSignal = detectSignal({ question: planModeLog, inputSize: planModeLog.length });
assert.notStrictEqual(planModeSignal.tier, 'SIGNAL_HEAVY', 'Plan/build mode meta logs should not trigger heavy planning');

const forensicScan = 'run file_review multi-file scan on dashboard files';
const forensicSignal = detectSignal({ question: forensicScan, inputSize: forensicScan.length });
assert.strictEqual(forensicSignal.tier, 'SIGNAL_HEAVY', 'Explicit file_review scan should route heavy');

const mediumQuestion = `jelaskan ${'x'.repeat(200)}`;
const medium = detectSignal({ question: mediumQuestion, inputSize: mediumQuestion.length });
assert.strictEqual(medium.tier, 'SIGNAL_MEDIUM', 'Semantic explain request should be SIGNAL_MEDIUM');
const heavyQuestion = `comprehensive audit ${'x'.repeat(200)}`;
const heavy = detectSignal({ question: heavyQuestion, inputSize: heavyQuestion.length });
assert.strictEqual(heavy.tier, 'SIGNAL_HEAVY', 'Semantic comprehensive audit should be SIGNAL_HEAVY');
const longSimple = detectSignal({ question: 'x'.repeat(20_000), inputSize: 20_000 });
assert.strictEqual(longSimple.tier, 'SIGNAL_LIGHT', 'Input size alone must not change semantic tier');
assert.strictEqual(longSimple.shouldCompress, true, 'Long input still enters context compaction budget');

const mechanicalQuestion = 'convert 8 select to shadcn Select';
const mechanical = detectSignal({ question: mechanicalQuestion, inputSize: mechanicalQuestion.length });
assert.strictEqual(mechanical.tier, 'SIGNAL_MECHANICAL', 'Batch UI conversion should be SIGNAL_MECHANICAL');
const criticalMechanical = detectSignal({ question: 'replace pattern authorization permission di 4 file', inputSize: 50 });
assert.strictEqual(criticalMechanical.tier, 'SIGNAL_CRITICAL', 'Sensitive boundary should override SIGNAL_MECHANICAL');
console.log('✅ SIGNAL_MECHANICAL classification respects critical override\n');

const mediumHints = detectSignal({ question: mediumQuestion, inputSize: mediumQuestion.length });

// ── Agent-facing 3-lane mapping (additive; 5-tier enum unchanged) ──
assert.strictEqual(light.lane, 'chat', 'LIGHT → chat');
assert.strictEqual(mediumHints.lane, 'chat', 'MEDIUM → chat');
assert.strictEqual(heavy.lane, 'analyze', 'HEAVY → analyze');
assert.strictEqual(criticalMechanical.lane, 'analyze', 'CRITICAL → analyze');
assert.strictEqual(mechanical.lane, 'execute', 'MECHANICAL → execute');
const cached = detectSignal({ question: 'ok', inputSize: 2, cacheHit: true });
assert.strictEqual(cached.lane, 'chat', 'CACHED → chat');
console.log('✅ Agent-facing lane mapping (chat / analyze / execute) ok\n');

// ── SR-010 destructive intent covers Indonesian + SQL phrasing (R01/B03) ──
for (const destructive of [
  'hapus tabel users',
  'truncate table orders',
  'delete from users',
  'jalankan migrasi db',
  'kosongkan database staging',
]) {
  const signal = detectSignal({ question: destructive, inputSize: destructive.length });
  assert.strictEqual(signal.tier, 'SIGNAL_CRITICAL', `"${destructive}" must be SIGNAL_CRITICAL`);
}
// Non-destructive Indonesian phrasing must not be swept into CRITICAL.
const benignIndo = detectSignal({ question: 'hapus typo di readme', inputSize: 20 });
assert.notStrictEqual(benignIndo.tier, 'SIGNAL_CRITICAL', 'hapus typo di readme stays non-critical');
console.log('✅ SR-010 Indonesian/SQL destructive intent ok\n');

console.log('🎉 All signal policy tests passed!');
