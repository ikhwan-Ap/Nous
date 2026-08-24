// smoke-gates: pure derivation of Acceptance/Smoke gates from live smoke DTOs.
//
// Scope + honesty rules (see AGENTS.md "Evidence before achievement"):
// - A gate NEVER reads PASS unless a live DTO carries concrete evidence for it.
// - Fields the current smoke DTO does not project (expected/current evidence,
//   next action, task/run, manual authority) are rendered as an explicit
//   `unavailable` value, not fabricated and not silently omitted.
// - "verdict" from the judge file is a recorded result, never acceptance itself.

import type { SmokeSummaryResponse, SmokeChecklistV2, SmokeRoute } from '@/types';

/** Placeholder shown wherever a live DTO does not project a value. */
export const UNAVAILABLE = 'Unavailable — not projected';

export type GateState = 'pass' | 'pending' | 'blocked';

/** One acceptance gate as projected from live evidence. */
export interface SmokeGate {
  id: string;
  /** Human title of the check. */
  title: string;
  /** Solid-badge state for scanning. */
  state: GateState;
  /** Short badge word (verified / candidate / required / unavailable ...). */
  status: string;
  /** Who owns the authority for this gate, or UNAVAILABLE. */
  authority: string;
  /** Task / run pointer, or UNAVAILABLE. */
  taskRun: string;
  /** One-sentence plain explanation of the current state. */
  lead: string;
  /** What evidence WOULD close this gate. */
  expectedEvidence: string;
  /** What evidence exists right now (or its absence). */
  currentEvidence: string;
  /** Next concrete action, or that nothing is required. */
  nextAction: string;
  /** True/false only if supplied by a live DTO; otherwise null (unavailable). */
  manualRequired: boolean | null;
}

export interface SmokeGatesInput {
  summary?: SmokeSummaryResponse;
  checklist?: SmokeChecklistV2;
}

export interface SmokeGatesModel {
  gates: SmokeGate[];
  passed: number;
  pending: number;
  blocked: number;
  /** Recorded judge verdict string, or null when none is projected. */
  verdict: string | null;
}

function routeReady(r: SmokeRoute): boolean {
  return Boolean(
    r.routeContentReady &&
      (!r.apiErrors || r.apiErrors.length === 0) &&
      (!r.pageErrors || r.pageErrors.length === 0) &&
      !r.pickerStuck
  );
}

function routeEntries(summary?: SmokeSummaryResponse): [string, SmokeRoute][] {
  const routes = summary?.runtimeProbe?.data?.routes;
  return routes ? (Object.entries(routes) as [string, SmokeRoute][]) : [];
}

/** Runtime-probe gate: only PASS when every probed route is clean AND routes exist. */
function runtimeGate(summary?: SmokeSummaryResponse): SmokeGate {
  const entries = routeEntries(summary);
  const probePath = summary?.runtimeProbe?.path;
  if (entries.length === 0) {
    return {
      id: 'runtime-probe',
      title: 'Runtime probe routes',
      state: 'pending',
      status: 'unavailable',
      authority: UNAVAILABLE,
      taskRun: UNAVAILABLE,
      lead: 'Not available: no runtime probe routes are projected yet, so route readiness cannot be verified here.',
      expectedEvidence: UNAVAILABLE,
      currentEvidence: UNAVAILABLE,
      nextAction: UNAVAILABLE,
      manualRequired: null,
    };
  }
  const ready = entries.filter(([, r]) => routeReady(r)).length;
  const total = entries.length;
  const allReady = ready === total;
  const evidence = probePath
    ? `${ready}/${total} routes ready · ${probePath}`
    : `${ready}/${total} routes ready`;
  return {
    id: 'runtime-probe',
    title: 'Runtime probe routes',
    state: allReady ? 'pass' : 'blocked',
    status: allReady ? 'verified' : 'failing',
    authority: UNAVAILABLE,
    taskRun: UNAVAILABLE,
    lead: allReady
      ? 'This check passed. Every probed route rendered with no API or page errors and no stuck picker.'
      : 'Not passed: at least one probed route reported errors, a stuck picker, or unready content.',
    expectedEvidence: UNAVAILABLE,
    currentEvidence: evidence,
    nextAction: UNAVAILABLE,
    manualRequired: null,
  };
}

function readVerdict(summary?: SmokeSummaryResponse): string | null {
  const judge = summary?.judge;
  if (!judge?.exists) return null;
  return judge.data?.verdict || judge.data?.judge?.verdict || 'unknown';
}

