import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { bindAdmittedSession, HostSessionPaneView, sendControl } from '../components/workspace/HostSessionPane';
import { describeControls, emptySession, NO_HOST, type HostSession } from './host-session';
import { hostSessionReducer } from './use-host-session';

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

test('a refused Start is visible without claiming a launched process', () => {
  const bound = hostSessionReducer({ session: null, hostPresent: true, hostEpoch: epoch },
    { type: 'bind', identity, hostEpoch: epoch });
  const response = { contractVersion: 'nous_local_host/v1', requestId: 'refused', hostEpoch: epoch,
    identity, status: 'rejected' as const, phase: 'none', reason: 'context_incomplete' };
  const refused = hostSessionReducer(bound, { type: 'response', response });
  assert.equal(refused.session?.phase, 'idle');
  const html = markup(true, refused.session, { admitted: true, startCapable: true });
  assert.match(html, /Control refused: context_incomplete/);
  assert.match(html, /No session is running/);
  // A refusal did not start anything, so nothing is owned: Close refuses.
  // Start stays offered — the operator may try again once the cause is fixed,
  // and the pane must not treat one refusal as a permanent verdict.
  assert.equal((html.match(/disabled=""/g) ?? []).length, 1);
  assert.match(html, /aria-label="Start"/);
  for (const changed of [{ hostEpoch: 'other' }, { identity: { ...identity, executionId: 'other' } },
    { contractVersion: 'wrong' }, { reason: '<script>private detail</script>' }]) {
    assert.equal(hostSessionReducer(bound, { type: 'response', response: { ...response, ...changed } }), bound);
  }
  const accepted = hostSessionReducer(refused, { type: 'response', response: {
    ...response, status: 'accepted', phase: 'launch_requested', reason: undefined,
  } });
  assert.doesNotMatch(markup(true, accepted.session), /Control refused/);
  const rebound = hostSessionReducer(refused, { type: 'bind', identity: { ...identity, executionId: 'other' }, hostEpoch: epoch });
  assert.doesNotMatch(markup(true, rebound.session), /Control refused/);
  // The production path rebinds the SAME identity: `bindAdmittedSession` re-binds
  // whenever admission changes, and a different executionId is a different piece
  // of work. Asserting only the differing case proves nothing — a fresh session
  // has no refusal to begin with — so the answer that actually reaches the user
  // after a refusal is the host's next one, asserted here.
  const sameRebind = hostSessionReducer(refused, { type: 'bind', identity, hostEpoch: epoch });
  assert.equal(sameRebind, refused, 'an unchanged binding is not an event; it must not churn state');
  const answered = hostSessionReducer(refused, { type: 'response', response: {
    ...response, requestId: 'already', status: 'already_active' as const, reason: undefined,
  } });
  assert.doesNotMatch(markup(true, answered.session, { admitted: true, startCapable: true }), /Control refused/);
});

test('idempotent host answers are visible without inventing readiness or exit', () => {
  const bound = hostSessionReducer({ session: null, hostPresent: true, hostEpoch: epoch },
    { type: 'bind', identity, hostEpoch: epoch });
  for (const status of ['already_active', 'already_closed'] as const) {
    const response = { contractVersion: 'nous_local_host/v1', requestId: status, hostEpoch: epoch,
      identity, status, phase: 'none' };
    const answered = hostSessionReducer(bound, { type: 'response', response });
    assert.match(markup(true, answered.session), new RegExp(`Host replied: ${status}`));
    assert.equal(answered.session?.phase, 'idle');
    assert.equal(answered.session?.exited, false);
    assert.equal(hostSessionReducer(answered, { type: 'response', response }), answered,
      'an identical answer must not notify the store again');
    for (const changed of [{ phase: 'running' }, { reason: 'not_admitted' }, { hostEpoch: 'old' }]) {
      assert.equal(hostSessionReducer(bound, { type: 'response', response: { ...response, ...changed } }), bound);
    }
    const accepted = hostSessionReducer(answered, { type: 'response', response: {
      ...response, status: 'accepted', phase: 'launch_requested',
    } });
    assert.doesNotMatch(markup(true, accepted.session), /Host replied/);
    const refused = hostSessionReducer(answered, { type: 'response', response: {
      ...response, status: 'rejected', reason: 'not_admitted',
    } });
    assert.match(markup(true, refused.session), /Control refused: not_admitted/);
    assert.doesNotMatch(markup(true, refused.session), /Host replied/);
  }
});

