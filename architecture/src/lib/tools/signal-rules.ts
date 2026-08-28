import type { SignalTier } from './signal-detector.js';

export type SignalPattern = {
  readonly source: string;
  readonly flags: string;
  exec(value: string): RegExpExecArray | null;
};

export type SignalRule = {
  readonly id: string;
  readonly tier: SignalTier;
  readonly pattern: SignalPattern;
  readonly sizeCondition?: { readonly min?: number; readonly max?: number };
  readonly description: string;
};

export type SignalRuleMatch = {
  rule: SignalRule;
  matchedText: string;
};

/**
 * Freeze a rule and its nested values so the shared vocabulary cannot be
 * re-tiered, re-pointed, or widened by an importer. The source-authored RegExp
 * stays private behind a frozen matcher wrapper, so mutating APIs such as
 * `RegExp.prototype.compile` cannot reach its internal slots.
 */
function freezePattern(pattern: RegExp): SignalPattern {
  const matcher = new RegExp(pattern.source, pattern.flags);
  return Object.freeze({
    source: matcher.source,
    flags: matcher.flags,
    exec: (value: string) => matcher.exec(value),
  });
}

function freezeRule(rule: SignalRule): SignalRule {
  const frozen = { ...rule, pattern: freezePattern(rule.pattern as RegExp) };
  if (frozen.sizeCondition) Object.freeze(frozen.sizeCondition);
  return Object.freeze(frozen);
}

/**
 * Deeply frozen signal vocabulary. Every importer shares this exact object
 * graph, so a mutable table would let one caller silently re-classify every
 * later request in the process. Frozen here rather than defensively copied at
 * each read: the values are fixed literals and identity is part of the match
 * contract (`SignalRuleMatch.rule` is the shared rule).
 */
export const SIGNAL_RULES: readonly SignalRule[] = Object.freeze(([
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
    id: 'SR-008',
    tier: 'SIGNAL_CRITICAL',
    pattern: /\b(permission|authorization|tenant|multi-?tenant|isolation|cross-?tenant)\b/i,
    description: 'Authorization or isolation boundary',
  },
  {
    id: 'SR-010',
    tier: 'SIGNAL_CRITICAL',
    pattern: /\b(deploy|production|migrate|migration|migrasi|seed)\b|\b(reset|delete|hapus|drop|truncate|kosongkan)\s+(from|db|database|table|tabel|schema|data|cache|state|production|prod)\b/i,
    description: 'Destructive / deployment action',
  },
  {
    id: 'SR-011',
    tier: 'SIGNAL_CRITICAL',
    pattern: /\b(schema\.prisma|db:seed|prisma migrate|cutover final)\b/i,
    description: 'Schema / DB mutation',
  },
  {
    id: 'SR-018',
    tier: 'SIGNAL_HEAVY',
    pattern: /\b(file_review|multi.?file\s+(scan|audit|review|analysis)|forensik\s+(scan|audit|review|analisis))\b/i,
    description: 'Multi-file review / audit request',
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
] satisfies SignalRule[]).map(freezeRule));

export function matchRules(
  question: string,
  inputSize: number,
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
