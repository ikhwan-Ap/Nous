import type { MissionClassification } from './mission-classifier.js';
import type { TaskRoute } from './task-router.js';
import type { SignalRule, SignalRuleMatch } from './signal-rules.js';
import { SIGNAL_RULES, matchRules } from './signal-rules.js';

export type SignalTier = 'SIGNAL_LIGHT' | 'SIGNAL_MEDIUM' | 'SIGNAL_MECHANICAL' | 'SIGNAL_HEAVY' | 'SIGNAL_CRITICAL' | 'SIGNAL_CACHED';

export type SignalDetectionInput = {
  question: string;
  inputSize: number;
  mission?: MissionClassification;
  route?: TaskRoute;
  cacheHit?: boolean;
  sessionToken?: string;
  projectSlug?: string;
};

export type SignalDetectionResult = {
  tier: SignalTier;
  handler: 'nous_direct' | 'nous_composer_single' | 'executor_pool' | 'composer_chain' | 'composer_chain_pm_gate' | 'cache_return';
  shouldCompress: boolean;
  maxRoles: number;
  estimatedTokens: number;
  reason: string;
  matchedRules: SignalRuleMatch[];
  timestamp: number;
};

export function detectSignal(input: SignalDetectionInput): SignalDetectionResult {
  const { question, inputSize, mission, route, cacheHit } = input;
  const now = Date.now();

  if (cacheHit) {
    return {
      tier: 'SIGNAL_CACHED',
      handler: 'cache_return',
      shouldCompress: false,
      maxRoles: 0,
      estimatedTokens: 0,
      reason: 'Cache hit — reuse previous result',
      matchedRules: [],
      timestamp: now,
    };
  }

  const matchedRules = matchRules(question, inputSize, mission, route);
  const tier = resolveTier(inputSize, matchedRules, mission, route);

  return {
    tier,
    handler: handlerFor(tier),
    shouldCompress: tier === 'SIGNAL_HEAVY' || tier === 'SIGNAL_CRITICAL',
    maxRoles: maxRolesFor(tier),
    estimatedTokens: estimateTokens(tier, inputSize),
    reason: buildReason(tier, matchedRules, inputSize),
    matchedRules,
    timestamp: now,
  };
}

function resolveTier(
  inputSize: number,
  matchedRules: SignalRuleMatch[],
  mission?: MissionClassification,
  route?: TaskRoute,
): SignalTier {
  // Critical always wins (high-risk domains override everything)
  const hasCriticalRule = matchedRules.some((r) => r.rule.tier === 'SIGNAL_CRITICAL');
  if (hasCriticalRule) return 'SIGNAL_CRITICAL';

  if (mission?.verdict === 'BLOCKED' || mission?.verdict === 'NEEDS_PM_ACTIVATION') {
    return 'SIGNAL_CRITICAL';
  }

  if (route?.complexity === 'execution') return 'SIGNAL_CRITICAL';

  // Mechanical: batch file transform / pattern replacement (below critical, above heavy)
  const hasMechanicalRule = matchedRules.some((r) => r.rule.tier === 'SIGNAL_MECHANICAL');
  if (hasMechanicalRule) return 'SIGNAL_MECHANICAL';

  const hasHeavyRule = matchedRules.some((r) => r.rule.tier === 'SIGNAL_HEAVY');
  if (hasHeavyRule || inputSize > 10000) return 'SIGNAL_HEAVY';
  if (route?.complexity === 'high') return 'SIGNAL_HEAVY';

  const hasMediumRule = matchedRules.some((r) => r.rule.tier === 'SIGNAL_MEDIUM');
  if (hasMediumRule || inputSize > 1000) return 'SIGNAL_MEDIUM';
  if (route?.complexity === 'medium') return 'SIGNAL_MEDIUM';

  return 'SIGNAL_LIGHT';
}

function handlerFor(tier: SignalTier): SignalDetectionResult['handler'] {
  switch (tier) {
    case 'SIGNAL_LIGHT': return 'nous_direct';
    case 'SIGNAL_MEDIUM': return 'nous_composer_single';
    case 'SIGNAL_MECHANICAL': return 'executor_pool';
    case 'SIGNAL_HEAVY': return 'composer_chain';
    case 'SIGNAL_CRITICAL': return 'composer_chain_pm_gate';
    case 'SIGNAL_CACHED': return 'cache_return';
  }
}

function maxRolesFor(tier: SignalTier): number {
  switch (tier) {
    case 'SIGNAL_LIGHT': return 0;
    case 'SIGNAL_MEDIUM': return 1;
    case 'SIGNAL_MECHANICAL': return 8; // up to 8 parallel workers
    case 'SIGNAL_HEAVY': return 4;
    case 'SIGNAL_CRITICAL': return 5;
    case 'SIGNAL_CACHED': return 0;
  }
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

// G-001: Signal preflight enforcement
export type ToolPolicy = {
  allows: (toolName: string) => boolean;
  maxInputTokens: number;
  requiresSignal: boolean;
};

export function deriveToolPolicy(signal: SignalDetectionResult): ToolPolicy {
  const lightBlockedTools = ['skill_view', 'compose_context', 'parallel_composer_chain', 'synthesize_with_role', 'composer_chain'];
  const parallelTools = ['parallel_composer_chain', 'composer_chain'];
  const mediumTools = ['governance_memory_search', 'task_index', 'project_brief'];
  
  switch (signal.tier) {
    case 'SIGNAL_LIGHT':
      return {
        allows: (toolName: string) => !lightBlockedTools.includes(toolName) && !mediumTools.includes(toolName),
        maxInputTokens: 1000,
        requiresSignal: false,
      };
    case 'SIGNAL_MEDIUM':
      return {
        allows: (toolName: string) => !parallelTools.includes(toolName),
        maxInputTokens: 10000,
        requiresSignal: true,
      };
    case 'SIGNAL_MECHANICAL':
      return {
        allows: (toolName: string) => toolName === 'executor_pool' || toolName === 'detect_signal' || toolName === 'action_gate' || toolName === 'mission_boundary_check',
        maxInputTokens: 128000,
        requiresSignal: true,
      };
    case 'SIGNAL_HEAVY':
    case 'SIGNAL_CRITICAL':
      return {
        allows: () => true,
        maxInputTokens: 128000,
        requiresSignal: true,
      };
    case 'SIGNAL_CACHED':
      return {
        allows: () => true,
        maxInputTokens: 0,
        requiresSignal: false,
      };
  }
}

export function formatPolicyRefusal(toolName: string, tier: SignalTier): string {
  return `Tool "${toolName}" is not allowed for ${tier}. ` +
    `Use lighter query or escalate signal tier.`;
}
