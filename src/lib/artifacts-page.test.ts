/**
 * Evidence (artifacts) page contract tests.
 *
 * Two layers:
 *
 *   1. UNIT tests over the pure view model in
 *      src/pages/artifacts/evidence-model.ts — the honesty rules (absent stays
 *      absent, malformed is not a measurement, unbacked capabilities are
 *      declared unavailable) are executable here rather than only asserted as
 *      source text.
 *
 *   2. SOURCE-TEXT guards over src/pages/artifacts/index.tsx (the established
 *      frontend-test convention in this repo: node:test + readFileSync, see
 *      operator-surfaces.test.ts). These pin behaviour that cannot be reached
 *      without a DOM: no raw backend error, no invented value, no stale
 *      cross-project detail, no unsupported mutation.
 *
 * The contract under test is the LIVE backend surface in
 * architecture/src/routes/artifact-routes.ts +
 * architecture/src/lib/persistence/artifact-query.ts, not the frozen pointer
 * contract doc. Where the endpoint does not expose a field (url, promotedAt,
 * the supersedes/corrects lineage edges), the page must not invent it.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  DASH,
  LIST_LIMIT,
  UNAVAILABLE_CAPABILITIES,
  detailFacts,
  digestAlgorithmLabel,
  formatBytes,
  formatDate,
  historyEntries,
  lineageNote,
  retentionInfo,
  shortDigest,
  shortId,
  stateIcon,
  stateVariant,
  summarise,
} from '../pages/artifacts/evidence-model';
import { MATERIAL_SYMBOLS } from '../components/shared/MaterialSymbol';

const srcDir = join(process.cwd(), 'src');
const readSrc = (...parts: string[]) => readFileSync(join(srcDir, ...parts), 'utf8');

const PAGE = readSrc('pages', 'artifacts', 'index.tsx');
const MODEL = readSrc('pages', 'artifacts', 'evidence-model.ts');

// ---------------------------------------------------------------------------
// Model: absent and malformed values never become measurements
// ---------------------------------------------------------------------------

test('formatBytes renders a real measurement and refuses a non-measurement', () => {
  assert.equal(formatBytes(0), '0 B', 'zero is a legitimate measured size');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.00 MB');
  // Absence and malformed input are NOT zero: rendering "0 B" would assert an
  // empty artifact the registry never measured.
  for (const bad of [null, undefined, NaN, Infinity, -1]) {
    assert.equal(formatBytes(bad as number), DASH, `${String(bad)} must render as the em dash`);
  }
});

test('retentionInfo never renders NaN and flags urgency honestly', () => {
  assert.deepEqual(retentionInfo(null), { label: DASH, tone: 'none' });
  assert.deepEqual(retentionInfo(''), { label: DASH, tone: 'none' });
  // A malformed timestamp is a parse failure, not a deadline. It must not
  // surface as "NaNd left".
  const malformed = retentionInfo('not-a-date');
  assert.equal(malformed.label, DASH);
  assert.equal(malformed.tone, 'none');
  assert.doesNotMatch(malformed.label, /NaN/);

  const past = retentionInfo(new Date(Date.now() - 86_400_000).toISOString());
  assert.equal(past.label, 'Expired');
  assert.equal(past.tone, 'danger');

  const soon = retentionInfo(new Date(Date.now() + 2 * 86_400_000).toISOString());
  assert.equal(soon.tone, 'warning', 'a deadline inside the window is a warning');
  assert.match(soon.label, /left$/);

  const far = retentionInfo(new Date(Date.now() + 90 * 86_400_000).toISOString());
  assert.equal(far.tone, 'neutral', 'a distant deadline is not an alarm');
});

test('shortId and shortDigest keep identity while shortening', () => {
  assert.equal(shortId(null), DASH);
  assert.equal(shortId('   '), DASH);
  assert.equal(shortId('abc'), 'abc', 'a short id is returned whole, not truncated');
  assert.equal(shortId('0123456789abcdef'), '0123456789ab…');
  // A digest is compared by both ends; a head-only truncation would make two
  // different digests look identical.
  const digest = 'sha256:0123456789abcdef0123456789abcdef';
  const short = shortDigest(digest);
  assert.match(short, /^sha256:01234/);
  assert.match(short, /cdef$/, 'the tail must survive so two digests stay distinguishable');
  assert.equal(shortDigest(null), DASH);
});

test('formatDate refuses an unparseable timestamp', () => {
  assert.equal(formatDate(null), DASH);
  assert.equal(formatDate('nonsense'), DASH);
  assert.notEqual(formatDate('2026-08-24T10:00:00.000Z'), DASH);
});

test('digestAlgorithmLabel drops a version with no algorithm to stand on', () => {
  assert.equal(digestAlgorithmLabel('sha256', '1'), 'sha256 v1');
  assert.equal(digestAlgorithmLabel('sha256', null), 'sha256');
  // A bare version number is meaningless on its own and must not be rendered.
  assert.equal(digestAlgorithmLabel(null, '1'), DASH);
  assert.equal(digestAlgorithmLabel(null, null), DASH);
});

// ---------------------------------------------------------------------------
// Model: state presentation is semantic and bounded to the vendored icon set
// ---------------------------------------------------------------------------

test('stateVariant colours known states and refuses to guess unknown ones', () => {
  assert.equal(stateVariant('promoted'), 'success');
  assert.equal(stateVariant('released'), 'success');
  assert.equal(stateVariant('generated'), 'info');
  assert.equal(stateVariant('expired'), 'danger');
  assert.equal(stateVariant('stale'), 'warning');
  assert.equal(stateVariant('superseded'), 'neutral');
  // A state this build does not know must not be painted as success or danger.
  assert.equal(stateVariant('some_future_state'), 'neutral');
  assert.equal(stateVariant(null), 'neutral');
});

test('stateIcon only ever names a locally vendored Material Symbol', () => {
  const names = Object.keys(MATERIAL_SYMBOLS);
  for (const state of ['promoted', 'expired', 'generated', 'superseded', 'unknown', null]) {
    const icon = stateIcon(state);
    assert.ok(names.includes(icon), `stateIcon(${String(state)}) returned "${icon}", which is not vendored`);
  }
});

test('lineageNote reads currency from the state string without naming a predecessor', () => {
  assert.equal(lineageNote('superseded'), 'Retired predecessor version');
  assert.equal(lineageNote('promoted'), 'Current version');
  assert.equal(lineageNote('generated'), null);
  // The note must never claim WHICH artifact it supersedes: the detail SQL does
  // not select supersedes_artifact_id, so that edge is not knowable here.
  assert.doesNotMatch(String(lineageNote('superseded')), /\bEV-|\bid\b|→/);
});

// ---------------------------------------------------------------------------
// Model: the summary describes the returned slice, never the registry
// ---------------------------------------------------------------------------

test('summarise counts only rows actually returned and marks the bounded slice', () => {
  const rows = [
    { lifecycleState: 'promoted', retentionUntil: null },
    { lifecycleState: 'promoted', retentionUntil: null },
    { lifecycleState: 'expired', retentionUntil: null },
  ];
  const summary = summarise(rows);
  assert.equal(summary.shown, 3);
  assert.equal(summary.bounded, false, 'a short slice is not capped');
  const promoted = summary.states.find((s) => s.state === 'promoted');
  assert.equal(promoted?.count, 2);
  assert.equal(promoted?.variant, 'success');
  // Absent states are not listed with a zero: the page shows what came back.
  assert.equal(summary.states.some((s) => s.state === 'archived'), false);
});

test('summarise flags a full page as bounded so it cannot read as a total', () => {
  const rows = Array.from({ length: LIST_LIMIT }, () => ({ lifecycleState: 'generated', retentionUntil: null }));
  assert.equal(summarise(rows).bounded, true, 'a full slice may have more behind it');
});

test('summarise counts imminent retention from real deadlines only', () => {
  const rows = [
    { lifecycleState: 'promoted', retentionUntil: new Date(Date.now() + 2 * 86_400_000).toISOString() },
    { lifecycleState: 'promoted', retentionUntil: new Date(Date.now() + 400 * 86_400_000).toISOString() },
    { lifecycleState: 'promoted', retentionUntil: 'not-a-date' },
    { lifecycleState: 'promoted', retentionUntil: null },
  ];
  assert.equal(summarise(rows).expiringSoon, 1, 'only the genuine imminent deadline counts');
});

test('summarise keeps an unrecognised state visible rather than dropping it', () => {
  const summary = summarise([{ lifecycleState: 'brand_new_state', retentionUntil: null }]);
  assert.equal(summary.states.length, 1);
  assert.equal(summary.states[0].state, 'brand_new_state');
});

// ---------------------------------------------------------------------------
// Model: unbacked capabilities are declared unavailable, never illustrated
// ---------------------------------------------------------------------------

test('unbacked capabilities are declared unavailable with a contract reason', () => {
  // VERIFIED against the live backend: the lineage columns
  // (supersedes_artifact_id / corrects_artifact_id) exist in the DB but are NOT
  // selected by ARTIFACT_DETAIL_SQL and never leave the server, and no
  // acceptance-criteria source is joined to the artifact registry at all.
  //
  // The Map and Checklist VIEWS are drawn (from the returned rows), but neither
  // can carry these two facts, so both stay declared-and-unavailable.
  const keys = UNAVAILABLE_CAPABILITIES.map((c) => c.key);
  assert.deepEqual([...keys].sort(), ['acceptance', 'lineage']);
  const names = Object.keys(MATERIAL_SYMBOLS);
  for (const capability of UNAVAILABLE_CAPABILITIES) {
    assert.ok(capability.reason.trim().length > 20, `${capability.key} must explain WHY it is unavailable`);
    assert.ok(names.includes(capability.icon), `${capability.key} icon must be vendored`);
  }
});

test('page presents the unbacked capabilities as unavailable, with no sample data', () => {
  assert.match(PAGE, /UNAVAILABLE_CAPABILITIES/, 'the page must render the declared-unavailable capabilities');
  assert.match(PAGE, /Unavailable|Not available/i, 'the unavailable state must be stated in words');
  // A superseded explorer mock drew a relationship map from invented nodes and
  // the Graphify "contents" view used explicitly illustrative children. Neither may
  // reach a production evidence surface.
  //
  // Matched against the page with comments stripped: what must never ship is
  // RENDERED fake evidence. Prose in a comment explaining that policy is not a
  // violation of it, and banning the words outright would forbid documenting
  // the rule at all.
  const rendered = PAGE.replace(/\/\/[^\n]*/g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
  assert.doesNotMatch(rendered, /illustrative|sample|placeholder data|mock|dummy|EV-10\d\d/i,
    'no illustrative or sample evidence may be rendered on a production page');
});

