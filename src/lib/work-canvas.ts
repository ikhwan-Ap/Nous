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
 * Progress as a phrase, never a percentage (v14 decision 7).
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

export interface ActivityStep {
  /** The human sentence, at reading size. */
  line: string;
  /** Small machine detail beside it: tool and elapsed time, when both are real. */
  detail: string;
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
 */
export function describeActivityStep(event: ActivityEvent, now: Date): ActivityStep {
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  const message = text(payload.message);
  const line = message ?? EVENT_COPY[event.eventType] ?? 'Recorded an update';
  const tool = text(payload.toolName, 40);
  const when = elapsed(event.createdAt, now);

  return {
    line,
    detail: [tool, when].filter(Boolean).join(' · '),
  };
}

/**
 * The composer stays quietly disabled: creating, continuing and cancelling a
 * run all require the trusted host seam, which is not wired. The shape
 * deliberately carries no submit/cancel affordance for a caller to reach for.
 */
export function describeComposer(): { enabled: false; hint: string } {
  return { enabled: false, hint: HOST_NOT_CONNECTED };
}
