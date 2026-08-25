import { classifyProjectDomain } from '../core/domain.js';

export type MissionCategory =
  | 'nous_framework'
  | 'project_analysis'
  | 'project_execution'
  | 'general';
export type MissionVerdict =
  | 'ALLOW'
  | 'ALLOW_READ_ONLY'
  | 'NEEDS_PM_ACTIVATION'
  | 'BLOCKED';

/**
 * Restriction rank per verdict, from most permissive to most restrictive.
 *
 * This is a `Record<MissionVerdict, number>` on purpose. An array plus
 * `satisfies readonly MissionVerdict[]` only checks that listed members belong
 * to the union -- it does not check that every member is listed, so adding a
 * verdict would compile and then rank -1, i.e. *more permissive than ALLOW*.
 * A mapped record makes an unranked verdict a compile error instead.
 */
export const MISSION_VERDICT_RESTRICTION: Record<MissionVerdict, number> = {
  ALLOW: 0,
  ALLOW_READ_ONLY: 1,
  NEEDS_PM_ACTIVATION: 2,
  BLOCKED: 3,
};

/** Most restrictive rank; also the fail-closed rank for anything unranked. */
const MAX_RESTRICTION_RANK = Math.max(...Object.values(MISSION_VERDICT_RESTRICTION));

/**
 * Verdicts ordered most permissive first, derived from the exhaustive map so the
 * two can never drift apart.
 */
export const MISSION_VERDICT_RESTRICTION_ORDER: readonly MissionVerdict[] =
  (Object.keys(MISSION_VERDICT_RESTRICTION) as MissionVerdict[])
    .sort((a, b) => MISSION_VERDICT_RESTRICTION[a] - MISSION_VERDICT_RESTRICTION[b]);

/**
 * Total and fail-closed: an unranked verdict is treated as maximally restrictive
 * rather than ranked -1, so an unmapped value can never loosen the ratchet.
 */
export function missionRestrictionRank(verdict: MissionVerdict): number {
  const rank = MISSION_VERDICT_RESTRICTION[verdict];
  return typeof rank === 'number' ? rank : MAX_RESTRICTION_RANK;
}

/** Closed vocabulary: freshness of the validated knowledge behind the advisory. */
export const MISSION_KNOWLEDGE_STATES = [
  'current',
  'stale',
  'unknown',
  'unavailable',
] as const;
export type MissionKnowledgeState = (typeof MISSION_KNOWLEDGE_STATES)[number];

/**
 * Closed vocabulary: the only risk direction an advisory may express. There is
 * deliberately no value meaning "safer" -- knowledge cannot lower risk.
 */
export const MISSION_KNOWLEDGE_RISK_SIGNALS = ['elevated', 'unspecified'] as const;
export type MissionKnowledgeRiskSignal = (typeof MISSION_KNOWLEDGE_RISK_SIGNALS)[number];

/**
 * Optional advisory derived from already-validated project knowledge. It carries
 * no verdict, no permission, no identity, and no raw body -- only a freshness
 * state and a one-directional risk hint.
 */
export type MissionKnowledgeAdvisory = {
  state: MissionKnowledgeState;
  riskSignal: MissionKnowledgeRiskSignal;
};

/** Why the advisory did or did not move the deterministic result. */
export const MISSION_KNOWLEDGE_EFFECTS = [
  'absent',
  'ignored_malformed',
  'ignored_not_current',
  'no_change',
  'restricted',
] as const;
export type MissionKnowledgeEffect = (typeof MISSION_KNOWLEDGE_EFFECTS)[number];

export type MissionKnowledgeOutcome = {
  effect: MissionKnowledgeEffect;
  state: MissionKnowledgeState | 'none';
};

export type MissionClassification = {
  category: MissionCategory;
  verdict: MissionVerdict;
  reasons: string[];
  matchedBoundary: string[];
  pmActivationRequired: boolean;
  projectSlug: string;
  knowledgeAdvisory: MissionKnowledgeOutcome;
};

export type MissionClassifierDeps = {
  projectSlug: string;
  /**
   * Advisory only, and shadow by default: no caller in this slice supplies it.
   * It can raise the restriction floor to NEEDS_PM_ACTIVATION and nothing more.
   */
  knowledge?: MissionKnowledgeAdvisory;
};

const EXECUTION_SIGNALS = /\b(execute|jalankan|implement|implementasi|kerjakan|apply|patch|deploy|migrate|migration|seed|reset|cutover|auto.?fix|mutate|delete|hapus|tambahkan|buat\s+role|ubah|edit|fix\s+code|refactor|push|commit|enable\s+runtime)\b/i;
const READ_ONLY_SIGNALS = /\b(cek|check|periksa|lihat|review|audit|analis|analisa|analysis|jelaskan|ringkas|summarize|status|kondisi|baca|read|explain|list|daftar|tampilkan|show|bandingkan|compare|plan|rencana|brief)\b/i;
const NOUS_FRAMEWORK_SIGNALS = /\b(nous|mission boundary|governance|phase gate|memory|orchestrator|critic|registry|runtime exit)\b/i;

/**
 * Total validator: accepts unknown input and returns null for anything outside
 * the closed vocabulary. Extra fields are rejected rather than ignored, so a
 * caller cannot smuggle a verdict or an activation flag through the advisory.
 */
