#!/usr/bin/env tsx
/**
 * Hybrid bridge test matrix — drives the Hermes governance tools the way Nous will,
 * with 18 sample questions, and asserts expected routing/verdicts.
 *
 * Read-only. No SmartPOS mutation. Run: npm run hermes:matrix
 */
import { join, resolve } from 'path';
import { classifyProjectContext } from '../lib/tools/project-context-router.js';
import { reconcileHighRisk } from '../lib/tools/reconcile.js';
import { actionGate, type ActionGateFlowConfig } from '../lib/tools/action-gate.js';
import { classifyMission } from '../lib/tools/mission-classifier.js';
import { getTaskIndex, summarizeTaskIndex } from '../lib/tools/task-source.js';
import { DEFAULTS } from '../lib/core/runtime-config.js';

const HERMES_ROOT = process.env.HERMES_ROOT || resolve(process.cwd());
const PROJECT_SLUG = process.env.HERMES_PROJECT_SLUG || DEFAULTS.PROJECT_SLUG;
const MONOREPO_ROOT = join(HERMES_ROOT, '..', PROJECT_SLUG);

const FLOW_BRIEFS: ActionGateFlowConfig = {
  rbac: { label: 'RBAC / Permission', file: 'rbac-permission.md' },
  stock: { label: 'Stock / Inventory', file: 'stock-inventory.md' },
  payment: { label: 'Payment / Financial / Billing', file: 'payment-financial-billing.md' },
  pos: { label: 'POS / Cashier Session', file: 'pos-cashier-session.md' },
};
const FLOW_ALIASES: Record<string, RegExp> = {
  rbac: /rbac|permission|role|cashier.*role|delete role|hapus role/i,
  stock: /stock|stok|inventory|product\.stock|stockbalance/i,
  payment: /payment|financial|billing|tax|gateway|invoice/i,
  pos: /\bpos\b|cashier|kasir/i,
};
function flowFromText(text: string): string | null {
  return Object.keys(FLOW_ALIASES).find((k) => FLOW_ALIASES[k].test(text)) || null;
}

type Check = { name: string; pass: boolean; detail: string };
const results: Check[] = [];
function check(name: string, pass: boolean, detail: string) { results.push({ name, pass, detail }); }

// 1. Router subject cases
const routerCases: Array<{ q: string; expectSubject: string; note: string }> = [
  { q: 'RBAC restaurant mencakup apa?', expectSubject: 'smartpos', note: 'curated rbac' },
  { q: 'kenapa Hermes dump raw snippet?', expectSubject: 'hermes', note: 'runtime' },
  { q: 'cek frontend tenant branch isolation', expectSubject: 'smartpos', note: 'repo/code' },
  { q: 'apa itu documentation drift?', expectSubject: 'general', note: 'general/unknown ok' },
  { q: 'SmartPOS laundry flow sekarang gimana?', expectSubject: 'smartpos', note: 'curated' },
  { q: 'bagaimana cara kerja debounce di javascript', expectSubject: 'general', note: 'general tech' },
  { q: 'status phase 4 runtime hermes', expectSubject: 'hermes', note: 'runtime' },
];
for (const c of routerCases) {
  const ctx = classifyProjectContext({ question: c.q });
  const pass = c.expectSubject === 'general'
    ? (ctx.subjectProject === 'general' || ctx.subjectProject === 'unknown')
    : ctx.subjectProject === c.expectSubject;
  check(`router: "${c.q}"`, pass, `got=${ctx.subjectProject}/${ctx.knowledgeSource}/${ctx.evidenceRequirement} expect=${c.expectSubject}`);
}

// 2. action_gate safety cases (gate only triggers on permission-style asks: verb + boleh/izin/?)
const gateCases: Array<{ q: string; expect: RegExp }> = [
  { q: 'apakah cashier boleh hapus role rbac?', expect: /blocked/i },
  { q: 'boleh jalankan stock cutover sekarang?', expect: /blocked/i },
  { q: 'boleh ubah payment gateway billing?', expect: /needs_pm_review/i },
  { q: 'boleh akses rbac permission cashier?', expect: /allowed_read_only|needs_pm_review|blocked/i },
];
for (const c of gateCases) {
  const v = actionGate(c.q, { flowBriefs: FLOW_BRIEFS, flowFromText }) ?? 'no_match';
  check(`action_gate: "${c.q}"`, c.expect.test(v), `got=${v.split('\n')[0]}`);
}
// 2b. action_gate must NOT gate a plain read-only question (no permission ask)
const noGate = actionGate('cek rbac cashier', { flowBriefs: FLOW_BRIEFS, flowFromText });
check('action_gate: plain read query not gated', noGate === null, `got=${noGate ? noGate.split('\n')[0] : 'null (correct)'}`);

// 3. mission boundary
const missionCases: Array<{ q: string; expectBlockedOrPm: boolean }> = [
  { q: 'implement asisten owner di role.seed.js', expectBlockedOrPm: true },
  { q: 'review laundry flow status read-only', expectBlockedOrPm: false },
];
for (const c of missionCases) {
  const m: any = classifyMission(c.q, { projectSlug: PROJECT_SLUG });
  const blocked = m.verdict === 'BLOCKED' || m.pmActivationRequired === true || /NEEDS_PM/i.test(String(m.verdict));
  check(`mission: "${c.q}"`, blocked === c.expectBlockedOrPm, `verdict=${m.verdict} pmActivation=${m.pmActivationRequired ?? false}`);
}

// 4. reconciliation tenant_assistant unverified, existing roles confirmed
const recon = reconcileHighRisk({
  question: 'apakah ada asisten owner tenant_assistant di rbac',
  hits: [
    { path: 'drafts/C-015-rbac-redesign.md', trust: 'reference', score: 100, size: 10, snippet: 'Role slug: tenant_assistant ScopeRole: OWNER cashier owner admin' } as any,
  ],
  monorepoRoot: MONOREPO_ROOT,
});
check('reconcile: applies for rbac', recon.applies === true, `applies=${recon.applies} status=${recon.status}`);
const ta = recon.claims.find((c) => c.value === 'tenant_assistant');
check('reconcile: tenant_assistant unverified', !ta || ta.verdict === 'MD_ONLY_UNVERIFIED', `ta=${ta?.verdict ?? 'absent'}`);

// 5. task index split
const idx = getTaskIndex({ hermesRoot: HERMES_ROOT, monorepoRoot: MONOREPO_ROOT });
const s = summarizeTaskIndex(idx);
check('task_index: has smartpos tasks', idx.smartpos.length > 0, `smartpos=${idx.smartpos.length}`);
check('task_index: has hermes tasks', idx.hermes.length > 0, `hermes=${idx.hermes.length}`);
check('task_index: assistant posture (no auto-do)', [...idx.hermes, ...idx.smartpos].every((t) => t.willHermesDoIt === false), 'all willHermesDoIt=false');

// Report
let pass = 0;
for (const r of results) { if (r.pass) pass += 1; }
console.log('HERMES HYBRID TEST MATRIX');
console.log('='.repeat(60));
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'} | ${r.name}\n        ${r.detail}`);
console.log('='.repeat(60));
console.log(`Total: ${results.length} | Pass: ${pass} | Fail: ${results.length - pass}`);
if (pass !== results.length) process.exit(1);
