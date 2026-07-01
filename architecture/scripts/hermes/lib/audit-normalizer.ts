export type NormalizedAuditFinding = {
  id: string;
  batch: number;
  role: string;
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
  file?: string;
  status: 'confirmed' | 'unverified' | 'false_positive' | 'pipeline_failure';
  title: string;
  summary: string;
  confidence: number;
  standardizationPattern?: string;
};

export type NormalizedAuditReport = {
  projectSlug: string;
  totals: Record<string, number>;
  severityCounts: Record<string, number>;
  findings: NormalizedAuditFinding[];
  standardizations: Array<{ category: string; files: string[]; findingIds: string[] }>;
  pipelineFailures: string[];
  markdown: string;
};

export type ConsolidatedAuditReport = {
  projectSlug: string;
  finalVerdict: 'pass' | 'needs_review' | 'failed';
  allFindings: NormalizedAuditFinding[];
  standardizations: NormalizedAuditReport['standardizations'];
  pipelineFailures: string[];
};

function categoryFor(f: NormalizedAuditFinding): string {
  const text = `${f.title} ${f.summary} ${f.standardizationPattern || ''}`.toLowerCase();
  if (/delete|destructive|confirm/.test(text)) return 'destructive_confirm';
  if (/aria|accessib/.test(text)) return 'accessibility';
  if (/tenant|scope/.test(text)) return 'tenant_scoping';
  return f.standardizationPattern || 'general';
}

export function groupStandardizations(findings: NormalizedAuditFinding[]): NormalizedAuditReport['standardizations'] {
  const groups = new Map<string, { category: string; files: string[]; findingIds: string[] }>();
  for (const f of findings) {
    if (f.status === 'pipeline_failure') continue;
    const category = categoryFor(f);
    const group = groups.get(category) || { category, files: [], findingIds: [] };
    if (f.file && !group.files.includes(f.file)) group.files.push(f.file);
    group.findingIds.push(f.id);
    groups.set(category, group);
  }
  return [...groups.values()];
}

export function consolidateReports(reports: NormalizedAuditReport[], projectSlug = reports[0]?.projectSlug || 'unknown'): ConsolidatedAuditReport {
  const allFindings = reports.flatMap(r => r.findings);
  const pipelineFailures = reports.flatMap(r => r.pipelineFailures || []);
  const standardizations = reports.flatMap(r => r.standardizations?.length ? r.standardizations : groupStandardizations(r.findings));
  const finalVerdict = allFindings.some(f => f.severity === 'critical') || pipelineFailures.length ? 'needs_review' : 'pass';
  return { projectSlug, finalVerdict, allFindings, standardizations, pipelineFailures };
}

export function normalizeAuditReport(result: any): NormalizedAuditReport {
  const findings: NormalizedAuditFinding[] = (result.findings || []).map((f: any, i: number) => ({
    id: f.id || `F-${i + 1}`,
    batch: f.batch || 0,
    role: f.role || 'unknown',
    severity: f.severity || 'info',
    file: f.file,
    status: f.sourceStatus || f.status || 'unverified',
    title: f.title || f.summary || 'finding',
    summary: f.summary || f.title || 'finding',
    confidence: f.confidence ?? 50,
    standardizationPattern: f.standardizationPattern,
  }));
  const pipelineFailures = (result.pipelineNotes || []).filter((n: any) => n.type === 'role_failed' || n.type === 'no_content').map((n: any) => String(n.message || n.type));
  return {
    projectSlug: result.projectSlug || 'unknown',
    totals: {
      confirmed: findings.filter(f => f.status === 'confirmed').length,
      unverified: findings.filter(f => f.status === 'unverified').length,
      false_positive: findings.filter(f => f.status === 'false_positive').length,
      pipeline_failure: pipelineFailures.length,
    },
    severityCounts: result.severityCounts || findings.reduce((a: Record<string, number>, f) => ((a[f.severity] = (a[f.severity] || 0) + 1), a), {}),
    findings,
    standardizations: groupStandardizations(findings),
    pipelineFailures,
    markdown: '',
  };
}

export function normalizeAuditArtifact(artifact: any): NormalizedAuditReport {
  if (artifact?.structured?.findings) return artifact.structured as NormalizedAuditReport;
  if (artifact?.artifactJson) return JSON.parse(artifact.artifactJson) as NormalizedAuditReport;
  return normalizeAuditReport(artifact || {});
}
