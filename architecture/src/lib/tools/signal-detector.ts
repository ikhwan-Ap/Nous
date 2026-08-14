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

/** Agent-facing routing lane (derived from tier; does not replace SignalTier). */
export type SignalLane = 'chat' | 'analyze' | 'execute';

export type SignalDetectionResult = {
  tier: SignalTier;
  handler: 'nous_direct' | 'nous_composer_single' | 'executor_pool' | 'composer_chain' | 'composer_chain_pm_gate' | 'cache_return';
  shouldCompress: boolean;
  maxRoles: number;
  estimatedTokens: number;
  reason: string;
  matchedRules: SignalRuleMatch[];
  timestamp: number;
  /** Worker-first routing hints (additive; does not remove existing fields). */
  preferredTools: string[];
  /** True for HEAVY/CRITICAL/MECHANICAL — do not use synthesize_with_role / compose_context alone. */
  avoidDirectLlm: boolean;
  /** Agent-facing lane: LIGHT|MEDIUM|CACHED → chat; HEAVY|CRITICAL → analyze; MECHANICAL → execute. */
  lane: SignalLane;
  /** Short agent instruction for the lane (honor preferredTools / avoidDirectLlm). */
  oneLiner: string;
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
      ...routingHintsFor('SIGNAL_CACHED'),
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
    ...routingHintsFor(tier),
  };
}

/** Map internal SignalTier → agent-facing lane (additive label only). */
export function laneFor(tier: SignalTier): SignalLane {
  if (tier === 'SIGNAL_MECHANICAL') return 'execute';
  if (tier === 'SIGNAL_HEAVY' || tier === 'SIGNAL_CRITICAL') return 'analyze';
  return 'chat'; // LIGHT, MEDIUM, CACHED
}

function oneLinerFor(lane: SignalLane, tier: SignalTier): string {
  switch (lane) {
    case 'chat':
      return 'Lane chat: answer direct or compose_context + synthesize_with_role once; escalate multi-file/audit/feature work.';
    case 'analyze':
      return tier === 'SIGNAL_CRITICAL'
        ? 'Lane analyze: run action_gate + mission_boundary_check first, then parallel_composer_chain / composer_chain; do not synthesize_with_role.'
        : 'Lane analyze: use parallel_composer_chain or composer_chain; do not synthesize_with_role.';
    case 'execute':
      return 'Lane execute: executor_pool / executor_dispatch only (pmApproved + allowedFiles); poll job_status; do not synthesize_with_role.';
  }
}

function routingHintsFor(
  tier: SignalTier,
): Pick<SignalDetectionResult, 'preferredTools' | 'avoidDirectLlm' | 'lane' | 'oneLiner'> {
  const lane = laneFor(tier);
  const oneLiner = oneLinerFor(lane, tier);
  switch (tier) {
    case 'SIGNAL_LIGHT':
      return { preferredTools: [], avoidDirectLlm: false, lane, oneLiner };
    case 'SIGNAL_MEDIUM':
      return { preferredTools: ['compose_context', 'synthesize_with_role'], avoidDirectLlm: false, lane, oneLiner };
    case 'SIGNAL_MECHANICAL':
      return { preferredTools: ['executor_pool', 'executor_dispatch', 'job_status'], avoidDirectLlm: true, lane, oneLiner };
    case 'SIGNAL_HEAVY':
      return { preferredTools: ['composer_chain', 'parallel_composer_chain', 'job_status'], avoidDirectLlm: true, lane, oneLiner };
    case 'SIGNAL_CRITICAL':
      return {
        preferredTools: ['action_gate', 'mission_boundary_check', 'parallel_composer_chain', 'job_status'],
        avoidDirectLlm: true,
        lane,
        oneLiner,
      };
    case 'SIGNAL_CACHED':
      return { preferredTools: [], avoidDirectLlm: false, lane, oneLiner };
  }
}

/** HEAVY / CRITICAL / MECHANICAL → workers only; synthesize_with_role must refuse. */
export function isWorkerFirstTier(tier: SignalTier): boolean {
  return tier === 'SIGNAL_HEAVY' || tier === 'SIGNAL_CRITICAL' || tier === 'SIGNAL_MECHANICAL';
}

export type SynthesizeWorkerFirstRefusal = {
  ok: false;
  blocked: true;
  reason: 'worker_first';
  avoidDirectLlm: true;
  preferredTools: string[];
  signalTier: SignalTier;
  message: string;
};

/** Structured refusal for synthesize_with_role when signal is worker-first. */
export function synthesizeWorkerFirstRefusal(signal: SignalDetectionResult): SynthesizeWorkerFirstRefusal {
  return {
    ok: false,
    blocked: true,
    reason: 'worker_first',
    avoidDirectLlm: true,
    preferredTools: signal.preferredTools,
    signalTier: signal.tier,
    message: 'Use composer/executor workers; synthesize_with_role is MEDIUM-only.',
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