/** Judge-verdict gate: a recorded verdict is a candidate result, never acceptance. */
function verdictGate(summary?: SmokeSummaryResponse): SmokeGate {
  const judge = summary?.judge;
  const verdict = readVerdict(summary);
  const judgePath = judge?.path;
  if (!judge?.exists || !verdict) {
    return {
      id: 'judge-verdict',
      title: 'Release judge verdict',
      state: 'pending',
      status: 'unavailable',
      authority: UNAVAILABLE,
      taskRun: UNAVAILABLE,
      lead: 'Not available: no release verdict has been recorded yet.',
      expectedEvidence: UNAVAILABLE,
      currentEvidence: UNAVAILABLE,
      nextAction: UNAVAILABLE,
      manualRequired: null,
    };
  }
  const isPass = verdict === 'PASS';
  const isFail = verdict === 'FAIL';
  const confidence = judge.data?.confidence;
  const current = [
    `verdict ${verdict}`,
    confidence != null ? `confidence ${confidence}` : null,
    judgePath || null,
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    id: 'judge-verdict',
    title: 'Release judge verdict',
    // A recorded PASS verdict is a candidate signal, not acceptance: keep it
    // pending so the badge never overstates closure.
    state: isFail ? 'blocked' : 'pending',
    status: isPass ? 'candidate' : isFail ? 'fail' : verdict.toLowerCase(),
    authority: UNAVAILABLE,
    taskRun: UNAVAILABLE,
    lead: isPass
      ? 'A PASS verdict was recorded. This is a candidate signal and does not by itself close acceptance.'
      : isFail
        ? 'The judge recorded a FAIL verdict. Acceptance stays blocked until the underlying issues are resolved.'
        : `The judge recorded a ${verdict} verdict, which does not close acceptance on its own.`,
    expectedEvidence: UNAVAILABLE,
    currentEvidence: current,
    nextAction: UNAVAILABLE,
    manualRequired: null,
  };
}

/** Checklist-completion gate: PASS only when items exist and all are checked. */
function checklistGate(checklist?: SmokeChecklistV2): SmokeGate {
  const total = checklist?.totalItems ?? 0;
  const checked = checklist?.checkedItems ?? 0;
  const path = checklist?.path ?? undefined;
  if (!checklist?.exists || total === 0) {
    return {
      id: 'checklist',
      title: 'Smoke checklist completion',
      state: 'pending',
      status: 'unavailable',
      authority: UNAVAILABLE,
      taskRun: UNAVAILABLE,
      lead: 'Not available: no checklist items are projected yet.',
      expectedEvidence: UNAVAILABLE,
      currentEvidence: UNAVAILABLE,
      nextAction: UNAVAILABLE,
      manualRequired: null,
    };
  }
  const complete = checked === total;
  const current = path ? `${checked}/${total} items · ${path}` : `${checked}/${total} items`;
  return {
    id: 'checklist',
    title: 'Smoke checklist completion',
    state: complete ? 'pass' : 'pending',
    status: complete ? 'verified' : 'in progress',
    authority: UNAVAILABLE,
    taskRun: UNAVAILABLE,
    lead: complete
      ? 'This check passed. Every checklist item has been marked done.'
      : 'Not complete yet: some checklist items are still unchecked.',
    expectedEvidence: UNAVAILABLE,
    currentEvidence: current,
    nextAction: UNAVAILABLE,
    manualRequired: null,
  };
}

/** Operator sign-off gate: manual authority; PASS only on a recorded PASS verdict. */
function signoffGate(checklist?: SmokeChecklistV2): SmokeGate {
  const sections = checklist?.sections ?? [];
  const signoffs = sections
    .map((s) => s.signoff)
    .filter((s): s is Record<string, string> => Boolean(s && Object.keys(s).length > 0));
  const withVerdict = signoffs.find((s) => s.verdict);
  if (signoffs.length === 0) {
    return {
      id: 'operator-signoff',
      title: 'Checklist sign-off',
      state: 'blocked',
      status: 'required',
      authority: UNAVAILABLE,
      taskRun: UNAVAILABLE,
      lead: 'Not available: the current checklist DTO does not project a manual-required field or an operator authority.',
      expectedEvidence: UNAVAILABLE,
      currentEvidence: 'None provided',
      nextAction: UNAVAILABLE,
      manualRequired: null,
    };
  }
  const verdict = withVerdict?.verdict ?? '';
  const isPass = verdict === 'PASS';
  const isBlocked = verdict === 'BLOCKED';
  const tester = withVerdict?.tester;
  const date = withVerdict?.date;
  const current = [verdict ? `verdict ${verdict}` : 'verdict —', tester ? `by ${tester}` : null, date || null]
    .filter(Boolean)
    .join(' · ');
  return {
    id: 'operator-signoff',
    title: 'Operator sign-off',
    state: isPass ? 'pass' : isBlocked ? 'blocked' : 'pending',
    status: isPass ? 'signed' : isBlocked ? 'blocked' : verdict ? verdict.toLowerCase() : 'required',
    authority: UNAVAILABLE,
    taskRun: UNAVAILABLE,
    lead: isPass
      ? 'A PASS sign-off was recorded in the checklist data.'
      : isBlocked
        ? 'A BLOCKED decision was recorded in the checklist data; release cannot proceed.'
        : 'A sign-off exists but does not yet record a PASS decision.',
    expectedEvidence: UNAVAILABLE,
    currentEvidence: current,
    nextAction: UNAVAILABLE,
    manualRequired: null,
  };
}

export function buildSmokeGates(input: SmokeGatesInput): SmokeGatesModel {
  const { summary, checklist } = input;
  const gates: SmokeGate[] = [
    runtimeGate(summary),
    verdictGate(summary),
    checklistGate(checklist),
    signoffGate(checklist),
  ];
  return {
    gates,
    passed: gates.filter((g) => g.state === 'pass').length,
    pending: gates.filter((g) => g.state === 'pending').length,
    blocked: gates.filter((g) => g.state === 'blocked').length,
    verdict: readVerdict(summary),
  };
}
