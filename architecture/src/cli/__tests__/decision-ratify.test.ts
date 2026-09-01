/**
 * Task 558 — the PM ratification CLI surface.
 *
 * This is the surface for a human act, so it is argv-driven rather than
 * stdin-JSON like `orchestration-dispatch`: a PM types a ratification, they do
 * not pipe an envelope. The envelope building and all validation live in
 * `lifecycle/decision-ratification.ts`; this layer only parses argv, calls the
 * builder, and appends. These tests pin the parts that are genuinely this
 * layer's own: argument handling, the append boundary, and the exit contract.
 *
 * The append is injected so the CLI's control flow is proven without a
 * database. That the resulting envelope is one the worker actually consumes is
 * proven by the builder's own suite and by the live acceptance test.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { runDecisionRatifyCli } from '../decision-ratify.js';

const DB = 'postgres://stub';

/**
 * A success result must carry `event` — the real `appendNousEvent` returns the
 * envelope it stored, with the redacted/capped payload. Stubbing a shape the
 * production type does not admit would let this suite pass over a CLI that
 * mishandles the real one.
 */
function success(envelope: any, eventId: string) {
  return { ok: true as const, status: 'success' as const, eventId, event: envelope };
}

function okAppend() {
  const calls: any[] = [];
  return {
    calls,
    append: async (envelope: any) => {
      calls.push(envelope);
      return success(envelope, '4242');
    },
  };
}

test('a valid ratification appends exactly one event and reports its id', async () => {
  const { calls, append } = okAppend();
  const result = await runDecisionRatifyCli(
    ['--project=nous', '--decision=D-DEC-001', '--rationale=Tenant-owned payment methods'],
    { databaseUrl: DB, append, now: () => '2026-09-01T10:00:00.000Z' },
  );

  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].type, 'lifecycle:decision:ratified');
  assert.equal(calls[0].eventClass, 'DECISION_EVENT');
  assert.equal(calls[0].projectId, 'nous');
  assert.equal(calls[0].payload.decisionId, 'D-DEC-001');
  assert.equal(calls[0].payload.rationale, 'Tenant-owned payment methods');

  const reported = JSON.parse(result.stdout);
  assert.equal(reported.status, 'DECISION_RATIFIED');
  assert.equal(reported.eventId, '4242');
  assert.equal(reported.decisionId, 'D-DEC-001');
});

test('supersession and dependents are passed through from argv', async () => {
  const { calls, append } = okAppend();
  const result = await runDecisionRatifyCli(
    [
      '--project=nous',
      '--decision=D-DEC-002',
      '--rationale=Replaces the first',
      '--supersedes=D-DEC-001',
      '--dependents=plan:PLAN-7,knowledge:K-42',
    ],
    { databaseUrl: DB, append, now: () => '2026-09-01T10:00:00.000Z' },
  );

  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(calls[0].payload.supersedesId, 'D-DEC-001');
  assert.deepEqual(calls[0].payload.dependents, [
    { kind: 'plan', id: 'PLAN-7' },
    { kind: 'knowledge', id: 'K-42' },
  ]);
});

test('a malformed ratification never reaches the database', async () => {
  // Fail-closed has to hold at THIS layer too, not only in the builder: the
  // point of validating before the append is that caller text never becomes a
  // stored event, and an append that is never called is the proof.
  const cases: Array<[string, string[]]> = [
    ['missing decision', ['--project=nous', '--rationale=x']],
    ['missing project', ['--decision=D-1', '--rationale=x']],
    ['missing rationale', ['--project=nous', '--decision=D-1']],
    ['blank rationale', ['--project=nous', '--decision=D-1', '--rationale=   ']],
    ['decision id with a space', ['--project=nous', '--decision=D 1', '--rationale=x']],
    ['self-supersession', ['--project=nous', '--decision=D-1', '--rationale=x', '--supersedes=D-1']],
    ['unknown dependent kind', ['--project=nous', '--decision=D-1', '--rationale=x', '--dependents=wat:X']],
    ['dependent without a kind separator', ['--project=nous', '--decision=D-1', '--rationale=x', '--dependents=PLAN-7']],
  ];

  for (const [label, argv] of cases) {
    const { calls, append } = okAppend();
    const result = await runDecisionRatifyCli(argv, { databaseUrl: DB, append, now: () => '2026-09-01T10:00:00.000Z' });
    assert.equal(result.exitCode, 1, `${label} must fail`);
    assert.equal(calls.length, 0, `${label} must not reach the append`);
    assert.match(result.stderr, /^decision_ratify_failed:/, label);
  }
});

