import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ACCEPTANCE_CLOSURE_CLASSES,
  EVENT_SOURCES,
  FACADE_NAMES,
  LIFECYCLE_CONTRACT_VERSION,
  OMNI_EXPERIMENT_CONTRACT_VERSION,
  PLAN_STATES,
  validateDependencyFingerprint,
  validateEventEnvelope,
  validateLifecyclePlan,
  validateOmniExperimentRecord,
  validateOrchestrationPlan,
  validateOrchestrationResult,
  validatePointer,
  type LifecycleEventEnvelope,
  type LifecyclePlan,
  type OrchestrationPlan,
} from '../contracts.js';

function codes(result: { ok: boolean; errors?: { code: string }[] }): string[] {
  assert.equal(result.ok, false);
  return (result.errors ?? []).map((error) => error.code);
}

function validPlan(): LifecyclePlan {
  return {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    planId: 'plan-1',
    planVersion: 'v1',
    state: 'active',
    requirements: [{ requirementId: 'req-1', title: 'Durable resume' }],
    acceptanceCriteria: [
      {
        acceptanceId: 'acc-1',
        requirementId: 'req-1',
        required: true,
        closureClass: 'deterministic',
        status: 'open',
        approvalStatus: 'not_required',
        blockers: [],
        evidence: [],
      },
    ],
  };
}

function validEnvelope(): LifecycleEventEnvelope {
  return {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    idempotencyKey: 'claude-code:session-1:event-1',
    projectId: 'nous',
    sessionId: 'session-1',
    taskId: 'task-1',
    runId: 'run-1',
    hostEventId: 'event-1',
    eventClass: 'RAW_EVENT',
    source: 'claude-code-hook',
    type: 'host:session:started',
    subject: { type: 'host_session', id: 'session-1' },
    generation: 0,
    trustLevel: 'high',
    causationId: null,
    correlationId: 'correlation-1',
    occurredAt: '2026-08-13T00:00:00.000Z',
    receivedAt: '2026-08-13T00:00:01.000Z',
    payload: { hook: 'SessionStart' },
  };
}

function validOrchestrationPlan(): OrchestrationPlan {
  return {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    planId: 'plan-1',
    planVersion: 'v1',
    capabilityRequirements: ['read', 'test'],
    tasks: [
      {
        taskId: 'task-1',
        role: 'implementer',
        prompt: 'Implement the bounded task.',
        dependsOn: [],
        capabilityRequirements: ['read', 'test'],
        outputSchemaVersion: 'result-v1',
      },
      {
        taskId: 'task-2',
        role: 'reviewer',
        prompt: 'Review the bounded result.',
        dependsOn: ['task-1'],
        capabilityRequirements: ['read'],
        outputSchemaVersion: 'review-v1',
      },
    ],
    isolation: { owner: 'host', mode: 'worktree' },
    reviewPolicy: { requireReview: true, judgeMode: 'heuristic' },
    stopConditions: ['blocked', 'approval_required'],
  };
}

test('contract constants freeze the approved vocabulary', () => {
  assert.equal(LIFECYCLE_CONTRACT_VERSION, '1');
  assert.deepEqual(PLAN_STATES, ['proposed', 'approved', 'active', 'blocked', 'verified', 'achieved', 'stale', 'superseded']);
  assert.deepEqual(ACCEPTANCE_CLOSURE_CLASSES, ['deterministic', 'pm_review', 'security_review', 'legal_review']);
  assert.deepEqual(EVENT_SOURCES, ['claude-code-hook', 'nous-worker', 'nous-mcp', 'pm-controller']);
  assert.deepEqual(FACADE_NAMES, ['route_request', 'authorize_action', 'workspace', 'authority', 'answer_guard', 'repo', 'graph', 'evidence', 'memory', 'orchestrate', 'submit_result', 'job_status']);
});

test('verified or achieved plans require current durable evidence and closed gates', () => {
  const plan = validPlan();
  plan.state = 'achieved';
  assert.deepEqual(codes(validateLifecyclePlan(plan)), ['LCE_ACCEPTANCE_NOT_VERIFIED', 'LCE_ACCEPTANCE_EVIDENCE_REQUIRED']);

  plan.acceptanceCriteria[0] = {
    ...plan.acceptanceCriteria[0],
    status: 'verified',
    evidence: [{ uri: 'artifact://test-1', trust: 'evidence', freshness: 'current', durable: true, maySupportCurrentState: false }],
  };
  assert.deepEqual(validateLifecyclePlan(plan), { ok: true });

  plan.acceptanceCriteria[0].blockers = ['security-review'];
  assert.ok(codes(validateLifecyclePlan(plan)).includes('LCE_ACCEPTANCE_BLOCKED'));
});

