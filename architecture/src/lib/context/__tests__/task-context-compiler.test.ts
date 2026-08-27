import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TASK_AUTHORITY_CLASSES,
  TASK_DEFAULT_MAX_BYTES,
  TASK_DEFAULT_MAX_CHARS,
  TASK_INCLUSION_REASONS,
  TASK_OPTIONAL_DROP_ORDER,
  TASK_PRIORITIES,
  TASK_RECORD_KEYS,
  TASK_STATES,
  type TaskRecordInput,
} from '../task-context-limits.js';
import {
  TASK_CONTEXT_COMPILER_CONTRACT,
  TASK_CONTEXT_COMPILER_VERSION,
  TASK_CONTEXT_RENDERER_VERSION,
  compileTaskContext,
} from '../task-context-compiler.js';

const HEX_A = 'a'.repeat(64);
const HEX_B = 'b'.repeat(64);
const HEX_C = 'c'.repeat(64);

function record(overrides: Partial<TaskRecordInput> = {}): TaskRecordInput {
  return {
    projectId: 'nous.main',
    recordId: 'task-479',
    version: 1,
    digest: HEX_A,
    priority: 'P0',
    authorityClass: 'lifecycle_state',
    inclusionReasons: ['active_task'],
    state: 'current',
    ...overrides,
  };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    projectId: 'nous.main',
    taskId: 'task-479',
    capsuleId: 'capsule-task-479',
    capsuleGeneration: 7,
    dependencyDigest: HEX_B,
    sourceStateDigest: `sha256:${HEX_C}`,
    records: [
      record(),
      record({
        recordId: 'task.acceptance.1',
        digest: 'd'.repeat(64),
        inclusionReasons: ['acceptance_criterion'],
      }),
      record({
        recordId: 'task.scope.read',
        digest: '7'.repeat(64),
        inclusionReasons: ['scope_bound'],
      }),
      record({
        recordId: 'task.stop.complete',
        digest: '8'.repeat(64),
        inclusionReasons: ['stop_condition'],
      }),
      record({
        recordId: 'decision.security',
        digest: 'e'.repeat(64),
        priority: 'P1',
        authorityClass: 'decision',
        inclusionReasons: ['safety_policy'],
      }),
      record({
        recordId: 'knowledge.exact',
        digest: 'f'.repeat(64),
        priority: 'P2',
        authorityClass: 'normative_knowledge',
        inclusionReasons: ['exact_knowledge'],
      }),
      record({
        recordId: 'graphify.node.1',
        digest: '1'.repeat(64),
        priority: 'P5',
        authorityClass: 'graphify_hint',
        inclusionReasons: ['structural_hint'],
        maySupportPass: false,
      }),
    ],
    ...overrides,
  };
}

function ok(value: ReturnType<typeof compileTaskContext>) {
  assert.equal(value.ok, true, JSON.stringify(value));
  if (!value.ok) throw new Error('expected task context compilation success');
  return value.value;
}

test('compiles one deterministic host-bound metadata-only task context', () => {
  const first = ok(compileTaskContext(input()));
  const second = ok(compileTaskContext(input({ records: [...input().records].reverse() })));

  assert.equal(first.contractVersion, TASK_CONTEXT_COMPILER_CONTRACT);
  assert.equal(first.compilerVersion, TASK_CONTEXT_COMPILER_VERSION);
  assert.equal(first.rendererVersion, TASK_CONTEXT_RENDERER_VERSION);
  assert.equal(first.projectId, 'nous.main');
  assert.equal(first.purpose, 'task');
  assert.equal(first.taskId, 'task-479');
  assert.equal(first.capsuleId, 'capsule-task-479');
  assert.equal(first.capsuleGeneration, 7);
  assert.equal(first.dependencyDigest, HEX_B);
  assert.equal(first.sourceStateDigest, `sha256:${HEX_C}`);
  assert.equal(first.capsuleDigest, second.capsuleDigest);
  assert.deepEqual(first.records, second.records);
  assert.match(first.capsuleDigest, /^[a-f0-9]{64}$/);
  assert.equal(first.selectedCount, first.records.length);
  assert.equal(first.bytes <= first.limits.maxBytes, true);
  assert.equal(first.chars <= first.limits.maxChars, true);
  assert.equal(first.tokenCeiling, first.bytes);
  assert.deepEqual(first.limits, {
    maxBytes: TASK_DEFAULT_MAX_BYTES,
    maxChars: TASK_DEFAULT_MAX_CHARS,
  });
});

