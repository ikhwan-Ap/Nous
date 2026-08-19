import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { extname, join, relative } from 'path';
import { isMarkdownRetrievalBlocked } from './md-index.js';

export type TrustLabel = 'canonical' | 'code' | 'curated' | 'governance' | 'reference' | 'unverified';

export type SearchHit = {
  path: string;
  trust: TrustLabel;
  snippet: string;
  score: number;
  size: number;
};

export type SourceDomain = 'nous' | 'project';

export type SearchTopic = 'nous_meta' | 'project' | 'general_tech';

export type SearchSource = {
  label: string;
  trust: TrustLabel;
  root: string;
  maxDepth?: number;
  extensions?: readonly string[];
  maxFileSize?: number;
  snippetChars?: number;
  priority?: number;
  domain?: SourceDomain;
};

export type SearchOptions = {
  nousRoot: string;
  monorepoRoot: string;
  projectSlug: string;
};

export function defaultSearchSources(opts: SearchOptions): SearchSource[] {
  const projectWorkspace = join(opts.nousRoot, 'projects', opts.projectSlug);
  return [
    { label: 'project_root', trust: 'reference', root: opts.monorepoRoot, maxDepth: 0, extensions: ['.md', '.txt', '.yaml', '.yml'], domain: 'project' },
    { label: 'project_docs', trust: 'reference', root: join(opts.monorepoRoot, 'docs'), extensions: ['.md', '.txt', '.yaml', '.yml'], domain: 'project' },
    { label: 'project_tasks', trust: 'reference', root: join(opts.monorepoRoot, 'tasks'), extensions: ['.md', '.txt', '.yaml', '.yml'], domain: 'project' },
    { label: 'nous_workspace_plans', trust: 'reference', root: join(projectWorkspace, 'nous-workspace', 'plans'), extensions: ['.md'], snippetChars: 2000, priority: 100, domain: 'project' },
    { label: 'project_nous_promoted_evidence', trust: 'governance', root: join(projectWorkspace, 'runtime', 'evidence', 'composer', '.registry'), extensions: ['.md', '.json'], maxDepth: 4, snippetChars: 2200, priority: 90, domain: 'project' },
    { label: 'nous_governance', trust: 'governance', root: join(opts.nousRoot, 'docs'), extensions: ['.md', '.yaml', '.yml'], domain: 'nous' },
    { label: 'nous_root_authority', trust: 'governance', root: opts.nousRoot, maxDepth: 0, extensions: ['.md'], domain: 'nous' },
    ...codeSearchSources(opts),
  ];
}

export function searchSourcesForTopic(opts: SearchOptions, topic: SearchTopic): SearchSource[] {
  const all = defaultSearchSources(opts);
  if (topic === 'project') return all.filter((source) => source.domain === 'project' || source.label === 'nous_governance');
  if (topic === 'nous_meta') return all.filter((source) => source.domain === 'nous');
  return [];
}

const CODE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.prisma', '.sql', '.json', '.php'] as const;

export function codeSearchSources(opts: SearchOptions): SearchSource[] {
  return [{
    label: 'project_code',
    trust: 'code',
    root: opts.monorepoRoot,
    extensions: CODE_EXTENSIONS,
    maxDepth: 6,
    maxFileSize: 400_000,
    domain: 'project',
  }];
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'archive', '__tests__', 'generated', '.next', 'dist', 'build', 'coverage', 'logs']);

const TRUST_RANK: Record<TrustLabel, number> = {
  canonical: 6,
  code: 5,
  curated: 4,
  governance: 3,
  reference: 2,
  unverified: 1,
};

const CODE_AUTHORITY_PATTERNS = [/schema\.prisma$/, /permissions?\.json$/, /permission.*\.[jt]s$/, /\.middleware\.[jt]s$/, /\.policy\.[jt]s$/, /Policy\.php$/, /Middleware\/.*\.php$/, /Controllers?\/.*\.php$/, /Models?\/.*\.php$/, /database\/migrations\/.*\.php$/, /routes\/.*\.php$/];

function codeAuthorityBoost(path: string): number {
  return CODE_AUTHORITY_PATTERNS.some((re) => re.test(path)) ? 1.35 : 1.0;
}

function isPromotedEvidencePath(filePath: string): boolean {
  return /[\\/]projects[\\/]\.registry[\\/]R\d{3}[\\/]evidence[\\/]/i.test(filePath) || /[\\/]projects[\\/][^\\/]+[\\/]runtime[\\/]evidence[\\/]composer[\\/]\.registry[\\/]R\d{3}[\\/]evidence[\\/]/i.test(filePath);
}