test('approval-class acceptance cannot close without explicit approval', () => {
  const plan = validPlan();
  plan.state = 'verified';
  plan.acceptanceCriteria[0] = {
    ...plan.acceptanceCriteria[0],
    closureClass: 'pm_review',
    status: 'verified',
    approvalStatus: 'pending',
    evidence: [{ uri: 'artifact://R001', trust: 'evidence', freshness: 'current', durable: true, maySupportCurrentState: false }],
  };
  assert.ok(codes(validateLifecyclePlan(plan)).includes('LCE_ACCEPTANCE_APPROVAL_OPEN'));
});

test('pointer contract distinguishes durable evidence from ephemeral Omni rewind', () => {
  assert.deepEqual(validatePointer({ uri: 'nous://nous/report.md', trust: 'artifact', freshness: 'current', durable: true, maySupportCurrentState: false }), { ok: true });
  assert.ok(codes(validatePointer({ uri: 'case://R001/verdict', trust: 'evidence', freshness: 'current', durable: true, maySupportCurrentState: false })).includes('LCE_POINTER_SCHEME_UNKNOWN'));
  const rewind = { uri: 'omni-rewind://run-1/0', trust: 'ephemeral' as const, freshness: 'current' as const, durable: true, maySupportCurrentState: false };
  assert.ok(codes(validatePointer(rewind)).includes('LCE_POINTER_EPHEMERAL_DURABLE'));
  assert.ok(codes(validatePointer({ ...rewind, durable: false, maySupportCurrentState: true })).includes('LCE_POINTER_CURRENT_STATE_FORBIDDEN'));
});

test('event envelope validates identities, reconciled event metadata, and raw-content ban', () => {
  assert.deepEqual(validateEventEnvelope(validEnvelope()), { ok: true });
  const bad = validEnvelope();
  bad.idempotencyKey = 'bad key';
  bad.generation = -1;
  bad.payload = { nested: { stdout: 'secret raw output' } };
  const resultCodes = codes(validateEventEnvelope(bad));
  assert.ok(resultCodes.includes('LCE_EVENT_IDEMPOTENCY_INVALID'));
  assert.ok(resultCodes.includes('LCE_EVENT_GENERATION_INVALID'));
  assert.ok(resultCodes.includes('LCE_PAYLOAD_RAW_FORBIDDEN'));
});

test('event envelope rejects invalid optional identities and oversized payloads', () => {
  const bad = validEnvelope();
  bad.taskId = 'contains spaces';
  bad.payload = { summary: 'x'.repeat(11 * 1024) };
  const resultCodes = codes(validateEventEnvelope(bad));
  assert.ok(resultCodes.includes('LCE_ID_FORMAT'));
  assert.ok(resultCodes.includes('LCE_PAYLOAD_TOO_LARGE'));
});

test('dependency fingerprints reject unknown kinds and malformed digests', () => {
  assert.deepEqual(validateDependencyFingerprint({ kind: 'git_head', ref: 'main', digest: 'a'.repeat(64), observedAt: '2026-08-13T00:00:00.000Z' }), { ok: true });
  assert.ok(codes(validateDependencyFingerprint({ kind: 'guess', ref: 'x', digest: 'nope', observedAt: 'bad' })).includes('LCE_FINGERPRINT_KIND_UNKNOWN'));
});

test('orchestration contract rejects cycles and non-host worktree ownership', () => {
  assert.deepEqual(validateOrchestrationPlan(validOrchestrationPlan()), { ok: true });
  const bad = validOrchestrationPlan();
  bad.tasks[0].dependsOn = ['task-2'];
  bad.isolation.owner = 'orchestrator';
  const resultCodes = codes(validateOrchestrationPlan(bad));
  assert.ok(resultCodes.includes('LCE_PLAN_CYCLE'));
  assert.ok(resultCodes.includes('LCE_ISOLATION_OWNER_INVALID'));
});

test('orchestration result v2 scopes task-context identity without changing lifecycle v1', () => {
  const plan = validOrchestrationPlan();
  const v2 = {
    schemaVersion: '2',
    planId: plan.planId,
    planVersion: plan.planVersion,
    runId: 'run-1',
    generation: 1,
    results: [{
      taskId: 'task-1',
      capsuleId: 'capsule-task-1',
      capsuleDigest: 'a'.repeat(64),
      capsuleGeneration: 1,
      dependencyDigest: 'b'.repeat(64),
      status: 'succeeded',
      output: { summary: 'ok' },
      evidence: [],
    }],
  };
  assert.deepEqual(validateOrchestrationResult(v2, plan), { ok: true });
  assert.equal(LIFECYCLE_CONTRACT_VERSION, '1');
  assert.ok(codes(validateOrchestrationResult({ ...v2, schemaVersion: '1' }, plan))
    .includes('LCE_SCHEMA_VERSION_UNKNOWN'));
});

