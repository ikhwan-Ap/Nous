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
const DASHBOARD = readSrc('pages', 'DashboardPage.tsx');

const SURFACES: [string, string][] = [
  ['pages/tasks/index.tsx', TASKS_PAGE],
  ['components/chat/TaskCardBar.tsx', TASK_CARD_BAR],
  ['components/layout/Sidebar.tsx', SIDEBAR],
  // Dashboard reads the same endpoint and must obey the same invariant.
  ['pages/DashboardPage.tsx', DASHBOARD],
];

/**
 * One query definition: the `queryKey: [...]` literal plus the option block it
 * belongs to, so `enabled` can be judged per query instead of once per file.
 * A whole-file "does the word appear anywhere" check passes as soon as ONE
 * query is gated, which is exactly how an ungated sibling slips through.
 */
interface QueryBlock {
  key: string;
  body: string;
}

function queryBlocks(source: string): QueryBlock[] {
  const blocks: QueryBlock[] = [];
  for (const m of source.matchAll(/queryKey:\s*\[([^\]]*)\]/g)) {
    const start = m.index ?? 0;
    // The option block ends at the next queryKey or the end of file; that
    // window holds this query's own `enabled`.
    const rest = source.slice(start + m[0].length);
    const nextKey = rest.search(/queryKey:\s*\[/);
    blocks.push({ key: m[1], body: nextKey === -1 ? rest : rest.slice(0, nextKey) });
  }
  return blocks;
}

/** Browser-task/nav-task queries only; other feeds have their own rules. */
function taskQueryBlocks(source: string): QueryBlock[] {
  return queryBlocks(source).filter((b) => /browser-task|nav-task/.test(b.key));
}

/**
 * Renders a component to HTML with the auth store reporting `project`.
 *
 * Method note: under renderToString, useSyncExternalStore reads zustand's
 * SERVER snapshot, which is the object returned by getInitialState() — so
 * useAuthStore.setState() is invisible here, and so is reassigning the hook's
 * own getInitialState property (useStore closes over the internal store api,
 * not the copied property). The object itself is a stable reference, so
 * setting the field on it is the seam the SSR snapshot actually reads.
 * Always restored.
 */
async function renderWithProject(
  project: string | null,
  element: () => Promise<unknown>,
): Promise<string> {
  const React = await import('react');
  (globalThis as typeof globalThis & { React?: typeof React }).React = React;
  const { renderToString } = await import('react-dom/server');
  const { useAuthStore } = await import('../stores/authStore');

  const initial = useAuthStore.getInitialState() as { activeProject: string | null };
  const previous = initial.activeProject;
  initial.activeProject = project;
  try {
    return renderToString((await element()) as Parameters<typeof renderToString>[0]);
  } finally {
    initial.activeProject = previous;
  }
}

/**
 * Resolves `enabled: X` to the project-identity test it ultimately performs.
 * `enabled: ready` is only a gate if `ready` is itself defined from
 * activeProject, so the alias is followed to its definition rather than
 * trusted by name. This is what makes `enabled: expanded` fail.
 */
function gatesOnActiveProject(body: string, source: string): boolean {
  const enabled = body.match(/enabled:\s*([^,\n]+)/);
  if (!enabled) return false;
  const expr = enabled[1].trim();
  if (/activeProject/.test(expr)) return true;
  // Follow a single level of indirection: `const <ident> = ...activeProject...`
  const ident = expr.match(/^[A-Za-z_$][\w$]*$/)?.[0];
  if (!ident) return false;
  const decl = source.match(new RegExp(`const\\s+${ident}\\s*=\\s*([^;\\n]+)`));
  return Boolean(decl && /activeProject/.test(decl[1]));
}

