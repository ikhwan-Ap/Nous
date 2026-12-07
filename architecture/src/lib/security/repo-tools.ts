import { execFileSync } from 'child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'fs';
import { isAbsolute, relative, resolve, sep } from 'path';
import { looksLikeSecretPath, redactSecrets } from './redaction.js';

export type RepoStatus = {
  branch: string;
  ahead: number;
  behind: number;
  modified: number;
  staged: number;
  untracked: number;
  clean: boolean;
};

export type RepoDiffStat = {
  insertions: number;
  deletions: number;
  files: number;
};

export type RepoDiffFile = {
  path: string;
  status: string;
  insertions: number;
  deletions: number;
};

export type RepoDiffHunk = {
  path: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
};

export type RepoCommit = {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  subject: string;
  body: string;
  files: string[];
};

const SAFE_GIT_FLAGS = [
  '-c', 'core.fsmonitor=false',
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'protocol.allow=never',
] as const;

const GIT_HASH_RE = /^[0-9a-f]{7,64}$/i;
const GIT_COMMIT_SHA_RE = /^[0-9a-f]{40,64}$/i;

function git(cwd: string, args: string[], timeout = 8000): string | null {
  try {
    if (!existsSync(cwd)) return null;
    return execFileSync('git', [...SAFE_GIT_FLAGS, ...args], {
      cwd,
      encoding: 'utf8',
      timeout,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
    });
  } catch {
    return null;
  }
}

function isValidGitHash(hash: string): boolean {
  if (!hash || hash.startsWith('-')) return false;
  return GIT_HASH_RE.test(hash);
}

function resolveCommitish(repoRoot: string, base: string): string | null {
  if (!base || base.startsWith('-') || /[\x00-\x1f\x7f\s]/.test(base)) {
    return null;
  }
  const out = git(repoRoot, [
    'rev-parse', '--verify', '--quiet', '--end-of-options', `${base}^{commit}`,
  ]);
  const resolved = out?.trim() ?? '';
  return GIT_COMMIT_SHA_RE.test(resolved) ? resolved : null;
}

function clampCommitLimit(limit: unknown): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return 10;
  const int = Math.trunc(limit);
  if (int < 1) return 1;
  if (int > 50) return 50;
  return int;
}

function gitRepoRoot(cwd: string): string | null {
  const out = git(cwd, ['rev-parse', '--show-toplevel']);
  return out ? out.trim() : null;
}

function resolveRepo(cwd: string): string | null {
  return gitRepoRoot(cwd);
}

export function repoListFiles(cwd: string, includePaths: string[] = ['.']): string[] {
  const repoRoot = resolveRepo(cwd) || cwd;
  const args = ['ls-files', '--', ...includePaths];
  const output = git(repoRoot, args, 10000);
  if (!output) return [];
  return output.split('\n').filter(Boolean);
}

