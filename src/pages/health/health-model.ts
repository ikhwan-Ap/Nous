// Health page model — pure, deterministic projection of live runtime facts into
// operator-legible subsystem cards. No React here so it can be unit-tested with
// node:test. The page (index.tsx) is the only consumer.
//
// Rules this model enforces:
//   - Every fact is derived from a live feed (HealthResponse / GatesResponse) or
//     stated as explicitly unavailable. Nothing is invented, no synthetic score.
//   - A subsystem status is Operational / Degraded / Limited / Unavailable, each
//     with a plain-meaning explanation for the detail view.
//   - Icons are drawn only from the vendored MaterialSymbol vocabulary.

import type { MaterialSymbolName } from '@/components/shared/MaterialSymbol';
import type { SolidBadgeVariant } from '@/components/shared/SolidBadge';
import type { HealthResponse, GatesResponse } from '@/types';

/** Placeholder shown when a value is genuinely not projected. */
export const DASH = '—';

export type SubsystemState =
  | 'operational'
  | 'degraded'
  | 'limited'
  | 'unavailable';

/** A single labelled fact rendered inside a card and repeated in the modal. */
export interface HealthFact {
  label: string;
  value: string;
}

export interface HealthSubsystem {
  id: string;
  title: string;
  icon: MaterialSymbolName;
  state: SubsystemState;
  /** Short human status word shown on the badge, e.g. "Operational". */
  statusLabel: string;
  /** 2-3 real facts only. */
  facts: HealthFact[];
  /** Plain-language meaning for the accessible detail modal. */
  meaning: string;
}

/**
 * The live /api/health body carries `activeProject`, resolved server-side from
 * the session binding (architecture/src/routes/governance-routes.ts). The
 * shared HealthResponse type predates that field, so it is read defensively
 * here rather than by editing src/types.ts, which other lanes also consume.
 */
export type HealthResponseWithBinding = HealthResponse & {
  activeProject?: string | null;
};

export interface HealthFeed {
  data?: HealthResponseWithBinding;
  loading?: boolean;
  error?: string;
}

export interface GatesFeed {
  data?: GatesResponse;
  loading?: boolean;
  error?: string;
}

export interface HealthModelInput {
  activeProject: string | null;
  health: HealthFeed;
  gates: GatesFeed;
}

export interface HealthModel {
  /** One-line summary sentence about the service, or an explicit unavailable. */
  summary: string;
  subsystems: HealthSubsystem[];
}

const STATE_BADGE: Record<SubsystemState, SolidBadgeVariant> = {
  operational: 'success',
  degraded: 'warning',
  limited: 'info',
  unavailable: 'neutral',
};

const STATE_LABEL: Record<SubsystemState, string> = {
  operational: 'Operational',
  degraded: 'Degraded',
  limited: 'Limited',
  unavailable: 'Unavailable',
};

/** Badge variant for a subsystem state — used by the page to colour the pill. */
export function badgeVariant(state: SubsystemState): SolidBadgeVariant {
  return STATE_BADGE[state];
}

/** Present a possibly-absent string, collapsing empty/undefined to a dash. */
function present(value: string | undefined | null): string {
  const v = (value ?? '').trim();
  return v.length > 0 ? v : DASH;
}

/**
 * Runtime service subsystem — the core health line. This is Operational only
 * when the live feed reports a status; a missing feed is explicitly unavailable
 * rather than being rendered as an error or a fabricated "OK".
 */
function runtimeSubsystem(input: HealthModelInput): HealthSubsystem {
  const h = input.health.data;
  const hasStatus = !!h && present(h.status) !== DASH;

  const state: SubsystemState = input.health.error
    ? 'unavailable'
    : hasStatus
      ? 'operational'
      : 'unavailable';

  return {
    id: 'runtime',
    title: 'Runtime service',
    icon: 'schedule',
    state,
    statusLabel: STATE_LABEL[state],
    facts: [
      { label: 'Status', value: present(h?.status) },
      { label: 'Runtime', value: present(h?.runtime) },
      { label: 'Mode', value: present(h?.mode) },
    ],
    meaning:
      state === 'unavailable'
        ? 'The dashboard could not read the live runtime status, so no service facts are shown here rather than a guessed value.'
        : 'The runtime service is the process answering this dashboard. Its reported status, runtime, and mode are read live from the server.',
  };
}

