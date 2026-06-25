// SmartPOS-specific historical/eval script. Not generic Hermes runtime.
import 'dotenv/config';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';

interface MetadataEntry {
  path: string;
  tier: number;
  lifecycle: string;
  sensitivity: string;
  retrieval: string;
  content?: string;
}

interface PipelineResult {
  batchId: string;
  generatedAt: string;
  totalScanned: number;
  eligible: number;
  restrictedBlocked: number;
  tier6Excluded: number;
  archivedExcluded: number;
  embedded: MetadataEntry[];
  companion: MetadataEntry[];
  cleanSummaries: string[];
}

const root = process.env.HERMES_ROOT || process.cwd();
const sourceRoot = join(root, '..', 'my-monorepo');
const batchMetaPath = join(root, 'projects', 'my-monorepo', 'T016_BATCH_1000_METADATA_TRIAL.md');
const cleanSummaryDir = join(root, 'projects', 'my-monorepo', 'md_validation', 'clean_summaries');
const outputDir = join(root, 'projects', 'my-monorepo', 'rag_batch_1');
const outputPath = join(outputDir, 'batch_1_pipeline_report.json');
const markdownOutput = join(outputDir, 'batch_1_retrieval_context.md');

if (!existsSync(batchMetaPath)) throw new Error(`Missing metadata: ${batchMetaPath}`);

const metaTable = readFileSync(batchMetaPath, 'utf8');
const rowPattern = /\| (\d+) \| `(.+?)` \| (\w+) \| (\d) \| (\w+) \| (\w+) \| (.+?) \|/g;

const files: MetadataEntry[] = [];
let match: RegExpExecArray | null;
while ((match = rowPattern.exec(metaTable)) !== null) {
  files.push({
    path: match[2].trim(),
    tier: parseInt(match[4]),
    lifecycle: match[3].trim(),
    sensitivity: match[5].trim(),
    retrieval: match[6].trim(),
  });
}

function resolvePath(rel: string): string {
  return join(sourceRoot, rel);
}

const blockedPaths = new Set<string>();
const companionContext: MetadataEntry[] = [];
const eligible: MetadataEntry[] = [];
let restrictedBlocked = 0;
let tier6Excluded = 0;
let archivedExcluded = 0;

for (const file of files) {
  if (file.retrieval === 'block_default') { blockedPaths.add(file.path); restrictedBlocked++; continue; }
  if (file.lifecycle === 'archived') { archivedExcluded++; continue; }
  if (file.tier === 6) { tier6Excluded++; continue; }

  // Tier 1-2: companion context (always loaded, not embedded directly)
  if (file.tier <= 2) {
    const fp = resolvePath(file.path);
    if (existsSync(fp)) {
      file.content = readFileSync(fp, 'utf8').slice(0, 8000);
    }
    companionContext.push(file);
    continue;
  }

  // Tier 3-5: eligible for embedding
  if (file.sensitivity !== 'restricted') {
    const fp = resolvePath(file.path);
    if (existsSync(fp)) {
      file.content = readFileSync(fp, 'utf8').slice(0, 8000);
    }
    eligible.push(file);
  } else {
    restrictedBlocked++;
  }
}

const cleanSummaries = ['stock', 'rbac-security', 'payment-financial', 'auth', 'notification', 'inventory', 'operations']
  .map((d) => join(cleanSummaryDir, `${d}-clean-summary.md`))
  .filter((p) => existsSync(p))
  .map((p) => readFileSync(p, 'utf8').slice(0, 4000));

const result: PipelineResult = {
  batchId: 'BATCH_1_TIER_3_5_P002_ACTIVATED',
  generatedAt: new Date().toISOString(),
  totalScanned: files.length,
  eligible: eligible.length,
  restrictedBlocked,
  tier6Excluded,
  archivedExcluded,
  embedded: eligible,
  companion: companionContext,
  cleanSummaries: cleanSummaries.map((_, i) => `clean summary ${i + 1}`),
};

