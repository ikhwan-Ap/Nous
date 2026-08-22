/**
 * Browser-task surface contract tests (Task #363).
 *
 * Source-text guards in the established frontend convention (node:test +
 * readFileSync, see artifacts-page.test.ts) plus one behavioral SSR check for
 * the regression that actually bit: a project switch showing the PRIOR
 * project's rows.
 *
 * Scope: the three surfaces that read /api/browser-tasks —
 *   src/pages/tasks/index.tsx      (queue + per-task evidence/activity)
 *   src/components/chat/TaskCardBar.tsx (chat bar + detail modal)
 *   src/components/layout/Sidebar.tsx   (nav count badge)
 *
 * Server-trusted scoping is deliberately preserved: browser-tasks-routes.ts
 * derives ctx.projectSlug from the SERVER's active project (server.ts) and
 * ignores any caller-supplied slug, per AGENTS.md ("Caller arguments cannot
 * select audience, trust, project binding, or approval"). So these surfaces
 * must NOT call withProjectSlug() on browser-task URLs. activeProject belongs
 * in the QUERY KEY only — as a cache discriminator, not as an authority claim.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const srcDir = fileURLToPath(new URL('..', import.meta.url));
const readSrc = (...parts: string[]) => readFileSync(join(srcDir, ...parts), 'utf8');

const TASKS_PAGE = readSrc('pages', 'tasks', 'index.tsx');
const TASK_CARD_BAR = readSrc('components', 'chat', 'TaskCardBar.tsx');
const SIDEBAR = readSrc('components', 'layout', 'Sidebar.tsx');

const SURFACES: [string, string][] = [
  ['pages/tasks/index.tsx', TASKS_PAGE],
  ['components/chat/TaskCardBar.tsx', TASK_CARD_BAR],
  ['components/layout/Sidebar.tsx', SIDEBAR],
];

/** Every `queryKey: [...]` literal in a source file. */
function queryKeys(source: string): string[] {
  return [...source.matchAll(/queryKey:\s*\[([^\]]*)\]/g)].map((m) => m[1]);
}

test('every browser-task query key is scoped by activeProject', () => {
  // THE BUG: keys like ['browser-tasks-list', filter] are identical across
  // projects, so TanStack serves project A's cached rows under project B until
  // a refetch lands. The active project must be part of the cache identity.
  let checked = 0;
  for (const [name, source] of SURFACES) {
    for (const key of queryKeys(source)) {
      if (!/browser-task|nav-task/.test(key)) continue;
      checked += 1;
      assert.match(
        key,
        /activeProject/,
        `${name}: queryKey [${key}] reads browser-task data but is not scoped by activeProject`,
      );
    }
  }
  // Guard the guard: if a refactor renames the keys, this test must not
  // silently pass by checking nothing.
  assert.ok(checked >= 6, `expected to check at least 6 browser-task query keys, checked ${checked}`);
});

test('browser-task queries wait for a trusted project identity', () => {
  // Without gating, the first render fires a request under activeProject=null
  // and caches the answer against a null key; the row then appears for whatever
  // project resolves next. Peers (alerts, storage, graphify, control-room) all
  // gate on the project being known.
  for (const [name, source] of SURFACES) {
    assert.match(
      source,
      /enabled:\s*(Boolean\(activeProject\)|!!activeProject)/,
      `${name}: browser-task queries must be gated on a resolved activeProject`,
    );
  }
});

