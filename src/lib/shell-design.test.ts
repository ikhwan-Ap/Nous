import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { describe } from 'node:test';
import type { InspectorSelection } from './shell-design';
import {
  HOST_DISPATCH_UNAVAILABLE,
  INSPECTOR_MAX_ROWS,
  ROUTES_WITH_PAGE_HEADING,
  SHELL_HEADER_HEIGHT,
  SHELL_MIN_WIDTH,
  SHELL_PANE_INSET,
  SHELL_SIDEBAR_COLLAPSED,
  SHELL_SIDEBAR_EXPANDED,
  describeHeaderTools,
  describeInspector,
  describeNavItem,
  describeWorkspaceRoot,
  headerHeadingLevel,
  isKnownCanvasRoute,
  shouldCollapseSidebar,
  shouldDockInspector,
  shouldShowNarrowViewportNotice,
} from './shell-design';

const root = process.cwd();
const css = () => readFileSync(join(root, 'src', 'index.css'), 'utf8');
const layout = () => readFileSync(join(root, 'src', 'components', 'layout', 'Layout.tsx'), 'utf8');
const sidebar = () => readFileSync(join(root, 'src', 'components', 'layout', 'Sidebar.tsx'), 'utf8');
const header = () => readFileSync(join(root, 'src', 'components', 'layout', 'Header.tsx'), 'utf8');
const layoutStore = () => readFileSync(join(root, 'src', 'stores', 'layoutStore.ts'), 'utf8');
const inspectorPanel = () => readFileSync(join(root, 'src', 'components', 'workspace', 'InspectorPanel.tsx'), 'utf8');

