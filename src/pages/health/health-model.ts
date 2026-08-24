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

export interface HealthFeed {
  data?: HealthResponse;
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
      gatesSubsystem(input),
      autonomousSubsystem(input),
      assistantSubsystem(input),
    ],
  };
}
