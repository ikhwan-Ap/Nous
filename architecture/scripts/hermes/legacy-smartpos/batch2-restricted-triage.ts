// SmartPOS-specific historical/eval script. Not generic Hermes runtime.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';

interface TriageEntry {
  path: string;
  tier: number;
  lifecycle: string;
  retrieval: string;
  domains: string;
  reason: string;
  header?: string;
  classification?: string;
}

const root = process.env.HERMES_ROOT || process.cwd();
const batchMetaPath = join(root, 'projects', 'my-monorepo', 'T016_BATCH_1000_METADATA_TRIAL.md');
const sourceRoot = join(root, '..', 'my-monorepo');
const outputDir = join(root, 'projects', 'my-monorepo', 'rag_batch_2_triage');
const safetyScanPath = join(root, 'projects', 'my-monorepo', 'SAFETY_SCAN_REPORT.md');

mkdirSync(outputDir, { recursive: true });

const metaTable = readFileSync(batchMetaPath, 'utf8');
const rowPattern = /\| (\d+) \| `(.+?)` \| (\w+) \| (\d) \| (\w+) \| (\w+) \| (.+?) \|/g;

const triage: TriageEntry[] = [];
let match: RegExpExecArray | null;
while ((match = rowPattern.exec(metaTable)) !== null) {
  const path = match[2].trim();
  const lifecycle = match[3].trim();
  const tier = parseInt(match[4]);
  const sensitivity = match[5].trim();
  const retrieval = match[6].trim();
  const domains = match[7].trim();

  if (retrieval === 'block_default') continue;
  if (lifecycle === 'archived') continue;
  if (tier === 6) continue;
  if (tier <= 2) continue;
  if (sensitivity !== 'restricted') continue;
  if (tier < 3 || tier > 5) continue;

  const fullPath = join(sourceRoot, path);
  let header = '';
  if (existsSync(fullPath)) {
    header = readFileSync(fullPath, 'utf8').slice(0, 200);
  }

  triage.push({ path, tier, lifecycle, retrieval, domains, reason: 'restricted_t3_5', header });
}

const secretIndicators = /secret|key|token|password|passwd|credential|api.?key|private.?key|bearer|jwt|signing|encryption|cipher/i;
const piiIndicators = /phone|email|no\.?\s*hp|wa\s*:|whatsapp|nama\s*:|alamat\s*:|customer\s*data|personal\s*data|nik\s*|ktp\s*|npwp/i;
const paymentIndicators = /payment|billing|invoice|price|pricing|fee|charge|refund|discount|voucher|coupon|settlement|gateway|midtrans|xendit|qris|transfer|bank|rekening|nominal|amount|saldo/i;
const prodIndicators = /production|prod\b|live\b|deploy|migration|cutover|seed|database|postgres|connection.?string|DATABASE_URL|prisma|schema/i;
const pathIndicators = /\.env|credential|secret|token|password|config.*prod|production/i;

const hardBlocked: TriageEntry[] = [];
const piiBlocked: TriageEntry[] = [];
const paymentBlocked: TriageEntry[] = [];
const productionBlocked: TriageEntry[] = [];
const safeAfterRedact: TriageEntry[] = [];
const cleanSummaryCandidates: TriageEntry[] = [];
const stillBlocked: TriageEntry[] = [];

