/**
 * Adaptive panel contract.
 *
 * The approved composition is the mockup's own: a rail, a work panel, the
 * canvas, and a details surface. The widths are READ from
 * `docs/design/mockups/nous-product-workspace.html` rather than restated here,
 * because restating them is exactly how the inspector came to ship at 312 while
 * the approved design said 320.
 *
 * The operator can reclaim the side columns — collapse either one, or focus the
 * canvas outright — without the shell ever inventing a panel, a session, or a
 * control that no contract backs.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { describe } from 'node:test';
import {
  SHELL_INSPECTOR_WIDTH,
  SHELL_SESSIONS_COLLAPSED_WIDTH,
  SHELL_SESSIONS_WIDTH,
  describeShellPanels,
  type ShellPanelState,
} from './shell-design';

const root = process.cwd();
const readSrc = (...parts: string[]) => readFileSync(join(root, 'src', ...parts), 'utf8');

/** A `--name:<n>px` token from the approved mockup, which owns these values. */
function mockupToken(name: string): number {
  const source = readFileSync(join(root, 'docs', 'design', 'mockups', 'nous-product-workspace.html'), 'utf8');
  const found = new RegExp(`--${name}\\s*:\\s*(\\d+(?:\\.\\d+)?)px`).exec(source);
  assert.ok(found, `the mockup must declare --${name}`);
  return Number(found[1]);
}

const layout = () => readSrc('components', 'layout', 'Layout.tsx');
const sessionPanel = () => readSrc('components', 'workspace', 'SessionPanel.tsx');
const inspectorPanel = () => readSrc('components', 'workspace', 'InspectorPanel.tsx');
const graphify = () => readSrc('pages', 'graphify', 'index.tsx');
const layoutStore = () => readSrc('stores', 'layoutStore.ts');
const css = () => readSrc('index.css');

const base: ShellPanelState = {
  compact: false,
  focusMode: false,
  workCollapsed: false,
  inspectorCollapsed: false,
  inspectorAvailable: true,
};

describe('panel widths', () => {
  test('the approved widths come from the mockup and the collapsed rail stays a rail', () => {
    // These used to be restated numbers, and the inspector's 312 had drifted
    // from the design's 320. Reading the mockup's own tokens makes it the
    // authority: if the approved design moves, this follows it rather than
    // pinning a value someone must remember to update.
    assert.equal(SHELL_SESSIONS_WIDTH, mockupToken('work'));
    assert.equal(SHELL_INSPECTOR_WIDTH, mockupToken('details'));
    assert.ok(
      SHELL_SESSIONS_COLLAPSED_WIDTH > 0 && SHELL_SESSIONS_COLLAPSED_WIDTH < 72,
      `a collapsed work panel is a narrow rail, got ${SHELL_SESSIONS_COLLAPSED_WIDTH}px`,
    );
  });

  test('an expanded desktop shell keeps both side columns at full width', () => {
    const panels = describeShellPanels(base);
    assert.equal(panels.work.collapsed, false);
    assert.equal(panels.work.width, SHELL_SESSIONS_WIDTH);
    assert.equal(panels.inspector.visible, true);
    assert.equal(panels.inspector.width, SHELL_INSPECTOR_WIDTH);
  });
});

describe('collapsing the work panel', () => {
  test('collapsing narrows the column to the rail instead of removing it', () => {
    // RED: hiding the list outright strips the only route to other work.
    const panels = describeShellPanels({ ...base, workCollapsed: true });
    assert.equal(panels.work.collapsed, true);
    assert.equal(panels.work.width, SHELL_SESSIONS_COLLAPSED_WIDTH);
    assert.equal(panels.work.visible, true, 'the collapsed rail must remain on screen');
  });

  test('the toggle says what it will do, in plain language', () => {
    assert.equal(describeShellPanels(base).work.toggleLabel, 'Collapse work list');
    assert.equal(
      describeShellPanels({ ...base, workCollapsed: true }).work.toggleLabel,
      'Expand work list',
    );
  });
});

describe('collapsing the inspector', () => {
  test('a collapsed inspector leaves a reopen affordance, not a vanished panel', () => {
    const panels = describeShellPanels({ ...base, inspectorCollapsed: true });
    assert.equal(panels.inspector.visible, true);
    assert.equal(panels.inspector.collapsed, true);
    assert.ok(
      panels.inspector.width > 0 && panels.inspector.width < SHELL_INSPECTOR_WIDTH,
      'collapsed inspector keeps a narrow strip so it can be reopened',
    );
  });

  test('no inspector is claimed when the canvas projected no item', () => {
    for (const inspectorCollapsed of [false, true]) {
      const panels = describeShellPanels({ ...base, inspectorAvailable: false, inspectorCollapsed });
      assert.equal(panels.inspector.visible, false);
      assert.equal(panels.inspector.width, 0);
    }
  });

  test('the toggle names the action for both directions', () => {
    assert.equal(describeShellPanels(base).inspector.toggleLabel, 'Collapse details');
    assert.equal(
      describeShellPanels({ ...base, inspectorCollapsed: true }).inspector.toggleLabel,
      'Expand details',
    );
  });
});

