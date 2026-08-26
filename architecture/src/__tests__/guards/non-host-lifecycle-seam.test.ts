import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Task #304 — non-host lifecycle seam boundary.
 *
 * Nous validates, registers, fences, ingests, and projects. It never spawns
 * agents and never owns models/tools/permissions/cancellation/worktrees. The
 * host produces a HostDispatchReceipt; Nous receives it as stdin input.
 *
 * The orphan task-capsule builder and its Graphify assembler were deleted:
 * the receipt contract carries no capsule identity, so nothing on the Nous
 * side could honestly produce or verify one. Rebuilding either would
 * manufacture a caller for a seam the host does not populate.
 */
const ROOT = process.cwd();

/** This guard names the banned symbols, so it must not scan itself. */
const SELF = 'non-host-lifecycle-seam.test.ts';

/** Deleted orphans: zero production callers, no receipt-side identity to verify. */
const DELETED_PATHS = [
  'architecture/src/lib/context/task-capsule.ts',
  'architecture/src/lib/tools/__tests__/task-capsule.test.ts',
];

/** Symbols that only existed to serve the deleted orphan builder. */
const BANNED_SYMBOLS = [
  'buildTaskCapsule',
  'validateTaskCapsuleResult',
  'assembleTaskCapsuleWithGraphHints',
  'TaskCapsuleV1',
  'TaskCapsuleBuildInput',
  'TaskCapsuleBuildResult',
  'TaskCapsuleResultSubmission',
  'ActiveTaskCapsuleAuthority',
  'task-capsule.js',
];

/** A Nous-side agent spawner would take host ownership; none may exist. */
const BANNED_SPAWNERS = [
  'spawnAgent',
  'launchAgent',
  'createSubagent',
  '@anthropic-ai/claude-agent-sdk',
  '@anthropic-ai/claude-code',
];

function sourceFiles(rel: string): string[] {
  const abs = join(ROOT, rel);
  if (!existsSync(abs)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(abs)) {
    if (entry === 'node_modules') continue;
    const child = join(abs, entry);
    if (statSync(child).isDirectory()) out.push(...sourceFiles(join(rel, entry)));
    else if (entry.endsWith('.ts') && entry !== SELF) out.push(join(rel, entry));
  }
  return out;
}

function read(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8');
}

test('orphan task capsule builder and its assembler are gone', () => {
  for (const rel of DELETED_PATHS) {
    assert.equal(existsSync(join(ROOT, rel)), false, `${rel} must not exist`);
  }
});

test('no source file references the deleted capsule builder symbols', () => {
  const offenders: string[] = [];
  for (const rel of sourceFiles('architecture/src')) {
    const text = read(rel);
    for (const symbol of BANNED_SYMBOLS) {
      if (text.includes(symbol)) offenders.push(`${rel}: ${symbol}`);
    }
  }
  assert.deepEqual(offenders, [], `deleted capsule symbols still referenced:\n${offenders.join('\n')}`);
});

test('Nous never spawns host agents', () => {
  const offenders: string[] = [];
  for (const rel of sourceFiles('architecture/src')) {
    const text = read(rel);
    for (const symbol of BANNED_SPAWNERS) {
      if (text.includes(symbol)) offenders.push(`${rel}: ${symbol}`);
    }
  }
  assert.deepEqual(offenders, [], `Nous-side agent spawner found:\n${offenders.join('\n')}`);
});

test('the dispatch receipt is host-produced stdin input, never built by Nous', () => {
  const dispatch = read('architecture/src/cli/orchestration-dispatch.ts');
  // Receipt arrives as parsed stdin payload and is handed to registration as-is.
  assert.match(dispatch, /readStdin/);
  assert.match(dispatch, /JSON\.parse\(raw\)/);
  assert.match(dispatch, /receipt:\s*HostDispatchReceipt/);
  // Nous validates a receipt; it must not synthesize one.
  assert.doesNotMatch(dispatch, /buildHostDispatchReceipt|hostAgentId:\s*['"`]/);

  const contract = read('architecture/src/lib/orchestration/host-dispatch-receipt.ts');
  assert.match(contract, /export function validateHostDispatchReceipt/);
  assert.doesNotMatch(contract, /export function buildHostDispatchReceipt/);
  // Task capsule identity is now a HOST-SUPPLIED fact the receipt carries, so
  // the contract validates its shape. Nous must still never DERIVE it: no
  // builder, no digest computation, no capsule body ever enters this file.
  assert.match(contract, /capsuleDigest/);
  assert.doesNotMatch(contract, /createHash|computeCapsule|buildCapsule|capsuleBody/);
});

test('the Graphify hint provider survives with a registered PostgreSQL acceptance caller', () => {
  // buildGraphifyCapsuleHints is not an orphan: a suite registered in
  // POSTGRES_SUITES names it, so it outlives the dead assembler. This pins
  // registration only — the default `npm test` run skips that suite without a
  // database, so this is not evidence the provider was executed.
  const hints = read('architecture/src/lib/lifecycle/graphify-capsule-hints.ts');
  assert.match(hints, /export async function buildGraphifyCapsuleHints/);
  assert.doesNotMatch(hints, /assembleTaskCapsuleWithGraphHints/);

  const harness = read('scripts/acceptance/run-acceptance.ts');
  assert.match(harness, /graphify-publication-reconcile\.test\.ts/);
  const acceptance = read('architecture/src/lib/lifecycle/__tests__/graphify-publication-reconcile.test.ts');
  assert.match(acceptance, /buildGraphifyCapsuleHints/);
});

test('the live resume capsule verifier is independent of the deleted builder', () => {
  // resume-verifier/context-lock are a separate, production-wired capsule
  // system (host-event-projector, main-resume-worker). Deleting the orphan
  // task capsule must not touch them.
  const verifier = read('architecture/src/lib/context/resume-verifier.ts');
  assert.match(verifier, /computeResumeCapsuleDigest/);
  assert.doesNotMatch(verifier, /task-capsule/);
  assert.match(
    read('architecture/src/lib/events/subscribers/host-event-projector.ts'),
    /computeResumeDigest/,
  );
});