test('every browser-task query key is scoped by activeProject', () => {
  // THE BUG: keys like ['browser-tasks-list', filter] are identical across
  // projects, so TanStack serves project A's cached rows under project B until
  // a refetch lands. The active project must be part of the cache identity.
  let checked = 0;
  for (const [name, source] of SURFACES) {
    for (const { key } of taskQueryBlocks(source)) {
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
  assert.ok(checked >= 7, `expected to check at least 7 browser-task query keys, checked ${checked}`);
});

test('EVERY browser-task query block gates on a resolved project identity', () => {
  // Per-block, not per-file. An ungated sibling next to a gated query is the
  // realistic regression (TaskRow's evidence/activity both reverting to
  // `enabled: expanded` would fire under a null identity and cache the answer
  // against a null key). Alias indirection is resolved, so `enabled: ready`
  // counts only while `ready` is derived from activeProject.
  let checked = 0;
  for (const [name, source] of SURFACES) {
    for (const { key, body } of taskQueryBlocks(source)) {
      checked += 1;
      assert.ok(
        gatesOnActiveProject(body, source),
        `${name}: queryKey [${key}] does not gate on a resolved activeProject (enabled: ${
          body.match(/enabled:\s*([^,\n]+)/)?.[1].trim() ?? '<missing>'
        })`,
      );
    }
  }
  assert.ok(checked >= 7, `expected to check at least 7 browser-task query blocks, checked ${checked}`);
});

test('TaskRow evidence and activity are each gated, not just one of them', () => {
  // Pins the two queries the `ready` alias covers, by name, so a change that
  // gates one and drops the other cannot pass on the aggregate count above.
  const blocks = taskQueryBlocks(TASKS_PAGE);
  for (const keyFragment of ['browser-task-evidence', 'browser-task-activity']) {
    const block = blocks.find((b) => b.key.includes(keyFragment));
    assert.ok(block, `tasks page must define a ${keyFragment} query`);
    assert.ok(
      gatesOnActiveProject(block.body, TASKS_PAGE),
      `tasks page: ${keyFragment} must gate on activeProject, not on expansion alone`,
    );
  }
  // And the alias must genuinely carry the identity, not merely exist.
  const ready = TASKS_PAGE.match(/const\s+ready\s*=\s*([^;\n]+)/);
  assert.ok(ready, 'the `ready` gate alias must exist');
  assert.match(ready[1], /activeProject/, '`ready` must incorporate activeProject, not expansion alone');
});

test('browser-task URLs keep server-trusted scoping (no caller-supplied slug)', () => {
  // routeBrowserTasks binds ctx.projectSlug from the server's own active
  // project and never reads a query param. Appending one would imply the
  // browser can select project scope, which it cannot. Dashboard is included
  // because it hits the same endpoint and previously did exactly this.
  let checked = 0;
  for (const [name, source] of SURFACES) {
    assert.doesNotMatch(
      source,
      /withProjectSlug\s*\(\s*[`'"]\/api\/browser-tasks/,
      `${name}: must not attach a caller-supplied projectSlug to a browser-task URL`,
    );
    // Catch the wrapped form too (url built first, then passed through).
    for (const call of source.matchAll(/withProjectSlug\s*\(([^)]*)\)/g)) {
      assert.doesNotMatch(
        call[1],
        /browser-tasks/,
        `${name}: must not route a browser-task URL through withProjectSlug`,
      );
    }
    for (const url of source.matchAll(/['"`](\/api\/browser-tasks[^'"`]*)['"`]/g)) {
      checked += 1;
      assert.doesNotMatch(
        url[1],
        /projectSlug/,
        `${name}: browser-task URL "${url[1]}" must not carry a caller-supplied projectSlug`,
      );
    }
  }
  assert.ok(checked >= 6, `expected to check at least 6 browser-task URLs, checked ${checked}`);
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

const ALPHA_ONLY = 'alpha-only-instruction-marker';

function taskFixture(instruction: string) {
  return {
    id: 'task-alpha-1',
    selectionId: 'sel-1',
    instruction,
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
}

test('rows cached under another project are not rendered for the active one', async () => {
  // The key-scoping regression, behaviorally: the page is live under "beta"
  // while the cache holds alpha's rows, both under alpha's scoped key and
  // under the unscoped ['browser-tasks-list', filter] shape the buggy build
  // used. Seeding the legacy shape is what makes this bite.
  const React = await import('react');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { TasksPage } = await import('../pages/tasks');

  const alphaTask = taskFixture(ALPHA_ONLY);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = async () =>
    React.createElement(QueryClientProvider, { client }, React.createElement(TasksPage));

  client.setQueryData(['browser-tasks-list', 'alpha', 'all'], { tasks: [alphaTask], count: 1 });
  client.setQueryData(['browser-tasks-list', 'all'], { tasks: [alphaTask], count: 1 });

  assert.doesNotMatch(
    await renderWithProject('beta', tree),
    new RegExp(ALPHA_ONLY),
    'rows cached under project "alpha" (or under a project-less key) must not render under project "beta"',
  );

  // Control: the same payload under the ACTIVE identity does render, so the
  // assertion above proves isolation and not merely a page that renders nothing.
  assert.match(
    await renderWithProject('alpha', tree),
    new RegExp(ALPHA_ONLY),
    'rows cached under the active identity must render',
  );
});

test('an unresolved project never claims the queue is empty', async () => {
  // Fail closed. With the query gated off, tasksQuery is neither loading nor
  // errored and data is undefined, so the page fell through to "0 tasks" plus
  // the read-only-projection empty copy — asserting an empty queue before it
  // was ever allowed to ask. It must show the truthful pending state instead.
  const React = await import('react');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { TasksPage } = await import('../pages/tasks');

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const html = await renderWithProject(null, async () =>
    React.createElement(QueryClientProvider, { client }, React.createElement(TasksPage)),
  );

  assert.doesNotMatch(
    html,
    /read-only projection/,
    'must not render the empty-queue copy before a project identity resolves',
  );
  assert.doesNotMatch(html, /0 task/, 'must not claim a task count before it can query');
  // The truthful state is the existing loading skeleton.
  assert.match(html, /animate-pulse/, 'must show the pending/loading state while identity is unresolved');
});

test('a task selected under another project is not rendered mid-switch', async () => {
  // The one-frame leak: a post-paint effect cannot stop the render that
  // happens BETWEEN the project switch and the cleanup. Selection therefore
  // carries the identity it was made under, and the modal renders only while
  // that identity still matches — checked during render, not after paint.
  const bar = TASK_CARD_BAR;

  // Selection stores the project it was captured under.
  assert.match(
    bar,
    /setSelection\(\s*\{\s*task[,\s]/,
    'opening a task must capture the identity it was selected under',
  );
  assert.match(
    bar,
    /project:\s*activeProject/,
    'the captured selection must record activeProject',
  );

  // The render-time guard compares identities, and does NOT infer membership
  // from the current (possibly stale) list.
  const guard = bar.match(/const\s+selectedTask\s*=\s*([^;]+);/);
  assert.ok(guard, 'a render-time selectedTask guard must exist');
  assert.match(
    guard[1],
    /selection\.project\s*===\s*activeProject/,
    'the modal must render only while the selection identity matches the active project',
  );
  assert.doesNotMatch(
    guard[1],
    /\.some\(|\.find\(|\.includes\(|allTasks|tasks\./,
    'must not infer current membership from a potentially stale task list',
  );

  // Effect cleanup is retained (drops the retained object, resets paging).
  assert.match(
    bar,
    /useEffect\(\(\)\s*=>\s*\{[^}]*setSelection\(null\)[^}]*\},\s*\[activeProject\]\)/,
    'the activeProject effect must still clear the retained selection',
  );

  // Behavioral: a modal open under "alpha" must not render once active is "beta".
  const React = await import('react');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { TaskCardBar } = await import('../components/chat/TaskCardBar');

  const alphaTask = taskFixture(ALPHA_ONLY);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['browser-tasks-list', 'alpha', 'chat-bar'], { tasks: [alphaTask], count: 1 });
  client.setQueryData(['browser-tasks-list', 'beta', 'chat-bar'], { tasks: [], count: 0 });

  const html = await renderWithProject('beta', async () =>
    React.createElement(QueryClientProvider, { client }, React.createElement(TaskCardBar)),
  );
  assert.doesNotMatch(html, new RegExp(ALPHA_ONLY), 'alpha task must not appear under beta');
});
