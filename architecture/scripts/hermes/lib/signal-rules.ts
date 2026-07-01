import type { SignalTier } from './signal-detector.js';
import type { MissionClassification } from './mission-classifier.js';
import type { TaskRoute } from './task-router.js';

export type SignalRule = {
  id: string;
  tier: SignalTier;
  pattern: RegExp;
  sizeCondition?: { min?: number; max?: number };
  description: string;
};

export type SignalRuleMatch = {
  rule: SignalRule;
  matchedText: string;
};

export const SIGNAL_RULES: SignalRule[] = [
  {
    id: 'SR-001',
    tier: 'SIGNAL_LIGHT',
    pattern: /^(halo|hai|hi|hey|oke|ok|sip|baik|yuk|lanjut|gas|thx|thanks|makasih|terima kasih)[\s!?.]*$/i,
    sizeCondition: { max: 50 },
    description: 'Greeting / acknowledgment',
  },
  {
    id: 'SR-002',
    tier: 'SIGNAL_LIGHT',
    pattern: /^(status|ping|ready|alive|siap)\s*[?]?\s*$/i,
    sizeCondition: { max: 30 },
    description: 'Health check / status ping',
  },
  {
    id: 'SR-003',
    tier: 'SIGNAL_MEDIUM',
    pattern: /\b(jelaskan|explain|summarize|ringkas|describe|deskripsikan|ceritakan)\b/i,
    sizeCondition: { min: 100, max: 10000 },
    description: 'Explain / summarize request with moderate input',
  },
  {
    id: 'SR-004',
    tier: 'SIGNAL_MEDIUM',
    pattern: /\b(cek|check|review|audit|periksa|lihat|show|list|daftar)\b/i,
    sizeCondition: { min: 50, max: 10000 },
    description: 'Read-only check / review',
  },
  {
    id: 'SR-005',
    tier: 'SIGNAL_HEAVY',
    pattern: /\b(design|arsitektur|architecture|rancang|redesign|refactor|brainstorm|rencana)\b|\bplan\b(?!\s+mode)/i,
    sizeCondition: { min: 200 },
    description: 'Architecture / design / planning request',
  },
  {
    id: 'SR-006',
    tier: 'SIGNAL_HEAVY',
    pattern: /\b(analisis mendalam|deep analysis|full audit|comprehensive|lengkap|menyeluruh)\b/i,
    description: 'Deep analysis request',
  },
  {
    id: 'SR-007',
    tier: 'SIGNAL_CRITICAL',
    pattern: /\b(payment(?:\s+gateway)?|pembayaran|stripe|xendit|midtrans)\b/i,
    description: 'Payment domain (high-risk)',
  },
  {
    id: 'SR-008',
    tier: 'SIGNAL_CRITICAL',
    pattern: /\b(rbac|permission|role|tenant|multi-?tenant|isolation|cross-?tenant)\b/i,
    description: 'RBAC / tenant domain (high-risk)',
  },
  {
    id: 'SR-009',
    tier: 'SIGNAL_CRITICAL',
    pattern: /\b(stock|inventory|cutover|opname|stock-?movement)\b/i,
    description: 'Stock / inventory domain (high-risk)',
  },
  {
    id: 'SR-010',
    tier: 'SIGNAL_CRITICAL',
    pattern: /\b(deploy|production|migrate|migration|seed)\b|\b(reset|delete|hapus|drop)\s+(db|database|table|schema|data|cache|state|production|prod)\b/i,
    description: 'Destructive / deployment action',
  },
  {
    id: 'SR-011',
    tier: 'SIGNAL_CRITICAL',
    pattern: /\b(schema\.prisma|db:seed|prisma migrate|cutover final)\b/i,
    description: 'Schema / DB mutation',
  },
  {
    id: 'SR-012',
    tier: 'SIGNAL_HEAVY',
    pattern: /./,
    sizeCondition: { min: 10000 },
    description: 'Large input (>10K chars) auto-classified as heavy',
  },
  {
    id: 'SR-018',
    tier: 'SIGNAL_HEAVY',
    pattern: /\b(task_swarm|multi.?file\s+(scan|audit|review|analysis)|forensik\s+(scan|audit|review|analisis))\b/i,
    description: 'Multi-file swarm review / audit request',
  },
  // Mechanical: batch file transform / pattern replacement
  {
    id: 'SR-013',
    tier: 'SIGNAL_MECHANICAL',
    pattern: /\b(convert|replace|rename|refactor)\s+\d+\s*(file|component|select|import|module|class|function|variable)\b/i,
    description: 'Batch convert/replace/rename across multiple files',
  },
  {
    id: 'SR-014',
    tier: 'SIGNAL_MECHANICAL',
    pattern: /\b(replace\s+pattern|apply\s+template|bulk\s+replace|batch\s+(edit|transform|update|rename))\b/i,
    description: 'Pattern replacement / template application across files',
  },
  {
    id: 'SR-015',
    tier: 'SIGNAL_MECHANICAL',
    pattern: /\b(rename\s+import|rename\s+variable|rename\s+file|move\s+import)\b/i,
    description: 'Rename/move import or variable across files',
  },
  {
    id: 'SR-016',
    tier: 'SIGNAL_MECHANICAL',
    pattern: /\bconvert\s+\d+\s*(select|component|button|input|modal|table|form)\s+to\s+(shadcn|mui|antd|custom)\b/i,
    description: 'Batch UI component conversion (e.g. convert 8 select to shadcn)',
  },
  {
    id: 'SR-017',
    tier: 'SIGNAL_MECHANICAL',
    pattern: /\b(apply\s+same\s+template|apply\s+same\s+pattern)\s+to\s+multiple\b/i,
    description: 'Apply same template/pattern to multiple components',
  },
];

export function matchRules(
  question: string,
  inputSize: number,
  mission?: MissionClassification,
  route?: TaskRoute,
): SignalRuleMatch[] {
  const matches: SignalRuleMatch[] = [];

  for (const rule of SIGNAL_RULES) {
    if (rule.sizeCondition) {
      if (rule.sizeCondition.min !== undefined && inputSize < rule.sizeCondition.min) continue;
      if (rule.sizeCondition.max !== undefined && inputSize > rule.sizeCondition.max) continue;
    }

    const match = rule.pattern.exec(question);
    if (match) {
      matches.push({ rule, matchedText: match[0] });
    }
  }

  return matches;
}

export function highestTier(matches: SignalRuleMatch[]): SignalTier | null {
  if (!matches.length) return null;

  const priority: Record<SignalTier, number> = {
    SIGNAL_CACHED: 0,
    SIGNAL_LIGHT: 1,
    SIGNAL_MEDIUM: 2,
    SIGNAL_MECHANICAL: 3,
    SIGNAL_HEAVY: 4,
    SIGNAL_CRITICAL: 5,
  };

  let highest: SignalRuleMatch = matches[0];
  for (const m of matches) {
    if (priority[m.rule.tier] > priority[highest.rule.tier]) {
      highest = m;
    }
  }

  return highest.rule.tier;
}
