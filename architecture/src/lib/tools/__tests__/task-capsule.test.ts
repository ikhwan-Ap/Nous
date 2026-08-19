import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import {
  buildTaskCapsule,
  validateTaskCapsuleResult,
  type TaskCapsuleBuildInput,
  type TaskCapsuleReferenceCandidate,
} from '../../context/task-capsule.js';

const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);

function reference(
  ref: string,
  overrides: Partial<TaskCapsuleReferenceCandidate> = {},
): TaskCapsuleReferenceCandidate {
  return {
    kind: 'memory',
    ref,
    projectId: 'nous',
    summary: `summary ${ref}`,
    trust: 'continuity',
    freshness: 'current',
    links: { taskIds: ['task-1'] },
    ...overrides,
  };
}

function input(
  overrides: Partial<TaskCapsuleBuildInput> = {},
): TaskCapsuleBuildInput {
  return {
    projectId: 'nous',
    planId: 'plan-1',
    planVersion: 'v1',
    runId: 'run-1',
    generation: 2,
    coordinatorLeaseEpoch: 3,
    taskId: 'task-1',
    role: 'implementer',
    objective: 'Implement the lifecycle worker safely',
    capsuleRevision: 1,
    dependsOn: ['task-0'],
    readScope: ['architecture/src/lib/lifecycle', 'architecture/src/lib/context'],
    writeScope: ['architecture/src/lib/context/task-capsule.ts'],
    acceptanceIds: ['accept-1'],
    stopConditions: ['needs_context', 'blocked'],
    activeAuthorityIds: ['DEC-001'],
    explicitEvidenceRefs: ['artifact://task-1/report'],
    references: [],
    graphHints: [{
      graphDigest: DIGEST_A,
      nodeId: 'node-1',
      path: 'architecture/src/lib/context/task-capsule.ts',
    }],
    fingerprints: [
      { kind: 'plan_version', ref: 'plan-1@v1', digest: DIGEST_A },
      { kind: 'files', ref: 'architecture/src/lib/context/task-capsule.ts', digest: DIGEST_B },
    ],
    ...overrides,
  };
}

function capsule(overrides: Partial<TaskCapsuleBuildInput> = {}) {
  const built = buildTaskCapsule(input(overrides));
  if (!built.ok) assert.fail(built.error);
  return built.capsule;
}

test('task capsule selects at most five active project-scoped references deterministically', () => {
  const candidates: TaskCapsuleReferenceCandidate[] = [
    reference('memory://lexical', {
      links: {},
      keywords: ['lifecycle', 'worker'],
    }),
    reference('memory://authority', { links: { authorityIds: ['DEC-001'] } }),
    reference('artifact://task-1/report', {
      kind: 'evidence',
      trust: 'evidence',
      links: {},
    }),
    reference('memory://path', {
      links: { sourcePaths: ['architecture/src/lib/context'] },
    }),
    reference('memory://plan', { links: { planIds: ['plan-1'] } }),
    reference('memory://task', { links: { taskIds: ['task-1'] } }),
    reference('memory://forgotten', { forgotten: true }),
    reference('memory://superseded', { superseded: true }),
    reference('memory://other-project', { projectId: 'other' }),
    reference('memory://unrelated', { links: {}, keywords: ['billing'] }),
  ];

  const first = capsule({ references: candidates });
  const second = capsule({ references: [...candidates].reverse() });

  assert.deepEqual(first.references.map((item) => item.ref), [
    'memory://task',
    'memory://plan',
    'memory://authority',
    'artifact://task-1/report',
    'memory://path',
  ]);
  assert.equal(first.references.length, 5);
  assert.deepEqual(second.references, first.references);
  assert.equal(second.digest, first.digest);
});

test('task capsule excludes raw candidate bodies and bounds summaries', () => {
  const unsafe = {
    ...reference('memory://safe-pointer'),
    summary: 's'.repeat(800),
    content: 'raw memory body',
    prompt: 'private prompt',
    transcript: 'private transcript',
    stdout: 'raw stdout',
    stderr: 'raw stderr',
  } as TaskCapsuleReferenceCandidate & Record<string, unknown>;
  const built = capsule({ references: [unsafe] });
  const serialized = JSON.stringify(built);

  assert.equal(built.references[0].summary.length, 500);
  for (const forbidden of [
    'raw memory body', 'private prompt', 'private transcript',
    'raw stdout', 'raw stderr',
  ]) assert.equal(serialized.includes(forbidden), false);
});

