import {
  ID_RE,
  findForbiddenPayloadKey,
  type CanonicalHostExecution,
  type HostControlCapabilities,
  type HostControlEvent,
} from '../lifecycle/contracts.js';
import { containsBareSecret } from '../security/redaction.js';
import type {
  MandatoryTaskProjection,
  MandatoryTaskProjectionResult,
} from '../context/mandatory-task-projection.js';

const EVENT_MAX_BYTES = 10 * 1024;
const TERMINAL_STATES = new Set<CanonicalHostExecution['state']>(['terminal']);

/**
 * Strict RFC3339 instant for `occurredAt`.
 *
 * This value is persisted to a `timestamptz` and hashed into the event's
 * idempotency key, so it must denote exactly one instant and have exactly one
 * spelling per instant. `Date.parse` is too lenient on all three counts:
 *
 *   * it accepts wall-clock strings with no offset, whose instant depends on
 *     the reader's zone — not an instant at all;
 *   * it ROLLS OVER impossible dates, turning `2026-02-30` into March 2 and
 *     persisting a time the host never reported;
 *   * it truncates sub-millisecond digits, so `…56.123456789Z` and `…56.123Z`
 *     are one instant but two distinct strings — and the digest is taken over
 *     the string, which would give one observation two identities.
 *
 * So the grammar is pinned first, then every component is range-checked, then
 * the calendar date is verified by round-trip rather than trusted to parse.
 * `-00:00` is refused because RFC3339 defines it as "offset unknown", which is
 * precisely the ambiguity this check exists to exclude.
 */
const RFC3339_INSTANT_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(?:Z|([+-])(\d{2}):(\d{2}))$/;

function isRfc3339Instant(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = RFC3339_INSTANT_RE.exec(value);
  if (!match) return false;

  const [, y, mo, d, h, mi, s, , offSign, offH, offMi] = match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s);

  // Leap seconds are not representable in the ledger's instant, so 60 is out.
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;

  if (offSign !== undefined) {
    const offsetHour = Number(offH);
    const offsetMinute = Number(offMi);
    if (offsetHour > 23 || offsetMinute > 59) return false;
    // RFC3339: "-00:00" means the offset is UNKNOWN. An unknown offset cannot
    // be a canonical instant, so it is refused rather than treated as UTC the
    // way Date.parse does. "+00:00" is a genuine UTC assertion and stays valid.
    if (offSign === '-' && offsetHour === 0 && offsetMinute === 0) return false;
  }

  // Calendar validity by round-trip: Date normalizes an impossible day instead
  // of rejecting it, so the only safe check is that the components survive
  // unchanged. This is what catches 2026-02-30 and non-leap 2026-02-29.
  const utc = new Date(Date.UTC(year, month - 1, day));
  return utc.getUTCFullYear() === year
    && utc.getUTCMonth() === month - 1
    && utc.getUTCDate() === day;
}

/** Top-level forbidden keys (raw output sinks) that must not appear outside data. */
const FORBIDDEN_TOP_LEVEL_KEYS = new Set(['transcript', 'stdout', 'stderr', 'transcripts']);

/**
 * Allowed top-level keys on a HostControlEvent. Any other key fails closed.
 */
const ALLOWED_TOP_LEVEL_KEYS = new Set(['projectId', 'sessionId', 'executionId', 'type', 'occurredAt', 'data']);

export type AdapterControlCapabilities = HostControlCapabilities['controls'];

export type HostStartExecution = CanonicalHostExecution & {
  taskContext?: MandatoryTaskProjection;
};

export type HostControlAdapter = {
  capabilities: AdapterControlCapabilities;
  start: (execution: HostStartExecution) => Promise<{ status: 'started' | 'already_active' | 'already_terminal' | 'rejected' }>;
  stop: (execution: CanonicalHostExecution) => Promise<{ status: 'stopped' | 'already_stopping' | 'already_terminal' | 'rejected' }>;
  sendLiveInput: (execution: CanonicalHostExecution, input: string) => Promise<{ status: 'accepted' | 'rejected' }>;
  resume: (execution: CanonicalHostExecution) => Promise<{ status: 'resumed' | 'already_active' | 'already_terminal' | 'rejected' }>;
};

