import { strict as assert } from 'assert';
import { detectSignal, deriveToolPolicy, isWorkerFirstTier } from '../tools/signal-detector.js';

console.log('🧪 Running Signal Policy Tests...\n');

const light = detectSignal({ question: 'ok', inputSize: 2 });
assert.strictEqual(light.tier, 'SIGNAL_LIGHT', 'Short query should be SIGNAL_LIGHT');

const gatewayRuntime = detectSignal({ question: 'restart mcp gateway', inputSize: 'restart mcp gateway'.length });
assert.notStrictEqual(gatewayRuntime.tier, 'SIGNAL_CRITICAL', 'Runtime gateway should not be treated as payment gateway');

const paymentGateway = detectSignal({ question: 'cek payment gateway xendit', inputSize: 'cek payment gateway xendit'.length });
assert.strictEqual(paymentGateway.tier, 'SIGNAL_CRITICAL', 'Payment gateway remains critical');

const toolResetLog = 'No tool call found for function call output with call_id toolu (reset after 18s)';
const toolResetSignal = detectSignal({ question: toolResetLog, inputSize: toolResetLog.length });
assert.notStrictEqual(toolResetSignal.tier, 'SIGNAL_CRITICAL', 'Tool-call reset logs should not be critical actions');

const planModeLog = 'system-reminder: operational mode changed from plan to build, detect signal anggep heavy';
const planModeSignal = detectSignal({ question: planModeLog, inputSize: planModeLog.length });
assert.notStrictEqual(planModeSignal.tier, 'SIGNAL_HEAVY', 'Plan/build mode meta logs should not trigger heavy planning');

const forensicScan = 'run file_review multi-file scan on dashboard files';
const forensicSignal = detectSignal({ question: forensicScan, inputSize: forensicScan.length });
assert.strictEqual(forensicSignal.tier, 'SIGNAL_HEAVY', 'Explicit file_review scan should route heavy');

const lightPolicy = deriveToolPolicy(light);
assert.strictEqual(lightPolicy.allows('compose_context'), false, 'SIGNAL_LIGHT should block compose_context');
assert.strictEqual(lightPolicy.allows('parallel_composer_chain'), false, 'SIGNAL_LIGHT should block parallel composer');
assert.strictEqual(lightPolicy.allows('task_index'), false, 'SIGNAL_LIGHT should block medium tools');
assert.strictEqual(lightPolicy.allows('classify_project_context'), true, 'SIGNAL_LIGHT should allow cheap classify');
console.log('✅ SIGNAL_LIGHT policy blocks heavy/medium tools\n');

const medium = detectSignal({ question: 'x'.repeat(2000), inputSize: 2000 });
assert.strictEqual(medium.tier, 'SIGNAL_MEDIUM', '2K input should be SIGNAL_MEDIUM');
const mediumPolicy = deriveToolPolicy(medium);
assert.strictEqual(mediumPolicy.allows('compose_context'), true, 'SIGNAL_MEDIUM should allow single compose_context');
assert.strictEqual(mediumPolicy.allows('synthesize_with_role'), true, 'SIGNAL_MEDIUM should allow single role synthesize');
assert.strictEqual(mediumPolicy.allows('parallel_composer_chain'), false, 'SIGNAL_MEDIUM should block parallel composer');
console.log('✅ SIGNAL_MEDIUM policy allows single role, blocks parallel\n');

const heavy = detectSignal({ question: 'x'.repeat(20_000), inputSize: 20_000 });
assert.strictEqual(heavy.tier, 'SIGNAL_HEAVY', '20K input should be SIGNAL_HEAVY');
const heavyPolicy = deriveToolPolicy(heavy);
assert.strictEqual(heavyPolicy.allows('parallel_composer_chain'), true, 'SIGNAL_HEAVY should allow parallel composer');
assert.strictEqual(heavy.avoidDirectLlm, true, 'SIGNAL_HEAVY should avoidDirectLlm');
assert.ok(heavy.preferredTools.includes('composer_chain') || heavy.preferredTools.includes('parallel_composer_chain'), 'SIGNAL_HEAVY preferredTools includes composer workers');
console.log('✅ SIGNAL_HEAVY policy allows parallel path\n');