export function repoStatus(cwd: string): RepoStatus | null {
  const repoRoot = resolveRepo(cwd);
  if (!repoRoot) return null;

  const status = git(repoRoot, ['status', '--porcelain=v1', '--branch']);
  if (!status) return null;

  let branch = 'unknown';
  let ahead = 0;
  let behind = 0;
  let modified = 0;
  let staged = 0;
  let untracked = 0;

  for (const line of status.split('\n')) {
    if (!line) continue;
    if (line.startsWith('##')) {
      const m = line.match(/^##\s+([^\s.]+)(?:\.\.\.([^\s]+)\s*\[\s*ahead\s*(\d+),\s*behind\s*(\d+)\s*\])?/);
      if (m) {
        branch = m[1];
        if (m[3]) ahead = parseInt(m[3]);
        if (m[4]) behind = parseInt(m[4]);
      }
      continue;
    }
    const code = line.slice(0, 2);
    if (code.includes('?')) {
      untracked++;
    } else if (code[0] !== ' ' && code[0] !== '?') {
      staged++;
    } else if (code[1] !== ' ' && code[1] !== '?') {
      modified++;
    }
  }

  return { branch, ahead, behind, modified, staged, untracked, clean: modified === 0 && staged === 0 && untracked === 0 };
}

export function repoDiffStat(cwd: string, base?: string): RepoDiffStat | null {
  const repoRoot = resolveRepo(cwd);
  if (!repoRoot) return null;

  let revArg = 'HEAD';
  if (base !== undefined && base !== '') {
    const resolvedBase = resolveCommitish(repoRoot, base);
    if (!resolvedBase) return null;
    revArg = `${resolvedBase}...HEAD`;
  }

  const output = git(repoRoot, [
    'diff', '--no-ext-diff', '--no-textconv', '--shortstat', '--end-of-options', revArg, '--',
  ]);
  if (output === null) return null;
  if (!output) return { insertions: 0, deletions: 0, files: 0 };

  const m = output.match(/(\d+)\s+files?\s+changed(?:,\s+(\d+)\s+insertions?\(\+\))?(?:,\s+(\d+)\s+deletions?\(-\))?/);
  if (!m) return { insertions: 0, deletions: 0, files: 0 };

  return {
    files: parseInt(m[1]),
    insertions: m[2] ? parseInt(m[2]) : 0,
    deletions: m[3] ? parseInt(m[3]) : 0,
  };
}

export function repoDiffFiles(cwd: string, base?: string): RepoDiffFile[] | null {
  const repoRoot = resolveRepo(cwd);
  if (!repoRoot) return null;

  let revArg = 'HEAD';
  if (base !== undefined && base !== '') {
    const resolvedBase = resolveCommitish(repoRoot, base);
    if (!resolvedBase) return null;
    revArg = `${resolvedBase}...HEAD`;
  }

  const output = git(repoRoot, [
    'diff', '--no-ext-diff', '--no-textconv', '--numstat', '--end-of-options', revArg, '--',
  ]);
  if (output === null) return null;
  if (!output) return [];

  const files: RepoDiffFile[] = [];
  for (const line of output.split('\n')) {
    if (!line) continue;
    const parts = line.split('\t');
    if (parts.length >= 3) {
      const insertions = parts[0] === '-' ? 0 : parseInt(parts[0]) || 0;
      const deletions = parts[1] === '-' ? 0 : parseInt(parts[1]) || 0;
      const path = parts[2];
      files.push({ path, status: 'M', insertions, deletions });
    }
  }
  return files;
}

export function repoDiffHunks(cwd: string, files?: string[], maxLines = 200): RepoDiffHunk[] | null {
  const repoRoot = resolveRepo(cwd);
  if (!repoRoot) return null;

  const args = ['diff', '--no-ext-diff', '--no-textconv', '--unified=3', '--no-color', '--end-of-options'];
  if (files && files.length) args.push('--', ...files);
  const output = git(repoRoot, args);
  if (output === null) return null;
  if (!output) return [];

  const hunks: RepoDiffHunk[] = [];
  let currentPath = '';
  let currentLines: string[] = [];
  let currentHunk: { oldStart: number; oldLines: number; newStart: number; newLines: number } | null = null;

  const flushHunk = () => {
    if (currentHunk && currentLines.length && currentPath) {
      hunks.push({
        path: currentPath,
        ...currentHunk,
        lines: currentLines.slice(0, maxLines),
      });
    }
    currentHunk = null;
    currentLines = [];
  };

  for (const line of output.split('\n')) {
    if (line.startsWith('diff --git')) {
      flushHunk();
      const m = line.match(/diff --git a\/(\S+) b\//);
      currentPath = m ? m[1] : '';
    } else if (line.startsWith('@@')) {
      flushHunk();
      const m = line.match(/@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (m) {
        currentHunk = {
          oldStart: parseInt(m[1]),
          oldLines: m[2] ? parseInt(m[2]) : 1,
          newStart: parseInt(m[3]),
          newLines: m[4] ? parseInt(m[4]) : 1,
        };
      }
    } else if (currentHunk) {
      currentLines.push(line);
      if (currentLines.length >= maxLines) {
        flushHunk();
      }
    }
  }
  flushHunk();

  return hunks;
}

export function repoShowCommit(cwd: string, hash: string): RepoCommit | null {
  if (!isValidGitHash(hash)) return null;
  const repoRoot = resolveRepo(cwd);
  if (!repoRoot) return null;

  const format = '%H\x01%h\x01%an\x01%ad\x01%s\x01%b\x01';
  const output = git(repoRoot, [
    'show', '--no-ext-diff', '--no-textconv', '--no-patch', '--format=' + format, '--end-of-options', hash, '--',
  ]);
  if (!output) return null;

  const parts = output.split('\x01');
  const files = git(repoRoot, [
    'show', '--no-ext-diff', '--no-textconv', '--name-only', '--format=', '--end-of-options', hash, '--',
  ]);
  const fileList = files ? files.split('\n').filter(Boolean) : [];

  return {
    hash: parts[0] || hash,
    shortHash: parts[1] || hash.substring(0, 7),
    author: parts[2] || 'unknown',
    date: parts[3] || 'unknown',
    subject: parts[4] || '',
    body: parts[5] || '',
    files: fileList,
  };
}

export function repoRecentCommits(cwd: string, limit = 10): RepoCommit[] | null {
  const repoRoot = resolveRepo(cwd);
  if (!repoRoot) return null;

  const safeLimit = clampCommitLimit(limit);
  const format = '%H\x01%h\x01%an\x01%ad\x01%s\x01%b\x1e';
  const output = git(repoRoot, [
    'log', '--no-ext-diff', '--no-textconv', '-n', String(safeLimit), '--format=' + format, '--end-of-options',
  ]);
  if (!output) return [];

  const commits: RepoCommit[] = [];
  for (const rawEntry of output.split('\x1e')) {
    const entry = rawEntry.replace(/^\r?\n/, '');
    if (!entry.trim()) continue;
    const parts = entry.split('\x01');
    commits.push({
      hash: parts[0] || '',
      shortHash: parts[1] || '',
      author: parts[2] || 'unknown',
      date: parts[3] || 'unknown',
      subject: parts[4] || '',
      body: (parts[5] || '').trim(),
      files: [],
    });
  }
  return commits;
}

/**
 * Bounded, read-only git revision inspection. No shell interpolation: the
 * revision is validated first and passed as a single argv element, never
 * through a shell string. No network access is used.
 */
export function resolveGitRevision(
  cwd: string,
  revision: string,
): { ok: true; revision: string } | { ok: false; error: string } {
  if (!isValidGitHash(revision)) {
    return { ok: false, error: 'invalid_git_revision:format' };
  }
  const repoRoot = resolveRepo(cwd);
  if (!repoRoot) return { ok: false, error: 'git_repository_not_found' };
  const output = git(repoRoot, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${revision}^{commit}`], 8000);
  if (!output) return { ok: false, error: 'git_revision_not_found' };
  const resolved = output.trim();
  if (!/^[0-9a-f]{40}$/i.test(resolved)) {
    return { ok: false, error: 'git_revision_resolution_failed' };
  }
  return { ok: true, revision: resolved };
}

type ResolvedRepoFile =
  | { ok: true; path: string; canonicalRel: string }
  | { ok: false; reason: 'blocked_secret_path' | 'not_found' | 'outside_repo' };

function resolveRepoFile(cwd: string, path: string, knownRepoRoot?: string): ResolvedRepoFile {
  const repoRoot = knownRepoRoot ?? resolveRepo(cwd);
  if (!repoRoot) return { ok: false, reason: 'outside_repo' };

  const fullPath = resolve(repoRoot, path);
  const rel = relative(repoRoot, fullPath);
  if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) {
    return { ok: false, reason: 'outside_repo' };
  }
  const normalizedRel = rel.replace(/\\/g, '/');
  if (looksLikeSecretPath(normalizedRel)) {
    return { ok: false, reason: 'blocked_secret_path' };
  }
  if (!existsSync(fullPath)) return { ok: false, reason: 'not_found' };

  try {
    const canonicalRoot = realpathSync(repoRoot);
    const canonicalPath = realpathSync(fullPath);
    const canonicalRel = relative(canonicalRoot, canonicalPath).replace(/\\/g, '/');
    if (isAbsolute(canonicalRel) || canonicalRel === '..' || canonicalRel.startsWith('../')) {
      return { ok: false, reason: 'outside_repo' };
    }
    if (looksLikeSecretPath(canonicalRel)) {
      return { ok: false, reason: 'blocked_secret_path' };
    }
    return { ok: true, path: canonicalPath, canonicalRel };
  } catch {
    return { ok: false, reason: 'not_found' };
  }
}

export function repoFileSize(cwd: string, path: string): number | null {
  const resolved = resolveRepoFile(cwd, path);
  if (!resolved.ok) return null;
  try {
    const info = statSync(resolved.path);
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
}

export function repoReadFileBytes(cwd: string, path: string, maxBytes?: number): Buffer | null {
  const resolved = resolveRepoFile(cwd, path);
  if (!resolved.ok) return null;
  try {
    if (maxBytes !== undefined) {
      const info = statSync(resolved.path);
      if (!info.isFile() || info.size > maxBytes) return null;
    }
    return readFileSync(resolved.path);
  } catch {
    return null;
  }
}

export type RepoReadFileGuardedResult =
  | { ok: true; content: string }
  | { ok: false; reason: 'blocked_secret_path' | 'not_found' | 'outside_repo' | 'too_large' | 'unreadable' };

export function repoReadFileGuarded(
  cwd: string,
  path: string,
  maxBytes?: number,
): RepoReadFileGuardedResult {
  const resolved = resolveRepoFile(cwd, path);
  if (!resolved.ok) return resolved;
  try {
    const info = statSync(resolved.path);
    if (!info.isFile()) return { ok: false, reason: 'not_found' };
    if (maxBytes !== undefined && info.size > maxBytes) {
      return { ok: false, reason: 'too_large' };
    }
    return { ok: true, content: readFileSync(resolved.path, 'utf8') };
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
}

export function repoReadFile(cwd: string, path: string, maxBytes?: number): string | null {
  return repoReadFileBytes(cwd, path, maxBytes)?.toString('utf8') ?? null;
}

/** Current repository commit, resolved shell-free from symbolic HEAD. */
export function repoHead(cwd: string): string | null {
  const repoRoot = resolveRepo(cwd);
  if (!repoRoot) return null;
  const output = git(repoRoot, ['rev-parse', '--verify', '--quiet', '--end-of-options', 'HEAD'], 8000)?.trim();
  return output && /^[0-9a-f]{40}$/i.test(output) ? output : null;
}

export function repoSearch(cwd: string, query: string): Array<{ path: string; line: number; content: string }> | null {
  const repoRoot = resolveRepo(cwd);
  if (!repoRoot) return null;

  const output = git(repoRoot, ['grep', '-n', '-i', '--no-textconv', '-e', query, '--'], 10000);
  if (!output) return [];

  const results: Array<{ path: string; line: number; content: string }> = [];
  const allowedCache = new Map<string, boolean>();
  for (const line of output.split('\n')) {
    if (!line) continue;
    const m = line.match(/^([^:]+):(\d+):(.*)$/);
    if (!m) continue;
    const hitPath = m[1];
    let allowed = allowedCache.get(hitPath);
    if (allowed === undefined) {
      allowed = !looksLikeSecretPath(hitPath) && resolveRepoFile(repoRoot, hitPath, repoRoot).ok;
      allowedCache.set(hitPath, allowed);
    }
    if (!allowed) continue;
    results.push({
      path: hitPath,
      line: parseInt(m[2], 10),
      content: redactSecrets(m[3]).redacted,
    });
  }
  return results;
}
