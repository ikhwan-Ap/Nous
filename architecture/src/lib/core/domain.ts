import { runtimeLabel, runtimeMode } from './runtime-state.js';
import { existsSync, readFileSync, readdirSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

export type DomainMode = 'hermes_meta' | 'project' | 'general_tech' | 'off_topic' | 'ambiguous';

export type ScopeOption = { id: string; label: string };

export type DomainClassification = {
  projectSlug: string;
  mode: DomainMode;
  confidence: number;
  reasons: string[];
  scopeOptions?: ScopeOption[];
};

export const HERMES_META_SLUG = 'hermes';

export type ProjectGate = { name: string; status: string; level: 'g' | 'r' | 'a'; dynamic?: 'runtime' | 'writeAccess' };

export type ProjectProfile = {
  label: string;
  keywords: RegExp[];
  aliases?: string[];
  root?: string;
  stack?: string;
  graphifyPath?: string | null;
  smokeChecklist?: string | null;
  runtimeProbe?: string | null;
  gates?: ProjectGate[];
  extraIgnore?: string[];
};

type ProjectProfileConfig = {
  label?: string;
  keywords?: string[];
  aliases?: string[];
  root?: string;
  stack?: string;
  graphifyPath?: string | null;
  smokeChecklist?: string | null;
  runtimeProbe?: string | null;
  gates?: ProjectGate[];
  extraIgnore?: string[];
};

function isValidAbsPath(p: string | undefined | null): p is string {
  if (!p) return false;
  // Reject corrupted Windows values from bash-sourced .env, e.g. "D:Applaragon..."
  if (/^[A-Za-z]:[^\\/]/.test(p)) return false;
  return existsSync(p);
}

function hermesRepoRoot(): string {
  if (isValidAbsPath(process.env.HERMES_ROOT)) return process.env.HERMES_ROOT;
  // domain.ts lives at <repo>/architecture/src/lib/core/domain.ts → up 4
  return join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
}

const DEFAULT_PROJECT_PROFILES: Record<string, ProjectProfile> = {};

function capitalizeSlug(slug: string): string {
  return slug
    .replace(/^_+/, '')
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ') || slug;
}

// 5.5: PROJECT_PROFILES can be overlaid from config/project-profiles.json (registry-driven, no redeploy).
// Tier 2 minimal shape:
//   { "<slug>": { "root": "/abs/path" } }
// label auto = capitalize(slug); keywords = previous default (if any) or [];
// stack stays optional and resolves at Graphify build time via detectStack(projectPath).
function parseKeywords(raw: unknown): RegExp[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((k) => { try { return new RegExp(String(k), 'i'); } catch { return null; } }).filter((r): r is RegExp => r !== null);
}

function mergeRuntimeProfiles(root: string, overlay: Record<string, ProjectProfile>): Record<string, ProjectProfile> {
  const projectsDir = join(root, 'projects');
  if (!existsSync(projectsDir)) return overlay;
  for (const entry of readdirSync(projectsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = join(projectsDir, entry.name, 'runtime', 'profile.json');
    if (!existsSync(file)) continue;
    try {
      const profile = JSON.parse(readFileSync(file, 'utf8')) as { slug?: string; name?: string; aliases?: string[]; root?: string; stack?: string; keywords?: string[] };
      if (!profile.slug || !profile.root || !isValidAbsPath(profile.root)) continue;
      const previous = overlay[profile.slug];
      const keywords = parseKeywords(profile.keywords);
      const aliases = Array.isArray(profile.aliases) ? profile.aliases.map(String) : [];
      overlay[profile.slug] = {
        label: profile.name || previous?.label || capitalizeSlug(profile.slug),
        keywords: keywords.length ? keywords : (previous?.keywords ?? []),
        aliases: aliases.length ? aliases : (previous?.aliases ?? []),
        root: profile.root,
        stack: profile.stack || previous?.stack,
        graphifyPath: previous?.graphifyPath ?? null,
        smokeChecklist: previous?.smokeChecklist ?? null,
        runtimeProbe: previous?.runtimeProbe ?? null,
        gates: previous?.gates ?? [],
        extraIgnore: previous?.extraIgnore ?? [],
      };
    } catch { /* ignore bad runtime profile */ }
  }
  return overlay;
}

function loadProjectProfiles(): Record<string, ProjectProfile> {
  const root = hermesRepoRoot();
  const configPath = join(root, 'config', 'project-profiles.json');
  if (!existsSync(configPath)) return mergeRuntimeProfiles(root, { ...DEFAULT_PROJECT_PROFILES });
  try {
    const raw = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, ProjectProfileConfig>;
    const overlay: Record<string, ProjectProfile> = { ...DEFAULT_PROJECT_PROFILES };
    for (const [slug, value] of Object.entries(raw)) {
      if (!value || typeof value !== 'object') continue;
      const keywords = Array.isArray(value.keywords)
        ? value.keywords.map((k) => { try { return new RegExp(k, 'i'); } catch { return null; } }).filter((r): r is RegExp => r !== null)
        : [];
      if (!keywords.length && !value.label && !value.root) continue;
      const previous = DEFAULT_PROJECT_PROFILES[slug];
      const aliases = Array.isArray(value.aliases) ? value.aliases.map(String) : [];
      overlay[slug] = {
        label: value.label || previous?.label || capitalizeSlug(slug),
        keywords: keywords.length ? keywords : (previous?.keywords ?? []),
        aliases: aliases.length ? aliases : (previous?.aliases ?? []),
        root: value.root || previous?.root,
        stack: value.stack || previous?.stack,
        graphifyPath: value.graphifyPath ?? previous?.graphifyPath ?? null,
        smokeChecklist: value.smokeChecklist ?? previous?.smokeChecklist ?? null,
        runtimeProbe: value.runtimeProbe ?? previous?.runtimeProbe ?? null,
        gates: Array.isArray(value.gates) ? value.gates : (previous?.gates ?? []),
        extraIgnore: Array.isArray(value.extraIgnore) ? value.extraIgnore : (previous?.extraIgnore ?? []),
      };
    }
    return mergeRuntimeProfiles(root, overlay);
  } catch {
    return mergeRuntimeProfiles(root, { ...DEFAULT_PROJECT_PROFILES });
  }
}

export function listKnownProjects(): Array<{ slug: string; label: string }> {
  return Object.entries(loadProjectProfiles()).map(([slug, profile]) => ({ slug, label: profile.label }));
}

export function isKnownProject(slug: string): boolean {
  if (slug === HERMES_META_SLUG) return true;
  if (Object.prototype.hasOwnProperty.call(loadProjectProfiles(), slug)) return true;
  return resolveProjectAlias(slug) !== null;
}

export function resolveProjectAlias(slug: string): string | null {
  const profiles = loadProjectProfiles();
  const normalized = slug.toLowerCase().trim();
  for (const [realSlug, profile] of Object.entries(profiles)) {
    if (realSlug.toLowerCase() === normalized) return realSlug;
    if (profile.aliases?.some((a) => a.toLowerCase().trim() === normalized)) return realSlug;
  }
  return null;
}

export function isHermesMetaSlug(slug: string): boolean {
  return slug === HERMES_META_SLUG;
}

export function projectLabel(slug: string): string {
  if (slug === HERMES_META_SLUG) return 'Hermes (own runtime/governance)';
  return loadProjectProfiles()[slug]?.label ?? slug;
}

export function projectProfile(slug: string): ProjectProfile | null {
  const profiles = loadProjectProfiles();
  if (slug === HERMES_META_SLUG) return profiles[HERMES_META_SLUG] ?? { label: 'Hermes (own runtime/governance)', keywords: [], root: hermesRepoRoot(), stack: 'typescript-node' };
  return profiles[slug] ?? null;
}

export function projectRoot(slug: string): string | null {
  const profile = projectProfile(slug);
  if (profile?.root && isValidAbsPath(profile.root)) return profile.root;
  if (slug === HERMES_META_SLUG) return hermesRepoRoot();
  return null;
}

export function resolveProjectFile(slug: string, relPath: string | null | undefined): string | null {
  if (!relPath) return null;
  const root = projectRoot(slug);
  if (!root) return null;
  return join(root, relPath);
}

const HERMES_META_STRONG = [
  /\b(project isolation|isolasi project|topic lock|topic shift|conversation scope|conversation topic|scope button)\b/i,
  /\b(multi[- ]?project|multi[- ]?projek|project switch|switch project|ganti project|pindah project)\b/i,
  /\b(hermes runtime|runtime hermes|phase gate|phase 4|ownership gate|agent pool|agent ledger|agent governance)\b/i,
  /\b(dec-\d+|p-0\d{2}|p-1\d{2}|final_decisions|governance mutation)\b/i,
];

const HERMES_META_WEAK = [
  /\bhermes\b/i,
  /\bruntime\b/i,
  /\bgovernance\b/i,
  /\bphase\b/i,
];

const GENERAL_TECH = [
  /\b(javascript|typescript|node|node\.js|tsx|react|next\.js|prisma|sql|postgres|database|api|http|rest|jwt|middleware|php|laravel|composer|artisan)\b/i,
  /\b(refactor|debug|bug|test|typecheck|lint|architecture|design pattern|schema|migration|seed|docker|git)\b/i,
  /\b(function|class|module|import|export|json|yaml|regex|query|endpoint|controller|service|repository)\b/i,
];

const PROJECT_STACK_TERMS = /\b(php|laravel|composer\.json|composer|artisan|eloquent|blade|controller|middleware|migration|seeder|model|routes?\/api\.php|routes?\/web\.php|Modules?)\b/i;

const OFF_TOPIC = [
  /\b(resep|masakan|nasi goreng|travel|hotel|tiket|cuaca|film|musik|game|relationship|pacar|politik)\b/i,
  /\b(financial advice|medical advice|diet|workout|horoscope|astrology)\b/i,
];

function countHits(patterns: RegExp[], text: string): number {
  return patterns.filter((re) => re.test(text)).length;
}

export function scopeOptionsFor(projectSlug: string): ScopeOption[] {
  const projects = listKnownProjects().filter(p => p.slug !== HERMES_META_SLUG);
  const options: ScopeOption[] = [
    { id: 'hermes_meta', label: 'Hermes Runtime' },
  ];
  for (const p of projects.slice(0, 5)) {
    options.push({ id: `project:${p.slug}`, label: `Project: ${p.label}` });
  }
  options.push({ id: 'general_tech', label: 'General Tech' });
  options.push({ id: 'off_topic', label: 'Out of topic' });
  return options;
}

const GENERAL_OVERRIDE_RE = /\b(di luar|diluar|outside|selain)\s+(smartpos|my-?monorepo|project|projek|proyek)\b/i;
const INDUSTRY_GENERAL_RE = /\b(secara umum|pada umumnya|umumnya|general(?:ly)?|best practice|praktik terbaik|teori|konsep umum|industri|standar industri)\b/i;
const DEFINITIONAL_RE = /^\s*(apa itu|apa sih|apa yang dimaksud|apa maksud|jelaskan(?:\s+konsep)?|definisi|pengertian|what is|what are|explain the concept|how does\b.*\bwork)\b/i;
// Pertanyaan tentang state internal Hermes/project (task aktif, progress, blocker, mission, dst).
// Jika tidak ada override eksplisit ke "general", anggap project-scoped — TASK_LEDGER/ACTIVE_STATE punya jawabannya.
const PROJECT_STATE_RE = /\b(task|tasks|tugas|kerjaan|pekerjaan|backlog|sprint|mission|misi|progress|status|aktif|active|blocked|blocker|hambatan|in[- ]progress|todo|to[- ]do|next action|prioritas|priority|done|verified|planned|approval queue|risk register)\b/i;
const PROJECT_STATE_VERB_RE = /\b(mapping|petakan|petakan|listing|list|daftar|tampilkan|show|cek|periksa|review|audit|kasih|berikan|jelaskan)\b/i;

function isDefinitionalQuestion(question: string): boolean {
  if (!DEFINITIONAL_RE.test(question.trim())) return false;
  // Definitional asks that explicitly reference the active project/runtime state stay project-scoped.
  if (/\b(saat ini|sekarang|current|di project|di proyek|di smartpos|di sistem ini|kita|punya kita|status)\b/i.test(question)) return false;
  return true;
}

export function classifyProjectDomain(question: string, projectSlug: string): DomainClassification {
  const profile = loadProjectProfiles()[projectSlug];
  const reasons: string[] = [];

  const generalOverride = GENERAL_OVERRIDE_RE.test(question) || INDUSTRY_GENERAL_RE.test(question);
  if (generalOverride) {
    reasons.push('User explicitly asked for general/out-of-project knowledge; not project authority.');
    return { projectSlug, mode: 'general_tech', confidence: 70, reasons };
  }

  if (isDefinitionalQuestion(question) && countHits(HERMES_META_STRONG, question) === 0) {
    reasons.push('Definitional/conceptual question ("apa itu ...") without active-project signal; answer as general knowledge, not project authority.');
    return { projectSlug, mode: 'general_tech', confidence: 65, reasons };
  }

  const metaStrong = countHits(HERMES_META_STRONG, question);
  const metaWeak = countHits(HERMES_META_WEAK, question);
  const projectHits = profile ? profile.keywords.filter((re) => re.test(question)).length : 0;
  const generalHits = countHits(GENERAL_TECH, question);
  const offTopicHits = countHits(OFF_TOPIC, question);

  if (metaStrong > 0) {
    reasons.push(`Matched Hermes-meta strong signals (${metaStrong}).`);
    if (projectHits >= 2 && metaStrong < projectHits) {
      reasons.push(`But strong project domain signals (${projectHits}) collide; needs scope choice.`);
      return { projectSlug, mode: 'ambiguous', confidence: 40, reasons, scopeOptions: scopeOptionsFor(projectSlug) };
    }
    return { projectSlug: HERMES_META_SLUG, mode: 'hermes_meta', confidence: Math.min(95, 65 + metaStrong * 12), reasons };
  }

  if (projectHits > 0 && metaWeak > 0 && projectHits === metaWeak) {
    reasons.push(`Both Hermes-meta (${metaWeak}) and project (${projectHits}) weak signals matched evenly; ambiguous.`);
    return { projectSlug, mode: 'ambiguous', confidence: 40, reasons, scopeOptions: scopeOptionsFor(projectSlug) };
  }

  if (projectHits > 0) {
    reasons.push(`Matched ${profile?.label ?? projectSlug} domain keywords (${projectHits}).`);
    return { projectSlug: projectSlug === HERMES_META_SLUG ? 'my-monorepo' : projectSlug, mode: 'project', confidence: Math.min(95, 60 + projectHits * 15), reasons };
  }

  if (projectSlug !== HERMES_META_SLUG && metaStrong === 0 && metaWeak === 0 && PROJECT_STACK_TERMS.test(question) && !generalOverride) {
    reasons.push(`Matched project stack/code signals for '${projectSlug}'.`);
    return { projectSlug, mode: 'project', confidence: 68, reasons };
  }

  if (metaWeak > 0 && generalHits === 0) {
    reasons.push(`Matched Hermes-meta weak signals (${metaWeak}) without project/general domain.`);
    return { projectSlug: HERMES_META_SLUG, mode: 'hermes_meta', confidence: Math.min(80, 55 + metaWeak * 10), reasons };
  }

  if (generalHits > 0 && offTopicHits === 0) {
    reasons.push(`Matched general software engineering keywords (${generalHits}), but not project-specific domain.`);
    return { projectSlug, mode: 'general_tech', confidence: Math.min(85, 55 + generalHits * 10), reasons };
  }

  if (offTopicHits > 0) reasons.push(`Matched off-topic keywords (${offTopicHits}).`);
  if (!profile) reasons.push(`No project profile exists for slug '${projectSlug}'.`);
  else reasons.push(`No ${profile.label} domain keywords matched.`);

  // Project-state intent (task/status/progress/blocker mapping) without off-topic words:
  // route to project so TASK_LEDGER/ACTIVE_STATE can answer, instead of falling to general/off-topic.
  if (offTopicHits === 0 && generalHits === 0 && PROJECT_STATE_RE.test(question) && PROJECT_STATE_VERB_RE.test(question)) {
    reasons.push('Project-state question (task/status/progress) without general/off-topic signal; routed to project lifecycle evidence.');
    return { projectSlug: projectSlug === HERMES_META_SLUG ? 'my-monorepo' : projectSlug, mode: 'project', confidence: 62, reasons };
  }

  return { projectSlug, mode: 'off_topic', confidence: offTopicHits > 0 ? 80 : 55, reasons };
}

function modeLabel(mode: DomainMode): string {
  switch (mode) {
    case 'hermes_meta': return 'HERMES_META';
    case 'project': return 'PROJECT';
    case 'general_tech': return 'GENERAL_TECH';
    case 'ambiguous': return 'AMBIGUOUS';
    default: return 'OFF_TOPIC';
  }
}

export function formatProjectScopeHeader(input: DomainClassification): string {
  return `Project    : ${input.projectSlug} | Scope: ${modeLabel(input.mode)} | ScopeConf: ${input.confidence}% | Runtime: ${runtimeLabel()} (${runtimeMode() === 'analysis_with_policy' ? 'policy-evaluated, PM gate' : 'read-only'})`;
}

export function formatScopeChoice(input: DomainClassification): string {
  const options = input.scopeOptions ?? scopeOptionsFor(input.projectSlug);
  return [
    'HERMES SCOPE CHOICE',
    '----------------------------',
    formatProjectScopeHeader(input),
    'Mode       : analysis_only_read_only',
    '',
    'Saya belum yakin konteksnya. Mau bahas scope apa?',
    ...options.map((option, index) => `${index + 1}. ${option.label}`),
    '',
    'Balas: scope 1/2/3/4',
    `Alasan: ${input.reasons.join(' ')}`,
  ].join('\n');
}

export function formatOffTopicRefusal(input: DomainClassification): string {
  return [
    'HERMES DOMAIN GUARD',
    '----------------------------',
    formatProjectScopeHeader(input),
    'Mode       : analysis_only_read_only',
    '',
    'Pertanyaan ini di luar domain project aktif dan bukan pertanyaan software engineering umum.',
    'Saya tidak akan menjawab sebagai authority project.',
    '',
    'Kalau ini project lain, set project slug dulu (POST /api/project) lalu ulangi pertanyaannya.',
    `Alasan: ${input.reasons.join(' ')}`,
  ].join('\n');
}
