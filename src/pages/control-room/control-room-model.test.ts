import test from 'node:test';
import assert from 'node:assert/strict';
import { buildControlRoomModel, type ControlRoomInput } from './control-room-model';

const base = (): ControlRoomInput => ({
  health: { data: { safe: true, status: 'ok' } },
  projects: { data: { projects: [{ slug: 'hermes', label: 'Hermes' }] } },
  sessions: { data: { sessions: [] } },
  audit: { data: { events: [] } },
  risk: { data: { logs: [] } },
  graphify: { data: { available: false } },
  lifecycle: {
    data: {
      state: 'ready',
      overview: {
        projectSlug: 'hermes',
        projectId: 'project-1',
        cursor: { lastEventId: '42', updatedAt: '2026-08-22T09:59:00.000Z' },
        planCount: 1,
        plans: [],
        tasks: { total: 3, byStatus: { started: 1, blocked: 1, completed: 1 }, open: [] },
        mainResume: null,
        coordinator: { status: 'none' },
        capabilities: {
          ratifiedDecisions: 'unavailable',
          evidenceVerification: 'unavailable',
          workerLastRun: 'unavailable',
        },
      },
    },
  },
});

test('buildControlRoomModel maps live contracts without inventing acceptance', () => {
  const model = buildControlRoomModel(base(), new Date('2026-08-22T10:00:00.000Z'));
  assert.deepEqual(model.kpis.map(({ label, value }) => [label, value]), [
    ['Safety', 'OK'], ['Projects', 1], ['Sessions', 0], ['Open tasks', 2], ['Blocked', 1],
  ]);
  assert.equal(model.sections[0].delivery, 'live-wired');
  assert.equal(model.sections[0].items.slice(1).every((entry) => entry.state === 'unavailable'), true);
  assert.equal(model.sections.some((section) => section.delivery === 'accepted'), false);
});

test('missing endpoint data stays unavailable instead of becoming zero', () => {
  const input = base();
  input.projects = {};
  input.sessions = { error: 'offline' };
  const model = buildControlRoomModel(input);
  assert.equal(model.kpis.find((item) => item.label === 'Projects')?.value, null);
  assert.equal(model.kpis.find((item) => item.label === 'Projects')?.state, 'unavailable');
  assert.equal(model.kpis.find((item) => item.label === 'Sessions')?.value, null);
  assert.equal(model.kpis.find((item) => item.label === 'Sessions')?.state, 'error');
});

test('projection unavailable and stale remain explicit', () => {
  const unavailable = base();
  unavailable.lifecycle = { data: { state: 'unavailable', reason: 'projection_missing' } };
  assert.equal(buildControlRoomModel(unavailable).sections[0].state, 'unavailable');

  const stale = base();
  if (stale.lifecycle.data?.state === 'ready') {
    stale.lifecycle.data.overview.cursor.updatedAt = '2026-08-22T09:00:00.000Z';
  }
  assert.equal(
    buildControlRoomModel(stale, new Date('2026-08-22T10:00:00.000Z')).sections[0].state,
    'stale',
  );
});

test('only bounded project and graphify operations advertise mutation', () => {
  const items = buildControlRoomModel(base()).sections.flatMap((section) => section.items);
  assert.deepEqual(
    items.filter((entry) => entry.mutationAllowed).map((entry) => entry.label),
    ['Project switch and import', 'Graphify structure'],
  );
});