export type HostControlService = {
  capabilities: () => HostControlCapabilities;
  start: (identity: HostControlIdentity) => Promise<StartResult>;
  stop: (identity: HostControlIdentity) => Promise<StopResult>;
  sendLiveInput: (input: HostLiveInput) => Promise<LiveInputResult>;
  resume: (identity: HostControlIdentity) => Promise<ResumeResult>;
  ingestEvent: (event: unknown) => HostEventIngestResult;
};

export type HostControlIdentity = {
  projectId: string;
  sessionId: string;
  executionId: string;
};

export type HostLiveInput = HostControlIdentity & { input: string };

type RejectionReason = 'invalid_identity' | 'unknown_execution' | 'project_mismatch' | 'session_mismatch' | 'execution_not_admitted';
type Resolution =
  | { ok: true; execution: CanonicalHostExecution }
  | { ok: false; result: { status: 'rejected'; reason: RejectionReason } };
type RejectedResolution = Extract<Resolution, { ok: false }>['result'];
type KnownResolution = Extract<Resolution, { ok: true }>;

function rejected(reason: RejectionReason): RejectedResolution {
  return { status: 'rejected', reason };
}

export type StartResult =
  | { status: 'started' | 'already_active' | 'already_terminal'; executionId: string }
  | { status: 'unavailable'; reason: 'host_unavailable' | 'start_unsupported' }
  | RejectedResolution;

export type StopResult =
  | { status: 'stopped' | 'already_stopping' | 'already_terminal'; executionId: string }
  | { status: 'unknown_execution' }
  | { status: 'unavailable'; reason: 'host_unavailable' | 'stop_unsupported' }
  | { status: 'rejected'; reason: 'invalid_identity' | 'project_mismatch' | 'session_mismatch' | 'execution_not_admitted' };

export type LiveInputResult =
  | { status: 'accepted'; executionId: string }
  | { status: 'unsupported'; reason: 'live_input_unsupported' }
  | { status: 'unavailable'; reason: 'host_unavailable' }
  | RejectedResolution;

export type ResumeResult =
  | { status: 'resumed' | 'already_active' | 'already_terminal'; executionId: string }
  | { status: 'unsupported'; reason: 'native_resume_unsupported' }
  | { status: 'unavailable'; reason: 'host_unavailable' }
  | RejectedResolution;

export type HostEventIngestResult =
  | { ok: true; event: HostControlEvent }
  | { ok: false; reason: 'invalid_event' | 'event_too_large' | 'forbidden_event_payload' };

export type CanonicalExecutionResolution =
  | { found: true; execution: CanonicalHostExecution }
  | { found: false; reason: 'unknown_execution' | 'cross_project' };

export type HostControlServiceOptions = {
  adapter?: HostControlAdapter;
  // The integration boundary accepts canonical Nous identity only. Native host
  // handles cannot be passed in or recovered through this resolver.
  resolveCanonicalExecution: (
    projectId: string,
    executionId: string,
  ) => Promise<CanonicalExecutionResolution>;
  composeTaskContext?: (
    execution: CanonicalHostExecution,
  ) => Promise<MandatoryTaskProjectionResult>;
};

export const UNAVAILABLE_HOST_CONTROL_CAPABILITIES: HostControlCapabilities = {
  connected: false,
  controls: { start: false, stop: false, liveInput: false, nativeResume: false },
  reason: 'host_unavailable',
};

export function validateHostControlEvent(event: unknown): HostEventIngestResult {
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    return { ok: false, reason: 'invalid_event' };
  }
  const candidate = event as Record<string, unknown>;
  // Reject forbidden top-level keys (raw output sinks) outside data.
  for (const key of FORBIDDEN_TOP_LEVEL_KEYS) {
    if (key in candidate) return { ok: false, reason: 'forbidden_event_payload' };
  }
  // Reject unknown top-level keys; only the bounded allowed set is permitted.
  for (const key of Object.keys(candidate)) {
    if (!ALLOWED_TOP_LEVEL_KEYS.has(key)) return { ok: false, reason: 'invalid_event' };
  }
  if (candidate.data && typeof candidate.data === 'object' && !Array.isArray(candidate.data)
    && findForbiddenPayloadKey(candidate.data)) {
    return { ok: false, reason: 'forbidden_event_payload' };
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(event);
  } catch {
    return { ok: false, reason: 'invalid_event' };
  }
  // Size is the cheap first gate: the secret scan runs regexes over the whole
  // serialized body, so a body past the cap is refused on size before that scan
  // can run against it. A body under the cap is still scanned in full.
  if (Buffer.byteLength(serialized, 'utf8') > EVENT_MAX_BYTES) {
    return { ok: false, reason: 'event_too_large' };
  }
  if (containsBareSecret(serialized)) {
    return { ok: false, reason: 'forbidden_event_payload' };
  }
  if (!validEvent(event)) return { ok: false, reason: 'invalid_event' };
  return { ok: true, event };
}

