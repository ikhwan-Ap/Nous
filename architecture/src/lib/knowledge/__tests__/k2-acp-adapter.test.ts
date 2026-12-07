import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { classifyK1Eligibility } from '../eligibility.js';
import {
  MAX_K2_ACP_TURN_TEXT_BYTES,
  classifyAcpSemanticReply,
  createAcpK2Adapter,
  openK2AcpSession,
  spawnSpecForAcpK2Harness,
  type K2AcpSpawner,
} from '../k2-acp-adapter.js';
import { createGrokAcpK2Adapter, openGrokAcpSession } from '../k2-grok-stand-in.js';
import { EMPTY_CONTENT_SHA256 } from '../k2-prefilter.js';
import type { BoundedHostDispatchRequest } from '../k2-transport.js';
import { validateSemanticResult } from '../result-validation.js';
import {
  buildSemanticCapsule,
  type SemanticCapsule,
  type SemanticCapsuleBinding,
} from '../semantic-capsule.js';

const binding: SemanticCapsuleBinding = {
  claimId: 'claim-1',
  criterionId: 'criterion-1',
  proofRole: 'architecture-review',
  anchorSelectedDigest: 'b'.repeat(64),
  dependencyFingerprint: 'c'.repeat(64),
  inspectorVersion: 'inspector-1.0.0',
  runnerVersion: 'runner-1.0.0',
  contractVersion: 'evidence-binding-1.0.0',
};

function makeCapsuleAndRequest(options?: {
  sizeBytes?: number;
  contentDigest?: string;
  evidenceId?: string;
}): { capsule: SemanticCapsule; request: BoundedHostDispatchRequest } {
  const sizeBytes = options?.sizeBytes ?? 128;
  const contentDigest = options?.contentDigest ?? 'a'.repeat(64);
  const evidenceId = options?.evidenceId ?? 'evidence-acp-1';

  const decision = classifyK1Eligibility({
    metadata: {
      projectId: '11111111-1111-4111-8111-111111111111',
      evidenceId,
      contentDigest,
      sizeBytes,
      sourceClass: 'architecture',
      schemaVersion: 1,
    },
    recheck: {
      outcome: 'verified',
      projectId: '11111111-1111-4111-8111-111111111111',
      evidenceId,
      contentDigest,
      sizeBytes,
      sourceClass: 'architecture',
      containmentOk: true,
      available: true,
      digestOk: true,
      classOk: true,
    },
  });
  assert.equal(decision.eligible, true);
  if (!decision.eligible) throw new Error('expected eligible intent');

  const built = buildSemanticCapsule({
    projectSlug: 'nous',
    hostDispatchIntent: decision.hostDispatchIntent,
    binding,
    operationIdempotencyKey: decision.hostDispatchIntent.intentId,
  });
  assert.equal(built.ok, true);
  if (!built.ok) throw new Error('expected built capsule');

  const capsule = built.value;
  return {
    capsule,
    request: {
      contractVersion: 'k2_transport/v1',
      capsuleId: capsule.capsuleId,
      capsuleDigest: capsule.capsuleDigest,
      jobId: capsule.source.jobId,
      projectId: capsule.projectId,
      leaseId: 'lease-1',
      attempt: 1,
      operationIdempotencyKey: capsule.operationIdempotencyKey,
      capsule,
      resultContract: {
        proposalSchemaVersion: 2,
        maxResultBytes: 65536,
      },
    },
  };
}

type FakeChild = EventEmitter & {
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  killed: boolean;
  kill: () => boolean;
};

type FakeServerMessage = {
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
};

function createFakeAcpSpawner(
  onMessage: (
    msg: FakeServerMessage,
    child: FakeChild,
    send: (frame: unknown) => void,
  ) => void,
): {
  spawner: K2AcpSpawner;
  calls: Array<{ command: string; args: readonly string[] }>;
  children: FakeChild[];
} {
  const calls: Array<{ command: string; args: readonly string[] }> = [];
  const children: FakeChild[] = [];

  const spawner = ((command: string, args?: readonly string[]) => {
    calls.push({ command, args: args ?? [] });
    const child = new EventEmitter() as FakeChild;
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
    children.push(child);

    let buffer = '';
    child.stdin.on('data', (chunk: Buffer | string) => {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      for (;;) {
        const idx = buffer.indexOf('\n');
        if (idx === -1) break;
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        const parsed = JSON.parse(line) as FakeServerMessage;
        onMessage(parsed, child, (frame) => {
          child.stdout.write(`${JSON.stringify(frame)}\n`);
        });
      }
    });

    return child as unknown as ReturnType<K2AcpSpawner>;
  }) as unknown as K2AcpSpawner;

  return { spawner, calls, children };
}

