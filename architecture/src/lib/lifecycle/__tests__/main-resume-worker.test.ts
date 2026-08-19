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
  assert.equal(payload.sourceDigest, computeResumeDigest(JSON.stringify({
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
