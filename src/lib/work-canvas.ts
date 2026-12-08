/**
 * Work-canvas projection contract.
 *
 * Turns the three live read contracts — the browser-task queue, one task's
 * activity, one task's evidence — into copy a person can read. Backend
 * vocabulary stops here: statuses, event types and payload fields become
 * sentences, and anything the contract did not carry is dropped rather than
 * guessed.
 *
 * Pure functions only: nothing here fetches, mutates, or dispatches.
 */

/** Shown wherever the UI would otherwise imply the frontend can start work. */
export const HOST_NOT_CONNECTED = 'Nous is not connected to a host right now.';

/** Most sessions listed per group. Beyond this the panel is a scroll dump. */
export const SESSION_GROUP_MAX = 8;

/** Most timeline steps rendered for one task. The API caps at 500; this is the readable bound. */
export const ACTIVITY_MAX_STEPS = 40;

/** Longest timeline sentence before it floods the canvas. */
const MAX_LINE = 200;

/** Finished work stays listed for a day, then drops out of the panel. */
const EARLIER_WINDOW_MS = 24 * 3_600_000;

export type TaskStatus = 'pending' | 'in_progress' | 'done' | 'problem' | 'blocked' | 'cancelled';

/** The bounded browser-task row, as the queue endpoint carries it. */
export interface SessionTask {
  id: string;
  instruction: string;
  status: TaskStatus;
  priority: string;
  currentStep?: string | null;
  stepIndex?: number | null;
  stepTotal?: number | null;
  assignedAgentName?: string | null;
  updatedAt: string;
}

/** One stored event, as the activity endpoint carries it. */
export interface ActivityEvent {
  id: string;
  eventType: string;
  source: string;
  payload: unknown;
  createdAt: string;
}

/**
 * Tone drives colour only. `waiting` and `attention` are separate states on
 * purpose: a green/red binary would misreport the middle one.
 */
export type StatusTone = 'active' | 'waiting' | 'attention' | 'done' | 'neutral';

export interface StatusDescription {
  line: string;
  tone: StatusTone;
}

/** Human copy per live status. An unknown value never reaches this table. */
const STATUS_COPY: Record<TaskStatus, StatusDescription> = {
  pending: { line: 'Waiting to start', tone: 'neutral' },
  in_progress: { line: 'Working', tone: 'active' },
  blocked: { line: 'Waiting for you', tone: 'waiting' },
  problem: { line: 'Needs attention', tone: 'attention' },
  done: { line: 'Done', tone: 'done' },
  cancelled: { line: 'Stopped', tone: 'neutral' },
};

/** Statuses that still need a person, so they never age out of the panel. */
const OPEN_STATUSES: ReadonlySet<string> = new Set(['pending', 'in_progress', 'blocked', 'problem']);

/**
 * A remote string field, trimmed and bounded, or null to drop it.
 * The payload is remote: a field typed as a string may arrive as an object,
 * which is dropped rather than rendered as "[object Object]".
 */
function text(value: unknown, max = MAX_LINE): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

/** A count the service actually measured. NaN and Infinity are absence wearing a number's type. */
function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Epoch ms for a remote timestamp, or null when it cannot be read. */
function instant(value: unknown): number | null {
  const raw = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isFinite(raw) ? raw : null;
}

/**
 * The status line for one task. A real current step replaces the generic
 * sentence, because it says more; an unrecognised status falls back to
 * neutral copy rather than echoing the token.
 */
export function describeTaskStatus(task: SessionTask): StatusDescription {
  const known = STATUS_COPY[task.status];
  if (!known) return { line: 'Status unavailable', tone: 'neutral' };
  const step = text(task.currentStep, 80);
  if (step && task.status === 'in_progress') return { line: step, tone: known.tone };
  return known;
}

/**
 * Progress as a phrase, never a percentage.
 * Half a count is no count: "Step 2 of —" would read as a known total.
 */
export function describeSessionProgress(task: SessionTask): string | null {
  const index = count(task.stepIndex);
  const total = count(task.stepTotal);
  if (index === null || total === null) return null;
  return `Step ${index} of ${total}`;
}

export interface SessionGroups {
  /** Work that still needs a person. Never ages out. */
  now: SessionTask[];
  /** Work that finished within the last day. */
  earlier: SessionTask[];
  /** True when either group was capped, so the panel can say so. */
  truncated: boolean;
}