test('task capsule redacts secret values from selected summaries', () => {
  const built = capsule({
    references: [reference('memory://secret', {
      summary: 'used ghp_AbCdEf0123456789AbCdEf0123456789AbCd',
    })],
  });
  assert.equal(JSON.stringify(built).includes('ghp_'), false);
  assert.match(built.references[0].summary, /REDACTED/);
});

test('task capsule drops unbounded reference metadata', () => {
  const built = capsule({
    references: [
      reference('memory://oversized', { summary: 'safe', trust: 'x'.repeat(161) }),
      reference(`memory://${'x'.repeat(2_100)}`),
      reference('memory://valid'),
    ],
  });
  assert.deepEqual(built.references.map((item) => item.ref), ['memory://valid']);
});

test('task capsule digest changes with every frozen concurrency boundary', () => {
  const baseline = capsule();
  const changes: Array<Partial<TaskCapsuleBuildInput>> = [
    { generation: 4 },
    { coordinatorLeaseEpoch: 4 },
    { capsuleRevision: 2 },
    { writeScope: ['architecture/src/lib/context/other.ts'] },
    { fingerprints: [{ kind: 'plan_version', ref: 'plan-1@v1', digest: DIGEST_B }] },
    { references: [reference('memory://task')] },
  ];
  for (const change of changes) {
    assert.notEqual(capsule(change).digest, baseline.digest);
  }
});

test('task capsule canonical digest survives object key reordering', () => {
  const frozen = capsule({ references: [reference('memory://task')] });
  const reordered = Object.fromEntries(
    Object.entries(frozen).reverse(),
  ) as typeof frozen;
  assert.deepEqual(validateTaskCapsuleResult(reordered, {
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    changedPaths: [],
    fingerprints: frozen.fingerprints,
  }, {
    projectId: frozen.projectId,
    planId: frozen.planId,
    planVersion: frozen.planVersion,
    runId: frozen.runId,
    generation: frozen.generation,
    coordinatorLeaseEpoch: frozen.coordinatorLeaseEpoch,
    taskId: frozen.taskId,
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    fingerprints: frozen.fingerprints,
  }), { status: 'accepted' });
});

test('task capsule sorting is stable for byte-distinct composite keys', () => {
  const fingerprints = [
    { kind: 'a', ref: 'bc', digest: DIGEST_A },
    { kind: 'ab', ref: 'c', digest: DIGEST_B },
  ];
  const first = capsule({ fingerprints });
  const second = capsule({ fingerprints: [...fingerprints].reverse() });
  assert.deepEqual(second.fingerprints, first.fingerprints);
  assert.equal(second.digest, first.digest);
});

test('task capsule rejects unbounded or control-bearing fingerprint refs', () => {
  assert.deepEqual(buildTaskCapsule(input({
    fingerprints: [{ kind: 'files', ref: 'x'.repeat(2_049), digest: DIGEST_A }],
  })), { ok: false, error: 'invalid_fingerprints' });
  assert.deepEqual(buildTaskCapsule(input({
    fingerprints: [{ kind: 'files', ref: 'path\nraw output', digest: DIGEST_A }],
  })), { ok: false, error: 'invalid_fingerprints' });
});

test('task capsule rejects drive-relative and ambiguous repository paths', () => {
  for (const path of [
    'C:outside.ts',
    'architecture/./outside.ts',
    '././outside.ts',
    'architecture/src/raw\nstdout',
    `architecture/${'x'.repeat(2_049)}`,
    'architecture\\src\\outside.ts',
  ]) {
    assert.deepEqual(buildTaskCapsule(input({
      readScope: [path],
      writeScope: [path],
    })), { ok: false, error: 'invalid_read_scope' });
  }
});