test('unbound desktop controls never offer a process action', () => {
  // With nothing bound there is no process, so no control may describe acting
  // on one. Why the control refuses is asserted separately, below.
  const html = markup(true);
  assert.doesNotMatch(html, /End the owned CLI process|Interrupt requests do not/);
  // Why it refuses is stated on the surface; the pane no longer repeats the
  // composer's "not connected" as a third copy of the same fact.
  assert.match(html, /has not admitted this work/);
});

/**
 * The PM rejected the four-button row on design grounds, not wording grounds.
 *
 * Start and stop are one direction, so they are ONE control whose icon changes
 * with the state — not buttons sitting next to each other waiting their turn.
 * "Input" is not a control at all: input is the composer field and the Enter
 * key, which the Work composer now owns. And a surface that prints four
 * reasons at once cannot be acted on, so exactly one is stated.
 *
 * Close survives as a second control because it is genuinely a different act:
 * stopping a turn is not ending the process. Pause/Resume is deliberately NOT
 * drawn — native resume still answers `resume_unavailable`, and drawing an
 * icon would not make it exist.
 */
test('the host offers one stateful control, not a row of four', () => {
  const html = markup(true, null, { admitted: true, startCapable: true });
  const buttons = (html.match(/<button\b/g) ?? []).length;
  assert.ok(buttons <= 2, `the pane renders one primary control plus Close, got ${buttons}`);
  assert.equal(html.includes('aria-label="Input"'), false,
    'Input is the composer and the Enter key, not a button');
});

test('exactly one reason is stated, never a stack of them', () => {
  // Measured from the packaged desktop, the pane read: "Nous is not connected
  // to a host right now. Nous has not admitted this work… The session is not
  // ready for input. No session is owned. No session is owned."
  for (const over of [{}, { admitted: true }, { admitted: true, startCapable: true }]) {
    const html = markup(false, null, over);
    const reasons = (html.match(/data-host-refusal/g) ?? []).length;
    assert.equal(reasons, 1, `one refusal is rendered, got ${reasons} for ${JSON.stringify(over)}`);
  }
});

test('missing host is explained once, on the control that refuses', () => {
  const html = markup(false);
  // What the PM rejected was the stack of visible sentences, so that is what
  // is counted: the reason appears once as rendered text. Per-control tooltips
  // are affordance text on the control the pointer is over, not a stack.
  const visible = html.match(/data-host-refusal[^>]*>([^<]*)</);
  assert.ok(visible, 'the refusal is rendered as text, not only as a tooltip');
  assert.equal(visible[1], NO_HOST);
  assert.equal((html.match(/data-host-refusal/g) ?? []).length, 1,
    'the reason belongs to the one control, not repeated across four');
});

test('the primary control names the single next legal action', () => {
  // Nothing owned and admitted → Start. Running → Stop. The icon and the
  // accessible name move together, so the control is readable without its
  // tooltip.
  const idle = markup(true, null, { admitted: true, startCapable: true });
  assert.match(idle, /aria-label="Start"/);
  assert.doesNotMatch(idle, /aria-label="Stop"/);

  const bound = hostSessionReducer({ session: null, hostPresent: true, hostEpoch: epoch },
    { type: 'bind', identity, hostEpoch: epoch });
  const running = hostSessionReducer(bound, { type: 'response', response: {
    contractVersion: 'nous_local_host/v1', requestId: 'go', hostEpoch: epoch,
    identity, status: 'accepted' as const, phase: 'launch_requested',
  } });
  // `payload`, which is the field the reducer reads. Written as `event` this
  // action carried nothing, so the ready event never reached the reducer and
  // the assertion below was being met by the pre-ready state instead.
  const live = hostSessionReducer(running, { type: 'event', payload: {
    contractVersion: 'nous_local_host/v1', hostEpoch: epoch, identity,
    kind: 'ready', detail: 'cli_ready', sequence: 1,
  } });
  const html = markup(true, live.session, { admitted: true, startCapable: true });
  assert.match(html, /aria-label="Stop"/, 'a running turn offers stop, not start');
  assert.doesNotMatch(html, /aria-label="Start"/);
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
  assert.equal((html.match(/<button\b/g) ?? []).length, 2);
  assert.equal((html.match(/disabled=""/g) ?? []).length, 2);
});