/**
 * Splits the queue into what needs attention and what recently finished.
 * Open work is never aged out — a week-old blocked task is exactly the work
 * most in need of a person. Finished work older than a day drops out so the
 * panel stays bounded.
 */
export function groupSessions(tasks: readonly SessionTask[], now: Date): SessionGroups {
  const cutoff = now.getTime() - EARLIER_WINDOW_MS;
  const now_: SessionTask[] = [];
  const earlier: SessionTask[] = [];

  for (const task of tasks) {
    if (OPEN_STATUSES.has(task.status)) now_.push(task);
    else if ((instant(task.updatedAt) ?? Number.NEGATIVE_INFINITY) >= cutoff) earlier.push(task);
  }

  // Newest first; an unreadable timestamp sorts last rather than throwing.
  const byRecency = (a: SessionTask, b: SessionTask) =>
    (instant(b.updatedAt) ?? Number.NEGATIVE_INFINITY) - (instant(a.updatedAt) ?? Number.NEGATIVE_INFINITY);
  now_.sort(byRecency);
  earlier.sort(byRecency);

  return {
    now: now_.slice(0, SESSION_GROUP_MAX),
    earlier: earlier.slice(0, SESSION_GROUP_MAX),
    truncated: now_.length > SESSION_GROUP_MAX || earlier.length > SESSION_GROUP_MAX,
  };
}

/** Human sentence per event type the backend actually emits. */
const EVENT_COPY: Record<string, string> = {
  'browser:task:created': 'Work created',
  'browser:selection:created': 'Captured a page selection',
  'agent:task:claimed': 'Picked up the work',
  'agent:activity': 'Made progress',
  'executor:queued': 'Queued for a worker',
  'executor:started': 'Started running',
  'executor:complete': 'Finished the run',
  'executor:failed': 'The run did not finish',
};

/**
 * The glyphs the surface can actually draw. A bounded key rather than a raw
 * tool name, so an unrecognised tool degrades to a neutral mark instead of
 * asking the canvas to render an icon that does not exist.
 */
export type ToolIcon = 'read' | 'write' | 'search' | 'list' | 'run' | 'tool';

/** Longest tool target label. A target is a label, not a payload dump. */
const MAX_TARGET = 80;

/**
 * Live tool names, as `appendActivityEvent` records them, mapped to a glyph.
 * Prototype-free: the lookup key is remote text, and a null prototype means
 * there is no inherited member for it to reach even by mistake.
 */
const TOOL_ICONS: Record<string, ToolIcon> = Object.assign(Object.create(null), {
  read: 'read',
  write: 'write',
  edit: 'write',
  grep: 'search',
  search: 'search',
  glob: 'list',
  list: 'list',
  bash: 'run',
  run: 'run',
});

/**
 * One tool call, projected into the three things the contract can actually
 * support: which glyph, what ran, and against what.
 *
 * There is deliberately no duration or state field. `ActivityEventInput`
 * declares no timing, and `appendActivityEvent` writes none, so any elapsed
 * time on screen would be invented rather than measured.
 *
 * The tool's OUTPUT is absent for a different reason: output summaries are
 * transcript-shaped and belong to no visible field.
 */
export interface ToolRow {
  icon: ToolIcon;
  /** The action, lowercased, as recorded. */
  name: string;
  /**
   * The producer's own bounded summary of what the tool was pointed at,
   * re-bounded here for layout. This is free text the emitting agent chose and
   * redacted — it often looks like a path, but nothing in the contract
   * guarantees that, so it is treated as an opaque label and never parsed.
   */
  target: string | null;
}

export interface ActivityStep {
  /** The human sentence, at reading size. */
  line: string;
  /** Small machine detail beside it: tool and elapsed time, when both are real. */
  detail: string;
  /** The tool row when this step recorded a tool call, else null. */
  tool: ToolRow | null;
}

/**
 * The tool row for one event, or null when the event did not record a tool
 * call. Only the INPUT summary can become a target: the output summary carries
 * command results and file bodies, which never reach the screen.
 */
function describeToolRow(payload: Record<string, unknown>): ToolRow | null {
  if (payload.type !== 'tool_call') return null;
  const name = text(payload.toolName, 40);
  if (!name) return null;
  const key = name.toLowerCase();
  // The key is remote text, so the table is consulted by own-property only:
  // a plain object still inherits `constructor`, `toString` and friends, and
  // an inherited member is not an icon.
  return {
    icon: Object.hasOwn(TOOL_ICONS, key) ? TOOL_ICONS[key] : 'tool',
    name: key,
    target: text(payload.toolInputSummary, MAX_TARGET),
  };
}