function unavailableCapabilities(): HostControlCapabilities {
  return {
    connected: UNAVAILABLE_HOST_CONTROL_CAPABILITIES.connected,
    controls: { ...UNAVAILABLE_HOST_CONTROL_CAPABILITIES.controls },
    reason: UNAVAILABLE_HOST_CONTROL_CAPABILITIES.reason,
  };
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

function isCanonicalExecution(value: unknown): value is CanonicalHostExecution {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const execution = value as Record<string, unknown>;
  return validId(execution.projectId)
    && validId(execution.sessionId)
    && validId(execution.executionId)
    && validId(execution.taskId)
    && (execution.state === 'admitted' || execution.state === 'running' || execution.state === 'terminal');
}

async function resolve(
  identity: HostControlIdentity,
  resolveCanonicalExecution: HostControlServiceOptions['resolveCanonicalExecution'],
): Promise<Resolution> {
  if (!validId(identity?.projectId) || !validId(identity?.sessionId) || !validId(identity?.executionId)) {
    return { ok: false, result: { status: 'rejected', reason: 'invalid_identity' } };
  }
  let resolution: CanonicalExecutionResolution;
  try {
    resolution = await resolveCanonicalExecution(identity.projectId, identity.executionId);
  } catch {
    return { ok: false, result: rejected('unknown_execution') };
  }
  if (!resolution || resolution.found === false) {
    return {
      ok: false,
      result: rejected(resolution?.reason === 'cross_project' ? 'project_mismatch' : 'unknown_execution'),
    };
  }
  if (!isCanonicalExecution(resolution.execution)) {
    return { ok: false, result: rejected('unknown_execution') };
  }
  const execution = resolution.execution;
  if (execution.projectId !== identity.projectId || execution.executionId !== identity.executionId) {
    return { ok: false, result: { status: 'rejected', reason: 'project_mismatch' } };
  }
  if (execution.sessionId !== identity.sessionId) {
    return { ok: false, result: { status: 'rejected', reason: 'session_mismatch' } };
  }
  if (execution.state !== 'admitted' && execution.state !== 'running' && !TERMINAL_STATES.has(execution.state)) {
    return { ok: false, result: { status: 'rejected', reason: 'execution_not_admitted' } };
  }
  return { ok: true, execution };
}

function validEvent(event: unknown): event is HostControlEvent {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return false;
  const value = event as Record<string, unknown>;
  const occurredAt = value.occurredAt;
  // Strict RFC3339 instant, not Date.parse's loose acceptance.
  if (!isRfc3339Instant(occurredAt)) return false;
  if (!validId(value.projectId) || !validId(value.sessionId) || !validId(value.executionId)
    || !value.data || typeof value.data !== 'object' || Array.isArray(value.data)) return false;
  switch (value.type) {
    case 'acknowledged':
      return (value.data as Record<string, unknown>).status === 'accepted'
        || (value.data as Record<string, unknown>).status === 'duplicate';
    case 'heartbeat': {
      const sequence = (value.data as Record<string, unknown>).sequence;
      return sequence === undefined || (Number.isSafeInteger(sequence) && Number(sequence) >= 0);
    }
    case 'progress': {
      const data = value.data as Record<string, unknown>;
      return Number.isSafeInteger(data.completedSteps)
        && Number(data.completedSteps) >= 0
        && (data.totalSteps === undefined || (Number.isSafeInteger(data.totalSteps) && Number(data.totalSteps) >= Number(data.completedSteps)))
        && (data.phase === undefined || ['starting', 'running', 'waiting'].includes(String(data.phase)));
    }
    case 'result':
      return ['succeeded', 'failed', 'blocked', 'cancelled'].includes(String((value.data as Record<string, unknown>).outcome));
    case 'cancelled':
      return (value.data as Record<string, unknown>).reason === undefined
        || ['requested', 'host', 'timeout'].includes(String((value.data as Record<string, unknown>).reason));
    case 'failed': {
      const code = (value.data as Record<string, unknown>).code;
      return typeof code === 'string' && ID_RE.test(code);
    }
    default:
      return false;
  }
}

export function createHostControlService(options: HostControlServiceOptions): HostControlService {
  const adapter = options.adapter;
  const capabilities = (): HostControlCapabilities => adapter
    ? { connected: true, controls: { ...adapter.capabilities }, reason: null }
    : unavailableCapabilities();

  return {
    capabilities,
    async start(identity) {
      if (!adapter) return { status: 'unavailable', reason: 'host_unavailable' };
      if (!adapter.capabilities.start) return { status: 'unavailable', reason: 'start_unsupported' };
      const resolved = await resolve(identity, options.resolveCanonicalExecution);
      if (!resolved.ok) return (resolved as Extract<Resolution, { ok: false }>).result;
      const execution = (resolved as KnownResolution).execution;
      let startExecution: HostStartExecution = execution;
      if (options.composeTaskContext) {
        let taskContext: MandatoryTaskProjectionResult;
        try {
          taskContext = await options.composeTaskContext(execution);
        } catch {
          return rejected('execution_not_admitted');
        }
        if (taskContext === false) {
          return rejected('execution_not_admitted');
        }
        if (taskContext !== null) {
          startExecution = { ...execution, taskContext };
        }
      }
      const result = await adapter.start(startExecution);
      return result.status === 'rejected'
        ? rejected('execution_not_admitted')
        : { status: result.status, executionId: execution.executionId };
    },
    async stop(identity) {
      if (!adapter) return { status: 'unavailable', reason: 'host_unavailable' };
      if (!adapter.capabilities.stop) return { status: 'unavailable', reason: 'stop_unsupported' };
      const resolved = await resolve(identity, options.resolveCanonicalExecution);
      if (!resolved.ok) {
        const reason = (resolved as Extract<Resolution, { ok: false }>).result.reason;
        switch (reason) {
          case 'unknown_execution':
            return { status: 'unknown_execution' };
          case 'invalid_identity':
          case 'project_mismatch':
          case 'session_mismatch':
          case 'execution_not_admitted':
            return { status: 'rejected', reason };
        }
      }
      const result = await adapter.stop((resolved as KnownResolution).execution);
      return result.status === 'rejected'
        ? { status: 'rejected', reason: 'execution_not_admitted' }
        : { status: result.status, executionId: resolved.execution.executionId };
    },
    async sendLiveInput(input) {
      if (!adapter) return { status: 'unavailable', reason: 'host_unavailable' };
      if (!adapter.capabilities.liveInput) return { status: 'unsupported', reason: 'live_input_unsupported' };
      if (typeof input?.input !== 'string' || Buffer.byteLength(input.input, 'utf8') > 4096) {
        return { status: 'rejected', reason: 'invalid_identity' };
      }
      const resolved = await resolve(input, options.resolveCanonicalExecution);
      if (!resolved.ok) return (resolved as Extract<Resolution, { ok: false }>).result;
      const execution = (resolved as KnownResolution).execution;
      const result = await adapter.sendLiveInput(execution, input.input);
      return result.status === 'accepted'
        ? { status: 'accepted', executionId: execution.executionId }
        : rejected('execution_not_admitted');
    },
    async resume(identity) {
      if (!adapter) return { status: 'unavailable', reason: 'host_unavailable' };
      if (!adapter.capabilities.nativeResume) return { status: 'unsupported', reason: 'native_resume_unsupported' };
      const resolved = await resolve(identity, options.resolveCanonicalExecution);
      if (!resolved.ok) return (resolved as Extract<Resolution, { ok: false }>).result;
      const execution = (resolved as KnownResolution).execution;
      const result = await adapter.resume(execution);
      return result.status === 'rejected'
        ? rejected('execution_not_admitted')
        : { status: result.status, executionId: execution.executionId };
    },
    ingestEvent(event) {
      return validateHostControlEvent(event);
    },
  };
}
