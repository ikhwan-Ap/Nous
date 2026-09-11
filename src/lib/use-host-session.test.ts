/**
 * Pure subscription/store core behind the host session pane.
 *
 * No DOM, no React: the store is a plain reducer + listener set, and
 * `attachHostBridge` wires a fake bridge's onOutput/onEvent into it. The
 * React hook (untested here) is a thin useSyncExternalStore wrapper around
 * exactly this core.
 */
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import {
  attachHostBridge,
  createHostSessionStore,
  hostSessionReducer,
  type HostBridgeSubscription,
  type HostSessionState,
} from './use-host-session';
import { HOST_CONTRACT_VERSION, type HostEventEnvelope, type HostIdentity, type HostOutputFrame } from './host-session';
import { CURSOR_POSITION_REPLY } from './device-status';

const ID: HostIdentity = { projectId: 'nous', sessionId: 's1', executionId: 'e1' };
const EPOCH = '11111111-1111-4111-8111-111111111111';
const INCARNATION = '22222222-2222-4222-8222-222222222222';

function frame(sequence: number, text: string, over: Partial<HostOutputFrame> = {}): HostOutputFrame {
  return { hostEpoch: EPOCH, identity: ID, incarnation: INCARNATION, sequence, text, ...over };
}

function event(name: HostEventEnvelope['event'], over: Partial<HostEventEnvelope> = {}): HostEventEnvelope {
  return {
    contractVersion: HOST_CONTRACT_VERSION,
    hostEpoch: EPOCH,
    identity: ID,
    incarnation: INCARNATION,
    event: name,
    ...over,
  };
}