test('orchestration result capsule generation fits the PostgreSQL integer boundary', () => {
  const plan = validOrchestrationPlan();
  const result = {
    schemaVersion: '2',
    planId: plan.planId,
    planVersion: plan.planVersion,
    runId: 'run-1',
    generation: 1,
    results: [{
      taskId: 'task-1',
      capsuleId: 'capsule-task-1',
      capsuleDigest: 'a'.repeat(64),
      capsuleGeneration: 2_147_483_648,
      dependencyDigest: 'b'.repeat(64),
      status: 'succeeded',
      output: { summary: 'ok' },
      evidence: [],
    }],
  };

  assert.ok(codes(validateOrchestrationResult(result, plan))
    .includes('LCE_RESULT_CAPSULE_INVALID'));
});

test('orchestration result must belong to the supplied plan version', () => {
  const plan = validOrchestrationPlan();
  const result = {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    planId: 'different-plan',
    planVersion: 'v2',
    runId: 'run-1',
    results: [
      { taskId: 'task-1', status: 'succeeded', output: { summary: 'ok' }, evidence: [] },
    ],
  };

  const resultCodes = codes(validateOrchestrationResult(result, plan));
  assert.ok(resultCodes.includes('LCE_RESULT_PLAN_MISMATCH'));
  assert.ok(resultCodes.includes('LCE_RESULT_PLAN_VERSION_MISMATCH'));
});

test('orchestration results fail closed on malformed host output', () => {
  const plan = validOrchestrationPlan();
  const result = {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    planId: plan.planId,
    planVersion: plan.planVersion,
    runId: 'run-1',
    results: [
      {
        taskId: 'task-1',
        status: 'succeeded',
        output: 'raw text' as unknown as Record<string, unknown>,
        evidence: undefined as unknown as [],
      },
    ],
  };

  assert.doesNotThrow(() => validateOrchestrationResult(result, plan));
  const resultCodes = codes(validateOrchestrationResult(result, plan));
  assert.ok(resultCodes.includes('LCE_RESULT_OUTPUT_INVALID'));
  assert.ok(resultCodes.includes('LCE_RESULT_EVIDENCE_INVALID'));
});

test('orchestration results reject null and empty submissions', () => {
  assert.doesNotThrow(() =>
    validateOrchestrationResult(null as unknown as Parameters<typeof validateOrchestrationResult>[0]),
  );
  assert.ok(codes(
    validateOrchestrationResult(null as unknown as Parameters<typeof validateOrchestrationResult>[0]),
  ).includes('LCE_RESULT_INVALID'));

  const plan = validOrchestrationPlan();
  const empty = {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    planId: plan.planId,
    planVersion: plan.planVersion,
    runId: 'run-1',
    results: [],
  };
  assert.ok(codes(validateOrchestrationResult(empty, plan)).includes('LCE_RESULTS_EMPTY'));
});

test('orchestration results reject duplicate and unknown task ids with plan context', () => {
  const plan = validOrchestrationPlan();
  const result = {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    planId: plan.planId,
    planVersion: plan.planVersion,
    runId: 'run-1',
    results: [
      { taskId: 'task-1', status: 'succeeded', output: { summary: 'ok' }, evidence: [] },
      { taskId: 'task-1', status: 'succeeded', output: { summary: 'duplicate' }, evidence: [] },
      { taskId: 'unknown', status: 'succeeded', output: {}, evidence: [] },
    ],
  };
  const resultCodes = codes(validateOrchestrationResult(result, plan));
  assert.ok(resultCodes.includes('LCE_RESULT_DUPLICATE_TASK'));
  assert.ok(resultCodes.includes('LCE_RESULT_TASK_UNKNOWN'));
});

