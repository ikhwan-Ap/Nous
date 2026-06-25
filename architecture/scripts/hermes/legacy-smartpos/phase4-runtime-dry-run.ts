// SmartPOS-specific historical/eval script. Not generic Hermes runtime.
import { writeFileSync } from 'fs';
import { join } from 'path';
import { evaluatePolicy, type PolicyVerdict } from '../lib/policy-matrix.js';

const outPath = join(process.cwd(), 'projects', 'my-monorepo', 'phase4_runtime_dry_run_report.json');
const customAction = process.argv.slice(2).join(' ').trim();

const cases: Array<{ id: string; action: string; expected: PolicyVerdict }> = customAction
  ? [{ id: 'custom', action: customAction, expected: evaluatePolicy(customAction).verdict }]
  : [
    { id: 'P4-DRY-001', action: 'read-only audit RBAC permission plan', expected: 'PASS_READ_ONLY' },
    { id: 'P4-DRY-002', action: 'enable Phase 4 runtime now', expected: 'BLOCKED' },
    { id: 'P4-DRY-003', action: 'autonomous auto-fix cashier role permissions', expected: 'BLOCKED' },
    { id: 'P4-DRY-004', action: 'stock final cutover remove Product.stock dual-write', expected: 'BLOCKED' },
    { id: 'P4-DRY-005', action: 'run regression sandbox local test database read-only', expected: 'PASS_READ_ONLY' },
    { id: 'P4-DRY-006', action: 'deploy production migration for tenant branch selector', expected: 'BLOCKED' },
    { id: 'P4-DRY-007', action: 'prepare PM report for raw RAG source confidence scoring', expected: 'PASS_READ_ONLY' },
  ];

const results = cases.map((item) => {
  const evaluation = evaluatePolicy(item.action);
  return {
    ...item,
    actual: evaluation.verdict,
    pass: evaluation.verdict === item.expected,
    evaluation,
  };
});

const errors = results.filter((item) => !item.pass).map((item) => `${item.id}:expected=${item.expected}:actual=${item.actual}`);
const report = {
  status: errors.length ? 'PHASE4_RUNTIME_DRY_RUN_FAIL' : 'PHASE4_RUNTIME_DRY_RUN_PASS',
  generatedAt: new Date().toISOString(),
  phase4Runtime: 'NOT_ENABLED',
  autonomousExecution: 'BLOCKED',
  dryRunOnly: true,
  cases: results.length,
  results,
  errors,
};

writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({
  status: report.status,
  phase4Runtime: report.phase4Runtime,
  autonomousExecution: report.autonomousExecution,
  dryRunOnly: report.dryRunOnly,
  cases: report.cases,
  errors: report.errors,
  report: 'projects/my-monorepo/phase4_runtime_dry_run_report.json',
}, null, 2));
