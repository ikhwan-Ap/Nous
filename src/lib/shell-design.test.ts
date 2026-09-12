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
const layoutStore = () => readFileSync(join(root, 'src', 'stores', 'layoutStore.ts'), 'utf8');
const inspectorPanel = () => readFileSync(join(root, 'src', 'components', 'workspace', 'InspectorPanel.tsx'), 'utf8');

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

describe('read-only inspector', () => {
  const PROJECT = 'warehouse';
  const graphNode: InspectorSelection = {
    route: '/structure',
    project: PROJECT,
    kind: 'Node',
    id: 'src/lib/api.ts',
    rows: [{ label: 'Kind', value: 'module' }],
  };

  test('the known canvases are exactly the rail destinations', () => {
    for (const path of ['/', '/structure', '/evidence']) {
      assert.equal(isKnownCanvasRoute(path), true, `${path} must be a known canvas`);
    }
    assert.equal(isKnownCanvasRoute('/nonexistent'), false);
  });

  test('a selection on its own route and project scopes the panel to the item', () => {
    const inspector = describeInspector('/structure', graphNode, PROJECT);
    assert.equal(inspector.scope, 'item');
    assert.match(inspector.title, /src\/lib\/api\.ts/, 'the panel must name the selected item');
    assert.match(inspector.summary, /Node/, 'the panel must name what kind of item it is');
    for (const row of graphNode.rows) {
      assert.ok(
        inspector.details.some((d) => d.label === row.label && d.value === row.value),
        `projected row ${row.label} must reach the panel`,
      );
    }
  });

  test('a selection from another route never renders on this one', () => {
    for (const path of ['/', '/evidence']) {
      const inspector = describeInspector(path, graphNode, PROJECT);
      assert.equal(inspector.scope, 'canvas', `${path} must ignore a /structure selection`);
      assert.doesNotMatch(inspector.title, /src\/lib\/api\.ts/);
      for (const row of inspector.details) {
        assert.notEqual(row.value, 'module', `${path} must not render the foreign selection rows`);
      }
    }
  });

  test('a selection from another project never renders, even on the same route', () => {
    // RED: the clearing effect runs after render, so a project switch showed
    // one frame of the previous project's item under the new project's
    // identity. The route matches — only the project tells them apart.
    const inspector = describeInspector('/structure', graphNode, 'other-project');
    assert.equal(inspector.scope, 'canvas', 'a foreign project must fail closed to canvas scope');
    assert.doesNotMatch(inspector.title, /src\/lib\/api\.ts/);
  });

  test('an unresolved project fails closed rather than rendering the item', () => {
    for (const project of [null, undefined, '']) {
      const inspector = describeInspector('/structure', graphNode, project as string | null);
      assert.equal(inspector.scope, 'canvas', `project ${JSON.stringify(project)} must fail closed`);
    }
    const identityless = { ...graphNode, project: '' };
    assert.equal(describeInspector('/structure', identityless, PROJECT).scope, 'canvas');
  });

  test('a null selection falls back to the truthful canvas description', () => {
    const fallback = describeInspector('/structure', null, PROJECT);
    assert.deepEqual(fallback, describeInspector('/structure'));
    assert.equal(fallback.scope, 'canvas');
  });

  test('a selection on an unmatched path claims no context at all', () => {
    const stale = { ...graphNode, route: '/nonexistent' };
    const inspector = describeInspector('/nonexistent', stale, PROJECT);
    assert.equal(inspector.scope, 'canvas');
    assert.deepEqual(inspector.details, []);
    assert.deepEqual(inspector.tabs, []);
  });

  test('item scope stays read-only with the composer still closed', () => {
    const inspector = describeInspector('/structure', graphNode, PROJECT);
    assert.equal(inspector.readOnly, true);
    assert.equal(inspector.chat.enabled, false);
    assert.equal(inspector.chat.notice, HOST_DISPATCH_UNAVAILABLE);
  });

  test('item rows are bounded and truncation is disclosed, never silently clipped', () => {
    const many = Array.from({ length: INSPECTOR_MAX_ROWS + 7 }, (_, i) => ({
      label: `Row ${i}`,
      value: `v${i}`,
    }));
    const inspector = describeInspector('/structure', { ...graphNode, rows: many }, PROJECT);
    assert.equal(inspector.details.length, INSPECTOR_MAX_ROWS, 'rows must be capped at the declared bound');
    assert.ok(inspector.truncated, 'the panel must admit rows were dropped');
    assert.match(inspector.truncatedNotice ?? '', new RegExp(String(many.length)));

    const exact = describeInspector('/structure', { ...graphNode, rows: many.slice(0, INSPECTOR_MAX_ROWS) }, PROJECT);
    assert.equal(exact.truncated, false, 'a list at the cap is complete, not truncated');
    assert.equal(exact.truncatedNotice, undefined);
  });

  test('tabs appear only where real data sits behind them', () => {
    // RED: a fixed Agent/Graph/Evidence tab strip would open empty panels for
    // data no contract carries.
    // The tab used to be offered on the Work ROUTE, then filled by fetching a
    // browser-task evidence route with a lifecycle event id — the wrong owner,
    // the wrong identity, and an empty panel whenever it found nothing. Which
    // is precisely what this test's own title forbids. A tab is now offered
    // when the SELECTION carries pointers, and not otherwise.
    const withoutEvidence = describeInspector('/', { ...graphNode, route: '/' }, PROJECT);
    assert.deepEqual(withoutEvidence.tabs.map((t) => t.id), ['detail'],
      'work carrying no evidence must not open an empty evidence tab');

    const onWork = describeInspector('/', {
      ...graphNode,
      route: '/',
      evidence: [{ uri: 'artifact://run-1/report.json', trust: 'verified', freshness: 'fresh' }],
    }, PROJECT);
    assert.deepEqual(onWork.tabs.map((t) => t.id), ['detail', 'evidence'],
      'evidence the selection actually carries earns a tab');
    assert.equal(onWork.evidence.length, 1, 'and the panel is handed those same pointers');

    const onStructure = describeInspector('/structure', graphNode, PROJECT);
    assert.deepEqual(onStructure.tabs.map((t) => t.id), ['detail'],
      'structure projects no evidence feed, so it gets no evidence tab');

    for (const inspector of [onWork, onStructure]) {
      for (const tab of inspector.tabs) {
        assert.doesNotMatch(tab.label, /agent|graph|trace|tool/i,
          'no tab may promise per-agent or tool-trace data that does not exist');
      }
    }
  });

  test('inspector tabs use the installed accessible primitive', () => {
    const source = inspectorPanel();
    assert.match(source, /from '@\/components\/ui\/tabs'/);
    assert.match(source, /<TabsList[^>]*aria-label="Details sections"/);
    assert.match(source, /<TabsTrigger[\s\S]*value=\{t\.id\}/);
    assert.match(source, /<TabsContent value="detail"/);
    assert.match(source, /<TabsContent value="evidence"/);
  });

  test('canvas scope offers no tabs at all', () => {
    assert.deepEqual(describeInspector('/').tabs, []);
  });

  test('duplicate row labels stay distinguishable as React keys', () => {
    const dupes = [{ label: 'Path', value: 'a.ts' }, { label: 'Path', value: 'b.ts' }];
    const inspector = describeInspector('/structure', { ...graphNode, rows: dupes }, PROJECT);
    const values = inspector.details.filter((r) => r.label === 'Path').map((r) => r.value);
    assert.deepEqual(values, ['a.ts', 'b.ts'], 'both same-labelled rows must survive the contract');

    const source = inspectorPanel();
    assert.doesNotMatch(source, /key=\{row\.label\}/, 'label alone is not a unique key');
    assert.match(source, /\.map\(\(row,\s*(\w+)\)[\s\S]{0,200}?key=\{`?\$\{?\1/,
      'the ordered list must key by index to stay collision-safe');
  });

  test('each inspector panel scrolls internally, never the aside', () => {
    const source = inspectorPanel();
    assert.doesNotMatch(source, /<aside[^>]*overflow-y-auto/s, 'the aside itself must not scroll');
    assert.equal((source.match(/overflow-y-auto/g) ?? []).length, 2,
      'detail and evidence each need a bounded panel scroll region');
    assert.match(source, /min-h-0/, 'a flex child needs min-h-0 to bound instead of grow');
  });

  test('selection is transient shell state with a single clearing setter', () => {
    const store = layoutStore();
    assert.match(store, /selection/, 'the shell must model selection');
    assert.match(store, /setSelection/, 'one setter both selects and clears');
    assert.doesNotMatch(store, /persist|localStorage|sessionStorage/,
      'selection must not survive a reload');
  });

  test('the render-time guard reads the authoritative project, not a copy', () => {
    const source = layout();
    assert.match(source, /useAuthStore\(\(s\) => s\.activeProject\)/,
      'Layout must read the authoritative project identity');
    assert.match(source, /<InspectorPanel[\s\S]*?activeProject=\{activeProject\}[\s\S]*?\/>/,
      'the panel must receive the live project to match against');
  });

  test('route and active-project switches clear the selection', () => {
    const source = layout();
    const clearing = (source.match(/useEffect\(\(\) => \{[\s\S]*?\}, \[[^\]]*\]\);/g) ?? [])
      .filter((effect) => /setSelection\(null\)/.test(effect));
    assert.equal(clearing.length, 1, 'exactly one effect must reset selection');
    const deps = clearing[0].match(/\}, \[([^\]]*)\]\);$/)?.[1] ?? '';
    assert.match(deps, /pathname/, 'a route switch must clear selection');
    assert.match(deps, /activeProject/, 'an active-project switch must clear selection');
  });

  test('the panel renders the passed selection rather than reaching for the store', () => {
    const source = inspectorPanel();
    assert.match(source, /selection/, 'the panel must accept the selection it renders');
    assert.doesNotMatch(source, /useLayoutStore|useAuthStore/,
      'the panel stays a pure projection of its props');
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
