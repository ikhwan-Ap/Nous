import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { compileTaskContext } from '../../lib/context/task-context-compiler.js';
import { MANDATORY_TASK_PROJECTION_CONTRACT } from '../../lib/context/task-context-limits.js';
import {
  NATIVE_START_CONTEXT_PATH,
  routeNativeStartContext,
  type NativeAdmissionContext,
} from '../native-admission-routes.js';

const PROJECT_ID = 'nous';
const SESSION_ID = 'desktop.session.acp-1';
const EXECUTION_ID = 'desktop.exec.acp-1';
const TASK_ID = 'desktop.task.acp-1';

function buildAdmittedExecution() {
  const identity = {
    capsuleId: 'desktop.capsule.acp-1',
    capsuleDigest: 'a'.repeat(64),
    capsuleGeneration: 1,
    dependencyDigest: 'b'.repeat(64),
  };
  const compiled = compileTaskContext({
    projectId: PROJECT_ID,
    taskId: TASK_ID,
    capsuleId: identity.capsuleId,
    capsuleGeneration: identity.capsuleGeneration,
    dependencyDigest: identity.dependencyDigest,
    sourceStateDigest: `sha256:${'c'.repeat(64)}`,
    records: [
      {
        projectId: PROJECT_ID,
        recordId: TASK_ID,
        version: 1,
        digest: '1'.repeat(64),
        priority: 'P0',
        authorityClass: 'lifecycle_state',
        inclusionReasons: ['active_task'],
        state: 'current',
      },
      {
        projectId: PROJECT_ID,
        recordId: `${TASK_ID}.acceptance`,
        version: 1,
        digest: '2'.repeat(64),
        priority: 'P0',
        authorityClass: 'lifecycle_state',
        inclusionReasons: ['acceptance_criterion'],
        state: 'current',
      },
      {
        projectId: PROJECT_ID,
        recordId: `${TASK_ID}.scope`,
        version: 1,
        digest: '3'.repeat(64),
        priority: 'P0',
        authorityClass: 'lifecycle_state',
        inclusionReasons: ['scope_bound'],
        state: 'current',
      },
      {
        projectId: PROJECT_ID,
        recordId: `${TASK_ID}.stop`,
        version: 1,
        digest: '4'.repeat(64),
        priority: 'P0',
        authorityClass: 'lifecycle_state',
        inclusionReasons: ['stop_condition'],
        state: 'current',
      },
    ],
  });
  assert.equal(compiled.ok, true, 'K5 task fixture must compile');
  if (!compiled.ok) throw new Error('unreachable');

  return {
    projectId: PROJECT_ID,
    sessionId: SESSION_ID,
    executionId: EXECUTION_ID,
    taskId: TASK_ID,
    state: 'admitted' as const,
    taskContextIdentity: identity,
    taskContext: {
      contractVersion: MANDATORY_TASK_PROJECTION_CONTRACT,
      watermark: '101',
      compiled: compiled.value,
    },
  };
}

