/**
 * Shell composition contract.
 *
 * The shell is four columns: a narrow icon rail for sections, a 232px
 * work/session panel, the canvas, and a contextual inspector. There is no
 * global route header and no project switcher — the window is the project,
 * and its identity lives in the sidebar.
 *
 * Source-text assertions in the established convention (node:test +
 * readFileSync), because the repo runner has no DOM library.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { describe } from 'node:test';
import {
  RAIL_SECTIONS,
  SHELL_RAIL_WIDTH,
  SHELL_SESSIONS_COLLAPSED_WIDTH,
  SHELL_SESSIONS_WIDTH,
  describeRailSection,
  describeShellPanels,
} from './shell-design';

const root = process.cwd();
const readSrc = (...parts: string[]) => readFileSync(join(root, 'src', ...parts), 'utf8');

const app = () => readSrc('App.tsx');
const layout = () => readSrc('components', 'layout', 'Layout.tsx');
const sidebar = () => readSrc('components', 'layout', 'Sidebar.tsx');
const config = () => readSrc('config.ts');
/**
 * The Work surface as composed: the canvas page, the shared lifecycle read it
 * consumes, and the work column that read feeds. The column became shell
 * chrome in the mockup re-slice, so a rule about "the work surface" now spans
 * three files instead of one. Reading them together keeps every `doesNotMatch`
 * covering more source than before, never less.
 */
const workCanvas = () => [
  readSrc('pages', 'WorkPage.tsx'),
  readSrc('lib', 'use-lifecycle-work.ts'),
  readSrc('components', 'layout', 'ShellWorkColumn.tsx'),
].join('\n');
const taskEvidence = () => readSrc('components', 'workspace', 'TaskEvidence.tsx');

describe('column composition', () => {
  test('the rail is narrow and the work panel keeps the approved 232px', () => {
    assert.equal(SHELL_SESSIONS_WIDTH, 232);
    assert.ok(SHELL_RAIL_WIDTH >= 48 && SHELL_RAIL_WIDTH <= 64,
      `the rail is an icon strip, got ${SHELL_RAIL_WIDTH}px`);
  });

  test('the shell renders rail, work panel, canvas and inspector', () => {
    const source = layout();
    assert.match(source, /SHELL_RAIL_WIDTH/, 'the rail owns a declared width');
    assert.match(source, /SHELL_SESSIONS_WIDTH/, 'the work panel owns a declared width');
    assert.match(source, /InspectorPanel/, 'the inspector docks beside the canvas');
  });

  test('the work pane remains the single shell scroll owner', () => {
    const panes = layout().match(/overflow-y-auto/g) ?? [];
    assert.equal(panes.length, 1, 'exactly one shell scroll region');
    assert.match(layout(), /data-shell-scroll-pane/);
  });
});

