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
import {
  SHELL_SESSIONS_COLLAPSED_WIDTH,
  describeShellPanels,
  describeStageIdentity,
  type ShellPanelState,
} from './shell-design';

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
  test('the shell supplies the heading, and no surface repeats it', () => {
    // This premise changed. The shell used to have no route header, so each
    // page had to supply its own heading. The approved mockup keeps ONE
    // `.stage-head` above every surface, so the shell now names each section —
    // and a page that also names it prints the identity twice on one screen.
    //
    // Scope note, unchanged in kind: source text proves what is WRITTEN, not
    // what renders. The exactly-one-per-render property is covered by
    // shell-runtime.browser.test.ts and shell-mockup-parity.browser.test.ts,
    // both of which drive the built bundle in Chromium.
    for (const [route, ...file] of SURFACES) {
      const count = (readSrc(...file).match(/<h1[\s>]/g) ?? []).length;
      if (describeStageIdentity(route, 'nous') === null) {
        // Work is the one surface the shell deliberately does not name: only
        // that canvas knows WHICH work is open, and a generic section title
        // would overwrite it. So it still owns its heading.
        assert.ok(count >= 1, `${route} is not named by the shell, so it must name itself`);
        continue;
      }
      assert.equal(count, 0, `${route} must not repeat the identity the shell's stage header renders`);
    }
    const header = readSrc('components', 'layout', 'ShellStageHeader.tsx');
    assert.match(header, /<h1 id="stage-identity"/, 'the shell owns the route heading');
  });

  test('the shell names sections from the design, not from a route-title catalog', () => {
    // The deleted header carried its own title catalog. The identity is a
    // projection of the approved mockup's own section names instead.
    assert.doesNotMatch(layout(), /getPageMeta|pageMeta/,
      'the route title catalog belongs to the deleted header');
    assert.match(layout(), /describeStageIdentity/,
      'the shell asks the contract what a section is called');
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

  test('focus removes the column outright, and names the way back', () => {
    // This used to require the column to survive focus as a rail. The approved
    // mockup is explicit that it does not: `.app[data-focus=on] .work-list
    // {display:none}` — focus gives the canvas the whole width.
    //
    // The way back therefore cannot be the column itself, so it must be the
    // focus control's own label. That is asserted here rather than dropped,
    // and shell-mockup-parity.browser proves the round trip by clicking it.
    const focused = describeShellPanels({ ...base, focusMode: true });
    assert.equal(focused.work.visible, false, 'focus is the canvas alone');
    assert.match(focused.focus.toggleLabel, /exit/i, 'focus names its own exit');

    const normal = describeShellPanels(base);
    assert.equal(normal.work.visible, true, 'outside focus the column is present');
  });

  test('the compact rail offers no column collapse, but never hides the list', () => {
    // The compact form is the mockup's 44px rail —
    // `@media(max-width:900px){.work-list{width:44px}}` — not the strip the
    // shell used to build. The width is the viewport's decision, so no
    // collapse control is offered. What must still not happen is the list
    // itself going away: it is the only route to other work.
    const rail = describeShellPanels({ ...base, compact: true });
    assert.equal(rail.work.visible, true, 'the work list survives the compact viewport');
    assert.equal(rail.work.toggleable, false, 'the operator has no width to choose here');
    assert.equal(rail.work.width, SHELL_SESSIONS_COLLAPSED_WIDTH,
      'compact narrows the same column rather than restacking it');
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
    // The shell is the owner now: it resolves focus once and hands each canvas
    // the state and the toggle through the outlet context. Graphify used to
    // read the store directly, which made a second owner of the same flag the
    // moment the Work stage also needed it.
    assert.deepEqual(owners, ['components/layout/Layout.tsx'],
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
    assert.match(source, /\[location\.pathname[^\]]*setFocusMode[^\]]*\]/,
      'the release is keyed on the route and project identity');
  });
});
