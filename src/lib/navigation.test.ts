/**
 * Navigation reachability contract.
 *
 * The icon rail is the only navigation the shell has: there is no header, no
 * grouped nav catalog, and no project switcher. That makes reachability a
 * contract rather than a convenience — a route declared in App.tsx but absent
 * from the rail is reachable by deep link alone, which is an orphan route.
 *
 * The approved workspace mockup (`docs/design/mockups/nous-product-workspace.html`) puts
 * six sections behind the rail — work, evidence, structure, health, alerts,
 * checks — and closes the rail with the theme toggle. These tests hold the
 * shell to exactly that, and to nothing beyond it.
 *
 * Source-text assertions in the established convention (node:test +
 * readFileSync), because the repo runner has no DOM library.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { describe } from 'node:test';
import { RAIL_SECTIONS, describeRailSection, describeThemeToggle } from './shell-design';

const root = process.cwd();
const readSrc = (...parts: string[]) => readFileSync(join(root, 'src', ...parts), 'utf8');

const app = () => readSrc('App.tsx');
const sidebar = () => readSrc('components', 'layout', 'Sidebar.tsx');

/** Routes that render a surface: redirects and the catch-all are not destinations. */
function renderedRoutes(): string[] {
  return [...app().matchAll(/<Route\s+path="([^"]+)"\s+element=\{<(\w+)/g)]
    .filter(([, path, element]) => path !== '*' && element !== 'Navigate')
    .map(([, path]) => path);
}

describe('no orphan routes', () => {
  test('every rendered route is reachable from the rail', () => {
    // RED: /health, /alerts and /checks were declared as routes but carried no
    // rail entry, so the only way to reach them was to already know the URL.
    const railPaths = new Set(RAIL_SECTIONS.map((section) => section.path));
    for (const path of renderedRoutes()) {
      assert.ok(
        railPaths.has(path),
        `${path} renders a surface but no rail section points at it — either navigate to it or remove the route`,
      );
    }
  });

  test('the rail points at nothing the router does not render', () => {
    const rendered = new Set(renderedRoutes());
    for (const section of RAIL_SECTIONS) {
      assert.ok(rendered.has(section.path), `rail section ${section.id} must point at a rendered route`);
    }
  });

  test('the rail carries the six approved sections in the approved order', () => {
    assert.deepEqual(
      RAIL_SECTIONS.map((section) => section.path),
      ['/', '/evidence', '/structure', '/health', '/alerts', '/checks'],
    );
  });

  test('deleted surfaces are not reintroduced as routes or rail sections', () => {
    const source = app();
    for (const gone of [
      'DashboardPage', 'ControlRoomPage', 'StoragePage', 'control-room', '/storage',
      // The approved workspace is the Work canvas; the separate Chat surface and its
      // route were folded into it and must not reappear as a second workspace.
      'ChatPage', '/chat',
    ]) {
      assert.equal(source.includes(gone), false, `${gone} belongs to the rejected composition`);
    }
    for (const section of RAIL_SECTIONS) {
      assert.doesNotMatch(section.path, /^\/(?:dashboard|control-room|storage|chat)/);
    }
  });
});

describe('a section is current only on its own subtree', () => {
  test('an unrelated route that merely shares a prefix is not current', () => {
    // RED: `pathname.startsWith(section.path)` made /healthz — a 404 — light up
    // the Health icon, so the rail claimed a destination the router never
    // rendered. Matching is exact, or on a real path segment.
    for (const section of RAIL_SECTIONS) {
      if (section.path === '/') continue;
      assert.equal(describeRailSection(section, `${section.path}z`).current, false,
        `${section.path}z is a different route and must not mark ${section.id} current`);
      assert.equal(describeRailSection(section, `${section.path}-archive`).current, false,
        `${section.path}-archive must not mark ${section.id} current`);
    }
  });

  test('a section is current on its own path and on its nested children', () => {
    for (const section of RAIL_SECTIONS) {
      assert.equal(describeRailSection(section, section.path).current, true,
        `${section.id} is current on its own path`);
      if (section.path === '/') continue;
      assert.equal(describeRailSection(section, `${section.path}/detail`).current, true,
        `${section.id} stays current on a nested child route`);
    }
  });

  test('the work section does not swallow every other route', () => {
    const work = RAIL_SECTIONS.find((section) => section.path === '/');
    assert.ok(work, 'the rail carries a work section');
    assert.equal(describeRailSection(work, '/').current, true);
    for (const other of RAIL_SECTIONS.filter((section) => section.path !== '/')) {
      assert.equal(describeRailSection(work, other.path).current, false,
        `work must not be current on ${other.path}`);
    }
  });
});

describe('rail theme toggle', () => {
  test('it names the theme it would switch to, not the one in force', () => {
    // RED: the approved rail closes with a theme toggle; the shell had none,
    // leaving the persisted theme unreachable from the workspace.
    assert.equal(describeThemeToggle('light').label, 'Switch to dark theme');
    assert.equal(describeThemeToggle('light').next, 'dark');
    assert.equal(describeThemeToggle('dark').label, 'Switch to light theme');
    assert.equal(describeThemeToggle('dark').next, 'light');
  });

  test('the rail renders the toggle against the persisted theme store', () => {
    const source = sidebar();
    assert.match(source, /describeThemeToggle/, 'the rail derives its label from the shell contract');
    assert.match(source, /useAppStore/, 'the toggle drives the persisted theme, not local state');
  });

  test('the toggle is a button whose accessible name comes from the contract', () => {
    // Bound to the contract-derived label rather than to any button: a
    // hardcoded aria-label would drift from describeThemeToggle the moment
    // the wording changed, and the name is the whole affordance here.
    const source = sidebar();
    const toggle = source.match(/<button[^>]*aria-label=\{themeToggle\.label\}[^>]*>/s);
    assert.ok(toggle, 'the theme toggle is a <button> labelled from themeToggle.label');
    assert.match(toggle[0], /onClick=\{toggleTheme\}/,
      'the toggle drives the persisted store toggle, not local state');
  });

  test('the workspace identity still is not a control', () => {
    // The window is the project: identity is named, never offered as a switcher.
    assert.doesNotMatch(sidebar(), /setActiveProject|project-switcher/,
      'the rail states workspace identity and performs no project switch');
  });
});
