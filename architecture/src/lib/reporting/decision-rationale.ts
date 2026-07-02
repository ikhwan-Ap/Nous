import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { createHash } from 'crypto';
import { buildPmPersona, type PmDecision } from '../conversation/pm-persona.js';

export type RationaleVersion = {
  version: number;
  status?: string;
  reason?: string;
  decision?: string;
  contentHash: string;
  capturedAt: string;
};

export type RationaleRecord = {
  id: string;
  source: string;
  current: RationaleVersion;
  history: RationaleVersion[];
};

export type RationaleStore = {
  updatedAt: string;
  records: Record<string, RationaleRecord>;
};

function storePath(root: string): string {
  return join(root, 'data', 'decision_rationale.json');
}

export function loadRationaleStore(root: string): RationaleStore {
  const path = storePath(root);
  if (!existsSync(path)) return { updatedAt: new Date(0).toISOString(), records: {} };
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as RationaleStore;
  } catch {
    return { updatedAt: new Date(0).toISOString(), records: {} };
  }
}

function hashOf(decision: PmDecision): string {
  return createHash('sha256').update(`${decision.status || ''}|${decision.reason || ''}|${decision.decision || ''}`).digest('hex').slice(0, 16);
}

export type SyncResult = { added: number; revised: number; unchanged: number; total: number };

export function syncDecisionRationale(root: string, opts: { write?: boolean } = {}): { store: RationaleStore; result: SyncResult } {
  const persona = buildPmPersona(root, { noCache: true });
  const store = loadRationaleStore(root);
  let added = 0;
  let revised = 0;
  let unchanged = 0;

  for (const decision of persona.decisions) {
    const hash = hashOf(decision);
    const existing = store.records[decision.id];
    if (!existing) {
      store.records[decision.id] = {
        id: decision.id,
        source: decision.source,
        current: { version: 1, status: decision.status, reason: decision.reason, decision: decision.decision, contentHash: hash, capturedAt: new Date().toISOString() },
        history: [],
      };
      added += 1;
      continue;
    }
    if (existing.current.contentHash === hash) {
      unchanged += 1;
      continue;
    }
    // revised: push old current to history, bump version
    existing.history.push(existing.current);
    existing.current = { version: existing.current.version + 1, status: decision.status, reason: decision.reason, decision: decision.decision, contentHash: hash, capturedAt: new Date().toISOString() };
    existing.source = decision.source;
    revised += 1;
  }

  store.updatedAt = new Date().toISOString();
  const result: SyncResult = { added, revised, unchanged, total: persona.decisions.length };

  if (opts.write) {
    const path = storePath(root);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(store, null, 2) + '\n', 'utf8');
  }

  return { store, result };
}

export function rationaleFor(store: RationaleStore, id: string): RationaleRecord | null {
  return store.records[id.toUpperCase()] ?? store.records[id] ?? null;
}
