/**
 * Shell contract.
 *
 * What survived the recomposition: the semantic token discipline, one shell
 * scroll owner, the narrow-viewport fail-closed notice, and the route+project
 * guarded read-only inspector. What did not: the route header, its
 * title/subtitle catalog, the project switcher, and the grouped nav.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { describe } from 'node:test';
import type { InspectorSelection } from './shell-design';
import {
  HOST_DISPATCH_UNAVAILABLE,
  INSPECTOR_MAX_ROWS,
  SHELL_MIN_WIDTH,
  SHELL_PANE_INSET,
  SHELL_RAIL_WIDTH,
  SHELL_SESSIONS_WIDTH,
  describeInspector,
  describeWorkspaceRoot,
  isKnownCanvasRoute,
  shouldCollapseSessions,
  shouldShowNarrowViewportNotice,
} from './shell-design';

const root = process.cwd();
const css = () => readFileSync(join(root, 'src', 'index.css'), 'utf8');
const layout = () => readFileSync(join(root, 'src', 'components', 'layout', 'Layout.tsx'), 'utf8');
const sidebar = () => readFileSync(join(root, 'src', 'components', 'layout', 'Sidebar.tsx'), 'utf8');

describe('desktop shell dimensions', () => {
  test('uses the approved column widths', () => {
    assert.equal(SHELL_SESSIONS_WIDTH, 232);
    assert.equal(SHELL_RAIL_WIDTH, 52);
    assert.equal(SHELL_MIN_WIDTH, 640);
    assert.equal(SHELL_PANE_INSET, 16);
  });

  test('fails closed to a notice below desktop minimum width', () => {
    assert.equal(shouldShowNarrowViewportNotice(639), true);
    assert.equal(shouldShowNarrowViewportNotice(640), false);
  });

  test('collapses the session panel at the approved compact width', () => {
    // The approved mockup switches at `@media(max-width:900px)`, and a CSS
    // max-width query is inclusive — so 900 is already compact and 901 is not.
    // This used to read 1023/1024, which was the shell's own invented edge.
    assert.equal(shouldCollapseSessions(900), true);
    assert.equal(shouldCollapseSessions(901), false);
  });
});

describe('shell source contract', () => {
  test('defines a complete light and dark semantic token set', () => {
    // Structure only. The VALUES belong to the approved mockup, and
    // src/lib/theme-mockup-parity.test.ts asserts them by reading that file —
    // restating them here made this a second copy that went stale the moment
    // the palette was corrected, and failed the real change rather than
    // catching a real defect.
    const source = css();
    for (const selector of [':root', '.dark']) {
      const at = source.indexOf(`${selector} {`);
      assert.notEqual(at, -1, `${selector} must define a palette`);
      const block = source.slice(at, source.indexOf('}', at));
      for (const token of ['background', 'foreground', 'primary', 'border', 'ring', 'muted-foreground']) {
        assert.match(block, new RegExp(`--${token}:\\s*[\\d.]+ [\\d.]+% [\\d.]+%;`),
          `${selector} must define --${token} as an HSL triple`);
      }
    }
  });

  test('keeps the viewport fixed while the designated work pane scrolls', () => {
    assert.match(css(), /html,\s*body,\s*#root\s*\{[^}]*height:\s*100%[^}]*overflow:\s*hidden/s);
    assert.match(layout(), /data-shell-scroll-pane[^>]*\n?\s*[^>]*className="[^"]*overflow-y-auto/);
  });

  test('has a narrow-window notice and reduced-motion fallback', () => {
    assert.match(layout(), /shouldShowNarrowViewportNotice|viewportWidth < SHELL_MIN_WIDTH/);
    assert.match(layout(), /This workspace needs at least/);
    assert.match(css(), /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  });

  test('uses shell constants instead of duplicated dimensions', () => {
    for (const source of [layout(), sidebar()]) {
      assert.doesNotMatch(source, /(?:ml|h)-\[(?:52|60|232)px\]/);
    }
    assert.match(sidebar(), /SHELL_RAIL_WIDTH/);
  });

});

describe('one operator hierarchy', () => {
  test('the work pane is the only shell scroll region', () => {
    const panes = layout().match(/overflow-y-auto/g) ?? [];
    assert.equal(panes.length, 1, 'Layout must declare exactly one scrolling pane');
    assert.match(layout(), /data-shell-scroll-pane/);
  });

  test('landmarks are labelled so the rail and canvas are distinguishable', () => {
    assert.match(sidebar(), /<nav\s+aria-label="[^"]+"/s);
    assert.match(layout(), /<main[^>]*aria-label=|aria-labelledby=/s);
  });
});

describe('workspace identity', () => {
  test('names the active project from projected identity', () => {
    const root_ = describeWorkspaceRoot({ activeProject: 'alpha', projects: [{ slug: 'alpha' }, { slug: 'beta' }] });
    assert.equal(root_.available, true);
    assert.equal(root_.label, 'alpha');
  });

  test('prefers the projected label over the slug', () => {
    const root_ = describeWorkspaceRoot({ activeProject: 'alpha', projects: [{ slug: 'alpha', label: 'Alpha' }] });
    assert.equal(root_.label, 'Alpha');
  });

  test('an unbootstrapped workspace states the absence instead of inventing one', () => {
    const root_ = describeWorkspaceRoot({ activeProject: null, projects: [] });
    assert.equal(root_.available, false);
    assert.equal(root_.label, 'No project projected');
  });

  test('an active project missing from the projected list is still named, not faked away', () => {
    const root_ = describeWorkspaceRoot({ activeProject: 'alpha', projects: [] });
    assert.equal(root_.available, true);
    assert.equal(root_.label, 'alpha');
  });

  test('identity carries no switchable-project count, because nothing switches', () => {
    // RED: the count existed only to feed the deleted switcher's tooltip.
    const root_ = describeWorkspaceRoot({ activeProject: 'alpha', projects: [{ slug: 'alpha' }, { slug: 'beta' }] });
    assert.equal(root_.detail, '');
  });
});

describe('read-only inspector contract', () => {
  const PROJECT = 'warehouse';
  const workItem: InspectorSelection = {
    route: '/',
    project: PROJECT,
    kind: 'Task',
    id: 'src/lib/api.ts',
    rows: [{ label: 'Kind', value: 'module' }],
  };

  test('the known canvas is strictly the primary Work route', () => {
    assert.equal(isKnownCanvasRoute('/'), true);
    for (const removed of ['/structure', '/evidence', '/nonexistent']) {
      assert.equal(isKnownCanvasRoute(removed), false, `${removed} must not be a known canvas`);
    }
  });

  test('a selection on its own route and project scopes the description to the item', () => {
    const inspector = describeInspector('/', workItem, PROJECT);
    assert.equal(inspector.scope, 'item');
    assert.match(inspector.title, /src\/lib\/api\.ts/, 'the description must name the selected item');
    assert.match(inspector.summary, /Task/, 'the description must name what kind of item it is');
    for (const row of workItem.rows) {
      assert.ok(
        inspector.details.some((d) => d.label === row.label && d.value === row.value),
        `projected row ${row.label} must reach the description`,
      );
    }
  });

  test('a selection from another route or project fails closed to canvas scope', () => {
    assert.equal(describeInspector('/', workItem, 'other-project').scope, 'canvas');
    for (const project of [null, undefined, '']) {
      assert.equal(describeInspector('/', workItem, project as string | null).scope, 'canvas');
    }
    assert.equal(describeInspector('/', { ...workItem, project: '' }, PROJECT).scope, 'canvas');
    assert.equal(describeInspector('/', { ...workItem, route: '/other' }, PROJECT).scope, 'canvas');
    assert.equal(describeInspector('/', null, PROJECT).scope, 'canvas');
    assert.equal(describeInspector('/nonexistent', { ...workItem, route: '/nonexistent' }, PROJECT).scope, 'canvas');
  });

  test('item scope stays read-only with bounded rows and truthful tabs', () => {
    const inspector = describeInspector('/', workItem, PROJECT);
    assert.equal(inspector.readOnly, true);
    assert.equal(inspector.chat.enabled, false);
    assert.equal(inspector.chat.notice, HOST_DISPATCH_UNAVAILABLE);
    assert.deepEqual(inspector.tabs.map((t) => t.id), ['detail']);
    assert.deepEqual(describeInspector('/').tabs, []);

    const many = Array.from({ length: INSPECTOR_MAX_ROWS + 7 }, (_, i) => ({
      label: `Row ${i}`,
      value: `v${i}`,
    }));
    const capped = describeInspector('/', { ...workItem, rows: many }, PROJECT);
    assert.equal(capped.details.length, INSPECTOR_MAX_ROWS);
    assert.equal(capped.truncated, true);
    assert.match(capped.truncatedNotice ?? '', new RegExp(String(many.length)));

    const withEvidence = describeInspector('/', {
      ...workItem,
      evidence: [{ uri: 'artifact://run-1/report.json', trust: 'verified', freshness: 'fresh' }],
    }, PROJECT);
    assert.deepEqual(withEvidence.tabs.map((t) => t.id), ['detail', 'evidence']);
  });
});

describe('semantic token discipline', () => {
  test('the shell paints from semantic tokens, not raw palette colors', () => {
    for (const source of [layout(), sidebar()]) {
      assert.doesNotMatch(source, /\b(?:bg|text|border)-(?:slate|gray|zinc|neutral|amber|blue)-\d{2,3}\b/);
    }
  });

  test('no page-specific dark-mode overrides remain for unused palette classes', () => {
    const source = css();
    const overrides = source.match(/^\.dark \.[a-z-]+.*!important;/gm) ?? [];
    assert.ok(overrides.length <= 1, `expected the override block to be dead code, found:\n${overrides.join('\n')}`);
    assert.doesNotMatch(source, /--override-(?:bg|surface|border|text|muted-text)/);
  });

  test('scrollbar styling follows the theme instead of fixed light-mode greys', () => {
    const source = css();
    assert.doesNotMatch(source, /#cbd5e1|#94a3b8/);
    assert.match(source, /scrollbar-thin[^}]*\{[^}]*hsl\(var\(--/s);
  });

  test('line-clamp comes from the framework, not a hand-rolled copy', () => {
    assert.doesNotMatch(css(), /-webkit-line-clamp/);
  });
});
