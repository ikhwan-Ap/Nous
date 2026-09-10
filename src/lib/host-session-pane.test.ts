import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { bindAdmittedSession, HostSessionPaneView, sendControl } from '../components/workspace/HostSessionPane';
import { describeControls, emptySession, NO_HOST, type HostSession } from './host-session';

const identity = { projectId: 'nous', sessionId: 's1', executionId: 'e1' };
const epoch = '11111111-1111-4111-8111-111111111111';

function markup(
  hostPresent: boolean,
  session: HostSession | null = null,
  over: { admitted?: boolean; startCapable?: boolean } = {},
): string {
  return renderToStaticMarkup(createElement(HostSessionPaneView, {
    hostPresent, session, admitted: false, startCapable: false, ...over,
  }));
}

test('unbound desktop controls never offer a process action', () => {
  // With nothing bound there is no process, so no control may describe acting
  // on one. Why the controls refuse is asserted separately, below.
  const html = markup(true);
  assert.equal((html.match(/<button\b/g) ?? []).length, 4);
  assert.equal((html.match(/disabled=""/g) ?? []).length, 4);
  assert.doesNotMatch(html, /End the owned CLI process|Interrupt requests do not/);
  assert.match(html, /No session is bound\./);
});

test('missing host is explained on every disabled control', () => {
  const html = markup(false);
  assert.equal(html.split(`title="${NO_HOST}"`).length - 1, 4);
});

test('an unconfirmed interrupt is stated in the rendered pane', () => {
  // The supervisor emits interrupt_unconfirmed and the reducer records it, but
  // until it reaches the DOM the user still sees nothing after pressing
  // interrupt — which is the silence that work existed to end.
  const session: HostSession = {
    ...emptySession(identity, epoch),
    phase: 'running',
    interruptUnconfirmed: true,
  };
  const html = markup(true, session);
  assert.match(html, /Interrupt was not confirmed/);
  assert.match(html, /remains owned/, 'the user is told the process is still theirs to close');
});

test('a readiness timeout is stated without claiming a failure', () => {
  // The distinction the timeout work established: nothing was observed, which
  // is not the same as something broke.
  const session: HostSession = {
    ...emptySession(identity, epoch),
    phase: 'launch_requested',
    readinessTimedOut: true,
  };
  const html = markup(true, session);
  assert.match(html, /did not report readiness/);
  assert.doesNotMatch(html, /transport failed/i, 'a silence is not a transport failure');
});

test('a transport failure outranks a readiness timeout in the pane', () => {
  // Both flags can be set at once. The pane must show the stronger fact.
  const session: HostSession = {
    ...emptySession(identity, epoch),
    phase: 'launch_requested',
    readinessTimedOut: true,
    failed: true,
  };
  const html = markup(true, session);
  assert.match(html, /transport failed/i);
  assert.doesNotMatch(html, /did not report readiness/);
});

test('an unadmitted pane says so, rather than blaming an unwired build', () => {
  // The pane hardcoded "Controls are not wired in this build." while
  // describeControls already knew the real reason. Saying the build is broken
  // when the truth is "nothing admitted this work" sends the user hunting the
  // wrong bug.
  const html = markup(true);
  assert.match(html, /has not admitted this work/);
  assert.doesNotMatch(html, /not wired in this build/);
});

test('every control stays disabled while nothing is admitted', () => {
  // The reason text changes; the refusal does not.
  const html = markup(true);
  assert.equal((html.match(/<button\b/g) ?? []).length, 4);
  assert.equal((html.match(/disabled=""/g) ?? []).length, 4);
});

test('an owned running session offers interrupt and close, never start', () => {
  // Proves the pane projects real availability rather than one blanket state:
  // a session already owned must not offer to start a second one.
  const session: HostSession = { ...emptySession(identity, epoch), phase: 'running' };
  const html = markup(true, session, { admitted: true, startCapable: true });
  assert.equal((html.match(/disabled=""/g) ?? []).length, 1, 'only start stays refused');
  assert.match(html, /A session is already owned\./);
});