const mechanicalQuestion = 'convert 8 select to shadcn Select';
const mechanical = detectSignal({ question: mechanicalQuestion, inputSize: mechanicalQuestion.length });
assert.strictEqual(mechanical.tier, 'SIGNAL_MECHANICAL', 'Batch UI conversion should be SIGNAL_MECHANICAL');
assert.strictEqual(mechanical.handler, 'executor_pool', 'SIGNAL_MECHANICAL should route to executor_pool');
assert.strictEqual(mechanical.avoidDirectLlm, true, 'SIGNAL_MECHANICAL should avoidDirectLlm');
assert.ok(mechanical.preferredTools.includes('executor_pool'), 'SIGNAL_MECHANICAL preferredTools includes executor_pool');
const mechanicalPolicy = deriveToolPolicy(mechanical);
assert.strictEqual(mechanicalPolicy.allows('executor_pool'), true, 'SIGNAL_MECHANICAL should allow executor_pool');
assert.strictEqual(mechanicalPolicy.allows('composer_chain'), false, 'SIGNAL_MECHANICAL should block composer_chain by default');

const criticalMechanical = detectSignal({ question: 'replace pattern payment gateway midtrans di 4 file', inputSize: 49 });
assert.strictEqual(criticalMechanical.tier, 'SIGNAL_CRITICAL', 'High-risk domain should override SIGNAL_MECHANICAL');
assert.strictEqual(criticalMechanical.avoidDirectLlm, true, 'SIGNAL_CRITICAL should avoidDirectLlm');
console.log('✅ SIGNAL_MECHANICAL routes to executor_pool and respects critical override\n');

const mediumHints = detectSignal({ question: 'x'.repeat(2000), inputSize: 2000 });
assert.strictEqual(mediumHints.avoidDirectLlm, false, 'SIGNAL_MEDIUM may use synthesize');
assert.ok(mediumHints.preferredTools.includes('synthesize_with_role'), 'SIGNAL_MEDIUM preferredTools includes synthesize');
assert.strictEqual(isWorkerFirstTier(heavy.tier), true, 'HEAVY is worker-first tier');
assert.strictEqual(isWorkerFirstTier(mechanical.tier), true, 'MECHANICAL is worker-first tier');
assert.strictEqual(isWorkerFirstTier(mediumHints.tier), false, 'MEDIUM is not worker-first tier');
console.log('✅ Worker-first routing hints (preferredTools / avoidDirectLlm) ok\n');

// ── Agent-facing 3-lane mapping (additive; 5-tier enum unchanged) ──
assert.strictEqual(light.lane, 'chat', 'LIGHT → chat');
assert.ok(light.oneLiner.includes('chat') || light.oneLiner.includes('Lane chat'), 'LIGHT oneLiner names chat');
assert.strictEqual(mediumHints.lane, 'chat', 'MEDIUM → chat');
assert.ok(mediumHints.oneLiner.toLowerCase().includes('compose') || mediumHints.oneLiner.includes('chat'), 'MEDIUM oneLiner guides chat path');
assert.strictEqual(heavy.lane, 'analyze', 'HEAVY → analyze');
assert.ok(heavy.oneLiner.includes('composer') || heavy.oneLiner.includes('analyze'), 'HEAVY oneLiner guides composer');
assert.ok(heavy.oneLiner.includes('synthesize') || heavy.oneLiner.includes('do not'), 'HEAVY oneLiner forbids synthesize');
assert.strictEqual(criticalMechanical.lane, 'analyze', 'CRITICAL → analyze');
assert.ok(
  criticalMechanical.oneLiner.includes('action_gate') || criticalMechanical.preferredTools.includes('action_gate'),
  'CRITICAL analyze keeps gates in preferredTools / oneLiner',
);
assert.strictEqual(mechanical.lane, 'execute', 'MECHANICAL → execute');
assert.ok(mechanical.oneLiner.includes('executor') || mechanical.oneLiner.includes('execute'), 'MECHANICAL oneLiner guides executor');
const cached = detectSignal({ question: 'ok', inputSize: 2, cacheHit: true });
assert.strictEqual(cached.lane, 'chat', 'CACHED → chat');
assert.strictEqual(cached.avoidDirectLlm, false, 'CACHED keep avoidDirectLlm false');
console.log('✅ Agent-facing lane mapping (chat / analyze / execute) ok\n');

console.log('🎉 All signal policy tests passed!');
