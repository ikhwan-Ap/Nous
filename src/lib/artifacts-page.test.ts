/**
 * Artifacts page contract tests.
 *
 * These are source-text guards (the established frontend-test convention in
 * this repo: node:test + readFileSync, see operator-surfaces.test.ts) that pin
 * the contract-first behavior the Artifacts route must keep. They assert what
 * the page source MUST and MUST NOT contain, so a regression that reintroduces
 * a raw backend error, an invented value, a stale cross-project detail, or an
 * unsupported mutation fails the build.
 *
 * The contract under test is the LIVE backend surface in
 * architecture/src/routes/artifact-routes.ts +
 * architecture/src/lib/persistence/artifact-query.ts, not the frozen pointer
 * contract doc. Where the endpoint does not expose a field (url, promotedAt,
 * the supersedes lineage edge), the page must not invent it.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const srcDir = join(process.cwd(), 'src');
const readSrc = (...parts: string[]) => readFileSync(join(srcDir, ...parts), 'utf8');

const PAGE = readSrc('pages', 'artifacts', 'index.tsx');

test('artifacts page owns exactly one document heading', () => {
  // The shell route header was removed in v14, so the page itself is the only
  // heading source. Exactly one <h1>: none would leave the route unnamed, and
  // more than one would break the single-heading invariant.
  assert.equal((PAGE.match(/<h1[\s>]/g) ?? []).length, 1,
    'the artifacts page must own exactly one <h1>');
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
  // The page must not offer a button or call that invents a mutation. These are
  // action-button labels and API paths, not state labels: "Promoted" (the state
  // shown in a badge) is legitimate, ">Promote<" (a mutation button) is not.
  const mutationApiPaths = ['/promote', '/delete', '/archive', '/api/artifacts"'];
  for (const path of mutationApiPaths) {
    assert.equal(
      PAGE.includes(path),
      false,
      `artifacts page must not call an unsupported mutation path "${path}"`,
    );
  }
  // No fetch with a mutating method verb anywhere in the page.
  assert.doesNotMatch(PAGE, /method:\s*['"](?:POST|PUT|PATCH|DELETE)['"]/, 'no mutating HTTP method');
  // No action button that mutates artifact lifecycle from this read-only view.
  assert.doesNotMatch(PAGE, />\s*Promote\s*</, 'no Promote action button');
  assert.doesNotMatch(PAGE, />\s*Delete\s*</, 'no Delete action button');
  assert.doesNotMatch(PAGE, />\s*Archive\s*</, 'no Archive action button');
});

test('artifacts page never invents an unknown value where — is required', () => {
  // Requirements: unknown digest/size/algorithm/lineage is the em-dash
  // placeholder, never '?' (literal question mark as fallback) or '∞' or a
  // fabricated string. Nullish coalescing (??) is valid JavaScript syntax and
  // not an invented UI value.
  assert.doesNotMatch(PAGE, /'\?'|'\''|\?"\?/, 'must not render the literal "?" placeholder for unknown fields');
  assert.doesNotMatch(PAGE, /'∞'/, "must not invent '∞' for missing retention; use the em-dash");
  assert.doesNotMatch(PAGE, /"∞"/, "must not invent \"∞\" for missing retention; use the em-dash");
});

test('artifacts page distinguishes a legitimate empty list from unavailable and error', () => {
  // loading / live-with-data / legitimate-empty / unavailable / error are five
  // distinct states. The page must not collapse them: an empty list after a
  // successful fetch is "no artifacts", not an error and not "unavailable".
  assert.match(PAGE, /loading/, 'tracks a loading state');
  assert.match(PAGE, /artifacts\.length/, 'checks list length for the empty state');
  // A genuine unavailable/error path surfaces describeApiFailure, not the
  // empty-list copy.
  assert.match(PAGE, /describeApiFailure/, 'unavailable/error uses the bounded failure copy');
});

test('artifacts page resets detail/selection safely on project change', () => {
  // When activeProject changes, loadArtifacts reruns (it is in the effect deps).
  // But the stale detail panel from the PRIOR project must not survive the
  // switch: a selected artifact whose id belongs to the old project scope would
  // otherwise render stale data the server no longer vouches for. The page
  // must clear detail/showDetail when the trusted project identity changes.
  assert.match(
    PAGE,
    /activeProject/,
    'reads the trusted active project from the auth store',
  );
  // The reset must be a useEffect whose dependency array is exactly
  // [activeProject] and whose body clears the detail panel. A reset inside
  // openDetail's catch or useCallback does not fire on a project switch. We
  // assert the literal effect: a useEffect that calls setDetail(null) and is
  // closed by }, [activeProject]); — the deps array that ties the reset to the
  // project identity, not to an async callback.
  assert.ok(
    /useEffect\(\(\)\s*=>\s*\{[^}]*setDetail\(null\)[^}]*\},\s*\[activeProject\]\);/.test(PAGE),
    'must clear setDetail(null) in a useEffect keyed on [activeProject] so a prior-project artifact cannot render',
  );
});

test('artifacts page does not let a detail failure erase or pollute the list', () => {
  // openDetail catch must not setError (the list error channel) and must not
  // throw away the still-valid list. A detail 404/500 is a local panel failure.
  // The page must keep a SEPARATE detail error from the list error state.
  assert.match(PAGE, /detailError|detailFailed|setDetailError/, 'has a dedicated detail error channel');
  // The list must remain visible after a detail failure: no early return that
  // hides artifacts behind a detail error.
  assert.doesNotMatch(
    PAGE,
    /if\s*\(\s*(detailError|detailFailed)/,
    'a detail error must not gate the list render',
  );
});

test('artifacts page superseded state is visibly distinct from current, without inventing lineage', () => {
  // E1-b (2026-08-24 migration) retires a prior pointer version to
  // lifecycle_state='superseded'. The lifecycleState STRING flows through the
  // list/detail API, so the page can and must visually distinguish it from
  // 'promoted' (current). BUT the detail endpoint (ARTIFACT_DETAIL_SQL) does
  // NOT select supersedes_artifact_id, so the lineage EDGE is not exposed.
  // The page must not invent a "supersedes X" relationship; it must label the
  // lineage capability unavailable when it tries to show it.
  assert.match(PAGE, /superseded/, 'recognizes the superseded lifecycle state');
  assert.match(
    PAGE,
    /lineage|unavailable|not exposed|not available/i,
    'labels the lineage capability honestly rather than inventing it',
  );
  // Must not fabricate a predecessor id / relationship from data the API does
  // not return.
  assert.doesNotMatch(
    PAGE,
    /supersedesArtifactId|supersedes_artifact_id|predecessorId/,
    'must not invent a lineage edge the endpoint does not expose',
  );
});

test('artifacts page exposes content-identity digest/algorithm/size from the detail contract', () => {
  // mapArtifactDetail (artifact-query.ts) returns digestAlgorithm and
  // digestAlgorithmVersion from the artifact_content_identity join when the
  // artifact is content-backed. These are real E1-b fields the page must show
  // (or show — when absent), not silently drop. The frontend ArtifactDetail
  // type does not declare them, so the page reads them defensively.
  assert.match(
    PAGE,
    /digestAlgorithm|digest_algorithm/i,
    'reads the digest algorithm from the detail contract',
  );
});

test('artifacts page table is accessible and keyboard-operable', () => {
  // Dense operator table must remain an accessible <table> with an accessible
  // name, and rows must be semantically valid (no role=button on <tr>). The
  // View button is the keyboard-accessible entry point (native Button semantics).
  assert.match(PAGE, /<table|TableBody|TableRow/, 'renders a real table, not divs');
  assert.match(PAGE, /aria-label|caption|aria-describedby/, 'provides an accessible name for the table');
  // No role=button, aria-pressed, or onClick on <tr>; View button handles
  // activation.
  assert.doesNotMatch(PAGE, /role=["']button["']/, 'no role=button on rows (semantically invalid)');
  assert.doesNotMatch(PAGE, /aria-pressed/, 'no aria-pressed on rows (not a toggle)');
  // The View button provides keyboard access via native semantics.
  assert.match(PAGE, /Button[^>]*aria-label=/, 'View button has an accessible label');
});

test('artifacts page detail panel is an accessible dialog, not an unlabelled overlay', () => {
  // The current "modal" is a fixed div with no role/aria-label/focus handling.
  // It must use the installed Radix Dialog (used elsewhere in this repo), which
  // renders role=dialog, traps focus, wires Esc-to-close, and derives
  // aria-labelledby from DialogTitle at runtime. A bare fixed div is not enough.
  assert.match(PAGE, /from ['"]@\/components\/ui\/dialog['"]/, 'imports the installed accessible Dialog');
  assert.match(PAGE, /DialogContent/, 'renders DialogContent (Radix role=dialog + focus trap)');
  assert.match(PAGE, /DialogTitle/, 'renders a DialogTitle so the dialog has an accessible name');
  // The dialog is open/closed from state, and can be dismissed.
  assert.match(PAGE, /onOpenChange|setShowDetail\(false\)/, 'the dialog can be closed');
});

// ---------------------------------------------------------------------------
// Review-driven fixes (coordinator + background code-review findings).
// Each test pins one confirmed candidate so a regression fails the build.
// Finding 12 (server-global project switch) is out of scope: the server owns
// trusted scope and the detail request fails closed under a different server
// project. Finding 13 (contentId in local type) is acknowledged but not
// rendered, so the local type stays minimal.
// ---------------------------------------------------------------------------

test('f1: SelectItem must use sentinel value (not "") for "All" options', () => {
  // Radix v2.3.3 shouldShowPlaceholder("") === true, so "" is a placeholder
  // sentinel, not a real selection. Must use a distinct non-empty sentinel.
  assert.doesNotMatch(
    PAGE,
    /<SelectItem\s+key=["'][^"']*["']\s+value=["']["']/,
    'SelectItem must never have empty-string value ""',
  );
  assert.match(PAGE, /const ALL = ['"]all['"]/, "ALL constant must be the non-empty 'all' sentinel");
  assert.match(PAGE, /typeOptions = \[ALL/, 'typeOptions must start with ALL sentinel');
  assert.match(PAGE, /stateOptions = \[ALL/, 'stateOptions must start with ALL sentinel');
  assert.match(PAGE, /=== ALL \? 'All types' : t/, 'All-option label must read "All types"');
  assert.match(PAGE, /=== ALL \? 'All states' : s/, 'All-option label must read "All states"');
});

test('f2: list fetch must be cancellable via AbortController on reload/switch', () => {
  assert.match(PAGE, /new\s+AbortController\(\)/, 'list fetch must create an AbortController');
  assert.match(PAGE, /signal:\s*controller\.signal|controller\.signal/, 'list fetch must pass the abort signal to the request');
  assert.match(PAGE, /controller\.abort\(\)|\.abort\(\)/, 'list fetch must abort the prior controller before a new request');
});

test('f3: detail generation must bump inside openDetail and guard finally', () => {
  // Matches the callback by name rather than by its parameter list, so an
  // unrelated call-site change (passing the row instead of its id) does not
  // read as a regression. The dependency array is captured SEPARATELY: a stale
  // closure over activeProject is exactly the cross-project bug this file
  // exists to prevent, and asserting the identifier merely appears somewhere
  // in the body would pass even if the deps were emptied.
  const openDetail = PAGE.match(/const openDetail = useCallback\(async \([\s\S]*?\}, \[([^\]]*)\]\);/);
  assert.ok(openDetail, 'openDetail useCallback must exist');
  const deps = openDetail[1].split(',').map((d) => d.trim()).filter(Boolean);
  assert.ok(deps.includes('activeProject'),
    `openDetail must list activeProject in its dependency array, got [${deps.join(', ')}]`);
  assert.match(openDetail[0], /detailGenRef\.current\s*\+=\s*1/, 'detailGenRef must be bumped inside openDetail before the fetch');
  assert.match(openDetail[0], /if\s*\(\s*detailGenRef\.current\s*!==\s*gen\s*\)\s*return;[\s\S]*finally/, 'finally must be guarded so a stale request does not clear newer loading');
});

test('f4: list catch must NOT clear prior artifacts on transient error', () => {
  // Narrowed to the catch block only. A whole-file ban on setArtifacts([]) is
  // wrong: the project-change reset MUST clear the list (see f12). What must
  // never happen is the CATCH clearing it, because a same-project transient
  // failure should keep the last good rows on screen.
  const catchBlock = PAGE.match(/\}\s*catch\s*\(err: unknown\)\s*\{[\s\S]*?\n    \} finally/);
  assert.ok(catchBlock, 'loadArtifacts catch block must exist');
  assert.doesNotMatch(
    catchBlock[0],
    /setArtifacts\(\[\]\)/,
    'list catch must NOT call setArtifacts([]); a same-project transient failure preserves prior data',
  );
});

test('f12: project change must clear artifacts so a failed fetch cannot show the prior project', () => {
  // BLOCKER: the reset effect cleared detail/selection but not the list. After
  // an A→B switch whose B fetch fails, the catch preserves "prior data" — which
  // is project A's rows — and they render under project B with a B header.
  // Cross-project evidence bleed. The reset must clear artifacts too, so a
  // failed B fetch renders Unavailable against an empty list, never A's rows.
  const resetEffect = PAGE.match(/useEffect\(\(\)\s*=>\s*\{[^}]*setDetail\(null\)[^}]*\},\s*\[activeProject\]\);/);
  assert.ok(resetEffect, 'the activeProject reset effect must exist');
  assert.match(
    resetEffect[0],
    /setArtifacts\(\[\]\)/,
    'the activeProject reset effect must clear artifacts so prior-project rows cannot render under a new project',
  );
  // And it must drop the stale query verdict with them: rows and their status
  // have to move together or an empty list inherits the old projects verdict.
  assert.match(
    resetEffect[0],
    /setQueryStatus\(['"]loading['"]\)|setQueryStatus\(['"]idle['"]\)/,
    'the reset must also drop the prior project query verdict',
  );
});

test('f5: authoritative queryStatus distinct from dismissible error', () => {
  assert.match(PAGE, /queryStatus/, 'must track a queryStatus state distinct from the dismissible error');
  assert.match(PAGE, /queryStatus\s*===\s*['"]failed['"]/, 'empty cell must key Unavailable off queryStatus===failed');
});

test('f6: table row must not be an interactive button with nested Button', () => {
  assert.doesNotMatch(PAGE, /role=["']button["']/, 'no role=button on table rows (semantically invalid on <tr>)');
  assert.doesNotMatch(PAGE, /aria-pressed/, 'no aria-pressed on rows (activation opens a dialog, not a toggle)');
  // aria-selected is only valid where the role supports it (option, tab, or a
  // row inside a grid/treegrid). A plain <tr> in a static table has role=row
  // WITHOUT selection support, so aria-selected there is invalid ARIA that
  // screen readers may announce misleadingly. Selection is conveyed visually.
  assert.doesNotMatch(PAGE, /aria-selected/, 'no aria-selected on a plain <tr> (role=row does not support it outside a grid)');
  const rowMatch = PAGE.match(/<tr[\s\S]*?>/g);
  if (rowMatch) {
    for (const tag of rowMatch) {
      assert.doesNotMatch(tag, /onClick=/, 'no onClick on a <tr> opening tag; use the dedicated View button');
    }
  }
});

test('f7: bounded result slice must not masquerade as the complete total', () => {
  // The API caps at limit (100) with no pagination metadata. The KPI must not
  // imply the hard-limited slice is the authoritative count.
  assert.ok(
    /label=["']\s*(Shown|Bounded|Truncated)/.test(PAGE) ||
      /shown|bounded|truncat|capped/i.test(
        PAGE.replace(/\/\/[^\n]*/g, '').replace(/\{\/\*[\s\S]*?\*\//g, ''),
      ),
    'KPI or visible table copy must label the count as bounded/shown, not complete',
  );
  assert.doesNotMatch(PAGE, /nextPage|prevPage|pageCount|totalPages|hasNextPage|currentPage/, 'must not invent pagination metadata the API does not expose');
});

