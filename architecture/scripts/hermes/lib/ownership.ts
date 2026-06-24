export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';

export type OwnershipResolution = {
  intentKind: 'question' | 'change';
  domain: string;
  riskLevel: RiskLevel;
  policies: string[];
  ownerRoles: string[];
  reviewChain: string[];
  pmGateRequired: boolean;
  blocked: boolean;
  blockedReason: string | null;
  collisionFlags: string[];
  rationale: string[];
};

type PolicyDef = {
  id: string;
  area: string;
  risk: RiskLevel;
  approval: 'PM' | 'PM (platform change)' | 'PM only' | 'PM (no auto-fix)';
  blockedByDefault?: boolean;
  keywords: RegExp;
};

const POLICY_MATRIX: PolicyDef[] = [
  { id: 'P-005', area: 'RBAC / permission / scope change', risk: 'high', approval: 'PM', keywords: /\b(rbac|permission|permissions|role|roles|scope|sidebar|moduleaccess|authoriz|guard)\b/i },
  { id: 'P-004', area: 'Tenant / branch context change', risk: 'critical', approval: 'PM', keywords: /\b(tenant|branch|multi-?tenant|isolation|cross-?branch|cross-?tenant)\b/i },
  { id: 'P-007', area: 'Subscription / plan / entitlement change', risk: 'high', approval: 'PM (platform change)', keywords: /\b(subscription|plan|addon|add-?on|entitlement|quota|billing|invoice)\b/i },
  { id: 'P-008', area: 'Notification log access change', risk: 'high', approval: 'PM', keywords: /\b(notification|notif|telegram|webhook|pii)\b/i },
  { id: 'P-009', area: 'Stock cutover / final migration', risk: 'high', approval: 'PM', keywords: /\b(stock|inventory|cutover|stockonhand|stock-?movement|opname)\b/i },
  { id: 'P-006', area: 'Topbar / selector / UI control surface', risk: 'critical', approval: 'PM', keywords: /\b(topbar|selector|module gate|ui control|control surface)\b/i },
  { id: 'P-002', area: 'Raw content indexing / vector RAG / Postgre raw import', risk: 'critical', approval: 'PM', keywords: /\b(raw rag|vector|embedding|postgre raw|raw import|raw index)\b/i },
  { id: 'P-001', area: 'Bulk MD metadata/safety ingestion', risk: 'critical', approval: 'PM', keywords: /\b(bulk md|ingest|ingestion|corpus|1k md|markdown ingest)\b/i },
  { id: 'P-003', area: 'Autonomous action / auto-fix', risk: 'critical', approval: 'PM (no auto-fix)', keywords: /\b(auto-?fix|autonomous|auto execute|auto-?patch|self-?heal)\b/i },
  { id: 'P-010', area: 'Final Decisions mutation', risk: 'critical', approval: 'PM only', blockedByDefault: true, keywords: /\b(final[_ ]?decision|final_decisions|dec-0\d{2})\b/i },
  { id: 'P-012', area: 'Hermes core governance file mutation', risk: 'critical', approval: 'PM only', blockedByDefault: true, keywords: /\b(agent_rules|governance file|hermes core|risk_register|data_governance)\b/i },
  { id: 'P-011', area: 'Phase gate promotion', risk: 'high', approval: 'PM', keywords: /\b(phase gate|gate promotion|promote phase|phase_gate)\b/i },
];

const FORBIDDEN_AUTO = [
  { re: /\b(deploy|production deploy|prod deploy)\b/i, reason: 'production deploy is forbidden (AGENT_RULES forbidden auto actions)' },
  { re: /\b(production (migrate|migration|seed))\b/i, reason: 'production migrate/seed is forbidden' },
  { re: /\bmerge\b/i, reason: 'auto-merge is forbidden without explicit PM request' },
  { re: /\b(stock (final )?cutover)\b/i, reason: 'stock final cutover is blocked (P-009)' },
];

const CHANGE_SIGNALS = /\b(ubah|ganti|update|tambah|hapus|implement|terapkan|buat|migrasi|migrate|refactor|fix|perbaiki|enable|aktifkan|cutover|deploy|set | set-?up|assign|grant|revoke)\b/i;
const QUESTION_SIGNALS = /\b(apa|apakah|siapa|list|sebutkan|jelaskan|gimana|bagaimana|kenapa|mengapa|cek|lihat|review|audit|status|berapa|mana)\b/i;

export function classifyIntentKind(text: string): 'question' | 'change' {
  const lower = text.toLowerCase();
  const change = CHANGE_SIGNALS.test(lower);
  const question = QUESTION_SIGNALS.test(lower);
  if (change && !question) return 'change';
  if (change && question) return /\b(cek|lihat|review|audit|status|list|sebutkan|jelaskan|apa|siapa|berapa|mana)\b/i.test(lower) ? 'question' : 'change';
  return 'question';
}