// ---------------------------------------------------------------------------
// Model: detail facts drop what the contract did not carry
// ---------------------------------------------------------------------------

test('detailFacts drops absent fields instead of listing rows of dashes', () => {
  const facts = detailFacts({
    projectSlug: 'hermes',
    jobId: 'job-1',
    jobType: 'lifecycle',
    sizeBytes: 2048,
    digest: 'sha256:abc',
    sourceBranch: null,
    sourceCommit: '   ',
    generatedBy: null,
  });
  const labels = facts.map((f) => f.label);
  assert.ok(labels.includes('Project'));
  assert.ok(labels.includes('Job'));
  assert.ok(labels.includes('Digest'));
  assert.equal(labels.includes('Source branch'), false, 'a null field contributes no row');
  assert.equal(labels.includes('Source commit'), false, 'a whitespace-only field contributes no row');
  assert.equal(labels.includes('Generated by'), false);
  // No fact may be rendered as a bare em dash — an absent fact is simply absent.
  for (const fact of facts) assert.notEqual(fact.value, DASH);
});

test('detailFacts composes the job row only from halves that both exist', () => {
  const idOnly = detailFacts({ jobId: 'job-1', jobType: null });
  assert.equal(idOnly.find((f) => f.label === 'Job')?.value, 'job-1');
  // A type with no id names no job: "null (lifecycle)" is a value no field
  // ever carried.
  const typeOnly = detailFacts({ jobId: null, jobType: 'lifecycle' });
  assert.equal(typeOnly.some((f) => f.label === 'Job'), false);
});