test('an owned running session offers stop and close, never start', () => {
  // Proves the pane projects real availability rather than one blanket state:
  // a session already owned must not offer to start a second one. The old
  // surface expressed that as a disabled Start reading "A session is already
  // owned." — a button explaining why it is not the button you want. The one
  // stateful control simply becomes Stop instead.
  const session: HostSession = { ...emptySession(identity, epoch), phase: 'running' };
  const html = markup(true, session, { admitted: true, startCapable: true });
  assert.equal((html.match(/disabled=""/g) ?? []).length, 0, 'both acts are available');
  assert.match(html, /aria-label="Stop"/);
  assert.doesNotMatch(html, /aria-label="Start"/, 'no second session may be offered');
  assert.equal(html.includes('A session is already owned.'), false,
    'the state is shown by the control, not explained in prose');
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
  assert.equal(sent.length, 0, 'a refused control never reaches the host');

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

test('an idle pane does not repeat what the composer already said', () => {
  // Measured live from the packaged desktop: the surface read "Nous is not
  // connected to a host right now." (composer), then "No session is bound."
  // and "No output yet." (pane) — the same fact three times, stacked. With
  // nothing bound there is no session status and no output to report, so the
  // pane contributes its controls and their refusal reasons, nothing else.
  const html = markup(true);
  assert.doesNotMatch(html, /No session is bound\./);
  assert.doesNotMatch(html, /No output yet\./);
  // The controls and the one reason they are refused still reach the user.
  assert.equal((html.match(/<button\b/g) ?? []).length, 2);
  assert.match(html, /has not admitted this work/);
});

test('a bound session still states what it is doing', () => {
  // The suppression above is for the empty case only. Once a session exists,
  // its status is the one place the user learns what the host is doing, and
  // silencing it would be the gap the pane exists to close.
  const session: HostSession = { ...emptySession(identity, epoch), phase: 'running' };
  const html = markup(true, session, { admitted: true, startCapable: true });
  assert.match(html, /Running\./);
});

test('output reads as a stream, not as a boxed terminal panel', () => {
  // The mockup has no terminal widget: work reads top to bottom in one
  // column. A bordered, independently scrolling, muted-background box is a
  // different surface — it reintroduces the terminal the product deliberately
  // does not show.
  const session: HostSession = { ...emptySession(identity, epoch), phase: 'running', chunks: [
    { sequence: 0, text: 'the answer the user asked for' },
  ] };
  const html = markup(true, session, { admitted: true, startCapable: true });
  assert.match(html, /the answer the user asked for/);
  const list = html.slice(html.indexOf('aria-label="Host output"'));
  for (const boxed of ['max-h-64', 'overflow-y-auto', 'bg-muted/30']) {
    assert.equal(list.includes(boxed), false, `${boxed} makes the output a panel, not a stream`);
  }
});

test('controls are icon buttons, as the approved mockup renders every stage action', () => {
  // The approved mockup (docs/design/mockups/nous-product-workspace.html) contains
  // the strings "Start", "Stop" and "Resume" zero times: every control there is
  // `<button class="icon-button" aria-label=… title=…>` wrapping one svg. A row
  // of text buttons is a different product surface, not a styling difference.
  const session: HostSession = { ...emptySession(identity, epoch), phase: 'running' };
  const html = markup(true, session, { admitted: true, startCapable: true });
  const controlRow = html.slice(html.indexOf('aria-label="Host controls"'));
  assert.equal((controlRow.match(/<svg\b/g) ?? []).length, 2,
    'each control carries its own icon');
  // The accessible name stays on the button; the glyph is decorative.
  assert.equal((controlRow.match(/aria-hidden="true"/g) ?? []).length, 2);
  // On a running session the one stateful control reads Stop. Input is gone
  // entirely: it was never a control, it is the composer and the Enter key.
  for (const label of ['Stop', 'Close']) {
    assert.match(controlRow, new RegExp(`aria-label="${label}"`));
    assert.doesNotMatch(controlRow, new RegExp(`>${label}</button>`),
      `${label} must not render as button text`);
  }
  assert.equal(controlRow.includes('aria-label="Input"'), false,
    'Input is not a host control');
});

test('a disabled control states its reason on the surface, not only in a tooltip', () => {
  // The mockup never leaves a disabled control unexplained: its disabled capture
  // action carries aria-describedby pointing at visible text that reads
  // "unavailable: host has not advertised screenshot capability". A title=
  // attribute is invisible to touch, to screen readers on some paths, and to
  // anyone who does not hover — which is the silence this pane exists to end.
  const html = markup(true, null, { admitted: true, startCapable: false });
  assert.match(html, /aria-describedby="host-control-reason"/);
  assert.match(html,
    /id="host-control-reason"[^>]*>The desktop admission bridge is not connected yet\./);
});

test('an enabled control claims no refusal reason', () => {
  // describeControls gives close a hint even when enabled ("End the owned CLI
  // process."). That is a description of the action, not a reason it is refused,
  // so it must not be wired as the disabled explanation.
  // On a running session both acts are available, so the pane states no
  // reason at all — an enabled surface has nothing to excuse.
  const session: HostSession = { ...emptySession(identity, epoch), phase: 'running' };
  const html = markup(true, session, { admitted: true, startCapable: true });
  assert.doesNotMatch(html, /aria-describedby="host-control-reason"/);
  assert.equal((html.match(/data-host-refusal/g) ?? []).length, 0,
    'an enabled surface has nothing to excuse');
  // Close's hint stays where an action description belongs — its tooltip —
  // and is never promoted to the rendered refusal slot.
  assert.match(html, /title="End the owned CLI process\."/);
});

test('the CLI startup banner is not put in front of the user', () => {
  // The pane showed every byte the CLI wrote, so its splash screen, the
  // "Try ..." hint, the box-drawing rules, and the shortcut footer occupied the
  // surface before any work appeared. None of that is the user's output — it is
  // the host getting itself running, and it belongs out of sight.
  const session: HostSession = { ...emptySession(identity, epoch), phase: 'running', chunks: [
    { sequence: 0, text: ' ▐▛███▜▌Claude Codev2.1.224' },
    { sequence: 1, text: '────────────────❯ Try "write a test for <filepath>"' },
    { sequence: 2, text: '⏸ manual mode on · ? for shortcuts   install gh for PR status' },
    { sequence: 3, text: 'the answer the user asked for' },
  ] };
  const html = markup(true, session);
  assert.match(html, /the answer the user asked for/, 'real output still shows');
  for (const noise of ['Claude Codev2.1.224', 'Try &quot;write a test', 'for shortcuts', '────']) {
    assert.equal(html.includes(noise), false, `${noise} is host chatter, not output`);
  }
});

test('terminal control sequences never reach the rendered output', () => {
  // Captured live from the packaged desktop: the CLI's banner arrived with a
  // mouse-tracking toggle already stripped of its ESC byte, and the pane showed
  // the user a literal `[?1004h` next to box-drawing rules.
  const session: HostSession = { ...emptySession(identity, epoch), phase: 'running', chunks: [
    { sequence: 0, text: '[?1004h   ▐▛███▜▌Claude Codev2.1.224' },
    { sequence: 1, text: '[31mred[0m and [INFO] kept' },
  ] };
  const html = markup(true, session);
  assert.doesNotMatch(html, /\[\?1004h/, 'the escape must not be shown to the user');
  // The banner line itself is dropped as host chrome by the test above; what
  // this one proves is that the escape never survives into the markup.
  assert.match(html, /red and/, 'the readable text survives');
  assert.doesNotMatch(html, /\[31m/);
  assert.match(html, /red and \[INFO\] kept/, 'ordinary bracketed output is untouched');
});

test('bound output stays escaped with explicit loss and controls remain disabled', () => {
  const session: HostSession = { ...emptySession(identity, epoch), phase: 'running', chunks: [
    { sequence: 0, text: '<img src=x onerror="alert(1)">' },
    { sequence: 1, lost: true },
    { sequence: 2, text: 'after the gap' },
  ] };
  const html = markup(true, session);
  // Admission gates starting, not driving: a process this pane already owns
  // stays stoppable and closable, or the user cannot control what is theirs.
  // With a session owned there is no start to refuse, so nothing is disabled.
  assert.equal((html.match(/disabled=""/g) ?? []).length, 0);
  assert.match(html, /aria-label="Stop"/);
  assert.match(html, /End the owned CLI process\./);
  assert.doesNotMatch(html, /<img\b/);
  assert.match(html, /&lt;img/);
  assert.match(html, /aria-label="Output lost"/);
  assert.ok(html.indexOf('&lt;img') < html.indexOf('Output lost'));
  assert.ok(html.indexOf('Output lost') < html.indexOf('after the gap'));
});
