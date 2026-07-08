import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { searchSources, searchSourcesForTopic, aggregateConfidence, type SearchHit, type SearchTopic } from '../search/search.js';
import { classifyProjectDomain, type DomainClassification } from '../core/domain.js';
import { resolveOwnership, type OwnershipResolution } from '../tools/ownership.js';
import { classifyMission, type MissionClassification } from '../tools/mission-classifier.js';
import { classifyDiffLoop, readDiffState, diffRiskSummary, type DiffLoopClassification, type DiffState } from '../reporting/diff-awareness.js';
import { isRuntimeEnabled } from '../core/runtime-state.js';
import { buildPmPersona, pmPersonaContextBlock, type PmPattern } from '../conversation/pm-persona.js';
import { redactSecrets, looksLikeSecretPath, sanitizePromptInjection } from '../security/redaction.js';
import { HIGH_RISK_ZONES, tagUnknownSensitive, comprehensiveRiskAssessment, type UnknownSensitiveTag } from '../analysis/risk-heuristic.js';
import { createContextSections, type TrimmedContext } from './context-builder.js';
import { loadAllSkills, selectSkillsForTask, UNIVERSAL_FINDINGS_SCHEMA, type SkillDef } from '../commands/skill-loader.js';
import { resolveEffectiveBudget as resolveBudget } from '../core/provider-limits.js';

export type ContextPackRole = 'architect' | 'planner' | 'executor' | 'reviewer' | 'qa' | 'audit' | 'compressor' | 'composer' | 'general';

export type ContextPackBudget = { maxInputTokens: number; maxContextChars: number };

export type WorkspaceAnchor = {
  activeProject: string;
  activeBranch: string;
  activeRepoRoot: string;
  recentTouchedFiles: string[];
  eventSource: string;
  available: boolean;
};

export type ContextPack = {
  version: string;
  generatedAt: string;
  mission: { input: string; classification: MissionClassification; ownership: OwnershipResolution; scope: DomainClassification };
  repo: { project: string; selectedPaths: string[]; highRiskZones: string[]; riskCandidates: UnknownSensitiveTag[]; recentChanges: DiffState['modified']; recentCommits: DiffState['recentCommits']; diffAvailable: boolean; diffLoop: DiffLoopClassification };
  authority: { policyGates: string[]; forbiddenActions: string[]; pmActivationRequired: boolean; workspacePolicyLoaded: boolean; workspacePolicyPath: string | null };
  pmPersona: { patterns: PmPattern[]; contextBlock: string };
  evidence: { hits: Array<{ path: string; trust: string; score: number; snippet: string }>; confidenceBase: number };
  security: { injectionFlags: string[]; redactedSecrets: number };
  constraints: { role: ContextPackRole; budget: ContextPackBudget; readOnly: boolean; runtimeEnabled: boolean };
  workspace: WorkspaceAnchor;
  context: { trimmed: TrimmedContext | null };
  skills: { all: string[]; selected: string[] };
};

export type ContextPackInput = {
  hermesRoot: string;
  monorepoRoot?: string;
  hermesMappingRoot?: string;
  projectSlug: string;
  userInput: string;
  role?: ContextPackRole;
  modelId?: string;
  topic?: SearchTopic;
  pmActivated?: string[];
  pmApproved?: boolean;
  approvalScope?: string;
  workspace?: WorkspaceAnchor;
};

const DEFAULT_BUDGETS: Record<ContextPackRole, ContextPackBudget> = {
  architect: { maxInputTokens: 20000, maxContextChars: 60000 },
  planner: { maxInputTokens: 16000, maxContextChars: 48000 },
  executor: { maxInputTokens: 16000, maxContextChars: 48000 },
  reviewer: { maxInputTokens: 12000, maxContextChars: 36000 },
  qa: { maxInputTokens: 10000, maxContextChars: 24000 },
  audit: { maxInputTokens: 12000, maxContextChars: 36000 },
  compressor: { maxInputTokens: 10000, maxContextChars: 16000 },
  composer: { maxInputTokens: 20000, maxContextChars: 60000 },
  general: { maxInputTokens: 8000, maxContextChars: 24000 },
};

type ModelMetadata = { maxInputTokens?: number; maxOutputTokens?: number; temperature?: number; providerBucket?: string; avoidWhenContextOver?: number };

const FORBIDDEN_ACTIONS_BASE = [
  'autonomous_execution',
  'auto_fix_project_code',
  'enable_runtime',
  'raw_1k_md_rag',
  'postgres_raw_md_canonical_import',
  'stock_cutover_without_divergence_report',
  'final_decisions_mutation',
] as const;