test('spawn specs allow only grok-build and cursor-agent with zero --always-approve or login args', async () => {
  assert.deepEqual(spawnSpecForAcpK2Harness('grok-build'), {
    command: 'grok',
    args: ['agent', 'stdio'],
  });
  assert.deepEqual(spawnSpecForAcpK2Harness('cursor-agent'), {
    command: 'cursor-agent',
    args: ['acp'],
  });
  assert.throws(() => spawnSpecForAcpK2Harness('agy' as never), /harness_unsupported/);
  await assert.rejects(() => openK2AcpSession({ kind: 'agy' as never }), /harness_unsupported/);
  assert.throws(() => createAcpK2Adapter({ kind: 'agy' as never }), /harness_unsupported/);
});

test('openK2AcpSession uses cursor-init-new configOptions to select cheapest fast composer model', async () => {
  const fixtureLines = readFileSync(
    new URL('../../../../../src/lib/__fixtures__/acp-wire/cursor-init-new.jsonl', import.meta.url),
    'utf8',
  )
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line) as { id?: number; result?: unknown });

  const initResult = fixtureLines[1]!.result;
  const newResult = fixtureLines[3]!.result;
  const setConfigCalls: Array<{ sessionId?: string; configId?: string; value?: string }> = [];

  const { spawner, calls } = createFakeAcpSpawner((msg, _child, send) => {
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: initResult });
    } else if (msg.method === 'authenticate') {
      send({ jsonrpc: '2.0', id: msg.id, result: {} });
    } else if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id: msg.id, result: newResult });
    } else if (msg.method === 'session/set_config_option') {
      setConfigCalls.push(msg.params as { sessionId?: string; configId?: string; value?: string });
      send({ jsonrpc: '2.0', id: msg.id, result: {} });
    }
  });

  const session = await openK2AcpSession({ kind: 'cursor-agent', spawner });
  try {
    assert.deepEqual(calls, [{ command: 'cursor-agent', args: ['acp'] }]);
    assert.equal(calls[0]!.args.includes('--always-approve'), false);
    assert.equal(calls[0]!.args.includes('login'), false);
    assert.equal(calls[0]!.args.includes('--login'), false);
    assert.equal(session.selectedModel, 'composer-2.5[fast=true]');
    assert.deepEqual(setConfigCalls, [
      {
        sessionId: '<session-id>',
        configId: 'model',
        value: 'composer-2.5[fast=true]',
      },
    ]);
  } finally {
    session.close();
  }
});

test('zero-tool session/request_permission is cancelled immediately and ignores thought chunks', async () => {
  const permissionReplies: unknown[] = [];

  const { spawner } = createFakeAcpSpawner((msg, _child, send) => {
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [] } });
    } else if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-1' } });
    } else if (msg.method === 'session/prompt') {
      send({
        jsonrpc: '2.0',
        id: 777,
        method: 'session/request_permission',
        params: { sessionId: 'sess-1', toolCall: { toolCallId: 'tc-1' } },
      });
      // Delay prompt response until client replies to permission request
      setTimeout(() => {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: 'sess-1',
            update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'INTERNAL_THOUGHT' } },
          },
        });
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: 'sess-1',
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"proposals":[]}' } },
          },
        });
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      }, 15);
    } else if (msg.id === 777) {
      permissionReplies.push(msg);
    }
  });

  const session = await openK2AcpSession({ kind: 'grok-build', spawner });
  const text = await session.prompt('test');
  session.close();

  assert.equal(text, '{"proposals":[]}');
  assert.deepEqual(permissionReplies, [
    { jsonrpc: '2.0', id: 777, result: { outcome: { outcome: 'cancelled' } } },
  ]);
});

