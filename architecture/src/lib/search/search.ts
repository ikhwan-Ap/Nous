import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { basename, extname, join, relative } from 'path';
import { getRegistryIndex, lookupRegistry, registryBoost, isRetrievalBlocked, lookupClassification, isPathBlockedByClassification, type RegistryIndex } from './registry-index.js';

export type TrustLabel = 'canonical' | 'code' | 'curated' | 'governance' | 'reference' | 'unverified';

export type SearchHit = {
  path: string;
  trust: TrustLabel;
  snippet: string;
  score: number;
  size: number;
};

export type SourceDomain = 'hermes' | 'project';

export type SearchTopic = 'hermes_meta' | 'project' | 'general_tech';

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
  hermesRoot: string;
  monorepoRoot: string;
  hermesMappingRoot: string;
  projectSlug: string;
};

export function defaultSearchSources(opts: SearchOptions): SearchSource[] {
  const projectDir = join(opts.hermesRoot, 'projects', opts.projectSlug);
  return [
    { label: 'curated_clean_summaries', trust: 'curated', root: join(projectDir, 'md_validation', 'clean_summaries'), snippetChars: 1600, priority: 180, domain: 'project' },
    { label: 'curated_briefs', trust: 'curated', root: join(projectDir, 'business_flow_briefs'), snippetChars: 2200, priority: 170, domain: 'project' },
    { label: 'domain_registry', trust: 'curated', root: join(projectDir, 'registry_split', 'domains'), extensions: ['.yaml', '.yml'], snippetChars: 1400, priority: 165, domain: 'project' },
    { label: 'hermes_governance', trust: 'governance', root: opts.hermesMappingRoot, domain: 'hermes' },
    { label: 'monorepo_locked_decisions', trust: 'canonical', root: join(opts.monorepoRoot, 'final_decision'), domain: 'project' },
    { label: 'monorepo_root_authority', trust: 'reference', root: opts.monorepoRoot, maxDepth: 0, domain: 'project' },
    { label: 'monorepo_architect_locks', trust: 'reference', root: join(opts.monorepoRoot, 'agent', 'architect', 'output'), domain: 'project' },
    { label: 'monorepo_live_state', trust: 'canonical', root: join(opts.monorepoRoot, 'final_agent', 'project', 'state'), domain: 'project' },
    { label: 'final_agent', trust: 'reference', root: join(opts.monorepoRoot, 'final_agent'), domain: 'project' },
    { label: 'agent_audit', trust: 'reference', root: join(opts.monorepoRoot, 'agent-audit'), domain: 'project' },
    { label: 'monorepo_docs', trust: 'reference', root: join(opts.monorepoRoot, 'docs'), domain: 'project' },
    { label: 'monorepo_resume_pm', trust: 'reference', root: join(opts.monorepoRoot, 'resume_pm'), domain: 'project' },
    { label: 'monorepo_tasks', trust: 'reference', root: join(opts.monorepoRoot, 'tasks'), domain: 'project', extensions: ['.md', '.txt', '.yaml', '.yml'], priority: 70 },
    { label: 'monorepo_final_agent_tasks', trust: 'reference', root: join(opts.monorepoRoot, 'final_agent', 'tasks'), domain: 'project', extensions: ['.md', '.txt'], priority: 72, snippetChars: 1200 },
    { label: 'monorepo_apps_docs', trust: 'reference', root: join(opts.monorepoRoot, 'apps'), domain: 'project' },
    { label: 'monorepo_agent_outputs', trust: 'unverified', root: join(opts.monorepoRoot, 'agent'), domain: 'project' },
    { label: 'hermes_project_lifecycle_active', trust: 'reference', root: join(opts.hermesRoot, 'ACTIVE_STATE.md'), snippetChars: 1200, priority: 160, domain: 'project' },
    { label: 'hermes_project_lifecycle_dashboard', trust: 'reference', root: join(opts.hermesRoot, 'HERMES_DASHBOARD.md'), snippetChars: 1200, priority: 158, domain: 'project' },
    { label: 'hermes_project_lifecycle_tasks', trust: 'reference', root: join(opts.hermesRoot, 'TASK_LEDGER.md'), snippetChars: 1400, priority: 156, domain: 'project' },
    { label: 'hermes_project_lifecycle_agent_control', trust: 'reference', root: join(opts.hermesRoot, 'AGENT_CONTROL_LEDGER.md'), snippetChars: 1100, priority: 58, domain: 'project' },
    { label: 'hermes_project_lifecycle_decisions', trust: 'reference', root: join(opts.hermesRoot, 'PM_DECISION_QUEUE.md'), snippetChars: 1600, priority: 55, domain: 'project' },
    { label: 'hermes_project_lifecycle_final_decisions', trust: 'governance', root: join(opts.hermesRoot, 'FINAL_DECISIONS.md'), snippetChars: 1600, priority: 55, domain: 'project' },
    { label: 'hermes_project_mission_boundary', trust: 'governance', root: join(opts.hermesRoot, 'docs', 'governance', 'HERMES_MISSION_BOUNDARY.md'), snippetChars: 1800, priority: 60, domain: 'project' },
    { label: 'hermes_project_state_overview', trust: 'reference', root: join(opts.hermesRoot, 'docs', 'guides', 'HERMES_STATE_OVERVIEW.md'), snippetChars: 1800, priority: 58, domain: 'project' },
    { label: 'nous_workspace_plans', trust: 'reference', root: join(opts.hermesRoot, 'projects', opts.projectSlug, 'nous-workspace', 'plans'), extensions: ['.md'], snippetChars: 2000, priority: 155, domain: 'project' },
    { label: 'hermes_project_drafts', trust: 'reference', root: join(opts.hermesRoot, 'drafts'), maxDepth: 0, snippetChars: 2200, priority: 150, domain: 'project' },
    { label: 'project_hermes_promoted_evidence', trust: 'governance', root: join(opts.hermesRoot, 'projects', opts.projectSlug, 'runtime', 'evidence', 'composer', '.registry'), extensions: ['.md', '.json'], maxDepth: 4, snippetChars: 2200, priority: 90, domain: 'project' },
    { label: 'hermes_drafts', trust: 'reference', root: join(opts.hermesRoot, 'drafts'), domain: 'hermes' },
    { label: 'hermes_root', trust: 'governance', root: opts.hermesRoot, domain: 'hermes' },
    ...codeSearchSources(opts),
  ];
}

