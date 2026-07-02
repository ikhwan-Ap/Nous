import { NINE_ROUTER_API_BASE } from './nine-router-paths.js';
import type { NineRouterModel } from './nine-router.js';

export async function checkNineRouterOnline(): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(`${NINE_ROUTER_API_BASE}/v1/models`, {
      signal: controller.signal,
      headers: { 'Accept': 'application/json' },
    });
    clearTimeout(timeout);
    return res.ok;
  } catch {
    return false;
  }
}

export async function fetchModelsFromEndpoint(baseUrl: string, apiKey: string): Promise<{ models: NineRouterModel[]; error?: string }> {
  try {
    const url = baseUrl.replace(/\/+$/, '') + '/models';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Accept': 'application/json',
      },
    });
    clearTimeout(timeout);
    if (!res.ok) {
      return { models: [], error: `HTTP ${res.status}` };
    }
    const data = await res.json() as { data?: NineRouterModel[] };
    return { models: data.data || [] };
  } catch (err) {
    return { models: [], error: err instanceof Error ? err.message : String(err) };
  }
}

export async function fetch9routerModels(): Promise<{ models: NineRouterModel[]; error?: string }> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${NINE_ROUTER_API_BASE}/v1/models`, {
      signal: controller.signal,
      headers: { 'Accept': 'application/json' },
    });
    clearTimeout(timeout);
    if (!res.ok) {
      return { models: [], error: `HTTP ${res.status}` };
    }
    const data = await res.json() as { data?: NineRouterModel[] };
    return { models: data.data || [] };
  } catch (err) {
    return { models: [], error: err instanceof Error ? err.message : String(err) };
  }
}

export async function testModelConnection(input: {
  baseUrl: string;
  apiKey: string;
  model: string;
  updateStatus?: (testStatus: string, errorCode: number, lastError: string) => void;
}): Promise<{ ok: boolean; latencyMs: number; error?: string; response?: string }> {
  const start = Date.now();
  try {
    const url = input.baseUrl.replace(/\/+$/, '') + '/chat/completions';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    const res = await fetch(url, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Authorization': `Bearer ${input.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: input.model,
        messages: [{ role: 'user', content: 'reply with exactly: OK' }],
        max_tokens: 5,
      }),
    });
    clearTimeout(timeout);
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      input.updateStatus?.('unavailable', res.status, text.slice(0, 200));
      return { ok: false, latencyMs, error: `HTTP ${res.status}`, response: text.slice(0, 200) };
    }
    const data = await res.json() as { choices?: Array<{ message?: { content?: string } }> };
    const content = data.choices?.[0]?.message?.content || '';
    input.updateStatus?.('active', 0, '');
    return { ok: true, latencyMs, response: content.slice(0, 100) };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    input.updateStatus?.('unavailable', 0, errMsg.slice(0, 200));
    return { ok: false, latencyMs: Date.now() - start, error: errMsg };
  }
}