test('f8: every Dialog branch renders a DialogTitle for accessible name', () => {
  const dialogContent = PAGE.match(/<DialogContent[\s\S]*?<\/DialogContent>/);
  assert.ok(dialogContent, 'DialogContent must exist');
  const firstBranch = dialogContent[0].search(/detailLoading\s*\?|detailError\s*\?/);
  const titlePos = dialogContent[0].search(/DialogTitle/);
  assert.ok(
    titlePos !== -1 && titlePos < firstBranch,
    'DialogTitle must be hoisted above the branch conditionals so loading/error branches also get an accessible name',
  );
});

test('f9: DialogDescription must not be a bare em-dash for non-lineage states', () => {
  const descIdx = PAGE.indexOf('<DialogDescription');
  assert.ok(descIdx !== -1, 'DialogDescription must exist');
  const before = PAGE.slice(Math.max(0, descIdx - 120), descIdx);
  assert.match(before, /note\([^)]*\)\s*&&/, 'DialogDescription must be guarded by note(...)&& so it renders only for real lineage notes');
});

test('f10: malformed retention timestamp must render unavailable, not NaN', () => {
  const ret = PAGE.match(/function retentionLabel[\s\S]*?\n\}/);
  assert.ok(ret, 'retentionLabel must exist');
  assert.match(ret[0], /isNaN|Number\.isFinite|Number\.isNaN|getTime\(\)\s*===\s*NaN|!isFinite|d\s*\?\s*EM_DASH|d\s*&&/, 'retentionLabel must guard against NaN from a malformed timestamp');
});

test('f11: StatusBadge variant must be typed, not cast with as any', () => {
  assert.doesNotMatch(PAGE, /as\s+any/, 'must not use "as any" to bypass the StatusBadge variant type');
});
