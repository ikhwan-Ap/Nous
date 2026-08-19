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

const CHANGE_SIGNALS = /\b(ubah|ganti|update|tambah|hapus|delete|implement|terapkan|buat|migrasi|migrate|refactor|fix|perbaiki|enable|aktifkan|cutover|deploy|set|setup|assign|grant|revoke)\b/i;
const READ_ONLY_PREFIX = /^(apa|apakah|siapa|list|sebutkan|jelaskan|gimana|bagaimana|kenapa|mengapa|cek|lihat|review|audit|status|berapa|mana)\b/i;
const FORBIDDEN_CHANGE = /\b(production|prod|deploy|merge|schema|migration|migrate|seed|cutover|delete|hapus|credential|secret|permission|authorization)\b/i;

export function classifyIntentKind(text: string): 'question' | 'change' {
  return CHANGE_SIGNALS.test(text) ? 'change' : 'question';
}

export function isReadOnlyIntent(text: string): boolean {
  return READ_ONLY_PREFIX.test(text.trim()) && !CHANGE_SIGNALS.test(text);
}

export function resolveOwnership(question: string, domain: string): OwnershipResolution {
  const intentKind = classifyIntentKind(question);
  const blocked = intentKind === 'change' && FORBIDDEN_CHANGE.test(question);
  const riskLevel: RiskLevel = blocked ? 'high' : intentKind === 'change' ? 'medium' : 'low';
  const pmGateRequired = intentKind === 'change';

  return {
    intentKind,
    domain,
    riskLevel,
    policies: [],
    ownerRoles: [pmGateRequired ? 'Project authority' : 'Current agent'],
    reviewChain: pmGateRequired ? ['Planner', 'Reviewer', 'Project authority'] : ['Current agent'],
    pmGateRequired,
    blocked,
    blockedReason: blocked ? 'Sensitive mutation requires a validated authority decision.' : null,
    collisionFlags: pmGateRequired ? ['Mutation requires authority'] : [],
    rationale: [
      intentKind === 'change'
        ? 'Mutation intent detected; caller-controlled approval is not authority.'
        : 'Read-only question; answer from current evidence.',
    ],
  };
}

export function formatOwnershipBlock(res: OwnershipResolution): string {
  const lines = [
    'OWNERSHIP & GATE',
    `Type       : ${res.intentKind === 'change' ? 'change' : 'read-only analysis'}`,
    `Risk       : ${res.riskLevel}`,
    `Owner      : ${res.ownerRoles.join(', ')}`,
    `Review     : ${res.reviewChain.join(' -> ')}`,
    `Authority  : ${res.pmGateRequired ? 'required before execution' : 'not required for read-only answer'}`,
  ];
  if (res.blocked) lines.push(`BLOCKED    : ${res.blockedReason}`);
  return lines.join('\n');
}
