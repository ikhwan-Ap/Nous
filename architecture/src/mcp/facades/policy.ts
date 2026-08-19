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

const APPROVABLE_OPERATIONS = new Set([
  'workspace.ensure',
  'evidence.promote',
  'memory.checkpoint',
]);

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

const MODES = {
  route_request: ['detect', 'classify', 'reconcile'],
  authorize_action: ['action', 'mission', 'runtime'],
  workspace: ['summary', 'tasks', 'ensure'],
  authority: ['search', 'decision'],
  answer_guard: ['critique', 'retrieval_failure'],
  repo: [
    'status', 'diff_stat', 'diff_files', 'diff_hunks', 'show_commit',
    'recent_commits', 'read_file', 'search',
  ],
  graph: ['status', 'query', 'summary'],
  evidence: ['inspect', 'promote'],
  memory: ['recall', 'status', 'checkpoint'],
  job_status: ['status', 'list'],
} as const;

function modeAllowed(
  name: keyof typeof MODES,
  mode: unknown,
): boolean {
  return typeof mode === 'string'
    && (MODES[name] as readonly string[]).includes(mode);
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

  if (facade in MODES && !modeAllowed(facade as keyof typeof MODES, args.mode)) {
    return { allowed: false, reason: 'neutral_mode_forbidden' };
  }

  const protectedOperation =
    facade === 'workspace' && args.mode === 'ensure' ? 'workspace.ensure'
      : facade === 'evidence' && args.mode === 'promote' ? 'evidence.promote'
        : facade === 'memory' && args.mode === 'checkpoint' ? 'memory.checkpoint'
          : null;
  if (protectedOperation && !approvedOperations.has(protectedOperation)) {
    return { allowed: false, reason: 'pm_approval_required' };
  }

  const declared = DECLARED_ARGUMENTS.get(facade);
  if (declared && Object.keys(args).some((key) => !declared.has(key))) {
    return { allowed: false, reason: 'neutral_argument_forbidden' };
  }
  return { allowed: true };
}
