// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DECISION_LEDGER_SCAN_LIMIT,
  projectRatifiedDecisionEvents,
  readLifecycleDecisions,
} from '../decision-ledger-read.js';
import { routeLifecycle, type LifecycleRouteContext } from '../../../routes/lifecycle-routes.js';

function mockRequest(method: string, url: string) {
  return { method, url, headers: {} } as never;
}

function mockResponse() {
  let status = 0;
  let body = '';
  const headers: Record<string, string> = {};
  return {
    writeHead(code: number, h: Record<string, string> = {}) {
      status = code;
      Object.assign(headers, h);
    },
    end(chunk = '') {
      body += chunk;
    },
    get status() {
      return status;
    },
    get json() {
      return JSON.parse(body);
    },
  };
}

test('projectRatifiedDecisionEvents separates active decisions from superseded decisions without needing worker tables', () => {
  const projected = projectRatifiedDecisionEvents([
    {
      id: '10',
      occurredAt: '2026-12-08T09:00:00Z',
      payload: {
        decisionId: 'D-US20-001',
        rationale: 'Probe timeout 1500 ms',
        supersedesId: null,
        dependents: [{ kind: 'plan', id: 'US-20' }],
      },
    },
    {
      id: '15',
      occurredAt: '2026-12-08T09:15:00Z',
      payload: {
        decisionId: 'D-US20-002',
        rationale: 'Probe timeout 2000 ms',
        supersedesId: 'D-US20-001',
        dependents: [{ kind: 'plan', id: 'US-20' }],
      },
    },
    {
      id: '20',
      occurredAt: '2026-12-08T09:20:00Z',
      payload: {
        decisionId: 'D-US20-003',
        rationale: 'Keep default agy profile',
        supersedesId: null,
        dependents: [],
      },
    },
  ]);

  assert.equal(projected.ok, true);
  if (!projected.ok) return;

  assert.equal(projected.totalActive, 2);
  assert.equal(projected.totalSuperseded, 1);
  assert.deepEqual(
    projected.active.map((d) => d.decisionId),
    ['D-US20-003', 'D-US20-002'],
  );
  assert.equal(projected.active.some((d) => d.decisionId === 'D-US20-001'), false);
  assert.deepEqual(projected.superseded, [
    {
      decisionId: 'D-US20-001',
      rationale: 'Probe timeout 1500 ms',
      supersededById: 'D-US20-002',
      ratifiedAt: '2026-12-08T09:00:00.000Z',
    },
  ]);
});

test('projectRatifiedDecisionEvents handles multi-hop chains, idempotent duplicates, and fails closed on cycles or scan overflow', () => {
  // Multi-hop chain: D-1 <- D-2 <- D-3 (plus duplicate D-2 event)
  const chain = projectRatifiedDecisionEvents([
    { id: '1', payload: { decisionId: 'D-1', rationale: 'v1', supersedesId: null, dependents: [] } },
    { id: '2', payload: { decisionId: 'D-2', rationale: 'v2', supersedesId: 'D-1', dependents: [] } },
    { id: '3', payload: { decisionId: 'D-2', rationale: 'v2 dup', supersedesId: 'D-1', dependents: [] } },
    { id: '4', payload: { decisionId: 'D-3', rationale: 'v3', supersedesId: 'D-2', dependents: [] } },
  ]);
  assert.equal(chain.ok, true);
  if (chain.ok) {
    assert.deepEqual(chain.active.map((d) => d.decisionId), ['D-3']);
    assert.deepEqual(
      chain.superseded.map((d) => [d.decisionId, d.supersededById]),
      [
        ['D-2', 'D-3'],
        ['D-1', 'D-2'],
      ],
    );
  }

  // Cycle fails closed so nothing ambiguous is served as current.
  const cycle = projectRatifiedDecisionEvents([
    { id: '1', payload: { decisionId: 'D-A', rationale: 'a', supersedesId: 'D-B', dependents: [] } },
    { id: '2', payload: { decisionId: 'D-B', rationale: 'b', supersedesId: 'D-A', dependents: [] } },
  ]);
  assert.deepEqual(cycle, { ok: false, reason: 'decision_supersession_cycle' });

  // Scan limit overflow fails closed so an unscanned supersession cannot leave a stale decision active.
  const overflowEvents = Array.from({ length: DECISION_LEDGER_SCAN_LIMIT + 1 }, (_, i) => ({
    id: String(i + 1),
    payload: { decisionId: `D-${i + 1}`, rationale: `r-${i + 1}`, supersedesId: null, dependents: [] },
  }));
  const overflow = projectRatifiedDecisionEvents(overflowEvents);
  assert.deepEqual(overflow, { ok: false, reason: 'decision_ledger_scan_limit_exceeded' });
});