test('detailFacts never offers url or promotedAt, which the mapper hardcodes to null', () => {
  const facts = detailFacts({ projectSlug: 'hermes' });
  const labels = facts.map((f) => f.label.toLowerCase());
  assert.equal(labels.some((l) => l.includes('url')), false, 'url has no column and must not be a fact');
  assert.equal(labels.some((l) => l.includes('promoted')), false, 'promotedAt has no column and must not be a fact');
});

test('detailFacts returns nothing for an absent detail', () => {
  assert.deepEqual(detailFacts(null), []);
  assert.deepEqual(detailFacts(undefined), []);
});

// ---------------------------------------------------------------------------
// Model: lifecycle history is the one canonical timeline on this page
// ---------------------------------------------------------------------------

test('historyEntries renders recorded transitions newest first', () => {
  const entries = historyEntries([
    { eventType: 'generated', toState: 'generated', createdAt: '2026-08-01T10:00:00.000Z' },
    { eventType: 'promoted', fromState: 'generated', toState: 'promoted', createdAt: '2026-08-02T10:00:00.000Z' },
  ]);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].eventType, 'promoted', 'the newest recorded event leads');
  assert.equal(entries[0].transition, 'generated → promoted');
  assert.equal(entries[0].variant, 'success', 'tone follows the state moved into');
});