describe('focus mode', () => {
  test('focus temporarily minimises both side columns', () => {
    const panels = describeShellPanels({ ...base, focusMode: true });
    assert.equal(panels.focus.active, true);
    assert.equal(panels.work.collapsed, true);
    assert.equal(panels.inspector.collapsed, true);
  });

  test('leaving focus restores what the operator had chosen, not a default', () => {
    // RED: writing collapse flags on focus entry lost the prior arrangement.
    const focused = describeShellPanels({ ...base, focusMode: true, workCollapsed: false });
    assert.equal(focused.work.collapsed, true, 'focus collapses for the duration');

    const restored = describeShellPanels({ ...base, focusMode: false, workCollapsed: false });
    assert.equal(restored.work.collapsed, false, 'the operator’s own state survives focus');
  });

  test('focus keeps an explicitly collapsed panel collapsed on exit', () => {
    const restored = describeShellPanels({ ...base, focusMode: false, workCollapsed: true });
    assert.equal(restored.work.collapsed, true);
  });

  test('the focus toggle names the action in both directions', () => {
    assert.equal(describeShellPanels(base).focus.toggleLabel, 'Focus the canvas');
    assert.equal(describeShellPanels({ ...base, focusMode: true }).focus.toggleLabel, 'Exit focus');
  });
});

describe('compact viewports are unchanged by the new controls', () => {
  test('below the compact width the work list narrows to the mockup’s rail', () => {
    // The approved compact state is a narrower COLUMN, still beside the
    // canvas: `@media(max-width:900px){.work-list{width:44px}}`. The shell
    // used to restyle it as a full-width strip above the canvas, taking
    // height at exactly the width where height is scarcest.
    const panels = describeShellPanels({ ...base, compact: true });
    assert.equal(panels.work.asStrip, false, 'compact narrows the column; it does not restack it');
    assert.equal(panels.work.collapsed, true, 'the compact form IS the rail');
    assert.equal(panels.work.width, SHELL_SESSIONS_COLLAPSED_WIDTH,
      'the compact column is the same rail the manual collapse produces');
    // The viewport decided that width, so the operator has none to choose.
    assert.equal(panels.work.toggleable, false,
      'a toggle here could not act, and an inert control is a promise not kept');
  });

  test('the docked inspector never appears at compact widths, focused or not', () => {
    for (const focusMode of [false, true]) {
      const panels = describeShellPanels({ ...base, compact: true, focusMode });
      assert.equal(panels.inspector.visible, false);
    }
  });

  test('collapse state is absorbed rather than applied twice at compact widths', () => {
    // Already railed by the viewport: an operator collapse cannot narrow it
    // further, and must not produce a second, different narrow state.
    const wide = describeShellPanels({ ...base, compact: true });
    const alsoCollapsed = describeShellPanels({ ...base, compact: true, workCollapsed: true });
    assert.deepEqual(alsoCollapsed.work, wide.work,
      'compact already IS the collapsed column; collapsing again changes nothing');
  });
});