/**
 * The bounded, readable window of one task's activity.
 *
 * The route is `ORDER BY created_at DESC, id DESC LIMIT n`, so the payload
 * arrives newest-first. Both steps here matter and their order matters:
 * bound FIRST to keep the newest `ACTIVITY_MAX_STEPS`, then reverse so the
 * result reads oldest → newest. Reversing first would retain the oldest
 * events and silently drop everything that just happened.
 *
 * Reading oldest → newest is what lets the surface be an `aria-live` log:
 * new work appends at the end instead of pushing in above what was read.
 */
export function orderActivityForLog(events: readonly ActivityEvent[]): ActivityEvent[] {
  return events.slice(0, ACTIVITY_MAX_STEPS).reverse();
}

/** Elapsed time as a short phrase, or '' when the timestamp is unreadable. */
function elapsed(value: unknown, now: Date): string {
  const at = instant(value);
  if (at === null) return '';
  const diff = now.getTime() - at;
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return `${Math.floor(diff / 86_400_000)}d ago`;
}

/**
 * One timeline step, spoken twice: a sentence a person reads, and small
 * machine detail beside it. A recorded message beats the generic sentence;
 * an unknown event type is reported generically rather than echoed.
 *
 * When the step renders a tool row, that row already names the tool — so the
 * detail line carries the time alone rather than saying the same word twice.
 */
export function describeActivityStep(event: ActivityEvent, now: Date): ActivityStep {
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  const message = text(payload.message);
  const line = message ?? EVENT_COPY[event.eventType] ?? 'Recorded an update';
  const row = describeToolRow(payload);
  const tool = row ? null : text(payload.toolName, 40);
  const when = elapsed(event.createdAt, now);

  return {
    line,
    detail: [tool, when].filter(Boolean).join(' · '),
    tool: row,
  };
}

/**
 * How close to the end still counts as "reading the newest".
 *
 * Wide enough to absorb sub-pixel layout and the last row's margin, narrow
 * enough that a deliberate scroll upward unpins immediately.
 */
export const LOG_PIN_THRESHOLD_PX = 48;

/** The three numbers that describe a scroll position. No DOM types involved. */
export interface ScrollMetrics {
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
}

/**
 * Whether the viewport is close enough to the end to be following live
 * activity. Content shorter than the viewport is always "at the end" — there
 * is nothing to scroll and the newest event is already visible.
 *
 * Unreadable numbers fail toward TRUE: the cost of a stray scroll-to-end is a
 * moved viewport, while the cost of the opposite mistake is live activity that
 * silently never appears.
 */
export function isNearBottom(metrics: ScrollMetrics): boolean {
  const { scrollTop, clientHeight, scrollHeight } = metrics;
  if (![scrollTop, clientHeight, scrollHeight].every(Number.isFinite)) return true;
  if (scrollHeight <= clientHeight) return true;
  return scrollHeight - clientHeight - scrollTop <= LOG_PIN_THRESHOLD_PX;
}

/** What the log should do with its viewport after a render. */
export type LogAnchor = 'jump-to-latest' | 'follow-latest' | 'hold-position';

export interface LogAnchorInput {
  /** The rendered task is not the one rendered last time. */
  taskChanged: boolean;
  /** The operator was reading the end before this render. */
  pinned: boolean;
  /** This render added activity that was not there before. */
  appended: boolean;
}

/**
 * The anchoring decision, kept here so it can be tested as arithmetic rather
 * than through a browser.
 *
 * Task identity outranks everything: opening work means seeing what is
 * happening now, regardless of where the previous log was parked. Otherwise
 * the log follows new activity only for an operator already at the end —
 * anyone reading further up keeps their place, because being yanked
 * mid-sentence is worse than missing a line that is still one scroll away.
 */
export function describeLogAnchor({ taskChanged, pinned, appended }: LogAnchorInput): LogAnchor {
  if (taskChanged) return 'jump-to-latest';
  if (appended && pinned) return 'follow-latest';
  return 'hold-position';
}

export interface ComposerState {
  /** Whether a host seam can actually carry this draft right now. */
  hostConnected?: boolean;
  draft?: string;
  /** A send already in flight; the control shows progress, not a second send. */
  sending?: boolean;
}

