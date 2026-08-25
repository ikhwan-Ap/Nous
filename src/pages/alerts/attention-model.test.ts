/**
 * Attention surface model (v15 mockup: Queue / Map + bounded detail drawer).
 *
 * The mockup's queue shows Issue / Source / Age / Authority / State and opens a
 * drawer with "Task / run", "Blocked by", "Expected evidence", "Current
 * pointer", "Ranked because", "Next safe action".
 *
 * The live contract is architecture/src/routes/alerts-routes.ts →
 * { alerts: Alert[] } where Alert carries only:
 *   id, severity, status, source, event_type, summary, detail, created_at,
 *   acknowledged_by
 *
 * So authority, expected evidence, pointer, and next action are NOT projected
 * and must render as explicit unavailable rows — never invented. This suite
 * pins that boundary.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import type { Alert } from '../../types';
import {
  ATTENTION_UNAVAILABLE,
  ATTENTION_VIEWS,
  attentionDrawer,
  attentionMap,
  attentionQueue,
  formatAge,
} from './attention-model';
import { MATERIAL_SYMBOLS } from '../../components/shared/MaterialSymbol';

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

const NOW = new Date('2026-08-20T10:10:00.000Z').getTime();

/** attentionDrawer returns null for no selection; these cases always pass one. */
const drawerOf = (alert: Alert, now = NOW) => {
  const drawer = attentionDrawer(alert, now);
  assert.ok(drawer, 'a selected alert must yield a drawer');
  return drawer;
};

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

test('the two v15 attention views are offered, Queue first', () => {
  assert.deepEqual(ATTENTION_VIEWS.map((v) => v.key), ['queue', 'map']);
  const names = Object.keys(MATERIAL_SYMBOLS);
  for (const view of ATTENTION_VIEWS) {
    assert.ok(names.includes(view.icon), `${view.key} icon "${view.icon}" is not vendored`);
  }
});

// ---------------------------------------------------------------------------
// Queue rows: only live DTO fields
// ---------------------------------------------------------------------------

test('a queue row carries the live issue, source, and state from the DTO', () => {
  const [r] = attentionQueue([alert()], NOW);
  assert.equal(r.id, 'alert-1');
  assert.equal(r.title, 'Evidence anchor stale');
  assert.equal(r.source, 'projection');
  assert.equal(r.status, 'open');
  assert.equal(r.severity, 'high');
  // event_type is a real DTO field and may be shown; detail is the sub-line.
  assert.equal(r.subline, 'Run 31 no longer matches current source digest');
});

test('a row with no detail falls back to the event type, never to invented prose', () => {
  const [r] = attentionQueue([alert({ detail: undefined, event_type: 'worker_paused' })], NOW);
  assert.equal(r.subline, 'worker_paused');
  const [bare] = attentionQueue([alert({ detail: undefined, event_type: undefined })], NOW);
  assert.equal(bare.subline, null, 'with neither field there is simply no sub-line');
});

test('authority is unavailable because the alert DTO projects no owner', () => {
  const [r] = attentionQueue([alert()], NOW);
  // The mockup shows "agent · review" / "operator · you". No such field exists.
  assert.equal(r.authority, ATTENTION_UNAVAILABLE);
});

test('an acknowledged alert names its acknowledger, which the DTO does carry', () => {
  const [r] = attentionQueue([alert({ status: 'acknowledged', acknowledged_by: 'ops' })], NOW);
  assert.equal(r.acknowledgedBy, 'ops');
  const [open] = attentionQueue([alert()], NOW);
  assert.equal(open.acknowledgedBy, null);
});

test('rows are ranked by severity then recency, matching the ranked queue', () => {
  const rows = attentionQueue(
    [
      alert({ id: 'low', severity: 'low', created_at: '2026-08-20T10:09:00.000Z' }),
      alert({ id: 'crit', severity: 'critical', created_at: '2026-08-20T09:00:00.000Z' }),
      alert({ id: 'high', severity: 'high', created_at: '2026-08-20T10:00:00.000Z' }),
    ],
    NOW,
  );
  assert.deepEqual(rows.map((r) => r.id), ['crit', 'high', 'low']);
});

