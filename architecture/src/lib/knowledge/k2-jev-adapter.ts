/**
 * K2 seam for a Jev / System One classifier.
 *
 * One endpoint and one model identifier, both from explicit configuration.
 * Credentials arrive via an injected CredentialReader so source attribution
 * (`activeSource`) is recorded without leaking secrets or env var names across
 * boundary modules.
 */
import type { ChoiceReasonCode } from './k2-model-selection.js';
import {
  EMPTY_CONTENT_SHA256,
  isCompleteSemanticCapsule,
  prefilterSemanticCapsule,
  type K2PrefilterOptions,
} from './k2-prefilter.js';
import type { BoundedHostDispatchRequest, K2SemanticAdapter } from './k2-transport.js';

export const JEV_CLASSIFY_REQUEST_CONTRACT_VERSION = 'jev_classify_request/v1' as const;
export const JEV_TIMEOUT_MS = 15_000 as const;
export const JEV_NEIGHBORHOOD_KEYS_MAX = 16 as const;

export const ACTIVE_CREDENTIAL_SOURCES = ['env', 'keychain', 'cli_login', 'none'] as const;
export type ActiveCredentialSource = (typeof ACTIVE_CREDENTIAL_SOURCES)[number];

export type CredentialReadResult = {
  token?: string | undefined;
  activeSource: ActiveCredentialSource;
};

export type CredentialReader = {
  read: () => Promise<CredentialReadResult>;
};

export type JevDispatchMeta = {
  activeSource: ActiveCredentialSource;
  choiceReasonCode?: ChoiceReasonCode;
};

export type JevBinding = {
  endpoint: string | undefined;
  model?: string | undefined;
  modelSelector?: (() => string | { modelId: string; choiceReasonCode?: ChoiceReasonCode }) | undefined;
  token?: string | undefined;
  choiceReasonCode?: ChoiceReasonCode;
  neighborhoodKeys?: readonly string[];
  prefilterOptions?: K2PrefilterOptions;
  onDispatchMeta?: (meta: JevDispatchMeta) => void;
};

export type JevPost = (
  endpoint: string,
  body: string,
  token: string | undefined,
) => Promise<unknown>;

const NEIGHBORHOOD_KEY_RE = /^[^\r\n\0]{1,160}$/;

function singleEndpoint(value: string | undefined): string | null {
  const endpoint = value?.trim() ?? '';
  if (!endpoint || /[\s,]/.test(endpoint)) return null;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password) return null;
  return url.toString();
}

function singleModel(value: string | undefined): string | null {
  const model = value?.trim() ?? '';
  if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(model)) return null;
  return model;
}

function validateNeighborhoodKeys(keys: readonly string[] | undefined): string[] | undefined | null {
  if (keys === undefined) return undefined;
  if (!Array.isArray(keys) || keys.length > JEV_NEIGHBORHOOD_KEYS_MAX) return null;
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    if (typeof key !== 'string') return null;
    const trimmed = key.trim();
    if (!NEIGHBORHOOD_KEY_RE.test(trimmed) || seen.has(trimmed)) return null;
    seen.add(trimmed);
    normalized.push(trimmed);
  }
  return normalized;
}

function normalizeCredentialResult(raw: unknown): CredentialReadResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('binding_unconfigured');
  }
  const candidate = raw as { token?: unknown; activeSource?: unknown };
  if (
    typeof candidate.activeSource !== 'string'
    || !(ACTIVE_CREDENTIAL_SOURCES as readonly string[]).includes(candidate.activeSource)
  ) {
    throw new Error('binding_unconfigured');
  }
  const trimmedToken = typeof candidate.token === 'string' ? candidate.token.trim() : '';
  if (!trimmedToken) {
    return { token: undefined, activeSource: 'none' };
  }
  return {
    token: trimmedToken,
    activeSource: candidate.activeSource as ActiveCredentialSource,
  };
}

