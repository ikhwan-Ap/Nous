import assert from 'node:assert/strict';
import test from 'node:test';
import {
  composeMandatoryTaskProjection,
  isMandatoryContextTaskEnabled,
  MANDATORY_TASK_PROJECTION_CONTRACT,
  MANDATORY_TASK_PROJECTION_FLAG,
} from '../mandatory-task-projection.js';

import { createCompiledContextCache, type CompiledContextL2Entry } from '../compiled-context-cache.js';
import { compiledContextCacheIdentity } from '../compiled-context-cache.js';
import { compiledContextOutputDigest } from '../compiled-context-cache-store.js';

const PROJECT_ID = 'nous.main';
const TASK_ID = 'task-481';
const SOURCE_STATE_DIGEST = `sha256:${'a'.repeat(64)}`;
const DEPENDENCY_DIGEST = 'b'.repeat(64);
const WATERMARK = '9007199254740993';
const KNOWLEDGE_PROJECT_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const OTHER_KNOWLEDGE_PROJECT_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const KNOWLEDGE_ID = `know_${'9'.repeat(32)}`;

function knowledgeOverview(overrides: Record<string, unknown> = {}) {
  return {
    contractVersion: 'knowledge_overview/v2',
    projectId: KNOWLEDGE_PROJECT_ID,
    items: [{
      projectId: KNOWLEDGE_PROJECT_ID,
      knowledgeId: KNOWLEDGE_ID,
      contextId: 'ctx.core',
      knowledgeKind: 'constraint',
      normalizedLocalKey: 'bounded_worktrees',
      outcome: 'answered',
      versionNo: 3,
      tier: 'A',
      reviewerClearance: 'user',
      durableAuthority: true,
      statementDigest: '9'.repeat(64),
      sourceDigest: '8'.repeat(64),
      blocksAcceptance: false,
      authorityClass: 'descriptive_knowledge',
    }],
    degraded: [],
    attention: 'none',
    consideredCount: 1,
    authoritativeCount: 1,
    degradedCount: 0,
    truncated: false,
    truncationReason: null,
    ...overrides,
  };
}

function resolvedOverview(overrides: Record<string, unknown> = {}) {
  return {
    overview: knowledgeOverview(),
    knowledgeProjectId: KNOWLEDGE_PROJECT_ID,
    listingTruncated: false,
    ...overrides,
  };
}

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
    planId: 'plan-481',
    runId: 'run-481',
    bindingGeneration: 3,
    capsuleDigest: 'c'.repeat(64),
    taskId: TASK_ID,
    capsuleId: 'capsule-task-481',
    capsuleGeneration: 8,
    dependencyDigest: DEPENDENCY_DIGEST,
    databaseUrl: 'postgres://unused',
  };
}

function resolver(result: unknown, calls: unknown[] = []) {
  return async (identity: unknown, options: unknown) => {
    calls.push({ identity, options });
    return result as never;
  };
}

test('task composition resolves authority before L1/L2 and writes exact candidate-keyed payloads', async () => {
  const rows = new Map<string, CompiledContextL2Entry>();
  const cache = createCompiledContextCache({ l2: {
    async read(key) { const entry = rows.get(key); return entry
      ? { ok: true, status: 'hit', entry } : { ok: true, status: 'miss' }; },
    async write(key, payload, outputDigest, resolution) {
      rows.set(key, { ...compiledContextCacheIdentity(resolution), payload, outputDigest });
      return { ok: true, status: 'inserted' };
    },
  } });
  const calls: unknown[] = [];
  const deps = { cache, resolveSnapshot: resolver(snapshot(), calls) };
  const first = await composeMandatoryTaskProjection(input(), deps);
  assert.ok(first);
  assert.equal(rows.size, 1, 'production composer must write cache on miss');
  assert.deepEqual(await composeMandatoryTaskProjection(input(), deps), first);
  assert.equal(cache.stats().l1Hits, 1);
  cache.clearL1();
  assert.deepEqual(await composeMandatoryTaskProjection(input(), deps), first);
  assert.equal(cache.stats().l2Hits, 1);
  assert.equal(calls.length, 3, 'every hit still resolves fresh task authority');
  const refused = await composeMandatoryTaskProjection(input(), { cache, resolveSnapshot: resolver({ ok: false }) });
  assert.equal(refused, false, 'authority outage must not use warm cache');
  assert.equal(cache.stats().l1Hits, 1);
});