test('severity icons are vendored and distinct per severity', () => {
  const names = Object.keys(MATERIAL_SYMBOLS);
  const rows = attentionQueue(
    (['critical', 'high', 'medium', 'low'] as const).map((s, i) => alert({ id: `a${i}`, severity: s })),
    NOW,
  );
  for (const r of rows) assert.ok(names.includes(r.icon), `${r.severity} icon not vendored`);
});

// ---------------------------------------------------------------------------
// Age
// ---------------------------------------------------------------------------

test('age is measured from the recorded timestamp and never renders NaN', () => {
  assert.equal(formatAge('2026-08-20T10:08:00.000Z', NOW), '2m');
  assert.equal(formatAge('2026-08-20T08:10:00.000Z', NOW), '2h');
  // A malformed or absent timestamp is not an age.
  assert.equal(formatAge('not-a-date', NOW), ATTENTION_UNAVAILABLE);
  assert.equal(formatAge(undefined as unknown as string, NOW), ATTENTION_UNAVAILABLE);
  assert.doesNotMatch(formatAge('nonsense', NOW), /NaN/);
});

// ---------------------------------------------------------------------------
// Map projection
// ---------------------------------------------------------------------------

test('the map projects the same alerts grouped by source, with real counts', () => {
  const map = attentionMap([
    alert({ id: '1', source: 'projection' }),
    alert({ id: '2', source: 'projection' }),
    alert({ id: '3', source: 'worker' }),
  ]);
  assert.equal(map.total, 3);
  assert.equal(map.nodes.find((n) => n.label === 'projection')?.count, 2);
  assert.equal(map.nodes.find((n) => n.label === 'worker')?.count, 1);
});

test('the map declares that no blocker or evidence edge is projected', () => {
  const map = attentionMap([alert()]);
  // The mockup draws task → blocked by → evidence. The alerts contract carries
  // no task, blocker, or evidence reference, so those edges cannot be drawn.
  assert.equal(map.edgesAvailable, false);
  assert.match(map.note, /not projected|unavailable|no .*(task|blocker|evidence)/i);
});

// ---------------------------------------------------------------------------
// Drawer: bounded, live-only
// ---------------------------------------------------------------------------

test('the drawer shows live alert facts and marks unprojected ones unavailable', () => {
  const drawer = drawerOf(alert({ acknowledged_by: undefined }));
  const byLabel = (l: string) => drawer.facts.find((f) => f.label === l);
  assert.equal(byLabel('Alert ID')?.value, 'alert-1');
  assert.equal(byLabel('Source')?.value, 'projection');
  assert.equal(byLabel('Event type')?.value, 'evidence_stale');
  // Mockup fields with no backing column must say so rather than be invented.
  for (const label of ['Task / run', 'Expected evidence', 'Current pointer', 'Next safe action']) {
    assert.equal(byLabel(label)?.value, ATTENTION_UNAVAILABLE, `${label} must be explicitly unavailable`);
    assert.equal(byLabel(label)?.available, false);
  }
});

test('the drawer never fabricates a ranking rationale beyond the real fields', () => {
  const drawer = drawerOf(alert());
  const ranked = drawer.facts.find((f) => f.label === 'Ranked because');
  // Ranking IS computed here (severity + recency), so it may be explained — but
  // only in terms of the two fields that actually drove it.
  assert.ok(ranked, 'ranking is derived locally and may be explained');
  assert.match(ranked.value, /severity|high/i);
  assert.doesNotMatch(ranked.value, /impact score|priority \d|SLA/i);
});

test('the drawer reports the generic detail field only when present', () => {
  // Labelled "Detail", not "Blocked by": the alerts contract stores free text
  // with no causal meaning, so naming it a blocker would assert a relationship
  // the field does not carry.
  const withDetail = drawerOf(alert());
  assert.match(withDetail.facts.find((f) => f.label === 'Detail')?.value ?? '', /digest/);
  const without = drawerOf(alert({ detail: undefined }));
  assert.equal(without.facts.find((f) => f.label === 'Detail')?.value, ATTENTION_UNAVAILABLE);
});

test('the drawer is bounded and does not dump the whole alert object', () => {
  const drawer = drawerOf(alert());
  assert.ok(drawer.facts.length <= 12, `drawer must stay bounded, got ${drawer.facts.length} rows`);
  assert.equal(drawer.title, 'Evidence anchor stale');
});

test('a null selection yields no drawer rather than an empty shell of dashes', () => {
  assert.equal(attentionDrawer(null, NOW), null);
});
