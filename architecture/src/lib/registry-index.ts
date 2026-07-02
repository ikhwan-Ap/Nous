import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

export type RegistryEntry = {
  path: string;
  domain: string;
  lifecycle?: string;
  authorityLevel?: number;
  retrievalPolicy?: string;
  riskLevel?: string;
};

export type DomainMeta = {
  domain: string;
  policy?: string;
  riskLevel?: string;
  rawRagAllowed?: boolean;
  hardBlocks: string[];
};

export type PathClassification = {
  level?: string;
  sensitivity?: string;
  lifecycle?: string;
  authorityLevel?: number;
};

export type RegistryIndex = {
  byPath: Map<string, RegistryEntry>;
  domains: string[];
  domainMeta: Map<string, DomainMeta>;
  hardBlocks: string[];
  // 5.3 / Stage 1: per-path level + sensitivity from T016 batch-1000 (*.entries.yaml).
  byPathClass: Map<string, PathClassification>;
  sensitivityCategories: Array<{ name: string; rawRagAllowed?: boolean; retrievalPolicy?: string; countFromBatch1000?: number }>;
  loadedFrom: string | null;
};

const EMPTY_INDEX: RegistryIndex = { byPath: new Map(), domains: [], domainMeta: new Map(), hardBlocks: [], byPathClass: new Map(), sensitivityCategories: [], loadedFrom: null };

let cached: { root: string; slug: string; index: RegistryIndex; mtime: number } | null = null;

