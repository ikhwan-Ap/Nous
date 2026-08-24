import test from 'node:test';
import assert from 'node:assert/strict';
import {
  nextSafeAction,
  lifecycleTaskSummary,
  switchProjectWithConfirm,
  resolveProjectId,
  projectionAgeState,
  mapWorkspaceProjectionToChecklist,
} from './lifecycle';

const ready = (open: Array<{ taskId: string; status: string }>) => ({
  state: 'ready' as const,
  overview: {
    projectSlug: 'nous',
    projectId: 'nous-nous',
    cursor: { lastEventId: '12', updatedAt: null },
    planCount: 1,
    plans: [{ planId: 'plan-1', planVersion: 'v1', state: 'active', requirementCount: 1, acceptance: { total: 1, verified: 0, open: 1 } }],
    tasks: { total: open.length, byStatus: {}, open: open.map((t) => ({ ...t, planId: 'plan-1', planVersion: 'v1' })) },
    mainResume: null,
    coordinator: { status: 'none' as const },
    capabilities: { ratifiedDecisions: 'unavailable' as const, evidenceVerification: 'unavailable' as const, workerLastRun: 'unavailable' as const },
  },
});

test('setup comes first when the service is unreachable', () => {
  const action = nextSafeAction({ health: null, alerts: null, lifecycle: null });
  assert.equal(action.to, undefined);
  assert.match(action.label, /setup/i);
});

test('open alerts outrank lifecycle task review', () => {
  const lifecycle = ready([{ taskId: 'task-1', status: 'blocked' }]);
  lifecycle.overview.tasks.byStatus = { blocked: 1 };
  const action = nextSafeAction({
    health: { status: 'ok' },
    alerts: [{ id: 'a1' }],
    lifecycle,
  });
  assert.equal(action.to, '/alerts');
});

test('an unavailable lifecycle overview is stated with its reason, never guessed', () => {
  const action = nextSafeAction({
    health: { status: 'ok' },
    alerts: [],
    lifecycle: { state: 'unavailable', reason: 'projection_missing' },
  });
  assert.equal(action.to, undefined);
  assert.match(action.label, /unavailable/i);
  assert.match(action.label, /projection_missing/);
});

test('a failed lifecycle query is stated as unavailable', () => {
  const action = nextSafeAction({ health: { status: 'ok' }, alerts: [], lifecycle: null });
  assert.equal(action.to, undefined);
  assert.match(action.label, /unavailable/i);
});

test('next safe action reads lifecycle tasks, not browser adapter tasks, and offers no fake task page', () => {
  const blockedLifecycle = ready([{ taskId: 'task-1', status: 'blocked' }]);
  blockedLifecycle.overview.tasks.byStatus = { blocked: 1 };
  const blocked = nextSafeAction({ health: { status: 'ok' }, alerts: [], lifecycle: blockedLifecycle });
  assert.match(blocked.label, /blocked/i);
  assert.match(blocked.label, /lifecycle/i);
  assert.equal(blocked.to, undefined);

  const startedLifecycle = ready([{ taskId: 'task-1', status: 'pending' }]);
  startedLifecycle.overview.tasks.byStatus = { pending: 1 };
  startedLifecycle.overview.tasks.total = 1;
  const started = nextSafeAction({ health: { status: 'ok' }, alerts: [], lifecycle: startedLifecycle });
  assert.match(started.label, /lifecycle/i);
  assert.equal(started.to, undefined);
});

test('quiet lifecycle state offers evidence review', () => {
  const action = nextSafeAction({ health: { status: 'ok' }, alerts: [], lifecycle: ready([]) });
  assert.equal(action.to, '/evidence');
});

test('lifecycle task summary uses byStatus aggregates, not capped open list', () => {
  const overview = {
    ...ready([{ taskId: 't1', status: 'blocked' }, { taskId: 't2', status: 'pending' }]),
  };
  overview.overview.tasks.byStatus = { blocked: 3, pending: 7 };
  overview.overview.tasks.total = 12;
  assert.deepEqual(lifecycleTaskSummary(overview), {
    total: 12, open: 12, blocked: 3,
  });
  assert.equal(lifecycleTaskSummary(null), null);
  assert.equal(lifecycleTaskSummary({ state: 'unavailable', reason: 'projection_corrupt' }), null);
});

test('project switch commits local state only after a confirmed server handshake', async () => {
  const posted: Array<{ url: string; body: unknown }> = [];
  const post = async (url: string, body: unknown) => {
    posted.push({ url, body });
    return { switched: true, to: 'sample-project' };
  };
  assert.deepEqual(await switchProjectWithConfirm('sample-project', post), { ok: true, slug: 'sample-project' });
  assert.deepEqual(posted, [{ url: '/api/project', body: { slug: 'sample-project', confirm: true } }]);
});

test('project switch failure does not commit local project state', async () => {
  const failing = async () => { throw new Error("unknown project 'ghost'"); };
  assert.deepEqual(await switchProjectWithConfirm('ghost', failing), { ok: false, error: "unknown project 'ghost'" });

  const unconfirmed = async () => ({ requiresConfirmation: true, to: 'sample-project' });
  const result = await switchProjectWithConfirm('sample-project', unconfirmed);
  assert.deepEqual(result, { ok: false, error: 'project switch was not confirmed by the service.' });
});