test('prefilterSemanticCapsule short-circuits empty or duplicate capsules before any CLI spawn', async () => {
  let spawnCount = 0;
  const fakeSpawner = ((..._args: unknown[]) => {
    spawnCount += 1;
    throw new Error('should not spawn');
  }) as unknown as K2AcpSpawner;

  const emptyCase = makeCapsuleAndRequest({ sizeBytes: 0, contentDigest: EMPTY_CONTENT_SHA256 });
  const duplicateCase = makeCapsuleAndRequest({ sizeBytes: 128, contentDigest: 'd'.repeat(64) });

  const adapter = createAcpK2Adapter({
    kind: 'cursor-agent',
    spawner: fakeSpawner,
    prefilterOptions: {
      seenContentDigests: ['d'.repeat(64)],
    },
  });

  const emptyReceipt = await adapter.dispatch(emptyCase.request) as {
    eligible: boolean;
    noopReason: string;
    modelCalls: number;
  };
  assert.equal(emptyReceipt.eligible, false);
  assert.equal(emptyReceipt.noopReason, 'empty_content');
  assert.equal(emptyReceipt.modelCalls, 0);

  const dupReceipt = await adapter.dispatch(duplicateCase.request) as {
    eligible: boolean;
    noopReason: string;
    modelCalls: number;
  };
  assert.equal(dupReceipt.eligible, false);
  assert.equal(dupReceipt.noopReason, 'duplicate_content_digest');
  assert.equal(dupReceipt.modelCalls, 0);
  assert.equal(spawnCount, 0);
});

test('ACP dispatch preserves unknown/forbidden fields unstripped and classifies H1 failures accurately', async () => {
  const { capsule, request } = makeCapsuleAndRequest();
  let modelReplyText = '';

  const { spawner } = createFakeAcpSpawner((msg, _child, send) => {
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [] } });
    } else if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-h1' } });
    } else if (msg.method === 'session/prompt') {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sess-h1',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: modelReplyText } },
        },
      });
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    }
  });

  const adapter = createAcpK2Adapter({ kind: 'cursor-agent', spawner });

  // 1. Valid CalibratedProbability JSON passes validateSemanticResult cleanly.
  modelReplyText = JSON.stringify({
    proposals: [
      {
        proposalId: 'prop-valid-1',
        knowledgeKind: 'capability',
        deltaClass: 'stated',
        statement: 'The host desk displays bounded thread cards without raw content.',
        dependencies: [],
        governingDecisionIds: [],
        calibratedProbability: {
          pCalibrated: 0.91,
          uncertainty: 0.09,
          calibrationProfileId: 'cal-v1',
          classDistribution: { stated: 0.91, inferred: 0.06, unknown: 0.03 },
        },
      },
    ],
  });
  const validEnvelope = await adapter.dispatch(request);
  const validResult = validateSemanticResult(validEnvelope, capsule);
  assert.equal(validResult.ok, true);
  assert.equal(classifyAcpSemanticReply(modelReplyText, capsule, request).failureCategory, 'none');

  // 2. Top-level forbidden keys (`modelId`, `promptVersion`) remain UNSTRIPPED and fail validateSemanticResult.
  modelReplyText = JSON.stringify({
    modelId: 'spoofed-model',
    promptVersion: 'v99',
    proposals: [
      {
        proposalId: 'prop-unk-1',
        knowledgeKind: 'entity',
        deltaClass: 'stated',
        statement: 'Forbidden keys must never be silently stripped.',
        dependencies: [],
        governingDecisionIds: [],
      },
    ],
  });
  const unstrippedEnvelope = await adapter.dispatch(request) as Record<string, unknown>;
  assert.equal(unstrippedEnvelope.modelId, 'spoofed-model');
  assert.equal(unstrippedEnvelope.promptVersion, 'v99');
  assert.equal(validateSemanticResult(unstrippedEnvelope, capsule).ok, false);
  assert.equal(classifyAcpSemanticReply(modelReplyText, capsule, request).failureCategory, 'unknown_key');

  // 3. Embedded machine path is classified as embedded_path.
  const pathText = JSON.stringify({
    proposals: [
      {
        proposalId: 'prop-path-1',
        knowledgeKind: 'constraint',
        deltaClass: 'stated',
        statement: 'Config stored under /workspace/secret/keys.txt must be blocked.',
        dependencies: [],
        governingDecisionIds: [],
      },
    ],
  });
  assert.equal(classifyAcpSemanticReply(pathText, capsule, request).failureCategory, 'embedded_path');

  // 4. Bad classDistribution sum (!= 1.0) is classified as bad_distribution_sum.
  const badSumText = JSON.stringify({
    proposals: [
      {
        proposalId: 'prop-sum-1',
        knowledgeKind: 'entity',
        deltaClass: 'inferred',
        statement: 'Probability distribution sum must remain bounded around 1.0.',
        dependencies: [],
        governingDecisionIds: [],
        calibratedProbability: {
          pCalibrated: 0.8,
          calibrationProfileId: 'cal-v1',
          classDistribution: { stated: 0.9, inferred: 0.35 },
        },
      },
    ],
  });
  assert.equal(classifyAcpSemanticReply(badSumText, capsule, request).failureCategory, 'bad_distribution_sum');

  // 5. Non-JSON reply fails dispatch with unreadable and classifies as parse_failure.
  modelReplyText = 'Sorry, I cannot return structured JSON right now.';
  await assert.rejects(() => adapter.dispatch(request), /unreadable/);
  assert.equal(classifyAcpSemanticReply(modelReplyText, capsule, request).failureCategory, 'parse_failure');
});

