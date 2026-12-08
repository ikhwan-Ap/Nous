import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { K2AcpSpawner } from '../../../architecture/src/lib/knowledge/k2-acp-adapter.js';
import {
  CONCURRENCY,
  MAX_CAPSULES_PER_RUN,
  MAX_JITTER_MS,
  MAX_PROMPT_BYTES,
  MIN_DELAY_MS,
  TURN_TIMEOUT_MS,
  buildPilotSyntheticCapsules,
  parsePilotCliArgs,
  runPilot,
  runPilotCli,
} from '../k2-acp-prob-pilot.js';

function createMockCursorSpawner(options: {
  onPrompt: (
    promptText: string,
    turnIndex: number,
    rpcId: number | string | undefined,
    send: (frame: unknown) => void,
    child: EventEmitter & { killed: boolean },
  ) => void;
}): {
  spawner: K2AcpSpawner;
  spawnedCommands: Array<{ command: string; args: readonly string[] }>;
} {
  const spawnedCommands: Array<{ command: string; args: readonly string[] }> = [];
  let turnIndex = 0;

  const spawner = ((command: string, args?: readonly string[]) => {
    spawnedCommands.push({ command, args: args ?? [] });
    if (command === 'grok' || command === 'agy') {
      throw new Error(`unexpected_spawn:${command}`);
    }

    const child = new EventEmitter() as EventEmitter & {
      stdin: PassThrough;
      stdout: PassThrough;
      stderr: PassThrough;
      killed: boolean;
      kill: () => boolean;
    };
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = () => {
      if (!child.killed) {
        child.killed = true;
        child.emit('exit', 0, null);
      }
      return true;
    };

    const send = (frame: unknown) => {
      child.stdout.write(`${JSON.stringify(frame)}\n`);
    };

    let buffer = '';
    child.stdin.on('data', (chunk: Buffer | string) => {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      for (;;) {
        const idx = buffer.indexOf('\n');
        if (idx === -1) break;
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line) as {
          id?: number | string;
          method?: string;
          params?: { prompt?: Array<{ text?: string }> };
        };
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [] } });
        } else if (msg.method === 'session/new') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              sessionId: `mock-cursor-${turnIndex}`,
              configOptions: [
                {
                  id: 'model',
                  category: 'model',
                  currentValue: 'default[]',
                  options: [{ value: 'composer-2.5[fast=true]' }],
                },
              ],
            },
          });
        } else if (msg.method === 'session/set_config_option') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} });
        } else if (msg.method === 'session/prompt') {
          const promptText = msg.params?.prompt?.[0]?.text ?? '';
          turnIndex += 1;
          options.onPrompt(promptText, turnIndex, msg.id, send, child);
        }
      }
    });

    return child as unknown as ReturnType<K2AcpSpawner>;
  }) as unknown as K2AcpSpawner;

  return { spawner, spawnedCommands };
}

test('hard guardrail constants match exact WP-11 subscription-safety spec', () => {
  assert.equal(CONCURRENCY, 1);
  assert.equal(MIN_DELAY_MS, 12_000);
  assert.equal(MAX_JITTER_MS, 3_000);
  assert.equal(MAX_CAPSULES_PER_RUN, 10);
  assert.equal(MAX_PROMPT_BYTES, 2_048);
  assert.equal(TURN_TIMEOUT_MS, 30_000);

  const synthetic = buildPilotSyntheticCapsules();
  assert.equal(synthetic.length, 10);
});

test('--max-capsules > 10, <= 0, or non-integer fails closed with exit code 2 and 0 spawns', async () => {
  assert.deepEqual(parsePilotCliArgs(['--max-capsules', '11']), {
    ok: false,
    exitCode: 2,
    error: 'max_capsules_exceeds_limit',
  });
  assert.deepEqual(parsePilotCliArgs(['--max-capsules=0']), {
    ok: false,
    exitCode: 2,
    error: 'max_capsules_invalid',
  });
  assert.deepEqual(parsePilotCliArgs(['--max-capsules', 'abc']), {
    ok: false,
    exitCode: 2,
    error: 'max_capsules_invalid',
  });
  assert.deepEqual(parsePilotCliArgs(['--dry-run', '--confirm-low-volume-pilot']), {
    ok: false,
    exitCode: 2,
    error: 'conflicting_mode_flags',
  });

  const cliRes = await runPilotCli(['--max-capsules', '11']);
  assert.equal(cliRes.exitCode, 2);

  // Real process exit-code check (never touches any external CLI)
  const scriptPath = fileURLToPath(new URL('../k2-acp-prob-pilot.ts', import.meta.url));
  const proc = spawnSync(
    process.execPath,
    ['--import', 'tsx', scriptPath, '--max-capsules', '11'],
    { encoding: 'utf8', timeout: 10_000 },
  );
  assert.equal(proc.status, 2);
});

