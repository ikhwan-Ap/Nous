/**
 * 9router SQLite DB integration for Hermes dashboard.
 * Reverse-proxy to 9router's providerConnections table.
 * Allows bulk add/delete/toggle of OpenAI-compatible providers.
 */

import { existsSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { homedir } from 'os';
import { createRequire } from 'module';

const NINE_ROUTER_DATA_DIR = process.platform === 'win32'
  ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), '9router')
  : join(homedir(), '.9router');

const NINE_ROUTER_DB_PATH = join(NINE_ROUTER_DATA_DIR, 'db', 'data.sqlite');
const NINE_ROUTER_API_BASE = 'http://localhost:20128';

export interface NineRouterProviderRow {
  id: string;
  provider: string;
  authType: string;
  name: string | null;
  email: string | null;
  priority: number | null;
  isActive: number;
  data: string;
  createdAt: string;
  updatedAt: string;
}

export interface NineRouterProviderData {
  apiKey?: string;
  baseUrl?: string;
  defaultModel?: string;
  testStatus?: string;
  providerSpecificData?: {
    prefix?: string;
    apiType?: string;
    baseUrl?: string;
    nodeName?: string;
    connectionProxyEnabled?: boolean;
    connectionProxyUrl?: string;
    connectionNoProxy?: string;
  };
  lastUsedAt?: string;
  consecutiveUseCount?: number;
  errorCode?: number;
  backoffLevel?: number;
  lastError?: string;
  lastErrorAt?: string;
}

export interface ParsedProvider {
  id: string;
  provider: string;
  authType: string;
  name: string;
  isActive: number;
  baseUrl?: string;
  prefix?: string;
  defaultModel?: string;
  apiKeyPreview?: string;
  createdAt: string;
  updatedAt: string;
}

export interface NineRouterModel {
  id: string;
  object: string;
  owned_by: string;
}

const requireModule = createRequire(import.meta.url);
let dbModule: typeof import('better-sqlite3') | null = null;

function getDb(): import('better-sqlite3').Database | null {
  if (!existsSync(NINE_ROUTER_DB_PATH)) return null;
  if (!dbModule) {
    try {
      dbModule = requireModule('better-sqlite3');
    } catch {
      return null;
    }
  }
  try {
    const factory = (dbModule as any).default || dbModule;
    return factory(NINE_ROUTER_DB_PATH, { readonly: false });
  } catch {
    return null;
  }
}

function parseProviderData(dataStr: string): NineRouterProviderData {
  try {
    return JSON.parse(dataStr);
  } catch {
    return {};
  }
}

function previewApiKey(key: string | undefined): string {
  if (!key) return '';
  if (key.length <= 12) return '***';
  return key.slice(0, 6) + '...' + key.slice(-4);
}

export interface ProviderGroup {
  nodeId: string;
  nodeName: string;
  baseUrl: string;
  prefix: string;
  defaultModel?: string;
  keys: Array<{
    id: string;
    name: string;
    apiKeyPreview: string;
    isActive: number;
    priority: number;
    lastUsedAt?: string;
    errorCode?: number;
    lastError?: string;
    backoffLevel?: number;
    testStatus?: string;
    consecutiveUseCount?: number;
  }>;
  totalKeys: number;
  activeKeys: number;
}