/** Reads a route subtitle straight from config, to compare against the panel. */
function getSubtitle(path: string): string {
  const source = readFileSync(join(root, 'src', 'config.ts'), 'utf8');
  const row = source.match(new RegExp(`'${path}': \\{ title: '[^']*', subtitle: '([^']*)'`));
  assert.ok(row, `config.ts must declare meta for ${path}`);
  return row![1];
}
const notice = () => readFileSync(join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8');

describe('desktop shell contract', () => {
  test('uses the approved compact dimensions', () => {
    assert.equal(SHELL_SIDEBAR_EXPANDED, 232);
    assert.equal(SHELL_SIDEBAR_COLLAPSED, 60);
    assert.equal(SHELL_HEADER_HEIGHT, 52);
    assert.equal(SHELL_MIN_WIDTH, 640);
  });

  test('fails closed to a notice below desktop minimum width', () => {
    assert.equal(shouldShowNarrowViewportNotice(639), true);
    assert.equal(shouldShowNarrowViewportNotice(640), false);
  });

  test('auto-collapses the sidebar below large desktop width', () => {
    assert.equal(shouldCollapseSidebar(1023), true);
    assert.equal(shouldCollapseSidebar(1024), false);
  });
});

describe('shell source contract', () => {
  test('defines the approved light and dark semantic tokens', () => {
    const source = css();
    for (const token of [
      '--background: 60 11% 96%',
      '--foreground: 60 3% 12%',
      '--primary: 26 90% 37%',
      '--border: 45 12% 87%',
      '--background: 60 4% 9%',
      '--foreground: 48 20% 95%',
      '--primary: 38 92% 50%',
      '--border: 45 7% 20%',
    ]) assert.match(source, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  });

  test('keeps the viewport fixed while the designated work pane scrolls', () => {
    assert.match(css(), /html,\s*body,\s*#root\s*\{[^}]*height:\s*100%[^}]*overflow:\s*hidden/s);
    assert.match(layout(), /data-shell-scroll-pane[^>]*className="[^"]*overflow-y-auto/);
  });

  test('has a narrow-window notice and reduced-motion fallback', () => {
    assert.match(layout(), /shouldShowNarrowViewportNotice/);
    assert.match(layout(), /This workspace needs at least/);
    assert.match(css(), /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  });

  test('uses shell constants instead of duplicated dimensions', () => {
    for (const source of [layout(), sidebar(), header()]) {
      assert.doesNotMatch(source, /(?:ml|h)-\[(?:52|60|232)px\]/);
    }
    assert.match(layout(), /SHELL_SIDEBAR_COLLAPSED/);
    assert.match(layout(), /SHELL_SIDEBAR_EXPANDED/);
    assert.match(sidebar(), /SHELL_HEADER_HEIGHT/);
    assert.match(header(), /SHELL_HEADER_HEIGHT/);
  });

  test('keeps compact behavior explicit and removes dead mobile state', () => {
    assert.match(layout(), /compactMode/);
    assert.match(sidebar(), /compactMode/);
    assert.doesNotMatch(layoutStore(), /isMobileOpen|toggleMobile|setMobileOpen/);
    assert.doesNotMatch(sidebar(), /sidebarVariants/);
  });

  test('records the adapted Nakama MIT design source', () => {
    const source = notice();
    assert.match(source, /github\.com\/ahmadrosid\/nakama/);
    assert.match(source, /Copyright \(c\) 2026 ahmadrosid/);
    assert.match(source, /MIT License/);
  });
});

describe('one operator hierarchy', () => {
  test('header and work pane share the single pane inset instead of ad-hoc padding', () => {
    // RED: Layout hardcoded `p-4 lg:p-5` while Header used `px-4`, so the
    // route frame and the header gutter drifted apart at large widths.
    assert.equal(SHELL_PANE_INSET, 16);
    assert.match(layout(), /SHELL_PANE_INSET/);
    assert.match(header(), /SHELL_PANE_INSET/);
    assert.doesNotMatch(layout(), /\bp-4 lg:p-5\b/);
  });

  test('sidebar rail aligns to the same inset as the panes it borders', () => {
    assert.match(sidebar(), /SHELL_PANE_INSET/);
  });

  test('the work pane is the only shell scroll region', () => {
    // Exactly one scroll owner keeps the header and sidebar pinned.
    const panes = layout().match(/overflow-y-auto/g) ?? [];
    assert.equal(panes.length, 1, 'Layout must declare exactly one scrolling pane');
    assert.match(layout(), /data-shell-scroll-pane/);
  });
});

describe('navigation accessibility', () => {
  test('describeNavItem exposes the label as the collapsed accessible name', () => {
    const collapsed = describeNavItem({ label: 'Alerts', collapsed: true, badge: null });
    assert.equal(collapsed.showsInlineLabel, false);
    assert.equal(collapsed.ariaLabel, 'Alerts', 'collapsed rail must keep an accessible name');

    const expanded = describeNavItem({ label: 'Alerts', collapsed: false, badge: null });
    assert.equal(expanded.showsInlineLabel, true);
    assert.equal(expanded.ariaLabel, undefined, 'visible text is already the accessible name');
  });

  test('a badge count stays discoverable when the rail is collapsed', () => {
    // RED: the badge was rendered only when expanded, so collapsing the
    // sidebar silently dropped pending-work count from the whole shell.
    const collapsed = describeNavItem({ label: 'Browser Task Queue', collapsed: true, badge: 3 });
    assert.equal(collapsed.ariaLabel, 'Browser Task Queue, 3 pending');
    assert.equal(collapsed.showsCountBadge, false, 'no room for a number on the rail');
    assert.equal(collapsed.showsBadgeDot, true, 'a dot must still signal pending work');
  });

  test('an expanded badge number is announced, not left as a bare digit', () => {
    // The visible "3" is decorative; the link carries the meaning.
    const expanded = describeNavItem({ label: 'Browser Task Queue', collapsed: false, badge: 3 });
    assert.equal(expanded.showsCountBadge, true);
    assert.equal(expanded.showsBadgeDot, false);
    assert.equal(expanded.ariaLabel, 'Browser Task Queue, 3 pending');
  });

  test('a zero or absent badge never renders an indicator', () => {
    for (const badge of [null, 0]) {
      const item = describeNavItem({ label: 'Alerts', collapsed: false, badge });
      assert.equal(item.showsCountBadge, false, `badge ${badge} must not render`);
      assert.equal(item.showsBadgeDot, false);
    }
  });

  test('the collapsed rail keeps group labels reachable as tooltips', () => {
    const source = sidebar();
    assert.match(source, /TooltipContent/);
    // RED: collapsed groups rendered a bare divider with no accessible name.
    assert.match(source, /aria-label=\{group\.label\}|<span className="sr-only">\{group\.label\}/);
  });

  test('nav marks the active route via NavLink rather than a hand-set attribute', () => {
    const source = sidebar();
    // NavLink derives aria-current="page" from its own match; setting it by
    // hand is discarded, so the shell must not fake it.
    assert.match(source, /<NavLink/);
    assert.doesNotMatch(source, /aria-current=\{/, 'let NavLink own aria-current');
    assert.match(source, /focus-visible:/, 'nav items need a visible keyboard focus ring');
  });

  test('landmarks are labelled so the rail and route frame are distinguishable', () => {
    // The <nav> is the labelled landmark; the <aside> wrapping it must not
    // add a second competing name for the same region.
    assert.match(sidebar(), /<nav\s+aria-label="[^"]+"/s);
    assert.doesNotMatch(sidebar(), /<motion\.aside\s+aria-label=/s);
    assert.match(layout(), /<main[^>]*aria-label=|aria-labelledby=/s);
  });
});

describe('one document heading per route', () => {
  test('the header yields h1 to routes whose page owns one', () => {
    // RED: the header rendered an unconditional h1, so '/', '/tasks',
    // '/control-room', and the 404 shipped two competing document headings.
    assert.equal(headerHeadingLevel('/'), 'h2');
    assert.equal(headerHeadingLevel('/tasks'), 'h2');
    assert.equal(headerHeadingLevel('/control-room'), 'h2');
  });

  test('the header stays h1 where no page heading exists', () => {
    for (const path of ['/chat', '/health', '/alerts', '/storage', '/graphify', '/artifacts', '/smoke']) {
      assert.equal(headerHeadingLevel(path), 'h1', `${path} has no page h1; header must supply it`);
    }
  });

  test('an unmatched path defers to the 404 page heading', () => {
    // NotFound renders its own h1 for anything the router does not match.
    assert.equal(headerHeadingLevel('/nonexistent'), 'h2');
    assert.equal(headerHeadingLevel('/tasks/deep/link'), 'h2', 'nested route still renders the tasks page');
  });

  test('Header renders the level as a tag instead of hardcoding h1', () => {
    const source = header();
    assert.match(source, /headerHeadingLevel/);
    assert.doesNotMatch(source, /motion\.h1/, 'heading tag must be route-derived');
  });

  test('the declared page-heading routes match the actual page sources', () => {
    // Drift guard: keeps ROUTES_WITH_PAGE_HEADING honest without importing TSX.
    const pageFor: Record<string, string> = {
      '/': 'DashboardPage.tsx',
      '/chat': 'ChatPage.tsx',
      '/tasks': 'tasks/index.tsx',
      '/health': 'health/index.tsx',
      '/alerts': 'alerts/index.tsx',
      '/storage': 'storage/index.tsx',
      '/graphify': 'graphify/index.tsx',
      '/artifacts': 'artifacts/index.tsx',
      '/smoke': 'smoke/index.tsx',
      '/control-room': 'control-room/index.tsx',
    };

    for (const [path, file] of Object.entries(pageFor)) {
      const source = readFileSync(join(root, 'src', 'pages', ...file.split('/')), 'utf8');
      const ownsHeading = /<h1[\s>]/.test(source);
      assert.equal(
        ROUTES_WITH_PAGE_HEADING.has(path),
        ownsHeading,
        `${file} ${ownsHeading ? 'renders' : 'does not render'} an h1; ROUTES_WITH_PAGE_HEADING disagrees for ${path}`,
      );
    }

    const notFound = readFileSync(join(root, 'src', 'pages', 'NotFound.tsx'), 'utf8');
    assert.match(notFound, /<h1[\s>]/, 'the 404 page must own its heading for the fallback to be correct');
  });
});

describe('workspace root node', () => {
  test('names the active project and how many others are switchable', () => {
    const root = describeWorkspaceRoot({ activeProject: 'alpha', projects: [{ slug: 'alpha' }, { slug: 'beta' }] });
    assert.equal(root.available, true);
    assert.equal(root.label, 'alpha');
    assert.equal(root.detail, '2 projects');
  });

  test('prefers the projected label over the slug', () => {
    const root = describeWorkspaceRoot({ activeProject: 'alpha', projects: [{ slug: 'alpha', label: 'Alpha' }] });
    assert.equal(root.label, 'Alpha');
    assert.equal(root.detail, '1 project');
  });

  test('an unbootstrapped workspace states the absence instead of inventing one', () => {
    // RED: a workspace root that renders a placeholder name would claim a
    // project identity the service never returned.
    const root = describeWorkspaceRoot({ activeProject: null, projects: [] });
    assert.equal(root.available, false);
    assert.equal(root.label, 'No project projected');
    assert.equal(root.detail, '');
  });

  test('an active project missing from the projected list is still named, not faked away', () => {
    const root = describeWorkspaceRoot({ activeProject: 'alpha', projects: [] });
    assert.equal(root.available, true);
    assert.equal(root.label, 'alpha');
    assert.equal(root.detail, '');
  });
});

describe('contextual header tools', () => {
  test('canvases with a projected context can open the inspector', () => {
    for (const path of ['/graphify', '/artifacts', '/tasks', '/chat']) {
      const inspector = describeHeaderTools(path).find((tool) => tool.id === 'inspector');
      assert.ok(inspector, `${path} must offer the inspector`);
      assert.equal(inspector!.available, true, `${path} projects context to inspect`);
      assert.equal(inspector!.unavailableReason, undefined);
    }
  });

  test('a canvas without a projected selection says why the inspector is off', () => {
    // RED: a permanently enabled inspector would open an empty panel and
    // imply data the route never projects.
    const inspector = describeHeaderTools('/smoke').find((tool) => tool.id === 'inspector');
    assert.ok(inspector);
    assert.equal(inspector!.available, false);
    assert.match(inspector!.unavailableReason ?? '', /\S/);
  });

  test('diff stays visibly unavailable and never becomes a route', () => {
    const diff = describeHeaderTools('/graphify').find((tool) => tool.id === 'diff');
    assert.ok(diff, 'diff must be shown as an unavailable capability, not hidden');
    assert.equal(diff!.available, false);
    assert.match(diff!.unavailableReason ?? '', /\S/);
    for (const tool of describeHeaderTools('/graphify')) {
      assert.equal('path' in tool, false, 'header tools are actions, never invented routes');
    }
  });

  test('every tool carries a label usable as an accessible name', () => {
    for (const path of ['/', '/chat', '/tasks', '/graphify', '/artifacts', '/health', '/alerts', '/storage', '/smoke', '/control-room']) {
      for (const tool of describeHeaderTools(path)) {
        assert.match(tool.label, /\S/, `${path} tool ${tool.id} needs a label`);
        assert.equal(tool.available, tool.unavailableReason === undefined,
          `${path} tool ${tool.id} must give a reason exactly when unavailable`);
      }
    }
  });

  test('Header receives the docked capability instead of deriving it alone', () => {
    // RED: Layout owned compactMode but Header read only the raw store, so a
    // toggle in compact mode set inspectorOpen=true while the panel stayed
    // hidden — aria-pressed lied until an effect closed it a render later.
    assert.match(layout(), /<Header\b[^>]*inspectorDocked=\{/s,
      'Layout must pass the resolved docked capability to Header');
    assert.match(header(), /inspectorDocked/,
      'Header must take the capability as a prop, not re-derive it');
  });

  test('the toggle and its pressed state both read the docked capability', () => {
    const source = header();
    // aria-pressed must reflect what is on screen, not the raw store flag.
    assert.doesNotMatch(source, /aria-pressed=\{[^}]*\binspectorOpen\b/,
      'aria-pressed must not read the raw store flag');
    assert.match(source, /aria-pressed=\{[^}]*inspectorDocked/,
      'aria-pressed must reflect the docked capability');
  });

  test('Layout no longer closes the inspector from a post-render effect', () => {
    // The capability is resolved before render, so no effect should be
    // needed to retroactively correct the store. An explicit onClose
    // handler is fine — this targets useEffect bodies only.
    const effects = layout().match(/useEffect\(\(\) => \{.*?\}, \[[^\]]*\]\);/gs) ?? [];
    for (const effect of effects) {
      assert.doesNotMatch(effect, /setInspectorOpen/,
        'gate the toggle instead of closing the inspector after render');
    }
  });

  test('an unavailable tool stays keyboard-reachable so its reason is discoverable', () => {
    // RED: a natively `disabled` button is removed from the tab order, so a
    // keyboard user could never reach the tooltip explaining why Diff is off.
    const source = header();
    assert.match(source, /aria-disabled=/);
    assert.doesNotMatch(source, /(?<!aria-)\bdisabled=\{!tool\.available\}/,
      'use aria-disabled so the control keeps focus and announces its reason');
  });

  test('an unmatched path offers no contextual tools', () => {
    assert.equal(isKnownCanvasRoute('/graphify'), true);
    assert.equal(isKnownCanvasRoute('/nonexistent'), false);
    assert.deepEqual(describeHeaderTools('/nonexistent'), []);
  });
});

describe('read-only inspector', () => {
  test('is scoped to the canvas, and says so rather than implying per-item data', () => {
    // RED: the tool was labelled "Context inspector" and its reason claimed
    // "per-item context", but no route exposes a selection contract — the
    // panel only ever showed route-level detail.
    const inspector = describeInspector('/graphify');
    assert.equal(inspector.scope, 'canvas');
    assert.match(inspector.title, /Graphify Structure/);
    assert.equal(inspector.readOnly, true);
    for (const tool of describeHeaderTools('/graphify')) {
      assert.doesNotMatch(tool.label, /per-item|selection|node/i);
      assert.doesNotMatch(tool.unavailableReason ?? '', /per-item context/i);
    }
  });

  test('adds detail the header does not already show, instead of echoing it', () => {
    // RED: title+subtitle duplicated the header verbatim, so the panel cost
    // canvas width and told the operator nothing new.
    const inspector = describeInspector('/graphify');
    const meta = { title: 'Graphify Structure', subtitle: getSubtitle('/graphify') };
    assert.notEqual(inspector.summary, meta.subtitle,
      'the inspector must not repeat the header subtitle verbatim');
    assert.ok(inspector.details.length > 0, 'the panel must carry real detail');
    for (const row of inspector.details) {
      assert.match(row.label, /\S/);
      assert.match(row.value, /\S/);
    }
  });

  test('names the route it is describing so the scope is unambiguous', () => {
    const inspector = describeInspector('/tasks');
    const route = inspector.details.find((row) => row.label === 'Route');
    assert.ok(route, 'the panel must state which route it describes');
    assert.equal(route!.value, '/tasks');
  });

  test('the mini-chat affordance is disabled and states the host boundary', () => {
    // RED: an enabled composer would imply the frontend can dispatch to a
    // host that is not connected.
    const inspector = describeInspector('/tasks');
    assert.equal(inspector.chat.enabled, false);
    assert.equal(inspector.chat.notice, HOST_DISPATCH_UNAVAILABLE);
    assert.match(HOST_DISPATCH_UNAVAILABLE, /not connected/i);
  });

  test('an unknown canvas reports no projected context instead of a generic panel', () => {
    const inspector = describeInspector('/nonexistent');
    assert.equal(inspector.title, 'No context projected');
    assert.deepEqual(inspector.details, []);
    assert.equal(inspector.chat.enabled, false);
  });

  test('the panel renders the modelled details rather than its own prose', () => {
    // RED: the panel showed a fixed blurb, so details added to the model
    // would never reach the screen.
    const source = inspectorPanel();
    assert.match(source, /inspector\.details\.map/, 'the panel must render the modelled rows');
    assert.match(source, /'Item details'\s*:\s*'Canvas details'/,
      'the landmark must name the scope actually on screen');
  });

  test('the panel never claims a selected item without one being passed', () => {
    for (const path of ['/chat', '/tasks', '/graphify', '/artifacts']) {
      const inspector = describeInspector(path);
      assert.equal(inspector.scope, 'canvas',
        `${path} with no selection must stay canvas-level`);
    }
    // Strip comments: the file may legitimately explain the selection boundary.
    const code = inspectorPanel().replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(code, /useState|useQuery|fetch\(/,
      'the panel renders passed-in projection only; it never sources selection itself');
  });
});

describe('transient item selection', () => {
  const PROJECT = 'warehouse';
  const graphNode: InspectorSelection = {
    route: '/graphify',
    project: PROJECT,
    kind: 'Node',
    id: 'src/lib/api.ts',
    rows: [{ label: 'Kind', value: 'module' }],
  };

  test('a selection on its own route and project scopes the panel to the item', () => {
    const inspector = describeInspector('/graphify', graphNode, PROJECT);
    assert.equal(inspector.scope, 'item');
    assert.match(inspector.title, /src\/lib\/api\.ts/, 'the panel must name the selected item');
    assert.match(inspector.title, /Node/, 'the panel must name what kind of item it is');
    for (const row of graphNode.rows) {
      assert.ok(
        inspector.details.some((d) => d.label === row.label && d.value === row.value),
        `projected row ${row.label} must reach the panel`,
      );
    }
  });

  test('a selection from another route never renders on this one', () => {
    // RED: a selection left in transient state would render its rows against
    // an unrelated canvas, attributing one route's data to another.
    for (const path of ['/tasks', '/chat', '/artifacts']) {
      const inspector = describeInspector(path, graphNode, PROJECT);
      assert.equal(inspector.scope, 'canvas', `${path} must ignore a /graphify selection`);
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
    const inspector = describeInspector('/graphify', graphNode, 'other-project');
    assert.equal(inspector.scope, 'canvas', 'a foreign project must fail closed to canvas scope');
    assert.doesNotMatch(inspector.title, /src\/lib\/api\.ts/);
    for (const row of inspector.details) {
      assert.notEqual(row.value, 'module', 'no foreign-project row may render');
    }
  });

  test('an unresolved project fails closed rather than rendering the item', () => {
    // Before bootstrap resolves there is no identity to match against, so a
    // held selection cannot be proven to belong to what is on screen.
    for (const project of [null, undefined, '']) {
      const inspector = describeInspector('/graphify', graphNode, project as string | null);
      assert.equal(inspector.scope, 'canvas', `project ${JSON.stringify(project)} must fail closed`);
    }
    // A selection that never carried an identity is equally unprovable.
    const identityless = { ...graphNode, project: '' };
    assert.equal(describeInspector('/graphify', identityless, PROJECT).scope, 'canvas');
  });

  test('a null selection falls back to the truthful canvas details', () => {
    const fallback = describeInspector('/graphify', null, PROJECT);
    assert.deepEqual(fallback, describeInspector('/graphify'),
      'no selection must be identical to the canvas-only projection');
    assert.equal(fallback.scope, 'canvas');
    assert.match(fallback.summary, /No item is selected/);
  });

  test('a selection on an unmatched path claims no context at all', () => {
    // A route the shell does not project cannot host a truthful item panel.
    const stale = { ...graphNode, route: '/nonexistent' };
    const inspector = describeInspector('/nonexistent', stale, PROJECT);
    assert.equal(inspector.scope, 'canvas');
    assert.equal(inspector.title, 'No context projected');
    assert.deepEqual(inspector.details, []);
  });

  test('a selection with no projected rows still states the route it belongs to', () => {
    const bare = describeInspector(
      '/tasks',
      { route: '/tasks', project: PROJECT, kind: 'Task', id: 'T-1', rows: [] },
      PROJECT,
    );
    assert.equal(bare.scope, 'item');
    const route = bare.details.find((row) => row.label === 'Route');
    assert.equal(route?.value, '/tasks', 'item scope must stay unambiguous about its canvas');
  });

  test('item scope stays read-only with the composer still closed', () => {
    // RED: selection is a read path; it must not unlock dispatch.
    const inspector = describeInspector('/graphify', graphNode, PROJECT);
    assert.equal(inspector.readOnly, true);
    assert.equal(inspector.chat.enabled, false);
    assert.equal(inspector.chat.notice, HOST_DISPATCH_UNAVAILABLE);
  });

  test('item rows are bounded and truncation is disclosed, never silently clipped', () => {
    // RED: an unbounded row list would overflow the compact inspector and
    // either clip rows with no notice or hand the panel a second scroll owner.
    const many = Array.from({ length: INSPECTOR_MAX_ROWS + 7 }, (_, i) => ({
      label: `Row ${i}`,
      value: `v${i}`,
    }));
    const inspector = describeInspector('/graphify', { ...graphNode, rows: many }, PROJECT);
    const projected = inspector.details.filter((row) => row.label !== 'Route');
    assert.equal(projected.length, INSPECTOR_MAX_ROWS, 'rows must be capped at the declared bound');
    assert.ok(inspector.truncated, 'the panel must admit rows were dropped');
    assert.match(inspector.truncatedNotice ?? '', new RegExp(String(many.length)),
      'the notice must state how many rows the canvas actually projected');

    const exact = describeInspector(
      '/graphify',
      { ...graphNode, rows: many.slice(0, INSPECTOR_MAX_ROWS) },
      PROJECT,
    );
    assert.equal(exact.truncated, false, 'a list at the cap is complete, not truncated');
    assert.equal(exact.truncatedNotice, undefined, 'no notice without truncation');
  });

  test('duplicate row labels stay distinguishable as React keys', () => {
    // RED: the panel keyed rows by label alone, so two rows sharing a label
    // collided and React dropped one from an ordered read-only list.
    const dupes = [{ label: 'Path', value: 'a.ts' }, { label: 'Path', value: 'b.ts' }];
    const inspector = describeInspector('/graphify', { ...graphNode, rows: dupes }, PROJECT);
    const values = inspector.details.filter((r) => r.label === 'Path').map((r) => r.value);
    assert.deepEqual(values, ['a.ts', 'b.ts'], 'both same-labelled rows must survive the contract');

    const source = inspectorPanel();
    assert.doesNotMatch(source, /key=\{row\.label\}/, 'label alone is not a unique key');
    assert.match(source, /\.map\(\(row,\s*(\w+)\)[\s\S]{0,200}?key=\{`?\$\{?\1/,
      'the ordered list must key by index to stay collision-safe');
  });

  test('only the inner details list scrolls, never the aside or the shell pane', () => {
    const source = inspectorPanel();
    // The aside is a flex column; a scroll region here would compete with the
    // work pane for shell scroll ownership.
    assert.doesNotMatch(source, /<aside[^>]*overflow-y-auto/s, 'the aside must not scroll');
    assert.match(source, /<dl[^>]*overflow-y-auto/s, 'the bounded row list owns its own overflow');
    assert.equal((source.match(/overflow-y-auto/g) ?? []).length, 1,
      'exactly one scroll region inside the inspector');
    assert.match(source, /min-h-0/, 'a flex child needs min-h-0 to bound instead of grow');
  });

  test('the scrollable row list is reachable and operable by keyboard', () => {
    // RED: the capped list holds only <dt>/<dd> text, so it has no focusable
    // descendant. A keyboard-only operator could never scroll it, making the
    // rows past the fold unreachable without a pointer.
    const source = inspectorPanel();
    const list = source.match(/<dl\b[^>]*>/s)?.[0] ?? '';
    assert.match(list, /overflow-y-auto/, 'this test must be reading the scroll region');
    assert.match(list, /tabIndex=\{0\}/,
      'a scroll container with no focusable content must take focus itself');
    assert.match(list, /focus-visible:/,
      'a focusable region needs a visible focus indicator');
    // Focusable regions must also be announced; a bare tab stop is a trap.
    assert.match(list, /role="group"|aria-label=/,
      'the focusable list needs an accessible name or role');
  });

  test('selection is transient shell state with a single clearing setter', () => {
    const store = layoutStore();
    assert.match(store, /selection/, 'the shell must model selection');
    assert.match(store, /setSelection/, 'one setter both selects and clears');
    assert.doesNotMatch(store, /persist|localStorage|sessionStorage/,
      'selection must not survive a reload');
  });

  test('the render-time guard reads the authoritative project, not a copy', () => {
    // Clearing on switch is necessary but not sufficient: effects run after
    // paint. Layout must hand describeInspector the live activeProject so the
    // stale frame is impossible, and read it from the one authoritative store.
    const source = layout();
    assert.match(source, /useAuthStore\(\(s\) => s\.activeProject\)/,
      'Layout must read the authoritative project identity');
    assert.match(source, /<InspectorPanel[\s\S]*?activeProject=\{activeProject\}[\s\S]*?\/>/,
      'the panel must receive the live project to match against');
  });

  test('route and active-project switches clear the selection', () => {
    // RED: switching project keeps the pathname, so the route guard alone
    // would leave the previous project's item selected and rendering.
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

describe('workspace root accessibility', () => {
  test('the workspace root tooltip trigger is keyboard focusable', () => {
    // RED: the trigger was a plain <div>, which Radix does not make
    // focusable. Collapsed, the tooltip is the only place the project count
    // appears, so a keyboard user could never reach it.
    const source = sidebar();
    // Skip any JSX comment between the trigger and the element it wraps.
    const trigger = source.match(/<TooltipTrigger asChild>\s*(?:\{\/\*.*?\*\/\}\s*)?<(\w+)([^>]*)>/s);
    assert.ok(trigger, 'the workspace root must have a tooltip trigger');
    const [, tag, attrs] = trigger!;
    assert.ok(tag === 'button' || /tabIndex=\{0\}/.test(attrs),
      `tooltip trigger <${tag}> must be focusable (a button or tabIndex={0})`);
  });

  test('the workspace root is a labelled non-interactive region, not a fake control', () => {
    // It neither switches nor discloses anything — the header owns project
    // switching — so it must not be announced as a button.
    const source = sidebar();
    assert.doesNotMatch(source, /<TooltipTrigger asChild>\s*(?:\{\/\*.*?\*\/\}\s*)?<button/s,
      'the root performs no action; do not announce it as a button');
    assert.match(source, /role="group"|aria-label=\{`?\$\{?workspace/,
      'the focusable root needs an explicit accessible name');
  });
});

describe('inspector docking rule', () => {
  test('docks only when opened on a canvas that projects context', () => {
    assert.equal(shouldDockInspector({ open: true, available: true, compact: false }), true);
    assert.equal(shouldDockInspector({ open: false, available: true, compact: false }), false);
    assert.equal(shouldDockInspector({ open: true, available: false, compact: false }), false);
  });

  test('a compact viewport has no room to dock', () => {
    // RED: the panel was hidden below 1024px while the header toggle still
    // reported aria-pressed="true", so the control contradicted the screen.
    assert.equal(shouldDockInspector({ open: true, available: true, compact: true }), false);
  });
});

describe('shell composition contract', () => {
  test('the inspector is transient shell state, never persisted', () => {
    const store = layoutStore();
    assert.match(store, /inspectorOpen/);
    assert.doesNotMatch(store, /persist|localStorage|sessionStorage/,
      'panel and selection state must not survive a reload');
  });

  test('the workspace tree and inspector render from the shell contract, not ad-hoc copies', () => {
    assert.match(sidebar(), /describeWorkspaceRoot/);
    assert.match(header(), /describeHeaderTools/);
    assert.match(layout(), /InspectorPanel|describeInspector/);
  });

  test('the shell adds no dispatch, session, or diff surface', () => {
    for (const source of [layout(), sidebar(), header(), inspectorPanel()]) {
      assert.doesNotMatch(source, /to="\/diff"|path="\/diff"/);
    }
    // Project switch is the shell's one pre-existing mutation; the tree,
    // contextual tools, and inspector add none.
    for (const source of [layout(), sidebar(), inspectorPanel()]) {
      assert.doesNotMatch(source, /method:\s*['"]POST['"]/);
    }
    assert.equal((header().match(/method:\s*['"]POST['"]/g) ?? []).length, 1,
      'the header must keep exactly the project-switch mutation');
    assert.match(header(), /switchProjectWithConfirm/);
  });

  test('the inspector docks beside the canvas without taking scroll ownership', () => {
    const panes = layout().match(/overflow-y-auto/g) ?? [];
    assert.equal(panes.length, 1, 'the work pane stays the only shell scroll owner');
    assert.match(layout(), /ResizablePanelGroup/, 'dock with the installed resizable primitive');
    // The inspector itself is bounded content. Its one internal scroll region
    // is the capped row list, which is nested inside the panel and so never
    // competes with the work pane for shell scroll ownership.
    assert.doesNotMatch(inspectorPanel(), /<aside[^>]*overflow-y-auto/s,
      'the inspector panel is not a second shell scroll region');
    // react-resizable-panels wraps each panel in a div that defaults to
    // `overflow: auto`; left alone it becomes a competing scroll owner.
    const docked = layout().match(/<ResizablePanel\b[^>]*>/gs) ?? [];
    assert.equal(docked.length, 2, 'canvas panel plus inspector panel');
    for (const panel of docked) {
      assert.match(panel, /overflow:\s*'hidden'/, 'each panel must yield scrolling to the work pane');
    }

    // react-resizable-panels v4 reads a bare number as PIXELS, so
    // defaultSize={30} would dock the inspector as a 30px sliver.
    for (const size of layout().match(/\b(?:default|min|max)Size=\{?[^\s/>]+/g) ?? []) {
      assert.match(size, /=["']\d+(?:\.\d+)?%["']$/,
        `panel sizes must be explicit percentage strings, found: ${size}`);
    }
  });
});

describe('semantic token discipline', () => {
  test('the shell paints from semantic tokens, not raw palette colors', () => {
    for (const source of [layout(), sidebar(), header()]) {
      assert.doesNotMatch(source, /\b(?:bg|text|border)-(?:slate|gray|zinc|neutral|amber|blue)-\d{2,3}\b/);
    }
  });

  test('no page-specific dark-mode overrides remain for unused palette classes', () => {
    // RED: index.css shipped ~25 `.dark .text-slate-*` !important rules for
    // classes no component uses anymore. Only the slider needs bg-white.
    const source = css();
    const overrides = source.match(/^\.dark \.[a-z-]+.*!important;/gm) ?? [];
    assert.ok(overrides.length <= 1, `expected the override block to be dead code, found:\n${overrides.join('\n')}`);
    assert.doesNotMatch(source, /--override-(?:bg|surface|border|text|muted-text)/);
  });

  test('scrollbar styling follows the theme instead of fixed light-mode greys', () => {
    // RED: the thumb was hardcoded #cbd5e1, invisible on the dark surface.
    const source = css();
    assert.doesNotMatch(source, /#cbd5e1|#94a3b8/);
    assert.match(source, /scrollbar-thin[^}]*\{[^}]*hsl\(var\(--/s);
  });

  test('line-clamp comes from the framework, not a hand-rolled copy', () => {
    assert.doesNotMatch(css(), /-webkit-line-clamp/);
  });
});
