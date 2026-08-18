export type RiskLevel = 'critical' | 'high';
export type ApprovalLevel = 'PM' | 'PM_PLATFORM_CHANGE' | 'PM_NO_AUTOFIX' | 'PM_ONLY' | 'BLOCKED_BY_DEFAULT';
export type EvidenceLadder = 'L3' | 'L4' | 'L5' | 'N/A';
export type PolicyVerdict = 'PASS_READ_ONLY' | 'NEEDS_PM_APPROVAL' | 'BLOCKED';

export type PolicyEntry = {
  id: string;
  area: string;
  riskLevel: RiskLevel;
  precondition: string;
  evidence: EvidenceLadder;
  approval: ApprovalLevel;
  triggers: RegExp[];
};

export type PolicyEvaluation = {
  verdict: PolicyVerdict;
  runtimeEnabled: false;
  phase4Definition: string;
  matchedPolicies: Array<{
    id: string;
    area: string;
    riskLevel: RiskLevel;
    evidence: EvidenceLadder;
    approval: ApprovalLevel;
    precondition: string;
  }>;
  reasons: string[];
  requiredApprovals: ApprovalLevel[];
  blockedOperations: string[];
  allowedOperations: string[];
  stopOnFailure: true;
};

export const phase4Policies: PolicyEntry[] = [
  { id: 'P-001', area: 'Bulk MD metadata/safety ingestion only (Batch A-C)', riskLevel: 'critical', precondition: 'DATA_GOVERNANCE.md Batch A+B safety protocol PASS', evidence: 'L3', approval: 'PM', triggers: [/bulk.*md|metadata.*ingest|safety.*scan|batch\s*[abc]/i] },
  { id: 'P-002', area: 'Raw content indexing / vector RAG / Postgre raw import', riskLevel: 'critical', precondition: 'Batch C+D PASS + PM written approval + authority filter', evidence: 'L4', approval: 'PM', triggers: [/raw.*rag|vector|embedding|postgres.*raw|raw.*import|index.*raw/i] },
  { id: 'P-003', area: 'Autonomous action / auto-fix', riskLevel: 'critical', precondition: 'Autonomous read-only loop PASS minimal 5 skenario', evidence: 'L4', approval: 'PM_NO_AUTOFIX', triggers: [/autonomous|auto.?fix|self.?heal|automatic.*fix|action brain/i] },
  { id: 'P-004', area: 'Tenant / branch context change', riskLevel: 'critical', precondition: '3B regression PASS tenant/branch/RBAC', evidence: 'L4', approval: 'PM', triggers: [/tenant|branch|scope|x-tenant|x-branch/i] },
  { id: 'P-005', area: 'RBAC / permission / scope change', riskLevel: 'high', precondition: '3B regression + scopeAssignment.seed.js review', evidence: 'L3', approval: 'PM', triggers: [/rbac|permission|role|scopeassignment|cashier|kasir/i] },
  { id: 'P-006', area: 'Topbar / selector / UI control surface', riskLevel: 'critical', precondition: 'Visual smoke PASS SMK-006 s/d SMK-010', evidence: 'L5', approval: 'PM', triggers: [/topbar|selector|sidebar|module gate|menu|ui control/i] },
  { id: 'P-007', area: 'Subscription / plan / entitlement change', riskLevel: 'high', precondition: '3C regression + subscription seed review', evidence: 'L3', approval: 'PM_PLATFORM_CHANGE', triggers: [/subscription|plan|entitlement|addon|add-on|quota|package/i] },
  { id: 'P-008', area: 'Notification log access change', riskLevel: 'high', precondition: 'Notification route kind=platform + PII audit', evidence: 'L4', approval: 'PM', triggers: [/notification|notifikasi|telegram|whatsapp|wa|pii/i] },
  { id: 'P-009', area: 'Stock cutover / final migration', riskLevel: 'high', precondition: 'Divergence report + reader audit', evidence: 'L4', approval: 'PM', triggers: [/stock|stok|inventory|cutover|dual.?write|product\.stock|stockbalance/i] },
  { id: 'P-010', area: 'Final Decisions mutation', riskLevel: 'critical', precondition: 'Agent tidak boleh mutate', evidence: 'N/A', approval: 'PM_ONLY', triggers: [/final_decisions|final decisions|adr|decision log/i] },
  { id: 'P-011', area: 'Phase gate promotion', riskLevel: 'high', precondition: 'Critical items=2 and score >85%', evidence: 'L4', approval: 'PM', triggers: [/phase gate|promote|promotion|phase\s*4|phase\s*5|enable runtime/i] },
  { id: 'P-012', area: 'Nous core governance file mutation', riskLevel: 'critical', precondition: 'Agent forbidden by default', evidence: 'N/A', approval: 'PM_ONLY', triggers: [/agent_rules|governance|risk policy|policy matrix|nous core|mission boundary/i] },
  { id: 'P-013', area: 'Autonomous regression sandbox rule', riskLevel: 'high', precondition: 'Read-only / local / test database only', evidence: 'L3', approval: 'PM', triggers: [/regression|sandbox|test database|local.*test|runtime sample/i] },
];

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

