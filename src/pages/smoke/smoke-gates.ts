// smoke-gates: pure derivation of Acceptance/Smoke gates from live smoke DTOs.
//
// Scope + honesty rules (see AGENTS.md "Evidence before achievement"):
// - A gate NEVER reads PASS unless a live DTO carries concrete evidence for it.
// - Fields the current smoke DTO does not project (expected/current evidence,
//   next action, task/run, manual authority) are rendered as an explicit
//   `unavailable` value, not fabricated and not silently omitted.
// - "verdict" from the judge file is a recorded result, never acceptance itself.

import type { SmokeSummaryResponse, SmokeChecklistV2, SmokeSection, SmokeRoute } from '@/types';
import type { MaterialSymbolName } from '@/components/shared/MaterialSymbol';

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

/**
 * Markdown checklist completion.
 *
 * The source is a mutable file an operator edits by hand and toggles through
 * the UI, so ticking every box is a MANUAL claim, never recorded agent
 * evidence. It is therefore marked manual and fails closed: the real counts are
 * disclosed, but the gate never reads as passed.
 */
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
      // Manual by source: this gate reads a hand-edited Markdown file.
      manualRequired: true,
    };
  }
  const complete = checked === total;
  const current = path ? `${checked}/${total} items · ${path}` : `${checked}/${total} items`;
  return {
    id: 'checklist',
    title: 'Manual checklist completion',
    // Fails closed even at 100%: hand-ticked boxes in a mutable file are an
    // operator's claim, not recorded evidence, so this never reads as passed.
    state: 'pending',
    status: complete ? 'operator-claimed' : 'in progress',
    authority: UNAVAILABLE,
    taskRun: UNAVAILABLE,
    lead: complete
      ? 'Every box in the manual checklist is ticked. This is an operator claim recorded in a mutable Markdown file, not agent evidence, so it does not close acceptance.'
      : 'Not complete yet: some manual checklist items are still unchecked.',
    expectedEvidence: UNAVAILABLE,
    currentEvidence: current,
    nextAction: UNAVAILABLE,
    manualRequired: true,
  };
}

/**
 * The only verdict strings this build recognises as decisions.
 *
 * The sign-off value is FREE-FORM: smoke-checklist.ts stores whatever follows
 * "- Verdict:" verbatim, and the signoff route accepts any string. So a typed
 * "pass", "Passed", or "looks good" reaches this model unvalidated and must
 * never be echoed into a badge that reads as a decision.
 */
const CANONICAL_PASS = 'PASS';
const CANONICAL_CLOSING = ['BLOCKED', 'FAIL'] as const;

/** Every status the sign-off badge may ever display. */
export const SIGNOFF_STATUSES = ['signed', 'blocked', 'required', 'unrecognised'] as const;
export type SignoffStatus = (typeof SIGNOFF_STATUSES)[number];

/** How many recorded verdicts the evidence line names before truncating. */
const EVIDENCE_DISCLOSURE_CAP = 4;

interface RecordedVerdict {
  sectionId: string;
  raw: string;
  canonical: 'pass' | 'closing' | null;
}

/**
 * Every verdict recorded across every section, classified.
 * A blank, dash, or placeholder is NOT a verdict — it is the absence of one,
 * and is dropped rather than counted as an unrecognised decision.
 */
function recordedVerdicts(sections: readonly SmokeSection[]): RecordedVerdict[] {
  const PLACEHOLDER = /^(|-|—|–|n\/a|na|tbd|tbc|pending)$/i;
  const out: RecordedVerdict[] = [];
  for (const section of sections) {
    const raw = (section.signoff?.verdict ?? '').trim();
    if (!raw || PLACEHOLDER.test(raw)) continue;
    const canonical =
      raw === CANONICAL_PASS
        ? 'pass'
        : (CANONICAL_CLOSING as readonly string[]).includes(raw)
          ? 'closing'
          : null;
    out.push({ sectionId: section.id, raw, canonical });
  }
  return out;
}

