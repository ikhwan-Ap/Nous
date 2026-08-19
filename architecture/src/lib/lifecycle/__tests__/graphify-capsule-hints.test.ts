import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GRAPHIFY_CAPSULE_HINT_MAX,
  assembleTaskCapsuleWithGraphHints,
  buildGraphifyCapsuleHints,
} from '../graphify-capsule-hints.js';
import { buildTaskCapsule } from '../../context/task-capsule.js';
import { runLifecycleWorkerOnce, type LifecycleWorkerDeps } from '../../../cli/lifecycle-worker.js';

const PUB = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

function annotation(overrides: Record<string, unknown> = {}) {
  return {
    graph_digest: PUB,
    node_id: 'architecture_src_lib_a',
    tag_type: 'task_link',
    authority_ref: 'task-1',
    authority_kind: 'task',
    status: 'active',
    metadata: { secretToken: 'sk-live-abcdef0123456789' },
    source_file: 'architecture/src/lib/a.ts',
    ...overrides,
  };
}

function client(rows: Array<Record<string, unknown>>, digest: string | null = PUB) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return {
    calls,
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      // One publication-consistent snapshot: build state LEFT JOIN annotations.
      if (sql.includes('FROM graphify_build_state')) {
        if (!digest) return { rows: [{ last_published_digest: null, node_id: null }] };
        return { rows: rows.map((row) => ({ last_published_digest: digest, ...row })) };
      }
      throw new Error(`unexpected: ${sql.slice(0, 60)}`);
    },
  };
}

const scope = {
  lifecycleProjectId: 'life-1',
  authorityIds: ['task-1'],
  readScope: ['architecture/src/lib'],
};

test('G4 returns deduped active hints on the published digest plus a graphify fingerprint', async () => {
  const db = client([annotation(), annotation(), annotation({ node_id: 'architecture_src_lib_b', source_file: 'architecture/src/lib/b.ts', authority_ref: 'task-1' })]);
  const result = await buildGraphifyCapsuleHints({ client: db, ...scope });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.graphHints, [
    { graphDigest: PUB, nodeId: 'architecture_src_lib_a', path: 'architecture/src/lib/a.ts' },
    { graphDigest: PUB, nodeId: 'architecture_src_lib_b', path: 'architecture/src/lib/b.ts' },
  ]);
  assert.deepEqual(result.fingerprint, { kind: 'graphify', ref: 'life-1', digest: PUB });
  assert.equal(JSON.stringify(result).includes('sk-live'), false);
  // The hints must be accepted verbatim by the real capsule validator.
  const built = buildTaskCapsule({
    projectId: 'nous', planId: 'plan-1', planVersion: 'v1', runId: 'run-1',
    generation: 1, coordinatorLeaseEpoch: 1, taskId: 'task-1', role: 'implementer',
    objective: 'consume graph hints', capsuleRevision: 1, dependsOn: [],
    readScope: ['architecture/src/lib'], writeScope: ['architecture/src/lib/a.ts'],
    acceptanceIds: ['accept-1'], stopConditions: ['blocked'], activeAuthorityIds: ['task-1'],
    references: [], graphHints: result.graphHints, fingerprints: [result.fingerprint],
  });
  assert.equal(built.ok, true);
});

