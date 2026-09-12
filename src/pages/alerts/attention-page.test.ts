/**
 * Operator page structure guards for the four operator surfaces.
 *
 * Source-text guards in the established convention of this repo (node:test +
 * readFileSync; there is no DOM harness). These pin structural facts that the
 * pure models cannot express:
 *
 *   - a semantic <h1> is rendered BEFORE any loading skeleton, so the route is
 *     never an unnamed grey block to a screen reader;
 *   - the Attention page exposes no page control, because
 *     architecture/src/routes/alerts-routes.ts reads only severity/status/limit
 *     and ignores `page` entirely — a pager there is a fake control;
 *   - the mockup's sample data never reaches a production surface.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const srcDir = join(process.cwd(), 'src');
const read = (...parts: string[]) => readFileSync(join(srcDir, ...parts), 'utf8');

const ATTENTION = read('pages', 'alerts', 'index.tsx');
const EVIDENCE = read('pages', 'artifacts', 'index.tsx');
const ACCEPTANCE = read('pages', 'smoke', 'index.tsx');
const HEALTH = read('pages', 'health', 'index.tsx');

const PAGES: [string, string][] = [
  ['attention', ATTENTION],
  ['evidence', EVIDENCE],
  ['acceptance', ACCEPTANCE],
  ['health', HEALTH],
];

// ---------------------------------------------------------------------------
// Heading before skeleton
// ---------------------------------------------------------------------------

test('the route is named once, and the shell owns that name', () => {
  // The rule was: every operator page owns exactly one <h1>, so the route is
  // never an unnamed grey block. The shell now renders the section identity
  // itself, unconditionally, in its stage header — so a page that kept its own
  // <h1> printed the identity TWICE on one screen.
  //
  // The guarantee is unchanged and moved to its new owner: exactly one <h1>
  // per rendered route, present whatever the page's query is doing. The
  // rendered check lives in `shell-mockup-parity.browser.test.ts`; this pins
  // the structure that makes it possible.
  for (const [name, source] of PAGES) {
    assert.equal((source.match(/<h1[\s>]/g) ?? []).length, 0,
      `${name} must not repeat the section identity the shell already renders`);
  }
  const header = read('components', 'layout', 'ShellStageHeader.tsx');
  // Counted as ELEMENTS, not as text: the comment above the heading explains
  // why it moved here and mentions the tag, which a bare `<h1` count reads as
  // a second heading.
  assert.equal((header.match(/<\/h1>/g) ?? []).length, 1,
    'the shell stage header owns the route heading');
  assert.match(header, /<h1 id="stage-identity"/,
    'the heading is the stage identity itself, not a second element beside it');
});

test('no page returns a bare loading skeleton before its heading', () => {
  // An early `if (loading) return <LoadingSkeleton/>` renders a route with no
  // accessible name at all. The heading must be part of the loading render.
  for (const [name, source] of PAGES) {
    assert.doesNotMatch(
      source,
      /if\s*\([^)]*(?:isLoading|loading|queryStatus === 'loading')[^)]*\)\s*return\s*(?:\(\s*)?<LoadingSkeleton/,
      `${name} must render its <h1> before/with the skeleton, not instead of it`,
    );
  }
});

test('no page returns a bare error alert before its heading either', () => {
  for (const [name, source] of PAGES) {
    assert.doesNotMatch(
      source,
      /if\s*\([^)]*(?:isError|failed)[^)]*\)\s*return\s*(?:\(\s*)?<ErrorAlert/,
      `${name} must keep its heading visible when a feed fails`,
    );
  }
});

// ---------------------------------------------------------------------------
// No fake pager on Attention
// ---------------------------------------------------------------------------

test('attention exposes no page control the backend ignores', () => {
  // handleListAlerts reads severity, status and limit only. A Previous/Next
  // pager therefore moves nothing and is a fabricated control.
  assert.doesNotMatch(ATTENTION, /Previous page|Next page/i, 'no pager may be rendered');
  assert.doesNotMatch(ATTENTION, /params\.set\(['"]page['"]/, 'no page parameter may be sent');
  assert.doesNotMatch(ATTENTION, /setPage\(/, 'no page state may be tracked');
});

test('attention describes its list as a bounded slice, not a total', () => {
  assert.match(ATTENTION, /limit/i, 'the bounded limit must reach the query');
  const rendered = ATTENTION.replace(/\/\/[^\n]*/g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
  assert.ok(/bounded|loaded|shown|slice/i.test(rendered),
    'visible copy must label the count as a bounded slice');
});

