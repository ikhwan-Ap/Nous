import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExecutorTaskPack, buildPatchPlan, type PatchPlan } from '../analysis/audit-patch-planner.js';
import { consolidateReports, groupStandardizations, normalizeAuditArtifact, type NormalizedAuditReport } from '../analysis/audit-normalizer.js';

const report: NormalizedAuditReport = {
  projectSlug: 'my-monorepo',
  totals: { confirmed: 3, unverified: 1, false_positive: 1, pipeline_failure: 1 },
  severityCounts: { high: 1, medium: 2, low: 1 },
  findings: [
    {
      id: 'F-delete', batch: 1, role: 'audit', severity: 'high', file: 'apps/admin/DeleteButton.tsx',
      status: 'confirmed', title: 'Delete action missing confirm', summary: 'Delete action missing confirmation dialog', confidence: 80,
    },
    {
      id: 'F-aria', batch: 1, role: 'qa', severity: 'medium', file: 'apps/admin/IconButton.tsx',
      status: 'confirmed', title: 'Icon-only button missing aria-label', summary: 'Icon-only button missing aria-label', confidence: 80,
    },
    {
      id: 'F-tenant', batch: 1, role: 'audit', severity: 'medium', file: 'apps/admin/TenantTable.tsx',
      status: 'unverified', title: 'Tenant scope may be missing', summary: 'Tenant scope may be missing; verify backend query', confidence: 45,
    },
    {
      id: 'F-noise', batch: 1, role: 'reviewer', severity: 'low', status: 'pipeline_failure',
      title: 'worker timeout', summary: 'worker timeout', confidence: 10,
    },
  ],
  standardizations: [],
  pipelineFailures: ['worker timeout'],
  markdown: '',
};

test('audit standardization groups confirmed/unverified non-failure findings', () => {
  const groups = groupStandardizations(report.findings);
  assert.equal(groups.some((g) => g.category === 'destructive_confirm'), true);
  assert.equal(groups.some((g) => g.category === 'accessibility'), true);
  assert.equal(groups.some((g) => g.category === 'tenant_scoping'), true);
  assert.equal(groups.some((g) => g.category === 'pipeline_failure'), false);
});

test('audit consolidation handles empty input safely', () => {
  const consolidated = consolidateReports([], 'empty-project');
  assert.equal(consolidated.projectSlug, 'empty-project');
  assert.equal(consolidated.finalVerdict, 'pass');
  assert.equal(consolidated.allFindings.length, 0);
});

test('patch planner skips unverified non-critical and pipeline failures', () => {
  const consolidated = consolidateReports([{ ...report, standardizations: groupStandardizations(report.findings) }]);
  const plan = buildPatchPlan(consolidated);
  assert.equal(plan.items.some((i) => i.findingIds.includes('F-delete')), true);
  assert.equal(plan.items.some((i) => i.findingIds.includes('F-tenant') && i.type === 'individual'), false);
  assert.equal(plan.skippedReasons.some((r) => r.includes('pipeline_failure')), true);
});

test('executor pack splits large standardization groups per file', () => {
  const pack = buildExecutorTaskPack({
    projectSlug: 'my-monorepo', totalItems: 1, skipped: 0, skippedReasons: [],
    byPriority: { P0_critical: 0, P1_high: 0, P2_standardization: 1, P3_medium: 0, P4_low: 0, P5_skip: 0 },
    items: [{
      id: 'PATCH-S-accessibility', type: 'standardization', priority: 'P2_standardization', severity: 'medium',
      files: ['a.tsx', 'b.tsx', 'c.tsx', 'd.tsx'], findingIds: ['F-aria'], expectedFix: 'Add aria-label',
      acceptanceCriteria: ['Icon-only buttons have aria-label'], estimatedComplexity: 'medium', standardizationPattern: 'accessibility',
    }],
  });
  const splitTasks = pack.tasks.filter((t) => t.patchItemId === 'PATCH-S-accessibility');
  assert.equal(splitTasks.length, 4);
  assert.equal(splitTasks.every((t) => t.files.length === 1), true);
});

test('normalizeAuditArtifact reads normalized registry artifact directly', () => {
  const normalized = normalizeAuditArtifact({
    artifactKind: 'normalized_audit_report',
    structured: report,
    artifactJson: JSON.stringify(report),
  });
  assert.equal(normalized.projectSlug, 'my-monorepo');
  assert.equal(normalized.findings.length, report.findings.length);
});