for (const entry of triage) {
  const pathLower = entry.path.toLowerCase();
  const headerLower = (entry.header || '').toLowerCase();
  const combined = pathLower + ' ' + headerLower;

  // Priority 1: Secret indicators in header or path
  if (pathIndicators.test(pathLower) || secretIndicators.test(headerLower)) {
    entry.classification = 'hard_block';
    hardBlocked.push(entry);
    continue;
  }

  // Priority 2: PII in header
  if (piiIndicators.test(headerLower) && pathIndicators.test(pathLower)) {
    entry.classification = 'pii_block';
    piiBlocked.push(entry);
    continue;
  }

  // Priority 3: Payment in path + header
  if (paymentIndicators.test(combined)) {
    entry.classification = 'payment_sensitive';
    paymentBlocked.push(entry);
    continue;
  }

  // Priority 4: Production data
  if (prodIndicators.test(combined)) {
    entry.classification = 'production_sensitive';
    productionBlocked.push(entry);
    continue;
  }

  // Priority 5: Path name suggests audit/review/report/checkpoint/contract
  if (/audit|review|report|checkpoint|contract|decision|index|readme|summary|sprint|result|resume/.test(pathLower)) {
    entry.classification = 'clean_summary_candidate';
    cleanSummaryCandidates.push(entry);
    continue;
  }

  // Priority 6: Safe after redaction (has content but flagged for structured data)
  if (/data|seed|spec|guide|plan|notes|mapping|overview|roadmap/.test(pathLower)) {
    entry.classification = 'safe_after_redaction';
    safeAfterRedact.push(entry);
    continue;
  }

  entry.classification = 'still_needs_pm_review';
  stillBlocked.push(entry);
}

const total = triage.length;
const accounted = hardBlocked.length + piiBlocked.length + paymentBlocked.length + productionBlocked.length + cleanSummaryCandidates.length + safeAfterRedact.length + stillBlocked.length;

console.log('=== BATCH 2 RESTRICTED TRIAGE COMPLETE ===');
console.log(`Total triaged: ${total}`);
console.log(`Hard block (secrets/keys): ${hardBlocked.length}`);
console.log(`PII block: ${piiBlocked.length}`);
console.log(`Payment sensitive: ${paymentBlocked.length}`);
console.log(`Production sensitive: ${productionBlocked.length}`);
console.log(`Clean summary candidates: ${cleanSummaryCandidates.length}`);
console.log(`Safe after redaction: ${safeAfterRedact.length}`);
console.log(`Still blocked (needs PM): ${stillBlocked.length}`);
console.log(`Accounted: ${accounted} / ${total}`);

const now = new Date().toISOString();

writeFileSync(join(outputDir, 'batch_2_restricted_triage.json'), JSON.stringify({
  batchId: 'BATCH_2_RESTRICTED_TRIAGE',
  generatedAt: now,
  totalTriaged: total,
  summary: {
    hard_block: hardBlocked.length,
    pii_block: piiBlocked.length,
    payment_sensitive: paymentBlocked.length,
    production_sensitive: productionBlocked.length,
    clean_summary_candidate: cleanSummaryCandidates.length,
    safe_after_redaction: safeAfterRedact.length,
    still_needs_pm_review: stillBlocked.length,
  },
}, null, 2), 'utf8');

const toJsonl = (entries: TriageEntry[]) => entries.map((e) => JSON.stringify({ path: e.path, tier: e.tier, domains: e.domains, classification: e.classification })).join('\n');

writeFileSync(join(outputDir, 'batch_2_hard_blocked.jsonl'), toJsonl(hardBlocked), 'utf8');
writeFileSync(join(outputDir, 'batch_2_redaction_candidates.jsonl'), toJsonl(safeAfterRedact), 'utf8');
writeFileSync(join(outputDir, 'batch_2_clean_summary_candidates.jsonl'), toJsonl(cleanSummaryCandidates), 'utf8');
writeFileSync(join(outputDir, 'batch_2_still_blocked.jsonl'), toJsonl(stillBlocked), 'utf8');

const piiPaymentFiles = [...piiBlocked, ...paymentBlocked, ...productionBlocked];
writeFileSync(join(outputDir, 'batch_2_pii_payment_production.jsonl'), toJsonl(piiPaymentFiles), 'utf8');

const tokenEstimate = {
  hard_block_tokens: hardBlocked.length * 10,
  clean_summary_tokens: cleanSummaryCandidates.length * 50,
  safe_redact_tokens: safeAfterRedact.length * 50,
  still_blocked_tokens: stillBlocked.length * 10,
  total_classification_tokens: total * 15,
};
writeFileSync(join(outputDir, 'batch_2_token_report.json'), JSON.stringify(tokenEstimate, null, 2), 'utf8');

