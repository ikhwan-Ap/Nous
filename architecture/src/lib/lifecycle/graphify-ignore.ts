import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { resolveGraphifyIgnore } from '../integrations/graphify-stack-detect.js';

/**
 * Directories the staging copy never descends into.
 *
 * This is a containment boundary, not a speed tweak. `snapshotSource` reads
 * every file it reaches into memory and rewrites it into staging, so a
 * directory left off this list costs the walk twice over. The build/vendor
 * names are structural noise; `.claude` and `projects` are host state — the
 * former contains agent scratch and, under `worktrees/`, entire nested
 * checkouts of this same repository, which made the walk re-enter the tree it
 * had just copied. Measured on the real checkout, they were 17,447 of 18,335
 * walked files (95%) against roughly 700 files of actual product source, and
 * the copy alone outran the prepare timeout — surfacing as the flattened
 * `graphify_prepare_failed` with no indication of where the time went.
 *
 * Matching is by basename at every depth, so a nested `.claude` inside a
 * worktree is excluded on the same rule as the top-level one.
 */
const SNAPSHOT_EXCLUDES = new Set([
  'node_modules', '.git', 'vendor', 'dist', 'build', '.graphify', '.engram', 'graphify-out',
  '.claude', 'projects',
]);

// Graphify-compatible ignore handling: same gitignore-line parsing and
// basename/path matching semantics as @sentropic/graphify's detect walker.
// Fingerprint files must honor .graphifyignore exactly the way detect does.

function matchGlob(text: string, pattern: string): boolean {
  const regex = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${regex}$`).test(text);
}

function matchesIgnorePattern(rel: string, name: string, pattern: string, anchored: boolean): boolean {
  const parts = rel.split('/');
  if (matchGlob(rel, pattern)) return true;
  if (!anchored && matchGlob(name, pattern)) return true;
  for (let i = 0; i < parts.length; i += 1) {
    if (!anchored && matchGlob(parts[i], pattern)) return true;
    if (matchGlob(parts.slice(0, i + 1).join('/'), pattern)) return true;
  }
  return false;
}

export type IgnoreRule = { pattern: string; negated: boolean; dirOnly: boolean; anchored: boolean };

function parseIgnoreLine(raw: string): IgnoreRule | null {
  const line = raw.trim();
  if (!line || line.startsWith('#')) return null;
  const negated = line.startsWith('!');
  const body = negated ? line.slice(1) : line;
  // Graphify 0.17.1 anchors a leading slash to the source root; capture it
  // before the slash-stripping below so /index.ts excludes only root index.ts.
  const anchored = body.startsWith('/');
  const dirOnly = body.endsWith('/');
  const pattern = body.replace(/^\/+|\/+$/g, '');
  if (!pattern) return null;
  return { pattern, negated, dirOnly, anchored };
}

export function loadIgnoreRules(ignoreBytes: Buffer): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const raw of ignoreBytes.toString('utf8').split(/\r?\n/)) {
    const parsed = parseIgnoreLine(raw);
    if (parsed) rules.push(parsed);
  }
  return rules;
}

function isIgnoredRel(rel: string, rules: IgnoreRule[]): boolean {
  if (rules.length === 0) return false;
  const name = rel.split('/').pop() ?? rel;
  let ignored = false;
  for (const rule of rules) {
    const anchored = rule.anchored;
    if (matchesIgnorePattern(rel, name, rule.pattern, anchored)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

/**
 * Walk `sourceRoot` into `stagingDir`, honoring caller-resolved ignore rules.
 *
 * `rules` is required: this function has no `nousRoot` in scope, so any default
 * it computed could only reach ladder rung 1 (the project-owned `.graphifyignore`)
 * and would silently disagree with the rung-2/3/4 preset the caller resolved.
 * Callers own the full ladder — see `loadIgnoreBytes` + `loadIgnoreRules`.
 */
export function snapshotSource(
  sourceRoot: string,
  stagingDir: string,
  rules: IgnoreRule[],
): Array<{ relPath: string; bytes: Buffer }> {
  const files: Array<{ relPath: string; bytes: Buffer }> = [];
  const hasNegation = rules.some((r) => r.negated);
  const walk = (abs: string, rel: string) => {
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (SNAPSHOT_EXCLUDES.has(entry.name)) continue;
      const childAbs = join(abs, entry.name);
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (isIgnoredRel(childRel, rules) && !hasNegation) continue;
        walk(childAbs, childRel);
      } else if (entry.isFile()) {
        if (isIgnoredRel(childRel, rules)) continue;
        try {
          const bytes = readFileSync(childAbs);
          files.push({ relPath: childRel.replace(/\\/g, '/'), bytes });
          const dest = join(stagingDir, childRel);
          mkdirSync(dirname(dest), { recursive: true });
          writeFileSync(dest, bytes);
        } catch {
          /* skip unreadable */
        }
      }
    }
  };
  walk(sourceRoot, '');
  return files;
}

/**
 * Ignore bytes for the prepare fingerprint, selected through the one ladder the
 * HTTP build path also uses (project file > profile.stack > auto-detect >
 * default). Sharing `resolveGraphifyIgnore` is what makes identical source +
 * profile select the identical ignore source on both paths; a second local
 * ladder here is exactly the drift this reuse removes.
 *
 * Scope: this returns the selected file's raw bytes. It deliberately does NOT
 * reproduce `writeStagingGraphifyIgnore`'s staging transform (utf8 re-join,
 * trailing-newline normalization, appended `profile.extraIgnore[]` block) —
 * that transform exists to author a staging `.graphifyignore` for the Graphify
 * CLI, and only the worker computes a prepare fingerprint. Parity here is
 * ladder selection, not byte-equality with that staged artifact.
 */
export function loadIgnoreBytes(sourceRoot: string, nousRoot: string, profileStack?: string | null): Buffer {
  const resolution = resolveGraphifyIgnore(nousRoot, sourceRoot, profileStack ?? null);
  const path = resolution.projectIgnore ? join(sourceRoot, '.graphifyignore') : resolution.presetUsed;
  if (!path) return Buffer.alloc(0);
  try { return readFileSync(path); } catch { return Buffer.alloc(0); }
}
