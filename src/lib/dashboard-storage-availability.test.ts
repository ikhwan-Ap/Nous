// Availability truthfulness for the two operator read surfaces that consume the
// post-af65895 API. An unavailable dependency must never render as zero, blank,
// success, or a legitimate empty result, and one dead panel must not erase live ones.
//
// The repo test runner is tsx --test with no DOM library, so these are structural
// assertions over the page source — the same idiom as operator-surfaces.test.ts and
// control-room-page.test.ts. They pin the contract: a non-2xx / unavailable feed is
// rendered as a local explicit state, legitimate empty stays distinct, and one panel
// failure does not erase unrelated live panels.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const srcDir = join(process.cwd(), 'src');
const readSrc = (...parts: string[]) => readFileSync(join(srcDir, ...parts), 'utf8');

const dashboard = () => readSrc('pages', 'DashboardPage.tsx');
const storage = () => readSrc('pages', 'storage', 'index.tsx');

// ---------------------------------------------------------------------------
// Dashboard: the global gate must reflect only the service-reachability probe
// ---------------------------------------------------------------------------

test('dashboard: only the health probe can invalidate the whole page, not every feed', () => {
  const src = dashboard();
  // The old code returned an all-page error if ANY of health/projects failed; now
  // only health (the reachability probe) can. Projects degrade locally instead.
  assert.doesNotMatch(src, /healthQuery\.isError \|\| projectsQuery\.isError/);
  assert.doesNotMatch(src, /const failed = healthQuery\.isError \? healthQuery : projectsQuery/);
  assert.match(src, /if \(healthQuery\.isError\)/);
  // The loading gate must not collapse a pending non-health feed into a full skeleton.
  assert.doesNotMatch(src, /healthQuery\.isLoading \|\| projectsQuery\.isLoading/);
});

test('dashboard: a never-started feed is not reported as unavailable while pending', () => {
  const src = dashboard();
  // isLoading is false for a query that never started; only isError proves unavailability.
  // Panels must branch on isError/isSuccess, not isLoading.
  const panels = ['alertsQuery', 'auditQuery', 'tasksQuery', 'lifecycleQuery', 'graphifyQuery'];
  for (const q of panels) {
    assert.doesNotMatch(src, new RegExp(`${q}\\.isLoading`), `${q} must not branch on isLoading (false for never-started)`);
  }
});

