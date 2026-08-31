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
 * Deep-freeze the effect declaration: the outer facade map and every per-facade
 * mode map. `as const` is a compile-time guarantee only, and this table is
 * exported, so without a runtime freeze any importer could downgrade a mutating
 * mode to `read` and walk straight past the PM approval gate.
 */
function freezeModeEffects<
  T extends Readonly<Record<string, Readonly<Record<string, string>>>>,
>(effects: T): T {
  for (const modes of Object.values(effects)) Object.freeze(modes);
  Object.freeze(effects);
  return effects;
}

/**
 * Effect class per facade mode. This is the single declaration the rest of the
 * policy derives from: the allowed-mode list, the approvable-operation keys,
 * and the protected-operation lookup all come from here, so a mutating mode
 * cannot be introduced without also introducing its approval key.
 */
const MODE_EFFECTS = freezeModeEffects({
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
  knowledge_dispatch: { claim: 'mutating', submit: 'mutating' },
} as const satisfies Record<string, Readonly<Record<string, 'read' | 'mutating'>>>);

export const NEUTRAL_FACADE_MODE_EFFECTS: typeof MODE_EFFECTS = MODE_EFFECTS;

/**
 * Deep-frozen: this is the allowed-mode gate `authorizeNeutralFacadeCall`
 * consults, and it is exported. A live array here would let an importer
 * `push('wipe')` an undeclared mode and have the gate admit it.
 */
const MODES: Readonly<Record<string, readonly string[]>> = Object.freeze(
  Object.fromEntries(
    Object.entries(MODE_EFFECTS).map(([facade, modes]) => [
      facade,
      Object.freeze(Object.keys(modes)),
    ]),
  ),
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

/**
 * Immutable public view over the private approval set.
 *
 * Shadowing `add`/`delete`/`clear` on the real `Set` is not enough: a `Set`
 * keeps its contents in internal slots, so `Set.prototype.add.call(exported, x)`
 * bypasses any own-property shadow and reaches the underlying set anyway. That
 * would let an importer mint an approval key `parseNeutralApprovedOperations`
 * then honours as a trusted startup grant, or drop a real key and break a
 * legitimate one.
 *
 * So the export must not alias the private set at all. This facade owns no
 * `Set` internal slots — prototype mutators throw on it rather than mutating
 * policy — while `has`, `size`, and iteration read through to a private copy.
 */
function immutableOperationView(
  operations: ReadonlySet<string>,
): ReadonlySet<string> {
  const source = new Set(operations);
  const deny = (method: string) => () => {
    throw new TypeError(
      `NEUTRAL_APPROVABLE_OPERATIONS is immutable: ${method} is not permitted`,
    );
  };
  const view: ReadonlySet<string> = {
    has: (value: string) => source.has(value),
    get size() { return source.size; },
    keys: () => source.keys(),
    values: () => source.values(),
    entries: () => source.entries(),
    forEach: (
      callback: (value: string, value2: string, set: ReadonlySet<string>) => void,
      thisArg?: unknown,
    ) => {
      source.forEach((value) => callback.call(thisArg, value, value, view));
    },
    [Symbol.iterator]: () => source[Symbol.iterator](),
    add: deny('add'),
    delete: deny('delete'),
    clear: deny('clear'),
  } as ReadonlySet<string> & Record<string, unknown>;
  return Object.freeze(view);
}

export const NEUTRAL_APPROVABLE_OPERATIONS = immutableOperationView(
  APPROVABLE_OPERATIONS,
);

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
