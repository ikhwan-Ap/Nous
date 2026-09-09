/** Characterizes the exhaustive typed lane-handler registry boundary required by #472.
 *
 * The guard is ORDER, uniqueness, and a single registry — not a lane count. The
 * expected list below is therefore the canonical order and the assertion checks
 * against its own length: a new lane is a deliberate edit to this list, while a
 * lane that silently MOVES still fails, which is the drift that matters.
 * Ordering is load-bearing (see the comments on LANES itself: knowledge admits,
 * knowledge_publication publishes what was admitted, knowledge_reconciliation
 * then grades what is durable), so a reordering must never pass unnoticed.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import test from 'node:test';
import { LANES, type LifecycleWorkerLane } from '../lifecycle-worker.js';

const SOURCE_PATH = resolve(
  fileURLToPath(import.meta.url),
  '..',
  '..',
  'lifecycle-worker.ts',
);

// Canonical order from current source (must not drift)
const EXPECTED_LANES: LifecycleWorkerLane[] = [
  'projection',
  'invalidation',
  'workspace_projection',
  'milestone',
  'retention',
  'payload_janitor',
  'compiled_context_janitor',
  'graphify_schedule',
  'graphify_publication',
  'orientation_projection',
  'main_resume',
  'evidence_publication',
  'evidence_recovery',
  'knowledge',
  'knowledge_publication',
  'knowledge_reconciliation',
];

test('every lane has exactly one registered handler in deterministic order', () => {
  // EXHAUSTIVENESS: we must have a single declared array as the source of truth;
  // otherwise handlers drift from invocation policy. This asserts that the array
  // itself exists and matches canonical order before any extraction work is done.
  const actualOrder = LANES.slice();
  assert.deepEqual(actualOrder, EXPECTED_LANES, 'LANES array must match canonical order');
  assert.equal(actualOrder.length, EXPECTED_LANES.length, 'no lane may be added without declaring its position here');
});

test('no missing or extra lane requirement metadata', () => {
  // Each lane is either 'all' or a member of LANES; no duplicates allowed.
  const set = new Set(LANES);
  assert.equal(set.size, LANES.length, 'LANES must contain unique entries only');
  for (const lane of EXPECTED_LANES) {
    assert.ok(set.has(lane), `${lane} must be present`);
  }
});

test('runtime cannot use an unknown lane value', async () => {
  const { runLifecycleWorkerOnce } = await import('../lifecycle-worker.js');
  const bad = 'unknown_lane' as never;
  const result = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://test',
    nousRoot: 'D:/repo',
    projectId: 'p',
    lane: bad,
    limit: 10,
  });
  assert.equal(result.ok, false);
  assert.ok('error' in result && result.error === 'invalid_worker_input');
});

test('source file retains an explicit LANES declaration at module scope', async () => {
  // The current implementation pattern keeps `const LANES = [...]` exported;
  // future refactor may introduce a registry object, but this ensures there
  // is still a top-level canonical declaration visible to callers/tests.
  const text = readFileSync(SOURCE_PATH, 'utf8');
  assert.ok(
    /export\s+(?:const|let)\s+LANES\s*[:=]/m.test(text),
    'module must export a top-level LANES declaration',
  );
});

test('dispatcher is registry-based, not an inline if/else chain', () => {
  // After #472, dispatch goes through LANE_HANDLERS and the source contains
  // no `lane === '<lane>'` branch inside the dispatch loop.
  const text = readFileSync(SOURCE_PATH, 'utf8');
  assert.ok(
    /const\s+LANE_HANDLERS\s*:\s*Record<LifecycleWorkerLane,\s*LaneHandler>/.test(text),
    'module must declare an exhaustive Record<LifecycleWorkerLane, LaneHandler> registry',
  );
  const ifCount = (text.match(/\bif\s*\(\s*lane\s*===\s*['"]/g) || []).length;
  assert.equal(ifCount, 0, `monolithic if(lane===...) chain must be gone (found ${ifCount})`);
});
