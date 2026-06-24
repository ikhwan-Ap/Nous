import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import type { PolicyEvaluation } from './policy-matrix.js';

export type PolicyAuditOptions = {
  projectSlug: string;
  enableWrite?: boolean;
};

export type PolicyAuditResult = {
  written: boolean;
  reportPath: string;
  reason?: string;
  payload: {
    status: string;
    generatedAt: string;
    phase4Runtime: string;
    autonomousExecution: string;
    dryRunOnly: boolean;
    action: string;
    evaluation: PolicyEvaluation;
  };
};

export function writePolicyAudit(root: string, action: string, evaluation: PolicyEvaluation, options: PolicyAuditOptions): PolicyAuditResult {
  const slug = options.projectSlug;
  const relative = `projects/${slug}/phase4_policy_eval_latest.json`;
  const reportPath = join(root, relative);
  const payload = {
    status: 'PHASE4_POLICY_EVAL_RECORDED',
    generatedAt: new Date().toISOString(),
    phase4Runtime: 'NOT_ENABLED',
    autonomousExecution: 'BLOCKED',
    dryRunOnly: true,
    action,
    evaluation,
  };
  if (!options.enableWrite) {
    return { written: false, reportPath: relative, reason: 'write disabled (set HERMES_POLICY_EXPORT_ENABLE=true to persist)', payload };
  }
  try {
    const dir = dirname(reportPath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(reportPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    return { written: true, reportPath: relative, payload };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { written: false, reportPath: relative, reason: `write failed: ${message}`, payload };
  }
}