test('projectRatifiedDecisionEvents matches invalidation.ts quarantine rules and sorts superseded by supersession event id', () => {
  // 1. unknown_predecessor, predecessor_already_superseded, self_supersession,
  // and decision_id_conflict must all be quarantined (never admitted as active).
  const canonical = projectRatifiedDecisionEvents([
    { id: '1', payload: { decisionId: 'D-1', rationale: 'original v1', supersedesId: null, dependents: [] } },
    // Conflicting duplicate decisionId with different event id must not overwrite D-1
    { id: '2', payload: { decisionId: 'D-1', rationale: 'spoofed v1', supersedesId: null, dependents: [] } },
    // Self-supersession must be quarantined
    { id: '3', payload: { decisionId: 'D-SELF', rationale: 'loop', supersedesId: 'D-SELF', dependents: [] } },
    // Unknown predecessor (e.g. typo in --supersedes) must NOT be admitted as active
    { id: '4', payload: { decisionId: 'D-TYPO', rationale: 'typo target', supersedesId: 'D-DOES-NOT-EXIST', dependents: [] } },
    // Valid supersession of D-1
    { id: '5', payload: { decisionId: 'D-2', rationale: 'valid v2', supersedesId: 'D-1', dependents: [] } },
    // Double supersession of already-superseded D-1 must NOT be admitted as active
    { id: '6', payload: { decisionId: 'D-3-DUP', rationale: 'competing v2', supersedesId: 'D-1', dependents: [] } },
  ]);

  assert.equal(canonical.ok, true);
  if (!canonical.ok) return;
  assert.deepEqual(canonical.active.map((d) => [d.decisionId, d.rationale]), [['D-2', 'valid v2']]);
  assert.deepEqual(
    canonical.superseded.map((d) => [d.decisionId, d.supersededById, d.rationale]),
    [['D-1', 'D-2', 'original v1']],
  );

  // 2. Superseded list sorts by superseding event id descending: newly superseding
  // an early decision (eventId=1) after >20 older supersessions must place it first
  // in `superseded`, never evicting it from the bounded top-20 list.
  const manyEvents: Array<{ id: string; payload: Record<string, unknown> }> = [
    { id: '1', payload: { decisionId: 'D-EARLY', rationale: 'early decision', supersedesId: null, dependents: [] } },
  ];
  let nextId = 2;
  for (let i = 1; i <= 25; i++) {
    const oldId = `D-OLD-${i}`;
    const newId = `D-NEW-${i}`;
    manyEvents.push({
      id: String(nextId++),
      payload: { decisionId: oldId, rationale: `old ${i}`, supersedesId: null, dependents: [] },
    });
    manyEvents.push({
      id: String(nextId++),
      payload: { decisionId: newId, rationale: `new ${i}`, supersedesId: oldId, dependents: [] },
    });
  }
  // Supersede D-EARLY last (highest event id)
  manyEvents.push({
    id: String(nextId++),
    payload: { decisionId: 'D-EARLY-REPLACEMENT', rationale: 'replaces early', supersedesId: 'D-EARLY', dependents: [] },
  });

  const ordered = projectRatifiedDecisionEvents(manyEvents);
  assert.equal(ordered.ok, true);
  if (!ordered.ok) return;
  assert.equal(ordered.totalSuperseded, 26);
  assert.equal(ordered.superseded.length, 20);
  assert.equal(ordered.superseded[0]?.decisionId, 'D-EARLY');
  assert.equal(ordered.superseded[0]?.supersededById, 'D-EARLY-REPLACEMENT');
  assert.equal(ordered.active.some((d) => d.decisionId === 'D-EARLY'), false);
});

test('readLifecycleDecisions reads nous_events directly for the resolved project and fails closed on outage', async () => {
  const captured: Array<{ sql: string; params: unknown[] | undefined }> = [];
  const res = await readLifecycleDecisions(
    { projectSlug: 'nous' },
    {
      resolveProjectId: (slug) => (slug === 'nous' ? 'nous' : null),
      client: {
        async query(sql, params) {
          captured.push({ sql, params });
          return {
            rows: [
              {
                id: '101',
                occurred_at: '2026-12-08T10:00:00Z',
                payload: { decisionId: 'D-1', rationale: 'Old 1500 ms', supersedesId: null, dependents: [] },
              },
              {
                id: '102',
                occurred_at: '2026-12-08T10:05:00Z',
                payload: { decisionId: 'D-2', rationale: 'New 2000 ms', supersedesId: 'D-1', dependents: [] },
              },
            ],
          };
        },
      },
    },
  );

  assert.equal(res.state, 'ready');
  if (res.state === 'ready') {
    assert.equal(res.source, 'nous_events_direct');
    assert.equal(res.active.length, 1);
    assert.equal(res.active[0]?.decisionId, 'D-2');
    assert.equal(res.superseded.length, 1);
    assert.equal(res.superseded[0]?.decisionId, 'D-1');
    assert.equal(res.superseded[0]?.supersededById, 'D-2');
  }
  assert.equal(captured.length, 1);
  assert.match(captured[0]!.sql, /FROM nous_events/);
  assert.match(captured[0]!.sql, /event_class\s*=\s*\$2/);
  assert.match(captured[0]!.sql, /trust_level\s*=\s*'canonical'/);
  assert.deepEqual(captured[0]!.params, [
    'nous',
    'DECISION_EVENT',
    'lifecycle:decision:ratified',
    DECISION_LEDGER_SCAN_LIMIT + 1,
  ]);

  const unmapped = await readLifecycleDecisions(
    { projectSlug: 'unknown' },
    { resolveProjectId: () => null },
  );
  assert.deepEqual(unmapped, {
    state: 'unavailable',
    reason: 'project_identity_unmapped',
    active: [],
    superseded: [],
  });
});

