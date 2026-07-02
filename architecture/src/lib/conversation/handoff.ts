import type { ContextPack } from '../context/context-pack.js';
import { isAutonomousAllowed, isRuntimeEnabled } from '../core/runtime-state.js';

// A8 — Executor Handoff (DRY-RUN ONLY).
// This module NEVER edits files or executes anything. It only produces a
// handoff proposal and validates it. Real execution requires P-003 autonomous
// flag + an executor wiring that intentionally does not exist here.

export type HandoffConstraint = string;

export type HandoffProposal = {
  version: '1.0';
  mode: 'dry_run';
  missionCategory: string;
  verdict: string;
  responsePosture: string;
  task: { title: string; intent: string; domain: string; summary: string };
  scope: { allowedPaths: string[]; forbiddenPaths: string[]; evidencePaths: string[] };
  contextPaths: string[];
  policyGates: string[];
  forbiddenActions: string[];
  pmActivationRequired: boolean;
  deliverables: string[];
  rejectionCriteria: string[];
  generatedAt: string;
};

const DEFAULT_FORBIDDEN_PATHS = [
  'apps/backend/prisma/schema.prisma',
  'apps/backend/prisma/seed/role.seed.js',
  'config/permissions.json',
  'final_decision/',
];

export function buildHandoffProposal(pack: ContextPack, allowedPaths: string[] = []): HandoffProposal {
  const mission = pack.mission.classification;
  const domain = pack.mission.scope.mode;
  const evidencePaths = pack.repo.selectedPaths;
  return {
    version: '1.0',
    mode: 'dry_run',
    missionCategory: mission.category,
    verdict: mission.verdict,
    responsePosture: mission.responsePosture,
    task: {
      title: pack.mission.input.slice(0, 80),
      intent: mission.responsePosture === 'handoff' ? 'change' : 'analysis',
      domain,
      summary: pack.mission.input.slice(0, 200),
    },
    scope: {
      allowedPaths,
      forbiddenPaths: [...DEFAULT_FORBIDDEN_PATHS, ...pack.repo.highRiskZones],
      evidencePaths,
    },
    contextPaths: pack.evidence.hits.map((h) => h.path),
    policyGates: pack.authority.policyGates,
    forbiddenActions: pack.authority.forbiddenActions,
    pmActivationRequired: pack.authority.pmActivationRequired,
    deliverables: ['diff.patch (proposed)', 'test_result.txt', 'summary.md'],
    rejectionCriteria: [
      'touches forbiddenPaths',
      'no test added/passed',
      'schema/seed change without PM gate',
      'scope drift beyond allowedPaths',
    ],
    generatedAt: new Date().toISOString(),
  };
}

export type HandoffValidationIssue = { code: string; message: string };
export type HandoffValidation = {
  valid: boolean;
  issues: HandoffValidationIssue[];
  proposal: HandoffProposal;
};

export function validateHandoff(proposal: HandoffProposal): HandoffValidation {
  const issues: HandoffValidationIssue[] = [];
  if (proposal.verdict === 'BLOCKED') issues.push({ code: 'BLOCKED', message: 'Mission BLOCKED; do not issue executor handoff.' });
  if (proposal.pmActivationRequired) issues.push({ code: 'PM_ACTIVATION_REQUIRED', message: 'PM activation required before handoff is issued.' });
  if (proposal.scope.allowedPaths.length === 0 && proposal.responsePosture === 'handoff') {
    issues.push({ code: 'NO_SCOPE', message: 'Handoff posture requires PM-declared allowedPaths; evidence location is not execution permission.' });
  }
  for (const p of proposal.scope.allowedPaths) {
    if (proposal.scope.forbiddenPaths.some((f) => p.startsWith(f))) {
      issues.push({ code: 'SCOPE_DRIFT', message: `Allowed path overlaps forbidden zone: ${p}` });
    }
  }
  if (proposal.responsePosture === 'handoff' && proposal.contextPaths.length === 0 && proposal.scope.evidencePaths.length === 0) {
    issues.push({ code: 'NO_EVIDENCE', message: 'Handoff without evidence is rejected.' });
  }
  return { valid: issues.length === 0, issues, proposal };
}

export type HandoffReadiness = {
  ready: boolean;
  reasons: string[];
  hardGuards: { runtimeEnabled: boolean; autonomousAllowed: boolean; executorWired: boolean };
};

// Always returns ready=false in this build: there is no executor wiring yet.
// This is the safety contract for A8 dry-run.
export function executionReadiness(): HandoffReadiness {
  const runtime = isRuntimeEnabled();
  const autonomous = isAutonomousAllowed();
  const executorWired = false; // hard-coded: A8 dry-run never executes.
  const reasons: string[] = [];
  if (!runtime) reasons.push('HERMES_RUNTIME_ENABLED is not true.');
  if (!autonomous) reasons.push('HERMES_AUTONOMOUS_ENABLED is not true (P-003).');
  if (!executorWired) reasons.push('Executor wiring is intentionally absent in dry-run build.');
  return { ready: false, reasons, hardGuards: { runtimeEnabled: runtime, autonomousAllowed: autonomous, executorWired } };
}