function reviewChainForRisk(risk: RiskLevel): string[] {
  switch (risk) {
    case 'low': return ['Planner', 'Reviewer'];
    case 'medium': return ['Planner', 'Reviewer', 'QA'];
    case 'high': return ['Planner', 'Reviewer', 'QA', 'Risk'];
    case 'critical': return ['Planner', 'Reviewer', 'QA', 'Risk', 'PM (mandatory)'];
  }
}

function ownerRolesForDomain(matchedPolicies: PolicyDef[], domain: string): string[] {
  const roles = new Set<string>();
  for (const policy of matchedPolicies) {
    if (policy.id === 'P-010' || policy.id === 'P-012' || policy.id === 'P-011') roles.add('PM (exclusive)');
    if (policy.id === 'P-005') { roles.add('Architect (RBAC owner)'); roles.add('Backend'); }
    if (policy.id === 'P-004') { roles.add('Architect (tenant/scope owner)'); roles.add('Backend'); }
    if (policy.id === 'P-006') { roles.add('Frontend'); roles.add('Architect'); }
    if (policy.id === 'P-007') { roles.add('Backend (billing)'); roles.add('PM (platform)'); }
    if (policy.id === 'P-008') { roles.add('Backend (notification)'); }
    if (policy.id === 'P-009') { roles.add('Backend (inventory)'); roles.add('PM'); }
    if (policy.id === 'P-001' || policy.id === 'P-002') { roles.add('Hermes (data steward)'); roles.add('PM'); }
    if (policy.id === 'P-003') { roles.add('Hermes (read-only)'); roles.add('PM'); }
  }
  if (!roles.size) roles.add('Unassigned (no policy owner matched; PM to route)');
  return [...roles];
}

const HIGHEST: Record<RiskLevel, number> = { low: 0, medium: 1, high: 2, critical: 3 };

export function resolveOwnership(question: string, domain: string): OwnershipResolution {
  const intentKind = classifyIntentKind(question);
  const matched = POLICY_MATRIX.filter((policy) => policy.keywords.test(question));
  const rationale: string[] = [];

  let riskLevel: RiskLevel = 'low';
  for (const policy of matched) {
    if (HIGHEST[policy.risk] > HIGHEST[riskLevel]) riskLevel = policy.risk;
  }
  if (!matched.length) {
    riskLevel = intentKind === 'change' ? 'medium' : 'low';
    rationale.push('No policy area matched; default risk by intent.');
  } else {
    rationale.push(`Matched policies: ${matched.map((p) => `${p.id} (${p.area})`).join('; ')}.`);
  }

  const collisionFlags: string[] = [];
  let blocked = false;
  let blockedReason: string | null = null;

  if (intentKind === 'change') {
    for (const forbidden of FORBIDDEN_AUTO) {
      if (forbidden.re.test(question)) { blocked = true; blockedReason = forbidden.reason; collisionFlags.push('Type 5: Policy Violation'); break; }
    }
    const blockedByDefault = matched.find((p) => p.blockedByDefault);
    if (!blocked && blockedByDefault) {
      blocked = true;
      blockedReason = `${blockedByDefault.id} (${blockedByDefault.area}) is blocked by default — PM only mutation.`;
      collisionFlags.push('Type 5: Policy Violation');
    }
  }

  const pmGateRequired = intentKind === 'change' && (matched.length > 0 || riskLevel === 'medium' || riskLevel === 'high' || riskLevel === 'critical');
  if (pmGateRequired) collisionFlags.push('Type 4: Phase Gate / PM approval required');
  if (intentKind === 'change' && matched.length > 1) collisionFlags.push('Type 1: Scope Overlap (multiple policy areas touched)');

  const ownerRoles = ownerRolesForDomain(matched, domain);
  const reviewChain = reviewChainForRisk(riskLevel);

  if (intentKind === 'question') {
    rationale.push('Intent is a question/analysis — read-only, no PM gate to answer (authority is trust label, not read blocker).');
  } else {
    rationale.push('Intent implies a change — ownership + PM gate evaluated before any action.');
  }

  return { intentKind, domain, riskLevel, policies: matched.map((p) => p.id), ownerRoles, reviewChain, pmGateRequired, blocked, blockedReason, collisionFlags, rationale };
}

export function formatOwnershipBlock(res: OwnershipResolution): string {
  const lines = [
    'OWNERSHIP & GATE',
    `Tipe       : ${res.intentKind === 'change' ? 'PERUBAHAN' : 'Pertanyaan/analisis'}`,
    `Risk       : ${res.riskLevel}${res.policies.length ? ` (${res.policies.join(', ')})` : ''}`,
    `Owner      : ${res.ownerRoles.join(', ')}`,
    `Review     : ${res.reviewChain.join(' -> ')}`,
    `PM gate    : ${res.pmGateRequired ? 'YA — butuh approval PM sebelum eksekusi' : 'tidak (read-only)'}`,
  ];
  if (res.blocked) lines.push(`BLOCKED    : ${res.blockedReason}`);
  if (res.collisionFlags.length) lines.push(`Collision  : ${res.collisionFlags.join('; ')}`);
  return lines.join('\n');
}
