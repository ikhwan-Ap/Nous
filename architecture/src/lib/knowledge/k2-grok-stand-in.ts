/**
 * K2 stand-in that drives the local Grok CLI over ACP (`grok agent stdio`).
 *
 * Delegates to `k2-acp-adapter.ts` without `--always-approve`: any
 * `session/request_permission` prompt is answered deterministically with
 * `{ outcome: { outcome: 'cancelled' } }` (zero-tool mode). Model credentials
 * stay owned by the local CLI (`XAI_API_KEY` or cached login).
 */
import type { K2PrefilterOptions } from './k2-prefilter.js';
import type { BoundedHostDispatchRequest, K2SemanticAdapter } from './k2-transport.js';
import {
  createAcpK2Adapter,
  extractUnstrippedSemanticEnvelope,
  openK2AcpSession,
  type K2AcpSession,
  type K2AcpSpawner,
} from './k2-acp-adapter.js';

export type { K2AcpSession };

/** Pull the proposal envelope out of CLI text unstripped; capsule bindings fill missing envelope fields. */
export function proposalsFromStandInText(
  text: string,
  request: BoundedHostDispatchRequest,
): unknown | undefined {
  return extractUnstrippedSemanticEnvelope(text, request);
}

export type OpenGrokAcpSessionOptions = {
  cwd?: string | undefined;
  model?: string | undefined;
  timeoutMs?: number | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  spawner?: K2AcpSpawner | undefined;
};

/** Open one `grok agent stdio` process (without `--always-approve`) and speak ACP until `close`. */
export function openGrokAcpSession(options: OpenGrokAcpSessionOptions = {}): Promise<K2AcpSession> {
  return openK2AcpSession({
    kind: 'grok-build',
    cwd: options.cwd,
    model: options.model,
    timeoutMs: options.timeoutMs,
    env: options.env,
    spawner: options.spawner,
  });
}

export function createGrokAcpK2Adapter(options?: {
  open?: () => Promise<K2AcpSession>;
  cwd?: string | undefined;
  model?: string | undefined;
  timeoutMs?: number | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  spawner?: K2AcpSpawner | undefined;
  prefilterOptions?: K2PrefilterOptions | undefined;
  formatPrompt?: ((request: BoundedHostDispatchRequest) => string) | undefined;
}): K2SemanticAdapter {
  return createAcpK2Adapter({
    kind: 'grok-build',
    open: options?.open,
    cwd: options?.cwd,
    model: options?.model,
    timeoutMs: options?.timeoutMs,
    env: options?.env,
    spawner: options?.spawner,
    prefilterOptions: options?.prefilterOptions,
    formatPrompt: options?.formatPrompt,
  });
}
