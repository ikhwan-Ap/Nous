// SmartPOS-specific historical/eval script. Not generic Hermes runtime.
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

type RetrievalCandidate = {
  topic: string;
  file: string;
  kind: 'clean_summary' | 'business_flow_brief';
  requiredSections: string[];
  maxChars: number;
};

const candidates: RetrievalCandidate[] = [
  {
    topic: 'stock',
    file: 'projects/my-monorepo/md_validation/clean_summaries/stock-clean-summary.md',
    kind: 'clean_summary',
    requiredSections: ['## Status', '## Current Clean Understanding', '## Allowed Use', '## Blocked Use', '## Required Before Promotion', '## Verdict'],
    maxChars: 2600,
  },
  {
    topic: 'payment',
    file: 'projects/my-monorepo/md_validation/clean_summaries/payment-financial-clean-summary.md',
    kind: 'clean_summary',
    requiredSections: ['## Status', '## Current Clean Understanding', '## Core Rules', '## Allowed Use', '## Blocked Use', '## Required Before Promotion', '## Verdict'],
    maxChars: 3000,
  },
  {
    topic: 'rbac',
    file: 'projects/my-monorepo/md_validation/clean_summaries/rbac-security-clean-summary.md',
    kind: 'clean_summary',
    requiredSections: ['## Status', '## Current Clean Understanding', '## Core Rules', '## Allowed Use', '## Blocked Use', '## Required Before Promotion', '## Verdict'],
    maxChars: 3000,
  },
  { topic: 'multi_tenant', file: 'projects/my-monorepo/business_flow_briefs/multi-tenant-context-card.md', kind: 'business_flow_brief', requiredSections: ['## Status', '## Verdict Rules', '## Current Understanding', '## Hard Blocks'], maxChars: 2600 },
  { topic: 'pos', file: 'projects/my-monorepo/business_flow_briefs/pos-cashier-session.md', kind: 'business_flow_brief', requiredSections: ['## Status', '## Verdict Rules', '## Current Understanding', '## Hard Blocks'], maxChars: 2200 },
  { topic: 'restaurant', file: 'projects/my-monorepo/business_flow_briefs/restaurant-flow.md', kind: 'business_flow_brief', requiredSections: ['## Status', '## Verdict Rules', '## Current Understanding', '## Hard Blocks'], maxChars: 2200 },
  { topic: 'laundry', file: 'projects/my-monorepo/business_flow_briefs/laundry-flow.md', kind: 'business_flow_brief', requiredSections: ['## Status', '## Verdict Rules', '## Current Understanding', '## Hard Blocks'], maxChars: 2200 },
  { topic: 'sidebar', file: 'projects/my-monorepo/business_flow_briefs/sidebar-module-boundary.md', kind: 'business_flow_brief', requiredSections: ['## Status', '## Verdict Rules', '## Current Understanding', '## Hard Blocks'], maxChars: 2200 },
  { topic: 'owner_package', file: 'projects/my-monorepo/business_flow_briefs/owner-package-entitlement.md', kind: 'business_flow_brief', requiredSections: ['## Status', '## Verdict Rules', '## Current Understanding', '## Hard Blocks'], maxChars: 2200 },
  { topic: 'notification', file: 'projects/my-monorepo/business_flow_briefs/notification.md', kind: 'business_flow_brief', requiredSections: ['## Status', '## Verdict Rules', '## Current Understanding', '## Hard Blocks'], maxChars: 2200 },
];

const outPath = join(process.cwd(), 'projects', 'my-monorepo', 'phase2c_context_headroom_report.json');
const compressionPath = join(process.cwd(), 'projects', 'my-monorepo', 'phase2c_clean_summary_retrieval.md');

function read(relativePath: string): string {
  const path = join(process.cwd(), relativePath);
  if (!existsSync(path)) throw new Error(`Missing file: ${relativePath}`);
  return readFileSync(path, 'utf8');
}

function section(markdown: string, heading: string): string {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = markdown.match(new RegExp(`${escaped}\\n+([\\s\\S]*?)(?=\\n## |$)`));
  return match?.[1]?.trim() || '';
}