function walk(root: string, depth: number, max: number, extensions: readonly string[], maxFileSize: number): string[] {
  if (!existsSync(root)) return [];
  const out: string[] = [];
  let stat;
  try { stat = statSync(root); } catch { return []; }
  if (!stat.isDirectory()) return extensions.includes(extname(root).toLowerCase()) ? [root] : [];
  let entries: string[] = [];
  try { entries = readdirSync(root); } catch { return []; }
  for (const name of entries) {
    if (SKIP_DIRS.has(name)) continue;
    if (name.startsWith('.')) continue;
    const full = join(root, name);
    let s;
    try { s = statSync(full); } catch { continue; }
    if (s.isDirectory()) {
      if (depth >= max) continue;
      out.push(...walk(full, depth + 1, max, extensions, maxFileSize));
    } else if (extensions.includes(extname(full).toLowerCase()) && s.size <= maxFileSize) {
      out.push(full);
    }
  }
  return out;
}

const STOPWORDS = new Set([
  'review', 'cek', 'check', 'audit', 'status', 'lihat', 'tolong', 'bantu', 'saya', 'kamu', 'nous',
  'yang', 'untuk', 'dari', 'dengan', 'apa', 'apakah', 'gimana', 'bagaimana', 'tentang', 'terkait',
  'dong', 'nih', 'sih', 'aja', 'kah', 'and', 'the', 'for', 'with', 'about', 'this', 'that',
  'mau', 'ingin', 'pengin', 'coba', 'kasih', 'berikan', 'jelaskan', 'ringkas', 'detail',
  'ada', 'saat', 'ini', 'itu', 'belum', 'sudah', 'sekarang', 'current', 'currently', 'now', 'aktif', 'active',
]);

function tokens(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z0-9_\-/. ]+/g, ' ').split(/\s+/).filter((token) => token.length >= 3 && token.length <= 40 && !STOPWORDS.has(token));
}

function uniqueTokens(text: string): string[] {
  return [...new Set(tokens(text))];
}

