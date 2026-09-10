/**
 * Pure store core for the live host output pane, plus a thin React hook.
 *
 * The reducer/store below have no DOM, no Tauri, no React dependency, so
 * `use-host-session.test.ts` can exercise them directly under
 * `tsx --test`. `useHostSession` is the only piece that touches React, and
 * it does nothing but wire `connectHostBridge()` into this store and
 * project it with `useSyncExternalStore`.
 *
 * It also discharges the renderer's one obligation to the CLI: terminal
 * device-status queries in accepted output use a narrow terminal reply, addressed
 * to the identity this projection owns (see NOUS_TAURI_HOST_ADAPTER_V1.md,
 * "Renderer obligation"). A frame is data, never an address — it cannot
 * redirect a write at another execution.
 *
 * This hook never invents an identity: it exposes `bind` and the epoch the host
 * reported, and the caller supplies an identity some authority admitted. With
 * nothing bound there is no session, so nothing is answered.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { applyEvent, applyOutput, emptySession, type HostIdentity, type HostSession } from './host-session';
import { connectHostBridge } from './host-bridge';
import { createDeviceStatusAnswerer } from './device-status';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface HostSessionState {
  session: HostSession | null;
  hostPresent: boolean;
  /**
   * The epoch the host reported to this window, once it has.
   *
   * Kept beside the session rather than inside it: binding an admitted identity
   * NEEDS the epoch, and before the first bind there is no session to read it
   * from. An absent host clears it, so a restarted host's pane can never keep
   * offering controls under the epoch of a process that is gone.
   */
  hostEpoch: string | null;
}

export type HostSessionAction =
  | { type: 'host'; present: boolean; hostEpoch?: string }
  | { type: 'bind'; identity: HostIdentity; hostEpoch: string; incarnation?: string | null }
  | { type: 'output'; payload: unknown }
  | { type: 'event'; payload: unknown };

function sameBinding(session: HostSession, action: Extract<HostSessionAction, { type: 'bind' }>): boolean {
  // Incarnation participates: a rebind announcing a DIFFERENT incarnation must
  // produce a fresh session, or matches() would silently reject every later
  // frame as superseded and the pane would go permanently quiet. A rebind that
  // pins no incarnation (null) keeps whatever the session already adopted —
  // dropping retained chunks over an unstated incarnation would be the silent
  // loss this guard exists to prevent.
  const incarnationDiffers = action.incarnation != null && action.incarnation !== session.incarnation;
  return !incarnationDiffers
    && session.hostEpoch === action.hostEpoch
    && session.identity.projectId === action.identity.projectId
    && session.identity.sessionId === action.identity.sessionId
    && session.identity.executionId === action.identity.executionId;
}

export function hostSessionReducer(state: HostSessionState, action: HostSessionAction): HostSessionState {
  switch (action.type) {
    case 'host': {
      // An absent host reports no epoch: keeping the last one would leave a
      // pane claiming it can address a process that is gone.
      const hostEpoch = action.present ? action.hostEpoch ?? state.hostEpoch : null;
      if (action.present === state.hostPresent && hostEpoch === state.hostEpoch) return state;
      return { ...state, hostPresent: action.present, hostEpoch };
    }
    case 'bind':
      // A rebind to the same identity and epoch keeps the session: silently
      // dropping already-retained output would be exactly the concealed loss
      // the chunk markers exist to prevent.
      if (state.session && sameBinding(state.session, action)) return state;
      return { ...state, session: emptySession(action.identity, action.hostEpoch, action.incarnation ?? null) };
    case 'output': {
      if (!state.session) return state;
      const next = applyOutput(state.session, action.payload);
      if (next === state.session) return state;
      return { ...state, session: next };
    }
    case 'event': {
      if (!state.session) return state;
      const next = applyEvent(state.session, action.payload);
      if (next === state.session) return state;
      return { ...state, session: next };
    }
    default:
      return state;
  }
}

export interface HostSessionStore {
  getState(): HostSessionState;
  dispatch(action: HostSessionAction): void;
  subscribe(listener: () => void): () => void;
}

