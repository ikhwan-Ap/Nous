/**
 * Operator workspace contract, against the approved product-workspace mockup.
 *
 * Three things the approved workspace is required to keep true:
 *
 *  1. Every surface names itself. There is no route header, so the page owns
 *     its own h1 — exactly one, so screen-reader users get one title.
 *  2. Collapse is not focus. Collapsing a column is the operator's own
 *     arrangement and survives; focus is a temporary override that must
 *     restore that arrangement on exit.
 *  3. There is exactly one Focus action in the shell. Two would leave the
 *     operator guessing which one owns the state.
 *
 * Source-text assertions in the established convention (node:test +
 * readFileSync), because the repo runner has no DOM library.
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import test, { describe } from 'node:test';
import { describeShellPanels, type ShellPanelState } from './shell-design';

const root = process.cwd();
const readSrc = (...parts: string[]) => readFileSync(join(root, 'src', ...parts), 'utf8');

const SCAN_EXTENSIONS = new Set(['.ts', '.tsx']);

/** Every source file under src/, in the repo's established guard idiom. */
function walkSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walkSourceFiles(full, out);
    else if (SCAN_EXTENSIONS.has(extname(entry).toLowerCase())) out.push(full);
  }
  return out;
}

/** Source files that are not themselves tests. */
function productionSources(): string[] {
  return walkSourceFiles(join(root, 'src')).filter((file) => !file.includes('.test.'));
}

const layout = () => readSrc('components', 'layout', 'Layout.tsx');

const base: ShellPanelState = {
  compact: false,
  focusMode: false,
  workCollapsed: false,
  inspectorCollapsed: false,
  inspectorAvailable: true,
};

/** Every surface the router renders, with the file that must name it. */
const SURFACES: readonly (readonly [route: string, ...file: string[]])[] = [
  ['/', 'pages', 'WorkPage.tsx'],
  ['/evidence', 'pages', 'artifacts', 'index.tsx'],
  ['/structure', 'pages', 'graphify', 'index.tsx'],
  ['/health', 'pages', 'health', 'index.tsx'],
  ['/alerts', 'pages', 'alerts', 'index.tsx'],
  ['/checks', 'pages', 'smoke', 'index.tsx'],
];

describe('every route names itself', () => {
  test('each surface source declares at least one h1', () => {
    // Scope note: this is a source-text check, so it proves a heading is
    // *written*, not that exactly one *renders*. Several of these pages spread
    // h1s across mutually exclusive early-return branches, which source text
    // cannot distinguish from two h1s in one branch — a real blind spot, not a
    // theoretical one: adding a second h1 to a single branch leaves this test
    // green. What is guarded here is the weaker but still load-bearing claim
    // that no route ships with no heading at all, since the shell deleted the
    // route header that used to supply one.
    //
    // The exactly-one-per-render property is covered by
    // shell-runtime.browser.test.ts, which drives the built bundle in Chromium.
    for (const [route, ...file] of SURFACES) {
      const count = (readSrc(...file).match(/<h1[\s>]/g) ?? []).length;
      assert.ok(count >= 1, `${route} must own a semantic h1 — the shell has no route header to supply one`);
    }
  });

  test('the shell supplies no route title of its own', () => {
    assert.doesNotMatch(layout(), /getPageMeta|pageMeta/,
      'the route title catalog belongs to the deleted header');
  });
});