test('the interrupt control never promises the turn stopped', () => {
  // The frozen distinction: a request is not a confirmation.
  const session: HostSession = { ...emptySession(identity, epoch), phase: 'running' };
  const html = markup(true, session, { admitted: true, startCapable: true });
  assert.match(html, /Interrupt requests do not prove the turn stopped\./);
});

test('a missing admission bridge is named as the reason start is refused', () => {
  // Admitted but no bridge is a different failure from not admitted, and the
  // user can act on exactly one of them.
  const html = markup(true, null, { admitted: true, startCapable: false });
  assert.match(html, /admission bridge is not connected/);
});

test('the pane binds the identity the server admitted, and only that one', () => {
  // The pane had no production caller for bind: nothing carried an admitted
  // identity into it, so Start could never name real work. Binding must follow
  // the server's answer exactly — an unadmitted or unnamed answer binds nothing.
  const bound: Array<{ identity: typeof identity; epoch: string }> = [];
  const bind = (id: typeof identity, hostEpoch: string) => { bound.push({ identity: id, epoch: hostEpoch }); };

  bindAdmittedSession({ admitted: true, identity, reason: null }, epoch, bind);
  assert.deepEqual(bound, [{ identity, epoch }]);

  bindAdmittedSession({ admitted: false, identity: null, reason: 'unknown_execution' }, epoch, bind);
  bindAdmittedSession({ admitted: true, identity, reason: null }, '', bind);
  assert.equal(bound.length, 1, 'no admission and no epoch each bind nothing');
});

test('a refused control sends no host operation, an enabled one sends exactly its own', () => {
  // The pane rendered real availability but pressed nothing: every button was
  // inert, so a user with admitted work still could not start it. Sending must
  // follow the same availability the pane displays — a control the projection
  // refuses must not reach the host just because something invoked its handler.
  const sent: Array<{ operation: string; identity: typeof identity }> = [];
  const send = async (operation: string, id: typeof identity) => {
    sent.push({ operation, identity: id });
    return true;
  };

  const running: HostSession = { ...emptySession(identity, epoch), phase: 'running' };
  const controls = describeControls({
    hostPresent: true, admitted: true, startCapable: true, session: running,
  });

  // Start is refused here: a session is already owned.
  void sendControl('start', controls, running, send);
  assert.deepEqual(sent, [], 'a refused control never reaches the host');

  void sendControl('close', controls, running, send);
  assert.deepEqual(sent, [{ operation: 'close', identity }],
    'the enabled control sends its own operation for the bound identity');

  // Interrupt is enabled on the same session, and is a distinct operation.
  void sendControl('interrupt', controls, running, send);
  assert.deepEqual(sent.map((entry) => entry.operation), ['close', 'interrupt']);
});

test('nothing is sent for a session that was never bound', () => {
  // With no session there is no identity to address. Sending under the unbound
  // placeholder would name a process that does not exist.
  const sent: string[] = [];
  const controls = describeControls({
    hostPresent: true, admitted: true, startCapable: true,
    session: emptySession(identity, epoch),
  });
  void sendControl('start', controls, null, async (operation) => {
    sent.push(operation);
    return true;
  });
  assert.deepEqual(sent, []);
});

test('bound output stays escaped with explicit loss and controls remain disabled', () => {
  const session: HostSession = { ...emptySession(identity, epoch), phase: 'running', chunks: [
    { sequence: 0, text: '<img src=x onerror="alert(1)">' },
    { sequence: 1, lost: true },
    { sequence: 2, text: 'after the gap' },
  ] };
  const html = markup(true, session);
  // Admission gates starting, not driving: a process this pane already owns
  // stays interruptible, closable, and writable, or the user cannot control
  // what is theirs. Only start is refused — one session is already owned.
  assert.equal((html.match(/disabled=""/g) ?? []).length, 1);
  assert.match(html, /End the owned CLI process\./);
  assert.doesNotMatch(html, /<img\b/);
  assert.match(html, /&lt;img/);
  assert.match(html, /aria-label="Output lost"/);
  assert.ok(html.indexOf('&lt;img') < html.indexOf('Output lost'));
  assert.ok(html.indexOf('Output lost') < html.indexOf('after the gap'));
});