/** A bounded disclosure of what every section actually recorded. */
function describeVerdicts(verdicts: readonly RecordedVerdict[]): string {
  const shown = verdicts.slice(0, EVIDENCE_DISCLOSURE_CAP).map((v) => {
    const label = `${v.sectionId}: ${v.raw}`;
    return v.canonical === null ? `${label} (unrecognised)` : label;
  });
  const remaining = verdicts.length - shown.length;
  return remaining > 0 ? `${shown.join(' · ')} · +${remaining} more` : shown.join(' · ');
}

/**
 * Operator sign-off gate: manual authority, aggregated conservatively.
 *
 * Aggregation rules, in order:
 *   1. Any BLOCKED/FAIL anywhere dominates — a blocker recorded in a later
 *      section must not be hidden by an earlier PASS.
 *   2. Any unrecognised free-form verdict prevents a pass, because this build
 *      cannot know what it meant.
 *   3. PASS only when at least one verdict is recorded and every recorded
 *      verdict is exactly PASS.
 */
function signoffGate(checklist?: SmokeChecklistV2): SmokeGate {
  const sections = checklist?.sections ?? [];
  const signoffs = sections
    .map((s) => s.signoff)
    .filter((s): s is Record<string, string> => Boolean(s && Object.keys(s).length > 0));
  if (signoffs.length === 0) {
    return {
      id: 'operator-signoff',
      title: 'Checklist sign-off',
      state: 'blocked',
      status: 'required',
      authority: UNAVAILABLE,
      taskRun: UNAVAILABLE,
      lead: 'Not available: no operator sign-off is recorded. A sign-off is an operator decision, so this stays closed until one exists.',
      expectedEvidence: UNAVAILABLE,
      currentEvidence: 'None provided',
      nextAction: UNAVAILABLE,
      // A sign-off is manual by the shape of its own DTO field (section.signoff
      // is an operator-written record), not by inference about authority.
      manualRequired: true,
    };
  }
  const verdicts = recordedVerdicts(sections);
  const closing = verdicts.filter((v) => v.canonical === 'closing');
  const unrecognised = verdicts.filter((v) => v.canonical === null);
  const passes = verdicts.filter((v) => v.canonical === 'pass');

  // A blocker anywhere dominates; then anything this build cannot interpret;
  // only an all-PASS set closes.
  const allPass = verdicts.length > 0 && passes.length === verdicts.length;
  const state: GateState = closing.length > 0 ? 'blocked' : allPass ? 'pass' : 'pending';
  const status: SignoffStatus =
    closing.length > 0
      ? 'blocked'
      : allPass
        ? 'signed'
        : unrecognised.length > 0
          ? 'unrecognised'
          : 'required';

  const current = verdicts.length > 0 ? describeVerdicts(verdicts) : 'None provided';

  const lead =
    closing.length > 0
      ? `A closing decision (${closing.map((v) => v.raw).join(', ')}) is recorded, so release cannot proceed regardless of any PASS recorded elsewhere.`
      : allPass
        ? 'Every recorded sign-off verdict is PASS. This is an operator decision, not automated evidence.'
        : unrecognised.length > 0
          ? 'A sign-off value was recorded that this build does not recognise as a decision. The verdict field is free text, so only an exact PASS, BLOCKED, or FAIL is treated as canonical.'
          : 'A sign-off exists but records no canonical decision yet.';

  return {
    id: 'operator-signoff',
    title: 'Operator sign-off',
    state,
    status,
    authority: UNAVAILABLE,
    taskRun: UNAVAILABLE,
    lead,
    expectedEvidence: UNAVAILABLE,
    currentEvidence: current,
    nextAction: UNAVAILABLE,
    manualRequired: true,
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

// ---------------------------------------------------------------------------
// Acceptance view projections (Checklist / Map)
// ---------------------------------------------------------------------------

export type AcceptanceViewKey = 'checklist' | 'map';

export interface AcceptanceView {
  key: AcceptanceViewKey;
  label: string;
  icon: MaterialSymbolName;
}

/** Checklist is the default: the grouped checks are the working surface. */
export const ACCEPTANCE_VIEWS: readonly AcceptanceView[] = [
  { key: 'checklist', label: 'Checklist', icon: 'checklist' },
  { key: 'map', label: 'Map', icon: 'hub' },
];

export interface AcceptanceGroup {
  id: string;
  label: string;
  /** True for the operator gate: manual authority, fail-closed. */
  manual: boolean;
  description: string;
  gates: SmokeGate[];
}

/**
 * Split the gates into the mockup's two gate groups.
 *
 * Membership is decided by `manualRequired`, which a gate sets only from its
 * own DTO shape — never from a guess about who "should" own a check. A manual
 * gate is fail-closed: with nothing recorded it stays blocked rather than
 * defaulting to pass.
 */
export function acceptanceGroups(model: SmokeGatesModel): AcceptanceGroup[] {
  const manual = model.gates.filter((g) => g.manualRequired === true);
  const automated = model.gates.filter((g) => g.manualRequired !== true);
  return [
    {
      id: 'automated',
      label: 'Automated gate · agent evidence required',
      manual: false,
      description:
        'Each check closes only on recorded evidence from a live run. A passed check is verified; it never means the plan is achieved.',
      gates: automated,
    },
    {
      id: 'operator',
      label: 'Operator gate · manual, fail-closed',
      manual: true,
      description:
        'These require an operator decision. With nothing recorded they stay closed — no check here is ever marked passed on the operator’s behalf.',
      gates: manual,
    },
  ];
}

export interface AcceptanceMapNode {
  state: GateState;
  label: string;
  count: number;
}

export interface AcceptanceMapProjection {
  nodes: AcceptanceMapNode[];
  total: number;
  /**
   * Always false: the smoke DTO carries no task pointer and no evidence
   * reference, so the mockup's task → check+owner → evidence edges cannot be
   * drawn from live data.
   */
  edgesAvailable: false;
  note: string;
}

const GATE_STATE_LABEL: Record<GateState, string> = {
  pass: 'verified',
  pending: 'open',
  blocked: 'blocked',
};

/**
 * The Map view: the same gates grouped by the state each one is actually in.
 * Every gate appears exactly once, so the node counts always total the gates.
 */
export function acceptanceMap(model: SmokeGatesModel): AcceptanceMapProjection {
  const order: GateState[] = ['pass', 'pending', 'blocked'];
  const nodes = order
    .map((state) => ({
      state,
      label: GATE_STATE_LABEL[state],
      count: model.gates.filter((g) => g.state === state).length,
    }))
    .filter((n) => n.count > 0);

  return {
    nodes,
    total: model.gates.length,
    edgesAvailable: false,
    note:
      'Grouped by the state each check is actually in. The task pointer and the evidence reference are not projected by this contract, so no edge is drawn between them.',
  };
}

// ---------------------------------------------------------------------------
// Manual release checks (the mutable Markdown checklist)
// ---------------------------------------------------------------------------

export interface ManualReleaseChecks {
  title: string;
  /** False when no checklist file is projected at all. */
  available: boolean;
  /** The source file is operator-editable, so its state is not authority. */
  mutable: boolean;
  total: number;
  checked: number;
  complete: boolean;
  sections: SmokeSection[];
  path: string | null;
  mtime: string | null;
  note: string;
}

/**
 * The Markdown smoke checklist, presented for what it is.
 *
 * This file is edited by hand and toggled through the UI, so it is a manual
 * release aid — NOT a canonical acceptance DAG and never an acceptance verdict.
 * "Complete" here is a fact about the file's checkboxes only.
 */
export function manualReleaseChecks(checklist?: SmokeChecklistV2): ManualReleaseChecks {
  const title = 'Manual release checks';
  if (!checklist?.exists) {
    return {
      title,
      available: false,
      mutable: true,
      total: 0,
      checked: 0,
      complete: false,
      sections: [],
      path: checklist?.path ?? null,
      mtime: checklist?.mtime ?? null,
      note: `${UNAVAILABLE}: no release checklist file is recorded for this project.`,
    };
  }

  const total = checklist.totalItems ?? 0;
  const checked = checklist.checkedItems ?? 0;
  return {
    title,
    available: true,
    mutable: true,
    total,
    checked,
    complete: total > 0 && checked === total,
    sections: checklist.sections ?? [],
    path: checklist.path,
    mtime: checklist.mtime,
    note:
      'A mutable Markdown file that operators edit directly. It records what a human checked by hand; it is not a canonical lifecycle projection.',
  };
}