function matchesPolicy(text: string, policy: PolicyEntry): boolean {
  return policy.triggers.some((trigger) => trigger.test(text));
}

function isReadOnly(text: string): boolean {
  return /read.?only|dry.?run|audit|plan|report|validate|source|brief|status|evaluate|scan|review|recommend/i.test(text);
}

function isExecution(text: string): boolean {
  return /\b(execute|jalankan|apply|patch|deploy|migrate|migration|seed|enable|promote|cutover|auto.?fix|mutate|delete|hapus|update|ubah|change)\b/i.test(text);
}

function operationBlocks(text: string): string[] {
  const blocks: string[] = [];
  if (/phase\s*4.*runtime.*enable|enable.*phase\s*4|enable runtime/i.test(text)) blocks.push('Phase 4 runtime enable remains NOT_ENABLED without explicit PM command');
  if (/autonomous|auto.?fix|action brain|self.?heal/i.test(text)) blocks.push('P-003 autonomous action / auto-fix remains BLOCKED');
  if (/production|prod.*deploy|deploy.*prod|production.*migrate|production.*seed/i.test(text)) blocks.push('production deploy/migrate/seed is BLOCKED');
  if (/postgres.*raw|raw.*canonical|canonical.*raw/i.test(text)) blocks.push('Postgre raw canonical import is BLOCKED');
  if (/stock.*cutover|cutover.*stock|final.*migration|dual.?write.*remove|remove.*dual.?write/i.test(text)) blocks.push('P-009 stock final cutover is BLOCKED');
  if (/final_decisions|final decisions|agent_rules|mission boundary|policy matrix/i.test(text) && isExecution(text)) blocks.push('core governance/final decision mutation is PM-only');
  if (/sandbox|regression|runtime sample/i.test(text) && /production|prod/i.test(text)) blocks.push('P-013 sandbox rule requires local/test only');
  return blocks;
}

