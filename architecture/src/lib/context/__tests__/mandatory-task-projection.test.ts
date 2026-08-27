import assert from 'node:assert/strict';
import test from 'node:test';
import {
  composeMandatoryTaskProjection,
  isMandatoryContextTaskEnabled,
  MANDATORY_TASK_PROJECTION_CONTRACT,
  MANDATORY_TASK_PROJECTION_FLAG,
} from '../mandatory-task-projection.js';

const PROJECT_ID = 'nous.main';
const TASK_ID = 'task-481';
const SOURCE_STATE_DIGEST = `sha256:${'a'.repeat(64)}`;
const DEPENDENCY_DIGEST = 'b'.repeat(64);
const WATERMARK = '9007199254740993';

function source(kind: string, recordId: string, seed: string) {
  return {
    projectId: PROJECT_ID,
    kind,
    recordId,
    version: 1,
    digest: seed.repeat(64),
    availability: 'current',
  };
}

function sources() {
  return [
    source('active_task', TASK_ID, '1'),
    source('acceptance_criterion', 'task-481.acceptance', '2'),
    source('scope_bound', 'task-481.scope', '3'),
    source('stop_condition', 'task-481.stop', '4'),
  ];
}

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    ok: true as const,
    sources: sources(),
    sourceStateDigest: SOURCE_STATE_DIGEST,
    watermark: WATERMARK,
    ...overrides,
  };
}

function input() {
  return {
    projectId: PROJECT_ID,
    taskId: TASK_ID,
    capsuleId: 'capsule-task-481',
    capsuleGeneration: 8,
    dependencyDigest: DEPENDENCY_DIGEST,
    databaseUrl: 'postgres://unused',
  };
}

function resolver(result: unknown, calls: unknown[] = []) {
  return async (projectId: string, options: unknown) => {
    calls.push({ projectId, options });
    return result as never;
  };
}

test('task consumption is default-off before resolver work', async () => {
  assert.equal(MANDATORY_TASK_PROJECTION_FLAG, 'NOUS_MANDATORY_CONTEXT_TASK_ENABLED');
  for (const enabled of ['true', '1', 'yes', ' TRUE ']) {
    assert.equal(isMandatoryContextTaskEnabled(enabled), true);
  }
  for (const disabled of [undefined, '', 'false', '0', 'on', 'enabled']) {
    assert.equal(isMandatoryContextTaskEnabled(disabled), false);
  }

  const calls: unknown[] = [];
  const result = await composeMandatoryTaskProjection(input(), {
    env: {},
    resolveSnapshot: resolver(snapshot(), calls),
  });
  assert.equal(result, null);
  assert.deepEqual(calls, []);
});

test('enabled consumption maps exact lifecycle witnesses into one host-bound task context', async () => {
  const result = await composeMandatoryTaskProjection(input(), {
    env: { NOUS_MANDATORY_CONTEXT_TASK_ENABLED: 'true' },
    resolveSnapshot: resolver(snapshot()),
  });
  assert.notEqual(result, false);
  assert.notEqual(result, null);
  if (!result) throw new Error('expected compiled task projection');

  assert.deepEqual(Object.keys(result).sort(), ['compiled', 'contractVersion', 'watermark']);
  assert.equal(result.contractVersion, MANDATORY_TASK_PROJECTION_CONTRACT);
  assert.equal(result.watermark, WATERMARK);
  assert.equal(result.compiled.projectId, PROJECT_ID);
  assert.equal(result.compiled.taskId, TASK_ID);
  assert.equal(result.compiled.capsuleId, 'capsule-task-481');
  assert.equal(result.compiled.capsuleGeneration, 8);
  assert.equal(result.compiled.dependencyDigest, DEPENDENCY_DIGEST);
  assert.equal(result.compiled.sourceStateDigest, SOURCE_STATE_DIGEST);
  assert.equal(result.compiled.purpose, 'task');
  assert.deepEqual(
    result.compiled.records.map((record) => [record.recordId, record.priority, record.authorityClass, record.state]),
    [
      ['task-481', 'P0', 'lifecycle_state', 'current'],
      ['task-481.acceptance', 'P0', 'lifecycle_state', 'current'],
      ['task-481.scope', 'P0', 'lifecycle_state', 'current'],
      ['task-481.stop', 'P0', 'lifecycle_state', 'current'],
    ],
  );
  assert.doesNotMatch(
    JSON.stringify(result),
    /prompt|transcript|stdout|stderr|sourceText|evidenceBody|credential|secret/i,
  );
});

test('caller order cannot change the compiled capsule digest', async () => {
  const compile = (orderedSources: unknown[]) => composeMandatoryTaskProjection(input(), {
    env: { NOUS_MANDATORY_CONTEXT_TASK_ENABLED: 'true' },
    resolveSnapshot: resolver(snapshot({ sources: orderedSources })),
  });
  const first = await compile(sources());
  const second = await compile([...sources()].reverse());
  if (!first || !second) throw new Error('expected compiled task projections');
  assert.equal(first.compiled.capsuleDigest, second.compiled.capsuleDigest);
  assert.deepEqual(first, second);
});

test('enabled invalid host identity refuses before snapshot I/O', async () => {
  for (const invalid of [
    { capsuleId: '' },
    { capsuleGeneration: 0 },
    { capsuleGeneration: 2_147_483_648 },
    { dependencyDigest: 'not-a-digest' },
  ]) {
    const calls: unknown[] = [];
    const projected = await composeMandatoryTaskProjection(
      { ...input(), ...invalid },
      {
        env: { NOUS_MANDATORY_CONTEXT_TASK_ENABLED: 'true' },
        resolveSnapshot: resolver(snapshot(), calls),
      },
    );
    assert.equal(projected, false);
    assert.deepEqual(calls, []);
  }
});

test('enabled resolver or mandatory-context refusal fails closed', async () => {
  const cases = [
    { ok: false, error: 'mandatory_context_resolution_failed' },
    snapshot({ sources: sources().slice(0, 3) }),
    snapshot({ sources: sources().map((entry, index) => index === 1 ? { ...entry, availability: 'stale' } : entry) }),
    snapshot({ sources: sources().map((entry, index) => index === 0 ? { ...entry, recordId: 'another-task' } : entry) }),
    snapshot({ sources: sources().map((entry, index) => index === 2 ? { ...entry, projectId: 'other.project' } : entry) }),
  ];
  for (const result of cases) {
    const projected = await composeMandatoryTaskProjection(input(), {
      env: { NOUS_MANDATORY_CONTEXT_TASK_ENABLED: 'true' },
      resolveSnapshot: resolver(result),
    });
    assert.equal(projected, false);
  }
});

test('host identity changes deterministically change the capsule digest', async () => {
  const compose = (overrides: Record<string, unknown> = {}) => composeMandatoryTaskProjection(
    { ...input(), ...overrides },
    {
      env: { NOUS_MANDATORY_CONTEXT_TASK_ENABLED: 'true' },
      resolveSnapshot: resolver(snapshot()),
    },
  );
  const base = await compose();
  const generation = await compose({ capsuleGeneration: 9 });
  const dependency = await compose({ dependencyDigest: 'c'.repeat(64) });
  if (!base || !generation || !dependency) throw new Error('expected compiled task projections');
  assert.notEqual(base.compiled.capsuleDigest, generation.compiled.capsuleDigest);
  assert.notEqual(base.compiled.capsuleDigest, dependency.compiled.capsuleDigest);
});
