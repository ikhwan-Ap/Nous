/**
 * Which K2 semantic adapter this process will use.
 *
 * Absent or unrecognised configuration binds nothing. The transport then stays
 * unavailable, which is the fail-closed default. `grok-build` drives the local
 * Grok CLI over ACP (the CLI owns the model and the credential). `jev` is the
 * same adapter seam aimed at one configured System One endpoint, for when that
 * classifier is reachable. Neither path is a provider list, and neither path
 * calls a model API from Nous itself.
 */
import type { K2SemanticAdapter } from './k2-transport.js';
import { createGrokAcpK2Adapter } from './k2-grok-stand-in.js';
import { createJevK2Adapter } from './k2-jev-adapter.js';

export const K2_ADAPTER_ENV = 'NOUS_K2_ADAPTER' as const;
export const K2_JEV_ENDPOINT_ENV = 'NOUS_K2_JEV_ENDPOINT' as const;
export const K2_JEV_MODEL_ENV = 'NOUS_K2_MODEL' as const;
export const K2_JEV_TOKEN_ENV = 'NOUS_K2_JEV_TOKEN' as const;

export function createConfiguredK2Adapter(
  env: NodeJS.ProcessEnv,
): K2SemanticAdapter | undefined {
  const kind = env[K2_ADAPTER_ENV];
  if (kind === 'grok-build') return createGrokAcpK2Adapter();
  if (kind === 'jev') {
    return createJevK2Adapter({
      endpoint: env[K2_JEV_ENDPOINT_ENV],
      model: env[K2_JEV_MODEL_ENV],
      token: env[K2_JEV_TOKEN_ENV],
    });
  }
  return undefined;
}