function parseSimpleYaml(text: string): { domain?: string; policy?: string; riskLevel?: string; rawRagAllowed?: boolean; hardBlocks: string[]; entries: RegistryEntry[] } {
  const lines = text.split(/\r?\n/);
  let domain: string | undefined;
  let policy: string | undefined;
  let riskLevel: string | undefined;
  let rawRagAllowed: boolean | undefined;
  const hardBlocks: string[] = [];
  const entries: RegistryEntry[] = [];
  let cur: Partial<RegistryEntry> | null = null;
  let section: 'none' | 'entries' | 'hard_blocks' | 'companion' = 'none';
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) continue;
    if (section === 'none' || (!/^\s/.test(line))) {
      // top-level key detection
      if (/^domain\s*:/.test(line)) { domain = topVal(line); section = 'none'; continue; }
      if (/^policy\s*:/.test(line)) { policy = topVal(line); section = 'none'; continue; }
      if (/^risk_level\s*:/.test(line)) { riskLevel = topVal(line); section = 'none'; continue; }
      if (/^raw_rag_allowed\s*:/.test(line)) { rawRagAllowed = /true/i.test(topVal(line)); section = 'none'; continue; }
      if (/^entries\s*:/.test(line)) { section = 'entries'; continue; }
      if (/^hard_blocks\s*:/.test(line)) { section = 'hard_blocks'; continue; }
      if (/^required_companion_context\s*:/.test(line)) { section = 'companion'; continue; }
      if (/^[a-z_]+\s*:/i.test(line)) { section = 'none'; continue; }
    }
    if (section === 'hard_blocks') {
      const m = line.match(/^\s*-\s+(.+)$/);
      if (m) hardBlocks.push(m[1].trim().replace(/^["']|["']$/g, ''));
      continue;
    }
    if (section === 'companion') continue;
    if (section === 'entries') {
      if (/^\s*-\s+path\s*:/.test(line)) {
        if (cur && cur.path) entries.push({ ...cur, domain: cur.domain || domain || 'unknown' } as RegistryEntry);
        cur = { path: line.split('path:')[1].trim().replace(/^["']|["']$/g, '') };
        continue;
      }
      if (cur) {
        const m = line.match(/^\s+(\w[\w_]+)\s*:\s*(.+)$/);
        if (!m) continue;
        const key = m[1];
        const value = m[2].trim().replace(/^["']|["']$/g, '');
        if (key === 'lifecycle') cur.lifecycle = value;
        else if (key === 'authority_level') cur.authorityLevel = Number(value) || undefined;
        else if (key === 'retrieval_policy') cur.retrievalPolicy = value;
        else if (key === 'risk_level') cur.riskLevel = value;
      }
    }
  }
  if (cur && cur.path) entries.push({ ...cur, domain: cur.domain || domain || 'unknown' } as RegistryEntry);
  return { domain, policy, riskLevel, rawRagAllowed, hardBlocks, entries };
}

function topVal(line: string): string {
  return line.split(':').slice(1).join(':').trim().replace(/^["']|["']$/g, '');
}

function parseSensitivity(text: string): { name?: string; retrievalPolicy?: string; rawRagAllowed?: boolean; countFromBatch1000?: number } {
  const lines = text.split(/\r?\n/);
  let name: string | undefined;
  let retrievalPolicy: string | undefined;
  let rawRagAllowed: boolean | undefined;
  let countFromBatch1000: number | undefined;
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) continue;
    if (/^sensitivity\s*:/.test(line)) name = topVal(line);
    else if (/^retrieval_policy\s*:/.test(line)) retrievalPolicy = topVal(line);
    else if (/^raw_rag_allowed\s*:/.test(line)) rawRagAllowed = /true/i.test(topVal(line));
    else if (/^count_from_batch_1000\s*:/.test(line)) countFromBatch1000 = Number(topVal(line)) || undefined;
  }
  return { name, retrievalPolicy, rawRagAllowed, countFromBatch1000 };
}

function parseEntriesYaml(text: string): { category?: string; entries: Array<{ path: string; lifecycle?: string; authorityLevel?: number; sensitivity?: string }> } {
  const lines = text.split(/\r?\n/);
  let category: string | undefined;
  const entries: Array<{ path: string; lifecycle?: string; authorityLevel?: number; sensitivity?: string }> = [];
  let inEntries = false;
  let cur: { path?: string; lifecycle?: string; authorityLevel?: number; sensitivity?: string } | null = null;
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) continue;
    if (!inEntries) {
      if (/^category\s*:/.test(line)) category = topVal(line);
      if (/^entries\s*:/.test(line)) inEntries = true;
      continue;
    }
    if (/^\s*-\s+path\s*:/.test(line)) {
      if (cur && cur.path) entries.push(cur as { path: string });
      const val = line.split('path:')[1].trim().replace(/^["']|["']$/g, '');
      cur = { path: val };
      continue;
    }
    if (cur) {
      const m = line.match(/^\s+(\w[\w_]+)\s*:\s*(.+)$/);
      if (!m) continue;
      const key = m[1];
      const val = m[2].trim().replace(/^["']|["']$/g, '');
      if (key === 'lifecycle') cur.lifecycle = val;
      else if (key === 'authority_level') cur.authorityLevel = Number(val) || undefined;
      else if (key === 'sensitivity') cur.sensitivity = val;
    }
  }
  if (cur && cur.path) entries.push(cur as { path: string });
  return { category, entries };
}

function loadEntriesFile(file: string, kind: 'level' | 'sensitivity', byPathClass: Map<string, PathClassification>) {
  let content = '';
  try { content = readFileSync(file, 'utf8'); } catch { return; }
  const parsed = parseEntriesYaml(content);
  const category = parsed.category || file.split(/[\\/]/).pop()?.replace(/\.entries\.ya?ml$/, '');
  for (const entry of parsed.entries) {
    if (!entry.path) continue;
    const key = entry.path.replace(/\\/g, '/').toLowerCase();
    const existing = byPathClass.get(key) ?? {};
    const merged: PathClassification = {
      ...existing,
      lifecycle: entry.lifecycle ?? existing.lifecycle,
      authorityLevel: entry.authorityLevel ?? existing.authorityLevel,
    };
    if (kind === 'level' && category) merged.level = category;
    if (kind === 'sensitivity' && category) merged.sensitivity = category;
    byPathClass.set(key, merged);
  }
}

function loadIndex(hermesRoot: string, projectSlug: string): RegistryIndex {
  const dir = join(hermesRoot, 'projects', projectSlug, 'registry_split', 'domains');
  if (!existsSync(dir)) return EMPTY_INDEX;
  let files: string[] = [];
  try { files = readdirSync(dir).filter((f) => f.endsWith('.yaml') || f.endsWith('.yml')); } catch { return EMPTY_INDEX; }
  const byPath = new Map<string, RegistryEntry>();
  const domains = new Set<string>();
  const domainMeta = new Map<string, DomainMeta>();
  const allHardBlocks = new Set<string>();
  for (const file of files) {
    const full = join(dir, file);
    let content = '';
    try { content = readFileSync(full, 'utf8'); } catch { continue; }
    const parsed = parseSimpleYaml(content);
    const dom = parsed.domain || file.replace(/\.ya?ml$/, '');
    domains.add(dom);
    domainMeta.set(dom, { domain: dom, policy: parsed.policy, riskLevel: parsed.riskLevel, rawRagAllowed: parsed.rawRagAllowed, hardBlocks: parsed.hardBlocks });
    for (const b of parsed.hardBlocks) allHardBlocks.add(b);
    for (const entry of parsed.entries) {
      const key = entry.path.replace(/\\/g, '/').toLowerCase();
      const existing = byPath.get(key);
      if (!existing || (entry.authorityLevel ?? 99) < (existing.authorityLevel ?? 99)) {
        byPath.set(key, { ...entry, domain: dom });
      }
    }
  }
  // 5.3: load sensitivity category metadata (aggregate only — no per-path data yet).
  const sensitivityCategories: RegistryIndex['sensitivityCategories'] = [];
  const sensDir = join(hermesRoot, 'projects', projectSlug, 'registry_split', 'sensitivity');
  if (existsSync(sensDir)) {
    let sensFiles: string[] = [];
    try { sensFiles = readdirSync(sensDir).filter((f) => f.endsWith('.yaml') || f.endsWith('.yml')); } catch { sensFiles = []; }
    for (const file of sensFiles) {
      try {
        const meta = parseSensitivity(readFileSync(join(sensDir, file), 'utf8'));
        sensitivityCategories.push({
          name: meta.name || file.replace(/\.ya?ml$/, ''),
          rawRagAllowed: meta.rawRagAllowed,
          retrievalPolicy: meta.retrievalPolicy,
          countFromBatch1000: meta.countFromBatch1000,
        });
      } catch { /* skip */ }
    }
  }
  // Stage 1: load per-path level + sensitivity classification from *.entries.yaml.
  const byPathClass = new Map<string, PathClassification>();
  const levelDir = join(hermesRoot, 'projects', projectSlug, 'registry_split', 'levels');
  if (existsSync(levelDir)) {
    let levelFiles: string[] = [];
    try { levelFiles = readdirSync(levelDir).filter((f) => f.endsWith('.entries.yaml') || f.endsWith('.entries.yml')); } catch { levelFiles = []; }
    for (const f of levelFiles) loadEntriesFile(join(levelDir, f), 'level', byPathClass);
  }
  if (existsSync(sensDir)) {
    let sensEntryFiles: string[] = [];
    try { sensEntryFiles = readdirSync(sensDir).filter((f) => f.endsWith('.entries.yaml') || f.endsWith('.entries.yml')); } catch { sensEntryFiles = []; }
    for (const f of sensEntryFiles) loadEntriesFile(join(sensDir, f), 'sensitivity', byPathClass);
  }
  return { byPath, domains: [...domains], domainMeta, hardBlocks: [...allHardBlocks], byPathClass, sensitivityCategories, loadedFrom: dir };
}

export function getRegistryIndex(hermesRoot: string, projectSlug: string): RegistryIndex {
  const dir = join(hermesRoot, 'projects', projectSlug, 'registry_split', 'domains');
  let mtime = 0;
  try { mtime = statSync(dir).mtimeMs; } catch { mtime = 0; }
  if (cached && cached.root === hermesRoot && cached.slug === projectSlug && cached.mtime === mtime) return cached.index;
  const index = loadIndex(hermesRoot, projectSlug);
  cached = { root: hermesRoot, slug: projectSlug, index, mtime };
  return index;
}

export function lookupRegistry(index: RegistryIndex, filePath: string): RegistryEntry | null {
  if (!index.byPath.size) return null;
  const norm = filePath.replace(/\\/g, '/').toLowerCase();
  if (index.byPath.has(norm)) return index.byPath.get(norm) ?? null;
  for (const [key, entry] of index.byPath) {
    if (norm.endsWith('/' + key) || norm.endsWith(key)) return entry;
  }
  return null;
}

export function lookupClassification(index: RegistryIndex, filePath: string): PathClassification | null {
  if (!index.byPathClass.size) return null;
  const norm = filePath.replace(/\\/g, '/').toLowerCase();
  if (index.byPathClass.has(norm)) return index.byPathClass.get(norm) ?? null;
  for (const [key, entry] of index.byPathClass) {
    if (norm.endsWith('/' + key) || norm.endsWith(key)) return entry;
  }
  return null;
}

// Stage 1 enforcement: a path is blocked from default retrieval when classified
// as block_default level OR restricted sensitivity, unless the calling query
// explicitly asks for it (passes allowSensitive=true).
export function isPathBlockedByClassification(cls: PathClassification | null, opts: { allowSensitive?: boolean } = {}): boolean {
  if (!cls) return false;
  if (cls.level === 'block_default') return true;
  if (cls.sensitivity === 'restricted' && !opts.allowSensitive) return true;
  return false;
}

// 5.2: a registry entry is retrieval-blocked when its policy explicitly says block.
export function isRetrievalBlocked(entry: RegistryEntry | null): boolean {
  if (!entry || !entry.retrievalPolicy) return false;
  return /block|deny|forbidden|no_retrieval/i.test(entry.retrievalPolicy);
}

// 5.4: hard blocks declared in domain registry (single source of truth for citing PM-gated rules).
export function hardBlocksForDomain(index: RegistryIndex, domain: string | undefined): string[] {
  if (!domain) return index.hardBlocks;
  return index.domainMeta.get(domain)?.hardBlocks ?? [];
}

export function registryBoost(entry: RegistryEntry | null): number {
  if (!entry) return 0;
  // Authority tier 1-2 = canonical/foundation, give meaningful boost; tier 3-5 lower; >5 minimal.
  const level = entry.authorityLevel ?? 5;
  if (level <= 1) return 240;
  if (level <= 2) return 180;
  if (level <= 3) return 120;
  if (level <= 5) return 60;
  return 20;
}