export interface ComposerDescription {
  /** Drafting is always allowed. Refusing delivery is a different question. */
  editable: true;
  /** Whether the one send action can fire now. */
  canSend: boolean;
  /**
   * Exactly one reason, or none at all. Never a stack: the operator cannot act
   * on four sentences at once, so this states the single thing true now.
   */
  refusal: string | null;
  hint: string;
  /** The send control names what it will do, and says when it is working. */
  sendLabel: string;
}

/**
 * One composer, one action.
 *
 * The previous shape was `{ enabled: false }` with no submit affordance at
 * all, so the field could not even be typed in and the surface explained its
 * own inertness in prose. The PM rejected that: drafting is the operator's,
 * and the host boundary belongs to the send action — stated once, where the
 * action is.
 *
 * The refusal vocabulary is unchanged and still frozen; only where and how
 * often it is rendered has changed.
 */
export function describeComposer(state: ComposerState = {}): ComposerDescription {
  const draft = (state.draft ?? '').trim();
  const hostConnected = state.hostConnected ?? false;
  const sending = state.sending ?? false;

  // Order matters: an empty draft is not a refusal, it is simply nothing to
  // send, so it must not borrow the host's sentence.
  const refusal = !hostConnected ? HOST_NOT_CONNECTED : null;

  return {
    editable: true,
    canSend: hostConnected && !sending && draft.length > 0,
    refusal,
    hint: hostConnected ? 'Continue this work' : HOST_NOT_CONNECTED,
    sendLabel: sending ? 'Sending' : 'Send',
  };
}

/* ------------------------------------------------------------------------ *
 * Lifecycle work projection
 *
 * The PRIMARY Work surface projects the trusted, project-scoped lifecycle
 * recent-work read:
 *
 *   GET /api/lifecycle/recent-work?projectSlug=<slug>&limit=<n>
 *
 * That route is lifecycle authority. The browser-task queue above is an
 * optional trusted adapter (AGENTS.md rule 11) and is deliberately NOT used
 * to decide what counts as lifecycle work.
 *
 * The route sanitises hard on the way out: it carries ids, a time, a short
 * label, a bounded status/outcome, a measured duration, run/task/session
 * bindings and validated evidence pointers — and never a payload, message,
 * command, prompt, transcript, stdout/stderr or diff. Everything below
 * projects only those fields; anything absent is dropped rather than guessed.
 * ------------------------------------------------------------------------ */

/** Entries requested and rendered. Matches RECENT_WORK_MAX_ENTRIES. */
export const LIFECYCLE_WORK_MAX_ENTRIES = 50;

/** Most entries listed per group, so the panel never becomes a scroll dump. */
export const LIFECYCLE_WORK_GROUP_MAX = 8;

/** Evidence pointers rendered per entry. Matches RECENT_WORK_MAX_EVIDENCE_PER_ENTRY. */
export const LIFECYCLE_EVIDENCE_MAX = 8;

/** Longest duration the route will emit; anything above did not come from it. */
const LIFECYCLE_MAX_DURATION_MS = 7 * 24 * 3_600_000;

/** Longest projected pointer URI before it floods the panel. */
const MAX_URI = 200;

/** One sanitized evidence pointer, exactly as the route carries it. */
export interface LifecycleEvidencePointer {
  uri: string;
  trust: string;
  freshness: string;
  durable: boolean;
  maySupportCurrentState: boolean;
}

/** One sanitized recent-work row, exactly as the route carries it. */
export interface LifecycleWorkEntry {
  id: string;
  time: string | null;
  label: string;
  operation?: string;
  status?: string;
  outcome?: string;
  duration?: number;
  runId: string | null;
  taskId: string | null;
  sessionId: string | null;
  /** Lookup identity only; the host pane separately verifies admission. */
  executionId?: string | null;
  workerId?: string;
  evidence?: LifecycleEvidencePointer[];
}

/**
 * Work that has terminated. A terminal state is NOT open work: reporting a
 * finished or failed run as still running would overstate what is live, so
 * `failed` belongs here beside `completed`.
 */
const TERMINAL_WORK_STATES: ReadonlySet<string> = new Set([
  'completed', 'finished', 'done', 'failed', 'cancelled',
]);

/** Work that still needs a person or a worker. */
const OPEN_WORK_STATES: ReadonlySet<string> = new Set([
  'pending', 'queued', 'started', 'running', 'active', 'blocked',
]);