test('a rationale is required, because an unexplained authority is not auditable', async () => {
  // The builder tolerates an empty rationale (the worker stores ''), but the
  // CLI does not. A ratification with no stated reason produces an active
  // authority that no later reader can evaluate, and this is the surface where
  // a human can still be asked for one.
  const { calls, append } = okAppend();
  const result = await runDecisionRatifyCli(
    ['--project=nous', '--decision=D-1'],
    { databaseUrl: DB, append, now: () => '2026-09-01T10:00:00.000Z' },
  );
  assert.equal(result.exitCode, 1);
  assert.equal(calls.length, 0);
  assert.match(result.stderr, /rationale/);
});

test('a repeated ratification is reported as deduped rather than as new', async () => {
  // appendNousEvent dedupes on idempotencyKey. Reporting that honestly is what
  // stops a PM re-running the command and believing they wrote a second
  // authority when they did not.
  const result = await runDecisionRatifyCli(
    ['--project=nous', '--decision=D-1', '--rationale=x'],
    {
      databaseUrl: DB,
      now: () => '2026-09-01T10:00:00.000Z',
      append: async () => ({ ok: true as const, status: 'deduped' as const, eventId: '99' }),
    },
  );
  assert.equal(result.exitCode, 0);
  const reported = JSON.parse(result.stdout);
  assert.equal(reported.status, 'DECISION_RATIFICATION_DEDUPED');
  assert.equal(reported.eventId, '99');
});

test('an append failure is surfaced, never reported as a successful ratification', async () => {
  const result = await runDecisionRatifyCli(
    ['--project=nous', '--decision=D-1', '--rationale=x'],
    {
      databaseUrl: DB,
      now: () => '2026-09-01T10:00:00.000Z',
      append: async () => ({ ok: false as const, status: 'degraded' as const, error: 'connection_refused' }),
    },
  );
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /connection_refused/);
});

test('a thrown append is contained rather than crashing the CLI', async () => {
  const result = await runDecisionRatifyCli(
    ['--project=nous', '--decision=D-1', '--rationale=x'],
    {
      databaseUrl: DB,
      now: () => '2026-09-01T10:00:00.000Z',
      append: async () => { throw new Error('socket hang up'); },
    },
  );
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^decision_ratify_failed:append_failed/);
  // The thrown message must not be echoed: it can carry a connection string.
  assert.doesNotMatch(result.stderr, /socket hang up/);
});

test('no database url fails before any work is attempted', async () => {
  const { calls, append } = okAppend();
  const result = await runDecisionRatifyCli(
    ['--project=nous', '--decision=D-1', '--rationale=x'],
    { databaseUrl: '', append, now: () => '2026-09-01T10:00:00.000Z' },
  );
  assert.equal(result.exitCode, 1);
  assert.equal(calls.length, 0);
  assert.match(result.stderr, /no_database_url/);
});

test('the connection pool is closed on every path', async () => {
  // A CLI that leaves the pool open hangs instead of exiting, which reads to
  // the operator as a stuck ratification.
  for (const argv of [
    ['--project=nous', '--decision=D-1', '--rationale=x'],
    ['--project=nous'],
  ]) {
    let closed = 0;
    await runDecisionRatifyCli(argv, {
      databaseUrl: DB,
      now: () => '2026-09-01T10:00:00.000Z',
      append: async (envelope: any) => success(envelope, '1'),
      closePool: async () => { closed += 1; },
    });
    assert.equal(closed, 1, `pool must close for ${argv.join(' ')}`);
  }
});
