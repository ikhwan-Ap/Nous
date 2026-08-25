import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { UNAVAILABLE, buildSmokeGates, type SmokeGate } from './smoke-gates';
import type { SmokeSummaryResponse, SmokeChecklistV2, SmokeRoute } from '../../types';

const srcDir = join(process.cwd(), 'src');
const readAcceptancePage = () =>
  readFileSync(join(srcDir, 'pages', 'smoke', 'SmokeAcceptanceGates.tsx'), 'utf8');

const route = (over: Partial<SmokeRoute> = {}): SmokeRoute => ({
  apiCallCount: 1,
  apiErrors: [],
  pageErrors: [],
  routeContentReady: true,
  pickerStuck: false,
  ...over,
});

const summary = (over: Partial<SmokeSummaryResponse> = {}): SmokeSummaryResponse => ({ ...over });

const checklist = (over: Partial<SmokeChecklistV2> = {}): SmokeChecklistV2 => ({
  path: '/checklist.md',
  exists: true,
  mtime: null,
  totalItems: 0,
  checkedItems: 0,
  sections: [],
  ...over,
});

const byId = (gates: SmokeGate[], id: string): SmokeGate => {
  const g = gates.find((x) => x.id === id);
  assert.ok(g, `expected gate ${id}`);
  return g;
};

test('empty input yields four gates, none passing, no verdict', () => {
  const model = buildSmokeGates({});
  assert.equal(model.gates.length, 4);
  assert.equal(model.passed, 0);
  assert.equal(model.verdict, null);
});

test('runtime gate is unavailable (not pass) when no routes projected', () => {
  const g = byId(buildSmokeGates({ summary: summary() }).gates, 'runtime-probe');
  assert.equal(g.state, 'pending');
  assert.equal(g.status, 'unavailable');
  assert.equal(g.currentEvidence, UNAVAILABLE);
  assert.notEqual(g.state, 'pass');
});

test('runtime gate passes only when every route is clean, with route evidence', () => {
  const s = summary({
    runtimeProbe: {
      path: '/probe.json',
      data: { routes: { '/a': route(), '/b': route() } },
    },
  });
  const g = byId(buildSmokeGates({ summary: s }).gates, 'runtime-probe');
  assert.equal(g.state, 'pass');
  assert.equal(g.status, 'verified');
  assert.match(g.currentEvidence, /2\/2 routes ready/);
  assert.match(g.currentEvidence, /\/probe\.json/);
});

test('runtime gate is blocked (never pass) when a route reports errors', () => {
  const s = summary({
    runtimeProbe: {
      data: { routes: { '/a': route(), '/b': route({ pageErrors: [{ message: 'x' }] }) } },
    },
  });
  const g = byId(buildSmokeGates({ summary: s }).gates, 'runtime-probe');
  assert.equal(g.state, 'blocked');
  assert.notEqual(g.state, 'pass');
  assert.match(g.currentEvidence, /1\/2 routes ready/);
});

test('runtime gate is blocked when a route picker is stuck', () => {
  const s = summary({ runtimeProbe: { data: { routes: { '/a': route({ pickerStuck: true }) } } } });
  const g = byId(buildSmokeGates({ summary: s }).gates, 'runtime-probe');
  assert.equal(g.state, 'blocked');
});

test('verdict gate: no judge means unavailable, not pass', () => {
  const g = byId(buildSmokeGates({ summary: summary() }).gates, 'judge-verdict');
  assert.equal(g.status, 'unavailable');
  assert.equal(g.currentEvidence, UNAVAILABLE);
  assert.notEqual(g.state, 'pass');
});

test('verdict gate: a recorded PASS is candidate/pending, never pass', () => {
  const s = summary({ judge: { exists: true, path: '/judge.json', data: { verdict: 'PASS', confidence: 0.9 } } });
  const model = buildSmokeGates({ summary: s });
  const g = byId(model.gates, 'judge-verdict');
  assert.equal(model.verdict, 'PASS');
  assert.equal(g.state, 'pending');
  assert.equal(g.status, 'candidate');
  assert.notEqual(g.state, 'pass');
  assert.match(g.currentEvidence, /verdict PASS/);
  assert.match(g.currentEvidence, /confidence 0\.9/);
});

