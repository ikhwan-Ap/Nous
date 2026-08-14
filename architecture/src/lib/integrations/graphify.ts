import { execFile } from 'child_process';
import { promisify } from 'util';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs';
import { dirname, isAbsolute, join, relative, resolve } from 'path';
import { projectRoot } from '../core/domain.js';

const execFileAsync = promisify(execFile);

export interface GraphifyStatus {
  available: boolean;
  version: string | null;
  installHint?: string;
  nodes?: number;
  edges?: number;
  communities?: number;
  treeHtml?: boolean;
  error?: string;
  // Freshness (Tier 2.7): derived from graph.json mtime. Nx uses a 7-day staleness window.
  freshness?: 'fresh' | 'stale' | 'missing';
  builtAt?: string | null;     // ISO timestamp of graph.json mtime
  ageHours?: number | null;    // hours since last build
  lifecycleStale?: boolean;    // native branch.json stale flag, if present
  lifecycleReason?: string | null;
}

const FRESHNESS_STALE_HOURS = 24 * 7; // 7 days (Nx precedent)

function readGraphifyFreshness(outDir: string): {
  freshness: 'fresh' | 'stale' | 'missing';
  builtAt: string | null;
  ageHours: number | null;
  lifecycleStale?: boolean;
  lifecycleReason?: string | null;
} {
  const graphPath = join(outDir, 'graph.json');
  if (!existsSync(graphPath)) {
    return { freshness: 'missing', builtAt: null, ageHours: null };
  }
  let builtAt: string | null = null;
  let ageHours: number | null = null;
  try {
    const mtime = statSync(graphPath).mtime;
    builtAt = mtime.toISOString();
    ageHours = Math.max(0, (Date.now() - mtime.getTime()) / 3_600_000);
  } catch {
    // ignore stat failure; treat as missing freshness info
  }
  // Native lifecycle signal (0.15.x): .graphify/branch.json carries a stale flag.
  let lifecycleStale: boolean | undefined;
  let lifecycleReason: string | null | undefined;
  const branchPath = join(outDir, 'branch.json');
  if (existsSync(branchPath)) {
    try {
      const b = JSON.parse(readFileSync(branchPath, 'utf8')) as { stale?: boolean; staleReason?: string | null };
      lifecycleStale = b.stale === true;
      lifecycleReason = b.staleReason ?? null;
    } catch {
      // ignore parse failure
    }
  }
  // Stale if either the build is old OR Graphify's own lifecycle flag says so.
  const ageStale = ageHours !== null && ageHours > FRESHNESS_STALE_HOURS;
  const freshness: 'fresh' | 'stale' = ageStale || lifecycleStale === true ? 'stale' : 'fresh';
  return { freshness, builtAt, ageHours, lifecycleStale, lifecycleReason };
}

export interface GraphifyQueryResult {
  question: string;
  answer: string;
  nodes: string[];
  graphPath: string;
}

function graphifyBin(): string {
  if (process.env.GRAPHIFY_BIN) return process.env.GRAPHIFY_BIN;
  // Prefer the pinned local @sentropic/graphify (0.15.x) shipped as a Hermes devDependency.
  // Falls back to the legacy global 0.8.37 binary only if the local one is missing.
  const hermesRoot = process.env.HERMES_ROOT || process.cwd();
  const localBinName = process.platform === 'win32' ? 'graphify.cmd' : 'graphify';
  const localBin = join(hermesRoot, 'node_modules', '.bin', localBinName);
  if (existsSync(localBin)) return localBin;
  return join(process.env.USERPROFILE || process.env.HOME || '.', '.local', 'bin', 'graphify.exe');
}

// Resolve the Graphify CLI entry. The 0.15.x npm package ships an ESM entry at
// node_modules/@sentropic/graphify/dist/cli.js. Invoking that JS directly with the
// current node binary avoids the Windows `.cmd` shim, which fails execFile with
// `spawn EINVAL` (execFile does not use a shell). Returns { cmd, baseArgs }.
function graphifyInvocation(): { cmd: string; baseArgs: string[] } {
  if (process.env.GRAPHIFY_BIN) return { cmd: process.env.GRAPHIFY_BIN, baseArgs: [] };
  const hermesRoot = process.env.HERMES_ROOT || process.cwd();
  const cliJs = join(hermesRoot, 'node_modules', '@sentropic', 'graphify', 'dist', 'cli.js');
  if (existsSync(cliJs)) return { cmd: process.execPath, baseArgs: [cliJs] };
  // Legacy global 0.8.37 binary (native exe, spawns fine).
  return { cmd: graphifyBin(), baseArgs: [] };
}

// Whether any Graphify CLI is resolvable (local JS entry or legacy exe).
function graphifyAvailable(): boolean {
  const { cmd } = graphifyInvocation();
  return existsSync(cmd);
}

