import { execFileSync } from 'child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'fs';
import { isAbsolute, relative, resolve, sep } from 'path';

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

function git(cwd: string, args: string[], timeout = 8000): string | null {
  try {
    if (!existsSync(cwd)) return null;
    return execFileSync('git', args, { cwd, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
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

  const target = base || 'HEAD';
  const cmd = base ? ['diff', '--shortstat', `${base}...HEAD`] : ['diff', '--shortstat', 'HEAD'];
  const output = git(repoRoot, cmd);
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

  const target = base || 'HEAD';
  const cmd = base ? ['diff', '--numstat', `${base}...HEAD`] : ['diff', '--numstat', 'HEAD'];
  const output = git(repoRoot, cmd);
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

  const args = ['diff', '--unified=3', '--no-color'];
  if (files && files.length) args.push('--', ...files);
  const output = git(repoRoot, args);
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
  const repoRoot = resolveRepo(cwd);
  if (!repoRoot) return null;

  const format = '%H\x01%h\x01%an\x01%ad\x01%s\x01%b\x01';
  const output = git(repoRoot, ['show', '--no-patch', '--format=' + format, hash]);
  if (!output) return null;

  const parts = output.split('\x01');
  const files = git(repoRoot, ['show', '--name-only', '--format=', hash]);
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

  const format = '%H\x01%h\x01%an\x01%ad\x01%s\x01%b\x01';
  const output = git(repoRoot, ['log', `-${limit}`, '--format=' + format]);
  if (!output) return [];

  const commits: RepoCommit[] = [];
  const entries = output.split('\n\n');
  for (const entry of entries) {
    if (!entry.trim()) continue;
    const parts = entry.split('\x01');
    commits.push({
      hash: parts[0] || '',
      shortHash: parts[1] || '',
      author: parts[2] || 'unknown',
      date: parts[3] || 'unknown',
      subject: parts[4] || '',
      body: parts[5] || '',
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
  if (!/^[0-9a-f]{7,64}$/i.test(revision)) {
    return { ok: false, error: 'invalid_git_revision:format' };
  }
  const repoRoot = resolveRepo(cwd);
  if (!repoRoot) return { ok: false, error: 'git_repository_not_found' };
  const output = git(repoRoot, ['rev-parse', '--verify', '--quiet', `${revision}^{commit}`], 8000);
  if (!output) return { ok: false, error: 'git_revision_not_found' };
  const resolved = output.trim();
  if (!/^[0-9a-f]{40}$/i.test(resolved)) {
    return { ok: false, error: 'git_revision_resolution_failed' };
  }
  return { ok: true, revision: resolved };
}

function resolveRepoFile(cwd: string, path: string): string | null {
  const repoRoot = resolveRepo(cwd);
  if (!repoRoot) return null;

  const fullPath = resolve(repoRoot, path);
  const rel = relative(repoRoot, fullPath);
  if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) return null;
  if (!existsSync(fullPath)) return null;

  try {
    const canonicalRoot = realpathSync(repoRoot);
    const canonicalPath = realpathSync(fullPath);
    const canonicalRel = relative(canonicalRoot, canonicalPath);
    return isAbsolute(canonicalRel)
      || canonicalRel === '..'
      || canonicalRel.startsWith(`..${sep}`)
      ? null
      : canonicalPath;
  } catch {
    return null;
  }
}

export function repoFileSize(cwd: string, path: string): number | null {
  const resolved = resolveRepoFile(cwd, path);
  if (!resolved) return null;
  try {
    const info = statSync(resolved);
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
}

export function repoReadFileBytes(cwd: string, path: string, maxBytes?: number): Buffer | null {
  const resolved = resolveRepoFile(cwd, path);
  if (!resolved) return null;
  try {
    if (maxBytes !== undefined) {
      const info = statSync(resolved);
      if (!info.isFile() || info.size > maxBytes) return null;
    }
    return readFileSync(resolved);
  } catch {
    return null;
  }
}

export function repoReadFile(cwd: string, path: string, maxBytes?: number): string | null {
  return repoReadFileBytes(cwd, path, maxBytes)?.toString('utf8') ?? null;
}

/** Current repository commit, resolved shell-free from symbolic HEAD. */
export function repoHead(cwd: string): string | null {
  const repoRoot = resolveRepo(cwd);
  if (!repoRoot) return null;
  const output = git(repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD'], 8000)?.trim();
  return output && /^[0-9a-f]{40}$/i.test(output) ? output : null;
}

export function repoSearch(cwd: string, query: string): Array<{ path: string; line: number; content: string }> | null {
  const repoRoot = resolveRepo(cwd);
  if (!repoRoot) return null;

  try {
    const output = execFileSync('git', ['grep', '-n', '-i', '-e', query], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 10000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const results: Array<{ path: string; line: number; content: string }> = [];
    for (const line of output.split('\n')) {
      if (!line) continue;
      const m = line.match(/^([^:]+):(\d+):(.*)$/);
      if (m) {
        results.push({ path: m[1], line: parseInt(m[2]), content: m[3] });
      }
    }
    return results;
  } catch {
    return [];
  }
}
