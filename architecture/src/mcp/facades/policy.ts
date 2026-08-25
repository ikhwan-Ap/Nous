import {
  NEUTRAL_FACADE_AUDIENCE,
  NEUTRAL_FACADE_TOOLS,
  type NeutralFacadeAudience,
} from './catalog.js';

export type NeutralFacadePolicyResult =
  | { allowed: true }
  | {
      allowed: false;
      reason:
        | 'unknown_neutral_facade'
        | 'neutral_audience_forbidden'
        | 'neutral_mode_forbidden'
        | 'neutral_argument_forbidden'
        | 'pm_approval_required';
    };

/** Declared properties per facade — undeclared keys never reach a legacy handler. */
const DECLARED_ARGUMENTS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  NEUTRAL_FACADE_TOOLS.map((tool) => [
    tool.name,
    new Set(Object.keys(
      (tool.inputSchema as { properties?: Record<string, unknown> })
        .properties ?? {},
    )),
  ]),
);

/**
 * Effect class per facade mode. This is the single declaration the rest of the
 * policy derives from: the allowed-mode list, the approvable-operation keys,
 * and the protected-operation lookup all come from here, so a mutating mode
 * cannot be introduced without also introducing its approval key.
 */
const MODE_EFFECTS = {
  route_request: { detect: 'read', classify: 'read', reconcile: 'read' },
  authorize_action: { action: 'read', mission: 'read', runtime: 'read' },
  workspace: { summary: 'read', tasks: 'read', ensure: 'mutating' },
  authority: { search: 'read', decision: 'read' },
  answer_guard: { critique: 'read', retrieval_failure: 'read' },
  repo: {
    status: 'read', diff_stat: 'read', diff_files: 'read', diff_hunks: 'read',
    show_commit: 'read', recent_commits: 'read', read_file: 'read',
    search: 'read',
  },
  graph: { status: 'read', query: 'read', summary: 'read' },
  evidence: { inspect: 'read', promote: 'mutating' },
  memory: { recall: 'read', status: 'read', checkpoint: 'mutating' },
  job_status: { status: 'read', list: 'read' },
} as const satisfies Record<string, Readonly<Record<string, 'read' | 'mutating'>>>;

export const NEUTRAL_FACADE_MODE_EFFECTS: typeof MODE_EFFECTS = MODE_EFFECTS;

const MODES: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  Object.entries(MODE_EFFECTS).map(([facade, modes]) => [
    facade,
    Object.keys(modes),
  ]),
);

export const NEUTRAL_FACADE_MODES: Readonly<Record<string, readonly string[]>> =
  MODES;

/**
 * Derived, never hand-listed: exactly one approval key per declared mutating
 * mode. An omitted mapping is structurally impossible.
 */
const APPROVABLE_OPERATIONS: ReadonlySet<string> = new Set(
  Object.entries(MODE_EFFECTS).flatMap(([facade, modes]) =>
    Object.entries(modes)
      .filter(([, effect]) => effect === 'mutating')
      .map(([mode]) => `${facade}.${mode}`),
  ),
);

export const NEUTRAL_APPROVABLE_OPERATIONS = APPROVABLE_OPERATIONS;

/**
 * Resolve the approval key a call needs, or `null` when the mode is read-only.
 * Fails closed: an undeclared facade or an undeclared mode never resolves to a
 * key, and `authorizeNeutralFacadeCall` rejects it as a forbidden mode before
 * any handler runs.
 */
export function resolveNeutralProtectedOperation(
  facade: string,
  mode: unknown,
): string | null {
  if (typeof mode !== 'string') return null;
  const effects = Object.prototype.hasOwnProperty.call(MODE_EFFECTS, facade)
    ? (MODE_EFFECTS as Readonly<Record<string, Readonly<Record<string, string>>>>)[facade]
    : undefined;
  if (!effects || !Object.prototype.hasOwnProperty.call(effects, mode)) {
    return null;
  }
  return effects[mode] === 'mutating' ? `${facade}.${mode}` : null;
}

export function parseNeutralApprovedOperations(
  value: string | undefined,
): ReadonlySet<string> {
  return new Set(
    (value ?? '')
      .split(',')
      .map((operation) => operation.trim())
      .filter((operation) => APPROVABLE_OPERATIONS.has(operation)),
  );
}

function declaresModes(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(MODES, name);
}

function modeAllowed(name: string, mode: unknown): boolean {
  return typeof mode === 'string'
    && declaresModes(name)
    && MODES[name].includes(mode);
}

export function authorizeNeutralFacadeCall(
  name: string,
  args: Readonly<Record<string, unknown>>,
  audience: NeutralFacadeAudience,
  approvedOperations: ReadonlySet<string> = new Set(),
): NeutralFacadePolicyResult {
  if (!(name in NEUTRAL_FACADE_AUDIENCE)) {
    return { allowed: false, reason: 'unknown_neutral_facade' };
  }
  const facade = name as keyof typeof NEUTRAL_FACADE_AUDIENCE;
  if (NEUTRAL_FACADE_AUDIENCE[facade] !== audience) {
    return { allowed: false, reason: 'neutral_audience_forbidden' };
  }

  if (declaresModes(facade) && !modeAllowed(facade, args.mode)) {
    return { allowed: false, reason: 'neutral_mode_forbidden' };
  }

  const protectedOperation = resolveNeutralProtectedOperation(facade, args.mode);
  if (protectedOperation && !approvedOperations.has(protectedOperation)) {
    return { allowed: false, reason: 'pm_approval_required' };
  }

  const declared = DECLARED_ARGUMENTS.get(facade);
  if (declared && Object.keys(args).some((key) => !declared.has(key))) {
    return { allowed: false, reason: 'neutral_argument_forbidden' };
  }
  return { allowed: true };
}
