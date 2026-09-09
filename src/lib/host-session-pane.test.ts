import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HostSessionPaneView } from '../components/workspace/HostSessionPane';
import { emptySession, NO_HOST, type HostSession } from './host-session';

const identity = { projectId: 'nous', sessionId: 's1', executionId: 'e1' };
const epoch = '11111111-1111-4111-8111-111111111111';

function markup(hostPresent: boolean, session: HostSession | null = null): string {
  return renderToStaticMarkup(createElement(HostSessionPaneView, { hostPresent, session }));
}

test('unbound desktop controls explain they are unwired, never offer a process action', () => {
  const html = markup(true);
  assert.equal((html.match(/<button\b/g) ?? []).length, 4);
  assert.equal((html.match(/disabled=""/g) ?? []).length, 4);
  assert.equal((html.match(/title="Controls are not wired in this build\."/g) ?? []).length, 4);
  assert.doesNotMatch(html, /End the owned CLI process|Interrupt requests do not/);
  assert.match(html, /No session is bound\./);
});

test('missing host is explained on every disabled control', () => {
  const html = markup(false);
  assert.equal(html.split(`title="${NO_HOST}"`).length - 1, 4);
});

test('bound output stays escaped with explicit loss and controls remain disabled', () => {
  const session: HostSession = { ...emptySession(identity, epoch), phase: 'running', chunks: [
    { sequence: 0, text: '<img src=x onerror="alert(1)">' },
    { sequence: 1, lost: true },
    { sequence: 2, text: 'after the gap' },
  ] };
  const html = markup(true, session);
  assert.equal((html.match(/disabled=""/g) ?? []).length, 4);
  assert.equal((html.match(/title="Controls are not wired in this build\."/g) ?? []).length, 4);
  assert.doesNotMatch(html, /<img\b/);
  assert.match(html, /&lt;img/);
  assert.match(html, /aria-label="Output lost"/);
  assert.ok(html.indexOf('&lt;img') < html.indexOf('Output lost'));
  assert.ok(html.indexOf('Output lost') < html.indexOf('after the gap'));
});
