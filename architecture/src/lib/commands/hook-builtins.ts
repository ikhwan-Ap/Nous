import { hooks } from './hooks.js';
import { createMemoryPostToolHandler, isMemoryAutoHookEnabled } from './memory-hook.js';

// ponytail: nousRoot passed via payload when available; fallback to env
function resolveNousRoot(payload: { nousRoot?: string }): string {
  return payload.nousRoot || process.env.NOUS_ROOT || '';
}

export function registerBuiltinHooks() {
  hooks.register('session_start', async (payload: { sessionId: string }) => {
    console.log(`[Hook] session_start: ${payload.sessionId}`);
  });

  hooks.register('pre_tool', async (payload: { toolName: string; args: any }) => {
    console.log(`[Hook] pre_tool: ${payload.toolName}`);
  });

  hooks.register('post_tool', async (payload: { toolName: string; result: any; nousRoot?: string }) => {
    console.log(`[Hook] post_tool: ${payload.toolName}`);
  });

  // Selective memory auto-hook (fail-closed: NOUS_MEMORY_AUTO_HOOK default false)
  hooks.register(
    'post_tool',
    createMemoryPostToolHandler({
      defaultProjectSlug: process.env.NOUS_PROJECT_SLUG || 'nous',
    }),
  );

  // Startup visibility (does not enable the hook)
  if (isMemoryAutoHookEnabled()) {
    console.log('[Hook] memory_auto: NOUS_MEMORY_AUTO_HOOK=on (selective retain/checkpoint)');
  }

  hooks.register('pre_executor', async (payload: { commands: string[]; patches: any[] }) => {
    console.log(`[Hook] pre_executor: ${payload.commands.length} commands, ${payload.patches.length} patches`);
  });
}