test('task capsule orders same-ref references by kind deterministically', () => {
  const memory = reference('shared://ref');
  const evidence = reference('shared://ref', { kind: 'evidence', trust: 'evidence' });
  const first = capsule({ references: [memory, evidence] });
  const second = capsule({ references: [evidence, memory] });
  assert.deepEqual(second.references, first.references);
  assert.equal(second.digest, first.digest);
});

test('task capsule rejects conflicting duplicate reference candidates deterministically', () => {
  const first = reference('memory://duplicate', { summary: 'first' });
  const second = reference('memory://duplicate', { summary: 'second' });
  for (const references of [[first, second], [second, first]]) {
    assert.deepEqual(buildTaskCapsule(input({ references })), {
      ok: false,
      error: 'invalid_reference_candidates',
    });
  }
});

test('task capsule rejects NUL-colliding duplicate identities', () => {
  const first = reference('memory://duplicate', {
    summary: 'S', trust: 't\0u', freshness: 'f',
  });
  const second = reference('memory://duplicate', {
    summary: 'S\0t', trust: 'u', freshness: 'f',
  });
  for (const references of [[first, second], [second, first]]) {
    assert.deepEqual(buildTaskCapsule(input({ references })), {
      ok: false,
      error: 'invalid_reference_candidates',
    });
  }
});

test('task capsule excludes secrets outside summaries', () => {
  const built = capsule({
    references: [reference('memory://ghp_AbCdEf0123456789AbCdEf0123456789AbCd', {
      trust: 'AKIAIOSFODNN7EXAMPLE',
      freshness: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature',
    })],
  });
  const serialized = JSON.stringify(built);
  assert.equal(serialized.includes('ghp_'), false);
  assert.equal(serialized.includes('AKIA'), false);
  assert.equal(serialized.includes('eyJhbGci'), false);
});

test('task capsule fails closed on malformed explicit evidence references', () => {
  for (const explicitEvidenceRefs of [5, true, {}, 'artifact://task-1/report-EXTRA']) {
    assert.doesNotThrow(() => buildTaskCapsule(input({
      explicitEvidenceRefs: explicitEvidenceRefs as unknown as string[],
      references: [reference('artifact://task-1/report', { kind: 'evidence', links: {} })],
    })));
    assert.deepEqual(buildTaskCapsule(input({
      explicitEvidenceRefs: explicitEvidenceRefs as unknown as string[],
      references: [reference('artifact://task-1/report', { kind: 'evidence', links: {} })],
    })), { ok: false, error: 'invalid_explicit_evidence_refs' });
  }
});

test('task capsule accepts explicit memory and evidence reference vocabularies', () => {
  const built = capsule({
    explicitEvidenceRefs: ['memory://lexical', 'evidence://task-1/report'],
    references: [
      reference('memory://lexical', { links: {} }),
      reference('evidence://task-1/report', {
        kind: 'evidence', trust: 'evidence', links: {},
      }),
    ],
  });
  assert.deepEqual(built.references.map((item) => item.ref), [
    'evidence://task-1/report',
    'memory://lexical',
  ]);
});

test('task capsule skips inactive foreign candidates before strict field validation', () => {
  const built = capsule({
    references: [
      reference('memory://valid'),
      reference('memory://foreign', {
        projectId: 'other-project',
        summary: 'foreign\nmultiline',
      }),
      reference('memory://forgotten', {
        forgotten: true,
        trust: 'invalid\ntrust',
      }),
      reference('memory://superseded', {
        superseded: true,
        freshness: 'invalid\nfreshness',
      }),
    ],
  });
  assert.deepEqual(built.references.map((item) => item.ref), ['memory://valid']);
});

test('task capsule excludes references with unbounded nested selection metadata', () => {
  const built = capsule({
    references: [
      reference('memory://unbounded-links', {
        links: { taskIds: Array.from({ length: 101 }, () => 'task-1') },
      }),
      reference('memory://unbounded-keywords', {
        links: {},
        keywords: Array.from({ length: 101 }, () => 'lifecycle'),
      }),
      reference('memory://valid'),
    ],
  });
  assert.deepEqual(built.references.map((item) => item.ref), ['memory://valid']);
});

