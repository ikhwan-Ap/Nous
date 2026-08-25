/**
 * Evidence view projections (v15 mockup: Ledger / Map / Checklist).
 *
 * The v15 mockup offers three views of evidence. This suite pins the rule that
 * makes that safe: all three are projections of THE SAME canonical rows the
 * list endpoint returned. None of them may introduce a fact the contract does
 * not carry — in particular the version-lineage edge, which
 * ARTIFACT_DETAIL_SQL does not select and therefore cannot be drawn.
 *
 * Contract under test:
 *   architecture/src/routes/artifact-routes.ts
 *   architecture/src/lib/persistence/artifact-query.ts
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DASH,
  EVIDENCE_VIEWS,
  evidenceChecklist,
  evidenceMap,
  summarise,
  viewDescription,
} from './evidence-model';
import { MATERIAL_SYMBOLS } from '../../components/shared/MaterialSymbol';

const row = (over: Record<string, unknown> = {}) => ({
  id: 'artifact-1',
  artifactType: 'canonical_pointer',
  lifecycleState: 'promoted',
  digest: 'sha256:0123456789abcdef0123456789abcdef',
  sizeBytes: 2048,
  retentionUntil: null as string | null,
  createdAt: '2026-08-20T10:00:00.000Z',
  ...over,
});

// ---------------------------------------------------------------------------
// The view set itself
// ---------------------------------------------------------------------------

test('the three v15 evidence views are offered, with Ledger first', () => {
  const keys = EVIDENCE_VIEWS.map((v) => v.key);
  assert.deepEqual(keys, ['ledger', 'map', 'checklist']);
  assert.equal(EVIDENCE_VIEWS[0].key, 'ledger', 'Ledger is the default view');
  const names = Object.keys(MATERIAL_SYMBOLS);
  for (const view of EVIDENCE_VIEWS) {
    assert.ok(names.includes(view.icon), `${view.key} icon "${view.icon}" is not vendored`);
    assert.ok(view.label.trim().length > 0, `${view.key} needs a visible label`);
  }
  // Each view must be visually separable at a glance.
  const icons = EVIDENCE_VIEWS.map((v) => v.icon);
  assert.equal(new Set(icons).size, icons.length, 'view icons must be distinct');
});

test('every view describes the bounded slice, never a registry total', () => {
  const summary = summarise([row(), row({ id: 'b', lifecycleState: 'generated' })]);
  for (const view of EVIDENCE_VIEWS) {
    const desc = viewDescription(view.key, summary);
    assert.match(desc, /2/, `${view.key} description must count the rows actually returned`);
    assert.doesNotMatch(desc, /\btotal\b|\ball artifacts\b/i,
      `${view.key} must not describe the slice as a registry total`);
  }
});

// ---------------------------------------------------------------------------
// Map: a projection of the same rows, never an invented graph
// ---------------------------------------------------------------------------

test('the map projects lifecycle states actually present, with real counts', () => {
  const map = evidenceMap([
    row({ id: 'a', lifecycleState: 'promoted' }),
    row({ id: 'b', lifecycleState: 'promoted' }),
    row({ id: 'c', lifecycleState: 'superseded' }),
  ]);
  const promoted = map.nodes.find((n) => n.state === 'promoted');
  assert.equal(promoted?.count, 2, 'node counts come from the returned rows');
  assert.equal(map.nodes.find((n) => n.state === 'superseded')?.count, 1);
  // A state that is absent from the slice is not drawn as an empty node.
  assert.equal(map.nodes.some((n) => n.state === 'archived'), false);
  assert.equal(map.total, 3, 'the map total must equal the rows projected');
});

test('the map never claims a lineage edge the detail query does not select', () => {
  const map = evidenceMap([
    row({ id: 'a', lifecycleState: 'promoted' }),
    row({ id: 'b', lifecycleState: 'superseded' }),
  ]);
  // supersedes_artifact_id / corrects_artifact_id exist in the DB but never
  // leave the server, so no edge between two artifacts is knowable here.
  assert.equal(map.lineageEdgesAvailable, false);
  assert.equal(Array.isArray((map as { edges?: unknown[] }).edges), false,
    'the map must not carry an edge list it cannot source');
  assert.match(map.note, /lineage|edge/i, 'the map must say why no edge is drawn');
  assert.ok(map.note.trim().length > 20, 'the reason must be stated, not implied');
});

test('an empty slice yields an empty map rather than an illustrative one', () => {
  const map = evidenceMap([]);
  assert.deepEqual(map.nodes, []);
  assert.equal(map.total, 0);
});

// ---------------------------------------------------------------------------
// Checklist: recorded-field checks, never an acceptance verdict
// ---------------------------------------------------------------------------

test('the checklist reports which contract fields each artifact actually carries', () => {
  const [entry] = evidenceChecklist([row({ digest: 'sha256:abc', sizeBytes: 2048 })]);
  const digest = entry.checks.find((c) => c.label === 'Digest');
  assert.equal(digest?.recorded, true, 'a present digest is recorded');
  assert.notEqual(digest?.value, DASH);
  const size = entry.checks.find((c) => c.label === 'Size');
  assert.equal(size?.recorded, true);
});

test('an absent field is reported as not recorded, never as a failed check', () => {
  const [entry] = evidenceChecklist([row({ digest: null, sizeBytes: null, retentionUntil: null })]);
  for (const label of ['Digest', 'Size', 'Retention']) {
    const check = entry.checks.find((c) => c.label === label);
    assert.equal(check?.recorded, false, `${label} must report as not recorded`);
    assert.equal(check?.value, DASH, `${label} must render the em dash, not a zero`);
  }
});

test('the checklist never renders a PASS or an acceptance claim', () => {
  const entries = evidenceChecklist([row(), row({ id: 'b', lifecycleState: 'generated' })]);
  for (const entry of entries) {
    assert.doesNotMatch(entry.note, /\bPASS\b|accepted|achievement/i,
      'a recorded field is not acceptance and must never read as one');
    for (const check of entry.checks) {
      assert.doesNotMatch(check.label, /\bPASS\b/i);
    }
  }
});

test('checklist entries stay bound to the row identity they were built from', () => {
  const entries = evidenceChecklist([row({ id: 'a' }), row({ id: 'b' })]);
  assert.deepEqual(entries.map((e) => e.id), ['a', 'b']);
  assert.equal(entries.length, 2, 'one entry per returned row, no synthesised extras');
});

test('checklist icons come only from the vendored set', () => {
  const names = Object.keys(MATERIAL_SYMBOLS);
  for (const entry of evidenceChecklist([row(), row({ id: 'b', lifecycleState: 'expired' })])) {
    assert.ok(names.includes(entry.icon), `${entry.id} icon "${entry.icon}" is not vendored`);
  }
});
