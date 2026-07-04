import { readFileSync, existsSync } from 'fs';
import { join, basename } from 'path';
import { repoListFiles } from '../security/repo-tools.js';

const DEFAULT_EXCLUDES = ['node_modules/', '.next/', 'dist/', 'build/', 'coverage/', '.git/'];
const DEFAULT_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.svelte', '.md', '.json'];

export interface ScanOptions {
  includePaths?: string[];
  targets?: string[];
  excludePaths?: string[];
  patterns?: string[];
  includeExtensions?: string[];
  maxFileChars?: number;
  maxFiles?: number;
}

export interface ScanScopeResult {
  cwd: string;
  requested: {
    targets: string[];
    includePaths: string[];
    excludePaths: string[];
    patterns: string[];
    includeExtensions: string[];
  };
  normalized: {
    includePaths: string[];
    excludePaths: string[];
    patterns: string[];
    includeExtensions: string[];
  };
  limits: {
    maxFileChars: number;
    maxFiles: number;
  };
  files: string[];
  skipped: Array<{ path: string; reason: string }>;
  diagnostics: string[];
}

function norm(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '');
}

function globToRegExp(pattern: string): RegExp {
  const input = norm(pattern).toLowerCase();
  let out = '^';
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    const next = input[i + 1];
    if (ch === '*' && next === '*') {
      out += '.*';
      i += 1;
    } else if (ch === '*') {
      out += '[^/]*';
    } else if (ch === '?') {
      out += '[^/]';
    } else {
      out += ch.replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
    }
  }
  return new RegExp(`${out}$`);
}

function matchesPattern(file: string, patterns: string[]): boolean {
  const f = norm(file).toLowerCase();
  const name = basename(f);
  return patterns.some((p) => {
    const pl = norm(p).toLowerCase();
    if (pl.includes('*') || pl.includes('?')) {
      const glob = globToRegExp(pl);
      return glob.test(f) || glob.test(name);
    }
    if (pl.includes('/')) return f === pl || f.includes(pl);
    return name.includes(pl) || f.includes(pl) || name === pl;
  });
}

function isExcluded(file: string, excludes: string[]): boolean {
  const f = norm(file);
  return excludes.some((x) => f.startsWith(norm(x)) || f.includes('/' + norm(x)));
}

function hasExtension(file: string, extensions: string[]): boolean {
  const f = norm(file);
  return extensions.some((ext) => f.endsWith(ext));
}

function buildFileBlock(cwd: string, file: string, maxFileChars: number): string {
  try {
    const content = readFileSync(join(cwd, file), 'utf8');
    const truncated = content.length > maxFileChars;
    return [`### ${file}`, content.slice(0, maxFileChars), truncated ? `[truncated: ${content.length - maxFileChars} chars omitted]` : ''].filter(Boolean).join('\n');
  } catch {
    return `### ${file}\n[unreadable]`;
  }
}

function looksLikeExplicitFiles(paths: string[]): boolean {
  return paths.length > 0 && paths.every((p) => /\.\w+$/.test(p) && !p.includes('*'));
}

function resolveExplicitFiles(cwd: string, paths: string[]): string[] {
  return paths.map(norm).filter((f) => existsSync(join(cwd, f)));
}

export function resolveScanScope(cwd: string, opts: ScanOptions): ScanScopeResult {
  const requestedTargets = (opts.targets || []).map(norm).filter(Boolean);
  const requestedIncludePaths = (opts.includePaths || []).map(norm).filter(Boolean);
  const requestedExcludePaths = (opts.excludePaths || []).map(norm).filter(Boolean);
  const requestedPatterns = (opts.patterns || []).map(norm).filter(Boolean);
  const extensions = opts.includeExtensions?.length ? opts.includeExtensions : DEFAULT_EXTENSIONS;
  const maxFileChars = opts.maxFileChars || 6000;
  const maxFiles = opts.maxFiles || 100;
  const diagnostics: string[] = [];
  const skipped: Array<{ path: string; reason: string }> = [];

  if (!existsSync(cwd)) {
    return {
      cwd,
      requested: { targets: requestedTargets, includePaths: requestedIncludePaths, excludePaths: requestedExcludePaths, patterns: requestedPatterns, includeExtensions: extensions },
      normalized: { includePaths: [], excludePaths: [], patterns: requestedPatterns, includeExtensions: extensions },
      limits: { maxFileChars, maxFiles },
      files: [],
      skipped,
      diagnostics: [`cwd not found: ${cwd}`],
    };
  }

  const includePaths = (requestedTargets.length ? requestedTargets : (requestedIncludePaths.length ? requestedIncludePaths : ['.'])).map(norm);
  const excludePaths = [...DEFAULT_EXCLUDES, ...requestedExcludePaths].map(norm);
  const patterns = requestedPatterns;
  let allFiles: string[];

  if (looksLikeExplicitFiles(includePaths)) {
    allFiles = resolveExplicitFiles(cwd, includePaths);
    for (const file of includePaths) {
      if (!existsSync(join(cwd, file))) skipped.push({ path: file, reason: 'not_found' });
    }
  } else {
    allFiles = (repoListFiles(cwd, includePaths) || []).map(norm);
    const explicitFallbacks = includePaths.filter((p) => /\.\w+$/.test(p) && !allFiles.includes(norm(p)));
    if (explicitFallbacks.length) {
      const resolved = resolveExplicitFiles(cwd, explicitFallbacks);
      allFiles.push(...resolved);
      for (const file of explicitFallbacks) {
        if (!resolved.includes(norm(file))) skipped.push({ path: file, reason: 'not_found' });
      }
    }
  }

  let files = allFiles.filter((f) => {
    const excluded = isExcluded(f, excludePaths);
    if (excluded) skipped.push({ path: f, reason: 'excluded' });
    return !excluded;
  }).filter((f) => {
    const allowed = hasExtension(f, extensions);
    if (!allowed) skipped.push({ path: f, reason: 'extension_filtered' });
    return allowed;
  });

  if (patterns.length > 0) {
    const before = files;
    files = files.filter((f) => matchesPattern(f, patterns));
    for (const file of before) {
      if (!files.includes(file)) skipped.push({ path: file, reason: 'pattern_filtered' });
    }
  }

  const selected = [...new Set(files)].slice(0, maxFiles);
  if (files.length > selected.length) diagnostics.push(`truncated files from ${files.length} to ${selected.length}`);
  if (!selected.length) diagnostics.push('no files matched scan scope');

  return {
    cwd,
    requested: { targets: requestedTargets, includePaths: requestedIncludePaths, excludePaths: requestedExcludePaths, patterns: requestedPatterns, includeExtensions: extensions },
    normalized: { includePaths, excludePaths, patterns, includeExtensions: extensions },
    limits: { maxFileChars, maxFiles },
    files: selected,
    skipped,
    diagnostics,
  };
}

export function scanProjectFiles(cwd: string, opts: ScanOptions): { files: string[]; evidence: string; scope: ScanScopeResult } {
  const scope = resolveScanScope(cwd, opts);
  const maxFileChars = opts.maxFileChars || 6000;
  const evidence = scope.files.map((f) => buildFileBlock(cwd, f, maxFileChars)).join('\n\n---\n\n');

  return { files: scope.files, evidence, scope };
}