test('verdict gate: a recorded FAIL blocks acceptance', () => {
  const s = summary({ judge: { exists: true, data: { verdict: 'FAIL' } } });
  const g = byId(buildSmokeGates({ summary: s }).gates, 'judge-verdict');
  assert.equal(g.state, 'blocked');
  assert.equal(g.status, 'fail');
});

test('checklist gate discloses counts but never passes, since the source is hand-edited', () => {
  // The Markdown file is mutable and operator-edited, so ticking every box is
  // an operator claim rather than agent evidence. It fails closed.
  const g = byId(
    buildSmokeGates({ checklist: checklist({ totalItems: 3, checkedItems: 3 }) }).gates,
    'checklist'
  );
  assert.notEqual(g.state, 'pass');
  assert.equal(g.manualRequired, true);
  assert.match(g.currentEvidence, /3\/3 items/);
});

test('checklist gate is pending (not pass) when items remain', () => {
  const g = byId(
    buildSmokeGates({ checklist: checklist({ totalItems: 3, checkedItems: 1 }) }).gates,
    'checklist'
  );
  assert.equal(g.state, 'pending');
  assert.notEqual(g.state, 'pass');
});

test('checklist gate is unavailable when no items projected', () => {
  const g = byId(buildSmokeGates({ checklist: checklist({ totalItems: 0 }) }).gates, 'checklist');
  assert.equal(g.status, 'unavailable');
  assert.equal(g.currentEvidence, UNAVAILABLE);
});

test('signoff gate is blocked/required when no sign-off is recorded and unprojected fields are explicit', () => {
  const g = byId(buildSmokeGates({ checklist: checklist() }).gates, 'operator-signoff');
  assert.equal(g.state, 'blocked');
  assert.equal(g.status, 'required');
  // A sign-off is manual by the shape of its own DTO field (section.signoff is
  // an operator-written record), so manualRequired is a known true rather than
  // an unprojected null. The AUTHORITY behind it is still not projected.
  assert.equal(g.manualRequired, true);
  assert.equal(g.authority, UNAVAILABLE);
  assert.equal(g.expectedEvidence, UNAVAILABLE);
  assert.equal(g.nextAction, UNAVAILABLE);
  assert.equal(g.currentEvidence, 'None provided');
});

test('signoff gate passes only on a recorded PASS decision', () => {
  const c = checklist({
    sections: [
      { id: 'final', title: 'Final', groups: [], signoff: { verdict: 'PASS', tester: 'me', date: '2026-08-21' } },
    ],
  });
  const g = byId(buildSmokeGates({ checklist: c }).gates, 'operator-signoff');
  assert.equal(g.state, 'pass');
  assert.equal(g.status, 'signed');
  // Evidence now discloses every recorded verdict by section, so a later
  // BLOCKED cannot hide behind an earlier PASS. See signoff-aggregation.test.ts.
  assert.match(g.currentEvidence, /final/);
  assert.match(g.currentEvidence, /PASS/);
});

test('signoff gate is blocked on a recorded BLOCKED decision', () => {
  const c = checklist({
    sections: [{ id: 'final', title: 'Final', groups: [], signoff: { verdict: 'BLOCKED' } }],
  });
  const g = byId(buildSmokeGates({ checklist: c }).gates, 'operator-signoff');
  assert.equal(g.state, 'blocked');
});

test('model tallies pass/pending/blocked counts consistently', () => {
  const s = summary({
    runtimeProbe: { data: { routes: { '/a': route() } } },
    judge: { exists: true, data: { verdict: 'FAIL' } },
  });
  const c = checklist({ totalItems: 2, checkedItems: 1 });
  const model = buildSmokeGates({ summary: s, checklist: c });
  assert.equal(model.passed + model.pending + model.blocked, model.gates.length);
  assert.equal(model.passed, 1);
  assert.ok(model.blocked >= 2);
});

// Page wiring: the Acceptance surface must consume the model and Radix Dialog,
// and must never render a bare PASS badge without going through gate state.
test('acceptance page consumes the pure model and an accessible dialog', () => {
  const page = readAcceptancePage();
  assert.match(page, /buildSmokeGates/);
  assert.match(page, /Dialog/);
  assert.match(page, /DialogContent/);
  assert.match(page, /SolidBadge/);
  assert.match(page, /Expected evidence/);
  assert.match(page, /Current evidence/);
  assert.match(page, /Next action/);
});