describe('the shell wires the contract rather than re-deciding it', () => {
  test('panel state is transient shell state, never persisted', () => {
    const store = layoutStore();
    assert.match(store, /focusMode/, 'focus is modelled in the shared layout state');
    assert.doesNotMatch(store, /persist|localStorage|sessionStorage/,
      'panel arrangement must not survive a reload');
  });

  test('the layout reads widths from the contract, not from duplicated numbers', () => {
    const source = layout();
    assert.match(source, /describeShellPanels/, 'the shell asks the contract for its columns');
    assert.doesNotMatch(source, /w-\[(?:232|312)px\]/, 'widths come from the contract constants');
  });

  test('both toggles are real buttons carrying their expanded state', () => {
    assert.match(sessionPanel(), /aria-expanded=/, 'the work toggle exposes its state');
    assert.match(inspectorPanel(), /aria-expanded=/, 'the inspector toggle exposes its state');
  });

  test('no toggle points aria-controls at a region its own branch does not render', () => {
    // RED: SessionPanel built one toggle element with a hardcoded
    // aria-controls="work-list", then returned three different branches. The
    // compact branch renders no #work-list, so the attribute is a promise the
    // markup cannot keep. A dangling reference is worse than no reference:
    // a screen reader announces a control over a region that is not there.
    //
    // The invariant is the REFERENCE, not its spelling: every id a toggle
    // names must actually be rendered. A guarded expression satisfies that by
    // omitting the attribute where the region is absent; a plain literal
    // satisfies it when the region exists in every branch — which is now the
    // case for `#work-list`, since the compact strip that lacked one is gone
    // and both the rail and the expanded list carry the id.
    for (const [name, source] of [
      ['SessionPanel', sessionPanel()],
      ['InspectorPanel', inspectorPanel()],
    ] as const) {
      const refs = [...source.matchAll(/aria-controls=(?:"([^"]*)"|\{([^}]*)\})/g)];
      assert.ok(refs.length > 0, `${name} should still wire a control to its region`);
      for (const [, literal, expression] of refs) {
        if (literal !== undefined) {
          // The region must at least exist in this module. Whether it exists
          // in the branch that is actually on screen is checked where that can
          // be known for certain — in the rendered DOM, by
          // `shell-mockup-parity.browser.test.ts`. Counting branches in source
          // text cannot tell a component's own return from a nested row's.
          const rendered = [...source.matchAll(/id="([^"]*)"/g)].map(([, id]) => id);
          assert.ok(rendered.includes(literal),
            `${name} names #${literal} but never renders it — a dangling reference announces a control over nothing`);
          continue;
        }
        assert.match(expression ?? '', /\?|&&|:/,
          `${name} must guard aria-controls so it is omitted where the region is absent`);
      }
    }
  });

  test('the compact rail renders no toggle, because its width is not chosen', () => {
    // Previously compact was a strip with no column to collapse. It is now the
    // mockup's 44px rail, which the VIEWPORT pins — so the operator still has
    // no width to choose, and the control is withheld by the contract rather
    // than drawn inert.
    assert.equal(describeShellPanels({ ...base, compact: true }).work.toggleable, false);
    assert.equal(describeShellPanels({ ...base, compact: false }).work.toggleable, true,
      'where the width IS the operator’s, the toggle must be offered');
    // And the column obeys it rather than rendering a disabled button.
    assert.match(readSrc('components', 'layout', 'ShellWorkColumn.tsx'),
      /work\.toggleable \? onToggleCollapsed : undefined/,
      'the column must withhold the handler where the toggle cannot act');
  });

  test('the structure canvas offers focus and nothing it cannot back', () => {
    const source = graphify();
    assert.match(source, /toggleFocus|setFocusMode/, 'structure can focus its canvas');
    assert.doesNotMatch(source, /\/api\/(?:runs|agents|cdp|browser\/)/,
      'focus is a layout affordance and wires no new contract');
  });

  test('focusing actually enlarges the graph rather than only renaming a button', () => {
    // RED: focus collapsed the side columns but the graph kept its fixed
    // height, so on /structure the control changed its own label and nothing
    // else the operator could see.
    assert.match(graphify(), /expanded=\{focusMode\}/, 'focus reaches the graph itself');
    const view = readSrc('pages', 'graphify', 'GraphView.tsx');
    assert.match(view, /expanded/, 'the graph renders an expanded size');
    assert.match(view, /\.resize\(\)/,
      'a resized container must be re-fitted or the graph sits mislaid in it');
  });
});

describe('the focus resize survives a graph rebuild', () => {
  test('a pending resize cannot fire against a destroyed Cytoscape instance', () => {
    // RED: the delayed resize captured `cy` from the ref at effect time and
    // fired 220ms later. If the project or digest changed inside that window
    // the rebuild effect destroyed that instance first, and the timer then
    // called .resize()/.fit() on a destroyed graph.
    //
    // The rebuild effect and the resize effect are separate, so React does not
    // order their cleanups for us: the resize callback must re-read the ref at
    // fire time and confirm the instance is both current and alive.
    const source = readSrc('pages', 'graphify', 'GraphView.tsx');

    const body = source.match(/setTimeout\(\(\) => \{([\s\S]*?)\}, \d+\)/)?.[1];
    assert.ok(body, 'the delayed resize must still exist');

    // Comments explain the invariant; they do not enforce it. Measure the code.
    const timer = body.replace(/\/\/.*$/gm, '');

    assert.match(timer, /cyRef\.current/,
      're-read the ref inside the callback; a captured instance may already be destroyed');
    assert.match(timer, /destroyed\(\)/,
      'confirm the instance is alive before touching it — teardown can outrun the timer');

    // Ordering is the invariant, not the variable name: both the re-read and
    // the liveness check must precede any call on the instance, and the check
    // must actually bail out rather than merely being evaluated.
    const firstUse = timer.search(/\.(?:resize|fit)\(/);
    assert.ok(firstUse >= 0, 'the callback must still resize the graph');
    assert.ok(timer.indexOf('cyRef.current') < firstUse,
      'the ref must be re-read before the instance is used');
    assert.ok(timer.indexOf('destroyed()') < firstUse,
      'liveness must be confirmed before the instance is used');
    assert.match(timer.slice(0, firstUse), /\breturn\b/,
      'a dead or absent instance must short-circuit before any call on it');
  });

  test('rebuild teardown clears the ref so a pending timer finds nothing to touch', () => {
    const source = readSrc('pages', 'graphify', 'GraphView.tsx');
    const teardown = source.match(/return \(\) => \{([\s\S]*?)\};/)?.[1] ?? '';
    assert.match(teardown, /cyRef\.current = null/,
      'the destroyed instance must not stay reachable through the ref');
    assert.match(teardown, /cy\.destroy\(\)/);
  });
});

describe('motion', () => {
  test('panel width animates from a shared token, not per-component durations', () => {
    const source = css();
    assert.match(source, /--shell-panel-transition:/, 'one token owns panel motion');
    assert.match(source, /\.shell-panel\b[^{]*\{[^}]*transition:[^}]*var\(--shell-panel-transition\)/s,
      'panels animate through that token');
  });

  test('reduced motion still disables the animation', () => {
    assert.match(css(), /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  });
});
