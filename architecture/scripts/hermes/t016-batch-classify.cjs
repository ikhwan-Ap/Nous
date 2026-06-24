// Hermes T-016 Batch Classification Utility
// Usage: tsx architecture/scripts/hermes/t016-batch-classify.cjs
const fs = require('fs');
const root = process.env.T016_ROOT || 'D:/App/laragon/www/JS-Project/my-monorepo';
const batchSize = Number(process.env.T016_BATCH_SIZE || '200');
const out = process.env.T016_OUT || `D:/App/laragon/www/JS-Project/hermes/projects/my-monorepo/T016_BATCH_${batchSize}_METADATA_TRIAL.md`;

function walk(dir, base = '') {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (['.git', 'node_modules'].includes(entry.name)) continue;
    const relative = base ? `${base}/${entry.name}` : entry.name;
    const full = `${dir}/${entry.name}`;
    if (entry.isDirectory()) files.push(...walk(full, relative));
    if (entry.isFile() && /\.md$/i.test(entry.name)) files.push(relative);
  }
  return files;
}

const priority = [
  'md_mapping/',
  'final_decision/',
  'final_agent/',
  'agent-audit/',
  'docs/',
  'resume_pm/',
  'agent/',
  '',
];

const files = walk(root)
  .sort((a, b) => {
    const pa = priority.findIndex((prefix) => a.startsWith(prefix));
    const pb = priority.findIndex((prefix) => b.startsWith(prefix));
    return (pa === -1 ? 99 : pa) - (pb === -1 ? 99 : pb) || a.localeCompare(b);
  })
  .slice(0, batchSize);

function safetyCategories(text) {
  const categories = [];
  if (/secret|token|password|api[_ -]?key|apikey|credential|private[_ -]?key|jwt|bearer/i.test(text)) categories.push('secret_keywords');
  if (/customer|personal data|pii|phone|email|address|ktp|nik/i.test(text)) categories.push('customer_or_personal_data');
  if (/production|deploy|deployment|prod|credential|env|\.env/i.test(text)) categories.push('production_sensitive');
  if (/payment|gateway|midtrans|xendit|stripe|invoice|card|fee|pkp/i.test(text)) categories.push('payment_sensitive');
  return [...new Set(categories)];
}

function category(path) {
  if (/DECISION|CONTRACT|LOCK|final_decision|Final\.MD|PONDASI|TENANT/.test(path)) return 'decision';
  if (/AUDIT|REPORT|REVIEW|CHECK|TRACE|RISK/i.test(path)) return 'audit';
  if (/RUNBOOK|GUIDE|POST_DEPLOYMENT/i.test(path)) return 'runbook';
  if (/TASK|QUEUE|TRACKER|REMINDER|STATUS|PROGRESS/i.test(path)) return 'tracker';
  if (/README|REFERENCE|SYSTEM|MAP|CONTEXT|INDEX|MATRIX/i.test(path)) return 'reference';
  return 'explanation';
}