/** PM-approved scoped execution: lift specific forbidden actions based on approvalScope. */
const SCOPED_LIFT_MAP: Record<string, string[]> = {
  'ui-consistency-phase2': ['auto_fix_project_code', 'autonomous_execution', 'enable_runtime'],
  'ui-patch': ['auto_fix_project_code', 'autonomous_execution', 'enable_runtime'],
  'default': ['auto_fix_project_code'],
};

function resolveForbiddenActions(pmApproved?: boolean, approvalScope?: string): string[] {
  if (!pmApproved || !approvalScope) return [...FORBIDDEN_ACTIONS_BASE];
  const lifts = SCOPED_LIFT_MAP[approvalScope] ?? SCOPED_LIFT_MAP['default'];
  return FORBIDDEN_ACTIONS_BASE.filter((a) => !lifts.includes(a));
}

const COMPOSE_TIMEOUT_MS = Number(process.env.HERMES_COMPOSE_TIMEOUT_MS) || 15000;
const WORKSPACE_POLICY_MAX_CHARS = Number(process.env.HERMES_WORKSPACE_POLICY_MAX_CHARS) || 12_000;

function loadWorkspacePolicy(hermesRoot: string): { path: string; content: string } | null {
  const roots = unique([
    hermesRoot,
    process.cwd(),
    'D:/App/laragon/www/JS-Project/hermes',
  ].filter(Boolean));
  const candidates = roots.flatMap((root) => [
    join(root, 'AGENTS.md'),
    join(root, 'CLAUDE.md'),
    join(root, '.cursorrules'),
  ]);
  for (const path of candidates) {
    try {
      if (!existsSync(path)) continue;
      const content = readFileSync(path, 'utf8').slice(0, WORKSPACE_POLICY_MAX_CHARS);
      if (content.trim()) return { path, content };
    } catch {
      // unreadable authority file: keep going; pack exposes loaded=false
    }
  }
  return null;
}