export function createHostSessionStore(): HostSessionStore {
  let state: HostSessionState = { session: null, hostPresent: false, hostEpoch: null };
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    dispatch(action) {
      const next = hostSessionReducer(state, action);
      if (next === state) return;
      state = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/**
 * The slice of `HostBridge` the store needs: output/event subscription, plus
 * an optional writer used only to answer terminal device-status queries.
 *
 * The reply channel is optional so a read-only bridge stays read-only: absent
 * it, the pane still renders every frame and simply answers nothing.
 */
export interface HostBridgeSubscription {
  onOutput(handler: (payload: unknown) => void): Promise<() => void>;
  onEvent(handler: (payload: unknown) => void): Promise<() => void>;
  replyCursorPosition?(identity: HostIdentity, incarnation: string, sequence: number, count: number): Promise<unknown>;
}

/**
 * Subscribes a store to a bridge's output/event channels. Returns a
 * synchronous dispose function; once called, no later-delivered payload is
 * applied, even if the bridge's own unsubscribe has not settled yet.
 */
export async function attachHostBridge(store: HostSessionStore, bridge: HostBridgeSubscription): Promise<() => void> {
  let active = true;
  // One answerer for the whole attachment, not one per frame: a query can
  // straddle two frames, so its carry state must survive between them.
  let answerer = createDeviceStatusAnswerer();
  let answeredSession: HostSession | null = null;

  // `session` is the state this frame produced, never a re-read: a listener
  // that rebinds during notification would otherwise retarget this write.
  const answerQueries = (payload: unknown, session: HostSession) => {
    if (!bridge.replyCursorPosition) return;
    // The frame is data from the host; the identity written to is the one this
    // projection owns. A frame therefore cannot redirect a write at another
    // execution. No session means no owned identity, so nothing is answered.
    if (session.exited || !session.incarnation || session.lastSequence === null) return;
    if (!record(payload) || typeof payload.text !== 'string') return;
    const count = answerer.consume(payload.text).length;
    if (count) {
      // One bounded batch per accepted output sequence; never arbitrary input.
      void bridge.replyCursorPosition(session.identity, session.incarnation, session.lastSequence, count).catch(() => {});
    }
  };

  // Settle both channels independently: if one rejects, the other's already
  // registered listener must still be disposed rather than leak and keep
  // dispatching into a store whose owner may have unmounted.
  const settled = await Promise.allSettled([
    bridge.onOutput((payload) => {
      if (!active) return;
      const before = store.getState().session;
      store.dispatch({ type: 'output', payload });
      const after = store.getState().session;
      // Rejected/replayed frames must not bypass the reducer into the writer.
      if (!after || after === before) return;
      if (!answeredSession || before?.identity !== answeredSession.identity
        || after.hostEpoch !== answeredSession.hostEpoch
        || after.incarnation !== answeredSession.incarnation
        || after.lastSequence !== (answeredSession.lastSequence ?? -1) + 1) {
        answerer = createDeviceStatusAnswerer();
      }
      answeredSession = after;
      answerQueries(payload, after);
    }),
    bridge.onEvent((payload) => { if (active) store.dispatch({ type: 'event', payload }); }),
  ]);
  const disposers = settled.filter(
    (result): result is PromiseFulfilledResult<() => void> => result.status === 'fulfilled',
  ).map((result) => result.value);
  const dispose = () => {
    if (!active) return;
    active = false;
    for (const unsubscribe of disposers) unsubscribe();
  };
  if (settled.some((result) => result.status === 'rejected')) {
    dispose();
    throw new Error('host bridge subscription failed');
  }
  return dispose;
}

export interface UseHostSessionResult {
  /** null hostPresent means "not yet known" is folded into false: no bridge, no claim. */
  hostPresent: boolean;
  /** null until a session identity is bound. The pane must render this honestly empty. */
  session: HostSession | null;
  /** The epoch this host reported, or null while no host is connected. */
  hostEpoch: string | null;
  /** Binds an admitted identity. The caller supplies the epoch it saw. */
  bind(identity: HostIdentity, hostEpoch: string, incarnation?: string | null): void;
}

export function useHostSession(): UseHostSessionResult {
  const storeRef = useRef<HostSessionStore | null>(null);
  if (!storeRef.current) storeRef.current = createHostSessionStore();
  const store = storeRef.current;

  useEffect(() => {
    let disposed = false;
    let detach: (() => void) | null = null;
    void connectHostBridge().then(async (bridge) => {
      if (disposed) return;
      store.dispatch({ type: 'host', present: bridge !== null, hostEpoch: bridge?.epoch });
      if (!bridge) return;
      // Terminal replies can unblock startup without opening user input early.
      detach = await attachHostBridge(store, {
        onOutput: bridge.onOutput,
        onEvent: bridge.onEvent,
        replyCursorPosition: bridge.terminalReply,
      });
      if (disposed) {
        detach();
        detach = null;
      }
    }).catch(() => {
      // A failed subscription is an absent host, not an unhandled rejection;
      // attachHostBridge already disposed whichever channel had registered.
      if (!disposed) store.dispatch({ type: 'host', present: false });
    });
    return () => {
      disposed = true;
      detach?.();
    };
  }, [store]);

  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  return {
    hostPresent: state.hostPresent,
    session: state.session,
    hostEpoch: state.hostEpoch,
    bind: (identity, hostEpoch, incarnation = null) => store.dispatch({ type: 'bind', identity, hostEpoch, incarnation }),
  };
}
