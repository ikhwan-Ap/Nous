import { readFileSync, existsSync, statSync } from 'fs';
import { join, basename } from 'path';
import { repoListFiles } from '../security/repo-tools.js';
import { extractSymbolOutline } from '../context/context-builder.js';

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
  cumulativeBudgetChars?: number;
  question?: string;
}

export type EvidenceManifestEntry = {
  path: string;
  requestedBy: 'target' | 'include_path' | 'pattern' | 'search';
  status: 'full' | 'summary' | 'truncated' | 'omitted' | 'unreadable' | 'not_found';
  originalChars?: number;
  includedChars?: number;
  chunks?: number;
  reason?: string;
};

export type ContextCompleteness = {
  complete: boolean;
  requestedFiles: number;
  fullFiles: number;
  summarizedFiles: number;
  truncatedFiles: number;
  omittedFiles: number;
  entries: EvidenceManifestEntry[];
};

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
  manifest: EvidenceManifestEntry[];
  completeness: ContextCompleteness;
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

type FileReadResult = { content: string; status: 'full' | 'summary' | 'truncated' | 'omitted' | 'unreadable'; originalChars: number; includedChars: number; manifest: EvidenceManifestEntry };

function extractRelevantChunks(content: string, question: string | undefined, maxChars: number): { text: string; chunks: number } {
  if (!question || content.length <= maxChars) return { text: content.slice(0, maxChars), chunks: 1 };
  const lines = content.split('\n');
  const terms = question.toLowerCase().split(/\s+/).filter((t) => t.length > 3).map((t) => t.replace(/[^a-z0-9_]/g, ''));
  if (!terms.length) return { text: content.slice(0, maxChars), chunks: 1 };

  const matchLines = new Set<number>();
  for (let i = 0; i < lines.length; i++) {
    const lower = lines[i].toLowerCase();
    if (terms.some((t) => lower.includes(t))) {
      for (let j = Math.max(0, i - 5); j <= Math.min(lines.length - 1, i + 15); j++) matchLines.add(j);
    }
  }

  const outline = extractSymbolOutline(content, '');
  const outlineLines = outline.split('\n').map((l) => {
    const m = l.match(/^L(\d+):/);
    return m ? parseInt(m[1], 10) - 1 : -1;
  }).filter((n) => n >= 0);
  for (const n of outlineLines) {
    for (let j = n; j <= Math.min(lines.length - 1, n + 2); j++) matchLines.add(j);
  }

  if (!matchLines.size) return { text: content.slice(0, maxChars), chunks: 1 };

  const sorted = [...matchLines].sort((a, b) => a - b);
  const chunks: string[] = [];
  let prevEnd = -2;
  for (const lineNum of sorted) {
    if (lineNum > prevEnd + 1) {
      chunks.push(`--- lines ${lineNum + 1}-${Math.min(lineNum + 20, lines.length)} ---`);
    }
    chunks.push(lines[lineNum]);
    prevEnd = lineNum;
  }

  let text = `## Symbol Outline\n${outline}\n\n## Relevant Chunks\n${chunks.join('\n')}`;
  if (text.length > maxChars) text = text.slice(0, maxChars) + '\n[truncated within chunk budget]';
  return { text, chunks: chunks.filter((c) => !c.startsWith('---')).length > 0 ? Math.ceil(chunks.length / 20) : 1 };
}

function buildFileBlockAdaptive(cwd: string, file: string, maxFileChars: number, budgetRemaining: number, question?: string): FileReadResult {
  const filePath = join(cwd, file);
  let content: string;
  try {
    content = readFileSync(filePath, 'utf8');
  } catch {
    return { content: `### ${file}\n[unreadable]`, status: 'unreadable', originalChars: 0, includedChars: 0, manifest: { path: file, requestedBy: 'target', status: 'unreadable', reason: 'readFileSync failed' } };
  }

  const originalChars = content.length;
  const effectiveBudget = Math.min(maxFileChars, budgetRemaining);
  if (effectiveBudget <= 0) {
    return { content: `### ${file}\n[omitted: budget exhausted]`, status: 'omitted' as const, originalChars, includedChars: 0, manifest: { path: file, requestedBy: 'target', status: 'omitted', originalChars, includedChars: 0, reason: 'cumulative budget exhausted' } };
  }

  if (originalChars <= effectiveBudget) {
    return { content: `### ${file}\n${content}`, status: 'full', originalChars, includedChars: originalChars, manifest: { path: file, requestedBy: 'target', status: 'full', originalChars, includedChars: originalChars } };
  }

  const { text, chunks } = extractRelevantChunks(content, question, effectiveBudget);
  const status: 'summary' | 'truncated' = chunks > 1 ? 'summary' : 'truncated';
  const marker = `[truncated: ${originalChars - text.length} chars omitted]`;
  return { content: `### ${file}\n${text}\n${marker}`, status, originalChars, includedChars: text.length, manifest: { path: file, requestedBy: 'target', status, originalChars, includedChars: text.length, chunks, reason: `file ${originalChars} chars > budget ${effectiveBudget}` } };
}