test('G4 excludes stale, out-of-scope, unknown-authority, malformed, and over-cap annotations', async () => {
  const rows = [
    annotation({ status: 'stale_requires_revalidation', node_id: 'architecture_src_lib_stale', source_file: 'architecture/src/lib/stale.ts' }),
    annotation({ node_id: 'frontend_app', source_file: 'frontend/app.ts' }),
    annotation({ node_id: 'architecture_src_lib_unknown', source_file: 'architecture/src/lib/unknown.ts', authority_ref: 'task-999' }),
    annotation({ node_id: 'escape', source_file: '../escape.ts' }),
    annotation({ graph_digest: OTHER, node_id: 'architecture_src_lib_other', source_file: 'architecture/src/lib/other.ts' }),
  ];
  const strict = await buildGraphifyCapsuleHints({ client: client(rows), ...scope });
  assert.equal(strict.ok, true);
  if (!strict.ok) return;
  assert.deepEqual(strict.graphHints, []);

  const many = Array.from({ length: GRAPHIFY_CAPSULE_HINT_MAX + 5 }, (_unused, index) =>
    annotation({
      node_id: `architecture_src_lib_n${String(index).padStart(3, '0')}`,
      source_file: `architecture/src/lib/n${String(index).padStart(3, '0')}.ts`,
    }));
  const capped = await buildGraphifyCapsuleHints({ client: client(many), ...scope });
  assert.equal(capped.ok, true);
  if (!capped.ok) return;
  assert.equal(capped.graphHints.length, GRAPHIFY_CAPSULE_HINT_MAX);
  assert.equal(capped.graphHints[0].nodeId, 'architecture_src_lib_n000');

  const unpublished = await buildGraphifyCapsuleHints({ client: client([annotation()], null), ...scope });
  assert.deepEqual(unpublished, { ok: true, graphHints: [], fingerprint: null });
});

test('G4 scopes Graphify-style normalized node IDs by their stored source_file metadata', async () => {
  const db = client([
    annotation({
      node_id: 'architecture_src_lib_a',
      source_file: 'architecture/src/lib/a.ts',
      metadata: { source_file: 'architecture/src/lib/a.ts' },
    }),
  ]);
  const result = await buildGraphifyCapsuleHints({ client: db, ...scope });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.graphHints, [{
    graphDigest: PUB,
    nodeId: 'architecture_src_lib_a',
    path: 'architecture/src/lib/a.ts',
  }]);
});

test('G4 accepts node IDs up to the stored annotation node_id bound', async () => {
  const longNodeId = `n${'x'.repeat(238)}`;
  const db = client([annotation({ node_id: longNodeId })]);
  const result = await buildGraphifyCapsuleHints({ client: db, ...scope });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.graphHints.map((hint) => hint.nodeId), [longNodeId]);
});

test('G4 reads current digest and annotations from one publication-consistent snapshot query', async () => {
  let queries = 0;
  const db = {
    async query() {
      queries += 1;
      return {
        rows: [{
          last_published_digest: PUB,
          node_id: 'architecture_src_lib_a',
          source_file: 'architecture/src/lib/a.ts',
          authority_ref: 'task-1',
          authority_kind: 'task',
          graph_digest: PUB,
          status: 'active',
        }],
      };
    },
  };
  const result = await buildGraphifyCapsuleHints({ client: db, ...scope });
  assert.equal(result.ok, true);
  assert.equal(queries, 1);
});

test('G4 assembler seam injects only provider hints and fingerprint into the built capsule', async () => {
  const db = client([annotation(), annotation({ node_id: 'architecture_src_lib_b', source_file: 'architecture/src/lib/b.ts' })]);
  const assembled = await assembleTaskCapsuleWithGraphHints({
    client: db,
    lifecycleProjectId: 'life-1',
    capsule: {
      projectId: 'nous', planId: 'plan-1', planVersion: 'v1', runId: 'run-1',
      generation: 1, coordinatorLeaseEpoch: 1, taskId: 'task-1', role: 'implementer',
      objective: 'consume graph hints', capsuleRevision: 1, dependsOn: [],
      readScope: ['architecture/src/lib'], writeScope: ['architecture/src/lib/a.ts'],
      acceptanceIds: ['accept-1'], stopConditions: ['blocked'], activeAuthorityIds: ['task-1'],
      references: [], graphHints: [{ graphDigest: OTHER, nodeId: 'forged', path: 'forged.ts' }],
      fingerprints: [{ kind: 'plan_version', ref: 'plan-1@v1', digest: OTHER }],
    },
  });
  assert.equal(assembled.ok, true);
  if (!assembled.ok) return;
  // Caller-supplied graph hints are replaced, never merged.
  assert.deepEqual(assembled.capsule.graphHints.map((hint) => hint.nodeId), [
    'architecture_src_lib_a',
    'architecture_src_lib_b',
  ]);
  assert.deepEqual(
    assembled.capsule.fingerprints.filter((item) => item.kind === 'graphify'),
    [{ kind: 'graphify', ref: 'life-1', digest: PUB }],
  );
  assert.equal(assembled.capsule.graphHints.some((hint) => hint.graphDigest === OTHER), false);

  const unpublished = await assembleTaskCapsuleWithGraphHints({
    client: client([annotation()], null),
    lifecycleProjectId: 'life-1',
    capsule: {
      projectId: 'nous', planId: 'plan-1', planVersion: 'v1', runId: 'run-1',
      generation: 1, coordinatorLeaseEpoch: 1, taskId: 'task-1', role: 'implementer',
      objective: 'no publication yet', capsuleRevision: 1, dependsOn: [],
      readScope: ['architecture/src/lib'], writeScope: ['architecture/src/lib/a.ts'],
      acceptanceIds: ['accept-1'], stopConditions: ['blocked'], activeAuthorityIds: ['task-1'],
      references: [], graphHints: [], fingerprints: [{ kind: 'plan_version', ref: 'plan-1@v1', digest: OTHER }],
    },
  });
  assert.equal(unpublished.ok, true);
  if (!unpublished.ok) return;
  assert.deepEqual(unpublished.capsule.graphHints, []);
  assert.equal(unpublished.capsule.fingerprints.some((item) => item.kind === 'graphify'), false);
});