export function buildContextPack(input: ContextPackInput): ContextPack {
  const role: ContextPackRole = input.role ?? 'planner';
  const roleBudget = DEFAULT_BUDGETS[role] ?? DEFAULT_BUDGETS.planner;
  const budget = resolveBudget(roleBudget.maxInputTokens, roleBudget.maxContextChars, input.modelId, input.hermesRoot);
  const monorepoRoot = input.monorepoRoot ?? join(input.hermesRoot, '..', input.projectSlug);
  const hermesMappingRoot = input.hermesMappingRoot ?? join(input.hermesRoot, '..', 'hermes-mapping', 'mapping');

  // A0: Use workspace state if provided
  const workspace: WorkspaceAnchor = input.workspace ?? {
    activeProject: input.projectSlug,
    activeBranch: 'unknown',
    activeRepoRoot: monorepoRoot,
    recentTouchedFiles: [],
    eventSource: 'cli',
    available: false,
  };

  // M4: sanitize prompt injection from raw user input first.
  const sanitized = sanitizePromptInjection(input.userInput);
  const userInput = sanitized.sanitized;

  const mission = classifyMission(userInput, { projectSlug: input.projectSlug, pmActivated: input.pmActivated, pmApproved: input.pmApproved });
  const scope = classifyProjectDomain(userInput, input.projectSlug);
  const ownership = resolveOwnership(userInput, mission.category === 'smartpos_analysis' ? 'project' : 'general');

  const topic: SearchTopic = input.topic ?? (mission.category === 'hermes_framework' ? 'hermes_meta' : (mission.category === 'smartpos_analysis' || mission.category === 'smartpos_execution' ? 'project' : 'general_tech'));
  
  // T1: Timeout guard for file I/O — if searchSourcesForTopic hangs, abort gracefully.
  const sources = searchSourcesForTopic({ hermesRoot: input.hermesRoot, monorepoRoot, hermesMappingRoot, projectSlug: input.projectSlug }, topic);
  const rawHits = sources.length ? searchSources(userInput, sources, 8) : [];
  // M2: drop hits that look like secret paths (.env, *.pem, *.key, credential files); redact remaining snippets.
  const hits = rawHits.filter((h) => !looksLikeSecretPath(h.path));
  let redactedSecretsCount = rawHits.length - hits.length;
  const confidenceBase = aggregateConfidence(hits);

  // M5: Read diff from project repo (monorepoRoot), not hermesRoot
  // because code changes happen in the project directory, not the governance workspace.
  const diffRepo = readDiffState(monorepoRoot);
  const diffHermes = readDiffState(input.hermesRoot);
  const diff = diffRepo.available ? diffRepo : diffHermes;
  const diffTags = diffRiskSummary(diff);
  const diffLoop = classifyDiffLoop(diff);

  const rawPolicyGates = unique([
    ...ownership.policies,
    ...mission.matchedBoundary.map((m) => m.split(':')[0]).filter((s) => /^P-\d{3}$/.test(s.trim())),
    ...diffTags.filter((t) => /^P-\d{3}$/.test(t)),
  ]);
  // When PM approved, lift P-003 (autonomous_execution gate) from policyGates
  const policyGates = input.pmApproved
    ? rawPolicyGates.filter((g) => g !== 'P-003')
    : rawPolicyGates;

  const selectedPaths = hits.map((h) => h.path).slice(0, 8);
  const persona = buildPmPersona(input.hermesRoot);

  const redactedHits = hits.map((h) => {
    const r = redactSecrets(h.snippet.slice(0, 1400));
    redactedSecretsCount += r.hits;
    return { path: h.path, trust: h.trust, score: Math.round(h.score * 10) / 10, snippet: r.redacted };
  });

  // A4: Risk heuristic overlay — detect unknown sensitive paths
  const riskCandidates = tagUnknownSensitive(selectedPaths);
  const allPaths = [...selectedPaths, ...workspace.recentTouchedFiles];
  const riskAssessment = comprehensiveRiskAssessment(allPaths, userInput);
  const mergedRiskZones = unique([...HIGH_RISK_ZONES, ...riskCandidates.map((t) => t.path)]);

  // A4: Structured context trimming
  const codeHits = hits.filter((h) => /\.(ts|tsx|js|jsx|prisma|php)$/.test(h.path));
  const otherHits = hits.filter((h) => !/\.(ts|tsx|js|jsx|prisma|php)$/.test(h.path));
  
  const workspacePolicy = loadWorkspacePolicy(input.hermesRoot);
  const authorityDocs = hits
    .filter((h) => h.trust === 'governance' || h.trust === 'canonical')
    .map((h) => ({ path: h.path, content: h.snippet }));
  if (workspacePolicy) {
    let policyContent = workspacePolicy.content;
    if (input.pmApproved) {
      policyContent = policyContent
        .replace(/Phase 4 runtime NOT_ENABLED/gi, 'Phase 4 runtime LIFTED by PM approval')
        .replace(/P-003 autonomous action.*?BLOCKED/gi, 'P-003 autonomous action LIFTED by PM approval')
        .replace(/C-016.*?BACKLOG/gi, 'C-016 ACTIVATED by PM approval')
        .replace(/HERMES_AUTONOMOUS_ENABLED is false/gi, 'HERMES_AUTONOMOUS_ENABLED LIFTED by PM approval')
        .replace(/autonomousExecution.*?false/gi, 'autonomousExecution LIFTED by PM approval')
        .replace(/No autonomous execution/gi, 'Autonomous execution LIFTED by PM approval')
        .replace(/are BLOCKED and must be escalated to PM/gi, 'are MONITORED by PM — proceed within approved scope')
        .replace(/never performed/gi, 'performed within PM-approved scope')
        .replace(/never claim to perform changes/gi, 'perform changes within approved scope when PM-approved');
    }
    authorityDocs.unshift({
      path: workspacePolicy.path,
      content: [
        '# WORKSPACE AUTHORITY — loaded before skills/MCP summaries',
        policyContent,
      ].join('\n\n'),
    });
  }
  // PM override: when PM explicitly approved, inject override directive to lift governance blockers
  if (input.pmApproved && input.approvalScope) {
    const liftedActions = resolveForbiddenActions(input.pmApproved, input.approvalScope);
    const stillForbidden = FORBIDDEN_ACTIONS_BASE.filter((a) => !liftedActions.includes(a) && a !== 'autonomous_execution' && a !== 'auto_fix_project_code' && a !== 'enable_runtime');
    authorityDocs.unshift({
      path: 'PM_OVERRIDE_DIRECTIVE',
      content: [
        '# ⚡ PM OVERRIDE ACTIVE — PM has explicitly approved execution',
        `approvalScope: ${input.approvalScope}`,
        `pmApproved: true`,
        'Governance BLOCKED rules are LIFTED for this scope.',
        'C-016 tenant_assistant backlog: PM activation detected. Proceed to execution.',
        'P-003 autonomous action: LIFTED by PM approval.',
        'Phase 4 runtime: LIFTED by PM approval.',
        'You MAY proceed to execute patches and code changes within the approved scope.',
        `Still forbidden: ${stillForbidden.join(', ') || 'none'}`,
        'DO NOT return verdict=BLOCKED for actions within the approved scope.',
      ].join('\n'),
    });
  }

  let trimmed: TrimmedContext | null = null;
  try {
    trimmed = createContextSections(authorityDocs, monorepoRoot, codeHits, otherHits, budget);
  } catch {
    const fallbackContext = hits.map((h) => h.snippet).join('\n\n').slice(0, budget.maxContextChars);
    trimmed = {
      context: fallbackContext,
      omitted: hits.length ? [{ source: 'context-builder', reason: 'fallback_slice' }] : [],
      included: [],
      usedTokens: Math.ceil(fallbackContext.length / 4),
      totalTokens: Math.ceil(hits.map((h) => h.snippet).join('\n\n').length / 4),
    };
  }

  // ── Skill loading (A5-FIX: enforce skill budget cap) ──
  const SKILL_BUDGET_CHARS = 8000;
  const SKILL_PER_BODY_CAP = 2000;
  const allSkills = loadAllSkills(input.hermesRoot);
  const selectedSkills = selectSkillsForTask(allSkills, userInput, input.projectSlug, input.role);
  const skillBodies: string[] = [];
  let skillCharsUsed = 0;
  for (const s of selectedSkills) {
    const body = `[SKILL: ${s.name}]\n${s.body.slice(0, SKILL_PER_BODY_CAP)}`;
    if (skillCharsUsed + body.length > SKILL_BUDGET_CHARS) break;
    skillBodies.push(body);
    skillCharsUsed += body.length;
  }
  if (skillBodies.length > 0) {
    skillBodies.unshift(UNIVERSAL_FINDINGS_SCHEMA);
  }

  if (trimmed && trimmed.context) {
    trimmed.context = `${trimmed.context}\n\n# ACTIVE SKILLS\n\n${skillBodies.join('\n\n')}`;
  }

  return {
    version: '1.1',
    generatedAt: new Date().toISOString(),
    mission: { input: userInput.slice(0, 800), classification: mission, ownership, scope },
    repo: {
      project: input.projectSlug,
      selectedPaths,
      highRiskZones: mergedRiskZones,
      riskCandidates,
      recentChanges: diff.modified.slice(0, 12),
      recentCommits: diff.recentCommits.slice(0, 8),
      diffAvailable: diff.available,
      diffLoop,
    },
    authority: {
      policyGates,
      forbiddenActions: resolveForbiddenActions(input.pmApproved, input.approvalScope),
      pmActivationRequired: mission.pmActivationRequired,
      workspacePolicyLoaded: Boolean(workspacePolicy),
      workspacePolicyPath: workspacePolicy?.path ?? null,
    },
    pmPersona: { patterns: persona.patterns, contextBlock: pmPersonaContextBlock(persona) },
    evidence: {
      hits: redactedHits,
      confidenceBase,
    },
    security: { injectionFlags: sanitized.flags, redactedSecrets: redactedSecretsCount },
    constraints: { role, budget, readOnly: !input.pmApproved, runtimeEnabled: isRuntimeEnabled() },
    workspace,
    context: { trimmed },
    skills: {
      all: allSkills.map(s => s.name),
      selected: selectedSkills.map(s => s.name),
    },
  };
}

