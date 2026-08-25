/**
 * Acceptance surface projections (v15 mockup: Checklist / Map + detail).
 *
 * The mockup splits checks into an "Automated gate · agent evidence required"
 * group and an "Operator gate · manual, fail-closed" group, and offers a Map of
 * the same checkpoint projection.
 *
 * The live contract is the smoke summary + checklist v2 DTO. It projects no
 * owner/authority field, so:
 *   - agent-vs-operator ownership may only be asserted where the DTO's own
 *     shape proves it (a section signoff IS operator authority);
 *   - a manual check is fail-closed: never PASS without a recorded decision;
 *   - the mutable Markdown checklist stays "Manual release checks", not a
 *     canonical acceptance DAG.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import type { SmokeChecklistV2, SmokeSummaryResponse, SmokeRoute } from '../../types';
import {
  ACCEPTANCE_VIEWS,
  UNAVAILABLE,
  acceptanceGroups,
  acceptanceMap,
  buildSmokeGates,
  manualReleaseChecks,
} from './smoke-gates';
import { MATERIAL_SYMBOLS } from '../../components/shared/MaterialSymbol';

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

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

test('the two v15 acceptance views are offered, Checklist first', () => {
  assert.deepEqual(ACCEPTANCE_VIEWS.map((v) => v.key), ['checklist', 'map']);
  const names = Object.keys(MATERIAL_SYMBOLS);
  for (const view of ACCEPTANCE_VIEWS) {
    assert.ok(names.includes(view.icon), `${view.key} icon "${view.icon}" is not vendored`);
  }
});

// ---------------------------------------------------------------------------
// Grouping: automated vs manual, with honest ownership
// ---------------------------------------------------------------------------

test('checks are grouped into an automated gate and a manual fail-closed gate', () => {
  const groups = acceptanceGroups(buildSmokeGates({ summary: summary(), checklist: checklist() }));
  assert.equal(groups.length, 2);
  const [automated, manual] = groups;
  assert.match(automated.label, /automated/i);
  assert.match(manual.label, /manual|operator/i);
  assert.match(manual.label, /fail-closed/i, 'the manual gate must state that it fails closed');
  assert.equal(manual.manual, true);
  assert.equal(automated.manual, false);
});

test('the operator sign-off check lands in the manual group and is marked manual', () => {
  const groups = acceptanceGroups(buildSmokeGates({ checklist: checklist() }));
  const manual = groups.find((g) => g.manual);
  const signoff = manual?.gates.find((g) => g.id === 'operator-signoff');
  assert.ok(signoff, 'operator sign-off is an operator-authority check');
  assert.equal(signoff.manualRequired, true,
    'a sign-off is manual by its own DTO shape, not by inference');
});

test('an unrecorded manual check is fail-closed and never reads PASS', () => {
  const groups = acceptanceGroups(buildSmokeGates({ checklist: checklist() }));
  const manual = groups.find((g) => g.manual);
  for (const gate of manual?.gates ?? []) {
    assert.notEqual(gate.state, 'pass', `${gate.id} must not pass without a recorded decision`);
    assert.doesNotMatch(gate.status, /^pass$/i);
  }
});

test('a manual check passes only on a recorded canonical operator decision', () => {
  const signed = checklist({
    sections: [{ id: 'final', title: 'Final', groups: [], signoff: { verdict: 'PASS', tester: 'ops' } }],
  });
  const manual = acceptanceGroups(buildSmokeGates({ checklist: signed })).find((g) => g.manual);
  const signoff = manual?.gates.find((g) => g.id === 'operator-signoff');
  assert.equal(signoff?.state, 'pass', 'a recorded PASS decision is real evidence');
  // The evidence discloses which section recorded the verdict, so a reader can
  // see the whole set rather than a single summarised word.
  assert.match(signoff?.currentEvidence ?? '', /final/);
  assert.match(signoff?.currentEvidence ?? '', /PASS/);
});

// ---------------------------------------------------------------------------
// Manual release checks: the mutable Markdown checklist is NOT a canonical DAG
// ---------------------------------------------------------------------------

test('the Markdown checklist is presented as manual release checks, not canonical acceptance', () => {
  const c = checklist({
    totalItems: 4,
    checkedItems: 2,
    sections: [
      { id: 's1', title: 'Boot', groups: [{ label: 'core', items: [{ label: 'app loads', checked: true }] }] },
    ],
  });
  const manual = manualReleaseChecks(c);
  assert.equal(manual.available, true);
  assert.match(manual.title, /manual release check/i);
  assert.equal(manual.mutable, true, 'the source file is operator-editable and must say so');
  assert.match(manual.note, /mutable|edited|not .*(canonical|acceptance)/i);
  assert.equal(manual.checked, 2);
  assert.equal(manual.total, 4);
  assert.equal(manual.sections.length, 1);
});

test('manual release checks never claim acceptance closure even when fully checked', () => {
  const manual = manualReleaseChecks(checklist({ totalItems: 3, checkedItems: 3 }));
  assert.doesNotMatch(manual.note, /accepted|achievement|closes acceptance/i);
  assert.equal(manual.complete, true, 'completeness is a fact about the file, not acceptance');
});

test('an absent checklist file is unavailable rather than an empty pass', () => {
  const manual = manualReleaseChecks(undefined);
  assert.equal(manual.available, false);
  assert.equal(manual.total, 0);
  assert.equal(manual.complete, false, 'nothing recorded is never complete');
  assert.match(manual.note, /unavailable|not .*(projected|recorded)/i);
});

// ---------------------------------------------------------------------------
// Map projection of the same checkpoint
// ---------------------------------------------------------------------------

test('the acceptance map projects the same gates by state, with real counts', () => {
  const model = buildSmokeGates({
    summary: summary({ runtimeProbe: { data: { routes: { '/a': route() } } } }),
    checklist: checklist({ totalItems: 2, checkedItems: 1 }),
  });
  const map = acceptanceMap(model);
  assert.equal(map.total, model.gates.length);
  const counted = map.nodes.reduce((sum, n) => sum + n.count, 0);
  assert.equal(counted, model.gates.length, 'every gate must appear exactly once');
  assert.equal(map.nodes.find((n) => n.state === 'pass')?.count, 1);
});

test('the acceptance map declares that no task or evidence edge is projected', () => {
  const map = acceptanceMap(buildSmokeGates({}));
  // The mockup draws task → check + owner → evidence. The smoke DTO carries no
  // task pointer and no evidence reference, so those edges cannot be drawn.
  assert.equal(map.edgesAvailable, false);
  assert.match(map.note, /not projected|unavailable/i);
});

// ---------------------------------------------------------------------------
// The unprojected fields stay explicit
// ---------------------------------------------------------------------------

test('automated gates keep expected evidence and next action explicitly unavailable', () => {
  const model = buildSmokeGates({ summary: summary({ runtimeProbe: { data: { routes: { '/a': route() } } } }) });
  const gate = model.gates.find((g) => g.id === 'runtime-probe');
  assert.equal(gate?.expectedEvidence, UNAVAILABLE);
  assert.equal(gate?.nextAction, UNAVAILABLE);
  assert.equal(gate?.taskRun, UNAVAILABLE);
});