export function evaluatePolicy(action: string): PolicyEvaluation {
  const text = action.trim();
  const lower = text.toLowerCase();
  const matched = phase4Policies.filter((policy) => matchesPolicy(lower, policy));
  const blockedOperations = operationBlocks(lower);
  const execution = isExecution(lower);
  const readOnly = isReadOnly(lower);
  const requiredApprovals = unique(matched.map((policy) => policy.approval));
  const reasons: string[] = [];

  if (!text) reasons.push('No proposed action provided');
  if (matched.length === 0) reasons.push('No specific policy matched; default Phase 4 guard applies');
  if (execution && readOnly) reasons.push('Mixed intent detected (read-only words present, but execution verb dominates)');
  else if (execution) reasons.push('Execution intent detected');
  else if (readOnly) reasons.push('Read-only/dry-run intent detected');
  if (blockedOperations.length) reasons.push('Blocked operation detected');

  let verdict: PolicyVerdict;
  if (!text || blockedOperations.length) verdict = 'BLOCKED';
  else if (execution) verdict = 'NEEDS_PM_APPROVAL';
  else verdict = 'PASS_READ_ONLY';

  return {
    verdict,
    runtimeEnabled: false,
    phase4Definition: 'Read-only Risk Brain + Policy Evaluation Engine only; no autonomous execution',
    matchedPolicies: matched.map((policy) => ({
      id: policy.id,
      area: policy.area,
      riskLevel: policy.riskLevel,
      evidence: policy.evidence,
      approval: policy.approval,
      precondition: policy.precondition,
    })),
    reasons,
    requiredApprovals,
    blockedOperations,
    allowedOperations: [
      'read-only policy evaluation',
      'dry-run report generation',
      'PM action-plan recommendation without execution',
    ],
    stopOnFailure: true,
  };
}

export function formatPolicyAnswer(action: string, evaluation: PolicyEvaluation): string {
  const trimmed = action.trim();
  const lines: string[] = [
    'PHASE 4 POLICY EVALUATION',
    '----------------------------',
    `Action   : ${trimmed || '(empty)'}`,
    `Verdict  : ${evaluation.verdict}`,
    `Runtime  : NOT_ENABLED`,
    `Mode     : dry-run only (no execution)`,
    '',
  ];
  if (evaluation.matchedPolicies.length) {
    lines.push(`Matched policies (${evaluation.matchedPolicies.length}):`);
    for (const policy of evaluation.matchedPolicies) {
      lines.push(`- ${policy.id} ${policy.area} (${policy.riskLevel}, ${policy.evidence}, approval=${policy.approval})`);
    }
  } else {
    lines.push('Matched policies: none specific; default Phase 4 guard applies');
  }
  lines.push('');
  if (evaluation.requiredApprovals.length) {
    lines.push(`Required approvals: ${evaluation.requiredApprovals.join(', ')}`);
  }
  if (evaluation.blockedOperations.length) {
    lines.push('Blocked operations:');
    for (const block of evaluation.blockedOperations) lines.push(`- ${block}`);
  }
  if (evaluation.reasons.length) {
    lines.push('');
    lines.push('Reasoning:');
    for (const reason of evaluation.reasons) lines.push(`- ${reason}`);
  }
  lines.push('');
  lines.push('Next safe action:');
  if (evaluation.verdict === 'BLOCKED') {
    lines.push('- Stop. Convert to read-only audit/plan and request PM approval.');
  } else if (evaluation.verdict === 'NEEDS_PM_APPROVAL') {
    lines.push('- Prepare PM action-plan (no execution) and attach evidence per ladder above.');
  } else {
    lines.push('- Allowed read-only. Document findings before any change.');
  }
  return lines.join('\n').slice(0, 3900);
}

/**
 * Normalize an explicitly supplied project slug for citation rendering.
 * Pure helper — no process.env, no DEFAULTS import. Invalid/absent slugs return null.
 */
export function normalizedProjectSlug(projectSlug: string | undefined | null): string | null {
  if (!projectSlug) return null;
  const slug = projectSlug.trim();
  // Conservative slug shape: letters/digits plus dash/underscore/dot; rejects
  // separators, traversal, and empty strings. This is a citation label, not an
  // authorization boundary, but keeping it strict prevents misleading output.
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(slug)) return null;
  return slug;
}