test('browser-task URLs keep server-trusted scoping (no caller-supplied slug)', () => {
  // routeBrowserTasks binds ctx.projectSlug from the server's own active
  // project and never reads a query param. Appending one would imply the
  // browser can select project scope, which it cannot.
  for (const [name, source] of SURFACES) {
    assert.doesNotMatch(
      source,
      /withProjectSlug\s*\(\s*[`'"]\/api\/browser-tasks/,
      `${name}: must not attach a caller-supplied projectSlug to a browser-task URL`,
    );
  }
});

test('no browser-task surface renders a raw error message', () => {
  // error.message from fetch/ApiError can carry backend paths, stack fragments,
  // or connection strings. Every rendered failure goes through the bounded
  // describeApiFailure() copy.
  for (const [name, source] of SURFACES) {
    assert.doesNotMatch(source, /\{\s*\w+(?:Query)?\.error\??\.message\s*\}/, `${name}: renders a raw error.message`);
    assert.doesNotMatch(source, /\{\s*err\.message\s*\}/, `${name}: renders a raw err.message`);
  }
  for (const [name, source] of [SURFACES[0], SURFACES[1]] as [string, string][]) {
    assert.match(source, /describeApiFailure/, `${name}: must describe failures through the bounded helper`);
  }
});

test('tasks page does not print operator database configuration', () => {
  // The old unavailable copy named NOUS_DATABASE_URL, telling every browser
  // user how the backend is wired. Environment/connection detail is operator
  // knowledge, not UI copy.
  for (const [name, source] of SURFACES) {
    assert.doesNotMatch(source, /NOUS_DATABASE_URL/, `${name}: must not name a backend env var in UI copy`);
    assert.doesNotMatch(source, /DATABASE_URL|connection string/i, `${name}: must not leak backend connection detail`);
  }
});

test('tasks page h1 agrees with the route metadata', async () => {
  // The header renders h2 for /tasks (ROUTES_WITH_PAGE_HEADING), so the page
  // h1 is the document heading. Two different names for one route ("Control
  // Layer Tasks" vs the nav item "Browser Task Queue") makes the sidebar, the
  // header subtitle, and the page disagree about where the user is.
  const { getPageMeta } = await import('../config');
  const title = getPageMeta('/tasks').title;
  assert.equal(title, 'Browser Task Queue');

  const h1 = TASKS_PAGE.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
  assert.ok(h1, 'tasks page must own an <h1> (ROUTES_WITH_PAGE_HEADING includes /tasks)');
  const body = h1[1].trim();
  // Either the literal title, or derived from getPageMeta so it cannot drift.
  assert.ok(
    body.includes(title) || /getPageMeta|pageTitle|meta\.title/.test(body),
    `tasks page <h1> renders ${JSON.stringify(body)}, which does not agree with getPageMeta('/tasks').title = ${JSON.stringify(title)}`,
  );
  assert.doesNotMatch(TASKS_PAGE, /Control Layer Tasks/, 'the stale heading must be gone');
});

test('rows cached under another project are not rendered for the active one', async () => {
  // The regression, behaviorally. Note on method: zustand serves
  // getInitialState() as its SSR snapshot, so under renderToString the page's
  // activeProject is always the initial null — setState cannot drive it here.
  // That limitation still lets us prove the property that matters, because
  // "null" is simply a project identity that is not "alpha": rows cached under
  // alpha must stay invisible while the page's identity is anything else.
  // With the old unscoped key ['browser-tasks-list', filter] the seeded entry
  // WOULD be served here, so this fails against the bug and passes against the
  // fix.
  const React = await import('react');
  (globalThis as typeof globalThis & { React?: typeof React }).React = React;
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { renderToString } = await import('react-dom/server');
  const { TasksPage } = await import('../pages/tasks');

  const ALPHA_ONLY = 'alpha-only-instruction-marker';
  const alphaTask = {
    id: 'task-alpha-1',
    selectionId: 'sel-1',
    instruction: ALPHA_ONLY,
    status: 'pending',
    priority: 'normal',
    assignedAgentName: null,
    ownerSessionId: null,
    lockStatus: 'unclaimed',
    lockExpiresAt: null,
    aggregatorCaseId: null,
    executorJobId: null,
    currentStep: null,
    stepIndex: null,
    stepTotal: null,
    createdBy: 'test',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const render = () =>
    renderToString(React.createElement(QueryClientProvider, { client }, React.createElement(TasksPage)));

  // Seed BOTH shapes of the other project's entry: the scoped key, and the
  // unscoped ['browser-tasks-list', filter] the buggy build used. Seeding the
  // legacy shape is what makes this test bite — under the old key the page
  // would read this entry and print alpha's row.
  client.setQueryData(['browser-tasks-list', 'alpha', 'all'], { tasks: [alphaTask], count: 1 });
  client.setQueryData(['browser-tasks-list', 'all'], { tasks: [alphaTask], count: 1 });
  assert.doesNotMatch(
    render(),
    new RegExp(ALPHA_ONLY),
    'rows cached under project "alpha" (or under a project-less key) must not render for a different active project',
  );

  // Control: the same payload under THIS page's own identity does render, so
  // the assertion above is real isolation and not a page that renders nothing.
  const { useAuthStore } = await import('../stores/authStore');
  const ssrProject = useAuthStore.getInitialState().activeProject;
  client.setQueryData(['browser-tasks-list', ssrProject, 'all'], { tasks: [alphaTask], count: 1 });
  assert.match(render(), new RegExp(ALPHA_ONLY), 'rows cached under the active identity must render');
});