function looksLikeExplicitFiles(paths: string[]): boolean {
  return paths.length > 0 && paths.every((p) => /\.\w+$/.test(p) && !p.includes('*'));
}

function buildCompleteness(manifest: EvidenceManifestEntry[]): ContextCompleteness {
  const requestedFiles = manifest.length;
  const fullFiles = manifest.filter((e) => e.status === 'full').length;
  const summarizedFiles = manifest.filter((e) => e.status === 'summary').length;
  const truncatedFiles = manifest.filter((e) => e.status === 'truncated').length;
  const omittedFiles = manifest.filter((e) => e.status === 'omitted' || e.status === 'unreadable' || e.status === 'not_found').length;
  // Truncated/summarized evidence is incomplete — never report complete:true for silent PASS.
  const complete = truncatedFiles === 0 && summarizedFiles === 0 && omittedFiles === 0;
  return { complete, requestedFiles, fullFiles, summarizedFiles, truncatedFiles, omittedFiles, entries: manifest };
}

function emptyCompleteness(): ContextCompleteness {
  return { complete: true, requestedFiles: 0, fullFiles: 0, summarizedFiles: 0, truncatedFiles: 0, omittedFiles: 0, entries: [] };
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
      manifest: [],
      completeness: emptyCompleteness(),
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

  const explicitSet = new Set(requestedTargets.map(norm));
  const explicitFiles = [...new Set(files)].filter((f) => explicitSet.has(f));
  const searchFiles = [...new Set(files)].filter((f) => !explicitSet.has(f));

  const explicitSelected = explicitFiles;
  const searchSelected = searchFiles.slice(0, Math.max(0, maxFiles - explicitSelected.length));
  const selected = [...explicitSelected, ...searchSelected];
  if (searchFiles.length > searchSelected.length) diagnostics.push(`search files truncated from ${searchFiles.length} to ${searchSelected.length} (explicit targets preserved)`);
  if (!selected.length) diagnostics.push('no files matched scan scope');

  return {
    cwd,
    requested: { targets: requestedTargets, includePaths: requestedIncludePaths, excludePaths: requestedExcludePaths, patterns: requestedPatterns, includeExtensions: extensions },
    normalized: { includePaths, excludePaths, patterns, includeExtensions: extensions },
    limits: { maxFileChars, maxFiles },
    files: selected,
    skipped,
    diagnostics,
    manifest: [],
    completeness: emptyCompleteness(),
  };
}

export function scanProjectFiles(cwd: string, opts: ScanOptions): {
  files: string[];
  evidence: string;
  scope: ScanScopeResult;
  manifest: EvidenceManifestEntry[];
  completeness: ContextCompleteness;
  fileBlocks: Array<{ path: string; content: string; status: EvidenceManifestEntry['status'] }>;
} {
  const scope = resolveScanScope(cwd, opts);
  const maxFileChars = opts.maxFileChars || 6000;
  const cumulativeBudget = opts.cumulativeBudgetChars || scope.files.length * maxFileChars;
  const question = opts.question;
  const manifest: EvidenceManifestEntry[] = [];

  const explicitSet = new Set((opts.targets || []).map(norm));
  const ordered = [...scope.files].sort((a, b) => {
    const aExplicit = explicitSet.has(norm(a)) ? 0 : 1;
    const bExplicit = explicitSet.has(norm(b)) ? 0 : 1;
    return aExplicit - bExplicit;
  });

  let budgetRemaining = cumulativeBudget;
  const blocks: string[] = [];
  const fileBlocks: Array<{ path: string; content: string; status: EvidenceManifestEntry['status'] }> = [];

  for (const file of ordered) {
    const requestedBy: EvidenceManifestEntry['requestedBy'] = explicitSet.has(norm(file)) ? 'target' : 'search';
    const result = buildFileBlockAdaptive(cwd, file, maxFileChars, budgetRemaining, question);
    blocks.push(result.content);
    budgetRemaining -= result.includedChars;
    const entry = { ...result.manifest, path: file, requestedBy };
    manifest.push(entry);
    fileBlocks.push({ path: file, content: result.content, status: result.status });
  }

  for (const skip of scope.skipped) {
    if (skip.reason === 'not_found' && explicitSet.has(norm(skip.path))) {
      manifest.push({ path: skip.path, requestedBy: 'target', status: 'not_found', reason: 'file does not exist' });
      fileBlocks.push({ path: skip.path, content: `### ${skip.path}\n[not_found]`, status: 'not_found' });
    }
  }

  const evidence = blocks.join('\n\n---\n\n');
  const completeness = buildCompleteness(manifest);

  return { files: scope.files, evidence, scope: { ...scope, manifest, completeness }, manifest, completeness, fileBlocks };
}