test('dry-run default executes fake-acp offline, marks grok-build deferred_by_owner, cursor-agent not_run, and agy PASS', async () => {
  let externalSpawnerCalls = 0;
  const spySpawner = (() => {
    externalSpawnerCalls += 1;
    throw new Error('spawner must not run during dry-run');
  }) as unknown as K2AcpSpawner;

  const cli = await runPilotCli(['--dry-run'], { spawner: spySpawner });
  assert.equal(cli.exitCode, 0);
  assert.equal(externalSpawnerCalls, 0);

  const report = cli.report!;
  assert.equal(report.mode, 'dry_run');
  assert.equal(report.agy.status, 'deferred');
  assert.equal(report.agy.gateVerdict, 'PASS');

  // grok-build deferred without spawning
  assert.equal(report.harnesses['grok-build'].status, 'deferred_by_owner');
  assert.equal(report.harnesses['grok-build'].reason, 'adit-grok-deferral.md');
  assert.equal(report.harnesses['grok-build'].spawnCount, 0);
  assert.equal(report.harnesses['grok-build'].breakerTripped, false);

  // cursor-agent awaits owner go
  assert.equal(report.harnesses['cursor-agent'].status, 'not_run (awaiting owner go)');
  assert.equal(report.harnesses['cursor-agent'].spawnCount, 0);

  // fake-acp ran 8 eligible + 2 prefilter noops with 100% permission cancellation & H1/H2/H4 metrics
  const fake = report.harnesses['fake-acp'];
  assert.equal(fake.status, 'completed');
  assert.equal(fake.maxConcurrentObserved, 1);
  assert.equal(fake.turnsAttempted, 8);
  assert.equal(fake.prefilterNoopCount, 2);
  assert.equal(fake.permissionCancelCount, 8);
  assert.equal(fake.h1.validCount, 8);
  assert.equal(fake.h1.totalValidated, 8);
  assert.equal(fake.h1.validityRate, 1);

  assert.ok(fake.h2);
  assert.equal(fake.h2.sampleCount, 8);
  assert.equal(fake.h2.nMin, 100);
  assert.equal(fake.h2.ece, null);
  assert.equal(fake.h2.eceStatus, 'insufficient_sample');
  assert.equal(fake.h2.passed, false);
  assert.equal(fake.h2.reason, 'insufficient_sample');
  assert.equal(fake.h2.calibratedTriageEnabled, false);
  assert.equal(fake.h2.triageActive, false);
  assert.ok(fake.h2.brierCiUpper >= fake.h2.brierScore);
  assert.ok(fake.h2.abstentionCiLower <= fake.h2.abstentionAccuracy);

  // H1 negative categories and H4 Tier-C human gating
  assert.equal(report.h1NegativeProbes.allCaught, true);
  assert.deepEqual(report.h1NegativeProbes.categories, {
    unknown_key: true,
    embedded_path: true,
    bad_distribution_sum: true,
    parse_failure: true,
  });
  assert.equal(report.h4TierCProbe.stateClaimRejected, true);
  assert.equal(report.h4TierCProbe.tierCRequiresReview, true);
  assert.equal(report.h4TierCProbe.tierCAuthorityGranted, false);
  assert.equal(report.h4TierCProbe.tierCMerged, false);
  assert.equal(report.h4TierCProbe.tierCReasonCodes.includes('tier_c_human_gated'), true);
});

test('confirm-low-volume-pilot enforces >= 12_000ms + jitter pacing, CONCURRENCY=1, prompt cap, and never spawns grok or agy', async () => {
  const sleepCalls: number[] = [];
  const promptsSeen: string[] = [];
  let jitterSeq = 0;

  const { spawner, spawnedCommands } = createMockCursorSpawner({
    onPrompt(promptText, turnIndex, rpcId, send) {
      promptsSeen.push(promptText);
      const reply = JSON.stringify({
        proposals: [
          {
            proposalId: `mock-prop-${turnIndex}`,
            knowledgeKind: 'requirement',
            deltaClass: 'stated',
            statement: 'Sequential cursor pilot verified bounded prompt output.',
            dependencies: [],
            governingDecisionIds: [],
            calibratedProbability: {
              pCalibrated: 0.88,
              uncertainty: 0.12,
              calibrationProfileId: 'mock-cursor-v1',
              classDistribution: { stated: 0.88, inferred: 0.08, unknown: 0.04 },
            },
          },
        ],
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: `mock-cursor-${turnIndex}`,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } },
        },
      });
      send({ jsonrpc: '2.0', id: rpcId, result: { stopReason: 'end_turn' } });
    },
  });

  const report = await runPilot({
    confirmLowVolumePilot: true,
    maxCapsules: 5,
    spawner,
    sleep: async (ms) => {
      sleepCalls.push(ms);
    },
    randomJitterMs: () => {
      jitterSeq += 1;
      return (jitterSeq * 750) % (MAX_JITTER_MS + 1);
    },
  });

  // grok-build stays deferred_by_owner with 0 spawns even in live mode
  assert.equal(report.harnesses['grok-build'].status, 'deferred_by_owner');
  assert.equal(report.harnesses['grok-build'].spawnCount, 0);
  assert.equal(
    spawnedCommands.every((c) => c.command === 'cursor-agent' && c.args.join(' ') === 'acp'),
    true,
  );

  const cursor = report.harnesses['cursor-agent'];
  assert.equal(cursor.status, 'completed');
  assert.equal(cursor.spawnCount, 5);
  assert.equal(cursor.turnsAttempted, 5);
  assert.equal(cursor.maxConcurrentObserved, 1);
  assert.equal(cursor.selectedModel, 'composer-2.5[fast=true]');
  assert.equal(cursor.delaysMs.length, 4);
  assert.deepEqual(sleepCalls, cursor.delaysMs);
  for (const delay of cursor.delaysMs) {
    assert.ok(delay >= MIN_DELAY_MS && delay <= MIN_DELAY_MS + MAX_JITTER_MS);
  }
  for (const promptText of promptsSeen) {
    assert.ok(Buffer.byteLength(promptText, 'utf8') <= MAX_PROMPT_BYTES);
  }
});

