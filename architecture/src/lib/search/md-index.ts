import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'fs';
import { join, relative } from 'path';
import { MARKDOWN_INDEX_TRAVERSAL } from './search-config.js';

export type MdIndexEntry = {
  path: string;
  lifecycle: string;
  authorityLevel: number | null;
  domain: string[];
  category: string;
  verificationStatus: string;
  retrievalPolicy: string;
  title: string;
  bytes: number;
  mtimeMs: number;
  hasFrontmatter: boolean;
};

export type MdIndex = {
  projectSlug: string;
  projectRoot: string;
  generatedAt: string;
  counts: {
    total: number;
    byLifecycle: Record<string, number>;
    byRetrievalPolicy: Record<string, number>;
    unclassified: number;
  };
  entries: MdIndexEntry[];
};

const DEFAULT_IGNORES = new Set<string>(MARKDOWN_INDEX_TRAVERSAL.skipDirectories);

function walkMd(root: string, out: string[] = []): string[] {
  if (!existsSync(root)) return out;
  for (const name of readdirSync(root)) {
    if (DEFAULT_IGNORES.has(name)) continue;
    const abs = join(root, name);
    const stat = statSync(abs);
    if (stat.isDirectory()) walkMd(abs, out);
    else if (/\.md$/i.test(name)) out.push(abs);
  }
  return out;
}

function parseFrontmatter(raw: string): { data: Record<string, string>; body: string; hasFrontmatter: boolean } {
  if (!raw.startsWith('---\n') && !raw.startsWith('---\r\n')) return { data: {}, body: raw, hasFrontmatter: false };
  const normalized = raw.replace(/\r\n/g, '\n');
  const end = normalized.indexOf('\n---\n', 4);
  if (end < 0) return { data: {}, body: raw, hasFrontmatter: false };
  const fm = normalized.slice(4, end).split('\n');
  const data: Record<string, string> = {};
  for (const line of fm) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '');
    data[key] = value;
  }
  return { data, body: normalized.slice(end + 5), hasFrontmatter: true };
}

export function isMarkdownRetrievalBlocked(raw: string): boolean {
  const { data } = parseFrontmatter(raw);
  const retrievalPolicy = data.retrieval_policy ?? data.retrievalPolicy ?? '';
  const sensitivity = data.sensitivity ?? '';
  return /block|deny|forbidden|no_retrieval/i.test(retrievalPolicy)
    || /^restricted$/i.test(sensitivity);
}

function asList(value: string | undefined): string[] {
  if (!value) return [];
  const trimmed = value.trim();
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed.slice(1, -1).split(',').map((v) => v.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
  }
  return trimmed.split(',').map((v) => v.trim()).filter(Boolean);
}

function firstTitle(body: string, fallback: string): string {
  const line = body.split(/\r?\n/).find((l) => /^#\s+/.test(l));
  return line ? line.replace(/^#\s+/, '').trim().slice(0, 160) : fallback;
}

function bump(map: Record<string, number>, key: string): void {
  map[key] = (map[key] || 0) + 1;
}

export function mdIndexOutputPath(nousRoot: string, projectSlug: string): string {
  return join(nousRoot, 'projects', projectSlug, 'runtime', 'registry', `md-index.${projectSlug}.json`);
}

export function buildMdIndex(opts: { nousRoot: string; projectSlug: string; projectRoot: string; write?: boolean }): MdIndex {
  const nousDocsRoot = join(opts.projectRoot, 'Nous');
  const files = walkMd(nousDocsRoot).sort();
  const entries: MdIndexEntry[] = files.map((abs) => {
    const stat = statSync(abs);
    const raw = readFileSync(abs, 'utf8');
    const parsed = parseFrontmatter(raw);
    const rel = relative(opts.projectRoot, abs).replace(/\\/g, '/');
    const authorityRaw = Number(parsed.data.authority_level ?? parsed.data.authorityLevel);
    const lifecycle = parsed.data.lifecycle || (parsed.hasFrontmatter ? 'draft' : 'unclassified');
    const retrievalPolicy = parsed.data.retrieval_policy || parsed.data.retrievalPolicy || (lifecycle === 'crystal' ? 'allow_default' : lifecycle === 'archive' ? 'block_default' : 'allow_task_specific');
    return {
      path: rel,
      lifecycle,
      authorityLevel: Number.isFinite(authorityRaw) ? authorityRaw : null,
      domain: asList(parsed.data.domain || parsed.data.domains),
      category: parsed.data.category || 'unknown',
      verificationStatus: parsed.data.verification_status || parsed.data.verificationStatus || 'pending',
      retrievalPolicy,
      title: firstTitle(parsed.body, rel.split('/').pop() || rel),
      bytes: stat.size,
      mtimeMs: stat.mtimeMs,
      hasFrontmatter: parsed.hasFrontmatter,
    };
  });
  const counts = { total: entries.length, byLifecycle: {} as Record<string, number>, byRetrievalPolicy: {} as Record<string, number>, unclassified: 0 };
  for (const entry of entries) {
    bump(counts.byLifecycle, entry.lifecycle);
    bump(counts.byRetrievalPolicy, entry.retrievalPolicy);
    if (!entry.hasFrontmatter || entry.lifecycle === 'unclassified') counts.unclassified += 1;
  }
  const index: MdIndex = { projectSlug: opts.projectSlug, projectRoot: opts.projectRoot, generatedAt: new Date().toISOString(), counts, entries };
  if (opts.write !== false) {
    const outPath = mdIndexOutputPath(opts.nousRoot, opts.projectSlug);
    mkdirSync(join(opts.nousRoot, 'projects', opts.projectSlug, 'runtime', 'registry'), { recursive: true });
    writeFileSync(outPath, JSON.stringify(index, null, 2), 'utf8');
  }
  return index;
}

export function resolveProjectRoot(nousRoot: string, projectSlug: string): string {
  if (projectSlug === 'nous') return nousRoot;
  return join(nousRoot, '..', projectSlug);
}