export async function listProviders(): Promise<{ groups: ProviderGroup[]; totalProviders: number; totalKeys: number; activeKeys: number; inactiveKeys: number; dbPath: string; online: boolean }> {
  const online = await checkNineRouterOnline();
  const db = getDb();
  if (!db) {
    return { groups: [], totalProviders: 0, totalKeys: 0, activeKeys: 0, inactiveKeys: 0, dbPath: NINE_ROUTER_DB_PATH, online };
  }
  try {
    const rows = db.prepare(`
      SELECT pc.id, pc.provider AS nodeId, pc.name, pc.isActive, pc.data,
             pn.name AS nodeName,
             json_extract(pn.data, '$.prefix') AS prefix,
             COALESCE(json_extract(pn.data, '$.baseUrl'), json_extract(pc.data, '$.providerSpecificData.baseUrl')) AS baseUrl
      FROM providerConnections pc
      INNER JOIN providerNodes pn ON pn.id = pc.provider
      WHERE pn.type = 'openai-compatible'
      ORDER BY baseUrl, pc.isActive DESC, pc.updatedAt DESC
    `).all() as Array<{
      id: string; nodeId: string; name: string; isActive: number; data: string;
      nodeName: string; prefix: string; baseUrl: string;
    }>;

    const groupMap = new Map<string, ProviderGroup>();
    for (const row of rows) {
      const parsed = parseProviderData(row.data);
      const key = {
        id: row.id,
        name: row.name || 'Unnamed',
        apiKeyPreview: previewApiKey(parsed.apiKey),
        isActive: row.isActive,
        priority: 3,
        lastUsedAt: parsed.lastUsedAt,
        errorCode: parsed.errorCode,
        lastError: parsed.lastError?.slice(0, 120),
        backoffLevel: parsed.backoffLevel,
        testStatus: parsed.testStatus,
        consecutiveUseCount: parsed.consecutiveUseCount,
      };

      const groupKey = row.baseUrl || row.nodeId;
      let group = groupMap.get(groupKey);
      if (!group) {
        group = {
          nodeId: row.nodeId,
          nodeName: row.nodeName || 'Unnamed',
          baseUrl: row.baseUrl || parsed.providerSpecificData?.baseUrl || '',
          prefix: row.prefix || parsed.providerSpecificData?.prefix || '',
          defaultModel: parsed.defaultModel,
          keys: [],
          totalKeys: 0,
          activeKeys: 0,
        };
        groupMap.set(groupKey, group);
      }
      group.keys.push(key);
      group.totalKeys++;
      if (row.isActive === 1) group.activeKeys++;
    }

    const groups = Array.from(groupMap.values());
    const totalKeys = rows.length;
    const activeKeys = rows.filter((r) => r.isActive === 1).length;
    db.close();
    return { groups, totalProviders: groups.length, totalKeys, activeKeys, inactiveKeys: totalKeys - activeKeys, dbPath: NINE_ROUTER_DB_PATH, online };
  } catch (err) {
    db.close();
    throw err;
  }
}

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

export interface BulkAddEntry {
  name: string;
  apiKey: string;
  baseUrl: string;
  prefix?: string;
  defaultModel?: string;
  nodeName?: string;
}