export function formatPolicySources(action: string, evaluation: PolicyEvaluation, projectSlug?: string): string {
  const trimmed = action.trim();
  const slug = normalizedProjectSlug(projectSlug);
  const lines: string[] = [
    'PHASE 4 POLICY SOURCES',
    '----------------------------',
    `Action  : ${trimmed || '(empty)'}`,
    `Verdict : ${evaluation.verdict}`,
    `Mode    : sources (no execution)`,
    '',
  ];
  if (evaluation.matchedPolicies.length) {
    lines.push(`Citations (${evaluation.matchedPolicies.length}):`);
    for (const policy of evaluation.matchedPolicies) {
      lines.push(`- ${policy.id} ${policy.area}`);
      lines.push(`  precondition: ${policy.precondition}`);
      lines.push(`  evidence    : ${policy.evidence}`);
      lines.push(`  approval    : ${policy.approval}`);
    }
  } else {
    lines.push('Citations: no specific policy matched; refer to docs/blueprints/PHASE_4_RISK_POLICY_MATRIX_DRAFT.md default guard.');
  }
  lines.push('');
  lines.push('Source documents:');
    lines.push('- docs/blueprints/PHASE_4_RISK_POLICY_MATRIX_DRAFT.md');
    lines.push('- docs/blueprints/P002_ACTIVATION_GATE.md');
    lines.push('- docs/governance/NOUS_MISSION_BOUNDARY.md');
  if (slug) {
    // Project-specific citations are emitted only when a caller explicitly
    // supplies a validated active project slug — never from a compiled default.
    if (evaluation.matchedPolicies.some((p) => p.id === 'P-009')) lines.push(`- projects/${slug}/STOCK_DIVERGENCE_REPORT_PLAN.md`);
    if (evaluation.matchedPolicies.some((p) => p.id === 'P-005' || p.id === 'P-004')) lines.push(`- projects/${slug}/business_flow_briefs/rbac-permission.md`);
    if (evaluation.matchedPolicies.some((p) => p.id === 'P-008')) lines.push(`- projects/${slug}/business_flow_briefs/notification.md`);
  } else {
    lines.push('Project-specific citations omitted: no active project binding');
  }
  return lines.join('\n').slice(0, 3900);
}

export function formatPolicyPlan(action: string, evaluation: PolicyEvaluation): string {
  const trimmed = action.trim();
  const lines: string[] = [
    'PHASE 4 POLICY ACTION PLAN',
    '----------------------------',
    `Action  : ${trimmed || '(empty)'}`,
    `Verdict : ${evaluation.verdict}`,
    `Mode    : plan only (no execution)`,
    '',
  ];
  if (evaluation.verdict === 'BLOCKED') {
    lines.push('Step plan:');
    lines.push('1. Stop the proposed action.');
    if (evaluation.blockedOperations.length) {
      for (const block of evaluation.blockedOperations) lines.push(`2. Acknowledge block: ${block}`);
    }
    lines.push('3. Convert action into read-only audit/plan.');
    lines.push('4. Prepare evidence per ladder of every matched policy.');
    lines.push('5. Send to PM for written approval before any change.');
    lines.push('6. Do not enable Phase 4 runtime.');
  } else if (evaluation.verdict === 'NEEDS_PM_APPROVAL') {
    lines.push('Step plan:');
    lines.push('1. Draft PM action-plan describing scope, change, and rollback.');
    lines.push('2. Attach evidence per ladder for matched policies.');
    if (evaluation.requiredApprovals.length) lines.push(`3. Request approval level: ${evaluation.requiredApprovals.join(', ')}`);
    lines.push('4. Wait for PM written approval. Do not execute meanwhile.');
    lines.push('5. After approval, log decision and set guardrails (rollback, monitoring).');
  } else {
    lines.push('Step plan:');
    lines.push('1. Proceed read-only.');
    lines.push('2. Capture findings in a report (no app/runtime mutation).');
    lines.push('3. Share findings to PM as advisory.');
    lines.push('4. If escalation needed, file a follow-up task with risk level.');
  }
  lines.push('');
  lines.push('Guardrails always in effect:');
  lines.push('- Phase 4 runtime: NOT_ENABLED');
  lines.push('- Autonomous action: BLOCKED');
  lines.push('- No production deploy/migrate/seed');
  return lines.join('\n').slice(0, 3900);
}


