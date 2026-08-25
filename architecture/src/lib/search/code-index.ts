import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { extname, join, relative } from 'path';
import { SYMBOL_INDEX_TRAVERSAL } from './search-config.js';

/** Read-only, bounded symbol index over a registered project root. */
export type CodeSymbolKind = 'permission' | 'schema_model' | 'route_guard' | 'enum_value';

export type CodeSymbol = {
  kind: CodeSymbolKind;
  value: string;
  source: string;
};

export type CodeIndex = {
  symbols: CodeSymbol[];
  byKind: Map<CodeSymbolKind, Set<string>>;
  loadedFrom: string | null;
  fileCount: number;
};

const EMPTY_INDEX: CodeIndex = {
  symbols: [],
  byKind: new Map(),
  loadedFrom: null,
  fileCount: 0,
};

const CODE_EXTS = new Set<string>(SYMBOL_INDEX_TRAVERSAL.extensions);
const MAX_FILE_SIZE = SYMBOL_INDEX_TRAVERSAL.maxFileSize;
const SKIP_DIRS = new Set<string>(SYMBOL_INDEX_TRAVERSAL.skipDirectories);
const PERMISSION_ACTION = /^(read|create|update|delete|manage|export|approve|view|assign|process|cancel|close|open|print)$/;

function walkCode(root: string, depth: number, out: string[]): void {
  let entries: string[] = [];
  try { entries = readdirSync(root); } catch { return; }
  for (const name of entries) {
    if (SKIP_DIRS.has(name) || name.startsWith('.')) continue;
    const full = join(root, name);
    let stat;
    try { stat = statSync(full); } catch { continue; }
    if (stat.isDirectory()) {
      if (depth < SYMBOL_INDEX_TRAVERSAL.maxDepth) walkCode(full, depth + 1, out);
    } else if (CODE_EXTS.has(extname(name).toLowerCase()) && stat.size <= MAX_FILE_SIZE) {
      out.push(full);
    }
  }
}

function extractPermissions(text: string, source: string): CodeSymbol[] {
  const out: CodeSymbol[] = [];
  const pattern = /['"]([a-z][a-z0-9]*(?:[._][a-z][a-z0-9]*)*\.([a-z]+))['"]/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    const value = match[1].toLowerCase();
    if (value.length <= 64 && PERMISSION_ACTION.test(match[2].toLowerCase())) {
      out.push({ kind: 'permission', value, source });
    }
  }
  return out;
}

function extractPrismaSchema(text: string, source: string): CodeSymbol[] {
  const out: CodeSymbol[] = [];
  const modelPattern = /\bmodel\s+(\w+)\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = modelPattern.exec(text))) {
    out.push({ kind: 'schema_model', value: match[1], source });
  }
  const enumPattern = /\benum\s+(\w+)\s*\{([^}]*)\}/g;
  while ((match = enumPattern.exec(text))) {
    const values = match[2].split(/\r?\n/).map((line) => line.trim()).filter((line) => /^[A-Z][A-Z0-9_]*$/.test(line));
    for (const value of values) out.push({ kind: 'enum_value', value: `${match[1]}.${value}`, source });
  }
  return out;
}

function extractRouteGuards(text: string, source: string): CodeSymbol[] {
  const out: CodeSymbol[] = [];
  const pattern = /\b(requirePermission|hasPermission|withReadScope|withWriteScope|authorize|can|middleware)\b\s*\(\s*['"]([\w.\-:]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    out.push({ kind: 'route_guard', value: `${match[1]}:${match[2]}`, source });
  }
  return out;
}

export function buildCodeIndex(projectRoot: string): CodeIndex {
  if (!existsSync(projectRoot)) return { ...EMPTY_INDEX };
  const files: string[] = [];
  walkCode(projectRoot, 0, files);
  const symbols: CodeSymbol[] = [];
  for (const file of files) {
    let content = '';
    try { content = readFileSync(file, 'utf8'); } catch { continue; }
    if (!content) continue;
    const source = relative(projectRoot, file).replace(/\\/g, '/');
    symbols.push(...extractPermissions(content, source));
    symbols.push(...extractRouteGuards(content, source));
    if (source.toLowerCase().endsWith('.prisma')) symbols.push(...extractPrismaSchema(content, source));
  }
  const byKind = new Map<CodeSymbolKind, Set<string>>();
  for (const symbol of symbols) {
    if (!byKind.has(symbol.kind)) byKind.set(symbol.kind, new Set());
    byKind.get(symbol.kind)!.add(symbol.value);
  }
  return { symbols, byKind, loadedFrom: projectRoot, fileCount: files.length };
}

export function getCodeIndex(projectRoot: string): CodeIndex {
  return buildCodeIndex(projectRoot);
}

export function hasSymbol(index: CodeIndex, kind: CodeSymbolKind, value: string): boolean {
  return index.byKind.get(kind)?.has(value) ?? false;
}