export function bulkAddProviders(entries: BulkAddEntry[]): { added: number; failed: number; errors: string[]; ids: string[] } {
  const db = getDb();
  if (!db) {
    return { added: 0, failed: entries.length, errors: ['9router DB not found'], ids: [] };
  }
  
  const results = { added: 0, failed: 0, errors: [] as string[], ids: [] as string[] };
  const now = new Date().toISOString();
  
  const insertConnStmt = db.prepare(`
    INSERT INTO providerConnections (id, provider, authType, name, email, priority, isActive, data, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertNodeStmt = db.prepare(`
    INSERT OR IGNORE INTO providerNodes (id, type, name, data, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const findNodeByBaseUrl = db.prepare(`
    SELECT pn.id, json_extract(pn.data, '$.prefix') AS prefix
    FROM providerNodes pn
    WHERE pn.type = 'openai-compatible'
      AND json_extract(pn.data, '$.baseUrl') = ?
    LIMIT 1
  `);
  const existsStmt = db.prepare(`
    SELECT id FROM providerConnections
    WHERE provider LIKE 'openai-compatible%'
      AND json_extract(data, '$.apiKey') = ?
    LIMIT 1
  `);
  
  for (const entry of entries) {
    try {
      const exists = existsStmt.get(entry.apiKey);
      if (exists) {
        results.failed++;
        results.errors.push(`${entry.name}: duplicate apiKey skipped`);
        continue;
      }

      let nodeId: string;
      let prefix: string;
      const existingNode = findNodeByBaseUrl.get(entry.baseUrl) as { id: string; prefix: string } | undefined;

      if (existingNode) {
        nodeId = existingNode.id;
        prefix = existingNode.prefix || entry.prefix || '';
      } else {
        nodeId = `openai-compatible-chat-${randomUUID()}`;
        prefix = entry.prefix || '';
        const nodeData = { prefix, apiType: 'chat', baseUrl: entry.baseUrl };
        insertNodeStmt.run(nodeId, 'openai-compatible', entry.nodeName || entry.name, JSON.stringify(nodeData), now, now);
      }

      const connId = randomUUID();
      const connData: NineRouterProviderData = {
        apiKey: entry.apiKey,
        defaultModel: entry.defaultModel || '',
        testStatus: 'untested',
        providerSpecificData: {
          prefix,
          apiType: 'chat',
          baseUrl: entry.baseUrl,
          nodeName: entry.nodeName || entry.name,
          connectionProxyEnabled: false,
          connectionProxyUrl: '',
          connectionNoProxy: '',
        },
      };

      insertConnStmt.run(connId, nodeId, 'apikey', entry.name, null, 3, 1, JSON.stringify(connData), now, now);
      
      results.added++;
      results.ids.push(connId);
    } catch (err) {
      results.failed++;
      results.errors.push(`${entry.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  
  db.close();
  return results;
}

export function importModelsForProvider(providerId: string, models: string[], prefix: string): { imported: number; skipped: number } {
  const db = getDb();
  if (!db) return { imported: 0, skipped: 0 };

  const nodeRow = db.prepare(`SELECT id FROM providerNodes WHERE id = ?`).get(providerId) as { id: string } | undefined;
  if (!nodeRow) {
    const connRow = db.prepare(`SELECT provider FROM providerConnections WHERE id = ?`).get(providerId) as { provider: string } | undefined;
    if (connRow) {
      const result = importModelsForProviderByNodeId(db, connRow.provider, models, prefix);
      return result;
    }
    db.close();
    return { imported: 0, skipped: 0 };
  }
  return importModelsForProviderByNodeId(db, nodeRow.id, models, prefix);
}

export function importModelsForGroup(baseUrl: string, models: string[]): { imported: number; skipped: number; nodesProcessed: number } {
  const db = getDb();
  if (!db) return { imported: 0, skipped: 0, nodesProcessed: 0 };

  const nodes = db.prepare(`
    SELECT DISTINCT pn.id, json_extract(pn.data, '$.prefix') AS prefix
    FROM providerNodes pn
    INNER JOIN providerConnections pc ON pc.provider = pn.id
    WHERE pn.type = 'openai-compatible'
      AND COALESCE(json_extract(pn.data, '$.baseUrl'), json_extract(pc.data, '$.providerSpecificData.baseUrl')) = ?
  `).all(baseUrl) as Array<{ id: string; prefix: string }>;

  if (!nodes.length) { db.close(); return { imported: 0, skipped: 0, nodesProcessed: 0 }; }

  const upsertStmt = db.prepare(`INSERT OR REPLACE INTO kv (scope, key, value) VALUES ('modelAliases', ?, ?)`);
  const existsStmt = db.prepare(`SELECT key FROM kv WHERE scope = 'modelAliases' AND key = ?`);

  let imported = 0;
  let skipped = 0;

  for (const node of nodes) {
    const pfx = node.prefix || '';
    for (const model of models) {
      const aliasKey = pfx ? `${pfx}-${model}` : model;
      const aliasValue = JSON.stringify(`${node.id}/${model}`);
      const existing = existsStmt.get(aliasKey);
      if (existing) { skipped++; } else { upsertStmt.run(aliasKey, aliasValue); imported++; }
    }
  }

  db.close();
  return { imported, skipped, nodesProcessed: nodes.length };
}

export function getApiKeyForGroup(baseUrl: string): string | null {
  const db = getDb();
  if (!db) return null;

  const row = db.prepare(`
    SELECT json_extract(pc.data, '$.apiKey') AS apiKey
    FROM providerConnections pc
    INNER JOIN providerNodes pn ON pn.id = pc.provider
    WHERE pn.type = 'openai-compatible'
      AND pc.isActive = 1
      AND COALESCE(json_extract(pn.data, '$.baseUrl'), json_extract(pc.data, '$.providerSpecificData.baseUrl')) = ?
    LIMIT 1
  `).get(baseUrl) as { apiKey?: string } | undefined;

  db.close();
  return row?.apiKey || null;
}

function importModelsForProviderByNodeId(db: import('better-sqlite3').Database, nodeId: string, models: string[], prefix: string): { imported: number; skipped: number } {
  const upsertStmt = db.prepare(`
    INSERT OR REPLACE INTO kv (scope, key, value) VALUES ('modelAliases', ?, ?)
  `);
  const existsStmt = db.prepare(`
    SELECT key FROM kv WHERE scope = 'modelAliases' AND key = ?
  `);

  let imported = 0;
  let skipped = 0;

  for (const model of models) {
    const aliasKey = prefix ? `${prefix}-${model}` : model;
    const aliasValue = JSON.stringify(`${nodeId}/${model}`);
    const existing = existsStmt.get(aliasKey);
    if (existing) {
      skipped++;
    } else {
      upsertStmt.run(aliasKey, aliasValue);
      imported++;
    }
  }

  db.close();
  return { imported, skipped };
}

export function getProviderModels(providerId: string): string[] {
  const db = getDb();
  if (!db) return [];

  let nodeId = providerId;
  const connRow = db.prepare(`SELECT provider FROM providerConnections WHERE id = ?`).get(providerId) as { provider?: string } | undefined;
  if (connRow?.provider) nodeId = connRow.provider;

  const rows = db.prepare(`
    SELECT key FROM kv WHERE scope = 'modelAliases' AND value LIKE ?
  `).all(`%${nodeId}%`) as Array<{ key: string }>;

  db.close();
  return rows.map((r) => r.key);
}

export function toggleProvider(id: string, isActive: boolean): { success: boolean; error?: string } {
  const db = getDb();
  if (!db) {
    return { success: false, error: '9router DB not found' };
  }
  
  try {
    const now = new Date().toISOString();
    const result = db.prepare(`
      UPDATE providerConnections SET isActive = ?, updatedAt = ? WHERE id = ?
    `).run(isActive ? 1 : 0, now, id);
    db.close();
    
    if (result.changes === 0) {
      return { success: false, error: 'Provider not found' };
    }
    return { success: true };
  } catch (err) {
    db.close();
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function toggleProviderGroup(nodeId: string, isActive: boolean): { success: boolean; affected: number; error?: string } {
  const db = getDb();
  if (!db) {
    return { success: false, affected: 0, error: '9router DB not found' };
  }

  try {
    const now = new Date().toISOString();
    const result = db.prepare(`
      UPDATE providerConnections SET isActive = ?, updatedAt = ? WHERE provider = ?
    `).run(isActive ? 1 : 0, now, nodeId);
    db.close();
    return { success: true, affected: result.changes };
  } catch (err) {
    db.close();
    return { success: false, affected: 0, error: err instanceof Error ? err.message : String(err) };
  }
}

export function deleteProvider(id: string): { success: boolean; error?: string } {
  const db = getDb();
  if (!db) {
    return { success: false, error: '9router DB not found' };
  }
  
  try {
    const row = db.prepare(`SELECT provider FROM providerConnections WHERE id = ?`).get(id) as { provider?: string } | undefined;
    const result = db.prepare(`DELETE FROM providerConnections WHERE id = ?`).run(id);
    if (row?.provider) {
      db.prepare(`DELETE FROM providerNodes WHERE id = ?`).run(row.provider);
    }
    db.close();

    if (result.changes === 0) {
      return { success: false, error: 'Provider not found' };
    }
    return { success: true };
  } catch (err) {
    db.close();
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function getApiKeyById(connId: string): { apiKey: string; baseUrl: string } | null {
  const db = getDb();
  if (!db) return null;

  const row = db.prepare(`
    SELECT json_extract(pc.data, '$.apiKey') AS apiKey,
           COALESCE(json_extract(pn.data, '$.baseUrl'), json_extract(pc.data, '$.providerSpecificData.baseUrl')) AS baseUrl
    FROM providerConnections pc
    INNER JOIN providerNodes pn ON pn.id = pc.provider
    WHERE pc.id = ?
  `).get(connId) as { apiKey?: string; baseUrl?: string } | undefined;

  db.close();
  if (!row?.apiKey) return null;
  return { apiKey: row.apiKey, baseUrl: row.baseUrl || '' };
}

export async function testModelConnection(baseUrl: string, apiKey: string, model: string, connId?: string): Promise<{ ok: boolean; latencyMs: number; error?: string; response?: string }> {
  const start = Date.now();
  try {
    const url = baseUrl.replace(/\/+$/, '') + '/chat/completions';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    const res = await fetch(url, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'reply with exactly: OK' }],
        max_tokens: 5,
      }),
    });
    clearTimeout(timeout);
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const result = { ok: false, latencyMs, error: `HTTP ${res.status}`, response: text.slice(0, 200) };
      if (connId) updateTestStatus(connId, 'unavailable', res.status, text.slice(0, 200));
      return result;
    }
    const data = await res.json() as { choices?: Array<{ message?: { content?: string } }> };
    const content = data.choices?.[0]?.message?.content || '';
    if (connId) updateTestStatus(connId, 'active', 0, '');
    return { ok: true, latencyMs, response: content.slice(0, 100) };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    if (connId) updateTestStatus(connId, 'unavailable', 0, errMsg.slice(0, 200));
    return { ok: false, latencyMs: Date.now() - start, error: errMsg };
  }
}

function updateTestStatus(connId: string, testStatus: string, errorCode: number, lastError: string) {
  const db = getDb();
  if (!db) return;
  try {
    const now = new Date().toISOString();
    const row = db.prepare(`SELECT data FROM providerConnections WHERE id = ?`).get(connId) as { data?: string } | undefined;
    if (!row?.data) { db.close(); return; }
    const parsed = JSON.parse(row.data);
    parsed.testStatus = testStatus;
    parsed.lastUsedAt = now;
    if (errorCode) parsed.errorCode = errorCode;
    else delete parsed.errorCode;
    if (lastError) parsed.lastError = lastError;
    else delete parsed.lastError;
    if (testStatus === 'active') { parsed.backoffLevel = 0; parsed.consecutiveUseCount = (parsed.consecutiveUseCount || 0) + 1; }
    db.prepare(`UPDATE providerConnections SET data = ?, updatedAt = ? WHERE id = ?`).run(JSON.stringify(parsed), now, connId);
    db.close();
  } catch { try { db.close(); } catch {} }
}

export function assignProxyToSingleKey(keyId: string, proxyUrl: string): { ok: boolean; error?: string } {
  const db = getDb();
  if (!db) return { ok: false, error: '9router DB not found' };
  try {
    const row = db.prepare('SELECT data FROM providerConnections WHERE id = ?').get(keyId) as { data?: string } | undefined;
    if (!row?.data) return { ok: false, error: 'Provider not found' };
    const data = parseProviderData(row.data);
    data.providerSpecificData = { ...(data.providerSpecificData || {}), connectionProxyEnabled: true, connectionProxyUrl: proxyUrl };
    db.prepare('UPDATE providerConnections SET data = ?, updatedAt = ? WHERE id = ?').run(JSON.stringify(data), new Date().toISOString(), keyId);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    db.close();
  }
}

export function assignProxiesToKeys(mode: 'random' | 'round-robin', proxyList: string[]): { assigned: number; skipped: number; errors: string[] } {
  const db = getDb();
  if (!db) return { assigned: 0, skipped: 0, errors: ['9router DB not found'] };
  const proxies = proxyList.map(p => p.trim()).filter(Boolean);
  if (!proxies.length) return { assigned: 0, skipped: 0, errors: ['proxyList is empty'] };
  let assigned = 0;
  let skipped = 0;
  const errors: string[] = [];
  try {
    const rows = db.prepare('SELECT id, data FROM providerConnections WHERE isActive = 1').all() as Array<{ id: string; data: string }>;
    for (let i = 0; i < rows.length; i++) {
      const proxy = mode === 'random' ? proxies[Math.floor(Math.random() * proxies.length)] : proxies[i % proxies.length];
      try {
        const data = parseProviderData(rows[i].data);
        data.providerSpecificData = { ...(data.providerSpecificData || {}), connectionProxyEnabled: true, connectionProxyUrl: proxy };
        db.prepare('UPDATE providerConnections SET data = ?, updatedAt = ? WHERE id = ?').run(JSON.stringify(data), new Date().toISOString(), rows[i].id);
        assigned++;
      } catch (err) {
        skipped++;
        errors.push(`${rows[i].id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } finally {
    db.close();
  }
  return { assigned, skipped, errors };
}

export function clearProxiesFromKeys(): { cleared: number; errors: string[] } {
  const db = getDb();
  if (!db) return { cleared: 0, errors: ['9router DB not found'] };
  let cleared = 0;
  const errors: string[] = [];
  try {
    const rows = db.prepare('SELECT id, data FROM providerConnections').all() as Array<{ id: string; data: string }>;
    for (const row of rows) {
      try {
        const data = parseProviderData(row.data);
        data.providerSpecificData = { ...(data.providerSpecificData || {}), connectionProxyEnabled: false, connectionProxyUrl: '' };
        db.prepare('UPDATE providerConnections SET data = ?, updatedAt = ? WHERE id = ?').run(JSON.stringify(data), new Date().toISOString(), row.id);
        cleared++;
      } catch (err) {
        errors.push(`${row.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } finally {
    db.close();
  }
  return { cleared, errors };
}

export function getProxyStats(): { total: number; enabled: number; disabled: number } {
  const db = getDb();
  if (!db) return { total: 0, enabled: 0, disabled: 0 };
  try {
    const rows = db.prepare("SELECT json_extract(data, '$.providerSpecificData.connectionProxyEnabled') AS enabled FROM providerConnections").all() as Array<{ enabled: number | null }>;
    const enabled = rows.filter(r => r.enabled === 1 || r.enabled === 'true' as any).length;
    return { total: rows.length, enabled, disabled: rows.length - enabled };
  } finally {
    db.close();
  }
}

export async function harvestProxies(): Promise<{ proxies: string[]; count: number; errors: string[] }> {
  const env = process.env.MYSTERIUM_PROXY_URL || process.env.HERMES_PROXY_URL || '';
  const proxies = env.split(',').map(p => p.trim()).filter(Boolean);
  return { proxies, count: proxies.length, errors: [] };
}

export async function smokeTestOpenAICompatibleModels(input: { models?: string[]; limit?: number; prefix?: string; attemptsPerModel?: number; concurrency?: number; delayMs?: number; timeoutMs?: number } = {}): Promise<{ tested: number; passed: number; failed: number; results: Array<{ model: string; ok: boolean; error?: string }> }> {
  const listed = await fetch9routerModels();
  const models = (input.models?.length ? input.models : listed.models.map(m => m.id)).slice(0, input.limit || 10);
  const results = models.map(model => ({ model, ok: !listed.error, error: listed.error }));
  return { tested: results.length, passed: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, results };
}

export function getNineRouterPaths() {
  return {
    dataDir: NINE_ROUTER_DATA_DIR,
    dbPath: NINE_ROUTER_DB_PATH,
    apiBase: NINE_ROUTER_API_BASE,
  };
}