test('historyEntries keeps a transition with only one known end, and drops none', () => {
  const entries = historyEntries([{ eventType: 'reviewed', toState: 'promoted', createdAt: null }]);
  assert.equal(entries[0].transition, `${DASH} → promoted`);
  assert.equal(entries[0].when, DASH, 'an absent timestamp is the em dash, never NaN');
});

test('historyEntries tolerates a missing or malformed events array', () => {
  assert.deepEqual(historyEntries(null), []);
  assert.deepEqual(historyEntries(undefined), []);
  assert.deepEqual(historyEntries([] as never[]), []);
});

// ---------------------------------------------------------------------------
// Source guards: honesty of the rendered page
// ---------------------------------------------------------------------------

test('artifacts page does not repeat the heading the shell renders', () => {
  // The shell header was reinstated as shared chrome and now names each
  // section, so the page's own <h1> printed the identity twice. The
  // single-heading invariant still holds per ROUTE — the shell owns it, and
  // the rendered proof is in `shell-mockup-parity.browser.test.ts`.
  assert.equal((PAGE.match(/<h1[\s>]/g) ?? []).length, 0,
    'the artifacts page must not repeat the section identity');
});

test('artifacts page does not leak raw backend messages, paths, or secrets', () => {
  // err.message from a fetch failure or ApiError can carry backend stack traces,
  // file paths, or secret fragments. The page must funnel through the bounded
  // describeApiFailure() helper, never render err.message directly.
  assert.doesNotMatch(PAGE, /err\.message/, 'must not surface raw err.message');
  assert.doesNotMatch(PAGE, /error\.message/, 'must not surface raw error.message');
  assert.match(PAGE, /describeApiFailure/, 'must describe failures through the bounded helper');
});

