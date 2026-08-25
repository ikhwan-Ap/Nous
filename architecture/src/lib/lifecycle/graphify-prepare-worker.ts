/**
 * G2 prepare worker_thread entry. Public Graphify API only:
 *   detect → await extract → buildFromJson(extraction,{root:stagingDir})
 *          → cluster(graph) → toJson(graph,communities,outPath)
 * No child_process / CLI. Loaded as a worker file (tsx-compatible via parent).
 *
 * `cluster()` is the package's deterministic Louvain pass (it seeds the partition
 * with `randomWalk:false` and a constant rng, then canonicalises), so the same
 * graph always yields the same communities and the published bytes stay
 * digest-stable. Passing its result to `toJson` is what stamps `community` /
 * `community_name` onto every node; the previous `{}` placeholder wrote a graph
 * in which every node's community was null, which reads as "no structure found"
 * rather than "clustering never ran".
 */
import { parentPort, workerData } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Trust-bounded Graphify resolution.
 *
 * A worktree or nested project root legitimately has no `node_modules` of its
 * own — AGENTS.md forbids per-worktree installs and requires reusing the
 * primary checkout's tree — so probing only `<nousRoot>/node_modules` reports
 * the package as missing even though the pinned copy is installed. But an
 * unbounded upward walk is worse than the bug: it would happily execute a
 * same-version Graphify planted anywhere above the checkout (a shared parent
 * directory, a user profile, a drive root).
 *
 * So resolution is anchored to code we already trust rather than to the
 * caller. The anchor is this module's own location (`import.meta.url`), never
 * `nousRoot` or `process.cwd()`, both of which are caller-controlled. From that
 * anchor we derive at most two trusted roots:
 *
 *   1. the checkout containing this worker module, found by walking up to the
 *      nearest `package.json`; and
 *   2. if that checkout is a linked git worktree, the primary checkout that
 *      owns it, read from the `gitdir:` pointer in its `.git` file.
 *
 * Only `<root>/node_modules` of those roots is consulted — the search is a
 * fixed short list, not a walk, so nothing between or above them is reachable.
 * Absence therefore fails closed independent of the host's directory layout.
 */

