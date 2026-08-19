import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';

function safeProjectSlug(projectSlug: string): string {
  return (projectSlug || '_nous').replace(/[^a-z0-9_-]/gi, '_');
}

export function projectRuntimeDir(nousRoot: string, projectSlug: string): string {
  return join(nousRoot, 'projects', safeProjectSlug(projectSlug), 'runtime');
}

function countFiles(dir: string, limit = 101): number {
  let count = 0;
  const stack = [dir];
  while (stack.length && count < limit) {
    const current = stack.pop()!;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'vendor' || entry.name === 'dist' || entry.name === 'build') continue;
      const path = join(current, entry.name);
      if (entry.isDirectory()) stack.push(path);
      else if (entry.isFile()) count += 1;
      if (count >= limit) break;
    }
  }
  return count;
}

// Resolution order on `.graphifyignore`:
//   1. <projectRoot>/.graphifyignore         (project override, highest)
//   2. profile.stack preset                   (explicit registry config)
//   3. detectStack() preset                   (fingerprint auto-detect)
//   4. config/graphify-presets/default        (last resort)
export type GraphifyStack =
  | 'laravel-livewire'
  | 'laravel-vue'
  | 'laravel'
  | 'nextjs-monorepo'
  | 'nextjs'
  | 'nodejs-generic'
  | 'default';

const KNOWN_STACKS: ReadonlySet<GraphifyStack> = new Set([
  'laravel-livewire', 'laravel-vue', 'laravel', 'nextjs-monorepo', 'nextjs', 'nodejs-generic', 'default',
]);

function safeReadJson(path: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export interface StackDetection {
  stack: GraphifyStack;
  confidence: 'high' | 'medium' | 'low';
  signals: string[];
}

export function detectStackDetailed(projectPath: string): StackDetection {
  if (!existsSync(projectPath)) {
    return { stack: 'default', confidence: 'low', signals: ['project path missing'] };
  }
  const has = (rel: string): boolean => existsSync(join(projectPath, rel));
  const hasAny = (...rels: string[]): boolean => rels.some(has);
  const signals: string[] = [];

  const isLaravel = has('artisan') && has('composer.json');
  if (isLaravel) {
    signals.push('artisan exists', 'composer.json exists');
    const composer = safeReadJson(join(projectPath, 'composer.json'));
    const deps = composer
      ? { ...((composer.require as Record<string, unknown>) || {}), ...((composer['require-dev'] as Record<string, unknown>) || {}) }
      : {};
    const depKeys = Object.keys(deps).map((k) => k.toLowerCase());
    if (depKeys.some((k) => k.startsWith('livewire/'))) {
      signals.push('composer dep livewire/* present');
      return { stack: 'laravel-livewire', confidence: 'high', signals };
    }
    if (depKeys.some((k) => k.startsWith('inertiajs/'))) {
      signals.push('composer dep inertiajs/* present');
      return { stack: 'laravel-vue', confidence: 'high', signals };
    }
    if (has('resources/js') && hasAny('vite.config.js', 'vite.config.ts')) {
      signals.push('resources/js + vite.config present (likely Inertia/Vue SPA)');
      return { stack: 'laravel-vue', confidence: 'medium', signals };
    }
    signals.push('no livewire/inertia disambiguator → plain Laravel');
    return { stack: 'laravel', confidence: 'medium', signals };
  }

  const pkg = safeReadJson(join(projectPath, 'package.json'));
  if (pkg) {
    signals.push('package.json exists');
    const deps = { ...((pkg.dependencies as Record<string, unknown>) || {}), ...((pkg.devDependencies as Record<string, unknown>) || {}) };
    const depKeys = Object.keys(deps).map((k) => k.toLowerCase());
    const monorepoSignals: string[] = [];
    if (has('turbo.json')) monorepoSignals.push('turbo.json');
    if (has('pnpm-workspace.yaml')) monorepoSignals.push('pnpm-workspace.yaml');
    if (has('nx.json')) monorepoSignals.push('nx.json');
    if (Array.isArray(pkg.workspaces) && pkg.workspaces.length > 0) monorepoSignals.push('package.json workspaces[]');
    const isMonorepo = monorepoSignals.length > 0;
    if (isMonorepo) signals.push('monorepo: ' + monorepoSignals.join(', '));
    const nextSignals: string[] = [];
    if (depKeys.includes('next')) nextSignals.push('dep next');
    if (hasAny('next.config.js', 'next.config.ts', 'next.config.mjs')) nextSignals.push('next.config.*');
    const hasNext = nextSignals.length > 0;
    if (hasNext) signals.push('next.js: ' + nextSignals.join(', '));
    if (hasNext && isMonorepo) return { stack: 'nextjs-monorepo', confidence: 'high', signals };
    if (hasNext) return { stack: 'nextjs', confidence: 'high', signals };
    signals.push('no next.js fingerprint → plain Node');
    return { stack: 'nodejs-generic', confidence: 'medium', signals };
  }

  signals.push('no manifest (composer.json / package.json) — fallback default');
  return { stack: 'default', confidence: 'low', signals };
}

export function detectStack(projectPath: string): GraphifyStack {
  return detectStackDetailed(projectPath).stack;
}

function presetPath(nousRoot: string, stack: GraphifyStack): string {
  return join(nousRoot, 'config', 'graphify-presets', `${stack}.gitignore`);
}

export interface GraphifyIgnoreResolution {
  source: 'project-file' | 'profile-stack' | 'auto-detect' | 'default';
  stack: GraphifyStack;
  presetUsed: string | null;
  projectIgnore: boolean;
}

export function resolveGraphifyIgnore(
  nousRoot: string,
  projectPath: string,
  profileStack?: string | null,
): GraphifyIgnoreResolution {
  const projectIgnore = existsSync(join(projectPath, '.graphifyignore'));
  if (projectIgnore) {
    return { source: 'project-file', stack: 'default', presetUsed: null, projectIgnore: true };
  }
  if (profileStack && KNOWN_STACKS.has(profileStack as GraphifyStack)) {
    const stack = profileStack as GraphifyStack;
    const path = presetPath(nousRoot, stack);
    if (existsSync(path)) return { source: 'profile-stack', stack, presetUsed: path, projectIgnore: false };
  }
  const detected = detectStack(projectPath);
  const detectedPath = presetPath(nousRoot, detected);
  if (existsSync(detectedPath)) return { source: 'auto-detect', stack: detected, presetUsed: detectedPath, projectIgnore: false };
  const fallback = presetPath(nousRoot, 'default');
  return { source: 'default', stack: 'default', presetUsed: existsSync(fallback) ? fallback : null, projectIgnore: false };
}

export function autoWriteGraphifyIgnore(
  nousRoot: string,
  projectPath: string,
  profileStack?: string | null,
  projectSlug = 'unknown',
): { written: boolean; path: string; resolution: GraphifyIgnoreResolution; reason?: string } {
  const target = join(projectRuntimeDir(nousRoot, projectSlug), 'graphify', 'ignore.generated');
  const resolution = resolveGraphifyIgnore(nousRoot, projectPath, profileStack);
  if (resolution.projectIgnore) return { written: false, path: join(projectPath, '.graphifyignore'), resolution, reason: 'project_file_exists_read_only' };
  if (!resolution.presetUsed) return { written: false, path: target, resolution, reason: 'no_preset_available' };
  try {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(resolution.presetUsed, 'utf8'), 'utf8');
    return { written: true, path: target, resolution };
  } catch (err) {
    return { written: false, path: target, resolution, reason: err instanceof Error ? err.message : String(err) };
  }
}

