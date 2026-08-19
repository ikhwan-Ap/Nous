import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { describe } from 'node:test';
import {
  SHELL_HEADER_HEIGHT,
  SHELL_MIN_WIDTH,
  SHELL_SIDEBAR_COLLAPSED,
  SHELL_SIDEBAR_EXPANDED,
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