test('task capsule rejects invalid identity and write scope outside read scope', () => {
  assert.deepEqual(buildTaskCapsule(input({ taskId: '../task' })), {
    ok: false,
    error: 'invalid_task_id',
  });
  assert.deepEqual(buildTaskCapsule(input({ capsuleRevision: 0 })), {
    ok: false,
    error: 'invalid_capsule_revision',
  });
  assert.deepEqual(buildTaskCapsule(input({
    writeScope: ['architecture/src/mcp/server.ts'],
  })), {
    ok: false,
    error: 'write_scope_outside_read_scope:architecture/src/mcp/server.ts',
  });
  assert.deepEqual(buildTaskCapsule(input({
    readScope: ['../outside'],
    writeScope: [],
  })), {
    ok: false,
    error: 'invalid_read_scope',
  });
});

test('task result accepts only current identity, scope, and fingerprints', () => {
  const frozen = capsule();
  assert.deepEqual(validateTaskCapsuleResult(frozen, {
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    changedPaths: ['architecture/src/lib/context/task-capsule.ts'],
    fingerprints: frozen.fingerprints,
  }, {
    projectId: frozen.projectId,
    planId: frozen.planId,
    planVersion: frozen.planVersion,
    runId: frozen.runId,
    generation: frozen.generation,
    coordinatorLeaseEpoch: frozen.coordinatorLeaseEpoch,
    taskId: frozen.taskId,
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    fingerprints: frozen.fingerprints,
  }), { status: 'accepted' });
});

test('task result returns needs_context without widening scope', () => {
  const frozen = capsule();
  assert.deepEqual(validateTaskCapsuleResult(frozen, {
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    changedPaths: [],
    fingerprints: frozen.fingerprints,
    requestedContext: ['DEC-999', 'architecture/src/lib/events'],
  }, {
    projectId: frozen.projectId,
    planId: frozen.planId,
    planVersion: frozen.planVersion,
    runId: frozen.runId,
    generation: frozen.generation,
    coordinatorLeaseEpoch: frozen.coordinatorLeaseEpoch,
    taskId: frozen.taskId,
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    fingerprints: frozen.fingerprints,
  }), {
    status: 'needs_context',
    requestedContext: ['DEC-999', 'architecture/src/lib/events'],
  });
});

test('task result drops secret-shaped needs_context references', () => {
  const frozen = capsule();
  const verdict = validateTaskCapsuleResult(frozen, {
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    changedPaths: [],
    fingerprints: frozen.fingerprints,
    requestedContext: [
      'DEC-999',
      'ghp_AbCdEf0123456789AbCdEf0123456789AbCd',
      'AKIAIOSFODNN7EXAMPLE',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature',
    ],
  }, {
    projectId: frozen.projectId,
    planId: frozen.planId,
    planVersion: frozen.planVersion,
    runId: frozen.runId,
    generation: frozen.generation,
    coordinatorLeaseEpoch: frozen.coordinatorLeaseEpoch,
    taskId: frozen.taskId,
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    fingerprints: frozen.fingerprints,
  });
  assert.deepEqual(verdict, {
    status: 'needs_context',
    requestedContext: ['DEC-999'],
  });
});

test('task result fails closed on malformed requestedContext without throwing', () => {
  const frozen = capsule();
  const active = {
    projectId: frozen.projectId,
    planId: frozen.planId,
    planVersion: frozen.planVersion,
    runId: frozen.runId,
    generation: frozen.generation,
    coordinatorLeaseEpoch: frozen.coordinatorLeaseEpoch,
    taskId: frozen.taskId,
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    fingerprints: frozen.fingerprints,
  };
  assert.doesNotThrow(() => validateTaskCapsuleResult(frozen, {
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    changedPaths: [],
    fingerprints: frozen.fingerprints,
    requestedContext: 'DEC-999' as unknown as string[],
  }, active));
  assert.deepEqual(validateTaskCapsuleResult(frozen, {
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    changedPaths: [],
    fingerprints: frozen.fingerprints,
    requestedContext: 'DEC-999' as unknown as string[],
  }, active), { status: 'stale_result', reason: 'invalid_requested_context' });
});

