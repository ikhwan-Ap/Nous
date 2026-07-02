import type { ConsolidatedAuditReport } from './audit-normalizer.js';

export type PatchPriority = 'P0_critical' | 'P1_high' | 'P2_standardization' | 'P3_medium' | 'P4_low' | 'P5_skip';

export type PatchPlanItem = {
  id: string;
  type: 'individual' | 'standardization';
  priority: PatchPriority;
  severity: string;
  files: string[];
  findingIds: string[];
  expectedFix: string;
  acceptanceCriteria: string[];
  estimatedComplexity: 'low' | 'medium' | 'high';
  standardizationPattern?: string;
};

export type PatchPlan = {
  projectSlug: string;
  totalItems: number;
  skipped: number;
  skippedReasons: string[];
  byPriority: Record<PatchPriority, number>;
  items: PatchPlanItem[];
};

export type ExecutorTaskPack = {
  projectSlug: string;
  tasks: Array<{ id: string; patchItemId: string; files: string[]; expectedFix: string; acceptanceCriteria: string[] }>;
};

const emptyCounts = (): Record<PatchPriority, number> => ({ P0_critical: 0, P1_high: 0, P2_standardization: 0, P3_medium: 0, P4_low: 0, P5_skip: 0 });

export function buildPatchPlan(report: ConsolidatedAuditReport): PatchPlan {
  const byPriority = emptyCounts();
  const items: PatchPlanItem[] = [];
  const skippedReasons: string[] = [];

  for (const group of report.standardizations) {
    if (!group.files.length) continue;
    const item: PatchPlanItem = {
      id: `PATCH-S-${group.category}`,
      type: 'standardization',
      priority: 'P2_standardization',
      severity: 'medium',
      files: group.files,
      findingIds: group.findingIds,
      expectedFix: `Apply ${group.category} standardization`,
      acceptanceCriteria: [`${group.category} findings resolved`],
      estimatedComplexity: group.files.length > 3 ? 'medium' : 'low',
      standardizationPattern: group.category,
    };
    items.push(item);
    byPriority[item.priority]++;
  }

  for (const f of report.allFindings) {
    if (f.status === 'pipeline_failure') {
      skippedReasons.push(`pipeline_failure:${f.id}`);
      byPriority.P5_skip++;
      continue;
    }
    if (f.status === 'unverified' && f.severity !== 'critical') {
      skippedReasons.push(`unverified:${f.id}`);
      byPriority.P5_skip++;
      continue;
    }
    if (!f.file) {
      skippedReasons.push(`no_file:${f.id}`);
      byPriority.P5_skip++;
      continue;
    }
    if (items.some(i => i.findingIds.includes(f.id))) continue;
    const priority: PatchPriority = f.severity === 'critical' ? 'P0_critical' : f.severity === 'high' ? 'P1_high' : f.severity === 'medium' ? 'P3_medium' : 'P4_low';
    items.push({
      id: `PATCH-${f.id}`,
      type: 'individual',
      priority,
      severity: f.severity,
      files: [f.file],
      findingIds: [f.id],
      expectedFix: f.summary,
      acceptanceCriteria: [f.title],
      estimatedComplexity: f.severity === 'critical' || f.severity === 'high' ? 'medium' : 'low',
    });
    byPriority[priority]++;
  }

  return { projectSlug: report.projectSlug, totalItems: items.length, skipped: skippedReasons.length, skippedReasons, byPriority, items };
}

export function buildExecutorTaskPack(plan: PatchPlan): ExecutorTaskPack {
  const tasks = plan.items.flatMap(item => {
    const files = item.type === 'standardization' && item.files.length > 1 ? item.files.map(file => [file]) : [item.files];
    return files.map((group, idx) => ({
      id: `${item.id}-${idx + 1}`,
      patchItemId: item.id,
      files: group,
      expectedFix: item.expectedFix,
      acceptanceCriteria: item.acceptanceCriteria,
    }));
  });
  return { projectSlug: plan.projectSlug, tasks };
}
