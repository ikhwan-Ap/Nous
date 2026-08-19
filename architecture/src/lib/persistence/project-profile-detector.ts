/**
 * project-profile-detector.ts — Task #309 bounded polyglot project profile detector.
 *
 * Reads ONLY known bounded manifest/config files with per-file byte cap and
 * total file-count/byte cap. Static signatures + conservative text/regex parsing.
 * Malformed/oversized files fail boundedly (become markers/reasons). No LLM,
 * no broad scan, no heuristic code-content analysis.
 *
 * Output feeds the runtime profile and capsule contract. Deterministric:
 * same source root + same manifests = same digest.
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const DETECTOR_VERSION = '1.0.0' as const;

/** Per-file byte cap. Exceeded files become markers with source='truncated'. */
export const PER_FILE_BYTE_CAP = 64 * 1024; // 64 KiB
/** Total file-count cap. Exceeded → bounded error, return what we have + markers. */
export const TOTAL_FILE_COUNT_CAP = 64;
/** Total byte cap across all read files. */
export const TOTAL_BYTE_CAP = 512 * 1024; // 512 KiB

export type DetectorCaps = {
  perFileByteCap: number;
  totalFileCountCap: number;
  totalByteCap: number;
};

export const DEFAULT_DETECTOR_CAPS: DetectorCaps = {
  perFileByteCap: PER_FILE_BYTE_CAP,
  totalFileCountCap: TOTAL_FILE_COUNT_CAP,
  totalByteCap: TOTAL_BYTE_CAP,
};

export type ProjectProfileResult = {
  detectorVersion: string;
  languages: string[];
  frameworks: string[];
  markers: string[];
  excludes: Array<{ pattern: string; rationale: string }>;
  profileDigest: string;
  truncated: boolean;
  truncatedReasons: string[];
};

// -------------------------------------------------------------------------
// Known manifest files — the ONLY files the detector reads.
// Each entry: [fileName, parser]. Parser receives (fullPath).
// -----------------------------------------------------------------

type ManifestEntry = {
  name: string;
  signal: (content: string | null, filePath: string) => { langs: string[]; fws: string[]; markers: string[] };
};

