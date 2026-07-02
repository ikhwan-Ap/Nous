import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { extname, join, relative } from 'path';

/**
 * Stage 2 — Code evidence index.
 * Extracts simple, high-signal symbols from SmartPOS source (backend + admin + notification)
 * so Hermes can cross-check MD claims against current code.
 *
 * Read-only. No SmartPOS source change.
 * Domains covered: rbac (roles/permissions), tenant (scope), stock, payment.
 */

export type CodeSymbolKind = 'role_slug' | 'permission' | 'scope_role' | 'schema_model' | 'route_guard' | 'enum_value';

export type CodeSymbol = {
  kind: CodeSymbolKind;
  value: string;
  source: string; // relative path
  domain: 'rbac' | 'tenant' | 'stock' | 'payment' | 'notification' | 'general';
};

export type CodeIndex = {
  symbols: CodeSymbol[];
  byKind: Map<CodeSymbolKind, Set<string>>;
  byDomain: Map<string, Set<string>>;
  loadedFrom: string | null;
  fileCount: number;
};

const EMPTY_INDEX: CodeIndex = {
  symbols: [],
  byKind: new Map(),
  byDomain: new Map(),
  loadedFrom: null,
  fileCount: 0,
};

let cached: { monorepoRoot: string; mtime: number; index: CodeIndex } | null = null;

const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.prisma']);
const MAX_FILE_SIZE = 600_000;
const SKIP_DIRS = new Set(['node_modules', '.next', 'dist', 'build', '.git', 'coverage', 'generated']);

function walkCode(root: string, depth: number, out: string[]): void {
  let entries: string[] = [];
  try { entries = readdirSync(root); } catch { return; }
  for (const name of entries) {
    if (SKIP_DIRS.has(name) || name.startsWith('.')) continue;
    const full = join(root, name);
    let stat;
    try { stat = statSync(full); } catch { continue; }
    if (stat.isDirectory()) {
      if (depth >= 6) continue;
      walkCode(full, depth + 1, out);
    } else if (CODE_EXTS.has(extname(name).toLowerCase()) && stat.size <= MAX_FILE_SIZE) {
      out.push(full);
    }
  }
}

function deriveDomain(filePath: string): CodeSymbol['domain'] {
  const lower = filePath.replace(/\\/g, '/').toLowerCase();
  if (/role|permission|rbac|scope|moduleaccess|user/.test(lower)) return 'rbac';
  if (/tenant|branch/.test(lower)) return 'tenant';
  if (/stock|inventory|productstock|stockbalance/.test(lower)) return 'stock';
  if (/payment|billing|invoice|refund|gateway/.test(lower)) return 'payment';
  if (/notification|whatsapp|telegram|fonnte/.test(lower)) return 'notification';
  return 'general';
}

function extractFromSeed(text: string, source: string, dom: CodeSymbol['domain']): CodeSymbol[] {
  const out: CodeSymbol[] = [];
  const isRoleSeed = /role\.seed\.[jt]sx?$/i.test(source);
  // role.seed.js only: slug values are the canonical role slugs (avoid addon/plan slugs elsewhere).
  if (isRoleSeed) {
    const slugRe = /\bslug\s*:\s*['"]([a-z0-9_\-]+)['"]/gi;
    let m: RegExpExecArray | null;
    while ((m = slugRe.exec(text))) out.push({ kind: 'role_slug', value: m[1].toLowerCase(), source, domain: 'rbac' });
  }
  // Permission strings: "<resource>.<action>" where action is a known permission verb (avoids username.role noise).
  const PERM_ACTION = /(read|create|update|delete|manage|void|refund|export|approve|view|assign|process|cancel|close|open|print)$/;
  const permRe = /['"]([a-z][a-z0-9]*(?:[._][a-z][a-z0-9]*)*\.[a-z]+)['"]/gi;
  let pm: RegExpExecArray | null;
  while ((pm = permRe.exec(text))) {
    const v = pm[1].toLowerCase();
    const action = v.split('.').pop() ?? '';
    if (PERM_ACTION.test(action) && v.length <= 64) {
      out.push({ kind: 'permission', value: v, source, domain: dom });
    }
  }
  // ScopeRole literals (UPPER_SNAKE)
  const scopeRe = /\b(ScopeRole|scopeRole)\s*[:=]\s*['"]([A-Z_]+)['"]/g;
  let sm: RegExpExecArray | null;
  while ((sm = scopeRe.exec(text))) out.push({ kind: 'scope_role', value: sm[2], source, domain: dom });
  // ROLE_TO_SCOPE mapping values (UPPER_SNAKE strings) for scope roles.
  const mapRe = /['"]([A-Z]{3,}(?:_[A-Z]+)*)['"]/g;
  let mm: RegExpExecArray | null;
  while ((mm = mapRe.exec(text))) {
    const v = mm[1];
    if (/(OWNER|ADMIN|CASHIER|KDS|SPV|BRANCH|TENANT|STAFF|KITCHEN|VIEWER)/.test(v) && v.length <= 32) {
      out.push({ kind: 'scope_role', value: v, source, domain: 'rbac' });
    }
  }
  return out;
}

function extractFromPrismaSchema(text: string, source: string): CodeSymbol[] {
  const out: CodeSymbol[] = [];
  const modelRe = /\bmodel\s+(\w+)\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = modelRe.exec(text))) {
    out.push({ kind: 'schema_model', value: m[1], source, domain: deriveDomain(m[1]) });
  }
  const enumRe = /\benum\s+(\w+)\s*\{([^}]*)\}/g;
  while ((m = enumRe.exec(text))) {
    const enumName = m[1];
    const body = m[2];
    const values = body.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[A-Z][A-Z0-9_]*$/.test(l));
    for (const v of values) out.push({ kind: 'enum_value', value: `${enumName}.${v}`, source, domain: deriveDomain(enumName) });
  }
  return out;
}