// Thin wrapper over execFileAsync that prepends the resolved CLI invocation.
// Forces string encoding so callers get .stdout / .stderr as string.
async function runGraphify(
  args: string[],
  opts: { timeout?: number; cwd?: string; maxBuffer?: number } = {},
): Promise<{ stdout: string; stderr: string }> {
  const { cmd, baseArgs } = graphifyInvocation();
  const result = await execFileAsync(cmd, [...baseArgs, ...args], {
    encoding: 'utf8',
    ...opts,
  });
  return { stdout: String(result.stdout), stderr: String(result.stderr) };
}

function safeProjectSlug(projectSlug: string): string {
  return (projectSlug || '_hermes').replace(/[^a-z0-9_-]/gi, '_');
}

export function projectRuntimeDir(hermesRoot: string, projectSlug: string): string {
  return join(hermesRoot, 'projects', safeProjectSlug(projectSlug), 'runtime');
}

export function resolveRegisteredProjectRoot(projectSlug: string): string | null {
  return projectRoot(projectSlug);
}

function legacyGraphifyOutDir(hermesRoot: string, projectSlug: string): string {
  return join(hermesRoot, 'projects', safeProjectSlug(projectSlug), 'graphify-out');
}

function legacyHermesGraphifyDir(hermesRoot: string, projectSlug: string): string {
  return join(hermesRoot, 'projects', safeProjectSlug(projectSlug), '.graphify');
}

export function graphifyOutputDir(hermesRoot: string, projectSlug: string): string {
  const root = projectRoot(projectSlug);
  const canonical = join(projectRuntimeDir(hermesRoot, projectSlug), 'graphify');
  const legacyTargetGraphify = root ? join(root, '.graphify') : '';
  const legacyTargetOut = root ? join(root, 'graphify-out') : '';
  const candidates = [canonical, legacyHermesGraphifyDir(hermesRoot, projectSlug), legacyGraphifyOutDir(hermesRoot, projectSlug), legacyTargetGraphify, legacyTargetOut].filter(Boolean) as string[];
  for (const c of candidates) {
    if (existsSync(join(c, 'graph.json')) || existsSync(join(c, 'GRAPH_TREE.html')) || existsSync(join(c, 'GRAPH_REPORT.md'))) return c;
  }
  return canonical;
}

function graphifyOutPath(hermesRoot: string, projectSlug: string): string {
  return join(graphifyOutputDir(hermesRoot, projectSlug), 'graph.json');
}