test('ACP session maps timeout, 429 rate_limited, auth_required, and line overflow cleanly', async () => {
  // Timeout kills child
  const hung = createFakeAcpSpawner(() => {
    // Deliberately never respond to initialize
  });
  await assert.rejects(
    () => openK2AcpSession({ kind: 'cursor-agent', spawner: hung.spawner, timeoutMs: 25 }),
    /harness_timeout/,
  );
  assert.equal(hung.children[0]?.killed, true);

  // 429 rate_limited on session/prompt
  const rateLimited = createFakeAcpSpawner((msg, _child, send) => {
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [] } });
    } else if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's-429' } });
    } else if (msg.method === 'session/prompt') {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: 429, message: 'Too Many Requests: rate_limit' } });
    }
  });
  const rlSession = await openK2AcpSession({ kind: 'cursor-agent', spawner: rateLimited.spawner });
  await assert.rejects(() => rlSession.prompt('hello'), /rate_limited/);
  rlSession.close();

  // auth_required on authenticate rejection
  const unauthed = createFakeAcpSpawner((msg, _child, send) => {
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [{ id: 'cursor_login' }] } });
    } else if (msg.method === 'authenticate') {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: 401, message: 'not authenticated' } });
    }
  });
  await assert.rejects(
    () => openK2AcpSession({ kind: 'cursor-agent', spawner: unauthed.spawner }),
    /auth_required/,
  );

  // Oversize NDJSON line overflow rejects cleanly and kills child
  const overflowing = createFakeAcpSpawner((msg, child) => {
    if (msg.method === 'initialize') {
      child.stdout.write(Buffer.alloc(2 * 1024 * 1024 + 64, 0x78));
    }
  });
  await assert.rejects(
    () => openK2AcpSession({ kind: 'cursor-agent', spawner: overflowing.spawner }),
    /line_overflow/,
  );
  assert.equal(overflowing.children[0]?.killed, true);
});

test('k2-grok-stand-in openGrokAcpSession & createGrokAcpK2Adapter drop --always-approve and cancel permissions', async () => {
  const { request } = makeCapsuleAndRequest();
  const replies: unknown[] = [];

  const { spawner, calls } = createFakeAcpSpawner((msg, _child, send) => {
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [] } });
    } else if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'grok-s1' } });
    } else if (msg.method === 'session/prompt') {
      send({ jsonrpc: '2.0', id: 55, method: 'session/request_permission', params: {} });
      setTimeout(() => {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: 'grok-s1',
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: '{"proposals":[]}' },
            },
          },
        });
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
      }, 10);
    } else if (msg.id === 55) {
      replies.push(msg);
    }
  });

  const session = await openGrokAcpSession({ spawner });
  session.close();
  assert.deepEqual(calls, [{ command: 'grok', args: ['agent', 'stdio'] }]);
  assert.equal(calls[0]!.args.includes('--always-approve'), false);

  const adapter = createGrokAcpK2Adapter({ spawner });
  const envResult = await adapter.dispatch(request) as { proposals: unknown[] };
  assert.deepEqual(envResult.proposals, []);
  assert.deepEqual(replies, [{ jsonrpc: '2.0', id: 55, result: { outcome: { outcome: 'cancelled' } } }]);
});