test('graphify_publication lane runs after graphify_schedule directly and through all', async () => {
  const calls: Array<{ lane: string; input: Record<string, unknown> }> = [];
  const deps = {
    projectLifecycle: async () => ({ ok: true, eventsProcessed: 0, projectsUpdated: 0 }),
    projectInvalidations: async () => ({ ok: true, eventsProcessed: 0, decisionsApplied: 0, deduped: 0, lastEventId: '0' }),
    repairWorkspace: async () => ({ ok: true, inspected: 0, repaired: 0, failed: 0 }),
    projectMilestones: async () => ({ ok: true, eventsProcessed: 0, milestonesWritten: 0, deduped: 0, lastEventId: '0' }),
    projectRetention: async () => ({ ok: true, scanned: 0, forgotten: 0, expiredRegistry: 0, payloadsPendingDeletion: 0, skippedReferenced: 0, skippedUnverified: 0, errors: [] }),
    projectPayloadJanitor: async () => ({ ok: true, scanned: 0, payloadsDeleted: 0, payloadsAlreadyAbsent: 0, payloadsSkippedReferenced: 0, payloadsSkippedUnverified: 0, payloadsSkippedNotContained: 0, errors: [] }),
    projectGraphifySchedule: async (input: Record<string, unknown>) => {
      calls.push({ lane: 'graphify_schedule', input });
      return { ok: true as const, status: 'prepared' as const, workUnits: 1, eventsProcessed: 1, attempts: 1, takeover: false, prepared: true, skippedMalformed: 0, lastEventId: '1' };
    },
    projectGraphifyPublication: async (input: Record<string, unknown>) => {
      calls.push({ lane: 'graphify_publication', input });
      return { ok: true as const, status: 'published' as const, workUnits: 1, cursorLastEventId: '1', digest: PUB };
    },
    projectMainResume: async () => ({ ok: true as const, status: 'published' as const, workUnits: 0 }),
  } as unknown as LifecycleWorkerDeps;

  const all = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated', nousRoot: 'D:/repo', projectId: 'life-1',
    registeredProjectSlug: 'nous', lane: 'all', limit: 10,
  }, deps);
  assert.equal(all.ok, true);
  assert.deepEqual(calls.map((call) => call.lane), ['graphify_schedule', 'graphify_publication']);
  assert.equal(all.lanes.map((lane) => lane.lane).indexOf('graphify_publication'),
    all.lanes.map((lane) => lane.lane).indexOf('graphify_schedule') + 1);

  calls.length = 0;
  const direct = await runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated', nousRoot: 'D:/repo', projectId: 'life-1',
    registeredProjectSlug: 'nous', lane: 'graphify_publication', limit: 10,
  }, deps);
  assert.equal(direct.ok, true);
  assert.deepEqual(calls.map((call) => call.lane), ['graphify_publication']);
  assert.equal(calls[0].input.lifecycleProjectId, 'life-1');
  assert.equal(calls[0].input.registeredProjectSlug, 'nous');
});
