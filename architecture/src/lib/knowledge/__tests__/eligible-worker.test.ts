import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { buildKnowledgeEligibleEvent, KNOWLEDGE_ELIGIBLE_EVENT_TYPE } from '../eligible-event.js';
import { projectPendingKnowledgeEligibility } from '../eligible-worker.js';

const PROJECT = '3f1c2b8e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
const BINDING = 'eb_9f2c4d6a8b0e1f3a5c7d9e1f2a3b4c5d';
const DIGEST = 'a'.repeat(64);

function payloadFor(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const built = buildKnowledgeEligibleEvent({
    projectId: PROJECT,
    evidenceBindingId: BINDING,
    contentDigest: DIGEST,
    sizeBytes: 2048,
    sourceClass: 'architecture',
    occurredAt: '2026-08-24T10:00:00.000Z',
  });
  if (!built.ok) throw new Error('fixture build failed');
  return { ...built.envelope.payload, ...overrides };
}

type Row = Record<string, unknown>;

const eventRow = (overrides: Row = {}): Row => ({
  id: '10',
  project_id: PROJECT,
  event_type: KNOWLEDGE_ELIGIBLE_EVENT_TYPE,
  payload: payloadFor(),
  ...overrides,
});

/** Scripted client recording statements so tests can assert query shape. */
function makeClient(events: Row[], opts: { resolveTo?: string | null } = {}) {
  const statements: { sql: string; params?: unknown[] }[] = [];
  const resolved = opts.resolveTo === undefined ? PROJECT : opts.resolveTo;
  return {
    statements,
    async query(sql: string, params?: unknown[]): Promise<{ rows: Row[]; rowCount?: number }> {
      statements.push({ sql, params });
      if (sql.includes('FROM projects')) {
        return { rows: resolved === null ? [] : [{ id: resolved }] };
      }
      if (sql.includes('FROM nous_events')) return { rows: events };
      return { rows: [] };
    },
  };
}

const SLUG = 'nous';

const okEnqueue = async () => ({ ok: true, status: 'enqueued' }) as never;