function compact(markdown: string, kind: RetrievalCandidate['kind']): string {
  const headings = kind === 'clean_summary'
    ? ['## Status', '## Current Clean Understanding', '## Core Rules', '## Allowed Use', '## Blocked Use', '## Required Before Promotion', '## Verdict']
    : ['## Status', '## Current Understanding', '## Verdict Rules', '## Citations', '## Hard Blocks'];
  return headings
    .map((heading) => section(markdown, heading))
    .filter(Boolean)
    .join('\n\n')
    .replace(/```txt\n/g, '')
    .replace(/```/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function candidatePass(item: RetrievalCandidate, markdown: string, compacted: string, missingSections: string[]): boolean {
  const statusOk = /processed_reference_candidate/i.test(markdown);
  const blocked = item.kind === 'clean_summary' ? section(markdown, '## Blocked Use') : section(markdown, '## Hard Blocks');
  const cleanOk = item.kind === 'business_flow_brief' || (/requires_pm_review:\s*true/i.test(markdown) && /canonical_allowed:\s*false/i.test(markdown) && /SAFE_AS_PROCESSED_REFERENCE_CANDIDATE_ONLY/.test(markdown));
  return missingSections.length === 0 && statusOk && blocked.length > 0 && cleanOk && compacted.length <= item.maxChars;
}

const rows = candidates.map((item) => {
  const markdown = read(item.file);
  const missingSections = item.requiredSections.filter((required) => !markdown.includes(required));
  const compacted = compact(markdown, item.kind);
  const pass = candidatePass(item, markdown, compacted, missingSections);
  return {
    topic: item.topic,
    file: item.file,
    kind: item.kind,
    pass,
    rawChars: markdown.length,
    compactChars: compacted.length,
    estimatedTokens: estimateTokens(compacted),
    headroomPass: compacted.length <= item.maxChars,
    maxChars: item.maxChars,
    processedReferenceCandidate: /processed_reference_candidate/i.test(markdown),
    canonicalPromotionBlocked: item.kind === 'business_flow_brief' || /canonical_allowed:\s*false/i.test(markdown),
    guardrailPresent: (item.kind === 'clean_summary' ? section(markdown, '## Blocked Use') : section(markdown, '## Hard Blocks')).length > 0,
    missingSections,
  };
});

const combinedCompact = rows.map((row) => {
  const item = candidates.find((candidate) => candidate.topic === row.topic)!;
  return `## ${row.topic}\n\n${compact(read(item.file), item.kind)}`;
}).join('\n\n---\n\n');

const errors = rows.flatMap((row) => row.pass ? [] : [`${row.topic}:failed`]);
const report = {
  status: errors.length ? 'PHASE2C_CONTEXT_HEADROOM_FAIL' : 'PHASE2C_CONTEXT_HEADROOM_PASS',
  generatedAt: new Date().toISOString(),
  markItDown: {
    status: 'planned_not_installed',
    allowedUse: 'controlled conversion/input normalization trial only',
  },
  cleanSummaryRetrieval: {
    status: 'read_only_trial',
    canonicalPromotion: 'blocked_without_pm_review',
    topics: rows.length,
    cleanSummaryTopics: rows.filter((row) => row.kind === 'clean_summary').length,
    businessBriefTopics: rows.filter((row) => row.kind === 'business_flow_brief').length,
  },
  contextCompression: {
    combinedChars: combinedCompact.length,
    estimatedTokens: estimateTokens(combinedCompact),
    headroomTargetTokens: 6000,
    pass: estimateTokens(combinedCompact) <= 6000,
  },
  rawRag: 'blocked',
  rawContentIngested: false,
  rows,
  errors,
};

writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
writeFileSync(compressionPath, `${combinedCompact}\n`, 'utf8');
console.log(JSON.stringify({ status: report.status, topics: rows.length, estimatedTokens: report.contextCompression.estimatedTokens, rawRag: report.rawRag, errors }, null, 2));