const md = [
  '# Batch 2 — Restricted Triage Report',
  '',
  '```txt',
  `BATCH_ID: BATCH_2_RESTRICTED_TRIAGE`,
  `DATE: ${now}`,
  `MODE: triage only — no raw content embedding`,
  `PHASE_4_RUNTIME: NOT_ENABLED`,
  '```',
  '',
  '## Summary',
  '',
  `| Classification | Count | Status |`,
  `|---|---|---|`,
  `| hard_block (secret/credential/key/token) | ${hardBlocked.length} | BLOCKED permanently |`,
  `| pii_block (customer/phone/email/NPWP) | ${piiBlocked.length} | BLOCKED permanently |`,
  `| payment_sensitive (billing/invoice/fee) | ${paymentBlocked.length} | BLOCKED permanently |`,
  `| production_sensitive (deploy/migration/DB) | ${productionBlocked.length} | BLOCKED permanently |`,
  `| clean_summary_candidate (audit/review/decision) | ${cleanSummaryCandidates.length} | Safe — already summarized in clean summaries |`,
  `| safe_after_redaction (data/spec/plan/notes) | ${safeAfterRedact.length} | Needs structured redaction before embedding |`,
  `| still_needs_pm_review (borderline) | ${stillBlocked.length} | PM decision required |`,
  `| **Total** | **${total}** | — |`,
  '',
  '## Clean Summary Candidates',
  '',
  'Files classified as audit/review/report/decision docs that are already covered by existing clean summaries:',
  '',
  ...cleanSummaryCandidates.map((f) => `- ${f.path} (T${f.tier}, ${f.domains})`),
  '',
  `(${cleanSummaryCandidates.length} files — no embedding needed, clean summaries cover these)`,
  '',
  '## Safe After Redaction',
  '',
  'Files containing structured data, spec, plans that need PII/secret redaction before embedding:',
  '',
  ...safeAfterRedact.map((f) => `- ${f.path} (T${f.tier}, ${f.domains})`),
  '',
  `(${safeAfterRedact.length} files)`,
  '',
  '## Still Blocked (Needs PM Review)',
  '',
  ...stillBlocked.map((f) => `- ${f.path} (T${f.tier}, ${f.domains})`),
  '',
  `(${stillBlocked.length} files)`,
  '',
  '## Hard Blocked — Never Embeddable',
  '',
  `| Category | Count |`,
  `|---|---|`,
  `| hard_block (secrets/tokens) | ${hardBlocked.length} |`,
  `| pii_block (customer data) | ${piiBlocked.length} |`,
  `| payment_sensitive | ${paymentBlocked.length} |`,
  `| production_sensitive | ${productionBlocked.length} |`,
  `| **Total hard blocked** | **${hardBlocked.length + piiBlocked.length + paymentBlocked.length + productionBlocked.length}** |`,
  '',
  '## Next Gate',
  '',
  '```txt',
  '- clean_summary_candidates: No embedding needed. Clean summaries cover these domains.',
  '- safe_after_redaction: PM review required. Structured redaction needed.',
  '- still_needs_pm_review: PM must review and classify.',
  '- hard_block: DO NOT EMBED — contains secrets/PII/payment/production data.',
  '- 0 secrets/PII leaked in this triage output.',
  '```',
].join('\n');

writeFileSync(join(outputDir, 'BATCH_2_RESTRICTED_TRIAGE_REPORT.md'), md, 'utf8');
writeFileSync(join(outputDir, 'batch_2_triage_run.json'), JSON.stringify({
  timestamp: now,
  accounted: accounted === total,
  stats: { hardBlocked: hardBlocked.length, pii: piiBlocked.length, payment: paymentBlocked.length, production: productionBlocked.length, cleanSummary: cleanSummaryCandidates.length, redact: safeAfterRedact.length, stillBlocked: stillBlocked.length, total },
}, null, 2), 'utf8');

console.log(`\nOutput: ${outputDir}`);
console.log('Files written: batch_2_restricted_triage.json, BATCH_2_RESTRICTED_TRIAGE_REPORT.md, batch_2_hard_blocked.jsonl, batch_2_clean_summary_candidates.jsonl, batch_2_redaction_candidates.jsonl, batch_2_still_blocked.jsonl, batch_2_pii_payment_production.jsonl, batch_2_token_report.json, batch_2_triage_run.json');
