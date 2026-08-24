import assert from 'node:assert/strict';
import test from 'node:test';
import { projectPendingMainResume } from '../main-resume-worker.js';
import { computeResumeDigest } from '../../context/context-lock.js';

function client(state: Record<string, unknown>) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return {
    calls,
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (/SELECT state, last_event_id/.test(sql)) return { rows: [{ state, last_event_id: '12' }] };
      if (/decision_authority_store/.test(sql)) return { rows: [{ decision_id: 'DEC-1', rationale: 'Keep PostgreSQL authoritative' }] };
      if (/memory_records/.test(sql)) return { rows: [{ id: 'checkpoint-1', metadata: { milestone: 'checkpoint' } }] };
      return { rows: [] };
    },
  };
}

const projection = {
  schemaVersion: '1',
  projectId: 'nous',
  lastEventId: '12',
  plans: {
    'plan-1@v1': {
      plan: { schemaVersion: '1', planId: 'plan-1', planVersion: 'v1', state: 'active', requirements: [], acceptanceCriteria: [] },
      lastEventId: '10',
      lastGeneration: 1,
    },
  },
  tasks: {
    'task-1': { planId: 'plan-1', planVersion: 'v1', status: 'started', lastEventId: '11', lastGeneration: 1 },
  },
  hostSessions: {},
};

test('main_resume worker reads bounded authority rows, derives source digest, and publishes once', async () => {
  const db = client(projection);
  const appended: Array<Record<string, unknown>> = [];
  const result = await projectPendingMainResume({
    projectId: 'nous',
    registeredProjectSlug: 'nous',
    databaseUrl: 'postgres://isolated-worker',
    client: db,
    append: async (event) => {
      appended.push(event as unknown as Record<string, unknown>);
      return { ok: true, status: 'success', eventId: '13', event };
    },
  });

  assert.deepEqual(result, { ok: true, status: 'published', workUnits: 1 });
  assert.equal(appended.length, 1);
  const payload = appended[0].payload as Record<string, unknown>;
  // The source digest is derived from bounded semantic inputs (the rendered
  // source plus authority identities), never from the projection cursor that
  // this worker's own publication advances.
  assert.match(String(payload.sourceDigest), /^[0-9a-f]{64}$/);
  assert.equal(String(payload.sourceDigest).includes('12'), false);
  assert.notEqual(payload.sourceDigest, computeResumeDigest(JSON.stringify({
    projectionEventId: '12',
    decisionEventIds: [],
    checkpointId: 'checkpoint-1',
  })));
  assert.equal(db.calls.filter((call) => /decision_authority_store/.test(call.sql)).length, 1);
  assert.equal(db.calls.filter((call) => /memory_records/.test(call.sql)).length, 1);
  assert.equal(db.calls.some((call) => /SELECT content/.test(call.sql)), false);
});

test('main_resume worker reports PostgreSQL append dedupe as zero work', async () => {
  const result = await projectPendingMainResume({
    projectId: 'nous',
    registeredProjectSlug: 'nous',
    databaseUrl: 'postgres://isolated-worker',
    client: client(projection),
    append: async () => ({ ok: true, status: 'deduped', eventId: '13' }),
  });
  assert.deepEqual(result, { ok: true, status: 'deduped', workUnits: 0 });
});

/**
 * Self-event churn regression.
 *
 * The lifecycle projection consumes `lifecycle:main_resume:published`, so the
 * projection cursor advances purely because this worker published. If the source
 * digest were derived from that cursor, every `--lane all` cycle would observe a
 * "new" source and republish forever with no semantic change.
 */
function churnClient(state: Record<string, unknown>, projectionEventId: string, options: {
  decisions?: Array<Record<string, unknown>>;
  checkpoints?: Array<Record<string, unknown>>;
} = {}) {
  return {
    async query(sql: string) {
      if (/SELECT state, last_event_id/.test(sql)) {
        return { rows: [{ state: { ...state, lastEventId: projectionEventId }, last_event_id: projectionEventId }] };
      }
      if (/decision_authority_store/.test(sql)) {
        return { rows: options.decisions ?? [{ decision_id: 'DEC-1', event_id: '7', rationale: 'Keep PostgreSQL authoritative' }] };
      }
      if (/memory_records/.test(sql)) {
        return { rows: options.checkpoints ?? [{ id: 'checkpoint-1', metadata: { title: 'continuity verified' } }] };
      }
      return { rows: [] };
    },
  };
}