// ---------------------------------------------------------------------------
// Views and drawer wiring
// ---------------------------------------------------------------------------

test('attention renders the queue/map views and a bounded drawer from the model', () => {
  assert.match(ATTENTION, /attentionQueue/, 'the queue comes from the pure model');
  assert.match(ATTENTION, /attentionMap/, 'the map projection comes from the pure model');
  assert.match(ATTENTION, /attentionDrawer/, 'the drawer comes from the pure model');
  // Toggle buttons with aria-pressed, not a partial tab pattern. See
  // attention-review.test.ts for the full accessibility contract.
  assert.match(ATTENTION, /aria-pressed=/, 'the view switch must report pressed state');
});

test('evidence renders all three view projections from the same canonical rows', () => {
  assert.match(EVIDENCE, /EVIDENCE_VIEWS/, 'the view switch is model-driven');
  assert.match(EVIDENCE, /evidenceMap/, 'the map projection comes from the pure model');
  assert.match(EVIDENCE, /evidenceChecklist/, 'the checklist projection comes from the pure model');
  // All three must be fed by the same fetched rows; a second fetch would let
  // the views disagree about what evidence exists. Counted against the code
  // only — the file header documents the endpoint in a comment, which is not
  // a request.
  const code = EVIDENCE.replace(/\/\/[^\n]*/g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
  assert.equal((code.match(/\/api\/artifacts\?/g) ?? []).length, 1,
    'the three views must project one fetch, not three');
});

test('acceptance renders the checklist/map views and keeps manual checks manual', () => {
  assert.match(ACCEPTANCE + read('pages', 'smoke', 'SmokeAcceptanceGates.tsx'), /acceptanceGroups/,
    'checks must be grouped through the model');
  const gates = read('pages', 'smoke', 'SmokeAcceptanceGates.tsx');
  assert.match(gates, /acceptanceMap/, 'the map projection comes from the pure model');
  assert.match(gates, /manual/i, 'the manual gate must be labelled');
});

test('acceptance presents the mutable Markdown file as manual release checks', () => {
  const source = ACCEPTANCE + read('pages', 'smoke', 'SmokeChecklist.tsx');
  assert.match(source, /manualReleaseChecks|Manual release checks/i,
    'the mutable checklist must be framed as manual release checks');
});

// ---------------------------------------------------------------------------
// No mockup sample data anywhere
// ---------------------------------------------------------------------------

test('no operator page ships a value invented by the mockup', () => {
  const samples = [
    'Auth boundary review',
    'Session mapper tests',
    'E4 sanitizer receipt',
    'cursor 1842',
    'artifact:review:auth-boundary',
    '9a73',
    'bf14…720a',
    'agent · review',
    'operator · you',
    'receipt tc:184',
    'receipt test:258',
  ];
  for (const [name, source] of PAGES) {
    const rendered = source.replace(/\/\/[^\n]*/g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
    for (const sample of samples) {
      assert.equal(rendered.includes(sample), false, `${name} must not render mockup sample "${sample}"`);
    }
  }
});

test('no operator page leaks a raw backend error message', () => {
  for (const [name, source] of PAGES) {
    assert.doesNotMatch(source, /\berr\.message\b/, `${name} must not surface raw err.message`);
  }
});