/**
 * Autonomous execution posture. This is a capability switch, not a fault: when
 * off it is a Limited (deliberately restrained) state, not a failure.
 */
function autonomousSubsystem(input: HealthModelInput): HealthSubsystem {
  const h = input.health.data;
  const known = !!h && !input.health.error;
  const on = !!h?.autonomousExecution;

  const state: SubsystemState = !known
    ? 'unavailable'
    : on
      ? 'operational'
      : 'limited';

  return {
    id: 'autonomous',
    title: 'Autonomous execution',
    icon: 'notifications',
    state,
    statusLabel: !known ? STATE_LABEL.unavailable : on ? 'Enabled' : 'Restrained',
    facts: [
      { label: 'Execution', value: !known ? DASH : on ? 'Enabled' : 'Disabled' },
      { label: 'Runtime mode', value: present(h?.mode) },
    ],
    meaning: !known
      ? 'The dashboard could not read whether autonomous execution is enabled.'
      : on
        ? 'Autonomous execution is enabled, so bounded work can proceed without a prompt. The operator remains the final decision gate.'
        : 'Autonomous execution is disabled. Work waits for an explicit operator decision — this is a deliberate restraint, not a fault.',
  };
}

/**
 * Assistant layers currently active. Zero layers is a real, empty answer
 * (Limited), distinct from a feed we could not read (Unavailable).
 */
function assistantSubsystem(input: HealthModelInput): HealthSubsystem {
  const h = input.health.data;
  const known = !!h && !input.health.error;
  const layers = h?.assistantLayers ?? [];
  const count = layers.length;

  const state: SubsystemState = !known
    ? 'unavailable'
    : count > 0
      ? 'operational'
      : 'limited';

  return {
    id: 'assistant',
    title: 'Assistant layers',
    icon: 'hub',
    state,
    statusLabel: !known
      ? STATE_LABEL.unavailable
      : count > 0
        ? `${count} active`
        : 'None active',
    facts: [
      { label: 'Active layers', value: !known ? DASH : String(count) },
      {
        label: 'Layers',
        value: count > 0 ? layers.join(', ') : known ? 'None' : DASH,
      },
    ],
    meaning: !known
      ? 'The dashboard could not read the active assistant layers.'
      : count > 0
        ? 'Assistant layers are the optional intelligence features currently switched on for this session.'
        : 'No assistant layers are active. The core lifecycle runs without optional intelligence layers.',
  };
}

/**
 * Governance gates for the active project. Gates are authority, so this reads
 * the live gate feed. With no active project the feed is not requested, which
 * is an explicit unavailable, not a zero.
 */
function gatesSubsystem(input: HealthModelInput): HealthSubsystem {
  const g = input.gates.data;
  const noProject = !input.activeProject;
  const known = !!g && !input.gates.error && !noProject;

  const global = g?.global ?? [];
  const project = g?.project ?? [];
  const total = global.length + project.length;
  const blocked = [...global, ...project].filter((gate) =>
    ['blocked', 'fail', 'failed', 'disabled'].includes(
      (gate.status || '').toLowerCase(),
    ),
  ).length;

  let state: SubsystemState;
  if (input.gates.error) state = 'unavailable';
  else if (noProject || !g) state = 'unavailable';
  else if (blocked > 0) state = 'degraded';
  else state = 'operational';

  const facts: HealthFact[] = [
    { label: 'Global gates', value: known ? String(global.length) : DASH },
    { label: 'Project gates', value: known ? String(project.length) : DASH },
    { label: 'Blocked', value: known ? String(blocked) : DASH },
  ];

  return {
    id: 'gates',
    title: 'Governance gates',
    icon: 'checklist',
    state,
    statusLabel: !known
      ? STATE_LABEL.unavailable
      : blocked > 0
        ? `${blocked} blocked`
        : `${total} clear`,
    facts,
    meaning: noProject
      ? 'No project is selected, so project governance gates are not shown. Select a project to load its gates.'
      : !known
        ? 'The dashboard could not read the governance gates for this project.'
        : blocked > 0
          ? 'One or more governance gates are blocked. A blocked gate holds acceptance closed until it is resolved.'
          : 'Governance gates are the acceptance checks for this project. None are currently blocked, but a clear gate is not itself proof of achievement.',
  };
}

