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

export type MissionClassification = {
  category: MissionCategory;
  verdict: MissionVerdict;
  reasons: string[];
  matchedBoundary: string[];
  pmActivationRequired: boolean;
  projectSlug: string;
};

export type MissionClassifierDeps = {
  projectSlug: string;
};

const EXECUTION_SIGNALS = /\b(execute|jalankan|implement|implementasi|kerjakan|apply|patch|deploy|migrate|migration|seed|reset|cutover|auto.?fix|mutate|delete|hapus|tambahkan|buat\s+role|ubah|edit|fix\s+code|refactor|push|commit|enable\s+runtime)\b/i;
const READ_ONLY_SIGNALS = /\b(cek|check|periksa|lihat|review|audit|analis|analisa|analysis|jelaskan|ringkas|summarize|status|kondisi|baca|read|explain|list|daftar|tampilkan|show|bandingkan|compare|plan|rencana|brief)\b/i;
const NOUS_FRAMEWORK_SIGNALS = /\b(nous|mission boundary|governance|phase gate|memory|orchestrator|critic|registry|runtime exit)\b/i;

export function classifyMission(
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
  };
}