function extractFromMiddleware(text: string, source: string): CodeSymbol[] {
  const out: CodeSymbol[] = [];
  const guardRe = /\b(requirePermission|hasPermission|withReadScope|withWriteScope|tenantGuard|requireRole)\b\s*\(\s*['"]?([\w.\-]+)['"]?/g;
  let m: RegExpExecArray | null;
  while ((m = guardRe.exec(text))) {
    out.push({ kind: 'route_guard', value: `${m[1]}:${m[2]}`, source, domain: deriveDomain(source + ' ' + m[2]) });
  }
  return out;
}

export function buildCodeIndex(monorepoRoot: string): CodeIndex {
  if (!existsSync(monorepoRoot)) return { ...EMPTY_INDEX };
  const targets: Array<{ dir: string; kind: 'seed' | 'schema' | 'src' }> = [];
  const apps = ['backend', 'admin', 'notification'];
  for (const app of apps) {
    const root = join(monorepoRoot, 'apps', app);
    if (!existsSync(root)) continue;
    if (app === 'backend') {
      const seedDir = join(root, 'prisma', 'seed');
      if (existsSync(seedDir)) targets.push({ dir: seedDir, kind: 'seed' });
      const schemaFile = join(root, 'prisma', 'schema.prisma');
      if (existsSync(schemaFile)) targets.push({ dir: schemaFile, kind: 'schema' });
      const src = join(root, 'src');
      if (existsSync(src)) targets.push({ dir: src, kind: 'src' });
      const resources = join(root, 'resources');
      if (existsSync(resources)) targets.push({ dir: resources, kind: 'src' });
    } else {
      const src = join(root, 'src');
      if (existsSync(src)) targets.push({ dir: src, kind: 'src' });
    }
  }
  const allFiles: string[] = [];
  for (const t of targets) {
    if (t.kind === 'schema') { allFiles.push(t.dir); continue; }
    walkCode(t.dir, 0, allFiles);
  }
  const symbols: CodeSymbol[] = [];
  for (const file of allFiles) {
    let content = '';
    try { content = readFileSync(file, 'utf8'); } catch { continue; }
    if (!content) continue;
    const rel = relative(monorepoRoot, file).replace(/\\/g, '/');
    const lower = rel.toLowerCase();
    const dom = deriveDomain(rel);
    if (lower.endsWith('.prisma')) {
      symbols.push(...extractFromPrismaSchema(content, rel));
    } else if (/\.seed\.[jt]sx?$/.test(lower)) {
      symbols.push(...extractFromSeed(content, rel, dom));
    } else if (/middleware|guard|policy|route/.test(lower)) {
      symbols.push(...extractFromMiddleware(content, rel));
      symbols.push(...extractFromSeed(content, rel, dom)); // also pick any string permission literals
    }
  }
  const byKind = new Map<CodeSymbolKind, Set<string>>();
  const byDomain = new Map<string, Set<string>>();
  for (const s of symbols) {
    if (!byKind.has(s.kind)) byKind.set(s.kind, new Set());
    byKind.get(s.kind)!.add(s.value);
    if (!byDomain.has(s.domain)) byDomain.set(s.domain, new Set());
    byDomain.get(s.domain)!.add(`${s.kind}:${s.value}`);
  }
  return { symbols, byKind, byDomain, loadedFrom: monorepoRoot, fileCount: allFiles.length };
}

export function getCodeIndex(monorepoRoot: string): CodeIndex {
  let mtime = 0;
  try { mtime = statSync(monorepoRoot).mtimeMs; } catch { mtime = 0; }
  if (cached && cached.monorepoRoot === monorepoRoot && cached.mtime === mtime) return cached.index;
  const index = buildCodeIndex(monorepoRoot);
  cached = { monorepoRoot, mtime, index };
  return index;
}

export function hasSymbol(index: CodeIndex, kind: CodeSymbolKind, value: string): boolean {
  return index.byKind.get(kind)?.has(value) ?? false;
}

export function symbolsForDomain(index: CodeIndex, domain: string): string[] {
  return [...(index.byDomain.get(domain) ?? new Set())];
}