/** Run one `--lane all`-equivalent cycle against an idempotent-append event store. */
async function runCycle(
  client: { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> },
  store: Map<string, string>,
) {
  const appended: Array<Record<string, unknown>> = [];
  const result = await projectPendingMainResume({
    projectId: 'nous',
    registeredProjectSlug: 'nous',
    databaseUrl: 'postgres://isolated-worker',
    client,
    append: async (event) => {
      // Mirrors the unique idempotency_key index in nous_events.
      const existing = store.get(event.idempotencyKey);
      if (existing) return { ok: true, status: 'deduped', eventId: existing };
      const eventId = String(store.size + 100);
      store.set(event.idempotencyKey, eventId);
      appended.push(event as unknown as Record<string, unknown>);
      return { ok: true, status: 'success', eventId, event };
    },
  });
  return { result, appended };
}

test('main_resume worker dedupes across cycles when only its own publication advanced the projection cursor', async () => {
  const store = new Map<string, string>();

  // Cycle 1: projection cursor at 12, first publication lands.
  const first = await runCycle(churnClient(projection, '12'), store);
  assert.deepEqual(first.result, { ok: true, status: 'published', workUnits: 1 });

  // Cycle 2: the ONLY change is that the projection consumed the resume event
  // from cycle 1, advancing the cursor to 13. No plan/task/decision/checkpoint
  // changed, so this must dedupe rather than emit a second resume.
  const second = await runCycle(churnClient(projection, '13'), store);
  assert.deepEqual(second.result, { ok: true, status: 'deduped', workUnits: 0 });

  // Cycle 3: cursor advances again from cycle 2's (hypothetical) publication.
  // A cursor-derived digest would churn indefinitely here.
  const third = await runCycle(churnClient(projection, '14'), store);
  assert.deepEqual(third.result, { ok: true, status: 'deduped', workUnits: 0 });

  assert.equal(store.size, 1, 'exactly one main_resume publication for an unchanged semantic source');
});

test('main_resume source digest excludes the projection publication cursor but tracks semantic inputs', async () => {
  const digestFor = async (
    projectionEventId: string,
    options?: { state?: Record<string, unknown>; decisions?: Array<Record<string, unknown>>; checkpoints?: Array<Record<string, unknown>> },
  ) => {
    const store = new Map<string, string>();
    const { appended } = await runCycle(
      churnClient(options?.state ?? projection, projectionEventId, {
        ...(options?.decisions ? { decisions: options.decisions } : {}),
        ...(options?.checkpoints ? { checkpoints: options.checkpoints } : {}),
      }),
      store,
    );
    return String((appended[0].payload as Record<string, unknown>).sourceDigest);
  };

  const base = await digestFor('12');
  // Self-publication cursor movement alone is not a source change.
  assert.equal(await digestFor('99'), base);

  // In-place decision rationale edits (same decision id and event id) are
  // rendered into the capsule, so they must change the source digest.
  assert.notEqual(
    await digestFor('12', { decisions: [{ decision_id: 'DEC-1', event_id: '7', rationale: 'Rewritten rationale' }] }),
    base,
  );

  // In-place checkpoint title edits are rendered too.
  assert.notEqual(
    await digestFor('12', { checkpoints: [{ id: 'checkpoint-1', metadata: { title: 'different title' } }] }),
    base,
  );

  // Real lifecycle movement (task status) still changes the source digest.
  assert.notEqual(
    await digestFor('12', {
      state: {
        ...projection,
        tasks: { 'task-1': { planId: 'plan-1', planVersion: 'v1', status: 'blocked', lastEventId: '11', lastGeneration: 1 } },
      },
    }),
    base,
  );
});

test('main_resume worker fails closed before reads without explicit identity or worker database URL', async () => {
  let reads = 0;
  const db = { query: async () => { reads += 1; return { rows: [] }; } };
  for (const input of [
    { projectId: '', registeredProjectSlug: 'nous', databaseUrl: 'postgres://isolated-worker' },
    { projectId: 'nous', registeredProjectSlug: '', databaseUrl: 'postgres://isolated-worker' },
    { projectId: 'nous', registeredProjectSlug: 'nous', databaseUrl: '' },
  ]) {
    const result = await projectPendingMainResume({
      ...input,
      client: db,
      append: async () => { throw new Error('must not append'); },
    });
    assert.equal(result.ok, false);
  }
  assert.equal(reads, 0);
});
