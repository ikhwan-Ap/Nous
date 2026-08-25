/**
 * Review follow-ups for the Attention surface and the shared view controls.
 *
 * (4) The alerts DTO's `detail` is a generic free-text field
 *     (architecture/src/routes/alerts-routes.ts slices it to 4000 chars and
 *     imposes no meaning). Labelling it "Blocked by" asserts a causal claim the
 *     field does not carry, so it must read as "Detail".
 *
 * (5) The view switches must be genuinely accessible: either a complete tab
 *     implementation (tabpanel + id/aria-controls + roving keyboard) or plain
 *     buttons with aria-pressed. Half a tab pattern — role=tab with no
 *     tabpanel and no keyboard handling — is worse than honest buttons.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Alert } from '../../types';
import { ATTENTION_UNAVAILABLE, ATTENTION_VIEWS, attentionDrawer } from './attention-model';
import { EVIDENCE_VIEWS } from '../artifacts/evidence-model';
import { ACCEPTANCE_VIEWS } from '../smoke/smoke-gates';

const srcDir = join(process.cwd(), 'src');
const read = (...parts: string[]) => readFileSync(join(srcDir, ...parts), 'utf8');

const ATTENTION = read('pages', 'alerts', 'index.tsx');
const EVIDENCE = read('pages', 'artifacts', 'index.tsx');
const ACCEPTANCE_GATES = read('pages', 'smoke', 'SmokeAcceptanceGates.tsx');

const alert = (over: Partial<Alert> = {}): Alert => ({
  id: 'alert-1',
  severity: 'high',
  status: 'open',
  source: 'projection',
  event_type: 'evidence_stale',
  summary: 'Evidence anchor stale',
  detail: 'Run 31 no longer matches current source digest',
  created_at: '2026-08-20T10:00:00.000Z',
  ...over,
});

const drawerOf = (a: Alert) => {
  const d = attentionDrawer(a, Date.now());
  assert.ok(d, 'a selected alert yields a drawer');
  return d;
};

// ---------------------------------------------------------------------------
// (4) The generic detail field is labelled generically
// ---------------------------------------------------------------------------

test('the free-text detail field is labelled Detail, not Blocked by', () => {
  const drawer = drawerOf(alert());
  const labels = drawer.facts.map((f) => f.label);
  assert.ok(labels.includes('Detail'), 'the generic field must be labelled Detail');
  assert.equal(labels.includes('Blocked by'), false,
    '"Blocked by" asserts causality the alerts contract does not record');
  assert.equal(drawer.facts.find((f) => f.label === 'Detail')?.value, alert().detail);
});

test('an absent detail is unavailable under the generic label', () => {
  const drawer = drawerOf(alert({ detail: undefined }));
  const detail = drawer.facts.find((f) => f.label === 'Detail');
  assert.equal(detail?.value, ATTENTION_UNAVAILABLE);
  assert.equal(detail?.available, false);
});

test('no drawer row claims a blocker relationship anywhere', () => {
  const drawer = drawerOf(alert());
  for (const fact of drawer.facts) {
    assert.doesNotMatch(fact.label, /blocked by/i,
      `row "${fact.label}" must not assert a blocker the contract does not record`);
  }
});

// ---------------------------------------------------------------------------
// (5) View controls are accessible in one coherent idiom
// ---------------------------------------------------------------------------

const SURFACES: [string, string][] = [
  ['attention', ATTENTION],
  ['evidence', EVIDENCE],
  ['acceptance', ACCEPTANCE_GATES],
];

test('view switches use the simple aria-pressed button idiom, not a half tab pattern', () => {
  for (const [name, source] of SURFACES) {
    // role=tab carries obligations: an owned tabpanel, aria-controls, and
    // arrow-key roving focus. None of that is implemented here, so the honest
    // idiom is a pressed toggle button.
    assert.doesNotMatch(source, /role=["']tab["']/,
      `${name}: role=tab requires a full tabpanel + keyboard implementation`);
    assert.doesNotMatch(source, /role=["']tablist["']/,
      `${name}: role=tablist implies tab semantics that are not implemented`);
    assert.match(source, /aria-pressed=/,
      `${name}: the view toggle must report its pressed state`);
  }
});

test('every view toggle is a real button with an explicit type', () => {
  // The toggles are rendered from a .map() over the view list, so ONE source
  // tag produces every button. Counting source tags would be counting the
  // wrong thing; what matters is that the tag that renders them is a real
  // typed button, and that the list it maps over holds more than one view.
  for (const [name, source] of SURFACES) {
    const toggles = (source.match(/<button[\s\S]*?>/g) ?? []).filter((b) => b.includes('aria-pressed'));
    assert.ok(toggles.length >= 1, `${name}: no aria-pressed view toggle found`);
    for (const toggle of toggles) {
      assert.match(toggle, /type=["']button["']/, `${name}: a view toggle must be type="button"`);
    }
    assert.match(source, /_VIEWS\.map\(/, `${name}: toggles must be rendered from the model's view list`);
  }
});

test('each surface offers more than one view to switch between', () => {
  // Proves the single mapped tag really does render a multi-option group.
  assert.ok(ATTENTION_VIEWS.length >= 2);
  assert.ok(EVIDENCE_VIEWS.length >= 2);
  assert.ok(ACCEPTANCE_VIEWS.length >= 2);
});

test('the view group carries an accessible group name', () => {
  for (const [name, source] of SURFACES) {
    assert.match(source, /aria-label=["'][^"']*view["']/i,
      `${name}: the view switch needs a group label naming what it switches`);
  }
});

test('the rendered view region is labelled so the toggle target is announced', () => {
  for (const [name, source] of SURFACES) {
    assert.match(source, /aria-live=|aria-label=/,
      `${name}: the switched region must be identifiable`);
  }
});

// ---------------------------------------------------------------------------
// The attention drawer control still points at the region it opens
// ---------------------------------------------------------------------------

test('the attention queue row still reports expansion against a real region id', () => {
  assert.match(ATTENTION, /aria-expanded=/, 'the row control reports expanded state');
  const controls = ATTENTION.match(/aria-controls=["']([^"']+)["']/);
  assert.ok(controls, 'the row control must point at a region');
  assert.match(ATTENTION, new RegExp(`id=["']${controls[1]}["']`),
    'aria-controls must reference an element that actually exists');
});