test('dashboard: counts use isError for unavailability, never fall back to zero', () => {
  const src = dashboard();
  // An unanswered or failed count is unknown, never zero. The KPI row must distinguish
  // a successful count from an errored/pending one.
  assert.doesNotMatch(src, /projects\.length\b(?!\s*\?\?)/);
  assert.match(src, /countValue\(projectsQuery/);
  assert.match(src, /countValue\(alertsQuery/);
  assert.match(src, /countValue\(artifactsQuery/);
  assert.match(src, /countValue\(lifecycleQuery/);
  // The helper itself must treat only isError as unavailable.
  assert.match(src, /if \(query\.isError\) return 'unavailable'/);
});

test('dashboard: a legitimately absent audit ledger stays distinct from an unreadable one', () => {
  const src = dashboard();
  // af65895: 200 + ledger:'absent' is legitimate empty; 503 unreadable is unavailable.
  // The empty branch must read the ledger discriminator, not assume any empty list is absent.
  assert.match(src, /ledger\?: 'ready' \| 'absent'/);
  assert.match(src, /auditQuery\.data\?\.ledger === 'absent'/);
});

test('dashboard: one panel failure does not erase unrelated live panels', () => {
  const src = dashboard();
  // Each panel renders its own ErrorAlert locally rather than returning a page-level
  // error that aborts the whole layout. No early return after the health gate.
  const body = src.slice(src.indexOf('return ('));
  assert.match(body, /Alerts unavailable/);
  assert.match(body, /Audit log unavailable/);
  assert.match(body, /Browser adapter tasks unavailable/);
  assert.match(body, /Lifecycle overview unavailable/);
  // No page-level error return once health has answered.
  assert.doesNotMatch(body, /if \(.*\.isError\) return/);
});

test('dashboard: graphify and tasks capability badges do not conflate pending with unavailable', () => {
  const src = dashboard();
  // A never-started graphify query must read 'checking', not 'unavailable'.
  assert.match(src, /graphifyQuery\.isError \? 'unavailable'/);
  assert.match(src, /graphify === null \? 'checking'/);
  assert.match(src, /tasksQuery\.isError \? 'unavailable'/);
  assert.match(src, /tasks === null \? 'checking'/);
});

test('dashboard keeps exactly one document h1', () => {
  const src = dashboard();
  assert.equal((src.match(/<h1[\s>]/g) ?? []).length, 1);
  assert.match(src, /id="orientation-heading"/);
  assert.match(src, /aria-labelledby="orientation-heading"/);
});

// ---------------------------------------------------------------------------
// Storage: per-panel ownership, no all-or-nothing gate
// ---------------------------------------------------------------------------

test('storage: no all-or-nothing loading or error gate erases live panels', () => {
  const src = storage();
  // The old code returned a single skeleton or error for the whole page; now each
  // feed owns its panel so one failure cannot erase the rest.
  assert.doesNotMatch(src, /const isLoading = controlQuery\.isLoading \|\| auditQuery\.isLoading \|\| summaryQuery\.isLoading/);
  assert.doesNotMatch(src, /const isError = controlQuery\.isError \|\| summaryQuery\.isError/);
  assert.doesNotMatch(src, /if \(isError\) return/);
  assert.doesNotMatch(src, /if \(isLoading\) return/);
});

test('storage: an unavailable summary is explicit, never zeroed counts', () => {
  const src = storage();
  // A failed summaryQuery must surface a local error, not render zero counts silently.
  assert.match(src, /summaryQuery\.isError/);
  assert.match(src, /Storage counts unavailable/);
  // Counts must go through the unavailable helper, not bare ?? '—' (which hides errors).
  assert.match(src, /unavailable\(summaryQuery/);
});

test('storage: an unavailable control-room feed is explicit, never a false NO or zero backups', () => {
  const src = storage();
  assert.match(src, /controlQuery\.isError/);
  assert.match(src, /Install inspection unavailable/);
  // Install flags must go through the unavailable helper so a dead feed reads
  // 'Unavailable', not a false NO or 0.
  assert.match(src, /unavailable\(controlQuery/);
  // The old zero-fallback for backup count must be gone.
  assert.doesNotMatch(src, /\?\.backup\?\.count \?\? 0/);
});

test('storage: an unavailable health probe is explicit, not a bare unknown status', () => {
  const src = storage();
  // The old code rendered health?.status || 'unknown', which hides a failed probe
  // behind an "unknown" badge indistinguishable from a pending one.
  assert.doesNotMatch(src, /health\?\.status \|\| 'unknown'/);
  assert.match(src, /healthQuery\.isError/);
  assert.match(src, /Health Unavailable/);
  assert.match(src, /healthQuery\.isSuccess/);
});

test('storage: an unreadable audit ledger is explicit, not silently omitted', () => {
  const src = storage();
  // af65895: 503 unreadable is unavailable; 200 + ledger:'absent' is legitimate empty.
  // The audit panel must branch on error vs empty vs data, not hide behind events.length > 0.
  assert.match(src, /ledger\?: 'ready' \| 'absent'/);
  assert.match(src, /auditQuery\.isError \?/);
  assert.match(src, /Audit events unavailable/);
  // A legitimate empty ledger must be stated, not hidden.
  assert.match(src, /auditQuery\.data\.ledger === 'absent'/);
});

test('storage: counts never fall back to zero on an unavailable feed', () => {
  const src = storage();
  // The KPI row and storage table must route through the unavailable helper.
  for (const field of ['sessions', 'riskLogs', 'feedback', 'alerts', 'auditEvents']) {
    assert.doesNotMatch(src, new RegExp(`dbCounts\\.${field} \\?\\? '—'`), `${field} must not use a bare ?? fallback that hides an errored feed`);
    assert.doesNotMatch(src, new RegExp(`fileCounts\\.${field} \\?\\? '—'`), `${field} must not use a bare ?? fallback that hides an errored feed`);
  }
  assert.match(src, /unavailable\(summaryQuery, dbCounts\.sessions\)/);
  assert.match(src, /unavailable\(summaryQuery, fileCounts\.auditEvents\)/);
});

test('storage: one panel failure does not erase unrelated live panels', () => {
  const src = storage();
  const body = src.slice(src.indexOf('return ('));
  // Live DB counts, install flags, and the schema cards must all render regardless
  // of whether the health or audit feed failed.
  assert.match(body, /Project Runtime Storage/);
  assert.match(body, /Nous Install/);
  assert.match(body, /Database Tables/);
  assert.match(body, /File Storage/);
  // Each failed feed gets a local ErrorAlert, not a page-level abort.
  assert.match(body, /Storage counts unavailable/);
  assert.match(body, /Install inspection unavailable/);
  assert.doesNotMatch(body, /return <ErrorAlert/);
});

test('storage: pending audit query is not reported as unavailable', () => {
  const src = storage();
  // The audit panel must branch on isError/isSuccess, not isLoading.
  assert.doesNotMatch(src, /auditQuery\.isLoading/);
});

test('storage defers its document heading to the shell header', () => {
  const src = storage();
  // ROUTES_WITH_PAGE_HEADING excludes /storage, so the page must not render its own h1.
  assert.equal((src.match(/<h1[\s>]/g) ?? []).length, 0);
});

// ---------------------------------------------------------------------------
// No fixture fallback, no new mutation — both surfaces stay read-only
// ---------------------------------------------------------------------------

test('neither surface falls back to fixture or placeholder data', () => {
  for (const source of [dashboard(), storage()]) {
    for (const token of ['fixture', 'mockData', 'sampleData', 'placeholderData', 'FIXTURE']) {
      assert.equal(source.includes(token), false, `page must not contain "${token}"`);
    }
    assert.doesNotMatch(source, /useMutation/);
    assert.doesNotMatch(source, /method:\s*'(POST|PUT|PATCH|DELETE)'/);
  }
});

test('neither surface leaks raw backend failure text', () => {
  // Both pages must route failures through describeApiFailure, which maps to bounded
  // stable messages, rather than reading error.message directly.
  for (const source of [dashboard(), storage()]) {
    assert.doesNotMatch(source, /\.error\?\.message/);
    assert.match(source, /describeApiFailure/);
  }
});

// ---------------------------------------------------------------------------
// The af65895 contract: a per-table DB failure returns null, not undefined or 0.
// A null count must render as an unknown marker, never the literal text "null".
// ---------------------------------------------------------------------------

test('storage: a null count from a per-table DB failure renders as unknown, never "null"', () => {
  const src = storage();
  // The unavailable helper must treat null and undefined identically as unknown.
  assert.doesNotMatch(src, /value !== undefined/);
  assert.match(src, /value != null/);
  // The summary interface must model the backend's null, so TypeScript catches it.
  assert.match(src, /sessions\?: number \| null/);
});

test('dashboard: countValue treats null as unknown, never "null"', () => {
  const src = dashboard();
  assert.doesNotMatch(src, /count !== undefined/);
  assert.match(src, /count != null/);
});