test('artifacts page has no promote, delete, or other unsupported mutation', () => {
  // The artifact route handler (artifact-routes.ts) only defines GET for list
  // and detail; POST /:id/promote is explicitly unhandled (routes.test.ts).
  const mutationApiPaths = ['/promote', '/delete', '/archive', '/api/artifacts"'];
  for (const path of mutationApiPaths) {
    assert.equal(PAGE.includes(path), false,
      `artifacts page must not call an unsupported mutation path "${path}"`);
  }
  assert.doesNotMatch(PAGE, /method:\s*['"](?:POST|PUT|PATCH|DELETE)['"]/, 'no mutating HTTP method');
  assert.doesNotMatch(PAGE, />\s*Promote\s*</, 'no Promote action button');
  assert.doesNotMatch(PAGE, />\s*Delete\s*</, 'no Delete action button');
  assert.doesNotMatch(PAGE, />\s*Archive\s*</, 'no Archive action button');
});

test('artifacts page never invents an unknown value where the em dash is required', () => {
  assert.doesNotMatch(PAGE, /'\?'|\?"\?/, 'must not render the literal "?" placeholder for unknown fields');
  assert.doesNotMatch(PAGE, /'∞'|"∞"/, "must not invent '∞' for missing retention; use the em dash");
});

test('artifacts page distinguishes empty, unavailable, and error states', () => {
  // loading / live-with-data / legitimate-empty / unavailable / error are five
  // distinct states. An empty list after a successful fetch is "no artifacts",
  // not an error and not "unavailable".
  assert.match(PAGE, /loading/, 'tracks a loading state');
  assert.match(PAGE, /artifacts\.length/, 'checks list length for the empty state');
  assert.match(PAGE, /describeApiFailure/, 'unavailable/error uses the bounded failure copy');
});

test('artifacts page resets detail/selection safely on project change', () => {
  assert.match(PAGE, /activeProject/, 'reads the trusted active project from the auth store');
  // The reset must be a useEffect whose dependency array is exactly
  // [activeProject]. A reset inside a callback does not fire on a project switch.
  assert.ok(
    /useEffect\(\(\)\s*=>\s*\{[^}]*setDetail\(null\)[^}]*\},\s*\[activeProject\]\);/.test(PAGE),
    'must clear setDetail(null) in a useEffect keyed on [activeProject]',
  );
});

test('artifacts page does not let a detail failure erase or pollute the list', () => {
  assert.match(PAGE, /detailError|detailFailed|setDetailError/, 'has a dedicated detail error channel');
  assert.doesNotMatch(PAGE, /if\s*\(\s*(detailError|detailFailed)/, 'a detail error must not gate the list render');
});

test('artifacts page superseded state is visibly distinct, without inventing lineage', () => {
  // The lifecycleState STRING flows through the API, so the page can and must
  // distinguish 'superseded' from 'promoted'. But ARTIFACT_DETAIL_SQL does NOT
  // select supersedes_artifact_id, so the lineage EDGE is not exposed.
  assert.match(PAGE, /superseded|lineageNote/, 'recognizes the superseded lifecycle state');
  assert.match(PAGE, /lineage|unavailable|not exposed|not available/i,
    'labels the lineage capability honestly rather than inventing it');
  // Matched against code with comments stripped: what must never ship is a
  // RENDERED lineage edge. Prose naming the unselected columns to explain why
  // no edge exists is the documentation of that rule, not a breach of it.
  const pageCode = PAGE.replace(/\/\/[^\n]*/g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
  const modelCode = MODEL.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(pageCode, /supersedesArtifactId|supersedes_artifact_id|predecessorId|correctsArtifactId/,
    'must not invent a lineage edge the endpoint does not expose');
  assert.doesNotMatch(modelCode, /supersedesArtifactId|supersedes_artifact_id|predecessorId/,
    'the model must not invent a lineage edge either');
  // The map must positively declare that it draws no edge.
  assert.match(MODEL, /lineageEdgesAvailable:\s*false/,
    'the map projection must declare the lineage edge unavailable');
});

test('artifacts page exposes content-identity digest/algorithm from the detail contract', () => {
  assert.match(PAGE + MODEL, /digestAlgorithm/i, 'reads the digest algorithm from the detail contract');
});

// ---------------------------------------------------------------------------
// Source guards: ledger structure and accessibility
// ---------------------------------------------------------------------------

test('artifacts page ledger is a real accessible table', () => {
  assert.match(PAGE, /<table|TableBody|TableRow/, 'renders a real table, not divs');
  assert.match(PAGE, /aria-label|caption|aria-describedby/, 'provides an accessible name for the table');
  assert.doesNotMatch(PAGE, /role=["']button["']/, 'no role=button on rows (semantically invalid)');
  // aria-pressed is invalid on a <tr> (a row is not a toggle) but IS the
  // correct idiom for the Ledger/Map/Checklist view buttons, so the ban is
  // scoped to the row tags rather than the whole file.
  for (const tag of PAGE.match(/<tr[\s\S]*?>/g) ?? []) {
    assert.doesNotMatch(tag, /aria-pressed/, 'no aria-pressed on rows (not a toggle)');
  }
  // aria-selected is only valid where the role supports it. A plain <tr> has
  // role=row WITHOUT selection support — but role=tab DOES require it, so the
  // check is scoped to the row tags rather than banning the attribute outright.
  for (const tag of PAGE.match(/<tr[\s\S]*?>/g) ?? []) {
    assert.doesNotMatch(tag, /aria-selected/, 'no aria-selected on a plain <tr>');
    assert.doesNotMatch(tag, /onClick=/, 'no onClick on a <tr> opening tag; use the dedicated control');
  }
  // aria-selected requires a role that supports selection (tab/option/row in a
  // grid). The view switch is a plain pressed-button group, so the attribute
  // must not appear at all — and if a tab pattern is ever introduced it must
  // bring a real tabpanel with it.
  assert.doesNotMatch(PAGE, /aria-selected/,
    'the view switch uses aria-pressed buttons; aria-selected implies unimplemented tab semantics');
  assert.doesNotMatch(PAGE, /role=["']tab["']/,
    'role=tab would require an owned tabpanel and roving keyboard focus');
});

test('detail expands INLINE and never covers the ledger with an overlay', () => {
  // An operator comparing rows must keep the ledger visible while reading one
  // row's detail. A modal dialog hides the very table being audited, so the
  // detail is a disclosure row inside the table instead.
  assert.doesNotMatch(PAGE, /from ['"]@\/components\/ui\/dialog['"]/, 'the detail must not be a modal dialog');
  assert.doesNotMatch(PAGE, /<DialogContent|<DialogOverlay/, 'no dialog overlay may cover the ledger');
  assert.doesNotMatch(PAGE, /fixed inset-0/, 'no full-screen overlay may cover the ledger');
  assert.match(PAGE, /aria-expanded=/, 'the disclosure control must report its expanded state');
  assert.match(PAGE, /aria-controls=/, 'the disclosure control must point at the region it opens');
});

test('the inline disclosure control is a real button with an accessible name', () => {
  // The label must be built per row (a template literal interpolating the
  // artifact id), not a single constant repeated on every row — "View details"
  // twenty times over gives a screen-reader user no way to tell rows apart.
  // The verb itself may be interpolated too, since the control toggles.
  const rowLabel = PAGE.match(/aria-label=\{`[^`]*`\}/g) ?? [];
  assert.ok(
    rowLabel.some((l) => /\$\{[^}]*\b(?:art|artifact)\b[^}]*\}/.test(l) && /View|Show|Hide|Toggle/.test(l)),
    'the row control must carry a per-row accessible label naming the artifact',
  );
  assert.match(PAGE, /<Button|<button/, 'the disclosure control must be a real button element');
});

test('the expanded detail row spans the full table width', () => {
  // A detail cell that does not span every column would silently shift the
  // ledger grid out of alignment as rows open and close.
  assert.match(PAGE, /colSpan=\{/, 'the expanded row must span all ledger columns');
});

// ---------------------------------------------------------------------------
// Source guards: bounded data and review-driven fixes
// ---------------------------------------------------------------------------

test('f1: SelectItem must use sentinel value (not "") for "All" options', () => {
  // Radix v2.3.3 shouldShowPlaceholder("") === true, so "" is a placeholder
  // sentinel, not a real selection.
  assert.doesNotMatch(PAGE, /<SelectItem\s+key=["'][^"']*["']\s+value=["']["']/,
    'SelectItem must never have empty-string value ""');
  assert.match(PAGE, /const ALL = ['"]all['"]/, "ALL constant must be the non-empty 'all' sentinel");
  assert.match(PAGE, /typeOptions = \[ALL/, 'typeOptions must start with ALL sentinel');
  assert.match(PAGE, /stateOptions = \[ALL/, 'stateOptions must start with ALL sentinel');
  assert.match(PAGE, /=== ALL \? 'All types' : t/, 'All-option label must read "All types"');
  assert.match(PAGE, /=== ALL \? 'All states' : s/, 'All-option label must read "All states"');
});

test('filter options offer only values the backend actually writes', () => {
  // A filter that can never match any row is a dead end that reads as "no
  // evidence exists" when it really means "this state is never written".
  // Confirmed live artifact_type values: canonical_pointer, patch_backup.
  // Confirmed live lifecycle_state values: generated, promoted, superseded,
  // archived, expired.
  const optionBlock = PAGE.match(/const typeOptions[\s\S]*?const stateOptions[^\n]*\n/);
  assert.ok(optionBlock, 'both option lists must exist');
  for (const dead of ['executor_pool', 'worker_evidence', 'released', 'verified']) {
    assert.equal(optionBlock[0].includes(`'${dead}'`), false,
      `"${dead}" is never written by the backend; offering it as a filter guarantees an empty result`);
  }
  assert.match(optionBlock[0], /canonical_pointer/, 'canonical_pointer is a live artifact type');
  assert.match(optionBlock[0], /superseded/, 'superseded is a live lifecycle state');
});

test('f2: list fetch must be cancellable via AbortController on reload/switch', () => {
  assert.match(PAGE, /new\s+AbortController\(\)/, 'list fetch must create an AbortController');
  assert.match(PAGE, /signal:\s*controller\.signal|controller\.signal/, 'list fetch must pass the abort signal');
  assert.match(PAGE, /controller\.abort\(\)|\.abort\(\)/, 'list fetch must abort the prior controller');
});

test('f3: detail generation must bump inside openDetail and guard finally', () => {
  // A stale closure over activeProject is exactly the cross-project bug this
  // file exists to prevent, so the dependency array is captured separately.
  const openDetail = PAGE.match(/const openDetail = useCallback\(async \([\s\S]*?\}, \[([^\]]*)\]\);/);
  assert.ok(openDetail, 'openDetail useCallback must exist');
  const deps = openDetail[1].split(',').map((d) => d.trim()).filter(Boolean);
  assert.ok(deps.includes('activeProject'),
    `openDetail must list activeProject in its dependency array, got [${deps.join(', ')}]`);
  assert.match(openDetail[0], /detailGenRef\.current\s*\+=\s*1/, 'detailGenRef must be bumped before the fetch');
  assert.match(openDetail[0], /if\s*\(\s*detailGenRef\.current\s*!==\s*gen\s*\)\s*return;[\s\S]*finally/,
    'finally must be guarded so a stale request does not clear newer loading');
});

test('f4: list catch must NOT clear prior artifacts on transient error', () => {
  // Narrowed to the catch block only: the project-change reset MUST clear the
  // list (f12), but a same-project transient failure keeps the last good rows.
  const catchBlock = PAGE.match(/\}\s*catch\s*\(err: unknown\)\s*\{[\s\S]*?\n    \} finally/);
  assert.ok(catchBlock, 'loadArtifacts catch block must exist');
  assert.doesNotMatch(catchBlock[0], /setArtifacts\(\[\]\)/,
    'list catch must NOT clear the list; a transient failure preserves prior data');
});

test('f12: project change must clear artifacts so a failed fetch cannot show the prior project', () => {
  // After an A→B switch whose B fetch fails, the catch preserves "prior data" —
  // which is project A's rows — and they would render under a B header.
  const resetEffect = PAGE.match(/useEffect\(\(\)\s*=>\s*\{[^}]*setDetail\(null\)[^}]*\},\s*\[activeProject\]\);/);
  assert.ok(resetEffect, 'the activeProject reset effect must exist');
  assert.match(resetEffect[0], /setArtifacts\(\[\]\)/,
    'the reset must clear artifacts so prior-project rows cannot render under a new project');
  assert.match(resetEffect[0], /setQueryStatus\(['"]loading['"]\)|setQueryStatus\(['"]idle['"]\)/,
    'the reset must also drop the prior project query verdict');
});

test('f5: authoritative queryStatus distinct from dismissible error', () => {
  assert.match(PAGE, /queryStatus/, 'must track a queryStatus distinct from the dismissible error');
  assert.match(PAGE, /queryStatus\s*===\s*['"]failed['"]/, 'Unavailable must key off queryStatus===failed');
});

test('f7: bounded result slice must not masquerade as the complete total', () => {
  // The API caps at limit (100) with no pagination metadata.
  assert.ok(
    /shown|bounded|truncat|capped|first/i.test(
      PAGE.replace(/\/\/[^\n]*/g, '').replace(/\{\/\*[\s\S]*?\*\//g, ''),
    ),
    'visible copy must label the count as bounded/shown, not complete',
  );
  assert.doesNotMatch(PAGE, /nextPage|prevPage|pageCount|totalPages|hasNextPage|currentPage/,
    'must not invent pagination metadata the API does not expose');
});

test('f10: malformed retention timestamp must render unavailable, not NaN', () => {
  // The guard now lives in the model, where it is executable (see the
  // retentionInfo unit test above) rather than only asserted as source text.
  assert.match(MODEL, /Number\.isFinite/, 'retentionInfo must guard against NaN from a malformed timestamp');
});

test('f11: badge variants must be typed, not cast with as any', () => {
  assert.doesNotMatch(PAGE, /as\s+any/, 'must not use "as any" to bypass a variant type');
  assert.doesNotMatch(MODEL, /as\s+any/, 'the model must not use "as any" either');
});

test('page uses the shared solid badge and vendored icons, not ad-hoc styling', () => {
  assert.match(PAGE, /SolidBadge/, 'semantic states must use the shared solid badge');
  assert.match(PAGE, /MaterialSymbol/, 'icons must come from the shared vendored set');
  // No remote icon font or CDN may be introduced by this page.
  assert.doesNotMatch(PAGE, /fonts\.googleapis|material-icons|<link/i, 'no remote icon font may be loaded');
});