test('digest-valid but incomplete cached output is rejected before L1 and recompiled', async () => {
  const valid = await composeMandatoryTaskProjection(input(), { resolveSnapshot: resolver(snapshot()) });
  assert.ok(valid);
  const partial = { projectId: PROJECT_ID, taskId: TASK_ID, capsuleId: input().capsuleId,
    capsuleGeneration: input().capsuleGeneration, dependencyDigest: DEPENDENCY_DIGEST,
    sourceStateDigest: SOURCE_STATE_DIGEST };
  const cache = createCompiledContextCache({ l2: {
    async read() { return { ok: true, status: 'hit', entry: {
      ...partial, bindingGeneration: 3, purpose: 'task', scopeId: TASK_ID,
      compilerVersion: '1', rendererVersion: '1', limitsProfile: 'task/b100000/c100000',
      payload: JSON.stringify(partial), outputDigest: compiledContextOutputDigest(JSON.stringify(partial)),
    } }; },
    async write() { return { ok: false, error: 'unavailable' }; },
  } });
  const actual = await composeMandatoryTaskProjection(input(), { cache, resolveSnapshot: resolver(snapshot()) });
  assert.deepEqual(actual, valid);
  assert.equal(cache.stats().l2Hits, 0);
  assert.equal(cache.stats().corrupt, 1);
});

test('caller mutation during authority and cache awaits cannot relabel or rekey a compile', async () => {
  const request = input();
  const limits = { maxBytes: 100000, maxChars: 100000 };
  const cache = createCompiledContextCache({ l2: {
    async read() { limits.maxBytes = 4096; return { ok: true, status: 'miss' }; },
    async write(_key, payload, _digest, identity) {
      assert.equal(identity.limitsProfile, 'task/b100000/c100000');
      assert.equal(JSON.parse(payload).limits.maxBytes, 100000);
      return { ok: true, status: 'inserted' };
    },
  } });
  const actual = await composeMandatoryTaskProjection(request, { cache, limits,
    resolveSnapshot: async () => {
      request.capsuleId = 'swapped-capsule';
      request.dependencyDigest = 'e'.repeat(64);
      return snapshot() as never;
    },
  });
  assert.ok(actual);
  assert.equal(actual.compiled.capsuleId, input().capsuleId);
  assert.equal(actual.compiled.dependencyDigest, DEPENDENCY_DIGEST);
  assert.deepEqual(actual.compiled.limits, { maxBytes: 100000, maxChars: 100000 });
});

test('task consumption defaults on while explicit false and malformed values disable it', async () => {
  assert.equal(MANDATORY_TASK_PROJECTION_FLAG, 'NOUS_MANDATORY_CONTEXT_TASK_ENABLED');
  for (const enabled of [undefined, 'true', '1', 'yes', ' TRUE ']) {
    assert.equal(isMandatoryContextTaskEnabled(enabled), true);
  }
  for (const disabled of ['', 'false', '0', 'on', 'enabled']) {
    assert.equal(isMandatoryContextTaskEnabled(disabled), false);
  }

  const calls: unknown[] = [];
  const result = await composeMandatoryTaskProjection(input(), {
    env: { NOUS_MANDATORY_CONTEXT_TASK_ENABLED: 'false' },
    resolveSnapshot: resolver(snapshot(), calls),
  });
  assert.equal(result, null);
  assert.deepEqual(calls, []);
});