function lifecycle(path) {
  if (/legacy-snapshot|obsolete-tasks|experiment|ARCHIVED|BACKEND_EXECUTION_LOG|FRONTEND_EXECUTION_LOG/i.test(path)) return 'archived';
  if (/redesign-paused|FUTURE|ROADMAP|T-P2-|T-P3-|BACKLOG/i.test(path)) return 'future';
  if (/SESSION_SCOPE_CONTRACT_REVIEW|REVIEW_AUDIT_FINAL/i.test(path)) return 'stale';
  if (/^agent\//i.test(path)) return 'context_only';
  if (/legacy-root-files|TASKS\.MD|completed|DONE/i.test(path)) return 'context_only';
  return 'active';
}

function authority(path) {
  if (/final_decision|FINANCIAL_FLOW|PLATFORM_MODULE|TENANT_PLAN|PONDASI|TENANT_CONCEPT|Final\.MD/i.test(path)) return 1;
  if (/final_agent\/project\/state/i.test(path)) return 2;
  if (/md_mapping|PHASE_0_VERIFICATION|VERIFICATION/i.test(path)) return 3;
  if (/docs\//i.test(path)) return 4;
  if (/agent-audit|resume_pm/i.test(path)) return 5;
  if (/agent\//i.test(path)) return 6;
  return 7;
}

function domains(path) {
  const domains = [];
  if (/stock|inventory/i.test(path)) domains.push('stock', 'inventory');
  if (/payment|financial|billing|fee|pkp/i.test(path)) domains.push('payment', 'financial');
  if (/auth|session|tenant|permission|rbac/i.test(path)) domains.push('auth', 'security');
  if (/notification|telegram|whatsapp/i.test(path)) domains.push('notification');
  if (/restaurant|laundry|pos|cashier/i.test(path)) domains.push('operations');
  if (/agent|final_agent/i.test(path)) domains.push('agent');
  if (/md_mapping/i.test(path)) domains.push('mapping');
  return domains.length ? [...new Set(domains)] : ['general'];
}

const manualBootAllowlist = new Set([
  'md_mapping/INDEX.md',
  'md_mapping/HERMES_CONTEXT.md',
  'md_mapping/AUTHORITY_ORDER.md',
  'md_mapping/RETRIEVAL_GOVERNANCE.md',
  'md_mapping/RETRIEVAL_ALLOWLIST.md',
  'md_mapping/CONFLICT_MATRIX.md',
  'md_mapping/VERIFICATION.md',
]);

function retrievalPolicy(path, life) {
  if (life === 'archived' || /UNMAPPED\.md/i.test(path)) return 'block_default';
  if (manualBootAllowlist.has(path)) return 'allow_default';
  return 'allow_task_specific';
}

const rows = files.map((path) => {
  const text = fs.readFileSync(`${root}/${path}`, 'utf8');
  const safety = safetyCategories(text);
  const life = lifecycle(path);
  const auth = authority(path);
  const sensitivity = safety.includes('secret_keywords') || safety.includes('production_sensitive')
    ? 'restricted'
    : safety.length
      ? 'sensitive_topic'
      : 'internal';
  const retrieval = retrievalPolicy(path, life);
  return { path, category: category(path), lifecycle: life, authority: auth, sensitivity, retrieval, safety, domains: domains(path) };
});

function count(key, value) {
  return rows.filter((row) => row[key] === value).length;
}

function groupBy(fn) {
  return rows.reduce((acc, row) => {
    const key = fn(row);
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});
}

const safetyCounts = rows.reduce((acc, row) => {
  for (const safety of row.safety) acc[safety] = (acc[safety] || 0) + 1;
  return acc;
}, {});

const md = [];
md.push(`# T-016 Batch ${batchSize} Metadata Trial`);
md.push('');
md.push('## Status');
md.push('');
md.push('```txt');
md.push(`BATCH_${batchSize}_COMPLETED_METADATA_ONLY`);
md.push('```');
md.push('');
md.push('## Scope');
md.push('');
md.push('```txt');
md.push('No raw RAG indexing.');
md.push('No Postgre import.');
md.push('No app code change.');
md.push('Metadata classification only.');
md.push('Manual boot allowlist overrides automatic default classification.');
md.push('```');
md.push('');
md.push('## Summary');
md.push('');
md.push(`Total files classified: ${rows.length}`);
md.push('');
md.push('| Metric | Count |');
md.push('|---|---:|');
md.push(`| allow_default | ${count('retrieval', 'allow_default')} |`);
md.push(`| allow_task_specific | ${count('retrieval', 'allow_task_specific')} |`);
md.push(`| block_default | ${count('retrieval', 'block_default')} |`);
md.push(`| restricted | ${count('sensitivity', 'restricted')} |`);
md.push(`| sensitive_topic | ${count('sensitivity', 'sensitive_topic')} |`);
md.push(`| internal | ${count('sensitivity', 'internal')} |`);
md.push(`| active | ${count('lifecycle', 'active')} |`);
md.push(`| archived | ${count('lifecycle', 'archived')} |`);
md.push(`| future | ${count('lifecycle', 'future')} |`);
md.push(`| stale | ${count('lifecycle', 'stale')} |`);
md.push(`| context_only | ${count('lifecycle', 'context_only')} |`);
md.push('');
md.push('## Category Counts');
md.push('');
md.push('```json');
md.push(JSON.stringify(groupBy((row) => row.category), null, 2));
md.push('```');
md.push('');
md.push('## Safety Category Counts');
md.push('');
md.push('```json');
md.push(JSON.stringify(safetyCounts, null, 2));
md.push('```');
md.push('');
md.push('## Metadata Table');
md.push('');
md.push('| # | Path | Lifecycle | Authority | Sensitivity | Retrieval | Domains |');
md.push('|---:|---|---|---:|---|---|---|');
rows.forEach((row, index) => {
  md.push(`| ${index + 1} | \`${row.path}\` | ${row.lifecycle} | ${row.authority} | ${row.sensitivity} | ${row.retrieval} | ${row.domains.join(',')} |`);
});
md.push('');
md.push('## Verdict');
md.push('');
md.push('```txt');
md.push(`Batch ${batchSize} classification works with manual boot allowlist. Most files are task-specific. Raw 1k RAG remains blocked.`);
md.push('```');

fs.writeFileSync(out, md.join('\n'), 'utf8');
console.log(`classified=${rows.length}`);
console.log(`report=${out}`);