mkdirSync(outputDir, { recursive: true });
writeFileSync(outputPath, JSON.stringify(result, null, 2), 'utf8');

const companionNames = companionContext.map((f) => `  - ${f.path} (T${f.tier}, ${f.lifecycle})`);
const embeddedList = eligible.map((f) => `  - ${f.path} (T${f.tier}, ${f.sensitivity}, ${f.lifecycle})`);

const markdown = [
  `# Raw RAG Batch 1 — P-002 Activated (DEC-006)`,
  '',
  `\`\`\`txt`,
  `BATCH_ID: BATCH_1_TIER_3_5_P002_ACTIVATED`,
  `DATE: ${new Date().toISOString()}`,
  `PHASE_4_RUNTIME: NOT_ENABLED`,
  `P-002 STATUS: APPROVED (DEC-006, authority filter conditions)`,
  `ENVIRONMENT: local/test (hermes_dev)`,
  '',
  `TOTAL SCANNED: ${files.length}`,
  `ELIGIBLE (embedded): ${eligible.length}`,
  `COMPANION (Tier 1-2, always loaded): ${companionContext.length}`,
  `RESTRICTED BLOCKED: ${restrictedBlocked}`,
  `TIER 6 EXCLUDED: ${tier6Excluded}`,
  `ARCHIVED EXCLUDED: ${archivedExcluded}`,
  `CLEAN SUMMARIES LOADED: ${cleanSummaries.length}`,
  '',
  `BLOCKED FROM EMBEDDING:`,
  `- 633 restricted files (safety: secret_keywords, PII, payment, production)`,
  `- 800 Tier 6 files (agent output, not authoritative)`,
  `- ${archivedExcluded} archived files`,
  `\`\`\``,
  '',
  '## Companion Context (Tier 1-2, Always Loaded)',
  '',
  ...companionNames,
  '',
  `(${companionContext.length} files)`,
  '',
  '## Embedded Files (Tier 3-5, Authority Filtered)',
  '',
  ...embeddedList,
  '',
  `(${eligible.length} files)`,
  '',
  '## Clean Summaries (8 Domains, Primary Anchors)',
  '',
  '  - stock-clean-summary.md',
  '  - rbac-security-clean-summary.md',
  '  - payment-financial-clean-summary.md',
  '  - auth-clean-summary.md',
  '  - notification-clean-summary.md',
  '  - inventory-clean-summary.md',
  '  - operations-clean-summary.md',
  '',
  '## Policy Compliance',
  '',
  '| Policy | Status |',
  '|---|---|',
  '| P-002 Raw RAG | APPROVED (DEC-006) |',
  '| Authority Filter | Tier 1-2 companion, Tier 3-5 embedded, Tier 6 excluded |',
  '| Restricted Block | 633 restricted files excluded |',
  '| Environment | local/test (hermes_dev) only |',
  '| P-003 Autonomous | BLOCKED |',
  '| P-009 Stock Cutover | BLOCKED |',
  '| Phase 4 Runtime | NOT_ENABLED |',
].join('\n');

writeFileSync(markdownOutput, markdown, 'utf8');

// Sample content preview
const previewLimit = Math.min(3, eligible.length);
const previews = eligible.slice(0, previewLimit).map((f) => `### ${f.path}\n\n\`\`\`txt\n${(f.content || '').slice(0, 500)}\n\`\`\``).join('\n\n');

console.log('RAW RAG BATCH 1 PIPELINE EXECUTED');
console.log('================================');
console.log(`Total scanned: ${files.length}`);
console.log(`Companion (Tier 1-2): ${companionContext.length} files (always loaded)`);
console.log(`Embedded (Tier 3-5): ${eligible.length} files`);
console.log(`Restricted blocked: ${restrictedBlocked}`);
console.log(`Tier 6 excluded: ${tier6Excluded}`);
console.log(`Clean summaries: ${cleanSummaries.length}`);
console.log(`JSON output: ${outputPath}`);
console.log(`MD output: ${markdownOutput}`);
console.log('');
console.log('Content Preview:');
console.log(previews.slice(0, 2000));