/**
 * The activity belonging to one selected piece of work.
 *
 * The canvas used to hand the timeline EVERY entry the project read returned,
 * for every selection, so opening other work re-rendered the same project-wide
 * log under a new title. Remounting on selection did not help: it replaced the
 * same list with itself.
 *
 * Membership is decided by EXPLICIT shared identity only — the task, run,
 * execution or session the route actually named. Three rules follow from that,
 * and each one exists to stop an invented relationship:
 *
 *  - A null identity is not an identity. Two entries that both lack a task do
 *    not thereby belong together, so an uncorrelated event stays on its own
 *    rather than being adopted by whatever happens to be selected.
 *  - Membership is not transitive here. Only entries sharing an identity with
 *    the SELECTION are included; chaining A→B→C would assert a grouping the
 *    projection never carried.
 *  - The selected entry is always its own first member.
 *
 * Order and truncation are the caller's; this only decides membership.
 */
export function selectWorkActivity(
  entries: readonly LifecycleWorkEntry[],
  selected: LifecycleWorkEntry | null,
): LifecycleWorkEntry[] {
  if (!selected) return [];

  const identity = (entry: LifecycleWorkEntry): string[] => [
    entry.taskId ? `task:${entry.taskId}` : null,
    entry.runId ? `run:${entry.runId}` : null,
    entry.executionId ? `execution:${entry.executionId}` : null,
    entry.sessionId ? `session:${entry.sessionId}` : null,
  ].filter((value): value is string => value !== null);

  const anchor = new Set(identity(selected));
  return entries.filter((entry) => entry.id === selected.id
    || identity(entry).some((value) => anchor.has(value)));
}

/** Outcomes the route emits. Every one of them reports work that has stopped. */
const TERMINAL_OUTCOMES: ReadonlySet<string> = new Set([
  'success', 'succeeded', 'failed', 'finished', 'completed', 'error', 'timeout',
  'skipped', 'blocked', 'cancelled',
]);

/** Human copy per lifecycle state. An unknown value never reaches this table. */
const LIFECYCLE_STATUS_COPY: Record<string, StatusDescription> = {
  pending: { line: 'Waiting to start', tone: 'neutral' },
  queued: { line: 'Waiting for a worker', tone: 'neutral' },
  started: { line: 'Picked up', tone: 'active' },
  running: { line: 'Working', tone: 'active' },
  active: { line: 'Working', tone: 'active' },
  blocked: { line: 'Waiting for you', tone: 'waiting' },
  completed: { line: 'Complete', tone: 'done' },
  finished: { line: 'Complete', tone: 'done' },
  done: { line: 'Complete', tone: 'done' },
  // Terminal and unsuccessful. Distinct from the success copy on purpose:
  // collapsing the two would report a failure as a success.
  failed: { line: 'Did not finish', tone: 'attention' },
  cancelled: { line: 'Stopped', tone: 'neutral' },
};

/** Human copy per outcome, for entries that carried no status. */
const LIFECYCLE_OUTCOME_COPY: Record<string, StatusDescription> = {
  success: { line: 'Complete', tone: 'done' },
  succeeded: { line: 'Complete', tone: 'done' },
  completed: { line: 'Complete', tone: 'done' },
  finished: { line: 'Complete', tone: 'done' },
  failed: { line: 'Did not finish', tone: 'attention' },
  error: { line: 'Did not finish', tone: 'attention' },
  timeout: { line: 'Ran out of time', tone: 'attention' },
  skipped: { line: 'Not run', tone: 'neutral' },
  blocked: { line: 'Waiting for you', tone: 'waiting' },
  cancelled: { line: 'Stopped', tone: 'neutral' },
};

/** A remote token, lowercased for table lookup, or null when unreadable. */
function token(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed || null;
}

/**
 * Whether this entry is work that is still open.
 *
 * Fails CLOSED: an absent or unrecognised state is not evidence that work is
 * live, and counting it as open would overstate what is actually running. A
 * terminal outcome closes an entry even when it carried no status at all.
 */
export function isOpenLifecycleWork(entry: LifecycleWorkEntry): boolean {
  const status = token(entry.status);
  if (status && TERMINAL_WORK_STATES.has(status)) return false;
  const outcome = token(entry.outcome);
  // An outcome is a report that work stopped, so it outranks an open-looking
  // status: 'running' beside outcome 'failed' has still finished.
  if (outcome && TERMINAL_OUTCOMES.has(outcome)) return false;
  return status !== null && OPEN_WORK_STATES.has(status);
}

/**
 * The effective status line for one entry. A terminal outcome is the later
 * fact and outranks a stale open-looking status; otherwise a known status is
 * used. Unrecognised tokens fall back to neutral copy rather than being echoed.
 */
