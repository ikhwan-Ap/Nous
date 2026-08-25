/**
 * Deciding whether built bytes correspond to current sources.
 *
 * A browser test that serves a stale bundle reports a pass for code that is no
 * longer in the tree — the worst kind of green, because it looks like evidence.
 * These helpers make that decision explicit and testable.
 *
 * Freshness is decided by **content**, never by timestamps. mtimes are coarse
 * (FAT/NTFS granularity, second-level on some filesystems), are not preserved
 * by checkouts or archive extraction, and can move backwards across machines.
 * A hash of the actual input bytes has none of those failure modes and behaves
 * identically on every platform.
 */

import { createHash } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/**
 * True when `candidate` is `root` itself or lies beneath it.
 *
 * A bare `candidate.startsWith(root)` is wrong: with root `…/dist` it also
 * accepts `…/dist-evil`, because the comparison ends mid-segment. The boundary
 * must be the separator, or the two paths must be equal.
 */
export function isContainedPath(root: string, candidate: string): boolean {
  if (candidate === root) return true;
  return candidate.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** One build input: a repo-relative path and the bytes at it. */
export interface SourceFile {
  /** Repo-relative, POSIX-separated, so the hash is identical on every OS. */
  path: string;
  content: string;
}

/**
 * Content hash of a set of build inputs.
 *
 * Sorted by path and length-prefixed, so the digest depends only on the file
 * contents and their names — not on directory iteration order, and not on any
 * ambiguity between a path ending and the next one starting.
 */
export function hashSources(files: readonly SourceFile[]): string {
  const digest = createHash('sha256');
  for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    digest.update(`${file.path.length}:${file.path}:${file.content.length}:`);
    digest.update(file.content);
  }
  return digest.digest('hex');
}

export type BuildState = 'fresh' | 'stale' | 'absent';

export interface BuildFreshness {
  state: BuildState;
  /** Why, in operator terms. Empty only when fresh. */
  reason: string;
  /** Whether a suite relying on these bytes may report a pass. */
  usable: boolean;
}

/**
 * Classifies built output against the sources it should have come from.
 *
 * `absent` is honest ("nothing was built") and lets a suite skip. `stale` is
 * NOT skippable: something was built, so a skip would read as "nothing to
 * check" when the truth is "the bytes disagree with the tree".
 */
export function describeBuildFreshness(input: {
  buildPresent: boolean;
  /** Hash recorded alongside the build, or null when it carries none. */
  stampHash: string | null;
  /** Hash of the sources as they are right now. */
  sourceHash: string;
}): BuildFreshness {
  if (!input.buildPresent) {
    return { state: 'absent', reason: 'no build output', usable: false };
  }
  if (!input.stampHash) {
    return {
      state: 'stale',
      reason: 'build output carries no source stamp, so it cannot be matched to the tree',
      usable: false,
    };
  }
  if (input.stampHash !== input.sourceHash) {
    return {
      state: 'stale',
      reason: `build output was produced from different sources (stamp ${input.stampHash.slice(0, 12)}…, sources ${input.sourceHash.slice(0, 12)}…)`,
      usable: false,
    };
  }
  return { state: 'fresh', reason: '', usable: true };
}

/** Extensions that end up in the bundle and therefore change its bytes. */
const BUILD_INPUT_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.css', '.html', '.json', '.svg']);

/** Directories never worth walking for build inputs. */
const SKIP_DIRECTORIES = new Set(['node_modules', 'dist', '.git', 'coverage']);

/**
 * Whether a file is a build input.
 *
 * Test files are excluded deliberately: they are not bundled, so they cannot
 * change the built bytes, and treating them as inputs would invalidate the
 * build every time a test was edited.
 */
export function isBuildInput(relPath: string): boolean {
  if (relPath.includes('.test.')) return false;
  const dot = relPath.lastIndexOf('.');
  return dot !== -1 && BUILD_INPUT_EXTENSIONS.has(relPath.slice(dot).toLowerCase());
}

/** Every build input under `dir`, as repo-relative POSIX paths. */
export function collectBuildInputs(root: string, dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRECTORIES.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) collectBuildInputs(root, full, out);
    else {
      const rel = relative(root, full).split(sep).join('/');
      if (isBuildInput(rel)) out.push(rel);
    }
  }
  return out;
}
