import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const srcDir = fileURLToPath(new URL('..', import.meta.url));

const browserView = readFileSync(join(srcDir, 'components', 'chat', 'BrowserView.tsx'), 'utf8');
const chatPage = readFileSync(join(srcDir, 'pages', 'ChatPage.tsx'), 'utf8');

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
