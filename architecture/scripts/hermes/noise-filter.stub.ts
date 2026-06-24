import path from 'node:path';

const IGNORE_PATTERNS = [
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'dist/',
  'build/',
  '.next/',
  'generated/',
  '.min.js',
  '.map',
];

export type FileChange = {
  file: string;
  additions: number;
  deletions: number;
  patch?: string;
};

export type DiffSummary = {
  ignoredFiles: string[];
  importantChanges: Array<{
    file: string;
    additions: number;
    deletions: number;
    riskTags: string[];
  }>;
  criticalFilesTouched: boolean;
  llmRequired: boolean;
};

export function summarizeDiff(files: FileChange[]): DiffSummary {
  const ignoredFiles: string[] = [];
  const importantChanges: DiffSummary['importantChanges'] = [];

  for (const f of files) {
    const normalized = f.file.replace(/\\/g, '/');
    const shouldIgnore = IGNORE_PATTERNS.some((p) => normalized.includes(p));

    if (shouldIgnore) {
      ignoredFiles.push(f.file);
      continue;
    }

    importantChanges.push({
      file: f.file,
      additions: f.additions,
      deletions: f.deletions,
      riskTags: inferRiskTags(f.file),
    });
  }

  const criticalFilesTouched = importantChanges.some((c) => c.riskTags.length > 0);
  const totalImportantLines = importantChanges.reduce((sum, c) => sum + c.additions + c.deletions, 0);

  return {
    ignoredFiles,
    importantChanges,
    criticalFilesTouched,
    llmRequired: criticalFilesTouched || totalImportantLines > 500,
  };
}

function inferRiskTags(file: string): string[] {
  const f = file.toLowerCase();
  const tags: string[] = [];

  if (f.includes('tenant')) tags.push('tenant');
  if (f.includes('branch')) tags.push('branch');
  if (f.includes('auth') || f.includes('middleware')) tags.push('auth');
  if (f.includes('payment')) tags.push('payment');
  if (f.includes('refund')) tags.push('refund');
  if (f.includes('stock') || f.includes('inventory')) tags.push('stock');
  if (f.includes('accounting') || f.includes('journal')) tags.push('accounting');
  if (f.includes('prisma') || path.basename(f) === 'schema.prisma') tags.push('schema');

  return tags;
}