async function startTestServer(ctx: NativeAdmissionContext): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const server = http.createServer(async (req, res) => {
    const handled = await routeNativeStartContext(req, res, ctx);
    if (!handled) {
      res.writeHead(404, { 'Content-Type': 'application/json', 'Content-Length': '2' });
      res.end('{}');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object', 'server must bind an ephemeral loopback port');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

test('routeNativeStartContext delivers schemaVersion 2 envelope and fires onStartContextDelivered once over loopback HTTP', async () => {
  const execution = buildAdmittedExecution();
  const delivered: string[] = [];
  const srv = await startTestServer({
    activeProjectId: PROJECT_ID,
    activeSessionId: SESSION_ID,
    maxBodyBytes: 4096,
    resolveCanonicalExecution: async (projectId, executionId) => {
      assert.equal(projectId, PROJECT_ID);
      assert.equal(executionId, EXECUTION_ID);
      return { found: true, execution };
    },
    composeTaskContext: async () => null,
    onStartContextDelivered: (executionId) => {
      delivered.push(executionId);
    },
  });

  try {
    const res = await fetch(`${srv.baseUrl}${NATIVE_START_CONTEXT_PATH}?executionId=${EXECUTION_ID}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const raw = await res.text();
    assert.equal(Number(res.headers.get('content-length')), Buffer.byteLength(raw));

    const json = JSON.parse(raw) as {
      contractVersion: string;
      status: string;
      intent: {
        schemaVersion: string;
        projectId: string;
        sessionId: string;
        executionId: string;
        taskId: string;
        hostCapsuleDigest: string;
        taskContext: {
          contractVersion: string;
          compiled: { contractVersion: string; capsuleId: string; records: unknown[] };
        };
      };
    };
    assert.equal(json.contractVersion, 'nous_local_host/v1');
    assert.equal(json.status, 'admitted');
    assert.equal(json.intent.schemaVersion, '2');
    assert.equal(json.intent.executionId, EXECUTION_ID);
    assert.equal(json.intent.taskContext.contractVersion, MANDATORY_TASK_PROJECTION_CONTRACT);
    assert.equal(json.intent.taskContext.compiled.contractVersion, 'context_task/v1');
    assert.equal(json.intent.taskContext.compiled.capsuleId, 'desktop.capsule.acp-1');
    assert.equal(json.intent.taskContext.compiled.records.length, 4);
    assert.deepEqual(delivered, [EXECUTION_ID]);
  } finally {
    await srv.close();
  }
});

test('routeNativeStartContext refuses V1-only, missing context, unknown execution, authority outage, and bad methods without firing telemetry', async () => {
  const delivered: string[] = [];
  let mode: 'v1_only' | 'unknown' | 'not_admitted' | 'throw' = 'v1_only';

  const srv = await startTestServer({
    activeProjectId: PROJECT_ID,
    activeSessionId: SESSION_ID,
    maxBodyBytes: 4096,
    resolveCanonicalExecution: async () => {
      if (mode === 'unknown') return { found: false, reason: 'unknown_execution' };
      if (mode === 'not_admitted') {
        return {
          found: true,
          execution: { projectId: PROJECT_ID, sessionId: SESSION_ID, executionId: EXECUTION_ID, taskId: TASK_ID, state: 'running' },
        };
      }
      if (mode === 'throw') throw new Error('sensitive db connection string must not leak');
      // V1-only execution without taskContext: must refuse with context_incomplete.
      return {
        found: true,
        execution: { projectId: PROJECT_ID, sessionId: SESSION_ID, executionId: EXECUTION_ID, taskId: TASK_ID, state: 'admitted' },
      };
    },
    composeTaskContext: async () => null,
    onStartContextDelivered: (executionId) => {
      delivered.push(executionId);
    },
  });

  try {
    for (const [nextMode, expectedReason] of [
      ['v1_only', 'context_incomplete'],
      ['unknown', 'unknown_execution'],
      ['not_admitted', 'not_admitted'],
      ['throw', 'authority_unavailable'],
    ] as const) {
      mode = nextMode;
      const res = await fetch(`${srv.baseUrl}${NATIVE_START_CONTEXT_PATH}?executionId=${EXECUTION_ID}`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as { contractVersion: string; status: string; reason: string };
      assert.equal(body.contractVersion, 'nous_local_host/v1');
      assert.equal(body.status, 'refused');
      assert.equal(body.reason, expectedReason);
    }

    // Duplicate or invalid executionId fails closed before lookup.
    for (const suffix of ['', '?executionId=', '?executionId=e1&executionId=e2', '?executionId=bad%20id']) {
      const res = await fetch(`${srv.baseUrl}${NATIVE_START_CONTEXT_PATH}${suffix}`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as { status: string; reason: string };
      assert.equal(body.status, 'refused');
      assert.equal(body.reason, 'not_admitted');
    }

    // Non-GET does not trigger routeNativeStartContext or telemetry.
    const postRes = await fetch(`${srv.baseUrl}${NATIVE_START_CONTEXT_PATH}?executionId=${EXECUTION_ID}`, {
      method: 'POST',
    });
    assert.equal(postRes.status, 404);
    assert.deepEqual(delivered, []);
  } finally {
    await srv.close();
  }
});