test('agent request with colliding numeric id gets -32601 without resolving in-flight prompt', async () => {
  const errorReplies: unknown[] = [];
  let promptRpcId: number | string | undefined;

  const { spawner } = createFakeAcpSpawner((msg, _child, send) => {
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [] } });
    } else if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-collision' } });
    } else if (msg.method === 'session/prompt') {
      promptRpcId = msg.id;
      // Notification without id + unknown agent request sharing the exact same numeric id as session/prompt
      send({ jsonrpc: '2.0', method: '_x.ai/queue/changed', params: { size: 1 } });
      send({
        jsonrpc: '2.0',
        id: msg.id,
        method: 'fs/read_text_file',
        params: { path: '/etc/passwd' },
      });
    } else if (msg.id === promptRpcId && 'error' in (msg as Record<string, unknown>)) {
      errorReplies.push(msg);
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sess-collision',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '{"proposals":[]}' },
          },
        },
      });
      send({ jsonrpc: '2.0', id: promptRpcId, result: { stopReason: 'end_turn' } });
    }
  });

  const session = await openK2AcpSession({ kind: 'cursor-agent', spawner });
  try {
    const text = await session.prompt('test collision');
    assert.equal(text, '{"proposals":[]}');
    assert.equal(errorReplies.length, 1);
    assert.deepEqual(errorReplies[0], {
      jsonrpc: '2.0',
      id: promptRpcId,
      error: { code: -32601, message: 'method_not_supported' },
    });
  } finally {
    session.close();
  }
});

