import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const appSource = () => readFileSync(join(process.cwd(), 'src', 'App.tsx'), 'utf8');

/** Route paths declared in App.tsx, wildcard excluded. */
function declaredRoutes(): string[] {
  return [...appSource().matchAll(/<Route\s+path="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((p) => p !== '*');
}

// Pure helpers to test before DOM/Sidebar changes land.
// These exercise the config shape and group logic, not React rendering.

describe('navigation groups', () => {
  test('groups are in correct order: Start, Work, Verify, Operate, Advanced', async () => {
    // Dynamic import so config reloads after edits during RED→GREEN.
    const { navGroups } = await import('../config');
    const ids = navGroups.map((g) => g.id);
    assert.deepEqual(ids, ['start', 'work', 'verify', 'operate', 'advanced']);
  });

  test('every route except wildcard is in a group exactly once', async () => {
    const { navGroups } = await import('../config');
    // Read the real router so a new route cannot land unreachable from nav.
    const appRoutes = declaredRoutes();
    assert.ok(appRoutes.length > 0, 'App.tsx must declare routes');

    const navPaths: string[] = [];
    for (const g of navGroups) {
      for (const item of g.items) {
        navPaths.push(item.path);
      }
    }
    navPaths.sort();
    const expectedSorted = [...appRoutes].sort();
    assert.deepEqual(navPaths, expectedSorted,
      'Every App.tsx route must appear exactly once in navGroups (wildcard excluded).');
  });

  test('start group has only project orientation at /', async () => {
    const { navGroups } = await import('../config');
    const start = navGroups.find((g) => g.id === 'start');
    assert.ok(start, 'start group must exist');
    assert.equal(start!.items.length, 1);
    assert.equal(start!.items[0].path, '/');
    assert.ok(start!.items[0].label.toLowerCase().includes('orient'));
  });

  test('work group has chat (/chat) and tasks (/tasks)', async () => {
    const { navGroups } = await import('../config');
    const work = navGroups.find((g) => g.id === 'work');
    assert.ok(work, 'work group must exist');
    const paths = work!.items.map((i) => i.path).sort();
    assert.deepEqual(paths, ['/chat', '/tasks']);
    // labels must distinguish workspace vs queue, not both "tasks"
    const chatItem = work!.items.find((i) => i.path === '/chat');
    const taskItem = work!.items.find((i) => i.path === '/tasks');
    assert.ok(chatItem, 'chat item must exist');
    assert.ok(taskItem, 'task item must exist');
    const chatLabel = chatItem!.label.toLowerCase();
    const taskLabel = taskItem!.label.toLowerCase();
    // Neither should just say "tasks"
    assert.ok(!chatLabel.includes('task'), 'chat label should not use word "tasks": ' + chatItem!.label);
    assert.ok(taskLabel.includes('queue') || taskLabel.includes('browser task queue'),
      'tasks label should distinguish as queue, not just "tasks": ' + taskItem!.label);
  });

  test('verify group has artifacts and graphify structure', async () => {
    const { navGroups } = await import('../config');
    const verify = navGroups.find((g) => g.id === 'verify');
    assert.ok(verify, 'verify group must exist');
    const paths = verify!.items.map((i) => i.path).sort();
    assert.deepEqual(paths, ['/artifacts', '/graphify']);
    const graphify = verify!.items.find((item) => item.path === '/graphify');
    assert.ok(graphify?.label.toLowerCase().includes('structure'),
      'graphify label should mention structure: ' + graphify?.label);
  });

  test('operate group has alerts, health, smoke', async () => {
    const { navGroups } = await import('../config');
    const operate = navGroups.find((g) => g.id === 'operate');
    assert.ok(operate, 'operate group must exist');
    const paths = operate!.items.map((i) => i.path).sort();
    assert.deepEqual(paths, ['/alerts', '/health', '/smoke']);
    // labels must describe user action/outcome, not internals
    const smokeItem = operate!.items.find((i) => i.path === '/smoke');
    assert.ok(smokeItem, 'smoke item must exist');
    const smokeLabel = smokeItem!.label.toLowerCase();
    assert.ok(smokeLabel.includes('release') || smokeLabel.includes('check'),
      'smoke label should describe release checks, not just "Smoke": ' + smokeItem!.label);
  });

  test('advanced group has remaining routes and is collapsed by default', async () => {
    const { navGroups } = await import('../config');
    const advanced = navGroups.find((g) => g.id === 'advanced');
    assert.ok(advanced, 'advanced group must exist');
    assert.equal(advanced!.advanced, true, 'advanced group must be marked advanced');
    const paths = advanced!.items.map((i) => i.path).sort();
    assert.deepEqual(paths, [
      '/control-room', '/storage',
    ]);
  });

  test('nav item ids are unique', async () => {
    const { navGroups } = await import('../config');
    const ids = new Set<string>();
    for (const g of navGroups) {
      for (const item of g.items) {
        assert.ok(!ids.has(item.id), `duplicate nav item id: ${item.id}`);
        ids.add(item.id);
      }
    }
  });

  test('nav item paths are unique', async () => {
    const { navGroups } = await import('../config');
    const paths = new Set<string>();
    for (const g of navGroups) {
      for (const item of g.items) {
        assert.ok(!paths.has(item.path), `duplicate nav item path: ${item.path}`);
        paths.add(item.path);
      }
    }
  });
});

describe('workspace tree contract', () => {
  test('every nav group carries a workflow-level tool description', async () => {
    // RED: the tree renders workflow groups under the workspace root, so a
    // group without a description reads as a bare divider with no meaning.
    const { navGroups } = await import('../config');
    for (const group of navGroups) {
      assert.ok(group.description && group.description.trim().length > 0,
        `group ${group.id} needs a description for the workspace tree`);
    }
  });

  test('tool leaves stay route-backed so deep links keep working', async () => {
    const { navGroups } = await import('../config');
    const routes = new Set(declaredRoutes());
    for (const group of navGroups) {
      for (const item of group.items) {
        assert.ok(routes.has(item.path), `nav leaf ${item.id} must point at a declared route`);
      }
    }
  });

  test('the tree invents no session, agent, or diff leaf', async () => {
    const { allNavItems } = await import('../config');
    for (const item of allNavItems) {
      assert.doesNotMatch(item.path, /^\/diff/, 'no /diff route exists');
      assert.doesNotMatch(item.id, /^(?:session|agent)-/, 'no fabricated session or agent leaves');
    }
  });
});

describe('route frame titles', () => {
  test('every declared route has its own header meta', async () => {
    // RED: a route without meta fell back to a bare "Nous" title, so the
    // header lost hierarchy on exactly the pages the operator navigated to.
    const { getPageMeta } = await import('../config');
    for (const path of declaredRoutes()) {
      const meta = getPageMeta(path);
      assert.notEqual(meta.title, 'Nous', `route ${path} falls back to the generic title`);
      assert.ok(meta.subtitle.length > 0, `route ${path} has no subtitle`);
    }
  });

  test('unknown paths still degrade to a safe title', async () => {
    const { getPageMeta } = await import('../config');
    assert.equal(getPageMeta('/nonexistent').title, 'Nous');
  });

  test('nav labels and page titles agree', async () => {
    const { allNavItems, getPageMeta } = await import('../config');
    for (const item of allNavItems) {
      assert.equal(getPageMeta(item.path).title, item.label,
        `nav label and header title disagree for ${item.path}`);
    }
  });
});

describe('advanced group helper', () => {
  test('isAdvancedRoute returns true for advanced routes', async () => {
    const { isAdvancedRoute } = await import('../config');
    assert.equal(isAdvancedRoute('/control-room'), true);
    assert.equal(isAdvancedRoute('/storage'), true);
  });

  test('isAdvancedRoute returns false for non-advanced routes', async () => {
    const { isAdvancedRoute } = await import('../config');
    assert.equal(isAdvancedRoute('/'), false);
    assert.equal(isAdvancedRoute('/chat'), false);
    assert.equal(isAdvancedRoute('/tasks'), false);
    assert.equal(isAdvancedRoute('/health'), false);
    assert.equal(isAdvancedRoute('/alerts'), false);
    assert.equal(isAdvancedRoute('/artifacts'), false);
    assert.equal(isAdvancedRoute('/graphify'), false);
    assert.equal(isAdvancedRoute('/smoke'), false);
    assert.equal(isAdvancedRoute('/nonexistent'), false);
  });

  test('active advanced route always forces group visible regardless of manual toggle state', async () => {
    const { shouldShowAdvancedGroup } = await import('../config');
    // On an advanced route: always visible, even if user previously toggled closed.
    assert.equal(shouldShowAdvancedGroup('/control-room', false), true);
    assert.equal(shouldShowAdvancedGroup('/storage', false), true);
  });

  test('manual toggle controls advanced on non-advanced routes only', async () => {
    const { shouldShowAdvancedGroup } = await import('../config');
    // On non-advanced routes: manual toggle decides.
    assert.equal(shouldShowAdvancedGroup('/', false), false, 'non-advanced route, manual=false: collapsed');
    assert.equal(shouldShowAdvancedGroup('/', true), true, 'non-advanced route, manual=true: open');
    assert.equal(shouldShowAdvancedGroup('/chat', false), false);
    assert.equal(shouldShowAdvancedGroup('/chat', true), true);
    assert.equal(shouldShowAdvancedGroup('/health', false), false);
    assert.equal(shouldShowAdvancedGroup('/health', true), true);
    assert.equal(shouldShowAdvancedGroup('/nonexistent', false), false);
    assert.equal(shouldShowAdvancedGroup('/nonexistent', true), true);
  });
});

describe('page meta', () => {
  test('page title/subtitle describe user action/outcome, not internals', async () => {
    const { getPageMeta } = await import('../config');
    // Chat page: not "Browser Tasks"
    const chat = getPageMeta('/chat');
    assert.ok(!chat.title.toLowerCase().includes('browser tasks'),
      'chat title should describe workspace, not "Browser Tasks": ' + chat.title);
    assert.ok(chat.title.toLowerCase().includes('workspace') || chat.title.toLowerCase().includes('browser'),
      'chat title should mention workspace: ' + chat.title);
    // Tasks page: not "CDP Tasks"
    const tasks = getPageMeta('/tasks');
    assert.ok(!tasks.title.toLowerCase().includes('cdp tasks'),
      'tasks title should not say "CDP Tasks": ' + tasks.title);
    assert.ok(tasks.title.toLowerCase().includes('queue') || tasks.title.toLowerCase().includes('task queue'),
      'tasks title should mention queue: ' + tasks.title);
    // Smoke: not "Smoke" alone
    const smoke = getPageMeta('/smoke');
    assert.ok(smoke.title.toLowerCase().includes('release'),
      'smoke title should mention release: ' + smoke.title);
    // Graphify: not authoritative
    const graphify = getPageMeta('/graphify');
    assert.ok(graphify.subtitle.toLowerCase().includes('structure'),
      'graphify subtitle should mention structure: ' + graphify.subtitle);
    assert.ok(!graphify.subtitle.toLowerCase().includes('build and query'),
      'graphify subtitle should not claim build/query capability: ' + graphify.subtitle);
  });
});
