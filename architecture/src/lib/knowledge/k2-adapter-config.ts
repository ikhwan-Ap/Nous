/**
 * Which K2 semantic adapter this process will use.
 *
 * Strictly supports three configured adapter kinds: `'grok-build'`,
 * `'cursor-agent'`, and `'jev'`. Interactive `'agy'`, empty values, and
 * unrecognised values fail closed (`undefined`). Non-empty trimmed environment
 * overrides win over injected settings/readers; empty or whitespace env strings
 * never shadow injected defaults.
 */
import {
  createAcpK2Adapter,
  scrubK2AcpChildEnv,
  type AcpK2HarnessKind,
  type K2AcpSession,
} from './k2-acp-adapter.js';
import {
  ACTIVE_CREDENTIAL_SOURCES,
  createJevK2Adapter,
  type ActiveCredentialSource,
  type CredentialReader,
  type JevDispatchMeta,
  type JevPost,
} from './k2-jev-adapter.js';
import { selectK2Model } from './k2-model-selection.js';
import type { K2SemanticAdapter } from './k2-transport.js';

export const K2_ADAPTER_ENV = 'NOUS_K2_ADAPTER' as const;
export const K2_JEV_ENDPOINT_ENV = 'NOUS_K2_JEV_ENDPOINT' as const;
export const K2_JEV_MODEL_ENV = 'NOUS_K2_MODEL' as const;
export const K2_JEV_TOKEN_ENV = 'NOUS_K2_JEV_TOKEN' as const;
export const K2_ACTIVE_SOURCE_ENV = 'NOUS_K2_ACTIVE_SOURCE' as const;

export const SUPPORTED_K2_ADAPTER_KINDS = ['grok-build', 'cursor-agent', 'jev'] as const;
export type K2AdapterKind = (typeof SUPPORTED_K2_ADAPTER_KINDS)[number];

export type K2AdapterSettings = {
  adapter?: string | undefined;
  endpoint?: string | undefined;
  model?: string | undefined;
};

export type ConfigureK2AdapterOptions = {
  credentialReader?: CredentialReader | undefined;
  settings?: K2AdapterSettings | undefined;
  onDispatchMeta?: ((meta: JevDispatchMeta) => void) | undefined;
  post?: JevPost | undefined;
  openAcpSession?: ((kind: AcpK2HarnessKind, model?: string) => Promise<K2AcpSession>) | undefined;
};

function nonEmptyTrimmed(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function resolveEnvActiveSource(raw: string | undefined): ActiveCredentialSource {
  const trimmed = nonEmptyTrimmed(raw);
  if (
    trimmed
    && trimmed !== 'none'
    && (ACTIVE_CREDENTIAL_SOURCES as readonly string[]).includes(trimmed)
  ) {
    return trimmed as ActiveCredentialSource;
  }
  return 'env';
}

function buildEffectiveJevCredentialReader(
  env: NodeJS.ProcessEnv,
  injectedReader: CredentialReader | undefined,
): CredentialReader {
  return {
    async read() {
      const envToken = nonEmptyTrimmed(env[K2_JEV_TOKEN_ENV]);
      if (envToken !== undefined) {
        return {
          token: envToken,
          activeSource: resolveEnvActiveSource(env[K2_ACTIVE_SOURCE_ENV]),
        };
      }
      if (injectedReader) {
        return injectedReader.read();
      }
      return { token: undefined, activeSource: 'none' };
    },
  };
}

export function createConfiguredK2Adapter(
  env: NodeJS.ProcessEnv,
  options?: ConfigureK2AdapterOptions,
): K2SemanticAdapter | undefined {
  const kind = nonEmptyTrimmed(env[K2_ADAPTER_ENV]) ?? nonEmptyTrimmed(options?.settings?.adapter);
  if (kind !== 'grok-build' && kind !== 'cursor-agent' && kind !== 'jev') {
    return undefined;
  }

  const envModel = nonEmptyTrimmed(env[K2_JEV_MODEL_ENV]);
  const settingsModel = nonEmptyTrimmed(options?.settings?.model);
  const model = envModel ?? settingsModel;

  if (kind === 'grok-build' || kind === 'cursor-agent') {
    const openAcpSession = options?.openAcpSession;
    return createAcpK2Adapter({
      kind,
      model,
      env: scrubK2AcpChildEnv(kind, env),
      ...(openAcpSession ? { open: () => openAcpSession(kind, model) } : {}),
    });
  }

  const endpoint = nonEmptyTrimmed(env[K2_JEV_ENDPOINT_ENV])
    ?? nonEmptyTrimmed(options?.settings?.endpoint);
  const credentialReader = buildEffectiveJevCredentialReader(env, options?.credentialReader);

  return createJevK2Adapter(
    {
      endpoint,
      model,
      ...(model !== undefined
        ? {
            modelSelector: () =>
              selectK2Model({
                adapter: 'jev',
                envModel,
                operatorModel: settingsModel,
              }),
          }
        : {}),
      onDispatchMeta: options?.onDispatchMeta,
    },
    credentialReader,
    options?.post,
  );
}