describe('hostSessionReducer', () => {
  const initial: HostSessionState = { session: null, hostPresent: false, hostEpoch: null };

  test('starts with no session and no host', () => {
    assert.equal(initial.session, null);
    assert.equal(initial.hostPresent, false);
  });

  test('host presence toggles independent of session', () => {
    const next = hostSessionReducer(initial, { type: 'host', present: true });
    assert.equal(next.hostPresent, true);
    assert.equal(next.session, null);
  });

  test('the host epoch is carried in state, not only inside a session', () => {
    // A caller must be able to bind an admitted identity, and binding needs the
    // epoch the host reported. Reading it off an existing session is circular:
    // before the first bind there is no session to read it from.
    const connected = hostSessionReducer(initial, { type: 'host', present: true, hostEpoch: EPOCH });
    assert.equal(connected.hostEpoch, EPOCH);
    assert.equal(connected.session, null, 'reporting an epoch is not a binding');

    // An absent host reports no epoch, so nothing stale stays bindable.
    const gone = hostSessionReducer(connected, { type: 'host', present: false });
    assert.equal(gone.hostEpoch, null);
  });

  test('an accepted response advances the bound session, a refusal does not', () => {
    // `phaseFromResponse` existed with no consumer, so a control could be
    // accepted by the host and the pane would keep saying nothing had happened.
    const bound = hostSessionReducer(initial, { type: 'bind', identity: ID, hostEpoch: EPOCH });
    const accepted = hostSessionReducer(bound, { type: 'response', response: {
      contractVersion: 'nous_local_host/v1', requestId: 'r1', hostEpoch: EPOCH,
      identity: ID, status: 'accepted', phase: 'launch_requested',
    } });
    assert.equal(accepted.session?.phase, 'launch_requested');

    const refused = hostSessionReducer(accepted, { type: 'response', response: {
      contractVersion: 'nous_local_host/v1', requestId: 'r2', hostEpoch: EPOCH,
      identity: ID, status: 'rejected', phase: 'none', reason: 'not_admitted',
    } });
    assert.equal(refused.session?.phase, accepted.session?.phase, 'a refusal changes no phase it never reached');
    assert.equal(refused.session?.lastRefusal, 'not_admitted');

    // `already_active` and `already_closed` are answers, not refusals: the host
    // states the control was unnecessary, not that it was declined. They move
    // no phase — but leaving an EARLIER refusal on screen would attribute a
    // stale reason to the control just pressed, which is the same silence the
    // rendered reason exists to remove.
    for (const status of ['already_active', 'already_closed'] as const) {
      const answered = hostSessionReducer(refused, { type: 'response', response: {
        contractVersion: 'nous_local_host/v1', requestId: `r-${status}`, hostEpoch: EPOCH,
        identity: ID, status, phase: 'none',
      } });
      assert.equal(answered.session?.phase, refused.session?.phase, `${status} moves no phase`);
      assert.equal(answered.session?.lastRefusal, null, `${status} answered; the old refusal is not this control's`);
    }

    // A response for another identity or a stale epoch describes a different
    // session; applying it here would move a phase the host never moved.
    for (const foreign of [
      { ...ID, executionId: 'e2' },
      ID,
    ].map((identity, index) => ({
      contractVersion: 'nous_local_host/v1', requestId: `r${index + 3}`,
      hostEpoch: index === 1 ? '99999999-9999-4999-8999-999999999999' : EPOCH,
      identity, status: 'accepted' as const, phase: 'close_requested',
    }))) {
      // Reference equality, not a field comparison: `createHostSessionStore`
      // skips notifying listeners only when the reducer returns the IDENTICAL
      // object. A reducer allocating a fresh equal object per ignored response
      // would re-render the pane on every frame and still pass a field check.
      assert.equal(hostSessionReducer(accepted, { type: 'response', response: foreign }), accepted,
        'only the bound identity and epoch may advance this session');
    }
  });

  test('bind creates an empty session for the given identity and epoch', () => {
    const next = hostSessionReducer(initial, { type: 'bind', identity: ID, hostEpoch: EPOCH });
    assert.notEqual(next.session, null);
    assert.deepEqual(next.session?.identity, ID);
    assert.equal(next.session?.hostEpoch, EPOCH);
    assert.deepEqual(next.session?.chunks, []);
  });

  test('output before any bind is ignored: no session to apply into', () => {
    const next = hostSessionReducer(initial, { type: 'output', payload: frame(0, 'hello') });
    assert.equal(next, initial, 'unbound state is not honest to mutate');
  });

  test('event before any bind is ignored', () => {
    const next = hostSessionReducer(initial, { type: 'event', payload: event('exited', { detail: 'process_exit' }) });
    assert.equal(next, initial);
  });

  test('output after bind is applied via applyOutput, in order', () => {
    let state = hostSessionReducer(initial, { type: 'bind', identity: ID, hostEpoch: EPOCH });
    state = hostSessionReducer(state, { type: 'output', payload: frame(0, 'first') });
    state = hostSessionReducer(state, { type: 'output', payload: frame(1, 'second') });
    assert.deepEqual(state.session?.chunks, [
      { sequence: 0, text: 'first' },
      { sequence: 1, text: 'second' },
    ]);
  });

  test('a lost-output marker survives the reducer, never silently merged', () => {
    let state = hostSessionReducer(initial, { type: 'bind', identity: ID, hostEpoch: EPOCH });
    state = hostSessionReducer(state, { type: 'output', payload: frame(0, 'kept') });
    state = hostSessionReducer(state, {
      type: 'event',
      payload: event('output_overflow', { sequence: 1, detail: 'buffer_limit' }),
    });
    assert.deepEqual(state.session?.chunks, [
      { sequence: 0, text: 'kept' },
      { sequence: 1, lost: true },
    ]);
  });

  test('a malformed output payload does not throw and leaves the session untouched', () => {
    const bound = hostSessionReducer(initial, { type: 'bind', identity: ID, hostEpoch: EPOCH });
    const next = hostSessionReducer(bound, { type: 'output', payload: { not: 'a frame' } });
    assert.equal(next, bound);
  });

  test('a rebind to the same identity and epoch keeps retained output', () => {
    let state = hostSessionReducer(initial, { type: 'bind', identity: ID, hostEpoch: EPOCH });
    state = hostSessionReducer(state, { type: 'output', payload: frame(0, 'kept') });
    const rebound = hostSessionReducer(state, { type: 'bind', identity: ID, hostEpoch: EPOCH });
    assert.equal(rebound, state, 'an identical rebind must not silently destroy retained chunks');
    const other = hostSessionReducer(state, {
      type: 'bind', identity: { ...ID, executionId: 'e2' }, hostEpoch: EPOCH,
    });
    assert.deepEqual(other.session?.chunks, [], 'a different execution genuinely starts empty');
  });

  test('a rebind naming a new incarnation starts fresh instead of going silent', () => {
    let state = hostSessionReducer(initial, { type: 'bind', identity: ID, hostEpoch: EPOCH, incarnation: INCARNATION });
    state = hostSessionReducer(state, { type: 'output', payload: frame(0, 'old process') });
    const restarted = hostSessionReducer(state, {
      type: 'bind', identity: ID, hostEpoch: EPOCH, incarnation: '33333333-3333-4333-8333-333333333333',
    });
    assert.deepEqual(restarted.session?.chunks, [],
      'keeping the old incarnation would reject every frame from the restarted process');
    const applied = hostSessionReducer(restarted, {
      type: 'output', payload: frame(0, 'new process', { incarnation: '33333333-3333-4333-8333-333333333333' }),
    });
    assert.deepEqual(applied.session?.chunks, [{ sequence: 0, text: 'new process' }]);
    const unpinned = hostSessionReducer(state, { type: 'bind', identity: ID, hostEpoch: EPOCH });
    assert.equal(unpinned, state, 'a rebind that pins nothing keeps the adopted incarnation and its chunks');
  });

  test('an explicit incarnation pins a previously unpinned binding before any frame arrives', () => {
    const unpinned = hostSessionReducer(initial, { type: 'bind', identity: ID, hostEpoch: EPOCH });
    const pinned = hostSessionReducer(unpinned, {
      type: 'bind', identity: ID, hostEpoch: EPOCH, incarnation: INCARNATION,
    });
    assert.equal(pinned.session?.incarnation, INCARNATION);
    const stale = hostSessionReducer(pinned, {
      type: 'output', payload: frame(0, 'stale', { incarnation: '33333333-3333-4333-8333-333333333333' }),
    });
    assert.equal(stale, pinned, 'the first stale frame cannot win the incarnation binding');
    const current = hostSessionReducer(pinned, { type: 'output', payload: frame(0, 'current') });
    assert.deepEqual(current.session?.chunks, [{ sequence: 0, text: 'current' }]);
    assert.equal(hostSessionReducer(current, {
      type: 'bind', identity: ID, hostEpoch: EPOCH, incarnation: INCARNATION,
    }), current, 'repeating the same explicit binding preserves output');
  });

  test('retention stays bounded through the reducer with an explicit loss prefix', () => {
    let state = hostSessionReducer(initial, { type: 'bind', identity: ID, hostEpoch: EPOCH });
    for (let i = 0; i < 600; i += 1) {
      state = hostSessionReducer(state, { type: 'output', payload: frame(i, `line ${i}`) });
    }
    const chunks = state.session?.chunks ?? [];
    assert.ok(chunks.length <= 500, 'the pane must not grow without bound');
    assert.equal('lost' in chunks[0], true, 'the discarded prefix is marked, never concealed');
  });
});

