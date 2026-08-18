export type HookEvent = 'pre_tool' | 'post_tool' | 'pre_executor' | 'session_start' | 'pre_context' | 'compose_context' | 'post_critic';

export type HookHandler<T = any> = (payload: T) => Promise<void> | void;

/**
 * The only exception a hook may throw to veto the pending action.
 * Everything else stays logged-and-swallowed so a buggy observer cannot break the host.
 */
export class HookVeto extends Error {
  readonly nousHookVeto = true as const;
  constructor(public readonly reason: string) {
    super(`hook veto: ${reason}`);
    this.name = 'HookVeto';
  }
}

/** Cross-realm safe check (duplicated module instances still match on the brand). */
export function isHookVeto(e: unknown): e is HookVeto {
  return !!e && typeof e === 'object' && (e as HookVeto).nousHookVeto === true;
}

/** Events emitted before the action they guard, so a veto can still stop it. */
const VETOABLE_EVENTS: ReadonlySet<HookEvent> = new Set<HookEvent>(['pre_tool']);

class HookRegistry {
  private handlers: Map<HookEvent, HookHandler[]> = new Map();

  register<T>(event: HookEvent, handler: HookHandler<T>) {
    if (!this.handlers.has(event)) {
      this.handlers.set(event, []);
    }
    this.handlers.get(event)!.push(handler);
  }

  async emit<T>(event: HookEvent, payload: T): Promise<void> {
    const eventHandlers = this.handlers.get(event) || [];
    for (const handler of eventHandlers) {
      try {
        await handler(payload);
      } catch (err) {
        // A veto is a deliberate refusal, not a failure: propagate so the caller can stop.
        if (VETOABLE_EVENTS.has(event) && isHookVeto(err)) throw err;
        console.error(`[Hook Error] ${event}:`, err);
      }
    }
  }

  list(event?: HookEvent): string[] {
    if (event) {
      return (this.handlers.get(event) || []).map(h => h.name || 'anonymous');
    }
    return Array.from(this.handlers.keys());
  }

  /** Clear all handlers. Use in tests for isolation. */
  reset(): void {
    this.handlers.clear();
  }
}

export const hooks = new HookRegistry();

/** Factory for test fixtures — returns isolated registry. */
export function createHookRegistry(): HookRegistry {
  return new HookRegistry();
}