// --- Defect 1: identity mapping must not assume slug === id ---

test('resolveProjectId maps registered projects, not slug-equals-id', () => {
  const registered = [
    { slug: 'sample-project', id: 'nous-sample-project' },
    { slug: 'nous', id: 'nous-nous' },
  ];
  assert.equal(resolveProjectId('sample-project', registered), 'nous-sample-project');
  assert.equal(resolveProjectId('nous', registered), 'nous-nous');
  assert.equal(resolveProjectId('billing', registered), null);
});

test('resolveProjectId returns null for empty registry', () => {
  assert.equal(resolveProjectId('anything', []), null);
});

test('resolveProjectId returns null with no id mapping (slug-only entries)', () => {
  assert.equal(resolveProjectId('ghost', [{ slug: 'ghost' }]), null);
});

// --- Defect 2: project switch via confirm handshake ---
// switchProjectWithConfirm already covered above; no additional unit
// test needed. The defect is in callers (graphify Activate, ImportProjectCard)
// that bypass it. Verified by reading the callers.

// --- Defect 3: task summary distinguishes open from blocked, even beyond open-list cap ---

test('open/blocked counts come from byStatus aggregates, not capped open list length', () => {
  const tasks = {
    total: 60,
    byStatus: { pending: 50, in_progress: 2, blocked: 8 },
    open: Array.from({ length: 20 }, (_, i) => ({
      taskId: `task-${i}`,
      planId: 'plan-1',
      planVersion: 'v1',
      status: (i < 5 ? 'blocked' : 'pending'),
    })),
  };
  const summary = lifecycleTaskSummary({ state: 'ready', overview: { tasks } } as any);
  assert.equal(summary!.total, 60);
  assert.equal(summary!.open, 60);          // 50+2+8 = 60 from byStatus, not open.length (20)
  assert.equal(summary!.blocked, 8);        // from byStatus.blocked, not filtered open list (5)
});

test('task summary handles zero open', () => {
  const summary = lifecycleTaskSummary({
    state: 'ready',
    overview: {
      tasks: { total: 5, byStatus: {}, open: [] },
    },
  } as any);
  assert.deepEqual(summary, { total: 5, open: 0, blocked: 0 });
});

// --- Defect 4: projection degraded/stale state ---

test('projection age beyond threshold reports stale, not connected', () => {
  const now = new Date('2026-08-18T12:00:00Z');
  const oldUpdated = new Date('2026-08-17T12:00:00Z').toISOString(); // 24h ago
  assert.equal(projectionAgeState(oldUpdated, now), 'stale');
});

test('projection age within threshold reports fresh', () => {
  const now = new Date('2026-08-18T12:00:00Z');
  const recent = new Date('2026-08-18T11:55:00Z').toISOString(); // 5m ago
  assert.equal(projectionAgeState(recent, now), 'fresh');
});

test('projection age with no timestamp reports unknown', () => {
  assert.equal(projectionAgeState(null, new Date('2026-08-18T12:00:00Z')), 'unknown');
});

// --- Canonical lifecycle workspace projection contract mapping ---

test('mapWorkspaceProjectionToChecklist items correctly handles candidate and open closures', () => {
  const projection: import('./lifecycle').WorkspaceProjectionPayload = {
    project: { slug: 'nous', id: 'lifecycle-proj-nous' },
    cursor: { lastEventId: '12', updatedAt: '2026-08-24T00:00:00.000Z' },
    tasks: [],
    dependsOn: [],
    checklist: [
      {
        planId: 'plan-1',
        planVersion: 'v1',
        acceptanceId: 'check-1',
        requirementId: 'req-1',
        required: true,
        verificationOwner: 'agent_verifiable',
        status: 'verified',
        closure: 'candidate',
        closureReason: 'evidence_body_existence_not_persisted',
        candidateEvidenceRefs: [{ uri: 'artifact://verified-1', trust: 'artifact', freshness: 'current', durable: true, maySupportCurrentState: true }],
      },
      {
        planId: 'plan-1',
        planVersion: 'v1',
        acceptanceId: 'check-2',
        requirementId: 'req-1',
        required: true,
        verificationOwner: 'operator_required',
        status: 'open',
        closure: 'open',
        closureReason: 'criterion_not_verified',
      },
    ],
    truncation: {
      plans: { truncated: false, omitted: 0 },
      tasks: { truncated: false, omitted: 0 },
      dependsOn: { truncated: false, omitted: 0 },
      checklist: { truncated: false, omitted: 0 },
    },
    capabilities: {
      orchestrationSubmission: { state: 'ready', plans: [] },
      evidenceExistence: { state: 'unavailable', reason: 'evidence_body_existence_not_persisted' },
    },
  };

  const checklistItems = mapWorkspaceProjectionToChecklist(projection);
  assert.equal(checklistItems.length, 2);
  assert.equal(checklistItems[0].acceptanceId, 'check-1');
  assert.equal(checklistItems[0].isCandidate, true);
  assert.equal(checklistItems[0].isVerified, false); // candidate is NOT verified acceptance
  assert.equal(checklistItems[1].acceptanceId, 'check-2');
  assert.equal(checklistItems[1].isCandidate, false);
  assert.equal(checklistItems[1].isVerified, false);
});