function normalizeSnippet(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function snippetFor(content: string, terms: string[], maxChars = 340): string {
  const lower = content.toLowerCase();
  const expanded = [...new Set(terms.flatMap(termVariants))];
  const before = Math.min(240, Math.floor(maxChars * 0.35));
  const after = Math.max(220, maxChars - before);
  let best: { idx: number; score: number } | null = null;
  for (const term of expanded) {
    let idx = lower.indexOf(term.toLowerCase());
    while (idx >= 0) {
      const start = Math.max(0, idx - before);
      const end = Math.min(content.length, idx + after);
      const window = lower.slice(start, end);
      let score = expanded.reduce((acc, candidate) => acc + (window.includes(candidate.toLowerCase()) ? Math.max(1, candidate.length / 4) : 0), 0);
      if (!best || score > best.score) best = { idx, score };
      idx = lower.indexOf(term.toLowerCase(), idx + term.length);
    }
  }
  if (best) {
    const start = Math.max(0, best.idx - before);
    const end = Math.min(content.length, best.idx + after);
    return normalizeSnippet(content.slice(start, end));
  }
  return normalizeSnippet(content.slice(0, maxChars));
}

function termVariants(term: string): string[] {
  const out = new Set<string>([term]);
  const stems: string[] = [];
  if (term.length > 5) {
    if (term.endsWith('nya')) stems.push(term.slice(0, -3));
    if (term.endsWith('kan')) stems.push(term.slice(0, -3));
    if (term.endsWith('ing')) stems.push(term.slice(0, -3));
    if (term.endsWith('ed')) stems.push(term.slice(0, -2));
    if (term.endsWith('an')) stems.push(term.slice(0, -2));
    if (term.endsWith('er')) stems.push(term.slice(0, -2));
    if (term.endsWith('s')) stems.push(term.slice(0, -1));
  }
  // Conservative Indonesian prefix stripping (only for longer tokens to avoid false roots).
  if (term.length >= 6) {
    for (const prefix of ['meng', 'meny', 'mem', 'men', 'me', 'ber', 'di', 'peng', 'pen', 'pe', 'ter', 'ke', 'se']) {
      if (term.startsWith(prefix)) {
        const root = term.slice(prefix.length);
        if (root.length >= 4) stems.push(root);
      }
    }
  }
  for (const stem of stems) if (stem.length >= 4) out.add(stem);
  return [...out];
}

export function searchSources(query: string, sources: SearchSource[], limit = 8): SearchHit[] {
  const terms = uniqueTokens(query).slice(0, 12);
  if (!terms.length) return [];
  const expanded = terms.flatMap(termVariants);
  const byPath = new Map<string, SearchHit>();
  for (const source of sources) {
    const extensions = source.extensions ?? ['.md'];
    const maxFileSize = source.maxFileSize ?? 200_000;
    const files = walk(source.root, 0, source.maxDepth ?? 4, extensions, maxFileSize);
    for (const filePath of files) {
      if (source.label === 'project_nous_promoted_evidence' && !isPromotedEvidencePath(filePath)) continue;
      let content = '';
      try { content = readFileSync(filePath, 'utf8'); } catch { continue; }
      if (!content || (extname(filePath).toLowerCase() === '.md' && isMarkdownRetrievalBlocked(content))) continue;
      const lower = content.toLowerCase();
      const scoreCap = source.trust === 'code' ? 220 : 140;
      let score = 0;
      const distinctMatched = new Set<string>();
      for (const term of expanded) {
        let idx = lower.indexOf(term);
        let perTerm = 0;
        while (idx >= 0) {
          // Log-dampened frequency: each repeat counts less so brief repetition can't dominate.
          perTerm += (term.length >= 5 ? 1 : 0.5) / (1 + Math.log10(1 + perTerm));
          idx = lower.indexOf(term, idx + term.length);
          if (score + perTerm > scoreCap) break;
        }
        if (perTerm > 0) {
          score += perTerm;
          distinctMatched.add(term);
        }
        if (score > scoreCap) break;
      }
      // Distinct-term coverage bonus: rewards docs that cover many query terms (not just one term repeated).
      const coverageBonus = distinctMatched.size >= 2 ? Math.min(40, distinctMatched.size * 6) : 0;
      score += coverageBonus;
      if (score === 0) continue;
      // Density normalization: reward signal-per-size so a small focused doc isn't outranked by a long doc with diluted hits.
      const sizeKb = Math.max(1, Math.round(content.length / 1024));
      const density = score / Math.sqrt(sizeKb);
      const densityBonus = Math.min(35, Math.round(density * 3));
      const trust: TrustLabel = source.trust;
      const trustWeight =
        trust === 'canonical' ? 1.8 :
        trust === 'code' ? 1.7 :
        trust === 'curated' || trust === 'governance' ? 1.5 :
        trust === 'unverified' ? 0.7 :
        1.0;
      const key = relative(process.cwd(), filePath).replace(/\\/g, '/');
      const authorityBoost = trust === 'code' ? codeAuthorityBoost(key) : 1.0;
      // Relevance-gated priority: a source's static priority only counts fully when the
      // doc actually matches multiple query terms. A brief that matches a single generic
      // term must not outrank a focused doc that matches many terms via priority alone.
      const relevanceFactor = distinctMatched.size >= 2 ? 1 : 0.5;
      const priorityBonus = (source.priority ?? 0) * 10 * relevanceFactor;
      const hit: SearchHit = {
        path: key,
        trust,
        snippet: snippetFor(content, terms, source.snippetChars),
        score: score * trustWeight * authorityBoost + densityBonus + priorityBonus,
        size: content.length,
      };
      const existing = byPath.get(key);
      if (!existing || TRUST_RANK[hit.trust] > TRUST_RANK[existing.trust] || (TRUST_RANK[hit.trust] === TRUST_RANK[existing.trust] && hit.score > existing.score)) {
        byPath.set(key, hit);
      }
    }
  }
  const hits = [...byPath.values()];
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, limit);
}

export function buildContext(hits: SearchHit[], maxChars = 8000, options: { meta?: boolean } = {}): string {
  const meta = options.meta !== false;
  const lines: string[] = [];
  let total = 0;
  for (const hit of hits) {
    const header = meta
      ? `### ${hit.path} (trust=${hit.trust}, score=${hit.score.toFixed(1)})`
      : `Bukti dari "${hit.path}":`;
    const block = `${header}\n${hit.snippet}\n`;
    if (total + block.length > maxChars) break;
    lines.push(block);
    total += block.length;
  }
  return lines.join('\n');
}

export const CONFIDENCE_WEIGHTS = {
  topHalfCap: 35,
  trustedPerHit: 6,
  trustedCap: 25,
  referencePerHit: 2,
  referenceCap: 10,
  overallCap: 80,
};

export function aggregateConfidence(hits: SearchHit[]): number {
  if (!hits.length) return 0;
  const w = CONFIDENCE_WEIGHTS;
  const trusted = hits.filter((hit) => hit.trust === 'canonical' || hit.trust === 'code' || hit.trust === 'curated' || hit.trust === 'governance').length;
  const reference = hits.filter((hit) => hit.trust === 'reference').length;
  const top = hits[0];
  let base = Math.min(w.topHalfCap, top.score / 2);
  base += Math.min(w.trustedCap, trusted * w.trustedPerHit);
  base += Math.min(w.referenceCap, reference * w.referencePerHit);
  return Math.min(w.overallCap, Math.round(base));
}
