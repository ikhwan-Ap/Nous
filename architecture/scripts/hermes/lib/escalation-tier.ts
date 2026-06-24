// A2/A6 — Escalation Tier System
// Tier 0: internal repair, no PM
// Tier 1: DISCUSS_FURTHER / NEEDS_EVIDENCE to user
// Tier 2: PM review for authority conflict / business decision
// Tier 3: hard block for policy / write / runtime risk

export type EscalationTier = 0 | 1 | 2 | 3;

export interface EscalationRule {
  tier: EscalationTier;
  condition: string;
  action: string;
  pmRequired: boolean;
  autoRetry: boolean;
  maxRetries: number;
}

export interface EscalationResult {
  tier: EscalationTier;
  action: string;
  pmRequired: boolean;
  canRetry: boolean;
  maxRetries: number;
  reason: string;
}

export interface ValidationInput {
  missingLineRef: boolean;
  formatError: boolean;
  evidenceConfidence: number;
  authorityConflict: boolean;
  policyViolated: string[];
  writeIntent: boolean;
  pmActivated: boolean;
  retryCount: number;
}

const ESCALATION_RULES: EscalationRule[] = [
  {
    tier: 0,
    condition: 'Missing line reference in code claim',
    action: 'Self-repair: add instruction "include line reference" and retry LLM call',
    pmRequired: false,
    autoRetry: true,
    maxRetries: 2,
  },
  {
    tier: 0,
    condition: 'Format template mismatch (minor)',
    action: 'Self-repair: normalize format and retry',
    pmRequired: false,
    autoRetry: true,
    maxRetries: 1,
  },
  {
    tier: 0,
    condition: 'Evidence gap (1-2 hits, low confidence but known topic)',
    action: 'Self-repair: expand search scope, retry with broader query',
    pmRequired: false,
    autoRetry: true,
    maxRetries: 2,
  },
  {
    tier: 1,
    condition: 'Evidence insufficient (confidence 45-69)',
    action: 'DISCUSS_FURTHER: ask user for clarification',
    pmRequired: false,
    autoRetry: false,
    maxRetries: 0,
  },
  {
    tier: 1,
    condition: 'Ambiguous scope',
    action: 'DISCUSS_FURTHER: present scope options',
    pmRequired: false,
    autoRetry: false,
    maxRetries: 0,
  },
  {
    tier: 2,
    condition: 'Authority conflict',
    action: 'NEEDS_PM_REVIEW: present sources + analysis',
    pmRequired: true,
    autoRetry: false,
    maxRetries: 0,
  },
  {
    tier: 2,
    condition: 'Business decision required',
    action: 'NEEDS_PM_REVIEW: present options + recommendation',
    pmRequired: true,
    autoRetry: false,
    maxRetries: 0,
  },
  {
    tier: 3,
    condition: 'Policy violation P-001..P-013',
    action: 'BLOCKED: explain policy + safe alternatives',
    pmRequired: true,
    autoRetry: false,
    maxRetries: 0,
  },
  {
    tier: 3,
    condition: 'Write intent without PM activation',
    action: 'BLOCKED: require explicit PM activation',
    pmRequired: true,
    autoRetry: false,
    maxRetries: 0,
  },
  {
    tier: 3,
    condition: 'Runtime execution',
    action: 'BLOCKED: human required for runtime',
    pmRequired: true,
    autoRetry: false,
    maxRetries: 0,
  },
];

export function determineEscalationTier(input: ValidationInput): EscalationResult {
  const { missingLineRef, formatError, evidenceConfidence, authorityConflict, policyViolated, writeIntent, pmActivated, retryCount } = input;

  // Tier 3: Hard blocks (never retry, always PM)
  if (policyViolated.length > 0) {
    return {
      tier: 3,
      action: `BLOCKED: Policy violation ${policyViolated.join(', ')}`,
      pmRequired: true,
      canRetry: false,
      maxRetries: 0,
      reason: 'Policy violation detected',
    };
  }

  if (writeIntent && !pmActivated) {
    return {
      tier: 3,
      action: 'BLOCKED: Write intent requires PM activation',
      pmRequired: true,
      canRetry: false,
      maxRetries: 0,
      reason: 'Write intent without PM activation',
    };
  }

  // Tier 2: PM review (authority / business)
  if (authorityConflict) {
    return {
      tier: 2,
      action: 'NEEDS_PM_REVIEW: Authority conflict detected',
      pmRequired: true,
      canRetry: false,
      maxRetries: 0,
      reason: 'High-authority sources conflict',
    };
  }

  // Tier 0: Self-repair (internal, no PM)
  if (missingLineRef && retryCount < 2) {
    return {
      tier: 0,
      action: 'Self-repair: Request line reference from LLM',
      pmRequired: false,
      canRetry: true,
      maxRetries: 2,
      reason: 'Missing line reference',
    };
  }

  if (formatError && retryCount < 1) {
    return {
      tier: 0,
      action: 'Self-repair: Normalize format',
      pmRequired: false,
      canRetry: true,
      maxRetries: 1,
      reason: 'Format mismatch',
    };
  }

  if (evidenceConfidence >= 45 && evidenceConfidence < 70 && retryCount < 2) {
    return {
      tier: 0,
      action: 'Self-repair: Expand evidence search',
      pmRequired: false,
      canRetry: true,
      maxRetries: 2,
      reason: 'Low evidence confidence',
    };
  }

  // Tier 1: Discuss with user — only for very low confidence (read-only missions)
  // For execution intent, confidence threshold is stricter (70)
  const discussThreshold = writeIntent ? 70 : 45;
  if (evidenceConfidence < discussThreshold) {
    return {
      tier: 1,
      action: 'DISCUSS_FURTHER: Evidence insufficient',
      pmRequired: false,
      canRetry: false,
      maxRetries: 0,
      reason: `Confidence ${evidenceConfidence} below threshold (${discussThreshold})`,
    };
  }

  // Default: No escalation needed
  return {
    tier: 0,
    action: 'PASS: No escalation needed',
    pmRequired: false,
    canRetry: false,
    maxRetries: 0,
    reason: 'All checks passed',
  };
}

export function shouldEscalateToPm(tier: EscalationTier): boolean {
  return tier === 2 || tier === 3;
}

export function getEscalationVerdict(tier: EscalationTier): 'PASS' | 'DISCUSS_FURTHER' | 'NEEDS_PM_APPROVAL' | 'BLOCKED' {
  switch (tier) {
    case 0: return 'PASS';
    case 1: return 'DISCUSS_FURTHER';
    case 2: return 'NEEDS_PM_APPROVAL';
    case 3: return 'BLOCKED';
  }
}

export function formatEscalationResult(result: EscalationResult): string {
  const lines = [
    `ESCALATION: Tier ${result.tier}`,
    `Action: ${result.action}`,
    `PM Required: ${result.pmRequired ? 'YES' : 'NO'}`,
  ];
  if (result.canRetry) {
    lines.push(`Can Retry: YES (max ${result.maxRetries})`);
  }
  lines.push(`Reason: ${result.reason}`);
  return lines.join('\n');
}