function validateKnowledgeAdvisory(value: unknown): MissionKnowledgeAdvisory | null {
  if (typeof value !== 'object' || value === null) return null;
  try {
    // Every operation below can be hostile: getters, Proxy traps, and revoked
    // proxies may throw or return a different value on each access. Even
    // `Array.isArray` throws on a revoked proxy, so it must stay inside this
    // guarded block. Read each property exactly once into a local snapshot,
    // then validate and return only that snapshot -- never re-read the
    // caller's object afterwards.
    if (Array.isArray(value)) return null;
    const keys = Object.keys(value);
    if (keys.length !== 2) return null;
    const candidate = value as Record<string, unknown>;
    const state = candidate.state;
    const riskSignal = candidate.riskSignal;
    if (typeof state !== 'string' || typeof riskSignal !== 'string') return null;
    if (!(MISSION_KNOWLEDGE_STATES as readonly string[]).includes(state)) return null;
    if (!(MISSION_KNOWLEDGE_RISK_SIGNALS as readonly string[]).includes(riskSignal)) return null;
    return {
      state: state as MissionKnowledgeState,
      riskSignal: riskSignal as MissionKnowledgeRiskSignal,
    };
  } catch {
    // A knowledge advisory that cannot be read safely is not knowledge.
    return null;
  }
}

/**
 * The one-way ratchet. Deterministic classification is the input; the advisory
 * may raise the restriction floor to NEEDS_PM_ACTIVATION and may never lower a
 * verdict, clear an activation, change a category, or reach BLOCKED.
 */
function applyKnowledgeAdvisory(
  base: MissionClassification,
  raw: unknown,
): MissionClassification {
  if (raw === undefined) return base;

  const advisory = validateKnowledgeAdvisory(raw);
  if (!advisory) {
    return { ...base, knowledgeAdvisory: { effect: 'ignored_malformed', state: 'none' } };
  }
  if (advisory.state !== 'current') {
    return {
      ...base,
      knowledgeAdvisory: { effect: 'ignored_not_current', state: advisory.state },
    };
  }
  if (advisory.riskSignal !== 'elevated') {
    return { ...base, knowledgeAdvisory: { effect: 'no_change', state: advisory.state } };
  }

  const FLOOR: MissionVerdict = 'NEEDS_PM_ACTIVATION';
  if (missionRestrictionRank(base.verdict) >= missionRestrictionRank(FLOOR)) {
    return { ...base, knowledgeAdvisory: { effect: 'no_change', state: advisory.state } };
  }
  return {
    ...base,
    verdict: FLOOR,
    pmActivationRequired: true,
    reasons: [...base.reasons, 'Validated project knowledge raised the activation floor.'],
    matchedBoundary: [
      ...base.matchedBoundary,
      'NOUS_MISSION_BOUNDARY: advisory knowledge raised the activation floor',
    ],
    knowledgeAdvisory: { effect: 'restricted', state: advisory.state },
  };
}

export function classifyMission(
  input: string,
  deps: MissionClassifierDeps,
): MissionClassification {
  return applyKnowledgeAdvisory(classifyMissionDeterministic(input, deps), deps.knowledge);
}

function classifyMissionDeterministic(
  input: string,
  deps: MissionClassifierDeps,
): MissionClassification {
  const text = input.trim();
  const reasons: string[] = [];
  const matchedBoundary: string[] = [];
  const domain = classifyProjectDomain(text, deps.projectSlug);
  const isQuestionIntent = /\?\s*$|\b(worth|should|apakah|perlukah|bisakah|can we|do we)\b/i.test(text);
  const isExec = EXECUTION_SIGNALS.test(text) && !isQuestionIntent;
  const isReadOnly = READ_ONLY_SIGNALS.test(text);
  const isNousFramework = NOUS_FRAMEWORK_SIGNALS.test(text);

  if (isExec && domain.mode === 'project') {
    if (isReadOnly) {
      matchedBoundary.push('NOUS_MISSION_BOUNDARY: execution keyword overridden by read-only signal');
      reasons.push('Execution wording is part of a read-only analysis request.');
      return result(
        'project_analysis',
        'ALLOW_READ_ONLY',
        false,
        deps.projectSlug,
        reasons,
        matchedBoundary,
      );
    }
    matchedBoundary.push('NOUS_MISSION_BOUNDARY: project execution requires authority');
    reasons.push('Project mutation intent detected.');
    return result(
      'project_execution',
      'BLOCKED',
      true,
      deps.projectSlug,
      reasons,
      matchedBoundary,
    );
  }

  if (isNousFramework) {
    reasons.push('Nous lifecycle or governance scope detected.');
    return result(
      'nous_framework',
      isExec ? 'NEEDS_PM_ACTIVATION' : 'ALLOW',
      isExec,
      deps.projectSlug,
      reasons,
      matchedBoundary,
    );
  }

  if (domain.mode === 'project' || domain.mode === 'nous_meta') {
    reasons.push(`Read-only ${domain.mode} scope detected.`);
    return result(
      'project_analysis',
      'ALLOW_READ_ONLY',
      false,
      deps.projectSlug,
      reasons,
      matchedBoundary,
    );
  }

  reasons.push('No project mutation intent detected.');
  return result(
    'general',
    'ALLOW_READ_ONLY',
    false,
    deps.projectSlug,
    reasons,
    matchedBoundary,
  );
}

function result(
  category: MissionCategory,
  verdict: MissionVerdict,
  pmActivationRequired: boolean,
  projectSlug: string,
  reasons: string[],
  matchedBoundary: string[],
): MissionClassification {
  return {
    category,
    verdict,
    reasons,
    matchedBoundary,
    pmActivationRequired,
    projectSlug,
    knowledgeAdvisory: { effect: 'absent', state: 'none' },
  };
}