describe('K1 eligible-event consumer lane', () => {
  it('selects unclaimed events and invokes enqueue with exact accepted metadata', async () => {
    const client = makeClient([eventRow()]);
    const enqueued: any[] = [];
    const result = await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: SLUG, limit: 10 },
      {
        client: client as never,
        enqueue: async (request) => { enqueued.push(request); return { ok: true, status: 'enqueued' } as never; },
      },
    );
    assert.equal(result.ok, true);
    assert.equal(enqueued.length, 1);
    assert.deepEqual(enqueued[0].metadata, {
      projectId: PROJECT,
      evidenceId: BINDING,
      contentDigest: DIGEST,
      sizeBytes: 2048,
      sourceClass: 'architecture',
      schemaVersion: 1,
    });
    assert.equal(result.ok && result.workUnits, 1);
    assert.equal(result.ok && result.status, 'ok');
  });

  it('selects state-based against knowledge_jobs, with no cursor to advance', async () => {
    const client = makeClient([]);
    await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: SLUG, limit: 10 },
      { client: client as never, enqueue: okEnqueue },
    );
    const select = client.statements.find((s) => s.sql.includes('FROM nous_events'));
    assert.ok(select, 'expected a nous_events select');
    // State-based: outstanding work is derived by anti-join, never by a cursor.
    assert.ok(select!.sql.includes('NOT EXISTS'));
    assert.ok(select!.sql.includes('knowledge_jobs'));
    // No cursor table is read or written: this lane owns no schema.
    assert.ok(!client.statements.some((s) => /cursor/i.test(s.sql)));
    // A late-committing event is simply picked up next pass, so no watermark
    // barrier is needed and none is claimed.
    assert.ok(!client.statements.some((s) => /pg_snapshot|watermark/i.test(s.sql)));
  });

  it('scopes every statement to the trusted project and casts only that param', async () => {
    const client = makeClient([]);
    await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: SLUG, limit: 10 },
      { client: client as never, enqueue: okEnqueue },
    );
    const select = client.statements.find((s) => s.sql.includes('FROM nous_events'))!;
    assert.ok(select.params?.includes(PROJECT));
    // The uuid cast is applied to the validated parameter, never to a row
    // value: casting an arbitrary stored project_id would throw and stall.
    assert.ok(select.sql.includes('$1::uuid'));
    assert.ok(!select.sql.includes('e.project_id::uuid'));
  });

  it('is replay-idempotent: a deduped enqueue is progress, not an error', async () => {
    const client = makeClient([eventRow()]);
    const result = await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: SLUG, limit: 10 },
      { client: client as never, enqueue: async () => ({ ok: true, status: 'deduped' }) as never },
    );
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.status, 'ok');
    assert.equal(result.ok && result.workUnits, 1);
  });

  it('enforces project isolation in the QUERY, not in a code branch', async () => {
    // Isolation is structural: the selection binds `e.project_id = $1` to the
    // resolved scope, so an event from another project is never returned. This
    // suite therefore does NOT script a client that hands back a foreign row —
    // that would be a fiction the real WHERE clause forbids, and asserting a
    // code branch against it would test behaviour that can never run.
    const client = makeClient([]);
    await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: SLUG, limit: 10 },
      { client: client as never, enqueue: okEnqueue },
    );
    const select = client.statements.find((s) => s.sql.includes('FROM nous_events'))!;
    assert.ok(/e\.project_id\s*=\s*\$1/.test(select.sql), 'selection must bind the trusted scope');
    assert.equal(select.params?.[0], PROJECT);
    // The resolved scope is also what the job anti-join is keyed on, so a job
    // can never be matched against another project's rows.
    assert.ok(/j\.project_id\s*=\s*\$1::uuid/.test(select.sql));
  });

  it('exposes no cross_project quarantine reason: it would be unreachable', async () => {
    // A forged event naming a binding outside its own project IS reachable, but
    // it is refused by the durable K1 gate and recorded as `evidence_ineligible`
    // — which is what actually happened to it. A `cross_project` label would be
    // vocabulary nothing can write.
    const client = makeClient([eventRow()]);
    const result = await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: SLUG, limit: 10 },
      {
        client: client as never,
        enqueue: async () => ({ ok: false, status: 'ineligible', reason: 'recheck_identity_mismatch' }) as never,
      },
    );
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.quarantined, 1);
    const insert = client.statements.find((s) => /INSERT INTO knowledge_eligible_quarantine/i.test(s.sql))!;
    assert.ok(insert.params?.includes('evidence_ineligible'));
    assert.equal(insert.params?.includes('cross_project'), false);
  });

  it('quarantines a poison event and still processes the valid one behind it', async () => {
    const client = makeClient([
      eventRow({ id: '10', payload: { evil: true } }),
      eventRow({ id: '11' }),
    ]);
    const enqueued: unknown[] = [];
    const result = await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: SLUG, limit: 10 },
      { client: client as never, enqueue: async (r) => { enqueued.push(r); return { ok: true, status: 'enqueued' } as never; } },
    );
    assert.equal(enqueued.length, 1);
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.quarantined, 1);
    assert.equal(result.ok && result.status, 'degraded');
  });

  it('bounds poison at the SQL window so it cannot starve the lane', async () => {
    const client = makeClient([]);
    await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: SLUG, limit: 10 },
      { client: client as never, enqueue: okEnqueue },
    );
    const select = client.statements.find((s) => s.sql.includes('FROM nous_events'))!;
    // Malformed payloads are excluded by the select itself, so a permanently
    // unenqueueable event cannot occupy the batch window on every pass.
    assert.ok(select.sql.includes('jsonb_typeof'));
    assert.ok(select.sql.includes('eventVersion'));
    assert.ok(select.sql.includes('LIMIT'));
  });

  it('quarantines an ineligible source class rather than enqueueing it', async () => {
    const client = makeClient([eventRow({ payload: payloadFor({ sourceClass: 'greenfield_discovery' }) })]);
    const enqueued: unknown[] = [];
    const result = await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: SLUG, limit: 10 },
      { client: client as never, enqueue: async (r) => { enqueued.push(r); return { ok: true, status: 'enqueued' } as never; } },
    );
    assert.equal(enqueued.length, 0);
    assert.equal(result.ok && result.quarantined, 1);
  });

  it('refuses a future event version instead of misreading it', async () => {
    const client = makeClient([eventRow({ payload: payloadFor({ eventVersion: 'k1_eligible_event/v2' }) })]);
    const enqueued: unknown[] = [];
    const result = await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: SLUG, limit: 10 },
      { client: client as never, enqueue: async (r) => { enqueued.push(r); return { ok: true, status: 'enqueued' } as never; } },
    );
    assert.equal(enqueued.length, 0);
    assert.equal(result.ok && result.quarantined, 1);
  });

  it('reports failure when an enqueue fails transiently, so the pass retries', async () => {
    const client = makeClient([eventRow()]);
    const result = await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: SLUG, limit: 10 },
      {
        client: client as never,
        // A transient failure is NOT poison: the anti-join re-offers it next
        // pass precisely because no job row was written.
        enqueue: async () => ({ ok: false, status: 'failed', error: 'enqueue_failed' }) as never,
      },
    );
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.error, 'knowledge_enqueue_failed');
  });

  it('stops the batch at the first transient failure rather than hammering', async () => {
    const client = makeClient([eventRow({ id: '10' }), eventRow({ id: '11' })]);
    let calls = 0;
    await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: SLUG, limit: 10 },
      {
        client: client as never,
        enqueue: async () => { calls += 1; return { ok: false, status: 'failed', error: 'enqueue_failed' } as never; },
      },
    );
    assert.equal(calls, 1);
  });

  it('treats an ineligible enqueue verdict as settled, not retryable', async () => {
    const client = makeClient([eventRow()]);
    const result = await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: SLUG, limit: 10 },
      {
        client: client as never,
        // The durable gate refused: the evidence moved on. Retrying cannot help.
        enqueue: async () => ({ ok: false, status: 'ineligible', reason: 'recheck_not_verified' }) as never,
      },
    );
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.status, 'degraded');
    assert.equal(result.ok && result.quarantined, 1);
  });

  it('fails closed without a database url and never calls enqueue', async () => {
    const enqueued: unknown[] = [];
    const result = await projectPendingKnowledgeEligibility(
      { databaseUrl: '', registeredProjectSlug: SLUG, limit: 10 },
      { enqueue: async (r) => { enqueued.push(r); return { ok: true, status: 'enqueued' } as never; } },
    );
    assert.equal(result.ok, false);
    assert.equal(enqueued.length, 0);
  });

  it('resolves the registered slug to the projects.id UUID before any scope use', async () => {
    const client = makeClient([]);
    await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: SLUG, limit: 10 },
      { client: client as never, enqueue: okEnqueue },
    );
    const resolve = client.statements.find((s) => s.sql.includes('FROM projects'));
    assert.ok(resolve, 'the lane must resolve the slug itself');
    assert.deepEqual(resolve!.params, [SLUG]);
    // Resolution happens BEFORE the event select, so no statement is ever
    // scoped by a slug that is not a registered project.
    assert.ok(
      client.statements.indexOf(resolve!)
        < client.statements.findIndex((s) => s.sql.includes('FROM nous_events')),
    );
  });

  it('fails closed when the slug is not a registered project', async () => {
    const client = makeClient([eventRow()], { resolveTo: null });
    const enqueued: unknown[] = [];
    const result = await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: 'ghost', limit: 10 },
      { client: client as never, enqueue: async (r) => { enqueued.push(r); return { ok: true, status: 'enqueued' } as never; } },
    );
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.error, 'project_not_registered');
    assert.equal(enqueued.length, 0);
    // It must not fall through to a scan: no event select may run unscoped.
    assert.equal(client.statements.some((s) => s.sql.includes('FROM nous_events')), false);
  });

  it('refuses a malformed slug before touching the database', async () => {
    for (const registeredProjectSlug of ['', '   ', 'has spaces', '../escape', 'UPPER!', 'a'.repeat(81), '_leading']) {
      const client = makeClient([]);
      const result = await projectPendingKnowledgeEligibility(
        { databaseUrl: 'postgres://x', registeredProjectSlug, limit: 10 },
        { client: client as never, enqueue: okEnqueue },
      );
      assert.equal(result.ok, false, `expected ${JSON.stringify(registeredProjectSlug)} refused`);
      assert.equal(client.statements.length, 0, 'a malformed slug must not reach the database');
    }
  });

  it('accepts every slug the project registry accepts', async () => {
    // Slug validity belongs to `normalizeProjectSlug`. A divergent local regex
    // would silently make a REGISTERED project unreachable by this lane, so
    // these cases pin the exact authority: mixed case, a single character, and
    // the full 80-char ceiling are all legal registered slugs.
    for (const registeredProjectSlug of ['nous', 'Nous', 'NOUS', 'N', 'x', '7', 'a_b-c', 'A1'.repeat(40)]) {
      const client = makeClient([]);
      const result = await projectPendingKnowledgeEligibility(
        { databaseUrl: 'postgres://x', registeredProjectSlug, limit: 10 },
        { client: client as never, enqueue: okEnqueue },
      );
      assert.equal(result.ok, true, `expected ${registeredProjectSlug} accepted`);
      const resolve = client.statements.find((s) => s.sql.includes('FROM projects'));
      assert.ok(resolve, `${registeredProjectSlug} must reach resolution`);
      // The slug is passed through exactly as the registry normalized it —
      // never lower-cased or rewritten by this lane.
      assert.deepEqual(resolve!.params, [registeredProjectSlug]);
    }
  });

  it('resolves a slug carrying incidental whitespace, as the registry does', async () => {
    const client = makeClient([]);
    const result = await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: '  nous  ', limit: 10 },
      { client: client as never, enqueue: okEnqueue },
    );
    assert.equal(result.ok, true);
    const resolve = client.statements.find((s) => s.sql.includes('FROM projects'))!;
    assert.deepEqual(resolve.params, ['nous'], 'the trimmed slug is what the registry stores');
  });

  it('refuses a resolved id that is not a canonical uuid', async () => {
    // Defence in depth: knowledge_jobs.project_id is UUID, so a non-uuid
    // resolution could only ever raise at the database.
    const client = makeClient([], { resolveTo: 'not-a-uuid' });
    const result = await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: SLUG, limit: 10 },
      { client: client as never, enqueue: okEnqueue },
    );
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.error, 'project_not_registered');
  });

  it('durably quarantines residual poison so it is never reselected', async () => {
    // Shape poison that the SQL prefilter cannot express: the payload is a
    // well-formed object with the right version and digest, but an ineligible
    // class. Without a durable record it would be reselected forever.
    const client = makeClient([eventRow({ payload: payloadFor({ sourceClass: 'greenfield_discovery' }) })]);
    const result = await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: SLUG, limit: 10 },
      { client: client as never, enqueue: okEnqueue },
    );
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.quarantined, 1);
    const insert = client.statements.find((s) => /INSERT INTO knowledge_eligible_quarantine/i.test(s.sql));
    assert.ok(insert, 'residual poison must be recorded durably');
    // Idempotent: a concurrent pass recording the same event must not error.
    assert.ok(/ON CONFLICT/i.test(insert!.sql));
    // The record carries identity and a bounded reason, never the payload.
    assert.ok(insert!.params?.includes('event_ineligible'));
    assert.equal(JSON.stringify(insert!.params).includes('greenfield_discovery'), false);
  });

  it('excludes already-quarantined events from selection', async () => {
    const client = makeClient([]);
    await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: SLUG, limit: 10 },
      { client: client as never, enqueue: okEnqueue },
    );
    const select = client.statements.find((s) => s.sql.includes('FROM nous_events'))!;
    // The second anti-join is what stops a quarantine storm from recurring on
    // every pass and starving valid work behind it.
    assert.ok(/knowledge_eligible_quarantine/i.test(select.sql));
  });

  it('does NOT quarantine a transient enqueue failure', async () => {
    const client = makeClient([eventRow()]);
    const result = await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: SLUG, limit: 10 },
      {
        client: client as never,
        enqueue: async () => ({ ok: false, status: 'failed', error: 'enqueue_failed' }) as never,
      },
    );
    assert.equal(result.ok, false);
    // Quarantining a transient failure would silently drop real work forever.
    assert.equal(
      client.statements.some((s) => /INSERT INTO knowledge_eligible_quarantine/i.test(s.sql)),
      false,
    );
  });

  it('clamps the batch limit', async () => {
    const client = makeClient([]);
    await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: SLUG, limit: 10_000 },
      { client: client as never, enqueue: okEnqueue },
    );
    const select = client.statements.find((s) => s.sql.includes('FROM nous_events'))!;
    const limit = select.params?.[1];
    assert.ok(typeof limit === 'number' && limit <= 500, `unbounded limit: ${limit}`);
  });

  it('spawns no host: it only requests an enqueue and reports counts', async () => {
    const client = makeClient([eventRow()]);
    const result = await projectPendingKnowledgeEligibility(
      { databaseUrl: 'postgres://x', registeredProjectSlug: SLUG, limit: 10 },
      { client: client as never, enqueue: okEnqueue },
    );
    assert.equal(result.ok, true);
    // The lane result names no model, provider, prompt, path, or host handle.
    assert.deepEqual(
      Object.keys(result).sort(),
      ['ok', 'quarantined', 'status', 'workUnits'],
    );
  });
});