export function searchSourcesForTopic(opts: SearchOptions, topic: SearchTopic): SearchSource[] {
  const all = defaultSearchSources(opts);
  if (topic === 'project') return all.filter((source) => source.domain === 'project' || source.label === 'hermes_governance');
  if (topic === 'hermes_meta') return all.filter((source) => source.domain === 'hermes');
  return [];
}

const CODE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.prisma', '.sql', '.json', '.php'] as const;

export function codeSearchSources(opts: SearchOptions): SearchSource[] {
  const backend = join(opts.monorepoRoot, 'apps', 'backend');
  const admin = join(opts.monorepoRoot, 'apps', 'admin');
  const notification = join(opts.monorepoRoot, 'apps', 'notification');
  return [
    { label: 'code_prisma_schema', trust: 'code', root: join(backend, 'prisma', 'schema.prisma'), extensions: CODE_EXTENSIONS, domain: 'project' },
    { label: 'code_prisma_migrations', trust: 'code', root: join(backend, 'prisma', 'migrations'), extensions: ['.sql'], maxFileSize: 400_000, domain: 'project' },
    { label: 'code_prisma_seed', trust: 'code', root: join(backend, 'prisma', 'seed'), extensions: CODE_EXTENSIONS, domain: 'project' },
    { label: 'code_backend_resources', trust: 'code', root: join(backend, 'resources'), extensions: CODE_EXTENSIONS, domain: 'project' },
    { label: 'code_backend_src', trust: 'code', root: join(backend, 'src'), extensions: CODE_EXTENSIONS, maxFileSize: 400_000, domain: 'project' },
    { label: 'code_backend_tests', trust: 'reference', root: join(backend, 'tests'), extensions: CODE_EXTENSIONS, domain: 'project' },
    { label: 'code_admin_src', trust: 'code', root: join(admin, 'src'), extensions: CODE_EXTENSIONS, maxFileSize: 400_000, domain: 'project' },
    { label: 'code_notification_src', trust: 'code', root: join(notification, 'src'), extensions: CODE_EXTENSIONS, maxFileSize: 400_000, domain: 'project' },
    { label: 'code_laravel_app', trust: 'code', root: join(opts.monorepoRoot, 'app'), extensions: ['.php'], maxFileSize: 400_000, domain: 'project' },
    { label: 'code_laravel_routes', trust: 'code', root: join(opts.monorepoRoot, 'routes'), extensions: ['.php'], maxFileSize: 400_000, domain: 'project' },
    { label: 'code_laravel_database', trust: 'code', root: join(opts.monorepoRoot, 'database'), extensions: ['.php'], maxFileSize: 400_000, domain: 'project' },
    { label: 'code_laravel_modules', trust: 'code', root: join(opts.monorepoRoot, 'Modules'), extensions: ['.php', '.json'], maxFileSize: 400_000, domain: 'project' },
    { label: 'code_laravel_config', trust: 'reference', root: join(opts.monorepoRoot, 'config'), extensions: ['.php'], maxFileSize: 200_000, domain: 'project' },
    { label: 'code_composer_manifest', trust: 'code', root: join(opts.monorepoRoot, 'composer.json'), extensions: ['.json'], domain: 'project' },
  ];
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'archive', '__tests__', 'generated', '.next', 'dist', 'build', 'coverage', 'logs', 'rag_batch_1', 'rag_batch_2_companion', 'rag_batch_2_triage']);