test('routeLifecycle serves GET /api/lifecycle/decisions with active-project isolation', async () => {
  const ctx: LifecycleRouteContext = {
    allowedOrigins: [],
    activeProjectSlug: 'nous',
    isKnownProject: (slug) => slug === 'nous' || slug === 'other',
    readOverview: async () => ({ state: 'unavailable', reason: 'projection_missing' }),
    readDecisions: async ({ projectSlug }) => ({
      state: 'ready',
      projectSlug,
      projectId: projectSlug,
      source: 'nous_events_direct',
      active: [{ decisionId: 'D-2', rationale: 'New 2000 ms', supersedesId: 'D-1', ratifiedAt: null }],
      superseded: [{ decisionId: 'D-1', rationale: 'Old 1500 ms', supersededById: 'D-2', ratifiedAt: null }],
      totalActive: 1,
      totalSuperseded: 1,
    }),
  };

  const okRes = mockResponse();
  assert.equal(await routeLifecycle(mockRequest('GET', '/api/lifecycle/decisions'), okRes as never, ctx), true);
  assert.equal(okRes.status, 200);
  assert.equal(okRes.json.state, 'ready');
  assert.equal(okRes.json.active[0].decisionId, 'D-2');
  assert.equal(okRes.json.superseded[0].decisionId, 'D-1');

  const mismatchRes = mockResponse();
  assert.equal(
    await routeLifecycle(mockRequest('GET', '/api/lifecycle/decisions?projectSlug=other'), mismatchRes as never, ctx),
    true,
  );
  assert.equal(mismatchRes.status, 403);
  assert.equal(mismatchRes.json.reason, 'active_project_mismatch');

  const badSlugRes = mockResponse();
  assert.equal(
    await routeLifecycle(mockRequest('GET', '/api/lifecycle/decisions?projectSlug=bad%20slug!'), badSlugRes as never, ctx),
    true,
  );
  assert.equal(badSlugRes.status, 400);

  const postRes = mockResponse();
  assert.equal(await routeLifecycle(mockRequest('POST', '/api/lifecycle/decisions'), postRes as never, ctx), false);

  // Session-scope fail-closed parity with `/api/host-control/start-context`:
  // a stale/unbound session token or native bearer auth without a bound session
  // must return 403 `unbound_session` without calling `readDecisions`.
  let calledOnUnbound = false;
  const staleCtx: LifecycleRouteContext = {
    ...ctx,
    requestSession: {
      projectSlug: 'nous',
      source: 'server_default',
      sessionToken: 'expired-session-tok',
      boundSessionToken: null,
    },
    readDecisions: async () => {
      calledOnUnbound = true;
      throw new Error('should not be called');
    },
  };
  const staleRes = mockResponse();
  assert.equal(await routeLifecycle(mockRequest('GET', '/api/lifecycle/decisions'), staleRes as never, staleCtx), true);
  assert.equal(staleRes.status, 403);
  assert.deepEqual(staleRes.json, { state: 'unavailable', reason: 'unbound_session', active: [], superseded: [] });
  assert.equal(calledOnUnbound, false);

  const nativeUnboundRes = mockResponse();
  assert.equal(
    await routeLifecycle(mockRequest('GET', '/api/lifecycle/decisions'), nativeUnboundRes as never, {
      ...ctx,
      nativeAuthorized: true,
      requestSession: {
        projectSlug: 'nous',
        source: 'server_default',
        sessionToken: null,
        boundSessionToken: null,
      },
      readDecisions: async () => {
        calledOnUnbound = true;
        throw new Error('should not be called');
      },
    }),
    true,
  );
  assert.equal(nativeUnboundRes.status, 403);
  assert.equal(nativeUnboundRes.json.reason, 'unbound_session');
  assert.equal(calledOnUnbound, false);

  const nativeBoundRes = mockResponse();
  assert.equal(
    await routeLifecycle(mockRequest('GET', '/api/lifecycle/decisions'), nativeBoundRes as never, {
      ...ctx,
      nativeAuthorized: true,
      requestSession: {
        projectSlug: 'nous',
        source: 'session_durable',
        sessionToken: 'bound-tok-1',
        boundSessionToken: 'bound-tok-1',
      },
    }),
    true,
  );
  assert.equal(nativeBoundRes.status, 200);
  assert.equal(nativeBoundRes.json.state, 'ready');
});
