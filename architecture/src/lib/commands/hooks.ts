export type HookEvent = 'pre_tool' | 'post_tool' | 'pre_executor' | 'session_start' | 'pre_context' | 'compose_context' | 'post_critic' | 'pre_merge';

export type HookHandler<T = any> = (payload: T) => Promise<void> | void;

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