describe('no global route header, no project switcher', () => {
  test('the removed Header component is gone from the tree and the shell', () => {
    // RED: the shell rendered a route title/subtitle bar above every canvas,
    // duplicating what the sidebar and canvas already say.
    assert.equal(existsSync(join(root, 'src', 'components', 'layout', 'Header.tsx')), false,
      'Header.tsx must be deleted, not merely unrendered');
    assert.doesNotMatch(layout(), /<Header\b|from '\.\/Header'/);
  });

  test('no route title/subtitle catalog survives in config', () => {
    const source = config();
    assert.doesNotMatch(source, /getPageMeta|pageMeta|PageMeta/,
      'the route title/subtitle catalog belongs to the deleted header');
    assert.doesNotMatch(source, /subtitle:/);
  });

  test('nothing in the shell switches project', () => {
    // The window is the project. Switching belonged to the deleted header.
    for (const [name, source] of [['Layout', layout()], ['Sidebar', sidebar()]] as const) {
      assert.doesNotMatch(source, /switchProjectWithConfirm|Switch Project|\/api\/project/,
        `${name} must not offer a project switcher`);
      assert.doesNotMatch(source, /method:\s*['"]POST['"]/,
        `${name} must issue no mutation`);
    }
  });

  test('the project name is stated in the sidebar as identity, not as a control', () => {
    const source = sidebar();
    assert.match(source, /describeWorkspaceRoot/, 'identity comes from the shell contract');

    // The elements that carry the workspace name are the ones under test. An
    // earlier version banned every tooltip-wrapped <button> in the rail, which
    // also caught controls that are legitimately controls (the theme toggle).
    // What must never become a button is the identity itself — and every
    // element bearing that name is checked, not just the first, so a second
    // copy rendered as a button cannot slip in behind a compliant one.
    const identities = [...source.matchAll(/<(\w+)[^>]*aria-label=\{workspace\.label\}/g)];
    assert.ok(identities.length > 0, 'the rail must name the workspace it belongs to');
    for (const [, tag] of identities) {
      assert.notEqual(tag, 'button',
        'the workspace root performs nothing; it must not be announced as a button');
    }
    assert.doesNotMatch(source, /setActiveProject|onProjectChange/,
      'the window is the project: the rail offers no project switcher');
  });
});

describe('rejected dashboard and operator surfaces are gone', () => {
  test('the card-grid dashboard and Control Room no longer exist', () => {
    for (const path of [
      ['pages', 'DashboardPage.tsx'],
      ['pages', 'control-room', 'index.tsx'],
      ['pages', 'control-room', 'ImportProjectCard.tsx'],
      ['components', 'shared', 'ControlRoomChecklist.tsx'],
      ['components', 'shared', 'ControlRoomStatusGrid.tsx'],
      ['components', 'shared', 'FolderBrowser.tsx'],
      ['components', 'shared', 'KpiCard.tsx'],
    ]) {
      assert.equal(existsSync(join(root, 'src', ...path)), false,
        `${path.join('/')} belongs to the rejected composition`);
    }
  });

  test('no route mounts a dashboard, control room, or upload browser', () => {
    const source = app();
    for (const gone of ['DashboardPage', 'ControlRoomPage', 'FolderBrowser', 'control-room']) {
      assert.doesNotMatch(source, new RegExp(gone), `App.tsx must not mount ${gone}`);
    }
  });

  test('Storage is removed rather than kept as duplicated diagnostics', () => {
    // YAGNI: its only content was a second view of counts the service already
    // exposes elsewhere. The backend route is untouched.
    assert.equal(existsSync(join(root, 'src', 'pages', 'storage')), false);
    assert.doesNotMatch(app(), /StoragePage|\/storage/);
  });

  test('no KPI card grid survives anywhere in the pages', () => {
    for (const page of ['WorkPage.tsx']) {
      assert.doesNotMatch(readSrc('pages', page), /KpiCard/, `${page} must not use KPI cards`);
    }
  });
});

describe('icon rail navigation', () => {
  test('retained legacy paths redirect to their current surfaces', () => {
    const source = app();
    for (const [from, to] of [
      ['/tasks', '/'],
      ['/artifacts', '/evidence'],
      ['/graphify', '/structure'],
      ['/smoke', '/checks'],
    ]) {
      assert.match(source, new RegExp(`<Route\\s+path="${from}"\\s+element=\\{<Navigate replace to="${to}" />\\}\\s*/>`));
    }
  });

  test('every rail section is route-backed so deep links keep working', () => {
    const routes = new Set([...app().matchAll(/<Route\s+path="([^"]+)"/g)].map((m) => m[1]));
    assert.ok(RAIL_SECTIONS.length > 0, 'the rail must carry sections');
    for (const section of RAIL_SECTIONS) {
      assert.ok(routes.has(section.path), `rail section ${section.id} must point at a declared route`);
    }
  });

  test('the rail invents no session, agent, run, or diff destination', () => {
    for (const section of RAIL_SECTIONS) {
      assert.doesNotMatch(section.path, /^\/(?:diff|runs?|agents?|dispatch)/,
        `no backend contract backs ${section.path}`);
    }
  });

  test('rail sections are unique and each carries an accessible name', () => {
    const seen = new Set<string>();
    for (const section of RAIL_SECTIONS) {
      assert.equal(seen.has(section.id), false, `duplicate rail section ${section.id}`);
      seen.add(section.id);
      const described = describeRailSection(section, section.path);
      assert.match(described.label, /\S/, `${section.id} needs a spoken label`);
      assert.equal(described.current, true, 'a section on its own path is current');
    }
  });

  test('a section is not marked current on another route', () => {
    const [first] = RAIL_SECTIONS;
    assert.equal(describeRailSection(first, '/definitely-not-a-route').current, false);
  });

  test('no route-group catalog remains in config', () => {
    // The grouped nav catalog is replaced by the rail plus contextual work.
    assert.doesNotMatch(config(), /navGroups|NavGroup|advanced:/,
      'the route-group catalog is replaced by the icon rail');
  });
});

describe('the canvas wires only live read contracts', () => {
  test('it reads the lifecycle work projection and nothing invented', () => {
    const source = workCanvas();
    assert.match(source, /\/api\/lifecycle\/recent-work/,
      'the canvas projects trusted lifecycle work');
    for (const invented of [
      '/api/runs',
      '/api/agents',
      '/api/orchestration',
      '/api/executor-pool/run',
      '/api/browser/screenshot',
      '/api/browser/evidence',
    ]) {
      assert.equal(source.includes(invented), false,
        `${invented} is unavailable or removed; the canvas must not call it`);
    }
  });

  test('the browser adapter queue is never lifecycle authority on this surface', () => {
    // The browser adapter is an optional trusted adapter (AGENTS.md rule 11),
    // not the lifecycle authority for what work exists.
    assert.equal(workCanvas().includes('/api/browser-tasks'), false,
      'the adapter queue must not back the primary Work surface');
  });

  test('the canvas owns exactly one bounded Browser read and no privileged mutation', () => {
    const source = workCanvas();
    const verbs = source.match(/method:\s*['"](?:POST|PUT|PATCH|DELETE)['"]/gi) ?? [];
    assert.ok(verbs.length <= 1, 'at most one mutation-shaped request belongs to this canvas');
    assert.equal(verbs.every((verb) => /post/i.test(verb)), true,
      'only the accepted digest-only Browser read may use a mutation-shaped method');
    // The project-slug binding is asserted for the mutation that exists, not
    // demanded of a canvas that has none: removing Browser capture must not
    // leave a safety test requiring the route come back.
    if (verbs.length === 1) {
      assert.match(source, /withProjectSlug\(['"]\/api\/browser\/read['"],\s*projectSlug\)/);
    }
    for (const privileged of ['/api/host-control', '/api/browser/connect', '/api/browser/disconnect']) {
      assert.equal(source.includes(privileged), false,
        `${privileged} is not owned by this canvas`);
    }
  });

  test('the lifecycle read carries the slug its route resolves from', () => {
    // Unlike browser-tasks (server-owned scope), lifecycle-routes.ts reads
    // `projectSlug` off the query string, and still proves that identity
    // against its own registration authority before returning anything.
    const source = workCanvas();
    assert.match(source, /withProjectSlug\([^)]*recent-work[^)]*\)/,
      'the recent-work URL must carry the project slug the route requires');
  });

  test('project identity gates the read instead of rendering an empty queue', () => {
    // RED: an ungated query rendered "no work" before identity resolved,
    // asserting an empty queue it had not been allowed to ask about.
    assert.match(workCanvas(), /enabled:\s*Boolean\(activeProject\)/);
  });
});

describe('bounded evidence projection', () => {
  test('task evidence requests and renders at most its declared bound', () => {
    const source = taskEvidence();
    assert.match(source, /TASK_EVIDENCE_MAX\s*=\s*50/);
    assert.match(source, /evidence\?limit=\$\{TASK_EVIDENCE_MAX\}/);
    assert.match(source, /\.slice\(0, TASK_EVIDENCE_MAX\)/);
    assert.match(source, /if \(selections\.length === 0 && count === 0\)/,
      'a count greater than rendered data must disclose the mismatch, not claim nothing exists');
    assert.match(source, /Showing the most recent \{selections\.length\} of \{count\} captured items\./);
  });
});

describe('accessibility and responsive behaviour survive the recomposition', () => {
  test('the narrow-viewport notice still fails closed below the minimum', () => {
    assert.match(layout(), /shouldShowNarrowViewportNotice/);
    assert.match(layout(), /This workspace needs at least/);
  });

  test('collapsing the work panel never strips the only route to other work', () => {
    // RED: the panel was hidden outright below 1024px, so between 640 and
    // 1023 the operator could see the selected work but could not reach any
    // other item — the list was the sole navigation into it.
    const source = workCanvas();
    assert.doesNotMatch(source, /className="hidden [^"]*lg:block"/,
      'the work list must not simply vanish at compact widths');
    // Adaptation is now decided once, in the contract, and applied to the same
    // column rather than re-decided per surface: compact resolves to the
    // mockup's rail. Asserted on the contract, since that is where the rule
    // moved when the column became shell chrome.
    const compact = describeShellPanels({
      compact: true, focusMode: false, workCollapsed: false,
      inspectorCollapsed: false, inspectorAvailable: false,
    });
    assert.equal(compact.work.visible, true, 'the compact viewport still reaches other work');
    assert.equal(compact.work.width, SHELL_SESSIONS_COLLAPSED_WIDTH,
      'it narrows to the rail rather than being dropped');
  });

  test('the shell paints from semantic tokens, not raw palette colours', () => {
    for (const source of [layout(), sidebar(), workCanvas()]) {
      assert.doesNotMatch(source, /\b(?:bg|text|border)-(?:slate|gray|zinc|neutral|amber|blue)-\d{2,3}\b/);
    }
  });

  test('reduced motion is still honoured', () => {
    assert.match(readSrc('index.css'), /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
    assert.match(layout(), /MotionConfig reducedMotion="user"|useReducedMotion/);
  });

  test('landmarks stay labelled and distinguishable', () => {
    assert.match(sidebar(), /<nav\s+aria-label="[^"]+"/s);
    assert.match(layout(), /<main[^>]*aria-label=|aria-labelledby=/s);
  });

  test('exactly one document heading is owned by the canvas, not a shell header', () => {
    // With the header deleted, the page itself is the only heading source.
    // The one <h1> left in Layout belongs to the narrow-viewport notice, which
    // REPLACES the whole shell — in that state it is the only heading rendered,
    // and the canvas never mounts beside it.
    const source = layout();
    const headings = source.match(/<h1[\s>]/g) ?? [];
    assert.equal(headings.length, 1, 'only the fail-closed notice may own a heading');
    const notice = source.match(/if \(shouldShowNarrowViewportNotice[\s\S]*?\n  \}/)?.[0] ?? '';
    assert.match(notice, /<h1[\s>]/, 'the heading must sit inside the notice that replaces the shell');
    assert.match(workCanvas(), /<h1[\s>]/, 'the canvas owns the document heading');
  });
});