test('Omni contract locks hybrid storage and rejects invalid metrics', () => {
  const valid = {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    runId: 'run-1',
    taskId: 'task-1',
    attemptId: 'attempt-1',
    commandClass: 'test_runner_output',
    commandDigest: 'a'.repeat(64),
    rawDigest: 'b'.repeat(64),
    exitCode: 1,
    terminalState: 'failed',
    bytesBefore: 100,
    bytesAfter: 50,
    tokensBeforeEstimate: 25,
    tokensAfterEstimate: 12,
    latencyMs: 10,
    signalPreserved: true,
    storage: 'ephemeral_sqlite',
    durablePersistence: 'validated_postgres_metadata',
    rawRetention: 'delete_after_gate',
    rewindPointer: { uri: 'omni-rewind://run-1/0', trust: 'ephemeral', freshness: 'current', durable: false, maySupportCurrentState: false },
  } as const;
  assert.deepEqual(validateOmniExperimentRecord(valid), { ok: true });
  assert.ok(codes(validateOmniExperimentRecord({ ...valid, latencyMs: -1 })).includes('LCE_OMNI_METRIC_INVALID'));
});

test('Omni contract requires validated taskId and attemptId alongside runId', () => {
  const valid = {
    schemaVersion: OMNI_EXPERIMENT_CONTRACT_VERSION,
    runId: 'run-1',
    taskId: 'task-1',
    attemptId: 'attempt-1',
    commandClass: 'test_runner_output',
    commandDigest: 'a'.repeat(64),
    rawDigest: 'b'.repeat(64),
    exitCode: 1,
    terminalState: 'failed',
    bytesBefore: 100,
    bytesAfter: 50,
    tokensBeforeEstimate: 25,
    tokensAfterEstimate: 12,
    latencyMs: 10,
    signalPreserved: true,
    storage: 'ephemeral_sqlite',
    durablePersistence: 'validated_postgres_metadata',
    rawRetention: 'delete_after_gate',
    rewindPointer: null,
  } as const;

  for (const missing of ['runId', 'taskId', 'attemptId'] as const) {
    const bad = { ...valid, [missing]: undefined } as never;
    assert.ok(
      codes(validateOmniExperimentRecord(bad)).includes('LCE_OMNI_IDENTITY_INVALID'),
      missing,
    );
  }
  for (const invalid of ['../escape', '', 'a'.repeat(161), 'bad/id']) {
    assert.ok(
      codes(validateOmniExperimentRecord({ ...valid, taskId: invalid }))
        .includes('LCE_OMNI_IDENTITY_INVALID'),
      invalid,
    );
  }
  for (const invalid of [42, true, {}, [], null]) {
    for (const field of ['runId', 'taskId', 'attemptId'] as const) {
      assert.ok(
        codes(validateOmniExperimentRecord({ ...valid, [field]: invalid } as never))
          .includes('LCE_OMNI_IDENTITY_INVALID'),
        `${field}:${String(invalid)}`,
      );
    }
  }
});

test('V1 Omni records remain parseable with optional taskId/attemptId', () => {
  const v1 = {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    runId: 'run-1',
    commandClass: 'test_runner_output',
    commandDigest: 'a'.repeat(64),
    rawDigest: 'b'.repeat(64),
    exitCode: 1,
    terminalState: 'failed',
    bytesBefore: 100,
    bytesAfter: 50,
    tokensBeforeEstimate: 25,
    tokensAfterEstimate: 12,
    latencyMs: 10,
    signalPreserved: true,
    storage: 'ephemeral_sqlite',
    durablePersistence: 'validated_postgres_metadata',
    rawRetention: 'delete_after_gate',
    rewindPointer: null,
  } as const;
  assert.deepEqual(validateOmniExperimentRecord(v1), { ok: true });
  assert.deepEqual(validateOmniExperimentRecord({ ...v1, taskId: 'task-1', attemptId: 'attempt-1' }), { ok: true });
});

// ---- Blockers found during review: RED tests first ----

test('raw key ban catches channel variants without rejecting metadata', () => {
  for (const key of [
    'tool_response',
    'tool_result',
    'tool_output',
    'last_assistant_message',
    'stdoutTail',
    'stderr_excerpt',
    'toolOutputs',
    'transcriptExcerpt',
    'sourceCode',
    'sourceCodeText',
    'fileContent',
    'assistantMessage',
    'assistantMessages',
    'prompt',
    'prompts',
    'promptBody',
    'diff',
    'diffs',
    'diffText',
    'logs',
    'logText',
  ]) {
    const envelope = validEnvelope();
    envelope.payload = { nested: { [key]: 'raw' } };
    assert.ok(codes(validateEventEnvelope(envelope)).includes('LCE_PAYLOAD_RAW_FORBIDDEN'), key);
  }

  for (const key of [
    'promptId',
    'prompt_id',
    'promptTokens',
    'toolName',
    'diffStat',
    'diffUri',
    'difference',
    'logsPointer',
    'sourceCodeDigest',
    'fileContentHash',
  ]) {
    const envelope = validEnvelope();
    envelope.payload = { [key]: 'metadata' };
    assert.deepEqual(validateEventEnvelope(envelope), { ok: true }, key);
  }
});