const STATUS_RESTRICTION_RANK: Record<StatusTone, number> = {
  done: 0,
  neutral: 1,
  waiting: 2,
  active: 2,
  attention: 3,
};

export function describeLifecycleWorkStatus(entry: LifecycleWorkEntry): StatusDescription {
  const status = token(entry.status);
  const statusCopy = status && Object.hasOwn(LIFECYCLE_STATUS_COPY, status)
    ? LIFECYCLE_STATUS_COPY[status]
    : null;
  const outcome = token(entry.outcome);
  const outcomeCopy = outcome && Object.hasOwn(LIFECYCLE_OUTCOME_COPY, outcome)
    ? LIFECYCLE_OUTCOME_COPY[outcome]
    : null;

  // A terminal outcome closes stale open status. If both fields are terminal but
  // conflict, choose the more restrictive copy: contradictory data may tighten
  // what the surface says, but can never rewrite a failure into success.
  if (outcomeCopy && statusCopy && status && TERMINAL_WORK_STATES.has(status)) {
    return STATUS_RESTRICTION_RANK[outcomeCopy.tone] > STATUS_RESTRICTION_RANK[statusCopy.tone]
      ? outcomeCopy
      : statusCopy;
  }
  return outcomeCopy ?? statusCopy ?? { line: 'Status unavailable', tone: 'neutral' };
}

/** True only when the entry carried a state this projection recognises. */
function hasKnownState(entry: LifecycleWorkEntry): boolean {
  const status = token(entry.status);
  if (status && Object.hasOwn(LIFECYCLE_STATUS_COPY, status)) return true;
  const outcome = token(entry.outcome);
  return !!outcome && Object.hasOwn(LIFECYCLE_OUTCOME_COPY, outcome);
}

/**
 * A measured duration as a short phrase, or null when the service measured
 * nothing. Stricter than a cast: NaN, Infinity, a numeric string and a value
 * beyond the route's own 7-day bound are all the absence of a measurement.
 * Zero is a legitimate measurement and is kept.
 */
export function describeWorkDuration(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0 || value > LIFECYCLE_MAX_DURATION_MS) return null;
  if (value < 1_000) return `${Math.round(value)}ms`;
  if (value < 60_000) return `${Math.round(value / 1_000)}s`;
  if (value < 3_600_000) return `${Math.round(value / 60_000)}m`;
  return `${Math.round(value / 3_600_000)}h`;
}

export interface LifecycleWorkGroups {
  /** Work that still needs a person. Never ages out. */
  now: LifecycleWorkEntry[];
  /** Work that has terminated, newest first. */
  earlier: LifecycleWorkEntry[];
  /** True when either group was capped, so the panel can say so. */
  truncated: boolean;
}

/**
 * Splits the projection into open work and terminated work.
 *
 * Open work is never aged out — a week-old blocked entry is exactly the work
 * most in need of a person. Nothing is dropped for an unreadable timestamp
 * either: a row that cannot be dated is still a row that happened, so it sorts
 * last rather than disappearing.
 */
export function groupLifecycleWork(
  entries: readonly LifecycleWorkEntry[],
  _now: Date,
): LifecycleWorkGroups {
  const open: LifecycleWorkEntry[] = [];
  const closed: LifecycleWorkEntry[] = [];

  for (const entry of entries) {
    if (isOpenLifecycleWork(entry)) open.push(entry);
    else closed.push(entry);
  }

  // Newest first; an unreadable timestamp sorts last rather than throwing.
  const byRecency = (a: LifecycleWorkEntry, b: LifecycleWorkEntry) =>
    (instant(b.time) ?? Number.NEGATIVE_INFINITY) - (instant(a.time) ?? Number.NEGATIVE_INFINITY);
  open.sort(byRecency);
  closed.sort(byRecency);

  return {
    now: open.slice(0, LIFECYCLE_WORK_GROUP_MAX),
    earlier: closed.slice(0, LIFECYCLE_WORK_GROUP_MAX),
    truncated: open.length > LIFECYCLE_WORK_GROUP_MAX || closed.length > LIFECYCLE_WORK_GROUP_MAX,
  };
}

/**
 * The bounded, readable window of the work log.
 *
 * The route is `ORDER BY id DESC LIMIT n`, so the payload arrives newest-first.
 * Both steps matter and their order matters: bound FIRST to keep the newest
 * entries, then reverse so the result reads oldest → newest. Reversing first
 * would retain the OLDEST rows and silently drop everything that just happened.
 */