test('openK2AcpSession scrubs NOUS_K2_*, DB secrets, and cross-harness or empty API keys from child env', async () => {
  const capturedEnvs: Record<string, NodeJS.ProcessEnv | undefined> = {};

  const capturingSpawner = ((command: string, _args?: readonly string[], spawnOpts?: { env?: NodeJS.ProcessEnv }) => {
    capturedEnvs[command] = spawnOpts?.env;
    const child = new EventEmitter() as FakeChild;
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
    let buf = '';
    child.stdin.on('data', (chunk: Buffer | string) => {
      buf += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      for (;;) {
        const idx = buf.indexOf('\n');
        if (idx === -1) break;
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line) as FakeServerMessage;
        const send = (frame: unknown) => child.stdout.write(`${JSON.stringify(frame)}\n`);
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [] } });
        } else if (msg.method === 'session/new') {
          send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: `sess-${command}` } });
        }
      }
    });
    return child as unknown as ReturnType<K2AcpSpawner>;
  }) as unknown as K2AcpSpawner;

  const dirtyEnv: NodeJS.ProcessEnv = {
    PATH: '/usr/local/bin:/usr/bin',
    HOME: '/home/tester',
    NOUS_K2_ADAPTER: 'cursor-agent',
    NOUS_K2_JEV_TOKEN: 'jev-secret-sentinel',
    NOUS_K2_ACTIVE_SOURCE: 'keychain',
    NOUS_K2_MODEL: 'system-one',
    NOUS_DATABASE_URL: 'postgresql://user:pass@localhost:5432/nous',
    NOUS_WORKER_DATABASE_URL: 'postgresql://user:pass@localhost:5432/worker',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
    NOUS_V2_API_TOKEN: 'v2-api-token-sentinel',
    XAI_API_KEY: '  xai-key-trimmed  ',
    CURSOR_API_KEY: '  cursor-key-trimmed  ',
    GEMINI_API_KEY: 'gemini-key-dropped',
  };

  const grokSession = await openK2AcpSession({
    kind: 'grok-build',
    env: dirtyEnv,
    spawner: capturingSpawner,
  });
  grokSession.close();

  const cursorSession = await openK2AcpSession({
    kind: 'cursor-agent',
    env: dirtyEnv,
    spawner: capturingSpawner,
  });
  cursorSession.close();

  const grokEnv = capturedEnvs.grok!;
  assert.equal(grokEnv.PATH, '/usr/local/bin:/usr/bin');
  assert.equal(grokEnv.HOME, '/home/tester');
  assert.equal(grokEnv.XAI_API_KEY, 'xai-key-trimmed');
  assert.equal(grokEnv.CURSOR_API_KEY, undefined);
  assert.equal(grokEnv.GEMINI_API_KEY, undefined);
  assert.equal(grokEnv.NOUS_K2_ADAPTER, undefined);
  assert.equal(grokEnv.NOUS_K2_JEV_TOKEN, undefined);
  assert.equal(grokEnv.NOUS_K2_ACTIVE_SOURCE, undefined);
  assert.equal(grokEnv.NOUS_K2_MODEL, undefined);
  assert.equal(grokEnv.NOUS_DATABASE_URL, undefined);
  assert.equal(grokEnv.NOUS_WORKER_DATABASE_URL, undefined);
  assert.equal(grokEnv.DATABASE_URL, undefined);
  assert.equal(grokEnv.NOUS_V2_API_TOKEN, undefined);

  const cursorEnv = capturedEnvs['cursor-agent']!;
  assert.equal(cursorEnv.PATH, '/usr/local/bin:/usr/bin');
  assert.equal(cursorEnv.HOME, '/home/tester');
  assert.equal(cursorEnv.CURSOR_API_KEY, 'cursor-key-trimmed');
  assert.equal(cursorEnv.XAI_API_KEY, undefined);
  assert.equal(cursorEnv.GEMINI_API_KEY, undefined);
  assert.equal(cursorEnv.NOUS_K2_JEV_TOKEN, undefined);
  assert.equal(cursorEnv.DATABASE_URL, undefined);
  assert.equal(cursorEnv.NOUS_DATABASE_URL, undefined);

  // Empty/whitespace own key is dropped rather than forwarded
  const emptyKeySession = await openK2AcpSession({
    kind: 'cursor-agent',
    env: { PATH: '/usr/bin', CURSOR_API_KEY: '   ', XAI_API_KEY: '  ' },
    spawner: capturingSpawner,
  });
  emptyKeySession.close();
  assert.equal(capturedEnvs['cursor-agent']!.CURSOR_API_KEY, undefined);
});

test('per-turn cumulative text cap rejects output_overflow, kills child, and resets across turns', async () => {
  let turnIndex = 0;
  const { spawner, children } = createFakeAcpSpawner((msg, _child, send) => {
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [] } });
    } else if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-cap' } });
    } else if (msg.method === 'session/prompt') {
      turnIndex += 1;
      if (turnIndex <= 2) {
        // Two chunks summing under MAX_K2_ACP_TURN_TEXT_BYTES per turn (and exceeding cap if summed across turns!)
        const half = 'a'.repeat(100 * 1024);
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { sessionId: 'sess-cap', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: half } } },
        });
        send({
          jsonrpc: '2.0',
          method: '_xai.grok/message_delta',
          params: { delta: half },
        });
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
        return;
      }

      // Turn 3 exceeds MAX_K2_ACP_TURN_TEXT_BYTES across multiple chunks (cap + 1)
      const firstHalf = 'b'.repeat(MAX_K2_ACP_TURN_TEXT_BYTES / 2);
      const secondHalfOver = 'c'.repeat(MAX_K2_ACP_TURN_TEXT_BYTES / 2 + 1);
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'sess-cap', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: firstHalf } } },
      });
      send({
        jsonrpc: '2.0',
        method: '_xai.grok/message_delta',
        params: { delta: secondHalfOver },
      });
    }
  });

  const session = await openK2AcpSession({ kind: 'grok-build', spawner });
  try {
    const t1 = await session.prompt('turn 1');
    const t2 = await session.prompt('turn 2');
    assert.equal(Buffer.byteLength(t1, 'utf8'), 200 * 1024);
    assert.equal(Buffer.byteLength(t2, 'utf8'), 200 * 1024);

    await assert.rejects(() => session.prompt('turn 3'), /output_overflow/);
    assert.equal(children[0]?.killed, true);
  } finally {
    session.close();
  }
});