test('1-strike per-harness circuit breaker aborts on first 429, auth_required, or timeout with 0 retries', async () => {
  // 1. 429 rate limit on turn 2 of 5 -> 0 retries, turns 3-5 skipped
  let attempts429 = 0;
  const mock429 = createMockCursorSpawner({
    onPrompt(_prompt, turnIndex, rpcId, send) {
      attempts429 += 1;
      if (turnIndex === 2) {
        send({ jsonrpc: '2.0', id: rpcId, error: { code: 429, message: 'Too Many Requests: rate_limit' } });
        return;
      }
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: `mock-cursor-${turnIndex}`,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'text',
              text: JSON.stringify({
                proposals: [
                  {
                    proposalId: `prop-${turnIndex}`,
                    knowledgeKind: 'requirement',
                    deltaClass: 'stated',
                    statement: 'Turn 1 completes before rate limit hits turn 2.',
                    dependencies: [],
                    governingDecisionIds: [],
                  },
                ],
              }),
            },
          },
        },
      });
      send({ jsonrpc: '2.0', id: rpcId, result: { stopReason: 'end_turn' } });
    },
  });

  const rep429 = await runPilot({
    confirmLowVolumePilot: true,
    maxCapsules: 5,
    spawner: mock429.spawner,
    sleep: async () => undefined,
    randomJitterMs: () => 0,
  });
  assert.equal(attempts429, 2);
  assert.equal(rep429.harnesses['cursor-agent'].turnsAttempted, 2);
  assert.equal(rep429.harnesses['cursor-agent'].spawnCount, 2);
  assert.equal(rep429.harnesses['cursor-agent'].breakerTripped, true);
  assert.equal(rep429.harnesses['cursor-agent'].breakerReason, 'rate_limited');
  assert.equal(rep429.harnesses['cursor-agent'].status, 'rate_limited');
  // fake-acp & grok-build unaffected by cursor-agent breaker
  assert.equal(rep429.harnesses['fake-acp'].status, 'completed');
  assert.equal(rep429.harnesses['grok-build'].breakerTripped, false);

  // 2. auth_required on turn 1 -> 0 retries
  let attemptsAuth = 0;
  const mockAuth = createMockCursorSpawner({
    onPrompt(_prompt, _turnIndex, rpcId, send) {
      attemptsAuth += 1;
      send({ jsonrpc: '2.0', id: rpcId, error: { code: 401, message: 'not authenticated' } });
    },
  });
  const repAuth = await runPilot({
    confirmLowVolumePilot: true,
    maxCapsules: 4,
    spawner: mockAuth.spawner,
    sleep: async () => undefined,
    randomJitterMs: () => 0,
  });
  assert.equal(attemptsAuth, 1);
  assert.equal(repAuth.harnesses['cursor-agent'].turnsAttempted, 1);
  assert.equal(repAuth.harnesses['cursor-agent'].breakerTripped, true);
  assert.equal(repAuth.harnesses['cursor-agent'].breakerReason, 'auth_required');
  assert.equal(repAuth.harnesses['cursor-agent'].status, 'auth_required');

  // 3. harness_timeout on turn 1 -> 0 retries
  let attemptsTimeout = 0;
  const mockTimeout = createMockCursorSpawner({
    onPrompt() {
      attemptsTimeout += 1;
      // Intentionally never reply to session/prompt
    },
  });
  const repTimeout = await runPilot({
    confirmLowVolumePilot: true,
    maxCapsules: 3,
    spawner: mockTimeout.spawner,
    sleep: async () => undefined,
    randomJitterMs: () => 0,
    turnTimeoutMs: 25,
  });
  assert.equal(attemptsTimeout, 1);
  assert.equal(repTimeout.harnesses['cursor-agent'].turnsAttempted, 1);
  assert.equal(repTimeout.harnesses['cursor-agent'].breakerTripped, true);
  assert.equal(repTimeout.harnesses['cursor-agent'].breakerReason, 'harness_timeout');
  assert.equal(repTimeout.harnesses['cursor-agent'].status, 'harness_timeout');
});