test('capsule digest binds every host and source identity', () => {
  const base = ok(compileTaskContext(input())).capsuleDigest;
  const variants = [
    input({
      taskId: 'task-480',
      records: input().records.map((item) => item.inclusionReasons.includes('active_task')
        ? { ...item, recordId: 'task-480' }
        : item),
    }),
    input({ capsuleId: 'capsule-task-480' }),
    input({ capsuleGeneration: 8 }),
    input({ dependencyDigest: '2'.repeat(64) }),
    input({ sourceStateDigest: `sha256:${'3'.repeat(64)}` }),
    input({ limits: { maxBytes: 120_000, maxChars: 120_000 } }),
    input({ records: [...input().records, record({ recordId: 'evidence.current', digest: '4'.repeat(64), priority: 'P3', authorityClass: 'evidence_metadata', inclusionReasons: ['evidence_freshness'] })] }),
  ];
  for (const variant of variants) {
    assert.notEqual(ok(compileTaskContext(variant)).capsuleDigest, base);
  }
});

test('deduplicates exact identities and merges reasons deterministically', () => {
  const duplicate = record({
    recordId: 'decision.security',
    digest: 'e'.repeat(64),
    priority: 'P2',
    authorityClass: 'decision',
    inclusionReasons: ['governing_decision'],
  });
  const compiled = ok(compileTaskContext(input({ records: [...input().records, duplicate] })));
  assert.equal(compiled.consideredCount, 8);
  assert.equal(compiled.uniqueCount, 7);
  const decision = compiled.records.find((item) => item.recordId === 'decision.security');
  assert.equal(decision?.priority, 'P1');
  assert.deepEqual(decision?.inclusionReasons, ['safety_policy', 'governing_decision']);
});

test('requires the complete active task, acceptance, scope, and stop-condition P0 floor', () => {
  const required = ['active_task', 'acceptance_criterion', 'scope_bound', 'stop_condition'] as const;
  for (const missing of required) {
    const result = compileTaskContext(input({
      records: input().records.filter((item) => !item.inclusionReasons.includes(missing)),
    }));
    assert.equal(result.ok, false, missing);
    if (!result.ok) assert.equal(result.code, 'context_incomplete');
  }
});

test('active task identity is the top-level taskId and each P0 role has a lifecycle witness', () => {
  const mismatched = compileTaskContext(input({
    records: input().records.map((item) => item.inclusionReasons.includes('active_task')
      ? { ...item, recordId: 'task-other' }
      : item),
  }));
  assert.equal(mismatched.ok, false);

  const laundered = compileTaskContext(input({
    records: [
      record({
        recordId: 'task-479',
        authorityClass: 'descriptive_knowledge',
        inclusionReasons: ['active_task', 'acceptance_criterion', 'scope_bound', 'stop_condition'],
      }),
    ],
  }));
  assert.equal(laundered.ok, false);

  const combined = compileTaskContext(input({
    records: [
      record({
        recordId: 'task-479',
        inclusionReasons: ['active_task', 'acceptance_criterion', 'scope_bound', 'stop_condition'],
      }),
    ],
  }));
  assert.equal(combined.ok, false);
});

test('mandatory P0-P2 stale, unavailable, or conflicted input fails closed', () => {
  for (const state of ['stale', 'unavailable', 'conflicted'] as const) {
    const result = compileTaskContext(input({
      records: input().records.map((item, index) => index === 2 ? { ...item, state } : item),
    }));
    assert.deepEqual(result.ok && result.value.records, false);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, 'context_incomplete');
  }
});

test('optional tiers surrender whole P6 then P5 while mandatory records remain', () => {
  const mandatory = input().records.filter((item) => !['P5', 'P6'].includes(item.priority));
  const optional = [
    ...Array.from({ length: 8 }, (_, index) => record({
      recordId: `related.${index}`,
      digest: (index + 5).toString(16).padStart(64, '0'),
      priority: 'P6',
      authorityClass: 'descriptive_knowledge',
      inclusionReasons: ['related_context'],
    })),
    ...Array.from({ length: 20 }, (_, index) => record({
      recordId: `graphify.${index}`,
      digest: (index + 20).toString(16).padStart(64, '0'),
      priority: 'P5',
      authorityClass: 'graphify_hint',
      inclusionReasons: ['structural_hint'],
      maySupportPass: false,
    })),
  ];
  const floor = ok(compileTaskContext(input({ records: mandatory })));
  const result = ok(compileTaskContext(input({
    records: [...mandatory, ...optional],
    limits: { maxBytes: 4_096, maxChars: 4_096 },
  })));
  assert.deepEqual(result.droppedOptionalPriorities, ['P6', 'P5']);
  assert.equal(result.droppedOptionalCount, 28);
  assert.deepEqual(result.records.map((item) => item.recordId), floor.records.map((item) => item.recordId));
});