const TRUST_RANK: Record<TrustLabel, number> = {
  canonical: 6,
  code: 5,
  curated: 4,
  governance: 3,
  reference: 2,
  unverified: 1,
};

const CANONICAL_ROOT_FILES = new Set(['final.md', 'pondasi_utama.md', 'tenant_concept.md']);
const CANONICAL_ARCHITECT_FILES = new Set(['architecture_locked.md', 'baseline_locked_sidebar.md']);

const CODE_AUTHORITY_PATTERNS = [/schema\.prisma$/, /\.seed\.[jt]s$/, /permissions?\.json$/, /permission.*\.[jt]s$/, /\.middleware\.[jt]s$/, /\.policy\.[jt]s$/, /role\.(service|controller|repository)\.[jt]s$/, /Policy\.php$/, /Middleware\/.*\.php$/, /Controllers?\/.*\.php$/, /Models?\/.*\.php$/, /database\/migrations\/.*\.php$/, /routes\/(api|web)\.php$/];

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
  'review', 'cek', 'check', 'audit', 'status', 'lihat', 'tolong', 'bantu', 'saya', 'kamu', 'hermes',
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
  const termText = terms.join(' ');
  if (/\b(role|rolenya|owner|asisten|terbaru|terbarunya)\b/i.test(termText)) {
    const primaryIdx = lower.search(/role\s+slug\s*:|slug\s*:/i);
    const structuralIdx = primaryIdx >= 0 ? primaryIdx : lower.search(/scope\s*role/i);
    if (structuralIdx >= 0) {
      const start = Math.max(0, structuralIdx - before);
      const end = Math.min(content.length, structuralIdx + after);
      return normalizeSnippet(content.slice(start, end));
    }
  }
  if (/\b(module|modul)\b/i.test(termText)) {
    const structuralIdx = lower.search(/module\s+access|moduleaccess|module\s*:/i);
    if (structuralIdx >= 0) {
      const start = Math.max(0, structuralIdx - before);
      const end = Math.min(content.length, structuralIdx + after);
      return normalizeSnippet(content.slice(start, end));
    }
  }
  let best: { idx: number; score: number } | null = null;
  for (const term of expanded) {
    let idx = lower.indexOf(term.toLowerCase());
    while (idx >= 0) {
      const start = Math.max(0, idx - before);
      const end = Math.min(content.length, idx + after);
      const window = lower.slice(start, end);
      let score = expanded.reduce((acc, candidate) => acc + (window.includes(candidate.toLowerCase()) ? Math.max(1, candidate.length / 4) : 0), 0);
      if (/\b(role|rolenya|terbaru|terbarunya)\b/i.test(terms.join(' ')) && /role\s+slug|scope\s*role|slug\s*:/i.test(window)) score += 120;
      if (/\b(module|modul)\b/i.test(terms.join(' ')) && /module\s+access|moduleaccess|module\s*:/i.test(window)) score += 120;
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

function missionIdVariants(term: string): string[] {
  const match = term.toLowerCase().match(/^([a-z]+)-?(\d{3})$/);
  if (!match) return [];
  return [`${match[1]}-${match[2]}`, `${match[1]}${match[2]}`];
}

function termVariants(term: string): string[] {
  const out = new Set<string>([term, ...missionIdVariants(term)]);
  if (term === 'role' || term === 'terbaru' || term === 'terbarunya') ['role slug', 'scope role', 'slug'].forEach((item) => out.add(item));
  if (term === 'modul' || term === 'module') ['module', 'modul', 'module access', 'moduleaccess'].forEach((item) => out.add(item));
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

const LIFECYCLE_MARKERS = /\b(active|implemented|implementasi|spec|spesifikasi|design|desain|planned|rencana|backlog|blocked|deferred|tertunda|not started|closed|done|verified|pm activation|aktivasi pm|planning only|implementation steps|mission|handoff|decision|keputusan|role slug|scope role)\b|\b[A-Z]-?\d{3}\b/i;
const LIFECYCLE_INTENT = /\b(saat ini|sekarang|current(?:ly)?|ada belum|sudah ada|aktif|active|implemented|implementasi|spec|spesifikasi|desain|design|planned|rencana|backlog|blocked|deferred|tertunda|pm activation|aktivasi pm|hasil|terbaru|terbarunya|dari c-?\d{3}|c-?\d{3})\b/i;
const ENTITY_STOPWORDS = new Set([
  'rbac', 'smartpos', 'permission', 'permissions', 'role', 'roles', 'tenant', 'branch', 'project', 'projek', 'proyek',
  'matrix', 'runtime', 'evidence', 'source', 'data', 'status', 'implementasi', 'implementation', 'fitur', 'feature',
  'hasil', 'terbaru', 'terbarunya', 'melihat', 'membuat', 'jadi', 'dari', 'apa', 'yang', 'scope', 'module', 'modul',
]);

function lifecycleEntityTerms(query: string): string[] {
  const raw = uniqueTokens(query).flatMap(termVariants);
  return [...new Set(raw.filter((term) => !ENTITY_STOPWORDS.has(term) || /^[a-z]+-?\d{3}$/i.test(term)))].slice(0, 8);
}

function lifecycleBoost(filePath: string, content: string, terms: string[], query: string): number {
  if (!LIFECYCLE_INTENT.test(query)) return 0;
  if (!LIFECYCLE_MARKERS.test(content)) return 0;
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  const lower = content.toLowerCase();
  const entities = lifecycleEntityTerms(query);
  const entityMatches = entities.filter((term) => lower.includes(term.toLowerCase())).length;
  const lexicalMatches = terms.filter((term) => lower.includes(term)).length;
  if (entityMatches === 0 && lexicalMatches < 3) return 0;
  const statusDoc = /active_state\.md|hermes_dashboard\.md|task_ledger\.md|agent_control_ledger\.md|final_decisions\.md|hermes_mission_boundary\.md|hermes_state_overview\.md/i.test(normalized);
  const structuralRole = /\b(role|rolenya|owner|asisten|terbaru|terbarunya)\b/i.test(query) && /role\s+slug\s*:|slug\s*:/i.test(content);
  const structuralModule = /\b(module|modul)\b/i.test(query) && /module\s+access|moduleaccess|module\s*:/i.test(content);
  // Relevance gate: status docs only get the heavy boost when they actually mention the
  // query's entities. Otherwise a generic "saat ini" / "current" lifecycle intent would
  // pull governance files to the top regardless of topic (laundry, payment, etc.) and
  // bury topical evidence. Topical questions must surface topical docs first.
  if (statusDoc) {
    if (entityMatches >= 1) return 1300;
    if (lexicalMatches >= 4) return 600;
    return 80;
  }
  if (structuralRole || structuralModule) return 1250;
  if (/drafts\/c-\d{3}|drafts\/h-c\d{3}|docs\/handoffs\//i.test(normalized)) return 700;
  return 180;
}

export function searchSources(query: string, sources: SearchSource[], limit = 8, registryIndex?: RegistryIndex): SearchHit[] {
  const terms = uniqueTokens(query).slice(0, 12);
  if (!terms.length) return [];
  const expanded = terms.flatMap(termVariants);
  const byPath = new Map<string, SearchHit>();
  for (const source of sources) {
    const extensions = source.extensions ?? ['.md'];
    const maxFileSize = source.maxFileSize ?? 200_000;
    const files = walk(source.root, 0, source.maxDepth ?? 4, extensions, maxFileSize);
    for (const filePath of files) {
      if (source.label === 'project_hermes_promoted_evidence' && !isPromotedEvidencePath(filePath)) continue;
      let content = '';
      try { content = readFileSync(filePath, 'utf8'); } catch { continue; }
      if (!content) continue;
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
      const baseName = basename(filePath).toLowerCase();
      const trust: TrustLabel =
        (source.label === 'monorepo_root_authority' && CANONICAL_ROOT_FILES.has(baseName)) ||
        (source.label === 'monorepo_architect_locks' && CANONICAL_ARCHITECT_FILES.has(baseName))
          ? 'canonical'
          : source.trust;
      const trustWeight =
        trust === 'canonical' ? 1.8 :
        trust === 'code' ? 1.7 :
        trust === 'curated' || trust === 'governance' ? 1.5 :
        trust === 'unverified' ? 0.7 :
        1.0;
      const key = relative(process.cwd(), filePath).replace(/\\/g, '/');
      const authorityBoost = trust === 'code' ? codeAuthorityBoost(key) : 1.0;
      const registryEntry = registryIndex ? lookupRegistry(registryIndex, key) : null;
      // Phase 5.2: enforce retrieval_policy at search time. Entries explicitly blocked by registry are dropped.
      if (registryEntry && isRetrievalBlocked(registryEntry)) continue;
      // Stage 1 enforcement: per-path classification (level + sensitivity from T016).
      // High-authority lifecycle=active is allowed past the sensitivity gate so audit/lifecycle queries still work.
      const cls = registryIndex ? lookupClassification(registryIndex, key) : null;
      const allowSensitive = (cls?.authorityLevel ?? 99) <= 2 && (cls?.lifecycle === 'active');
      if (isPathBlockedByClassification(cls, { allowSensitive })) continue;
      // Relevance-gated priority: a source's static priority only counts fully when the
      // doc actually matches multiple query terms. A brief that matches a single generic
      // term must not outrank a focused doc that matches many terms via priority alone.
      const relevanceFactor = distinctMatched.size >= 2 ? 1 : 0.5;
      const priorityBonus = (source.priority ?? 0) * 10 * relevanceFactor;
      const hit: SearchHit = {
        path: key,
        trust,
        snippet: snippetFor(content, terms, source.snippetChars),
        score: score * trustWeight * authorityBoost + densityBonus + priorityBonus + lifecycleBoost(key, content, terms, query) + registryBoost(registryEntry),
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