export function orderLifecycleWorkForLog(
  entries: readonly LifecycleWorkEntry[],
): LifecycleWorkEntry[] {
  return entries.slice(0, LIFECYCLE_WORK_MAX_ENTRIES).reverse();
}

/**
 * Labels the harness writes about ITSELF, which are not the operator's work.
 *
 * Measured live from the packaged desktop: the canvas rendered one row per
 * tool call — `tool:Write Complete · 156ms`, `tool:PowerShell`,
 * `host:file:changed` — so the surface filled with the machinery of running
 * rather than with what was produced. This is the same class of noise as the
 * CLI's startup banner, and it belongs in the background for the same reason.
 *
 * Anchored and namespaced deliberately. A loose match on "tool" would also
 * hide "toolkit migration"; a loose match on "host" would hide "hosting
 * review". Only an exact `tool:`/`host:` event namespace is chatter, so real
 * work that merely contains those letters still reaches the operator.
 */
const HOST_CHATTER_LABEL = /^(?:tool|host):/;

/**
 * Whether this entry is the harness operating itself rather than work.
 *
 * Display-only, like the terminal-chrome filter: nothing here changes the
 * lifecycle projection, the stored events, or what any other surface may read.
 * The ledger stays complete; the canvas stays legible.
 */
export function isHostChatter(entry: LifecycleWorkEntry): boolean {
  const label = text(entry.label);
  return label !== null && HOST_CHATTER_LABEL.test(label);
}

export interface LifecycleWorkStep {
  /** The human sentence, at reading size. */
  line: string;
  /** Small machine detail beside it: state and elapsed time, when real. */
  detail: string;
}

/**
 * One log line for an entry: the bounded label, with the state and elapsed
 * time beside it. An entry that carried no recognised state gets no state
 * copy at all rather than a guessed one, and an unreadable timestamp yields
 * no time phrase.
 */
export function describeLifecycleWorkStep(entry: LifecycleWorkEntry, now: Date): LifecycleWorkStep {
  const line = text(entry.label) ?? 'Recorded work';
  const state = hasKnownState(entry) ? describeLifecycleWorkStatus(entry).line : null;
  const when = elapsed(entry.time, now);
  const duration = describeWorkDuration(entry.duration);
  return { line, detail: [state, duration, when].filter(Boolean).join(' · ') };
}

export interface DescribedEvidencePointer {
  uri: string;
  trust: string;
  freshness: string;
  durable: boolean;
  /** Exactly the DTO's own claim. This projection never upgrades it. */
  supportsCurrentState: boolean;
  /** States the boundary when the pointer cannot support current state. */
  note: string;
}

/** Pointer URIs the lifecycle contract recognises. */
const POINTER_URI_SHAPE = /^[a-z-]+:\/\/.+/;

/**
 * One evidence pointer, projected as a POINTER and never as proof.
 *
 * There is deliberately no `verified` field: the recent-work DTO carries no
 * verification, and evidence existence does not close acceptance (AGENTS.md
 * rule 3). `supportsCurrentState` is copied from the DTO's own claim and is
 * never computed upward from trust or freshness.
 */
export function describeEvidencePointer(pointer: unknown): DescribedEvidencePointer | null {
  if (!pointer || typeof pointer !== 'object' || Array.isArray(pointer)) return null;
  const source = pointer as Partial<LifecycleEvidencePointer>;
  const uri = text(source.uri, MAX_URI);
  if (!uri || !POINTER_URI_SHAPE.test(uri)) return null;
  const trust = text(source.trust, 40) ?? 'unknown';
  const freshness = text(source.freshness, 40) ?? 'unknown';
  const supportsCurrentState = source.maySupportCurrentState === true;
  return {
    uri,
    trust,
    freshness,
    durable: source.durable === true,
    supportsCurrentState,
    note: supportsCurrentState ? '' : 'Does not support the current state.',
  };
}

export interface LifecycleWorkDetail {
  title: string;
  rows: { label: string; value: string }[];
  evidence: DescribedEvidencePointer[];
  evidenceTruncated: boolean;
}

/**
 * The detail projection for one entry.
 *
 * Rows come ONLY from fields the recent-work DTO carries, and an absent field
 * drops its row rather than rendering a placeholder. `sessionId`, `workerId`
 * and the project id are internal bookkeeping — they name nothing a person
 * acts on — so they are deliberately not projected, matching the established
 * inspector-selection precedent.
 */
