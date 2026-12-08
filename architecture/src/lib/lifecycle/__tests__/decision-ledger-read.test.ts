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
  assert.deepEqual(captured[0]!.params, ['nous', 'lifecycle:decision:ratified', DECISION_LEDGER_SCAN_LIMIT + 1]);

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
});
