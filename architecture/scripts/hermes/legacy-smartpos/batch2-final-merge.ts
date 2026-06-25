// SmartPOS-specific historical/eval script. Not generic Hermes runtime.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';

const root = process.env.HERMES_ROOT || process.cwd();
const sourceRoot = join(root, '..', 'my-monorepo');

// Existing companion
const companionDir = join(root, 'projects', 'my-monorepo', 'rag_batch_2_companion');
const companionPath = join(companionDir, 'companion_context_58.json');
const triageDir = join(root, 'projects', 'my-monorepo', 'rag_batch_2_triage');

const existing = JSON.parse(readFileSync(companionPath, 'utf8'));
const entries: Array<{ path: string; tier: number; anchor: string; domains: string[] }> = existing.entries;

// Load redaction candidates (22)
const redactPath = join(triageDir, 'batch_2_redaction_candidates.jsonl');
for (const line of readFileSync(redactPath, 'utf8').trim().split('\n')) {
  const f = JSON.parse(line);
  const fp = join(sourceRoot, f.path);
  if (!existsSync(fp)) continue;
  const domains = (f.domains || 'mapping').split(',').map((d: string) => d.trim()).filter(Boolean);
  const pathLower = f.path.toLowerCase();
  let anchor = 'operations-clean-summary.md';
  if (/auth|security|rbac|role|scope/.test(pathLower)) anchor = 'rbac-security-clean-summary.md';
  else if (/stock|inventory/.test(pathLower)) anchor = 'stock-clean-summary.md';
  else if (/payment|financial/.test(pathLower)) anchor = 'payment-financial-clean-summary.md';
  else if (/notif/.test(pathLower)) anchor = 'notification-clean-summary.md';
  entries.push({ path: f.path, tier: f.tier, anchor, domains });
}

// Load still_blocked minus the 1 smoke test = 14 approved
const stillPath = join(triageDir, 'batch_2_still_blocked.jsonl');
const smokeBlocked = 'docs/SMOKE_FLOW_RESTAURANT_LAUNDRY_RETAIL_2026-05-24.md';
for (const line of readFileSync(stillPath, 'utf8').trim().split('\n')) {
  const f = JSON.parse(line);
  if (f.path === smokeBlocked) continue;
  const domains = (f.domains || 'general').split(',').map((d: string) => d.trim()).filter(Boolean);
  const pathLower = f.path.toLowerCase();
  let anchor = 'operations-clean-summary.md';
  if (/stock|inventory|produk/.test(pathLower)) anchor = 'stock-clean-summary.md';
  else if (/payment|financial|billing/.test(pathLower)) anchor = 'payment-financial-clean-summary.md';
  else if (/role|rbac|security|auth|permission/.test(pathLower)) anchor = 'rbac-security-clean-summary.md';
  else if (/notif/.test(pathLower)) anchor = 'notification-clean-summary.md';
  entries.push({ path: f.path, tier: f.tier, anchor, domains });
}

const byAnchor: Record<string, number> = {};
for (const e of entries) { byAnchor[e.anchor] = (byAnchor[e.anchor] || 0) + 1; }

const merged = {
  batchId: 'COMPANION_FINAL_94',
  generatedAt: new Date().toISOString(),
  source: '58 companion + 22 redaction + 14 PM review = 94 total',
  total: entries.length,
  byAnchor: Object.entries(byAnchor).map(([k, v]) => ({ anchor: k, count: v })),
  entries,
  blocked: [smokeBlocked],
  mode: 'companion_context_only',
  phase4Runtime: 'NOT_ENABLED',
};

writeFileSync(join(companionDir, 'companion_context_94.json'), JSON.stringify(merged, null, 2), 'utf8');

// Update Telegram to point to 94
const assistantPath = join(root, 'architecture', 'scripts', 'hermes', 'telegram-assistant.ts');
let assistant = readFileSync(assistantPath, 'utf8');
assistant = assistant.replace(/companion_context_58\.json/g, 'companion_context_94.json');
writeFileSync(assistantPath, assistant, 'utf8');

console.log('=== FINAL COMPANION MERGE COMPLETE ===');
console.log(`Total entries: ${entries.length}`);
console.log('');
for (const [k, v] of Object.entries(byAnchor)) {
  console.log(`  ${k}: ${v} files`);
}
console.log('');
console.log(`Blocked: ${smokeBlocked}`);
console.log(`Output: companion_context_94.json`);
console.log(`Telegram /rag updated to use 94 companion files`);