export function describeLifecycleWorkDetail(
  entry: LifecycleWorkEntry,
  _now: Date,
): LifecycleWorkDetail {
  const title = text(entry.label) ?? 'Recorded work';
  const state = hasKnownState(entry) ? describeLifecycleWorkStatus(entry) : null;
  const outcome = token(entry.outcome);

  const outcomeLine = outcome && Object.hasOwn(LIFECYCLE_OUTCOME_COPY, outcome)
    ? LIFECYCLE_OUTCOME_COPY[outcome].line
    : null;
  const candidates: readonly (readonly [string, string | null])[] = [
    ['Status', state?.line ?? null],
    // Only when it adds something the effective status line did not already say.
    ['Outcome', outcomeLine !== state?.line ? outcomeLine : null],
    ['Duration', describeWorkDuration(entry.duration)],
    ['Task', text(entry.taskId, 80)],
    ['Run', text(entry.runId, 80)],
    ['Recorded', text(entry.time, 40)],
  ];

  const rows: { label: string; value: string }[] = [];
  for (const [label, value] of candidates) {
    if (value !== null) rows.push({ label, value });
  }

  const raw = Array.isArray(entry.evidence) ? entry.evidence : [];
  const described: DescribedEvidencePointer[] = [];
  for (const item of raw) {
    const projected = describeEvidencePointer(item);
    if (projected) described.push(projected);
    if (described.length >= LIFECYCLE_EVIDENCE_MAX) break;
  }

  return {
    title,
    rows,
    evidence: described,
    evidenceTruncated: raw.length > LIFECYCLE_EVIDENCE_MAX,
  };
}

export interface LifecycleWorkRead {
  state: 'ready' | 'unavailable';
  entries: LifecycleWorkEntry[];
  /** The route's own stable reason, or null when the read succeeded. */
  unavailableReason: string | null;
  /** True when more work exists than this window carries. */
  truncated: boolean;
}

/**
 * The route response, read into a state the surface can render truthfully.
 *
 * Fails CLOSED to `unavailable`: a malformed or unreadable body is NOT an
 * empty list. Rendering "no work" for a read that never succeeded would assert
 * something this surface has no right to claim.
 */
export function readLifecycleWork(response: unknown): LifecycleWorkRead {
  const unavailable = (reason: string): LifecycleWorkRead =>
    ({ state: 'unavailable', entries: [], unavailableReason: reason, truncated: false });

  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    return unavailable('unreadable_response');
  }

  const body = response as { state?: unknown; reason?: unknown; entries?: unknown; count?: unknown };

  if (body.state === 'unavailable') {
    return unavailable(text(body.reason, 80) ?? 'unavailable');
  }
  if (body.state !== 'ready') return unavailable('unreadable_response');
  if (!Array.isArray(body.entries)) return unavailable('unreadable_response');

  const all = body.entries;
  // The route is trusted but the network boundary is not typed at runtime. One
  // malformed row would otherwise reach grouping/rendering and can crash on
  // null or fabricate identities through coercion. Reject the whole snapshot:
  // a partial list is not an honest account of recent work.
  for (const item of all) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return unavailable('unreadable_response');
    }
    const candidate = item as Partial<LifecycleWorkEntry>;
    if (typeof candidate.id !== 'string' || !candidate.id.trim()) {
      return unavailable('unreadable_response');
    }
    if (typeof candidate.label !== 'string') {
      return unavailable('unreadable_response');
    }
    if (candidate.time !== null && typeof candidate.time !== 'string') {
      return unavailable('unreadable_response');
    }
    if (candidate.executionId !== undefined && candidate.executionId !== null
      && (typeof candidate.executionId !== 'string' || !/^[A-Za-z0-9_.:-]{1,160}$/.test(candidate.executionId))) {
      return unavailable('unreadable_response');
    }
    for (const binding of [candidate.runId, candidate.taskId, candidate.sessionId]) {
      if (binding !== null && typeof binding !== 'string') {
        return unavailable('unreadable_response');
      }
    }
  }
  const entries = all.slice(0, LIFECYCLE_WORK_MAX_ENTRIES) as LifecycleWorkEntry[];
  const reported = count(body.count);

  return {
    state: 'ready',
    entries,
    unavailableReason: null,
    // Either this window was capped locally, or the service reported more than
    // it carried. Both mean the list on screen is not the whole list.
    truncated: all.length > LIFECYCLE_WORK_MAX_ENTRIES || (reported !== null && reported > entries.length),
  };
}