test('task resolution receives exact plan, run, binding and capsule identity', async () => {
  const calls: unknown[] = [];
  const projected = await composeMandatoryTaskProjection(input(), {
    resolveSnapshot: resolver(snapshot(), calls),
  });
  assert.ok(projected);
  assert.deepEqual(calls, [{ identity: {
    projectId: PROJECT_ID, planId: 'plan-481', runId: 'run-481', generation: 3,
    taskId: TASK_ID, capsuleId: 'capsule-task-481', capsuleDigest: 'c'.repeat(64),
    capsuleGeneration: 8, dependencyDigest: DEPENDENCY_DIGEST,
  }, options: { databaseUrl: 'postgres://unused' } }]);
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

test('enabled task composition adds resolved K4 exact knowledge as mandatory P2', async () => {
  const overviewCalls: unknown[] = [];
  const result = await composeMandatoryTaskProjection(input(), {
    env: { NOUS_MANDATORY_CONTEXT_TASK_ENABLED: 'true' },
    resolveSnapshot: resolver(snapshot()),
    resolveKnowledgeOverview: async (request) => {
      overviewCalls.push(request);
      return resolvedOverview() as never;
    },
    registeredProjectSlug: 'nous',
  });
  if (!result) throw new Error('expected compiled task projection');

  assert.deepEqual(overviewCalls, [{
    databaseUrl: 'postgres://unused',
    lifecycleProjectId: PROJECT_ID,
    registeredProjectSlug: 'nous',
  }]);
  assert.deepEqual(
    result.compiled.records.map((record) => [record.recordId, record.priority, record.authorityClass, record.state]),
    [
      ['task-481', 'P0', 'lifecycle_state', 'current'],
      ['task-481.acceptance', 'P0', 'lifecycle_state', 'current'],
      ['task-481.scope', 'P0', 'lifecycle_state', 'current'],
      ['task-481.stop', 'P0', 'lifecycle_state', 'current'],
      [KNOWLEDGE_ID, 'P2', 'descriptive_knowledge', 'current'],
    ],
  );
  assert.doesNotMatch(JSON.stringify(result), new RegExp(KNOWLEDGE_PROJECT_ID, 'i'));
});

test('task-off skips the K4 resolver and an absent overview preserves P0-only bytes', async () => {
  const overviewCalls: unknown[] = [];
  const disabled = await composeMandatoryTaskProjection(input(), {
    env: { NOUS_MANDATORY_CONTEXT_TASK_ENABLED: 'false' },
    resolveSnapshot: resolver(snapshot()),
    resolveKnowledgeOverview: async (request) => { overviewCalls.push(request); return resolvedOverview() as never; },
    registeredProjectSlug: 'nous',
  });
  assert.equal(disabled, null);
  assert.equal(overviewCalls.length, 0);

  const baseline = await composeMandatoryTaskProjection(input(), {
    env: { NOUS_MANDATORY_CONTEXT_TASK_ENABLED: 'true' },
    resolveSnapshot: resolver(snapshot()),
  });
  const absent = await composeMandatoryTaskProjection(input(), {
    env: { NOUS_MANDATORY_CONTEXT_TASK_ENABLED: 'true' },
    resolveSnapshot: resolver(snapshot()),
    resolveKnowledgeOverview: async (request) => { overviewCalls.push(request); return null; },
    registeredProjectSlug: 'nous',
  });
  assert.deepEqual(absent, baseline);
  assert.equal(overviewCalls.length, 1);
});

test('an optional K4 resolver failure degrades to the P0-only task context', async () => {
  const baseline = await composeMandatoryTaskProjection(input(), {
    env: { NOUS_MANDATORY_CONTEXT_TASK_ENABLED: 'true' },
    resolveSnapshot: resolver(snapshot()),
  });
  const failed = await composeMandatoryTaskProjection(input(), {
    env: { NOUS_MANDATORY_CONTEXT_TASK_ENABLED: 'true' },
    resolveSnapshot: resolver(snapshot()),
    resolveKnowledgeOverview: async () => { throw new Error('knowledge unavailable'); },
    registeredProjectSlug: 'nous',
  });
  assert.deepEqual(failed, baseline);
});

test('resolved K4 overview identity and body are snapshotted exactly once', async () => {
  const first = knowledgeOverview();
  let nestedProjectReads = 0;
  Object.defineProperty(first, 'projectId', {
    enumerable: true,
    configurable: true,
    get() {
      nestedProjectReads += 1;
      return KNOWLEDGE_PROJECT_ID;
    },
  });
  const secondId = `know_${'7'.repeat(32)}`;
  const second = knowledgeOverview({
    projectId: OTHER_KNOWLEDGE_PROJECT_ID,
    items: [{
      ...(first.items as Array<Record<string, unknown>>)[0],
      projectId: OTHER_KNOWLEDGE_PROJECT_ID,
      knowledgeId: secondId,
      statementDigest: '7'.repeat(64),
    }],
  });
  let overviewReads = 0;
  let identityReads = 0;
  const changing = {
    get knowledgeProjectId() {
      identityReads += 1;
      return KNOWLEDGE_PROJECT_ID;
    },
    get overview() {
      overviewReads += 1;
      return overviewReads === 1 ? first : second;
    },
    listingTruncated: false,
  };

  const projected = await composeMandatoryTaskProjection(input(), {
    env: { NOUS_MANDATORY_CONTEXT_TASK_ENABLED: 'true' },
    resolveSnapshot: resolver(snapshot()),
    resolveKnowledgeOverview: async () => changing as never,
    registeredProjectSlug: 'nous',
  });
  if (!projected) throw new Error('expected compiled task projection');
  assert.equal(identityReads, 1);
  assert.equal(overviewReads, 1);
  assert.equal(nestedProjectReads, 1);
  assert.ok(projected.compiled.records.some((record) => record.recordId === KNOWLEDGE_ID));
  assert.ok(!projected.compiled.records.some((record) => record.recordId === secondId));
});

test('malformed or mismatched resolved K4 overview fails the whole task projection', async () => {
  const cases = [
    resolvedOverview({ knowledgeProjectId: OTHER_KNOWLEDGE_PROJECT_ID }),
    resolvedOverview({ overview: knowledgeOverview({ projectId: OTHER_KNOWLEDGE_PROJECT_ID }) }),
    resolvedOverview({ overview: { contractVersion: 'knowledge_overview/v2' } }),
  ];
  for (const overview of cases) {
    const projected = await composeMandatoryTaskProjection(input(), {
      env: { NOUS_MANDATORY_CONTEXT_TASK_ENABLED: 'true' },
      resolveSnapshot: resolver(snapshot()),
      resolveKnowledgeOverview: async () => overview as never,
      registeredProjectSlug: 'nous',
    });
    assert.equal(projected, false);
  }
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