function createTransitionalBindingCredentialReader(rawToken: string | undefined): CredentialReader {
  return {
    async read() {
      const trimmed = typeof rawToken === 'string' ? rawToken.trim() : '';
      if (!trimmed) {
        return { token: undefined, activeSource: 'none' };
      }
      return { token: trimmed, activeSource: 'env' };
    },
  };
}

async function postOnce(endpoint: string, body: string, token: string | undefined): Promise<unknown> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body,
    signal: AbortSignal.timeout(JEV_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error('jev_http_failed');
  return response.json() as Promise<unknown>;
}

export function createJevK2Adapter(
  binding: JevBinding,
  post?: JevPost,
): K2SemanticAdapter;
export function createJevK2Adapter(
  binding: JevBinding,
  credentialReader?: CredentialReader,
  post?: JevPost,
): K2SemanticAdapter;
export function createJevK2Adapter(
  binding: JevBinding,
  credentialReaderOrPost?: CredentialReader | JevPost,
  maybePost?: JevPost,
): K2SemanticAdapter {
  const reader: CredentialReader = typeof credentialReaderOrPost === 'object' && credentialReaderOrPost !== null
    ? credentialReaderOrPost
    : createTransitionalBindingCredentialReader(binding.token);
  const post: JevPost = typeof credentialReaderOrPost === 'function'
    ? credentialReaderOrPost
    : (maybePost ?? postOnce);

  return {
    async dispatch(request: BoundedHostDispatchRequest) {
      const endpoint = singleEndpoint(binding.endpoint);
      let rawModel = binding.model;
      let choiceReasonCode = binding.choiceReasonCode;
      if (binding.modelSelector) {
        try {
          const selected = binding.modelSelector();
          if (typeof selected === 'string') {
            rawModel = selected;
          } else if (selected && typeof selected === 'object') {
            rawModel = selected.modelId;
            choiceReasonCode = selected.choiceReasonCode ?? choiceReasonCode;
          } else {
            rawModel = undefined;
          }
        } catch {
          throw new Error('binding_unconfigured');
        }
      }
      const model = singleModel(rawModel);
      const requestNeighborhoodKeys = (request as BoundedHostDispatchRequest & {
        neighborhoodKeys?: readonly string[];
      }).neighborhoodKeys;
      const neighborhoodKeys = validateNeighborhoodKeys(requestNeighborhoodKeys ?? binding.neighborhoodKeys);
      if (!endpoint || !model || neighborhoodKeys === null) {
        throw new Error('binding_unconfigured');
      }

      if (isCompleteSemanticCapsule(request.capsule)) {
        const prefilter = prefilterSemanticCapsule(request.capsule, binding.prefilterOptions);
        if (!prefilter.eligible) {
          return prefilter.noopReceipt;
        }
      } else {
        const rawCapsule = request as unknown as {
          capsule?: { source?: { sizeBytes?: unknown; contentDigest?: unknown } };
        };
        const source = rawCapsule.capsule?.source;
        if (source?.sizeBytes === 0 || source?.contentDigest === EMPTY_CONTENT_SHA256) {
          return {
            contractVersion: 'k2_prefilter/v1',
            eligible: false,
            noopReason: 'empty_content',
            modelCalls: 0,
            proposals: [],
          };
        }
      }

      let credential: CredentialReadResult;
      try {
        credential = normalizeCredentialResult(await reader.read());
      } catch {
        throw new Error('binding_unconfigured');
      }

      binding.onDispatchMeta?.({
        activeSource: credential.activeSource,
        ...(choiceReasonCode !== undefined ? { choiceReasonCode } : {}),
      });

      const payload: Record<string, unknown> = {
        contractVersion: JEV_CLASSIFY_REQUEST_CONTRACT_VERSION,
        model,
        capsule: request.capsule,
        capsuleId: request.capsuleId,
        capsuleDigest: request.capsuleDigest,
        resultContract: request.resultContract,
        ...(neighborhoodKeys !== undefined ? { neighborhoodKeys } : {}),
      };

      return post(endpoint, JSON.stringify(payload), credential.token);
    },
  };
}