export function requireGraphifyIgnore(
  projectPath: string,
  opts?: { nousRoot?: string; projectSlug?: string; profileStack?: string | null; autoWrite?: boolean },
): { graphifyIgnore: boolean; estimatedFiles: number; warning?: string; resolution?: GraphifyIgnoreResolution; autoWritten?: boolean; ignorePath?: string } {
  let graphifyIgnore = existsSync(join(projectPath, '.graphifyignore'));
  const estimatedFiles = countFiles(projectPath);
  let resolution: GraphifyIgnoreResolution | undefined;
  let autoWritten = false;
  if (!graphifyIgnore && opts?.nousRoot) {
    resolution = resolveGraphifyIgnore(opts.nousRoot, projectPath, opts.profileStack);
    if (opts.autoWrite && resolution.presetUsed) {
      const result = autoWriteGraphifyIgnore(opts.nousRoot, projectPath, opts.profileStack, opts.projectSlug);
      autoWritten = result.written;
      if (result.written) graphifyIgnore = true;
    }
  }
  if (!graphifyIgnore && estimatedFiles > 100) {
    throw new Error('Graphify ignore profile required before scanning projects with more than 100 files. Use autoWriteGraphifyIgnore=true to generate projects/<slug>/runtime/graphify/ignore.generated or add a project-owned .graphifyignore manually.');
  }
  return {
    graphifyIgnore,
    estimatedFiles,
    warning: graphifyIgnore ? undefined : '.graphifyignore not found; scan allowed because project is small',
    resolution,
    autoWritten,
    ignorePath: resolution?.projectIgnore ? join(projectPath, '.graphifyignore') : (opts?.nousRoot && opts?.projectSlug ? join(projectRuntimeDir(opts.nousRoot, opts.projectSlug), 'graphify', 'ignore.generated') : undefined),
  };
}

export function writeStagingGraphifyIgnore(
  nousRoot: string,
  sourcePath: string,
  stagingPath: string,
  projectSlug: string,
  profileStack?: string | null,
  extra: string[] = [],
): GraphifyIgnoreResolution & { path: string; extraIgnoreApplied: number } {
  const resolution = resolveGraphifyIgnore(nousRoot, sourcePath, profileStack);
  const parts: string[] = [];
  if (resolution.projectIgnore) parts.push(readFileSync(join(sourcePath, '.graphifyignore'), 'utf8'));
  else if (resolution.presetUsed) parts.push(readFileSync(resolution.presetUsed, 'utf8'));
  const cleanExtra = Array.from(new Set(extra.map((p) => p.trim()).filter(Boolean)));
  if (cleanExtra.length) parts.push(['# >>> nous:extraIgnore >>>', ...cleanExtra, '# <<< nous:extraIgnore <<<'].join('\n'));
  const content = parts.filter(Boolean).join('\n').trim() + '\n';
  const stagingIgnore = join(stagingPath, '.graphifyignore');
  if (content.trim()) {
    writeFileSync(stagingIgnore, content, 'utf8');
    const generated = join(projectRuntimeDir(nousRoot, projectSlug), 'graphify', 'ignore.generated');
    mkdirSync(dirname(generated), { recursive: true });
    writeFileSync(generated, content, 'utf8');
  }
  return { ...resolution, path: stagingIgnore, extraIgnoreApplied: cleanExtra.length };
}