describe('createHostSessionStore', () => {
  test('getState reflects dispatched actions and subscribe notifies listeners', () => {
    const store = createHostSessionStore();
    assert.equal(store.getState().session, null);

    let notifications = 0;
    const unsubscribe = store.subscribe(() => { notifications += 1; });

    store.dispatch({ type: 'host', present: true });
    assert.equal(store.getState().hostPresent, true);
    assert.equal(notifications, 1);

    store.dispatch({ type: 'bind', identity: ID, hostEpoch: EPOCH });
    assert.notEqual(store.getState().session, null);
    assert.equal(notifications, 2);

    unsubscribe();
    store.dispatch({ type: 'output', payload: frame(0, 'x') });
    assert.equal(notifications, 2, 'unsubscribed listener must not be called again');
  });

  test('a no-op dispatch (unbound output) does not notify listeners', () => {
    const store = createHostSessionStore();
    let notifications = 0;
    store.subscribe(() => { notifications += 1; });
    store.dispatch({ type: 'output', payload: frame(0, 'x') });
    assert.equal(notifications, 0);
  });
});

describe('attachHostBridge', () => {
  function fakeBridge({ failWrites = false, omitSend = false } = {}) {
    let outputHandler: ((payload: unknown) => void) | null = null;
    let eventHandler: ((payload: unknown) => void) | null = null;
    let outputUnsubs = 0;
    let eventUnsubs = 0;
    const writes: { identity: HostIdentity; text: string }[] = [];
    const bridge: HostBridgeSubscription = {
      onOutput: async (handler) => {
        outputHandler = handler;
        return () => { outputUnsubs += 1; };
      },
      onEvent: async (handler) => {
        eventHandler = handler;
        return () => { eventUnsubs += 1; };
      },
      ...(omitSend ? {} : {
        replyCursorPosition: async (identity: HostIdentity, incarnation: string, sequence: number, count: number) => {
          if (failWrites) throw new Error('refused');
          assert.equal(incarnation, INCARNATION);
          assert.ok(Number.isSafeInteger(sequence) && sequence >= 0);
          writes.push({ identity, text: CURSOR_POSITION_REPLY.repeat(count) });
        },
      }),
    };
    return {
      bridge,
      writes,
      emitOutput: (payload: unknown) => outputHandler?.(payload),
      emitEvent: (payload: unknown) => eventHandler?.(payload),
      get outputUnsubs() { return outputUnsubs; },
      get eventUnsubs() { return eventUnsubs; },
    };
  }

  test('delivered output and events are applied into the store once bound', async () => {
    const store = createHostSessionStore();
    store.dispatch({ type: 'bind', identity: ID, hostEpoch: EPOCH });
    const fake = fakeBridge();
    await attachHostBridge(store, fake.bridge);

    fake.emitOutput(frame(0, 'hello'));
    fake.emitEvent(event('exited', { detail: 'process_exit' }));

    assert.deepEqual(store.getState().session?.chunks, [{ sequence: 0, text: 'hello' }]);
    assert.equal(store.getState().session?.exited, true);
  });

  test('cleanup stops further application: a payload delivered after dispose is ignored', async () => {
    const store = createHostSessionStore();
    store.dispatch({ type: 'bind', identity: ID, hostEpoch: EPOCH });
    const fake = fakeBridge();
    const dispose = await attachHostBridge(store, fake.bridge);

    fake.emitOutput(frame(0, 'first'));
    dispose();
    fake.emitOutput(frame(1, 'ignored-after-cleanup'));

    assert.deepEqual(store.getState().session?.chunks, [{ sequence: 0, text: 'first' }],
      'a chunk delivered after cleanup must never appear');
  });

  test('a cursor-position query in delivered output is answered as input', async () => {
    // Without this the CLI writes nothing at all — not even its banner — and
    // the pane is permanently blank, indistinguishable from a hung launch.
    const store = createHostSessionStore();
    store.dispatch({ type: 'bind', identity: ID, hostEpoch: EPOCH });
    const fake = fakeBridge();
    await attachHostBridge(store, fake.bridge);

    fake.emitOutput(frame(0, `[6n`));
    await Promise.resolve();

    assert.deepEqual(fake.writes, [{ identity: ID, text: CURSOR_POSITION_REPLY }]);
  });

  test('ordinary output is never written back as input', async () => {
    // Every write is input the user did not type. Silence is the default.
    const store = createHostSessionStore();
    store.dispatch({ type: 'bind', identity: ID, hostEpoch: EPOCH });
    const fake = fakeBridge();
    await attachHostBridge(store, fake.bridge);

    fake.emitOutput(frame(0, 'ordinary banner text\n'));
    await Promise.resolve();

    assert.deepEqual(fake.writes, []);
  });

  test('a query split across two frames is answered once the second arrives', async () => {
    // The PTY reader splits on byte counts, so the answerer's carry state must
    // survive between frames rather than being rebuilt per chunk.
    const store = createHostSessionStore();
    store.dispatch({ type: 'bind', identity: ID, hostEpoch: EPOCH });
    const fake = fakeBridge();
    await attachHostBridge(store, fake.bridge);

    fake.emitOutput(frame(0, `banner[`));
    await Promise.resolve();
    assert.deepEqual(fake.writes, [], 'half a query is not a query');

    fake.emitOutput(frame(1, '6n'));
    await Promise.resolve();
    assert.deepEqual(fake.writes, [{ identity: ID, text: CURSOR_POSITION_REPLY }]);
  });

  test('the reply is addressed to the bound identity, not to the frame own', async () => {
    // A frame is data from the host. The identity written to is the one this
    // projection owns, so a frame cannot redirect a write at another execution.
    const store = createHostSessionStore();
    store.dispatch({ type: 'bind', identity: ID, hostEpoch: EPOCH });
    const fake = fakeBridge();
    await attachHostBridge(store, fake.bridge);

    fake.emitOutput(frame(0, `[6n`));
    await Promise.resolve();

    assert.deepEqual(fake.writes.map((write) => write.identity), [ID]);
  });

  test('rejected, stale and duplicate frames cannot trigger terminal writes', async () => {
    const store = createHostSessionStore();
    store.dispatch({ type: 'bind', identity: ID, hostEpoch: EPOCH });
    const fake = fakeBridge();
    await attachHostBridge(store, fake.bridge);
    const query = '[6n';
    fake.emitOutput(frame(0, query, { identity: { ...ID, executionId: 'foreign' } }));
    fake.emitOutput(frame(0, query, { hostEpoch: '33333333-3333-4333-8333-333333333333' }));
    fake.emitOutput(frame(0, query.repeat(5000)));
    fake.emitOutput(frame(0, 'accepted'));
    fake.emitOutput(frame(0, query));
    await Promise.resolve();
    assert.deepEqual(fake.writes, []);
  });

  test('query carry cannot cross a binding change or an output gap', async () => {
    for (const change of ['binding', 'gap']) {
      const store = createHostSessionStore();
      store.dispatch({ type: 'bind', identity: ID, hostEpoch: EPOCH });
      const fake = fakeBridge();
      await attachHostBridge(store, fake.bridge);
      fake.emitOutput(frame(0, '['));
      if (change === 'binding') {
        const next = { ...ID, executionId: 'e2' };
        store.dispatch({ type: 'bind', identity: next, hostEpoch: EPOCH });
        fake.emitOutput(frame(0, '6n', { identity: next }));
      } else {
        fake.emitOutput(frame(2, '6n'));
      }
      await Promise.resolve();
      assert.deepEqual(fake.writes, [], change);
    }
  });

  test('no query is answered while nothing is bound', async () => {
    // With no session there is no owned identity to write to, and inventing
    // one would be a write at an execution this pane does not own.
    const store = createHostSessionStore();
    const fake = fakeBridge();
    await attachHostBridge(store, fake.bridge);

    fake.emitOutput(frame(0, `[6n`));
    await Promise.resolve();

    assert.deepEqual(fake.writes, []);
  });

  test('a query delivered after dispose is not answered', async () => {
    const store = createHostSessionStore();
    store.dispatch({ type: 'bind', identity: ID, hostEpoch: EPOCH });
    const fake = fakeBridge();
    const dispose = await attachHostBridge(store, fake.bridge);

    dispose();
    fake.emitOutput(frame(0, `[6n`));
    await Promise.resolve();

    assert.deepEqual(fake.writes, [], 'a disposed pane must not write into a CLI');
  });

  test('a query is not answered after the process exited', async () => {
    // Writing into an exited process is a write with no reader. The pane knows
    // it exited, so it must not keep answering.
    const store = createHostSessionStore();
    store.dispatch({ type: 'bind', identity: ID, hostEpoch: EPOCH });
    const fake = fakeBridge();
    await attachHostBridge(store, fake.bridge);

    fake.emitEvent(event('exited', { detail: 'process_exit' }));
    fake.emitOutput(frame(0, `[6n`));
    await Promise.resolve();

    assert.deepEqual(fake.writes, []);
  });

  test('a rejected write neither throws nor blocks output from being applied', async () => {
    // The answer is best-effort: a refused write must not become an unhandled
    // rejection, and must not cost the user the output that carried the query.
    const store = createHostSessionStore();
    store.dispatch({ type: 'bind', identity: ID, hostEpoch: EPOCH });
    const fake = fakeBridge({ failWrites: true });
    await attachHostBridge(store, fake.bridge);

    fake.emitOutput(frame(0, `visible[6n`));
    await Promise.resolve();

    assert.deepEqual(store.getState().session?.chunks, [{ sequence: 0, text: `visible[6n` }]);
  });

  test('a bridge with no send channel applies output and answers nothing', async () => {
    // The writer is optional on purpose: a read-only bridge stays read-only.
    const store = createHostSessionStore();
    store.dispatch({ type: 'bind', identity: ID, hostEpoch: EPOCH });
    const fake = fakeBridge({ omitSend: true });
    await attachHostBridge(store, fake.bridge);

    fake.emitOutput(frame(0, `[6n`));
    await Promise.resolve();

    assert.deepEqual(store.getState().session?.chunks, [{ sequence: 0, text: `[6n` }]);
  });

  test('dispose unsubscribes both bridge channels exactly once, even if called twice', async () => {
    const store = createHostSessionStore();
    const fake = fakeBridge();
    const dispose = await attachHostBridge(store, fake.bridge);

    dispose();
    dispose();

    assert.equal(fake.outputUnsubs, 1);
    assert.equal(fake.eventUnsubs, 1);
  });

  test('no session bound: applied payloads are no-ops but do not throw', async () => {
    const store = createHostSessionStore();
    const fake = fakeBridge();
    await attachHostBridge(store, fake.bridge);

    fake.emitOutput(frame(0, 'unbound'));
    assert.equal(store.getState().session, null);
  });

  test('one rejected channel disposes the other instead of leaking its listener', async () => {
    const store = createHostSessionStore();
    store.dispatch({ type: 'bind', identity: ID, hostEpoch: EPOCH });
    const captured: Array<(payload: unknown) => void> = [];
    let outputUnsubs = 0;
    const bridge: HostBridgeSubscription = {
      onOutput: async (handler) => {
        captured.push(handler);
        return () => { outputUnsubs += 1; };
      },
      onEvent: async () => { throw new Error('event channel unavailable'); },
    };
    await assert.rejects(attachHostBridge(store, bridge));
    assert.equal(outputUnsubs, 1, 'the settled channel must be unsubscribed, not leaked');
    captured[0]?.(frame(0, 'late'));
    assert.deepEqual(store.getState().session?.chunks, [],
      'a payload from the leaked path must not be applied');
  });
});

