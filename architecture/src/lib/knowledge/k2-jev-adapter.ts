/**
 * K2 seam for a Jev / System One classifier.
 *
 * One endpoint and one model identifier, both from process configuration.
 * Nothing here picks an alternate host when the first is missing or refuses.
 * With either value unset the dispatch fails closed and records no proposal.
 */
import type { BoundedHostDispatchRequest, K2SemanticAdapter } from './k2-transport.js';

export type JevBinding = {
  endpoint: string | undefined;
  model: string | undefined;
  token?: string | undefined;
};

export type JevPost = (
  endpoint: string,
  body: string,
  token: string | undefined,
) => Promise<unknown>;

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

async function postOnce(endpoint: string, body: string, token: string | undefined): Promise<unknown> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(endpoint, { method: 'POST', headers, body });
  if (!response.ok) throw new Error('binding_refused');
  return response.json() as Promise<unknown>;
}

export function createJevK2Adapter(
  binding: JevBinding,
  post: JevPost = postOnce,
): K2SemanticAdapter {
  return {
    async dispatch(request: BoundedHostDispatchRequest) {
      const endpoint = singleEndpoint(binding.endpoint);
      const model = singleModel(binding.model);
      if (!endpoint || !model) throw new Error('binding_unconfigured');
      return post(endpoint, JSON.stringify({
        model,
        capsule: request.capsule,
        capsuleId: request.capsuleId,
        capsuleDigest: request.capsuleDigest,
        resultContract: request.resultContract,
      }), binding.token);
    },
  };
}