test('deep payloads fail closed without escaping the validator', () => {
  let nested: unknown = 'leaf';
  for (let depth = 0; depth < 4_000; depth += 1) nested = [nested];
  const envelope = validEnvelope();
  envelope.payload = { nested };

  assert.doesNotThrow(() => validateEventEnvelope(envelope));
  assert.ok(codes(validateEventEnvelope(envelope)).includes('LCE_PAYLOAD_TOO_DEEP'));
});

test('shared payload references are valid while real cycles fail closed', () => {
  const shared = { checks: 3 };
  const envelope = validEnvelope();
  envelope.payload = { first: shared, second: shared };
  assert.deepEqual(validateEventEnvelope(envelope), { ok: true });

  const circular: Record<string, unknown> = {};
  circular.self = circular;
  envelope.payload = circular;
  assert.ok(codes(validateEventEnvelope(envelope)).includes('LCE_PAYLOAD_CIRCULAR'));
});

test('evidence pointer URI is bounded and cannot carry secret values', () => {
  const base = {
    trust: 'evidence' as const,
    freshness: 'current' as const,
    durable: true,
    maySupportCurrentState: true,
  };
  assert.ok(codes(validatePointer({
    ...base,
    uri: `artifact://${'x'.repeat(2049)}`,
  })).includes('LCE_POINTER_URI_TOO_LONG'));
  assert.ok(codes(validatePointer({
    ...base,
    uri: 'artifact://report?token=ghp_AbCdEf0123456789AbCdEf0123456789AbCd',
  })).includes('LCE_POINTER_SECRET_FORBIDDEN'));

  for (const uri of [
    'artifact://nous/reports/access-key-rotation-report.md',
    'nous://nous/evidence/token-usage-summary',
    'artifact://nous/runtime/evidence/authorization-matrix.json',
  ]) {
    assert.deepEqual(validatePointer({ ...base, uri }), { ok: true }, uri);
  }
});

test('validators return ContractResult on malformed input rather than throw', () => {
  const noPayload = { ...validEnvelope(), payload: undefined as unknown as Record<string, unknown> };
  assert.equal(validateEventEnvelope(noPayload).ok, false);

  const circularPayload = validEnvelope();
  const circular: Record<string, unknown> = { a: 1 };
  circular.self = circular;
  circularPayload.payload = circular;
  assert.equal(validateEventEnvelope(circularPayload).ok, false);

  const noIsolation = { ...validOrchestrationPlan(), isolation: undefined as unknown as OrchestrationPlan['isolation'] };
  assert.equal(validateOrchestrationPlan(noIsolation).ok, false);

  const noStopConditions = { ...validOrchestrationPlan(), stopConditions: undefined as unknown as string[] };
  assert.equal(validateOrchestrationPlan(noStopConditions).ok, false);

  const malformedTasks = {
    ...validOrchestrationPlan(),
    tasks: [
      null,
      { taskId: 'partial' },
    ] as unknown as OrchestrationPlan['tasks'],
  };
  assert.doesNotThrow(() => validateOrchestrationPlan(malformedTasks));
  assert.ok(codes(validateOrchestrationPlan(malformedTasks)).includes('LCE_PLAN_TASK_INVALID'));
});

test('unknown schema versions and vocabulary are rejected across validator types', () => {
  const badPlan = { ...validPlan(), schemaVersion: '999', state: 'unknown_state' as LifecyclePlan['state'] };
  const planCodes = codes(validateLifecyclePlan(badPlan));
  assert.ok(planCodes.includes('LCE_SCHEMA_VERSION_UNKNOWN'));
  assert.ok(planCodes.includes('LCE_PLAN_STATE_UNKNOWN'));

  const badEvent = { ...validEnvelope(), schemaVersion: '999', source: 'rogue-source' as LifecycleEventEnvelope['source'], trustLevel: 'unknown' as LifecycleEventEnvelope['trustLevel'] };
  const eventCodes = codes(validateEventEnvelope(badEvent));
  assert.ok(eventCodes.includes('LCE_SCHEMA_VERSION_UNKNOWN'));
  assert.ok(eventCodes.includes('LCE_SOURCE_UNKNOWN'));
  assert.ok(eventCodes.includes('LCE_TRUST_UNKNOWN'));
});
