import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { describe } from 'node:test';
import {
  ROUTES_WITH_PAGE_HEADING,
  SHELL_HEADER_HEIGHT,
  SHELL_MIN_WIDTH,
  SHELL_PANE_INSET,
  SHELL_SIDEBAR_COLLAPSED,
  SHELL_SIDEBAR_EXPANDED,
  describeNavItem,
  headerHeadingLevel,
  shouldCollapseSidebar,
  shouldShowNarrowViewportNotice,
} from './shell-design';

const root = process.cwd();
const css = () => readFileSync(join(root, 'src', 'index.css'), 'utf8');
const layout = () => readFileSync(join(root, 'src', 'components', 'layout', 'Layout.tsx'), 'utf8');
const sidebar = () => readFileSync(join(root, 'src', 'components', 'layout', 'Sidebar.tsx'), 'utf8');
const header = () => readFileSync(join(root, 'src', 'components', 'layout', 'Header.tsx'), 'utf8');
const layoutStore = () => readFileSync(join(root, 'src', 'stores', 'layoutStore.ts'), 'utf8');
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
