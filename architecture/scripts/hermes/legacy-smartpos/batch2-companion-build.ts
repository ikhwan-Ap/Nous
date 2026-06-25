// SmartPOS-specific historical/eval script. Not generic Hermes runtime.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';

const root = process.env.HERMES_ROOT || process.cwd();
const sourceRoot = join(root, '..', 'my-monorepo');
const candidatesPath = join(root, 'projects', 'my-monorepo', 'rag_batch_2_triage', 'batch_2_clean_summary_candidates.jsonl');
const reportPath = join(root, 'projects', 'my-monorepo', 'rag_batch_2_triage', 'BATCH_2_RESTRICTED_TRIAGE_REPORT.md');
const outputDir = join(root, 'projects', 'my-monorepo', 'rag_batch_2_companion');

mkdirSync(outputDir, { recursive: true });

interface Candidate {
  path: string; tier: number; domains: string; classification: string;
}

const candidates: Candidate[] = readFileSync(candidatesPath, 'utf8').trim().split('\n').map((l: string) => JSON.parse(l));

const domainMap: Record<string, string> = {
  stock: 'stock-clean-summary.md',
  inventory: 'stock-clean-summary.md',
  payment: 'payment-financial-clean-summary.md',
  financial: 'payment-financial-clean-summary.md',
  auth: 'rbac-security-clean-summary.md',
  security: 'rbac-security-clean-summary.md',
  notification: 'notification-clean-summary.md',
  operations: 'operations-clean-summary.md',
  general: null as unknown as string,
  agent: null as unknown as string,
  mapping: null as unknown as string,
};

const companionMap: Array<{ path: string; tier: number; anchor: string; domains: string[]; preview: string }> = [];

for (const c of candidates) {
  const domains = c.domains.split(',').map((d: string) => d.trim()).filter(Boolean);
  let anchor = '';

  for (const d of domains) {
    if (domainMap[d]) { anchor = domainMap[d]; break; }
  }

  // Fallback: classify by path keywords
  if (!anchor) {
    const lower = c.path.toLowerCase();
    if (/stock|inventory|gudang|barang|produk/i.test(lower)) anchor = 'stock-clean-summary.md';
    else if (/payment|financial|billing|invoice|accounting/i.test(lower)) anchor = 'payment-financial-clean-summary.md';
    else if (/auth|security|rbac|permission|role|tenant|scope|guard/i.test(lower)) anchor = 'rbac-security-clean-summary.md';
    else if (/notif|notification|whatsapp|telegram|wa/i.test(lower)) anchor = 'notification-clean-summary.md';
    else if (/pos|kasir|shift|table|restaurant|laundry|session|menu|recipe|kds/i.test(lower)) anchor = 'operations-clean-summary.md';
    else if (/audit|review|resume|sprint|report|checkpoint|doc|overview|summary|pm/i.test(lower)) anchor = 'operations-clean-summary.md';
    else anchor = 'operations-clean-summary.md';
  }

  const fullPath = join(sourceRoot, c.path);
  let preview = '[file not found on disk]';
  if (existsSync(fullPath)) {
    preview = readFileSync(fullPath, 'utf8').slice(0, 300);
  }

  companionMap.push({ path: c.path, tier: c.tier, anchor, domains, preview });
}

const byAnchor: Record<string, Array<{ path: string; tier: number }>> = {};
for (const cm of companionMap) {
  if (!byAnchor[cm.anchor]) byAnchor[cm.anchor] = [];
  byAnchor[cm.anchor].push({ path: cm.path, tier: cm.tier });
}

const now = new Date().toISOString();
writeFileSync(join(outputDir, 'companion_context_58.json'), JSON.stringify({
  batchId: 'COMPANION_B2_58_CLEAN_SUMMARY',
  generatedAt: now,
  source: 'BATCH_2_RESTRICTED_TRIAGE — PM approved 58 clean summary candidates as companion context (DEC-006)',
  total: companionMap.length,
  byAnchor: Object.fromEntries(Object.entries(byAnchor).map(([k, v]) => [k, { count: v.length, files: v }])),
  entries: companionMap.map((cm) => ({ path: cm.path, tier: cm.tier, anchor: cm.anchor, domains: cm.domains })),
  mode: 'companion_context_only_no_raw_embedding',
  phase4Runtime: 'NOT_ENABLED',
  hardBlocked: ['22 safe after redaction: DEFERRED', '15 still blocked: DEFERRED', '19 hard blocked: DO NOT TOUCH'],
}, null, 2), 'utf8');

// Update triage report with PM decision
let report = readFileSync(reportPath, 'utf8');
const pmDecisionBlock = [
  '',
  '---',
  '',
  '## PM DECISION (DEC-006, Batch 2 Partial Approval)',
  '',
  '```txt',
  `DATE: ${now}`,
  'DECIDER: PM',
  '',
  'APPROVED:',
  '  58 clean summary candidates → embedded as COMPANION CONTEXT',
  '  (not standalone embedding — always served alongside primary clean summary)',
  '',
  'DEFERRED:',
  '  22 safe after redaction → until redaction policy is defined',
  '  15 still blocked → PM review later',
  '',
  'DO NOT TOUCH:',
  '  19 hard blocked → permanently blocked',
  '',
  'RULES:',
  '  - No restricted raw embedding',
  '  - No raw content exposure',
  '  - No vector indexing of hard-blocked files',
  '  - No Postgre raw import',
  '  - No autonomous action',
  '  - No production',
  '  - Phase 4 runtime: NOT_ENABLED',
  '```',
  '',
  '## Companion Context Artifacts',
  '',
  `File: rag_batch_2_companion/companion_context_58.json`,
  '',
  '| Anchor Clean Summary | Companion Files |',
  '|---|---|',
  ...Object.entries(byAnchor).map(([anchor, files]) => `| ${anchor} | ${files.length} |`),
  '',
].join('\n');

report = report + pmDecisionBlock;
writeFileSync(reportPath, report, 'utf8');

console.log('=== BATCH 2 COMPANION CONTEXT COMPLETE ===');
console.log(`Total companion files: ${companionMap.length}`);
console.log('');
console.log('By anchor clean summary:');
for (const [anchor, files] of Object.entries(byAnchor)) {
  console.log(`  ${anchor}: ${files.length} files`);
}
console.log('');
console.log('Status:');
console.log(`  Approved (companion): ${companionMap.length}`);
console.log('  Deferred (redaction): 22');
console.log('  Deferred (PM review): 15');
console.log('  Hard blocked: 19');
console.log(`Output: ${outputDir}/companion_context_58.json`);
console.log(`Updated: ${reportPath}`);
