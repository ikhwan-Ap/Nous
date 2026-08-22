import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const srcDir = fileURLToPath(new URL('..', import.meta.url));

const browserView = readFileSync(join(srcDir, 'components', 'chat', 'BrowserView.tsx'), 'utf8');
const chatPage = readFileSync(join(srcDir, 'pages', 'ChatPage.tsx'), 'utf8');
const tasksPage = readFileSync(join(srcDir, 'pages', 'tasks', 'index.tsx'), 'utf8');
const alertsPage = readFileSync(join(srcDir, 'pages', 'alerts', 'index.tsx'), 'utf8');
const pageMetaSource = readFileSync(join(srcDir, 'config.ts'), 'utf8');

const forbiddenEverywhere = [
  'pmApproved',
  '9222',
  '--remote-debugging-port',
  '/api/browser/connect',
  '/api/browser/read',
  '/api/browser/screenshot',
  '/api/browser/selection',
  '/api/browser/select-mode',
  'Full Browser',
];

const forbiddenInBrowserView = [
  '/api/browser/navigate',
  '/api/browser/evidence',
  'evidence/browser',
  'Start Chrome',
];

test('stale unsafe CDP strings/endpoints are absent from the frontend browser UI', () => {
  for (const token of forbiddenEverywhere) {
    assert.ok(!browserView.includes(token), `BrowserView must not contain "${token}"`);
    assert.ok(!chatPage.includes(token), `ChatPage must not contain "${token}"`);
  }
  for (const token of forbiddenInBrowserView) {
    assert.ok(!browserView.includes(token), `BrowserView must not contain "${token}"`);
  }
});

test('BrowserView shows honest unavailable text with the required backend handshake', () => {
  for (const text of ['Browser control is not available', 'verified controlled session', 'explicit target', 'scope-limited approval']) {
    assert.ok(browserView.includes(text), `BrowserView should honestly mention "${text}"`);
  }
});

test('Browser Workspace keeps task visibility without the removed direct-chat loop', () => {
  assert.ok(chatPage.includes('<TaskCardBar />'), 'Browser Workspace should keep browser-task visibility');
  assert.ok(chatPage.includes('<BrowserView />'), 'Browser Workspace should keep its fail-closed browser panel');
  assert.ok(!chatPage.includes('ChatWindow'), 'Browser Workspace must not render the removed direct-chat UI');
  assert.equal(existsSync(join(srcDir, 'components', 'chat', 'ChatWindow.tsx')), false);
  assert.equal(existsSync(join(srcDir, 'stores', 'chatStore.ts')), false);
  assert.ok(!browserView.includes('prompting in chat'));
});

test('BrowserView exports a plain function component', async () => {
  const { BrowserView } = await import('../components/chat/BrowserView');
  assert.equal(typeof BrowserView, 'function');
});

test('tasks page is a read-only projection with no action authority or controls', () => {
  for (const token of [
    '/actions',
    'pmApproved',
    'runAction',
    'canClaim',
    'canRelease',
    'canUpdate',
    'Agent Config',
    '>Claim<',
    '>Release<',
    'Mark ',
    'PM-gated actions',
  ]) {
    assert.ok(!tasksPage.includes(token), `tasks page must not contain "${token}"`);
  }
});

test('tasks empty state is a truthful read-only projection, not a selection-to-instruction workflow', async () => {
  assert.equal(tasksPage.includes('converted to instructions'), false);
  assert.equal(tasksPage.includes('Tasks are created when browser selections'), false);
  assert.match(tasksPage, /read-only projection/);
  assert.match(tasksPage, /trusted host/);
  assert.match(tasksPage, /unavailable/);

  const React = await import('react');
  (globalThis as typeof globalThis & { React?: typeof React }).React = React;
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { renderToString } = await import('react-dom/server');
  const { TasksPage } = await import('../pages/tasks');
  const { useAuthStore } = await import('../stores/authStore');

  // The queue is project-scoped: the seed must use the real key
  // ['browser-tasks-list', activeProject, filter], and the page only renders a
  // queue once a project identity resolves (it fails closed otherwise). Under
  // renderToString zustand reads its SERVER snapshot — the getInitialState()
  // object — so setting the field on that stable object is what supplies the
  // identity here. A project-less seed would leave this asserting the
  // fail-closed state instead of the legitimately-empty one.
  const PROJECT = 'test-project';
  const initial = useAuthStore.getInitialState() as { activeProject: string | null };
  const previousProject = initial.activeProject;
  initial.activeProject = PROJECT;

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['browser-tasks-list', PROJECT, 'all'], { tasks: [], count: 0 });
  let html: string;
  try {
    html = renderToString(
      React.createElement(QueryClientProvider, { client }, React.createElement(TasksPage)),
    );
  } finally {
    initial.activeProject = previousProject;
  }
  assert.match(html, /read-only projection/);
  assert.match(html, /trusted host workflow/);
  assert.doesNotMatch(html, /converted to instructions/);
});

test('alerts page is read-only and has no acknowledgement mutations or controls', () => {
  for (const token of [
    'acknowledgeMutation',
    'acknowledgeAllMutation',
    'Acknowledge All',
    '>Ack<',
    'confirmBulkAck',
    '/acknowledge',
  ]) {
    assert.ok(!alertsPage.includes(token), `alerts page must not contain "${token}"`);
  }
});

test('read-only page metadata is truthful while Graphify stays non-authoritative', async () => {
  const { getPageMeta } = await import('../config');
  assert.equal(getPageMeta('/tasks').subtitle, 'Browser-task projection and evidence');
  assert.equal(getPageMeta('/alerts').subtitle, 'Active alerts');
  assert.equal(getPageMeta('/artifacts').subtitle, 'Evidence artifacts');
  assert.match(getPageMeta('/graphify').subtitle, /structure/i);
  assert.match(getPageMeta('/graphify').subtitle, /non-authoritative/i);
  assert.ok(pageMetaSource.includes("'/graphify'"));
});
