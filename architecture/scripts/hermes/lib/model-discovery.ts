import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

export type ModelAvailability = 'available' | 'missing' | 'alias_or_combo' | 'unknown';

export interface ConfiguredModel {
  model: string;
  source: 'primary' | 'parallel';
  role: string;
  availability: ModelAvailability;
}

export interface ModelDiscoverySnapshot {
  generatedAt: string;
  role: string;
  lineup: ConfiguredModel[];
  live: { online: boolean; modelCount: number; error?: string };
  cacheAgeSeconds: number;
}

export interface DiscoveryConfig {
  models?: Record<string, string>;
  parallel?: {
    enabled?: boolean;
    roles?: Record<string, string[]>;
  };
  providers?: Record<string, { type?: string; baseUrl?: string; apiKeyEnv?: string }>;
  baseUrl?: string;
}

export interface LiveModelEntry {
  id: string;
  object?: string;
  owned_by?: string;
}

export interface LiveModelResult {
  models: LiveModelEntry[];
  error?: string;
}

const COMBO_NAMES = new Set([
  'Executor', 'Planner', 'Reviewer', 'Auditor', 'Thinking-agent',
  'ValueCombo', 'Xiaomi', 'Hermes-Nous', 'Kantor',
]);

export function isAliasOrCombo(modelId: string): boolean {
  if (!modelId.includes('/')) return true;
  const name = modelId.split('/').pop() || '';
  if (COMBO_NAMES.has(name)) return true;
  if (/^[A-Z][a-zA-Z0-9_-]*$/.test(name) && name.length < 20) return true;
  return false;
}

export function loadConfiguredModels(hermesRoot: string, role: string): ConfiguredModel[] {
  const configPath = join(hermesRoot, 'config', 'hermes-llm.json');
  if (!existsSync(configPath)) return [];
  const config: DiscoveryConfig = JSON.parse(readFileSync(configPath, 'utf8'));
  const out: ConfiguredModel[] = [];
  const seen = new Set<string>();
  const primary = config.models?.[role];
  if (primary && !seen.has(primary)) {
    seen.add(primary);
    out.push({ model: primary, source: 'primary', role, availability: 'unknown' });
  }
  const pool = config.parallel?.roles?.[role] || [];
  for (const model of pool) {
    if (seen.has(model)) continue;
    seen.add(model);
    out.push({ model, source: 'parallel', role, availability: 'unknown' });
  }
  return out;
}

export async function fetch9routerLiveModels(baseUrl: string, apiKey?: string, timeoutMs = 5000): Promise<LiveModelResult> {
  try {
    const url = baseUrl.replace(/\/+$/, '') + '/models';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const headers: Record<string, string> = { 'Accept': 'application/json' };
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
    const res = await fetch(url, { signal: controller.signal, headers });
    clearTimeout(timer);
    if (!res.ok) return { models: [], error: `HTTP ${res.status}` };
    const data = await res.json() as { data?: LiveModelEntry[] };
    return { models: data.data || [] };
  } catch (err) {
    return { models: [], error: err instanceof Error ? err.message : String(err) };
  }
}

export function reconcileModelAvailability(
  configured: ConfiguredModel[],
  live: LiveModelResult,
): ConfiguredModel[] {
  if (live.error) {
    return configured.map((m) => ({ ...m, availability: 'unknown' as ModelAvailability }));
  }
  const liveIds = new Set(live.models.map((m) => m.id));
  return configured.map((m) => {
    if (liveIds.has(m.model)) return { ...m, availability: 'available' as ModelAvailability };
    if (isAliasOrCombo(m.model)) return { ...m, availability: 'alias_or_combo' as ModelAvailability };
    return { ...m, availability: 'missing' as ModelAvailability };
  });
}

export function loadDiscoveryConfig(hermesRoot: string): DiscoveryConfig {
  const configPath = join(hermesRoot, 'config', 'hermes-llm.json');
  if (!existsSync(configPath)) return {};
  return JSON.parse(readFileSync(configPath, 'utf8'));
}

export function resolveLiveBaseUrl(config: DiscoveryConfig): { baseUrl: string; apiKey?: string } | null {
  const providers = config.providers || {};
  const local = providers['9router_local'];
  if (local?.baseUrl) {
    const apiKeyEnv = local.apiKeyEnv;
    const apiKey = apiKeyEnv ? process.env[apiKeyEnv] : undefined;
    return { baseUrl: local.baseUrl, apiKey };
  }
  if (config.baseUrl) {
    return { baseUrl: config.baseUrl };
  }
  return null;
}

let discoveryCache: Map<string, { snapshot: ModelDiscoverySnapshot; fetchedAt: number }> = new Map();
const CACHE_TTL_MS = 45_000;

export async function modelDiscoverySnapshot(
  hermesRoot: string,
  role: string,
): Promise<ModelDiscoverySnapshot> {
  const cached = discoveryCache.get(role);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return { ...cached.snapshot, cacheAgeSeconds: Math.round((Date.now() - cached.fetchedAt) / 1000) };
  }

  const configured = loadConfiguredModels(hermesRoot, role);
  const config = loadDiscoveryConfig(hermesRoot);
  const liveSource = resolveLiveBaseUrl(config);

  let live: LiveModelResult;
  if (liveSource) {
    live = await fetch9routerLiveModels(liveSource.baseUrl, liveSource.apiKey);
  } else {
    live = { models: [], error: 'no_9router_configured' };
  }

  const reconciled = reconcileModelAvailability(configured, live);
  const snapshot: ModelDiscoverySnapshot = {
    generatedAt: new Date().toISOString(),
    role,
    lineup: reconciled,
    live: { online: !live.error, modelCount: live.models.length, error: live.error },
    cacheAgeSeconds: 0,
  };

  discoveryCache.set(role, { snapshot, fetchedAt: Date.now() });
  return snapshot;
}

export function clearDiscoveryCache(): void {
  discoveryCache = new Map();
}

export function getAllRoles(hermesRoot: string): string[] {
  const config = loadDiscoveryConfig(hermesRoot);
  const roles = new Set<string>();
  for (const role of Object.keys(config.models || {})) roles.add(role);
  for (const role of Object.keys(config.parallel?.roles || {})) roles.add(role);
  return Array.from(roles).sort();
}