describe('pane source guards', () => {
  test('the pane renders text only and wires no click handlers', async () => {
    const { readFile } = await import('node:fs/promises');
    const source = await readFile(new URL('../components/workspace/HostSessionPane.tsx', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /dangerouslySetInnerHTML/,
      'terminal bytes must never be interpreted as HTML');
    // The controls now send. What must stay true is that they send through the
    // single gated path: `sendControl` re-checks the SAME availability the
    // button renders, so a refused control cannot reach the host by a shortcut.
    // A handler invoking the bridge, invoke, or fetch directly would bypass it.
    assert.match(source, /onClick=\{[^}]*sendControl\(/s,
      'a control must send through the gate that re-checks its availability');
    assert.doesNotMatch(source, /onClick=\{[^}]*\b(invoke|fetch|send)\(/s,
      'no handler may reach the host without passing the availability gate');
    // This used to require a literal `enabled: false` in the pane, standing in
    // for "never trust the resting state". Availability now comes from
    // describeControls, which is directly tested against every phase, so the
    // literal would only pin an implementation that no longer exists. What
    // still matters is that the pane derives availability rather than inventing
    // it — an invented `true` is how a dead control starts looking live.
    assert.match(source, /describeControls\(/,
      'availability must be derived from the contract, never asserted by the pane');
    assert.doesNotMatch(source, /enabled:\s*true/,
      'the pane must never hand itself an enabled control');
  });
});
