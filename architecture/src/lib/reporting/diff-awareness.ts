import { execFileSync } from 'child_process';

export type DiffEntry = { path: string; status: string; riskTags: string[] };
export type RecentCommit = { sha: string; subject: string };
export type DiffState = {
  available: boolean;
  branch: string;
  modified: DiffEntry[];
  untracked: string[];
  recentCommits: RecentCommit[];
};

export type DiffLoopKind = 'clean' | 'adjustment' | 'revisi';
export type DiffLoopClassification = {
  kind: DiffLoopKind;
  feedbackType: 'confirmation' | 'correction' | 'challenge';
  signal: string;
  confidence: number;
  reasons: string[];
  files: string[];
};

const RISK_PATTERNS: Array<{ re: RegExp; tag: string }> = [
  { re: /(auth|role\.seed|permissions?\.json|rbac)/i, tag: 'P-005' },
  { re: /(payment|billing|tax|fee|refund)/i, tag: 'P-007' },
  { re: /(stock|inventory|stockbalance|product\.stock)/i, tag: 'P-009' },
  { re: /(tenant|branch|scopeassignment)/i, tag: 'P-004' },
  { re: /(notification|whatsapp|telegram)/i, tag: 'P-008' },
  { re: /schema\.prisma$/i, tag: 'MIGRATION' },
  { re: /final_decision\//i, tag: 'CANONICAL' },
];

function riskTagsFor(path: string): string[] {
  return RISK_PATTERNS.filter((p) => p.re.test(path)).map((p) => p.tag);
}

function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

export function readDiffState(cwd: string, maxItems = 40): DiffState {
  const empty: DiffState = { available: false, branch: 'unknown', modified: [], untracked: [], recentCommits: [] };
  const status = git(cwd, ['status', '--porcelain=v1', '--branch']);
  if (status === null) return empty;

  let branch = 'unknown';
  const modified: DiffEntry[] = [];
  const untracked: string[] = [];
  for (const line of status.split('\n')) {
    if (!line) continue;
    if (line.startsWith('##')) {
      const m = line.match(/^##\s+([^\s.]+)/);
      if (m) branch = m[1];
      continue;
    }
    const code = line.slice(0, 2);
    const path = line.slice(3).trim();
    if (!path) continue;
    if (code.includes('?')) {
      if (untracked.length < maxItems) untracked.push(path);
      continue;
    }
    if (modified.length < maxItems) modified.push({ path, status: code.trim(), riskTags: riskTagsFor(path) });
  }

  const log = git(cwd, ['log', '-10', '--pretty=format:%h\u0001%s']);
  const recentCommits: RecentCommit[] = [];
  if (log) {
    for (const line of log.split('\n')) {
      const [sha, subject] = line.split('\u0001');
      if (sha) recentCommits.push({ sha, subject: subject || '' });
    }
  }

  return { available: true, branch, modified, untracked, recentCommits };
}

export function diffRiskSummary(state: DiffState): string[] {
  const tags = new Set<string>();
  for (const entry of state.modified) for (const tag of entry.riskTags) tags.add(tag);
  return [...tags];
}

export function classifyDiffLoop(state: DiffState): DiffLoopClassification {
  const files = [...state.modified.map((entry) => entry.path), ...state.untracked];
  if (!state.available || files.length === 0) {
    return { kind: 'clean', feedbackType: 'confirmation', signal: 'diff_clean', confidence: state.available ? 95 : 50, reasons: [state.available ? 'working tree clean' : 'git state unavailable'], files: [] };
  }

  const highRisk = state.modified.filter((entry) => entry.riskTags.length > 0);
  const deletedOrRenamed = state.modified.filter((entry) => /D|R/.test(entry.status));
  const sourceChanges = files.filter((path) => /\.(ts|tsx|js|jsx|php|sql|prisma)$/i.test(path));
  const docsOnly = sourceChanges.length === 0;

  if (highRisk.length > 0 || deletedOrRenamed.length > 0) {
    return {
      kind: 'revisi',
      feedbackType: 'challenge',
      signal: 'diff_revisi',
      confidence: 80,
      reasons: [
        highRisk.length ? `risk tags: ${Array.from(new Set(highRisk.flatMap((entry) => entry.riskTags))).join(', ')}` : '',
        deletedOrRenamed.length ? 'delete/rename present' : '',
      ].filter(Boolean),
      files,
    };
  }

  if (!docsOnly || state.untracked.length > 0) {
    return { kind: 'adjustment', feedbackType: 'correction', signal: 'diff_adjustment', confidence: 70, reasons: [docsOnly ? 'untracked docs/config present' : 'source changes present'], files };
  }

  return { kind: 'clean', feedbackType: 'confirmation', signal: 'diff_clean_docs', confidence: 85, reasons: ['docs-only tracked changes'], files };
}

export function diffLoopFeedbackDetail(classification: DiffLoopClassification): string {
  return [
    `diff_loop=${classification.kind}`,
    `confidence=${classification.confidence}`,
    `reasons=${classification.reasons.join('; ') || 'none'}`,
    `files=${classification.files.slice(0, 12).join(', ') || 'none'}`,
  ].join(' | ');
}

export function diffLoopFeedbackInput(question: string, classification: DiffLoopClassification): { question: string; feedbackType: DiffLoopClassification['feedbackType']; signal: string; detail: string } {
  return {
    question,
    feedbackType: classification.feedbackType,
    signal: classification.signal,
    detail: diffLoopFeedbackDetail(classification),
  };
}