/**
 * Project binding. The approved mockup shows a binding card; the one fact behind it
 * that genuinely exists is which project this session is bound to. The
 * mockup's "Scope: session-trusted" has no field and is not rendered.
 *
 * Note what this card deliberately does NOT do: it never reports a host
 * connection or write access. `autonomousExecution` is a policy switch, not a
 * connectivity fact, and no /api/health field describes an adapter link — so
 * the mockup's Host adapter, Browser, Lifecycle DB, Evidence, Graphify and
 * Milestone worker cards have no live source and are not fabricated here.
 */
function bindingSubsystem(input: HealthModelInput): HealthSubsystem {
  const selected = (input.activeProject ?? '').trim();
  const serverProject = (input.health.data?.activeProject ?? '').trim();
  const serverConfirmed = !input.health.error && serverProject.length > 0;

  // Comparison is only meaningful when BOTH sides actually named a project.
  // An absent client selection is not a disagreement with the server, and an
  // absent value must never be interpolated into quoted operator copy.
  const agrees = serverConfirmed && selected.length > 0 && serverProject === selected;
  const conflicts = serverConfirmed && selected.length > 0 && serverProject !== selected;

  // Only the server can confirm a binding. A slug that exists only in the
  // client store is an unverified selection, and a slug that disagrees with the
  // server is actively stale — neither may render as a healthy green "Bound".
  let state: SubsystemState;
  let statusLabel: string;
  if (!selected && !serverConfirmed) {
    state = 'unavailable';
    statusLabel = STATE_LABEL.unavailable;
  } else if (agrees) {
    state = 'operational';
    statusLabel = 'Bound';
  } else if (conflicts) {
    state = 'degraded';
    statusLabel = 'Mismatched';
  } else if (serverConfirmed) {
    // Server reports a binding while this browser holds no selection — a real
    // startup/reset state, and a present fact rather than a conflict.
    state = 'limited';
    statusLabel = 'Server bound';
  } else {
    state = 'limited';
    statusLabel = 'Unconfirmed';
  }

  const facts: HealthFact[] = [
    // This row is the selection held in THIS browser. Borrowing the server's
    // value here would disguise the absence of a client selection.
    { label: 'Project', value: selected || DASH },
    {
      label: 'Server binding',
      value: serverConfirmed ? serverProject : DASH,
    },
  ];

  // Every sentence below states only what the health response proves. It does
  // not claim request-level scoping authority: dashboard/smoke routes resolve a
  // project as `body.projectSlug || activeProjectSlug || defaultProjectSlug`
  // (architecture/src/routes/dashboard-routes.ts), so an explicit projectSlug
  // on a request does override the session binding.
  let meaning: string;
  if (agrees) {
    meaning =
      'The service reports this session bound to the same project shown here, so the selection in this browser matches the binding the service reports.';
  } else if (conflicts) {
    meaning = `This browser has "${selected}" selected but the service reports "${serverProject}". The two disagree, so the selection shown here does not match the session binding the service reports.`;
  } else if (serverConfirmed) {
    meaning = `No project is selected in this browser. The service reports this session bound to ${serverProject}, which is the binding project-scoped views fall back to until a project is selected here.`;
  } else if (state === 'limited') {
    meaning =
      'This project is selected in this browser only. The service did not report an active project, so the binding is not confirmed and no server authority is claimed for it.';
  } else {
    meaning =
      'No project is selected and the service reported no active project, so project-scoped feeds are not requested.';
  }

  return {
    id: 'binding',
    title: 'Project binding',
    icon: 'inventory_2',
    state,
    statusLabel,
    facts,
    meaning,
  };
}

/** Compose the live health model. Feeds fail locally and never poison peers. */
export function buildHealthModel(input: HealthModelInput): HealthModel {
  const h = input.health.data;
  const summary = input.health.error
    ? 'Live runtime status unavailable.'
    : h
      ? `${present(h.status)} · ${present(h.runtime)} · ${present(
          h.mode,
        )} · autonomous execution ${h.autonomousExecution ? 'on' : 'off'}${
          input.activeProject ? ` · ${input.activeProject}` : ''
        }`
      : 'Live runtime status unavailable.';

  return {
    summary,
    subsystems: [
      runtimeSubsystem(input),
      bindingSubsystem(input),
      gatesSubsystem(input),
      autonomousSubsystem(input),
      assistantSubsystem(input),
    ],
  };
}
