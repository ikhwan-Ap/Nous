import type { MissionClassification } from './mission-classifier.js';
import type { SignalRule, SignalRuleMatch } from './signal-rules.js';
import { SIGNAL_RULES, matchRules } from './signal-rules.js';

export type SignalTier = 'SIGNAL_LIGHT' | 'SIGNAL_MEDIUM' | 'SIGNAL_MECHANICAL' | 'SIGNAL_HEAVY' | 'SIGNAL_CRITICAL' | 'SIGNAL_CACHED';

export type SignalDetectionInput = {
  question: string;
  inputSize: number;
  mission?: MissionClassification;
  cacheHit?: boolean;
  sessionToken?: string;
  projectSlug?: string;
};

/** Agent-facing routing lane (derived from tier; does not replace SignalTier). */
export type SignalLane = 'chat' | 'analyze' | 'execute';

export type SignalDetectionResult = {
  tier: SignalTier;
  shouldCompress: boolean;
  estimatedTokens: number;
  reason: string;
  matchedRules: SignalRuleMatch[];
  timestamp: number;
  lane: SignalLane;
};

export function detectSignal(input: SignalDetectionInput): SignalDetectionResult {
  const { question, inputSize, mission, cacheHit } = input;
  const now = Date.now();

  if (cacheHit) {
    return {
      tier: 'SIGNAL_CACHED',
      shouldCompress: false,
      estimatedTokens: 0,
      reason: 'Cache hit — reuse previous result',
      matchedRules: [],
      timestamp: now,
      lane: laneFor('SIGNAL_CACHED'),
    };
  }

  const matchedRules = matchRules(question, inputSize);
  const tier = resolveTier(inputSize, matchedRules, mission);

  return {
    tier,
    shouldCompress:
      tier === 'SIGNAL_HEAVY'
      || tier === 'SIGNAL_CRITICAL'
      || inputSize >= 10_000,
    estimatedTokens: estimateTokens(tier, inputSize),
    reason: buildReason(tier, matchedRules, inputSize),
    matchedRules,
    timestamp: now,
    lane: laneFor(tier),
  };
}

/** Map internal SignalTier → agent-facing lane (additive label only). */
export function laneFor(tier: SignalTier): SignalLane {
  if (tier === 'SIGNAL_MECHANICAL') return 'execute';
  if (tier === 'SIGNAL_HEAVY' || tier === 'SIGNAL_CRITICAL') return 'analyze';
  return 'chat'; // LIGHT, MEDIUM, CACHED
}

function resolveTier(
  inputSize: number,
  matchedRules: SignalRuleMatch[],
  mission?: MissionClassification,
): SignalTier {
  // Critical always wins (high-risk domains override everything)
  const hasCriticalRule = matchedRules.some((r) => r.rule.tier === 'SIGNAL_CRITICAL');
  if (hasCriticalRule) return 'SIGNAL_CRITICAL';

  if (mission?.verdict === 'BLOCKED' || mission?.verdict === 'NEEDS_PM_ACTIVATION') {
    return 'SIGNAL_CRITICAL';
  }

  // Mechanical: batch file transform / pattern replacement (below critical, above heavy)
  const hasMechanicalRule = matchedRules.some((r) => r.rule.tier === 'SIGNAL_MECHANICAL');
  if (hasMechanicalRule) return 'SIGNAL_MECHANICAL';

  const hasHeavyRule = matchedRules.some((r) => r.rule.tier === 'SIGNAL_HEAVY');
  if (hasHeavyRule) return 'SIGNAL_HEAVY';

  const hasMediumRule = matchedRules.some((r) => r.rule.tier === 'SIGNAL_MEDIUM');
  if (hasMediumRule) return 'SIGNAL_MEDIUM';

  return 'SIGNAL_LIGHT';
}

function estimateTokens(tier: SignalTier, inputSize: number): number {
  switch (tier) {
    case 'SIGNAL_LIGHT': return 0;
    case 'SIGNAL_MEDIUM': return Math.min(inputSize, 10000);
    case 'SIGNAL_MECHANICAL': return inputSize + 8 * 500;
    case 'SIGNAL_HEAVY': return inputSize + 4 * 500;
    case 'SIGNAL_CRITICAL': return inputSize + 5 * 500;
    case 'SIGNAL_CACHED': return 0;
  }
}

function buildReason(tier: SignalTier, matchedRules: SignalRuleMatch[], inputSize: number): string {
  const parts: string[] = [];

  if (matchedRules.length) {
    parts.push(`rules: ${matchedRules.map((r) => r.rule.id).join(', ')}`);
  }

  parts.push(`inputSize=${inputSize}`);
  parts.push(`tier=${tier}`);

  return parts.join('; ');
}