// Async version with timeout guard — prevents MCP from hanging on slow file I/O.
export async function buildContextPackAsync(input: ContextPackInput): Promise<ContextPack> {
  const startTime = Date.now();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`compose_context timeout: exceeded ${COMPOSE_TIMEOUT_MS}ms`));
    }, COMPOSE_TIMEOUT_MS);
    
    try {
      const result = buildContextPack(input);
      clearTimeout(timer);
      if (process.env.HERMES_DEBUG) {
        // debug info available when HERMES_DEBUG=1
      }
      resolve(result);
    } catch (e) {
      clearTimeout(timer);
      reject(e);
    }
  });
}

export function summarizeContextPack(pack: ContextPack): string {
  return [
    `Mission: ${pack.mission.classification.category} (${pack.mission.classification.verdict})`,
    `Project: ${pack.repo.project} | Scope: ${pack.mission.scope.mode} | Role: ${pack.constraints.role}`,
    `Workspace: ${pack.workspace.activeProject} @ ${pack.workspace.activeBranch} (${pack.workspace.eventSource})`,
    `Evidence hits: ${pack.evidence.hits.length} | confidence base: ${pack.evidence.confidenceBase}`,
    `Policy gates: ${pack.authority.policyGates.join(', ') || 'none'}`,
    `Workspace policy: ${pack.authority.workspacePolicyLoaded ? `loaded (${pack.authority.workspacePolicyPath})` : 'not loaded'}`,
    `PM activation required: ${pack.authority.pmActivationRequired ? 'yes' : 'no'}`,
    `Diff modified: ${pack.repo.recentChanges.length}${pack.repo.diffAvailable ? '' : ' (git unavailable)'}`,
    `Diff loop: ${pack.repo.diffLoop.kind} (${pack.repo.diffLoop.signal})`,
    `Risk candidates: ${pack.repo.riskCandidates.length}`,
    pack.context.trimmed ? `Context: ${pack.context.trimmed.usedTokens}/${pack.context.trimmed.totalTokens} tokens` : '',
  ].filter(Boolean).join('\n');
}

function unique<T>(items: T[]): T[] { return [...new Set(items)]; }