test('task result fails closed on deeply nested or cyclic capsule data', () => {
  const frozen = capsule();
  const active = {
    projectId: frozen.projectId,
    planId: frozen.planId,
    planVersion: frozen.planVersion,
    runId: frozen.runId,
    generation: frozen.generation,
    coordinatorLeaseEpoch: frozen.coordinatorLeaseEpoch,
    taskId: frozen.taskId,
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    fingerprints: frozen.fingerprints,
  };
  const submission = {
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    changedPaths: [],
    fingerprints: frozen.fingerprints,
  };
  let nested: unknown = 'leaf';
  for (let depth = 0; depth < 5_000; depth += 1) nested = [nested];
  const deep = { ...frozen, extra: nested } as typeof frozen;
  const cyclic = { ...frozen } as typeof frozen & { self?: unknown };
  cyclic.self = cyclic;

  assert.doesNotThrow(() => validateTaskCapsuleResult(deep, submission, active));
  assert.deepEqual(validateTaskCapsuleResult(deep, submission, active), {
    status: 'stale_result', reason: 'invalid_capsule_shape',
  });
  assert.doesNotThrow(() => validateTaskCapsuleResult(cyclic, submission, active));
  assert.deepEqual(validateTaskCapsuleResult(cyclic, submission, active), {
    status: 'stale_result', reason: 'invalid_capsule_shape',
  });
});

test('task result bounds needs_context references and rejects raw text', () => {
  const frozen = capsule();
  const verdict = validateTaskCapsuleResult(frozen, {
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    changedPaths: [],
    fingerprints: frozen.fingerprints,
    requestedContext: [
      'DEC-999',
      'architecture/src/lib/events',
      'private prompt with spaces',
      'stdout:\nsecret',
      ...Array.from({ length: 120 }, (_, index) => `DEC-${index}`),
    ],
  }, {
    projectId: frozen.projectId,
    planId: frozen.planId,
    planVersion: frozen.planVersion,
    runId: frozen.runId,
    generation: frozen.generation,
    coordinatorLeaseEpoch: frozen.coordinatorLeaseEpoch,
    taskId: frozen.taskId,
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    fingerprints: frozen.fingerprints,
  });
  assert.equal(verdict.status, 'needs_context');
  if (verdict.status !== 'needs_context') return;
  assert.equal(verdict.requestedContext.length, 100);
  assert.equal(verdict.requestedContext.includes('private prompt with spaces'), false);
  assert.equal(verdict.requestedContext.some((item) => item.includes('\n')), false);
});

test('task result rejects stale identity or dependency before mutation', () => {
  const frozen = capsule();
  const submission = {
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    changedPaths: [],
    fingerprints: frozen.fingerprints,
  };
  const active = {
    projectId: frozen.projectId,
    planId: frozen.planId,
    planVersion: frozen.planVersion,
    runId: frozen.runId,
    generation: frozen.generation,
    coordinatorLeaseEpoch: frozen.coordinatorLeaseEpoch,
    taskId: frozen.taskId,
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    fingerprints: frozen.fingerprints,
  };

  assert.deepEqual(validateTaskCapsuleResult(frozen, submission, {
    ...active,
    generation: active.generation + 1,
  }), { status: 'stale_result', reason: 'generation_mismatch' });
  assert.deepEqual(validateTaskCapsuleResult(frozen, submission, {
    ...active,
    coordinatorLeaseEpoch: active.coordinatorLeaseEpoch + 1,
  }), { status: 'stale_result', reason: 'coordinator_lease_epoch_mismatch' });
  assert.deepEqual(validateTaskCapsuleResult(frozen, submission, {
    ...active,
    fingerprints: [{ kind: 'files', ref: frozen.fingerprints[1].ref, digest: DIGEST_A }],
  }), { status: 'stale_result', reason: 'fingerprint_mismatch' });
});

test('task result rejects tampered capsule fields even when digest text is unchanged', () => {
  const frozen = capsule();
  const tampered = {
    ...frozen,
    writeScope: ['architecture/src/mcp-server.ts'],
  };
  assert.deepEqual(validateTaskCapsuleResult(tampered, {
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    changedPaths: ['architecture/src/mcp-server.ts'],
    fingerprints: frozen.fingerprints,
  }, {
    projectId: frozen.projectId,
    planId: frozen.planId,
    planVersion: frozen.planVersion,
    runId: frozen.runId,
    generation: frozen.generation,
    coordinatorLeaseEpoch: frozen.coordinatorLeaseEpoch,
    taskId: frozen.taskId,
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    fingerprints: frozen.fingerprints,
  }), { status: 'stale_result', reason: 'capsule_digest_mismatch' });
});

