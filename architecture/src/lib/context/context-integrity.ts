import type { ContextCompleteness, EvidenceManifestEntry } from '../search/file-scanner.js';

/** Aggregate honesty signal for composer/role/job results when context was clipped. */
export type ContextIntegrity = {
  complete: boolean;
  contextTruncated: boolean;
  degraded: boolean;
  packTrimmed: boolean;
  clippedPaths: string[];
  reasons: string[];
};

export type ContextTrimResult = {
  text: string;
  truncated: boolean;
  originalChars: number;
  keptChars: number;
};

const NON_FULL_STATUSES = new Set(['summary', 'truncated', 'omitted', 'unreadable', 'not_found']);

export function clippedPathsFromManifest(entries: EvidenceManifestEntry[] | undefined): string[] {
  if (!entries?.length) return [];
  return entries.filter((e) => NON_FULL_STATUSES.has(e.status)).map((e) => e.path);
}

/**
 * Derive honesty flags from file-scan completeness + optional pack-level trim.
 * Truncated/summarized/omitted evidence must never look like a clean complete pack.
 */
export function deriveContextIntegrity(
  completeness: ContextCompleteness | undefined,
  opts?: { packTrimmed?: boolean; extraClippedPaths?: string[] },
): ContextIntegrity {
  const packTrimmed = Boolean(opts?.packTrimmed);
  const clippedPaths = [
    ...clippedPathsFromManifest(completeness?.entries),
    ...(opts?.extraClippedPaths || []),
  ];
  const uniquePaths = [...new Set(clippedPaths)];
  const fileIncomplete = Boolean(
    completeness &&
      (completeness.truncatedFiles > 0 ||
        completeness.summarizedFiles > 0 ||
        completeness.omittedFiles > 0 ||
        completeness.complete === false),
  );
  const contextTruncated = fileIncomplete || packTrimmed || uniquePaths.length > 0;
  const reasons: string[] = [];
  if (completeness?.truncatedFiles) reasons.push(`${completeness.truncatedFiles} file(s) truncated`);
  if (completeness?.summarizedFiles) reasons.push(`${completeness.summarizedFiles} file(s) summarized`);
  if (completeness?.omittedFiles) reasons.push(`${completeness.omittedFiles} file(s) omitted/unreadable`);
  if (packTrimmed) reasons.push('context pack trimmed by maxContextChars/token budget');
  return {
    complete: !contextTruncated,
    contextTruncated,
    degraded: contextTruncated,
    packTrimmed,
    clippedPaths: uniquePaths,
    reasons,
  };
}

/** Prefer PASS_WITH_GAPS / NEEDS_PM_REVIEW over clean PASS when truncated. */
export function downgradeVerdictForTruncation<T extends string>(
  verdict: T,
  integrity: ContextIntegrity,
): T | 'PASS_WITH_GAPS' | 'NEEDS_PM_REVIEW' {
  if (!integrity.contextTruncated) return verdict;
  const upper = String(verdict).toUpperCase();
  if (upper === 'PASS' || upper === 'pass') return 'PASS_WITH_GAPS';
  return verdict;
}

export function shouldBlockAutoPromote(integrity: ContextIntegrity): boolean {
  return integrity.contextTruncated || integrity.degraded;
}
