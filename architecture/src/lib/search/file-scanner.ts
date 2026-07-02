import { readFileSync, existsSync } from 'fs';
import { join, basename } from 'path';
import { repoListFiles } from '../security/repo-tools.js';

const DEFAULT_EXCLUDES = ['node_modules/', '.next/', 'dist/', 'build/', 'coverage/', '.git/'];
const DEFAULT_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.md', '.json'];

export interface ScanOptions {
  includePaths?: string[];
  excludePaths?: string[];
  patterns?: string[];
  includeExtensions?: string[];
  maxFileChars?: number;
  maxFiles?: number;
}

function norm(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '');
}

function matchesPattern(file: string, patterns: string[]): boolean {
  const f = norm(file).toLowerCase();
  const name = basename(f);
  return patterns.some((p) => {
    const pl = p.toLowerCase();
    if (pl.includes('/') || pl.startsWith('*.')) {
      return f.includes(pl.replace(/^\*\//, ''));
    }
    return name.includes(pl) || name === pl;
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
    return [`### ${file}`, content.slice(0, maxFileChars)].join('\n');
  } catch {
    return `### ${file}\n[unreadable]`;
  }
}

export function scanProjectFiles(cwd: string, opts: ScanOptions): { files: string[]; evidence: string } {
  if (!existsSync(cwd)) {
    return { files: [], evidence: '' };
  }
  const includePaths = (opts.includePaths?.length ? opts.includePaths : ['.']).map(norm);
  const excludePaths = [...DEFAULT_EXCLUDES, ...(opts.excludePaths || [])].map(norm);
  const patterns = opts.patterns?.length ? opts.patterns : [];
  const extensions = opts.includeExtensions?.length ? opts.includeExtensions : DEFAULT_EXTENSIONS;
  const maxFileChars = opts.maxFileChars || 6000;
  const maxFiles = opts.maxFiles || 100;

  const allFiles = (repoListFiles(cwd, includePaths) || []).map(norm);
  let files = allFiles
    .filter((f) => !isExcluded(f, excludePaths))
    .filter((f) => hasExtension(f, extensions));

  if (patterns.length > 0) {
    files = files.filter((f) => matchesPattern(f, patterns));
  }

  const selected = files.slice(0, maxFiles);
  const evidence = selected.map((f) => buildFileBlock(cwd, f, maxFileChars)).join('\n\n---\n\n');

  return { files: selected, evidence };
}