test('task result rejects changed paths outside declared write scope', () => {
  const frozen = capsule();
  assert.deepEqual(validateTaskCapsuleResult(frozen, {
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    changedPaths: ['architecture/src/mcp-server.ts'],
    fingerprints: frozen.fingerprints,
  }, {
    projectId: frozen.projectId,
    planId: frozen.planId,
    planVersion: frozen.planVersion,
    runId: frozen.runId,
    generation: frozen.generation,
    coordinatorLeaseEpoch: frozen.coordinatorLeaseEpoch,
    taskId: frozen.taskId,
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    fingerprints: frozen.fingerprints,
  }), {
    status: 'out_of_scope',
    paths: ['architecture/src/mcp-server.ts'],
  });
});

// Correction #6: stale profile digest validation
test('task result detects stale profile digest mismatch between capsule and authority', () => {
  const currentDigest = createHash('sha256').update('current').digest('hex');
  const staleDigest = createHash('sha256').update('stale').digest('hex');

  // Build capsule with a projectProfile containing a known digest
  const withProfile = capsule({
    projectProfile: {
      detectorVersion: '1.0.0',
      languages: [],
      frameworks: [],
      markers: [],
      excludes: [],
      excludeRationaleCodes: [],
      profileDigest: staleDigest,
    },
  });

  // Authority carries different (current) profile digest
  const active = {
    projectId: withProfile.projectId,
    planId: withProfile.planId,
    planVersion: withProfile.planVersion,
    runId: withProfile.runId,
    generation: withProfile.generation,
    coordinatorLeaseEpoch: withProfile.coordinatorLeaseEpoch,
    taskId: withProfile.taskId,
    capsuleRevision: withProfile.capsuleRevision,
    capsuleDigest: withProfile.digest,
    fingerprints: withProfile.fingerprints,
    profileDigest: currentDigest,
  };

  const result = validateTaskCapsuleResult(withProfile, {
    capsuleRevision: withProfile.capsuleRevision,
    capsuleDigest: withProfile.digest,
    changedPaths: [],
    fingerprints: withProfile.fingerprints,
  }, active);
  // Must reject — capsule projectProfile digest differs from authority
  assert.equal(result.status, 'stale_result');
});

test('task result rejects result with stale profile digest', () => {
  const frozen = capsule();
  const currentDigest = createHash('sha256').update('current').digest('hex');
  const staleDigest = createHash('sha256').update('stale').digest('hex');
  const active = {
    projectId: frozen.projectId,
    planId: frozen.planId,
    planVersion: frozen.planVersion,
    runId: frozen.runId,
    generation: frozen.generation,
    coordinatorLeaseEpoch: frozen.coordinatorLeaseEpoch,
    taskId: frozen.taskId,
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    fingerprints: frozen.fingerprints,
    profileDigest: currentDigest,
  };
  const result = validateTaskCapsuleResult(frozen, {
    capsuleRevision: frozen.capsuleRevision,
    capsuleDigest: frozen.digest,
    changedPaths: [],
    fingerprints: frozen.fingerprints,
    profileDigest: staleDigest,
  }, active);
  assert.equal(result.status, 'stale_result');
  if (result.status === 'stale_result') {
    assert.equal(result.reason, 'stale_result_profile_digest');
  }
});

test('capsule projectProfile included in digest when present', () => {
  const without = capsule();
  const profileDigest = createHash('sha256').update('profile-digest').digest('hex');
  const withProfile = capsule({
    projectProfile: {
      detectorVersion: '1.0.0',
      languages: ['typescript'],
      frameworks: ['react'],
      markers: ['package.json'],
      excludes: [{ pattern: 'node_modules', rationale: 'npm packages' }],
      excludeRationaleCodes: ['PKG_MGR'],
      profileDigest,
    },
  });
  assert.ok('projectProfile' in withProfile);
  assert.notEqual(withProfile.digest, without.digest, 'projectProfile must change capsule digest');
});