function textSignalFromFile(root: string, relPath: string, caps: DetectorCaps, budget: { bytesRead: number; filesRead: number; truncated: boolean; reasons: string[] }): string | null {
  const abs = join(root, relPath);
  if (!existsSync(abs)) return null;
  if (budget.filesRead >= caps.totalFileCountCap) {
    budget.truncated = true;
    budget.reasons.push(`file_count_cap_reached:${relPath}`);
    return null;
  }
  try {
    const lst = lstatSync(abs);
    if (!lst.isFile() || lst.isSymbolicLink()) return null; // ponytail: symlink escape guard
    const containment = ensureRealpathContainment(abs, root);
    if (!containment.ok) return null;
    // Use statSync for size (lstat gives symlink size)
    const st = statSync(abs);
    budget.filesRead += 1;
    if (st.size > caps.perFileByteCap) {
      budget.truncated = true;
      budget.reasons.push(`file_too_large:${relPath}:${st.size}`);
      return `[TRUNCATED]`; // non-null marker string
    }
    if (budget.bytesRead + st.size > caps.totalByteCap) {
      budget.truncated = true;
      budget.reasons.push(`total_byte_cap_reached:${relPath}`);
      return null;
    }
    budget.bytesRead += st.size;
    return readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
}

function hasDep(content: string | null, dep: string): boolean {
  if (!content) return false;
  try {
    const pkg = JSON.parse(content) as Record<string, unknown>;
    const deps = { ...(pkg.dependencies as Record<string, unknown> ?? {}), ...(pkg.devDependencies as Record<string, unknown> ?? {}) };
    return Object.keys(deps).some(k => k.toLowerCase() === dep.toLowerCase());
  } catch {
    return content.includes(`"${dep}"`) || content.includes(`'${dep}'`);
  }
}

function hasComposerDep(content: string | null, dep: string): boolean {
  if (!content) return false;
  try {
    const json = JSON.parse(content) as Record<string, unknown>;
    const req = { ...(json.require as Record<string, unknown> ?? {}), ...(json['require-dev'] as Record<string, unknown> ?? {}) };
    return Object.keys(req).some(k => k.toLowerCase() === dep.toLowerCase() || k.toLowerCase().startsWith(dep.toLowerCase() + '/'));
  } catch {
    return content.includes(`"${dep}"`) || content.includes(`'${dep}'`);
  }
}

// -------------------------------------------------------------------------
// Signal signatures — static, no LLM, bounded manifests only.
// -------------------------------------------------------------------------

function signalPython(content: string | null, markerCount: number): { langs: string[]; fws: string[]; markers: string[] } {
  const langs: string[] = [];
  const fws: string[] = [];
  const markers: string[] = [];
  if (content !== null) {
    langs.push('python');
    if (markerCount > 0) markers.push('python');
  }
  return { langs, fws, markers };
}

function signalJS(content: string | null): { langs: string[]; fws: string[]; markers: string[] } {
  if (!content) return { langs: [], fws: [], markers: [] };
  return { langs: ['javascript'], fws: [], markers: ['package.json'] };
}

function signalTS(root: string): { langs: string[]; fws: string[]; markers: string[] } {
  // Check for tsconfig*.json files
  try {
    const entries = readdirSync(root);
    for (const e of entries) {
      if (e === 'tsconfig.json' || e.startsWith('tsconfig')) {
        return { langs: ['typescript'], fws: [], markers: ['tsconfig'] };
      }
    }
  } catch { /* ignore */ }
  return { langs: [], fws: [], markers: [] };
}

function signalReact(content: string | null): { langs: string[]; fws: string[]; markers: string[] } {
  if (hasDep(content, 'react')) return { langs: [], fws: ['react'], markers: [] };
  return { langs: [], fws: [], markers: [] };
}

function signalNext(root: string, content: string | null): { langs: string[]; fws: string[]; markers: string[] } {
  const markers: string[] = [];
  const fws: string[] = [];
  if (hasDep(content, 'next')) { fws.push('next'); markers.push('next'); }
  const nextConfigs = ['next.config.js', 'next.config.ts', 'next.config.mjs', 'next.config.cjs'];
  for (const nc of nextConfigs) {
    if (existsSync(join(root, nc))) {
      if (!fws.includes('next')) fws.push('next');
      markers.push(nc);
      break;
    }
  }
  return { langs: [], fws, markers };
}

function signalVue(content: string | null): { langs: string[]; fws: string[]; markers: string[] } {
  const fws: string[] = [];
  const markers: string[] = [];
  if (hasDep(content, 'vue')) { fws.push('vue'); markers.push('vue-dep'); }
  if (hasDep(content, '@vitejs/plugin-vue')) { if (!fws.includes('vue')) fws.push('vue'); markers.push('vite-vue-plugin'); }
  return { langs: [], fws, markers };
}

function signalSvelte(root: string, content: string | null): { langs: string[]; fws: string[]; markers: string[] } {
  const fws: string[] = [];
  const markers: string[] = [];
  if (hasDep(content, 'svelte')) { fws.push('svelte'); markers.push('svelte-dep'); }
  const svelteConfigs = ['svelte.config.js', 'svelte.config.mjs', 'svelte.config.ts'];
  for (const sc of svelteConfigs) {
    if (existsSync(join(root, sc))) {
      if (!fws.includes('svelte')) fws.push('svelte');
      markers.push(sc);
      break;
    }
  }
  return { langs: [], fws, markers };
}

function signalRust(content: string | null): { langs: string[]; fws: string[]; markers: string[] } {
  if (content !== null) return { langs: ['rust'], fws: [], markers: ['Cargo.toml'] };
  return { langs: [], fws: [], markers: [] };
}

function signalPHP(content: string | null): { langs: string[]; fws: string[]; markers: string[] } {
  if (!content) return { langs: [], fws: [], markers: [] };
  return { langs: ['php'], fws: [], markers: ['composer.json'] };
}

function signalLaravel(root: string, content: string | null): { langs: string[]; fws: string[]; markers: string[] } {
  const fws: string[] = [];
  const markers: string[] = [];
  const hasArtisan = existsSync(join(root, 'artisan'));
  const hasComposer = content !== null; // composer.json was already read
  if (hasArtisan && hasComposer) {
    fws.push('laravel');
    markers.push('artisan', 'composer-marker');
  }
  // Check if composer depends on laravel/framework
  if (hasComposerDep(content, 'laravel/framework') && !fws.includes('laravel')) {
    fws.push('laravel');
    markers.push('laravel-dep');
  }
  return { langs: [], fws, markers };
}

function signalExpress(content: string | null): { langs: string[]; fws: string[]; markers: string[] } {
  if (hasDep(content, 'express')) return { langs: [], fws: ['express'], markers: [] };
  return { langs: [], fws: [], markers: [] };
}

function signalMonorepo(root: string, content: string | null): { langs: string[]; fws: string[]; markers: string[] } {
  const marks: string[] = [];
  try {
    const pkg = content ? JSON.parse(content) as Record<string, unknown> : null;
    if (Array.isArray(pkg?.workspaces) && pkg.workspaces.length > 0) marks.push('package-workspaces');
  } catch { /* ignore */ }
  if (existsSync(join(root, 'pnpm-workspace.yaml'))) marks.push('pnpm-workspace.yaml');
  const turboLike = existsSync(join(root, 'turbo.json')) || hasDep(content, 'turbo');
  if (turboLike) marks.push('turbo');
  const nxLike = existsSync(join(root, 'nx.json')) || hasDep(content, 'nx');
  if (nxLike) marks.push('nx');
  return marks.length > 0
    ? { langs: [], fws: [], markers: ['monorepo', ...marks] }
    : { langs: [], fws: [], markers: [] };
}

function signalReactVite(root: string, content: string | null): { langs: string[]; fws: string[]; markers: string[] } {
  const fws: string[] = [];
  const markers: string[] = [];
  const hasReactDep = hasDep(content, 'react');
  const hasViteConfig = existsSync(join(root, 'vite.config.js')) || existsSync(join(root, 'vite.config.ts'));
  const hasVitePlugin = hasDep(content, '@vitejs/plugin-react');
  if (hasReactDep && (hasViteConfig || hasVitePlugin)) {
    if (!fws.includes('react')) fws.push('react');
    markers.push('react-vite');
  }
  return { langs: [], fws, markers };
}

function signalNuxt(root: string, content: string | null): { langs: string[]; fws: string[]; markers: string[] } {
  const nuxtConfigs = ['nuxt.config.js', 'nuxt.config.ts', 'nuxt.config.mjs'];
  for (const nc of nuxtConfigs) {
    if (existsSync(join(root, nc))) {
      return { langs: [], fws: ['nuxt'], markers: ['nuxt.config'] };
    }
  }
  // Vue dep without explicit Nuxt config = Nuxt possible but not certain → Vue already covered
  return { langs: [], fws: [], markers: [] };
}

function signalSetupPy(content: string | null): { langs: string[]; fws: string[]; markers: string[] } {
  if (content !== null) return { langs: ['python'], fws: [], markers: ['setup.py'] };
  return { langs: [], fws: [], markers: [] };
}

function signalPipfile(content: string | null): { langs: string[]; fws: string[]; markers: string[] } {
  if (content !== null) return { langs: ['python'], fws: [], markers: ['Pipfile'] };
  return { langs: [], fws: [], markers: [] };
}

function signalCodeIgniter(root: string, content: string | null): { langs: string[]; fws: string[]; markers: string[] } {
  const hasSpark = existsSync(join(root, 'spark'));
  const hasAppConfig = existsSync(join(root, 'app', 'Config'));
  const hasComposer = content !== null;
  if (hasSpark && hasAppConfig && hasComposer) {
    return { langs: [], fws: ['codeigniter'], markers: ['spark', 'app/Config'] };
  }
  return { langs: [], fws: [], markers: [] };
}

// -------------------------------------------------------------------------
// Universal excludes — patterns + rationale. Never excludes manifests or source.
// -------------------------------------------------------------------------

/**
 * One normalized baseline exclusion policy — the single source of truth
 * for every exclusion decision across detector, Graphify, and scheduler.
 * Patterns are directory/file names (exact match on entry name), not globs.
 * Additive .graphifyignore / stack presets never replace the baseline.
 */
export function normalizeExcludes(): Array<{ pattern: string; rationale: string }> {
  return [
    // VCS / worktrees
    { pattern: '.git', rationale: 'VCS directory' },
    { pattern: '.svn', rationale: 'VCS directory' },
    { pattern: '.hg', rationale: 'VCS directory' },
    // Package managers
    { pattern: 'node_modules', rationale: 'npm/yarn/pnpm packages' },
    { pattern: 'vendor', rationale: 'composer packages' },
    // Python
    { pattern: '__pycache__', rationale: 'Python byte cache' },
    { pattern: '.venv', rationale: 'Python virtualenv' },
    { pattern: 'venv', rationale: 'Python virtualenv' },
    { pattern: '.eggs', rationale: 'Python egg artifacts' },
    { pattern: '*.egg-info', rationale: 'Python egg info' },
    // Build / dist
    { pattern: 'target', rationale: 'Rust/Java build output' },
    { pattern: 'build', rationale: 'Build output' },
    { pattern: 'dist', rationale: 'Distribution output' },
    { pattern: 'out', rationale: 'Build output' },
    { pattern: '.output', rationale: 'Build output' },
    // Coverage / test artifacts
    { pattern: 'coverage', rationale: 'Code coverage reports' },
    { pattern: '.nyc_output', rationale: 'NYC coverage temp' },
    // Framework caches
    { pattern: '.next', rationale: 'Next.js build cache' },
    { pattern: '.nuxt', rationale: 'Nuxt build cache' },
    { pattern: '.svelte-kit', rationale: 'SvelteKit build output' },
    { pattern: '.vite', rationale: 'Vite cache' },
    { pattern: '.turbo', rationale: 'Turbo repo cache' },
    // IDE / editor
    { pattern: '.idea', rationale: 'JetBrains IDE' },
    { pattern: '.vscode', rationale: 'VS Code settings' },
    { pattern: '*.swp', rationale: 'Vim swap' },
    { pattern: '*.swo', rationale: 'Vim swap' },
    // Temp / logs
    { pattern: 'tmp', rationale: 'Temporary files' },
    { pattern: 'temp', rationale: 'Temporary files' },
    { pattern: 'logs', rationale: 'Log files' },
    { pattern: '*.log', rationale: 'Log files' },
    // Runtime / evidence / generated caches (project-level)
    { pattern: 'runtime', rationale: 'Runtime artifacts' },
    { pattern: '.graphify', rationale: 'Graphify output' },
    { pattern: 'graphify-out', rationale: 'Graphify output' },
    { pattern: 'graphify-notes', rationale: 'Generated notes' },
  ];
}

/**
 * Baseline exclusion set (entry-name exact match) for snapshot/copy/scheduler.
 * Same normalized policy as normalizeExcludes, zero-copy fast lookup.
 * .graphifyignore and stack presets are additive, never replace.
 */
export function baselineExcludeSet(): Set<string> {
  return new Set(normalizeExcludes().map(e => e.pattern));
}

// -------------------------------------------------------------------------
// Digest computed over detectorVersion + labels + markers + excludes, not root.
// -------------------------------------------------------------------------

export function computeProfileDigest(profile: {
  detectorVersion: string;
  languages: string[];
  frameworks: string[];
  markers: string[];
  excludes: Array<{ pattern: string; rationale: string }>;
  truncated?: boolean;
  truncatedReasons?: string[];
}): string {
  const sortedLangs = [...profile.languages].sort();
  const sortedFws = [...profile.frameworks].sort();
  const sortedMarkers = [...profile.markers].sort();
  const sortedExcludes = [...profile.excludes]
    .map(e => ({ pattern: e.pattern, rationale: e.rationale }))
    .sort((a, b) => a.pattern.localeCompare(b.pattern));
  const sortedReasons = [...(profile.truncatedReasons ?? [])].sort();

  const payload = JSON.stringify({
    dv: profile.detectorVersion,
    l: sortedLangs,
    f: sortedFws,
    m: sortedMarkers,
    ex: sortedExcludes,
    t: profile.truncated === true,
    tr: sortedReasons,
  });
  return createHash('sha256').update(payload).digest('hex');
}

export function isProfileDigestChanged(old: string | undefined, current: string): boolean {
  if (!old) return true;
  return old !== current;
}

// -------------------------------------------------------------------------
// Realpath containment validator — rejects symlink escape and traversal.
// -------------------------------------------------------------------------

/**
 * Shared realpath containment primitive. Resolves both entry and root via
 * realpathSync, then verifies the resolved entry stays inside the resolved
 * root. Any error (missing entry, permission, ELOOP) fails closed.
 *
 * Accepts absolute entry paths (internal lookups produce join(root, rel))
 * as well as relative paths (user-supplied capsule amendments).
 */
export function ensureRealpathContainment(entry: string, root: string): { ok: true } | { ok: false; error: string } {
  // Reject relative traversal in both forms
  if (entry.includes('..')) return { ok: false, error: 'path_contains_traversal' };
  try {
    const realEntry = realpathSync(entry);
    const realRoot = realpathSync(root);
    const rel = relative(realRoot, realEntry);
    if (rel === '' || rel === '.') return { ok: true };
    // A relative path starting with .. means outside the root
    if (rel.startsWith(`..${sep}`) || rel === '..') return { ok: false, error: 'path_outside_root' };
    // Absolute result means disjoint volumes (Windows)
    if (isAbsolute(rel)) return { ok: false, error: 'path_outside_root' };
    return { ok: true };
  } catch {
    return { ok: false, error: 'realpath_resolution_failed' };
  }
}

/** Legacy alias preserved for existing callers. */
export const validateRealPathContainment = ensureRealpathContainment;

// -------------------------------------------------------------------------
// Main detector
// -------------------------------------------------------------------------

export function detectProjectProfile(root: string, caps: Partial<DetectorCaps> = {}): ProjectProfileResult {
  const c: DetectorCaps = { ...DEFAULT_DETECTOR_CAPS, ...caps };
  const budget = { bytesRead: 0, filesRead: 0, truncated: false, reasons: [] as string[] };
  const languages = new Set<string>();
  const frameworks = new Set<string>();
  const markers = new Set<string>();

  const resolvedRoot = resolve(root);
  if (!existsSync(resolvedRoot)) {
    const excludes = normalizeExcludes();
    return {
      detectorVersion: DETECTOR_VERSION,
      languages: [],
      frameworks: [],
      markers: [],
      excludes,
      profileDigest: computeProfileDigest({
        detectorVersion: DETECTOR_VERSION,
        languages: [],
        frameworks: [],
        markers: [],
        excludes,
        truncated: true,
        truncatedReasons: ['root_not_found'],
      }),
      truncated: true,
      truncatedReasons: ['root_not_found'],
    };
  }

  const read = (relPath: string): string | null =>
    textSignalFromFile(resolvedRoot, relPath, c, budget);

  // Ordered manifest reads — each reads a known bounded file, never broad scan.
  const signals: Array<{ name: string; result: { langs: string[]; fws: string[]; markers: string[] } }> = [];

  // Python ecosystem
  const pyprojectContent = read('pyproject.toml');
  signals.push({ name: 'pyproject.toml', result: signalPython(pyprojectContent, 1) });
  const reqContent = read('requirements.txt');
  signals.push({ name: 'requirements.txt', result: signalPython(reqContent, 1) });
  const setupPyContent = read('setup.py');
  signals.push({ name: 'setup.py', result: signalSetupPy(setupPyContent) });
  const pipfileContent = read('Pipfile');
  signals.push({ name: 'Pipfile', result: signalPipfile(pipfileContent) });

  // Node ecosystem — package.json is the key file for most signals
  const pkgContent = read('package.json');
  signals.push({ name: 'package.json', result: signalJS(pkgContent) });

  // Configs / frameworks (depends on package.json content being read)
  signals.push({ name: 'tsconfig.json', result: signalTS(resolvedRoot) });
  signals.push({ name: 'react', result: signalReact(pkgContent) });
  signals.push({ name: 'next', result: signalNext(resolvedRoot, pkgContent) });
  signals.push({ name: 'vue', result: signalVue(pkgContent) });
  signals.push({ name: 'svelte', result: signalSvelte(resolvedRoot, pkgContent) });
  signals.push({ name: 'react-vite', result: signalReactVite(resolvedRoot, pkgContent) });
  signals.push({ name: 'nuxt', result: signalNuxt(resolvedRoot, pkgContent) });
  signals.push({ name: 'express', result: signalExpress(pkgContent) });
  signals.push({ name: 'monorepo', result: signalMonorepo(resolvedRoot, pkgContent) });

  // PHP ecosystem
  const composerContent = read('composer.json');
  signals.push({ name: 'composer.json', result: signalPHP(composerContent) });
  signals.push({ name: 'laravel', result: signalLaravel(resolvedRoot, composerContent) });
  signals.push({ name: 'codeigniter', result: signalCodeIgniter(resolvedRoot, composerContent) });

  // Rust ecosystem
  const cargoContent = read('Cargo.toml');
  signals.push({ name: 'Cargo.toml', result: signalRust(cargoContent) });

  // Also check Cargo.lock as additional Rust marker
  if (existsSync(join(resolvedRoot, 'Cargo.lock'))) {
    markers.add('Cargo.lock');
  }

  // Aggregate
  for (const s of signals) {
    for (const lang of s.result.langs) languages.add(lang);
    for (const fw of s.result.fws) frameworks.add(fw);
    for (const mark of s.result.markers) markers.add(mark);
  }

  // Also add truncated markers from budget
  if (budget.truncated) {
    for (const r of budget.reasons) {
      if (r.startsWith('file_too_large:') || r.startsWith('file_count_cap_reached:')) {
        markers.add(r.split(':')[0]);
      }
    }
  }

  const excludes = normalizeExcludes();

  const sortedLangs = [...languages].sort();
  const sortedFws = [...frameworks].sort();
  const sortedMarkers = [...markers].sort();

  const profileDigest = computeProfileDigest({
    detectorVersion: DETECTOR_VERSION,
    languages: sortedLangs,
    frameworks: sortedFws,
    markers: sortedMarkers,
    excludes,
    truncated: budget.truncated,
    truncatedReasons: [...budget.reasons].sort(),
  });

  return {
    detectorVersion: DETECTOR_VERSION,
    languages: sortedLangs,
    frameworks: sortedFws,
    markers: sortedMarkers,
    excludes,
    profileDigest,
    truncated: budget.truncated,
    truncatedReasons: budget.reasons,
  };
}