describe('collapse is not focus', () => {
  test('collapsing one column leaves the other alone', () => {
    const workOnly = describeShellPanels({ ...base, workCollapsed: true });
    assert.equal(workOnly.work.collapsed, true);
    assert.equal(workOnly.inspector.collapsed, false, 'collapsing work must not collapse the inspector');
    assert.equal(workOnly.focus.active, false, 'collapsing is not entering focus');
  });

  test('focus collapses both columns without consuming the operator arrangement', () => {
    const focused = describeShellPanels({ ...base, focusMode: true });
    assert.equal(focused.work.collapsed, true);
    assert.equal(focused.inspector.collapsed, true);
    assert.equal(focused.focus.active, true);

    // Exiting focus restores exactly what the operator had, because focus
    // never wrote to the collapse flags it overrode.
    const restored = describeShellPanels({ ...base, focusMode: false });
    assert.equal(restored.work.collapsed, false);
    assert.equal(restored.inspector.collapsed, false);
  });

  test('a column the operator collapsed stays collapsed after focus exits', () => {
    const during = describeShellPanels({ ...base, focusMode: true, workCollapsed: true });
    assert.equal(during.work.collapsed, true);
    const after = describeShellPanels({ ...base, focusMode: false, workCollapsed: true });
    assert.equal(after.work.collapsed, true, 'focus must not clear the operator own collapse');
  });

  test('the collapsed column stays on screen as a rail, so the way back is visible', () => {
    const focused = describeShellPanels({ ...base, focusMode: true });
    assert.equal(focused.work.visible, true);
    assert.ok(focused.work.width > 0, 'a collapsed work panel is a narrow rail, never a disappearance');
  });

  test('the compact strip offers no column collapse, but never hides the list', () => {
    // Verified in the browser at 1023x768: below the compact width the work
    // list is a strip above the canvas, so there is no column to collapse and
    // the control is correctly absent. What must not happen is the list itself
    // going away — it is the only route to other work.
    const strip = describeShellPanels({ ...base, compact: true });
    assert.equal(strip.work.visible, true, 'the work list survives the compact viewport');
    assert.equal(strip.work.asStrip, true, 'it rides above the canvas instead of beside it');
    assert.equal(strip.work.width, 0, 'a strip reserves no fixed column');
  });

  test('focus and collapse carry distinct labels', () => {
    const panels = describeShellPanels(base);
    assert.notEqual(panels.focus.toggleLabel, panels.work.toggleLabel);
    assert.match(panels.focus.toggleLabel, /focus/i);
    assert.doesNotMatch(panels.work.toggleLabel, /focus/i);
  });
});

describe('exactly one Focus action', () => {
  test('the canvas focus control is the only one bound to shell focus state', () => {
    // RED: describeShellPanels resolved a focus toggle the shell never
    // rendered, while graphify bound its own button to the same store field.
    // Two owners, one state.
    //
    // Scanned across the whole of src/ rather than a hand-written list of
    // suspects: a closed list can only catch the files someone remembered to
    // name, so a second owner added in a new file would pass unnoticed —
    // exactly the regression this guards.
    //
    // Matches *consumption* (`s.toggleFocus`, or setting focus on), not the
    // store's own `toggleFocus:` definition — defining the state is what the
    // store is for, and is asserted separately below. `setFocusMode(false)` is
    // likewise excluded: releasing focus on navigation is not owning it.
    const owners = productionSources()
      .filter((file) => /\.toggleFocus\b|setFocusMode\(\s*(?:!|true)/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(join(root, 'src'), file).replace(/\\/g, '/'))
      .sort();
    assert.deepEqual(owners, ['pages/graphify/index.tsx'],
      'exactly one component may toggle shell focus');
  });

  test('only the layout store defines the shell focus state it owns', () => {
    const definers = productionSources()
      .filter((file) => /focusMode:\s*(?:boolean|false|true)/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(join(root, 'src'), file).replace(/\\/g, '/'))
      .sort();
    assert.deepEqual(definers, ['lib/shell-design.ts', 'stores/layoutStore.ts'],
      'shell focus is one contract and one store; a second definition is a second source of truth');
  });

  test('leaving the route drops focus, so it never follows the operator', () => {
    const source = layout();
    assert.match(source, /setFocusMode\(false\)/, 'focus is released on navigation');
    assert.match(source, /\[location\.pathname[^\]]*setFocusMode\]/,
      'the release is keyed on the route and project identity');
  });
});
