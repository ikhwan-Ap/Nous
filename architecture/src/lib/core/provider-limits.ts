import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

export type ModelMetadata = {
  maxInputTokens?: number;
  maxOutputTokens?: number;
  temperature?: number;
  providerBucket?: string;
  avoidWhenContextOver?: number;
};

export type NousLlmConfig = {
  providers?: Record<string, { type: string; baseUrl: string; apiKeyEnv: string }>;
  baseUrl?: string;
  defaultModel?: string;
  models?: Record<string, string>;
  limits?: Record<string, { maxInputTokens: number; maxOutputTokens: number; temperature: number }>;
  modelMetadata?: Record<string, ModelMetadata>;
  routing?: Record<string, string>;
  escalation?: Record<string, string | null>;
  parallel?: { roles?: Record<string, string[]> };
};

let _configCache: NousLlmConfig | null = null;
let _configCacheRoot: string | null = null;

export function loadNousLlmConfig(nousRoot: string): NousLlmConfig {
  if (_configCache && _configCacheRoot === nousRoot) return _configCache;
  try {
    const configPath = join(nousRoot, 'config', 'nous-llm.json');
    if (!existsSync(configPath)) return {};
    const config = JSON.parse(readFileSync(configPath, 'utf8')) as NousLlmConfig;
    _configCache = config;
    _configCacheRoot = nousRoot;
    return _configCache;
  } catch {
    return {};
  }
}

export function loadModelMetadata(nousRoot: string): Record<string, ModelMetadata> {
  return loadNousLlmConfig(nousRoot).modelMetadata || {};
}

export function getModelMetadata(model: string, nousRoot: string): ModelMetadata | undefined {
  return loadModelMetadata(nousRoot)[model];
}

export function getModelMaxInputTokens(model: string, nousRoot: string): number | undefined {
  return getModelMetadata(model, nousRoot)?.maxInputTokens;
}

export function readRoleModels(
  nousRoot: string,
  role: string,
  primary: string,
  maxModels = 6,
): string[] {
  const raw = loadNousLlmConfig(nousRoot);
  const pool = raw.parallel?.roles?.[role] || [];
  return Array.from(new Set([primary, ...pool].filter(Boolean))).slice(0, maxModels);
}

export function providerKey(model: string): string {
  if (model.startsWith('vps/kiro-vps')) return 'vps/kiro-vps';
  if (model.startsWith('vps/vps-')) return 'vps/vps';
  return model.includes('/') ? model.split('/')[0] : model;
}

export function estimatedTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function capacitySkipReason(
  model: string,
  contextTokens: number,
  metadata: Record<string, ModelMetadata> = {},
): string | null {
  const meta = metadata[model];
  const limit = meta?.avoidWhenContextOver ?? meta?.maxInputTokens;
  if (limit && contextTokens > Math.floor(limit * 0.9)) {
    return `capacity_skip model=${model} contextTokens=${contextTokens} limit=${limit}`;
  }
  return null;
}

export function resolveEffectiveBudget(
  roleMaxInputTokens: number,
  roleMaxContextChars: number,
  modelId: string | undefined,
  nousRoot: string,
): { maxInputTokens: number; maxContextChars: number } {
  if (!modelId) return { maxInputTokens: roleMaxInputTokens, maxContextChars: roleMaxContextChars };
  const modelMeta = loadModelMetadata(nousRoot)[modelId];
  if (!modelMeta?.maxInputTokens) return { maxInputTokens: roleMaxInputTokens, maxContextChars: roleMaxContextChars };
  const effectiveMaxInput = Math.min(roleMaxInputTokens, modelMeta.maxInputTokens);
  const effectiveMaxChars = Math.min(roleMaxContextChars, modelMeta.maxInputTokens * 3);
  return { maxInputTokens: effectiveMaxInput, maxContextChars: effectiveMaxChars };
}