function isInsideRoot(target: string, root: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function resolveWorkspacePath(hermesRoot: string, inputPath: string): string {
  const workspaceRoot = resolve(hermesRoot, '..');
  const target = isAbsolute(inputPath) ? resolve(inputPath) : resolve(workspaceRoot, inputPath);
  if (!existsSync(target) || !statSync(target).isDirectory()) throw new Error('path must be an existing directory');
  const hermes = resolve(hermesRoot);
  if (isInsideRoot(target, hermes)) throw new Error('refusing to import Hermes internal path as external project');
  return target;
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

// Tier 2: stack auto-detect from fingerprint files. No manual `stack` per project required.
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
  signals: string[]; // human-readable reasons (e.g. "artisan exists", "composer.json has livewire/livewire")
}

// Tier 2.1 (refined): fingerprint-driven stack detection with reason trail.
// Cascade matches Linguist: filename existence > manifest content > heuristic.
// Confidence:
//   high   = primary fingerprint + content disambiguator both matched
//   medium = primary fingerprint matched, no content match (variant unclear)
//   low    = no primary fingerprint, fell through to default
export function detectStackDetailed(projectPath: string): StackDetection {
  if (!existsSync(projectPath)) {
    return { stack: 'default', confidence: 'low', signals: ['project path missing'] };
  }
  const has = (rel: string): boolean => existsSync(join(projectPath, rel));
  const hasAny = (...rels: string[]): boolean => rels.some(has);
  const signals: string[] = [];

  // ---- Laravel family ----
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

  // ---- Node family ----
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

// Backwards-compatible adapter: existing callers expect a plain GraphifyStack string.
export function detectStack(projectPath: string): GraphifyStack {
  return detectStackDetailed(projectPath).stack;
}

function presetPath(hermesRoot: string, stack: GraphifyStack): string {
  return join(hermesRoot, 'config', 'graphify-presets', `${stack}.gitignore`);
}

export interface GraphifyIgnoreResolution {
  source: 'project-file' | 'profile-stack' | 'auto-detect' | 'default';
  stack: GraphifyStack;
  presetUsed: string | null;
  projectIgnore: boolean;
}

export function resolveGraphifyIgnore(
  hermesRoot: string,
  projectPath: string,
  profileStack?: string | null,
): GraphifyIgnoreResolution {
  const projectIgnore = existsSync(join(projectPath, '.graphifyignore'));
  if (projectIgnore) {
    return { source: 'project-file', stack: 'default', presetUsed: null, projectIgnore: true };
  }
  if (profileStack && KNOWN_STACKS.has(profileStack as GraphifyStack)) {
    const stack = profileStack as GraphifyStack;
    const path = presetPath(hermesRoot, stack);
    if (existsSync(path)) return { source: 'profile-stack', stack, presetUsed: path, projectIgnore: false };
  }
  const detected = detectStack(projectPath);
  const detectedPath = presetPath(hermesRoot, detected);
  if (existsSync(detectedPath)) return { source: 'auto-detect', stack: detected, presetUsed: detectedPath, projectIgnore: false };
  const fallback = presetPath(hermesRoot, 'default');
  return { source: 'default', stack: 'default', presetUsed: existsSync(fallback) ? fallback : null, projectIgnore: false };
}

// Optional helper: write the resolved preset to Hermes runtime, never to target app.
export function autoWriteGraphifyIgnore(
  hermesRoot: string,
  projectPath: string,
  profileStack?: string | null,
  projectSlug = 'unknown',
): { written: boolean; path: string; resolution: GraphifyIgnoreResolution; reason?: string } {
  const target = join(projectRuntimeDir(hermesRoot, projectSlug), 'graphify', 'ignore.generated');
  const resolution = resolveGraphifyIgnore(hermesRoot, projectPath, profileStack);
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

function requireGraphifyIgnore(
  projectPath: string,
  opts?: { hermesRoot?: string; projectSlug?: string; profileStack?: string | null; autoWrite?: boolean },
): { graphifyIgnore: boolean; estimatedFiles: number; warning?: string; resolution?: GraphifyIgnoreResolution; autoWritten?: boolean; ignorePath?: string } {
  let graphifyIgnore = existsSync(join(projectPath, '.graphifyignore'));
  const estimatedFiles = countFiles(projectPath);
  let resolution: GraphifyIgnoreResolution | undefined;
  let autoWritten = false;
  // Tier 2: when project has no .graphifyignore but a preset resolves, opt-in auto-write
  // satisfies the >100-file guard with a stack-appropriate ignore file.
  if (!graphifyIgnore && opts?.hermesRoot) {
    resolution = resolveGraphifyIgnore(opts.hermesRoot, projectPath, opts.profileStack);
    if (opts.autoWrite && resolution.presetUsed) {
      const result = autoWriteGraphifyIgnore(opts.hermesRoot, projectPath, opts.profileStack, opts.projectSlug);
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
    ignorePath: resolution?.projectIgnore ? join(projectPath, '.graphifyignore') : (opts?.hermesRoot && opts?.projectSlug ? join(projectRuntimeDir(opts.hermesRoot, opts.projectSlug), 'graphify', 'ignore.generated') : undefined),
  };
}

export async function checkGraphifyStatus(hermesRoot?: string, projectSlug?: string): Promise<GraphifyStatus> {
  const installHint = 'npm install --save-dev @sentropic/graphify@^0.15.0';
  if (!graphifyAvailable()) {
    return { available: false, version: null, installHint, error: 'Graphify CLI not resolvable. Run: ' + installHint };
  }
  let version: string | null = null;
  try {
    const { stdout } = await runGraphify(['--version'], { timeout: 10000 });
    version = stdout.trim();
  } catch (err) {
    return { available: false, version: null, installHint, error: err instanceof Error ? err.message : String(err) };
  }
  const stats: Partial<Pick<GraphifyStatus, 'nodes' | 'edges' | 'communities' | 'treeHtml'>> = {};
  let freshness: ReturnType<typeof readGraphifyFreshness> | null = null;
  if (hermesRoot && projectSlug) {
    const outDir = graphifyOutputDir(hermesRoot, projectSlug);
    const graphPath = join(outDir, 'graph.json');
    stats.treeHtml = existsSync(join(outDir, 'GRAPH_TREE.html'));
    if (existsSync(graphPath)) {
      try {
        const raw = readFileSync(graphPath, 'utf8');
        const graph = JSON.parse(raw) as { nodes?: unknown[]; links?: unknown[] };
        if (Array.isArray(graph.nodes)) stats.nodes = graph.nodes.length;
        if (Array.isArray(graph.links)) stats.edges = graph.links.length;
      } catch {
        // ignore stats failure
      }
    }
    freshness = readGraphifyFreshness(outDir);
  }
  return {
    available: true,
    version,
    installHint,
    ...stats,
    ...(freshness ? {
      freshness: freshness.freshness,
      builtAt: freshness.builtAt,
      ageHours: freshness.ageHours === null ? null : Math.round(freshness.ageHours * 10) / 10,
      lifecycleStale: freshness.lifecycleStale,
      lifecycleReason: freshness.lifecycleReason ?? null,
    } : {}),
  };
}

export async function runGraphifyQuery(
  hermesRoot: string,
  projectSlug: string,
  question: string,
  timeoutMs = 30000,
): Promise<GraphifyQueryResult> {
  const graphPath = graphifyOutPath(hermesRoot, projectSlug);
  if (!existsSync(graphPath)) {
    throw new Error('graph.json not found for project ' + projectSlug);
  }
  const { stdout } = await runGraphify(
    ['query', question, '--graph', graphPath, '--budget', '4000'],
    { timeout: timeoutMs },
  );
  return {
    question,
    answer: stdout.trim(),
    nodes: extractNodeLabels(stdout),
    graphPath,
  };
}

function extractNodeLabels(stdout: string): string[] {
  const lines = stdout.split('\n');
  const labels: string[] = [];
  for (const line of lines) {
    const m = line.match(/^NODE\s+(.+?)\s+\[/);
    if (m) labels.push(m[1].trim());
  }
  return labels;
}

export function graphifyEvidenceSnippet(hermesRoot: string, projectSlug: string, question: string, limit = 20): string {
  if (!/(flow|architecture|call|route|dependency|module|service|component|graph|kode|code|arsitektur)/i.test(question)) return '';
  const graphPath = graphifyOutPath(hermesRoot, projectSlug);
  if (!existsSync(graphPath)) return '';
  try {
    const graph = JSON.parse(readFileSync(graphPath, 'utf8')) as { nodes?: Array<Record<string, unknown>>; links?: Array<Record<string, unknown>> };
    const terms = question.toLowerCase().split(/[^a-z0-9_./-]+/).filter((t) => t.length > 2);
    const nodes = (Array.isArray(graph.nodes) ? graph.nodes : []).filter((node) => {
      const haystack = Object.values(node).join(' ').toLowerCase();
      return terms.length === 0 || terms.some((term) => haystack.includes(term));
    }).slice(0, limit);
    if (!nodes.length) return '';
    const lines = nodes.map((node) => `- ${String(node.label || node.id || node.path || 'unknown')}`);
    return ['## Graphify Evidence', `Graph: ${graphPath}`, `Nodes: ${Array.isArray(graph.nodes) ? graph.nodes.length : 0}`, ...lines].join('\n');
  } catch {
    return '';
  }
}

export async function runGraphifyBuild(
  hermesRoot: string,
  projectPath: string,
  projectSlug: string,
  timeoutMs = 600000,
  buildOpts?: { autoWriteGraphifyIgnore?: boolean; profileStack?: string | null; extraIgnore?: string[] },
): Promise<{ slug: string; nodes: number; edges: number; treeHtml: boolean; root: string; sourceRoot: string; runtimePath: string; graphifyIgnore: boolean; estimatedFiles: number; warning?: string; stack?: string; ignoreSource?: string; autoWritten?: boolean; extraIgnoreApplied?: number }> {
  const resolvedProjectPath = resolveWorkspacePath(hermesRoot, projectPath);
  const runtimeGraphifyDir = join(projectRuntimeDir(hermesRoot, projectSlug), 'graphify');
  const stagingRoot = join(projectRuntimeDir(hermesRoot, projectSlug), 'graphify-staging');
  rmSync(stagingRoot, { recursive: true, force: true });
  copySourceSnapshot(resolvedProjectPath, stagingRoot);
  const preflight = requireGraphifyIgnore(resolvedProjectPath, {
    hermesRoot,
    projectSlug,
    profileStack: buildOpts?.profileStack ?? null,
    autoWrite: buildOpts?.autoWriteGraphifyIgnore === true,
  });
  const ignore = writeStagingGraphifyIgnore(hermesRoot, resolvedProjectPath, stagingRoot, projectSlug, buildOpts?.profileStack ?? null, buildOpts?.extraIgnore ?? []);
  const extraIgnoreApplied = ignore.extraIgnoreApplied;
  const outDir = join(stagingRoot, '.graphify');
  mkdirSync(outDir, { recursive: true });
  const { stdout } = await runGraphify(
    ['update', stagingRoot],
    { timeout: timeoutMs, cwd: stagingRoot, maxBuffer: 10 * 1024 * 1024 },
  );
  const nodesMatch = stdout.match(/(\d+)\s+nodes/);
  const edgesMatch = stdout.match(/(\d+)\s+edges/);
  // Fallback: nodes/edges may not be in stdout when graphify says "no topology changes".
  // In that case, read graph.json on disk if it exists.
  const graphPath = join(outDir, 'graph.json');
  let nodes = nodesMatch ? parseInt(nodesMatch[1], 10) : 0;
  let edges = edgesMatch ? parseInt(edgesMatch[1], 10) : 0;
  if ((!nodes || !edges) && existsSync(graphPath)) {
    try {
      const g = JSON.parse(readFileSync(graphPath, 'utf8')) as { nodes?: unknown[]; links?: unknown[] };
      if (Array.isArray(g.nodes)) nodes = g.nodes.length;
      if (Array.isArray(g.links)) edges = g.links.length;
    } catch { /* ignore */ }
  }
  const treeHtmlPath = join(outDir, 'GRAPH_TREE.html');
  try {
    await runGraphify(
      ['tree', '--graph', graphPath, '--output', treeHtmlPath, '--root', stagingRoot, '--label', projectSlug],
      { timeout: 60000, cwd: stagingRoot },
    );
  } catch (e) {
    // tree generation optional; ignore error
  }
  const stagingIgnoreExists = existsSync(join(stagingRoot, '.graphifyignore'));
  copyGraphifyArtifacts(outDir, runtimeGraphifyDir);
  rmSync(stagingRoot, { recursive: true, force: true });
  return {
    slug: projectSlug,
    nodes,
    edges,
    treeHtml: existsSync(treeHtmlPath),
    root: resolvedProjectPath,
    sourceRoot: resolvedProjectPath,
    runtimePath: runtimeGraphifyDir,
    graphifyIgnore: preflight.graphifyIgnore || stagingIgnoreExists,
    estimatedFiles: preflight.estimatedFiles,
    warning: preflight.warning,
    stack: preflight.resolution?.stack,
    ignoreSource: preflight.resolution?.source,
    autoWritten: preflight.autoWritten,
    extraIgnoreApplied,
  };
}

// Tier 2.4: idempotently merge profile.extraIgnore[] into <projectPath>/.graphifyignore.
// Patterns are appended under a clearly marked Hermes block so user-authored rules are
// preserved; existing patterns inside the block are deduped on each run.
function copySourceSnapshot(source: string, dest: string): void {
  const excluded = new Set(['node_modules', '.git', 'vendor', 'dist', 'build', '.graphify', 'graphify-out']);
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (excluded.has(entry.name)) continue;
    const from = join(source, entry.name);
    const to = join(dest, entry.name);
    if (entry.isDirectory()) copySourceSnapshot(from, to);
    else if (entry.isFile()) copyFileSync(from, to);
  }
}

function copyGraphifyArtifacts(fromDir: string, toDir: string): void {
  if (!existsSync(fromDir)) return;
  rmSync(toDir, { recursive: true, force: true });
  mkdirSync(toDir, { recursive: true });
  for (const entry of readdirSync(fromDir, { withFileTypes: true })) {
    const from = join(fromDir, entry.name);
    const to = join(toDir, entry.name);
    if (entry.isDirectory()) copyGraphifyArtifacts(from, to);
    else if (entry.isFile()) copyFileSync(from, to);
  }
}

function writeStagingGraphifyIgnore(hermesRoot: string, sourcePath: string, stagingPath: string, projectSlug: string, profileStack?: string | null, extra: string[] = []): GraphifyIgnoreResolution & { path: string; extraIgnoreApplied: number } {
  const resolution = resolveGraphifyIgnore(hermesRoot, sourcePath, profileStack);
  const parts: string[] = [];
  if (resolution.projectIgnore) parts.push(readFileSync(join(sourcePath, '.graphifyignore'), 'utf8'));
  else if (resolution.presetUsed) parts.push(readFileSync(resolution.presetUsed, 'utf8'));
  const cleanExtra = Array.from(new Set(extra.map((p) => p.trim()).filter(Boolean)));
  if (cleanExtra.length) parts.push(['# >>> hermes:extraIgnore >>>', ...cleanExtra, '# <<< hermes:extraIgnore <<<'].join('\n'));
  const content = parts.filter(Boolean).join('\n').trim() + '\n';
  const stagingIgnore = join(stagingPath, '.graphifyignore');
  if (content.trim()) {
    writeFileSync(stagingIgnore, content, 'utf8');
    const generated = join(projectRuntimeDir(hermesRoot, projectSlug), 'graphify', 'ignore.generated');
    mkdirSync(dirname(generated), { recursive: true });
    writeFileSync(generated, content, 'utf8');
  }
  return { ...resolution, path: stagingIgnore, extraIgnoreApplied: cleanExtra.length };
}

export interface GraphifyNotesResult {
  projectSlug: string;
  notesDir: string;
  files: string[];
  counts: { modules: number; routes: number; components: number; services: number; callflows: number };
}

/** MCP contracts — structure scan/query only; never PASS proof; never write memory_*. */
export const GRAPHIFY_STATUS_CONTRACT = 'graphify_status/v1' as const;
export const GRAPHIFY_QUERY_CONTRACT = 'graphify_query/v1' as const;

export type GraphifyMcpFreshness = 'fresh' | 'stale_risk' | 'missing';

const GRAPHIFY_BUILD_NEXT_STEP =
  'No graph built yet. Run Dashboard → Build Graphify for this projectSlug, or POST /api/projects/build-graphify with { path, projectSlug }. Do not invent graph nodes or write graph output into memory_*.';

const DEFAULT_QUERY_LIMIT = 40;
const MAX_QUERY_LIMIT = 100;

function toMcpFreshness(f: 'fresh' | 'stale' | 'missing'): GraphifyMcpFreshness {
  if (f === 'stale') return 'stale_risk';
  return f;
}

function graphArtifactPaths(outDir: string): {
  graphPath: string;
  reportPath: string;
  treePath: string;
  graphExists: boolean;
  reportExists: boolean;
  treeExists: boolean;
} {
  const graphPath = join(outDir, 'graph.json');
  const reportPath = join(outDir, 'GRAPH_REPORT.md');
  const treePath = join(outDir, 'GRAPH_TREE.html');
  return {
    graphPath,
    reportPath,
    treePath,
    graphExists: existsSync(graphPath),
    reportExists: existsSync(reportPath),
    treeExists: existsSync(treePath),
  };
}

export type GraphifyStatusMcpResult = {
  ok: true;
  contract: typeof GRAPHIFY_STATUS_CONTRACT;
  projectSlug: string;
  exists: boolean;
  lastBuiltAt: string | null;
  ageHours: number | null;
  freshness: GraphifyMcpFreshness;
  lifecycleStale?: boolean;
  lifecycleReason?: string | null;
  nodes: number | null;
  edges: number | null;
  outDir: string;
  paths: {
    graphPath: string;
    reportPath: string;
    treePath: string;
    reportExists: boolean;
    treeExists: boolean;
  };
  mayTreatAsPassProof: false;
  nextStep?: string;
  notes: string[];
};

/** Read-only MCP status — no CLI required; soft-fail when graph missing. */
export function mcpGraphifyStatus(hermesRoot: string, projectSlug: string): GraphifyStatusMcpResult {
  const slug = safeProjectSlug(projectSlug || '_hermes');
  const outDir = graphifyOutputDir(hermesRoot, slug);
  const paths = graphArtifactPaths(outDir);
  const freshnessRaw = readGraphifyFreshness(outDir);
  const freshness = toMcpFreshness(freshnessRaw.freshness);
  const notes: string[] = [
    'Graphify = code structure scan (FS sidecar). Layering: repo_* live > graphify_query structure > evidence_inspect > memory_*.',
    'Never treat as PASS / current-state proof. Never auto-retain into memory_*.',
  ];
  let nodes: number | null = null;
  let edges: number | null = null;
  if (paths.graphExists) {
    try {
      const graph = JSON.parse(readFileSync(paths.graphPath, 'utf8')) as { nodes?: unknown[]; links?: unknown[] };
      if (Array.isArray(graph.nodes)) nodes = graph.nodes.length;
      if (Array.isArray(graph.links)) edges = graph.links.length;
    } catch {
      notes.push('graph.json present but unreadable JSON');
    }
  }
  if (!paths.graphExists) {
    notes.push(GRAPHIFY_BUILD_NEXT_STEP);
  } else if (freshness === 'stale_risk') {
    notes.push('Graph is stale_risk (age or lifecycle). Rebuild via Dashboard Build Graphify before relying on structure.');
  }
  return {
    ok: true,
    contract: GRAPHIFY_STATUS_CONTRACT,
    projectSlug: slug,
    exists: paths.graphExists,
    lastBuiltAt: freshnessRaw.builtAt,
    ageHours: freshnessRaw.ageHours === null ? null : Math.round(freshnessRaw.ageHours * 10) / 10,
    freshness,
    lifecycleStale: freshnessRaw.lifecycleStale,
    lifecycleReason: freshnessRaw.lifecycleReason ?? null,
    nodes,
    edges,
    outDir,
    paths: {
      graphPath: paths.graphPath,
      reportPath: paths.reportPath,
      treePath: paths.treePath,
      reportExists: paths.reportExists,
      treeExists: paths.treeExists,
    },
    mayTreatAsPassProof: false,
    ...(paths.graphExists ? {} : { nextStep: GRAPHIFY_BUILD_NEXT_STEP }),
    notes,
  };
}

export type GraphifyQueryMcpInput = {
  projectSlug: string;
  path?: string;
  prefix?: string;
  keyword?: string;
  folder?: string;
  limit?: number;
};

export type GraphifyQueryNodeSummary = {
  id: string;
  label?: string;
  path?: string;
  kind?: string;
};

export type GraphifyQueryEdgeSummary = {
  source: string;
  target: string;
  label?: string;
};

export type GraphifyQueryMcpResult = {
  ok: true;
  contract: typeof GRAPHIFY_QUERY_CONTRACT;
  projectSlug: string;
  exists: boolean;
  freshness: GraphifyMcpFreshness;
  lastBuiltAt: string | null;
  graphPath: string | null;
  query: { path?: string; prefix?: string; keyword?: string; folder?: string; limit: number };
  matched: number;
  truncated: boolean;
  nodes: GraphifyQueryNodeSummary[];
  edges: GraphifyQueryEdgeSummary[];
  mayTreatAsPassProof: false;
  nextStep?: string;
  notes: string[];
};

function nodeStringField(node: Record<string, unknown>, key: string): string | undefined {
  const v = node[key];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function summarizeNode(node: Record<string, unknown>): GraphifyQueryNodeSummary {
  const id = nodeStringField(node, 'id') || nodeStringField(node, 'path') || nodeStringField(node, 'label') || 'unknown';
  const label = nodeStringField(node, 'label');
  const path = nodeStringField(node, 'path') || nodeStringField(node, 'file') || nodeStringField(node, 'source');
  const kind = nodeStringField(node, 'kind') || nodeStringField(node, 'type') || nodeStringField(node, 'group');
  return {
    id,
    ...(label ? { label } : {}),
    ...(path ? { path } : {}),
    ...(kind ? { kind } : {}),
  };
}

function nodeHaystack(node: Record<string, unknown>): string {
  return Object.values(node)
    .filter((v) => typeof v === 'string' || typeof v === 'number')
    .join(' ')
    .toLowerCase();
}

function normalizePathish(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/** Deterministic graph.json query — soft-fail if missing; never invents nodes. */
export function mcpGraphifyQuery(hermesRoot: string, input: GraphifyQueryMcpInput): GraphifyQueryMcpResult {
  const slug = safeProjectSlug(input.projectSlug || '_hermes');
  const limitRaw = typeof input.limit === 'number' && Number.isFinite(input.limit) ? Math.floor(input.limit) : DEFAULT_QUERY_LIMIT;
  const limit = Math.max(1, Math.min(MAX_QUERY_LIMIT, limitRaw));
  const pathQ = typeof input.path === 'string' ? input.path.trim() : '';
  const prefixQ = typeof input.prefix === 'string' ? input.prefix.trim() : '';
  const keywordQ = typeof input.keyword === 'string' ? input.keyword.trim() : '';
  const folderQ = typeof input.folder === 'string' ? input.folder.trim() : '';
  const query = {
    ...(pathQ ? { path: pathQ } : {}),
    ...(prefixQ ? { prefix: prefixQ } : {}),
    ...(keywordQ ? { keyword: keywordQ } : {}),
    ...(folderQ ? { folder: folderQ } : {}),
    limit,
  };
  const notes: string[] = [
    'mayTreatAsPassProof=false — structure hint only; revalidate current-state with repo_*.',
    'Do not write this result into memory_* / promote_to_evidence.',
  ];
  const status = mcpGraphifyStatus(hermesRoot, slug);
  if (!status.exists) {
    return {
      ok: true,
      contract: GRAPHIFY_QUERY_CONTRACT,
      projectSlug: slug,
      exists: false,
      freshness: 'missing',
      lastBuiltAt: null,
      graphPath: status.paths.graphPath,
      query,
      matched: 0,
      truncated: false,
      nodes: [],
      edges: [],
      mayTreatAsPassProof: false,
      nextStep: GRAPHIFY_BUILD_NEXT_STEP,
      notes: [...notes, GRAPHIFY_BUILD_NEXT_STEP],
    };
  }

  let rawNodes: Array<Record<string, unknown>> = [];
  let rawLinks: Array<Record<string, unknown>> = [];
  try {
    const graph = JSON.parse(readFileSync(status.paths.graphPath, 'utf8')) as {
      nodes?: Array<Record<string, unknown>>;
      links?: Array<Record<string, unknown>>;
    };
    rawNodes = Array.isArray(graph.nodes) ? graph.nodes : [];
    rawLinks = Array.isArray(graph.links) ? graph.links : [];
  } catch {
    return {
      ok: true,
      contract: GRAPHIFY_QUERY_CONTRACT,
      projectSlug: slug,
      exists: false,
      freshness: 'missing',
      lastBuiltAt: status.lastBuiltAt,
      graphPath: status.paths.graphPath,
      query,
      matched: 0,
      truncated: false,
      nodes: [],
      edges: [],
      mayTreatAsPassProof: false,
      nextStep: GRAPHIFY_BUILD_NEXT_STEP,
      notes: [...notes, 'graph.json unreadable — rebuild Graphify; do not invent nodes.'],
    };
  }

  const pathNorm = pathQ ? normalizePathish(pathQ) : '';
  const prefixNorm = prefixQ ? normalizePathish(prefixQ) : '';
  const folderNorm = folderQ ? normalizePathish(folderQ) : '';
  const keywordNorm = keywordQ.toLowerCase();

  const matchedNodes = rawNodes.filter((node) => {
    const summary = summarizeNode(node);
    const nodePath = summary.path ? normalizePathish(summary.path) : '';
    const idNorm = normalizePathish(summary.id);
    if (pathNorm && nodePath !== pathNorm && idNorm !== pathNorm) return false;
    if (prefixNorm && !(nodePath.startsWith(prefixNorm) || idNorm.startsWith(prefixNorm))) return false;
    if (folderNorm) {
      const under =
        nodePath === folderNorm ||
        nodePath.startsWith(folderNorm + '/') ||
        idNorm === folderNorm ||
        idNorm.startsWith(folderNorm + '/');
      if (!under) return false;
    }
    if (keywordNorm && !nodeHaystack(node).includes(keywordNorm)) return false;
    return true;
  });

  const truncated = matchedNodes.length > limit;
  const capped = matchedNodes.slice(0, limit).map(summarizeNode);
  const idSet = new Set(capped.map((n) => n.id));
  const edges: GraphifyQueryEdgeSummary[] = [];
  for (const link of rawLinks) {
    const source = typeof link.source === 'string' ? link.source : typeof link.from === 'string' ? link.from : '';
    const target = typeof link.target === 'string' ? link.target : typeof link.to === 'string' ? link.to : '';
    if (!source || !target) continue;
    if (!idSet.has(source) && !idSet.has(target)) continue;
    const label = typeof link.label === 'string' ? link.label : typeof link.type === 'string' ? link.type : undefined;
    edges.push({ source, target, ...(label ? { label } : {}) });
    if (edges.length >= limit) break;
  }

  if (status.freshness === 'stale_risk') {
    notes.push('freshness=stale_risk — confirm critical paths with repo_read_file / repo_status.');
  }

  return {
    ok: true,
    contract: GRAPHIFY_QUERY_CONTRACT,
    projectSlug: slug,
    exists: true,
    freshness: status.freshness,
    lastBuiltAt: status.lastBuiltAt,
    graphPath: status.paths.graphPath,
    query,
    matched: matchedNodes.length,
    truncated,
    nodes: capped,
    edges,
    mayTreatAsPassProof: false,
    notes,
  };
}

export function generateGraphifyNotes(
  hermesRoot: string,
  projectSlug: string,
): GraphifyNotesResult {
  const graphPath = graphifyOutPath(hermesRoot, projectSlug);
  const reportPath = join(graphifyOutputDir(hermesRoot, projectSlug), 'GRAPH_REPORT.md');
  const notesDir = join(hermesRoot, 'projects', projectSlug, 'graphify-notes');

  if (!existsSync(graphPath)) {
    throw new Error('graph.json not found for project ' + projectSlug + '. Build Graphify first.');
  }

  const graph = JSON.parse(readFileSync(graphPath, 'utf8')) as {
    nodes?: Array<Record<string, unknown>>;
    links?: Array<Record<string, unknown>>;
  };
  const reportStr = existsSync(reportPath) ? readFileSync(reportPath, 'utf8') : '';

  mkdirSync(notesDir, { recursive: true });
  const files: string[] = [];
  const counts = { modules: 0, routes: 0, components: 0, services: 0, callflows: 0 };

  const byType: Record<string, Array<Record<string, string>>> = {
    module: [], route: [], component: [], service: [], callflow: [], other: [],
  };
  const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];

  for (const node of nodes) {
    const entry: Record<string, string> = {};
    for (const [k, v] of Object.entries(node)) {
      if (typeof v === 'string') entry[k] = v;
    }
    const kind = (node.kind || node.type || node.group || 'other').toString().toLowerCase();
    if (kind.includes('module') || kind.includes('page')) byType.module.push(entry);
    else if (kind.includes('route') || kind.includes('endpoint') || kind.includes('api')) byType.route.push(entry);
    else if (kind.includes('component') || kind.includes('ui') || kind.includes('view')) byType.component.push(entry);
    else if (kind.includes('service') || kind.includes('provider') || kind.includes('middleware')) byType.service.push(entry);
    else if (kind.includes('callflow') || kind.includes('flow') || kind.includes('sequence')) byType.callflow.push(entry);
    else byType.other.push(entry);
  }

  function writeNodeDir(category: string, entries: Array<Record<string, string>>): void {
    const dir = join(notesDir, category);
    mkdirSync(dir, { recursive: true });
    for (const entry of entries) {
      const label = (entry.label || entry.id || entry.path || 'unnamed').replace(/[/\\:*?"<>|]/g, '_').slice(0, 120);
      const displayLabel = entry.label || entry.id || entry.path || 'unnamed';
      let md = `# ${displayLabel}\n\n`;
      md += `_generated evidence — not canonical truth_\n\n## Properties\n\n`;
      for (const [k, v] of Object.entries(entry)) {
        md += `- **${k}**: ${v}\n`;
      }
      const nodeId = entry.id || '';
      if (nodeId && Array.isArray(graph.links)) {
        const related = graph.links.filter((l) => (l.source === nodeId || l.target === nodeId));
        if (related.length > 0) {
          md += `\n## Related\n\n`;
          for (const l of related) {
            const other = (l.source === nodeId ? l.target : l.source) as string | undefined;
            const otherLabel = other || 'unknown';
            md += `- [[${otherLabel.replace(/[/\\:*?"<>|]/g, '_').slice(0, 120)}]] (${l.label || 'related'})\n`;
          }
        }
      }
      const filePath = join(dir, `${label}.md`);
      if (!existsSync(dirname(filePath))) mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(filePath, md, 'utf8');
      files.push(relative(notesDir, filePath));
      (counts as Record<string, number>)[category] += 1;
    }
  }

  let indexMd = `# ${projectSlug} — Graphify Notes\n\n`;
  indexMd += `_generated evidence-tier notes — not canonical truth_\n\n`;
  indexMd += `## Graph Summary\n\n`;
  indexMd += `- **Nodes**: ${nodes.length}\n- **Edges**: ${Array.isArray(graph.links) ? graph.links.length : 0}\n\n`;

  if (reportStr) {
    const lines = reportStr.split('\n');
    const firstParagraphs = lines.slice(0, 20).join('\n');
    indexMd += `## Graph Report\n\n${firstParagraphs}\n\n`;
  }

  const categories: Array<keyof typeof counts> = ['modules', 'routes', 'components', 'services', 'callflows'];
  for (const category of categories) {
    indexMd += `## ${category.charAt(0).toUpperCase() + category.slice(1)}\n\n`;
    for (const entry of byType[category]) {
      const lbl = entry.label || entry.id || 'unknown';
      const safeLabel = lbl.replace(/[/\\:*?"<>|]/g, '_').slice(0, 120);
      indexMd += `- [[${category}/${safeLabel}|${lbl}]]\n`;
    }
  }

  writeFileSync(join(notesDir, 'index.md'), indexMd, 'utf8');
  files.unshift('index.md');

  for (const [category, entries] of Object.entries(byType)) {
    if (category !== 'other') writeNodeDir(category, entries);
  }

  return {
    projectSlug,
    notesDir,
    files,
    counts,
  };
}