/** Nearest ancestor containing a package.json. Terminates at the filesystem root. */
export function findCodeRoot(fromDir: string): string | null {
  let dir = resolve(fromDir);
  for (;;) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    const parent = dirname(dir);
    // Root is its own parent on POSIX ('/'), Windows drives ('D:\') and UNC
    // shares ('\\srv\share'), so this terminates on every supported platform.
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * The primary checkout owning a linked worktree, or null for a normal checkout.
 *
 * A linked worktree's `.git` is a file holding
 * `gitdir: <primary>/.git/worktrees/<name>`, so the primary root is three
 * levels above that path. Because this yields an *execution* trust root, the
 * claim is not taken at face value — git writes a reverse pointer at
 * `<admin>/gitdir` naming the worktree's own `.git` file, and we require it to
 * point back here. A stray, copied, or hostile `.git` file can therefore name
 * a directory it does not own, but cannot make us trust it: the owner would
 * have to already control the admin directory inside that checkout.
 *
 * All three checks are bounded — two path shape comparisons and one small file
 * read, no walking and no recursion.
 */
function primaryCheckoutOf(checkoutRoot: string): string | null {
  const dotGit = join(checkoutRoot, '.git');
  let raw: string;
  try {
    if (!statSync(dotGit).isFile()) return null;
    raw = readFileSync(dotGit, 'utf8');
  } catch {
    return null;
  }
  // Matched via String#match on purpose: the no-child-process guard scans this
  // file textually and rejects the RegExp-execute spelling anywhere in it.
  const match = raw.match(/^gitdir:\s*(.+)$/m);
  if (!match) return null;

  // Relative pointers are resolved against the checkout that declared them,
  // never against process.cwd() — the worker's cwd is unrelated to the layout.
  const gitDir = resolve(checkoutRoot, match[1].trim());

  // Required shape: <primary>/.git/worktrees/<name>. This alone rejects `..`
  // traversal aimed at a shared parent directory.
  if (basename(dirname(gitDir)) !== 'worktrees') return null;
  if (basename(dirname(dirname(gitDir))) !== '.git') return null;

  // Reverse pointer must name this worktree's own .git file.
  let reverse: string;
  try {
    reverse = readFileSync(join(gitDir, 'gitdir'), 'utf8').trim();
  } catch {
    return null;
  }
  if (!reverse) return null;
  // resolve() normalizes separators, so a pointer written with forward slashes
  // still compares equal to the computed path on Windows.
  if (resolve(reverse) !== resolve(dotGit)) return null;

  const primary = dirname(dirname(dirname(gitDir)));
  return existsSync(join(primary, 'package.json')) ? primary : null;
}

/** Ordered, de-duplicated roots whose node_modules this worker may execute from. */
export function deriveTrustedRoots(anchorDir: string): string[] {
  const codeRoot = findCodeRoot(anchorDir);
  if (!codeRoot) return [];
  const primary = primaryCheckoutOf(codeRoot);
  return primary && primary !== codeRoot ? [codeRoot, primary] : [codeRoot];
}

/** First trusted root directly providing the Graphify package, else null. */
export function resolveGraphifyPackageDirIn(trustedRoots: readonly string[]): string | null {
  for (const root of trustedRoots) {
    const candidate = join(root, 'node_modules', '@sentropic', 'graphify');
    if (existsSync(join(candidate, 'package.json'))) return candidate;
  }
  return null;
}

type Msg =
  | { ok: true; outPath: string }
  | { ok: false; error: string };

async function run(): Promise<Msg> {
  const data = workerData as {
    mode: 'hang' | 'graphify';
    stagingDir: string;
    /** Retained for the parent's workerData contract. Deliberately NOT a
     *  resolution input: Graphify is located from this module's own trusted
     *  roots so a caller cannot point execution at an untrusted package. */
    nousRoot: string;
    outPath: string;
  };

  if (data.mode === 'hang') {
    // Kept for source compatibility; parent hang mode uses eval worker.
    await new Promise(() => undefined);
    return { ok: false, error: 'unreachable' };
  }

  // Anchored to this module, never to workerData.nousRoot or process.cwd():
  // the caller cannot widen or redirect the search.
  const pkgDir = resolveGraphifyPackageDirIn(
    deriveTrustedRoots(dirname(fileURLToPath(import.meta.url))),
  );
  if (!pkgDir) return { ok: false, error: 'graphify_package_missing' };
  const pkgJsonPath = join(pkgDir, 'package.json');
  let version: string;
  try {
    version = String(JSON.parse(readFileSync(pkgJsonPath, 'utf8')).version ?? '');
  } catch {
    return { ok: false, error: 'graphify_package_unreadable' };
  }
  if (version !== '0.17.1') return { ok: false, error: 'graphify_version_mismatch' };

  const entryJs = join(pkgDir, 'dist', 'index.js');
  if (!existsSync(entryJs)) return { ok: false, error: 'graphify_entry_missing' };

  const mod = await import(pathToFileURL(entryJs).href);
  const detect = mod.detect as (root: string) => { files: Record<string, string[]> };
  const extract = mod.extract as (paths: string[]) => Promise<unknown>;
  const buildFromJson = mod.buildFromJson as (extraction: unknown, opts: { root: string }) => unknown;
  const cluster = mod.cluster as (graph: unknown) => Map<number, string[]>;
  const toJson = mod.toJson as (graph: unknown, communities: unknown, outPath: string) => boolean;

  if (typeof detect !== 'function' || typeof extract !== 'function'
    || typeof buildFromJson !== 'function' || typeof cluster !== 'function'
    || typeof toJson !== 'function') {
    return { ok: false, error: 'graphify_api_incomplete' };
  }

  const detection = detect(data.stagingDir);
  const paths: string[] = [];
  for (const list of Object.values(detection.files ?? {})) {
    for (const p of list) paths.push(p);
  }
  const extraction = await extract(paths);
  const graph = buildFromJson(extraction, { root: data.stagingDir });

  // Clustering is load-bearing for the published community metadata, so a
  // failure here is its own stable error rather than a fallback to `{}`: a graph
  // written with no communities is indistinguishable from one where clustering
  // legitimately found none, and would be published as if it were complete.
  let communities: Map<number, string[]>;
  try {
    communities = cluster(graph);
  } catch {
    return { ok: false, error: 'graphify_prepare_cluster_failed' };
  }

  const written = toJson(graph, communities, data.outPath);
  if (written === false) return { ok: false, error: 'graphify_prepare_tojson_failed' };
  return { ok: true, outPath: data.outPath };
}

run()
  .then((msg) => parentPort?.postMessage(msg))
  .catch(() => parentPort?.postMessage({
    ok: false,
    error: 'graphify_prepare_failed',
  }));

// silence unused createRequire in some loaders
void createRequire;
