import { existsSync } from 'fs';
import { join } from 'path';

export type CoverageFlowConfig = Record<string, { label: string; file: string }>;

export type CoverageDeps = {
  root: string;
  flowBriefs: CoverageFlowConfig;
};

const cleanSummaryByDomain: Record<string, string> = {
  stock: 'projects/my-monorepo/md_validation/clean_summaries/stock-clean-summary.md',
  multi_tenant: 'projects/my-monorepo/md_validation/clean_summaries/auth-clean-summary.md',
  rbac: 'projects/my-monorepo/md_validation/clean_summaries/rbac-security-clean-summary.md',
  payment: 'projects/my-monorepo/md_validation/clean_summaries/payment-financial-clean-summary.md',
  pos: 'projects/my-monorepo/md_validation/clean_summaries/operations-clean-summary.md',
  restaurant: 'projects/my-monorepo/md_validation/clean_summaries/operations-clean-summary.md',
  laundry: 'projects/my-monorepo/md_validation/clean_summaries/operations-clean-summary.md',
  sidebar: 'projects/my-monorepo/md_validation/clean_summaries/operations-clean-summary.md',
  owner_package: 'projects/my-monorepo/md_validation/clean_summaries/operations-clean-summary.md',
  notification: 'projects/my-monorepo/md_validation/clean_summaries/notification-clean-summary.md',
};

const ragAnchoredDomains = new Set(['stock', 'rbac', 'payment', 'notification', 'pos', 'restaurant', 'laundry', 'sidebar', 'owner_package', 'multi_tenant']);

export function knowledgeCoverage(deps: CoverageDeps): string {
  const keys = Object.keys(deps.flowBriefs);
  const rows = keys.map((key) => {
    const config = deps.flowBriefs[key];
    const briefOk = existsSync(join(deps.root, config.file));
    const summaryPath = cleanSummaryByDomain[key];
    const summaryOk = !!summaryPath && existsSync(join(deps.root, summaryPath));
    const ragOk = ragAnchoredDomains.has(key);
    const score = [briefOk, summaryOk, ragOk].filter(Boolean).length;
    return { key, label: config.label, briefOk, summaryOk, ragOk, score };
  });

  const briefCount = rows.filter((row) => row.briefOk).length;
  const summaryCount = rows.filter((row) => row.summaryOk).length;
  const ragCount = rows.filter((row) => row.ragOk).length;
  const gaps = rows.filter((row) => row.score < 3);

  return [
    'KNOWLEDGE COVERAGE',
    '----------------------------',
    `Domains    : ${rows.length}`,
    `Brief      : ${briefCount}/${rows.length}`,
    `Summary    : ${summaryCount}/${rows.length}`,
    `RAG anchor : ${ragCount}/${rows.length}`,
    '',
    'Per domain (brief / summary / rag-anchor):',
    ...rows.map((row) => `- ${row.key}: ${row.briefOk ? 'Y' : '-'} / ${row.summaryOk ? 'Y' : '-'} / ${row.ragOk ? 'Y' : '-'}${row.score < 3 ? '  <= gap' : ''}`),
    '',
    gaps.length ? `Gaps (${gaps.length}):` : 'Gaps: none',
    ...gaps.map((row) => `- ${row.key}: missing ${[!row.briefOk ? 'brief' : '', !row.summaryOk ? 'clean_summary' : '', !row.ragOk ? 'rag_anchor' : ''].filter(Boolean).join(', ')}`),
    '',
    'Note: coverage is local-file based (brief + clean summary + rag anchor).',
    'Promotion of a new domain to clean summary requires PM review (P-001/P-002).',
  ].join('\n').slice(0, 3900);
}