test('mandatory overflow returns no executable body', () => {
  const result = compileTaskContext(input({
    limits: { maxBytes: 4_096, maxChars: 4_096 },
    records: [
      ...input().records.filter((item) => ['P0', 'P1', 'P2'].includes(item.priority)),
      ...Array.from({ length: 30 }, (_, index) => record({
        recordId: `mandatory.${index}`,
        digest: index.toString(16).padStart(64, '0'),
        priority: 'P2',
        authorityClass: 'normative_knowledge',
        inclusionReasons: ['exact_knowledge'],
      })),
    ],
  }));
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.code, 'context_overflow');
    assert.equal('value' in result, false);
  }
});

test('Graphify hints are optional, structural, and never PASS support', () => {
  for (const invalid of [
    record({ priority: 'P0', authorityClass: 'graphify_hint', inclusionReasons: ['structural_hint'], maySupportPass: false }),
    record({ priority: 'P5', authorityClass: 'graphify_hint', inclusionReasons: ['structural_hint'], maySupportPass: true }),
    record({ priority: 'P5', authorityClass: 'graphify_hint', inclusionReasons: ['structural_hint'] }),
  ]) {
    const result = compileTaskContext(input({ records: [invalid, ...input().records.slice(1)] }));
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, 'context_incomplete');
  }
});

test('unknown, raw, cross-project, and out-of-range inputs refuse without echoing values', () => {
  const cases = [
    input({ prompt: 'never durable' }),
    input({ capsuleGeneration: 2_147_483_648 }),
    input({ records: [record({ projectId: 'other.project' }), ...input().records.slice(1)] }),
    input({ dependencyDigest: 'NOT-A-DIGEST' }),
    input({ limits: { maxBytes: 1, maxChars: 1 } }),
  ];
  for (const candidate of cases) {
    const result = compileTaskContext(candidate);
    assert.equal(result.ok, false);
    if (!result.ok) {
      const serialized = JSON.stringify(result);
      assert.doesNotMatch(serialized, /never durable|other\.project|NOT-A-DIGEST/);
    }
  }
});

test('frozen vocabularies cannot be mutated by another same-process consumer', () => {
  for (const vocabulary of [
    TASK_PRIORITIES,
    TASK_OPTIONAL_DROP_ORDER,
    TASK_AUTHORITY_CLASSES,
    TASK_INCLUSION_REASONS,
    TASK_RECORD_KEYS,
    TASK_STATES,
  ]) {
    assert.equal(Object.isFrozen(vocabulary), true);
    assert.throws(() => (vocabulary as unknown as unknown[]).push('forged'));
  }
});

test('dropped optional degradation remains visible as bounded counts', () => {
  const optional = Array.from({ length: 20 }, (_, index) => record({
    recordId: `evidence.stale.${index}`,
    digest: (index + 40).toString(16).padStart(64, '0'),
    priority: 'P3',
    authorityClass: 'evidence_metadata',
    inclusionReasons: ['evidence_freshness'],
    state: 'stale',
  }));
  const compiled = ok(compileTaskContext(input({
    records: [...input().records, ...optional],
    limits: { maxBytes: 4_096, maxChars: 4_096 },
  })));
  assert.equal(compiled.droppedStaleCount, 20);
  assert.equal(compiled.droppedUnavailableCount, 0);
  assert.equal(compiled.droppedConflictedCount, 0);
});

test('compiler module remains pure and exports no caller, cache, resolver, or builder', async () => {
  const mod = await import('../task-context-compiler.js');
  for (const name of ['buildTaskCapsule', 'resolveTaskContext', 'cacheTaskContext', 'dispatchTaskContext']) {
    assert.equal((mod as Record<string, unknown>)[name], undefined);
  }
});
