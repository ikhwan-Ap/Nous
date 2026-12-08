/**
 * Claude Code reference binding for the H0 host-control seam.
 *
 * WHAT THIS ADAPTER HONESTLY SUPPORTS
 *
 * The existing Claude Code seam in this repository is two things and no more:
 *   1. startup delivery — a hook command the host invokes at SessionStart, whose
 *      stdout the host injects into the session (`cli/claude-hook-ingest.ts`,
 *      `cli/session-start-orientation.ts`);
 *   2. event ingestion — hook payloads the host pushes out, mapped to bounded
 *      lifecycle envelopes and appended (`claude-code-adapter.ts`).
 *
 * So this adapter's frozen contract sets `start: true` and leaves `stop`,
 * `liveInput`, and `nativeResume` FALSE. The production service advertises none
 * of those controls today because no adapter is bound. The false controls are
 * the truthful shape of the current ownership boundary:
 *   * liveInput — headless stream input and cross-session messaging attach to a
 *     host process/session the caller already knows. Nous neither starts nor
 *     owns that native session, so it has no live-input target it may select.
 *   * nativeResume — Claude Code can resume its own native session identifier,
 *     including one assigned at process creation. Nous does not create the
 *     session and deliberately stores no native handle (see
 *     host-control-executions.ts), so it cannot choose a native resume target.
 *   * stop — Claude Code can stop host-managed/background work, but Nous did not
 *     spawn or register that native run. Mapping a canonical Nous execution to a
 *     process kill would make Nous the owner of cancellation, which AGENTS.md
 *     rule 8 assigns to the host.
 *
 * Agent SDK is not a transport for this seam: it runs the agent loop in its
 * caller's process, which would make Nous the owner of host execution internals.
 * Claude Code Channels are a research-preview candidate for events delivered to
 * a USER-LAUNCHED, already-running session. They cannot cold-start a host and
 * therefore cannot justify binding this adapter or making the live service
 * advertise the adapter's `start: true` contract. Any future channel artifact
 * must remain opt-in and unavailable until a genuine host handshake proves the
 * exact running-session capability.
 *
 * External capability references (research-preview and subject to change):
 * https://code.claude.com/docs/en/channels
 * https://code.claude.com/docs/en/channels-reference
 * https://code.claude.com/docs/en/agent-sdk/overview
 *
 * WHAT NOUS NEVER CHOOSES
 *
 * Start hands over `ClaudeStartIntent`: schema version plus canonical project,
 * session, execution, and task identity. No prompt, transcript, model,
 * provider, worktree, command, executable, cwd, credential, or permission
 * crosses this boundary — the host owns every one of them, and the intent type
 * has no field to carry them. Resolution to already-admitted work happens
 * upstream in `createHostControlService`; this adapter only ever sees a
 * canonical execution that the resolver already proved.
 *
 * WHY NOTHING IS BOUND INTO THE WEB/DEV SERVER
 *
 * `deliverStartIntent` is INJECTED, never constructed here. This adapter says
 * "given a host-owned delivery, I will hand it bounded intent and map the
 * outcome" — it does not claim a transport exists.
 *
 * At present none does. The only Nous→host channel in this repository is
 * SessionStart stdout, which the host consumes for a session THE HOST ITSELF
 * started; it cannot make the host begin new work on request. Binding this
 * adapter into `server.ts` would make `/api/host-control/capabilities` report
 * `connected: true, start: true` while no delivery could occur — the seam
 * would confidently advertise a control it cannot perform. So web/dev stays
 * fail-closed (`connected: false`), which is the truthful state, and the
 * genuine gate in `claude/__tests__/host-control-native.acceptance.test.ts` proves the
 * delivery path that does exist.
 *
 * Read that as a statement about what this repository has built, not about
 * what is possible. The missing piece is a local host that owns the CLI
 * process; once one exists it supplies `deliverStartIntent` and the real
 * controls, and this adapter is already shaped to receive it.
 *
 * Note also that a transport binding could not be configured at that seam even
 * if one existed: the wiring guard forbids any endpoint, port, or credential in
 * the `routeHostControl` call, precisely so Nous cannot start choosing where
 * and how a host runs.
 */
import { createHash } from 'node:crypto';
import {
  compileTaskContext,
  TASK_CONTEXT_COMPILER_CONTRACT,
  TASK_CONTEXT_COMPILER_VERSION,
  TASK_CONTEXT_PURPOSE,
  TASK_CONTEXT_RENDERER_VERSION,
} from '../../context/task-context-compiler.js';
import { MANDATORY_TASK_PROJECTION_CONTRACT } from '../../context/task-context-limits.js';
import type { EventPersistResult } from '../../events/types.js';
import {
  ID_RE,
  LIFECYCLE_CONTRACT_VERSION,
  validateEventEnvelope,
  type CanonicalHostExecution,
  type HostControlEvent,
  type LifecycleEventEnvelope,
} from '../../lifecycle/contracts.js';
import {
  validateHostControlEvent,
  type AdapterControlCapabilities,
  type CanonicalExecutionResolution,
  type HostControlAdapter,
  type HostStartExecution,
} from '../host-control-adapter.js';

/**
 * Frozen honest capability set for THIS adapter, which is handed an injected
 * delivery and owns no process.
 *
 * Corrected 2026-09-09: these three are false because nothing here owns a host
 * process — NOT because Claude Code lacks an API. A local host that spawns the
 * CLI in a pty can stop it (signal), write live input (stdin), and resume it
 * (`--resume <sessionId>`, and the session id is already captured from the
 * SessionStart hook). The ratified product is exactly that host: Nous presents
 * and starts the user's installed Claude Code rather than duplicating its
 * runtime. So flipping one of these to true requires PROCESS OWNERSHIP in a
 * local host adapter, which is ordinary work inside this repository, not an
 * upstream API that must first appear.
 */
export const CLAUDE_HOST_CONTROL_CONTROLS: AdapterControlCapabilities = Object.freeze({
  start: true,
  stop: false,
  liveInput: false,
  nativeResume: false,
});

/**
 * The entire payload Nous is allowed to hand the host at start: canonical
 * identity. The host resolves it against its own admitted work and owns every
 * execution decision that follows.
 */
export type ClaudeStartIntent = {
  projectId: string;
  sessionId: string;
  executionId: string;
  taskId: string;
} & (
  | { schemaVersion: '1' }
  | {
      schemaVersion: '2';
      hostCapsuleDigest: string;
      taskContext: NonNullable<HostStartExecution['taskContext']>;
    }
);

export type ClaudeStartDeliveryResult = { status: 'delivered' | 'duplicate' | 'unavailable' };

export type ClaudeHostControlAdapterOptions = {
  /**
   * Host-owned delivery of a bounded start intent. Nous supplies identity; the
   * transport, process, and every execution parameter belong to the host.
   */
  deliverStartIntent: (intent: ClaudeStartIntent) => Promise<ClaudeStartDeliveryResult>;
};

const COMPILED_TASK_CONTEXT_KEYS = new Set([
  'contractVersion', 'purpose', 'projectId', 'taskId', 'capsuleId',
  'capsuleGeneration', 'dependencyDigest', 'sourceStateDigest', 'compilerVersion',
  'rendererVersion', 'limits', 'records', 'capsuleDigest', 'bytes', 'chars',
  'tokenCeiling', 'consideredCount', 'uniqueCount', 'selectedCount',
  'droppedOptionalCount', 'droppedOptionalPriorities', 'droppedStaleCount',
  'droppedUnavailableCount', 'droppedConflictedCount',
]);

function validId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

/**
 * Builds the bounded start intent, or null when identity is not canonical.
 * Re-checked here rather than trusted from the caller: this module is the last
 * gate before bytes leave for the host.
 */
export function buildClaudeStartIntent(execution: HostStartExecution): ClaudeStartIntent | null {
  // Snapshot canonical identity and the optional projection once. A hostile
  // accessor must fail closed, and the values delivered must be the same values
  // that passed this last outbound validation gate.
  let identity: {
    projectId: string;
    sessionId: string;
    executionId: string;
    taskId: string;
  };
  let projection: HostStartExecution['taskContext'];
  try {
    if (!execution) return null;
    identity = {
      projectId: execution.projectId,
      sessionId: execution.sessionId,
      executionId: execution.executionId,
      taskId: execution.taskId,
    };
    projection = execution.taskContext;
  } catch {
    return null;
  }
  if (!validId(identity.projectId)
    || !validId(identity.sessionId)
    || !validId(identity.executionId)
    || !validId(identity.taskId)) return null;

  if (projection === undefined) {
    return { schemaVersion: '1', ...identity };
  }
  let projectionKeys: PropertyKey[];
  let contractVersion: unknown;
  let watermark: unknown;
  let compiled: unknown;
  let ownsProjectionContract: boolean;
  let ownsWatermark: boolean;
  let ownsCompiled: boolean;
  try {
    if (!projection || typeof projection !== 'object' || Array.isArray(projection)) return null;
    projectionKeys = Reflect.ownKeys(projection);
    ownsProjectionContract = Object.hasOwn(projection, 'contractVersion');
    ownsWatermark = Object.hasOwn(projection, 'watermark');
    ownsCompiled = Object.hasOwn(projection, 'compiled');
    contractVersion = projection.contractVersion;
    watermark = projection.watermark;
    compiled = structuredClone(projection.compiled);
  } catch {
    return null;
  }
  if (projectionKeys.length !== 3
    || !projectionKeys.every((key) => typeof key === 'string')
    || !ownsProjectionContract
    || !ownsWatermark
    || !ownsCompiled
    || contractVersion !== MANDATORY_TASK_PROJECTION_CONTRACT
    || typeof watermark !== 'string'
    || !/^(?:0|[1-9][0-9]{0,38})$/.test(watermark)
    || !compiled || typeof compiled !== 'object' || Array.isArray(compiled)) return null;

  const context = compiled as NonNullable<HostStartExecution['taskContext']>['compiled'];
  const recompiled = compileTaskContext({
    projectId: context.projectId,
    taskId: context.taskId,
    capsuleId: context.capsuleId,
    capsuleGeneration: context.capsuleGeneration,
    dependencyDigest: context.dependencyDigest,
    sourceStateDigest: context.sourceStateDigest,
    records: context.records,
    limits: context.limits,
  });
  let contextKeys: PropertyKey[];
  // The host-attested identity is snapshotted ONCE, behind the same guard as
  // the projection read. Two reasons, both about this being the last gate
  // before bytes leave for the host:
  //   * a throwing accessor (or Proxy trap) on `taskContextIdentity` or on one
  //     of its fields must fail closed as `rejected`, not escape as an
  //     exception carrying host/plan detail out through the control seam;
  //   * a field re-read after validation could differ from the one validated,
  //     so the digest checked below and the digest delivered are one value.
  let hostIdentity: NonNullable<HostStartExecution['taskContextIdentity']> | null;
  try {
    contextKeys = Reflect.ownKeys(context);
    const attested = execution.taskContextIdentity;
    hostIdentity = attested
      ? {
        capsuleId: attested.capsuleId,
        capsuleDigest: attested.capsuleDigest,
        capsuleGeneration: attested.capsuleGeneration,
        dependencyDigest: attested.dependencyDigest,
      }
      : null;
  } catch {
    return null;
  }
  if (contextKeys.length !== COMPILED_TASK_CONTEXT_KEYS.size
    || !contextKeys.every((key) => typeof key === 'string' && COMPILED_TASK_CONTEXT_KEYS.has(key))
    || !recompiled.ok || !hostIdentity
    || typeof hostIdentity.capsuleDigest !== 'string'
    || !/^[a-f0-9]{64}$/.test(hostIdentity.capsuleDigest)
    || context.contractVersion !== TASK_CONTEXT_COMPILER_CONTRACT
    || context.purpose !== TASK_CONTEXT_PURPOSE
    || context.compilerVersion !== TASK_CONTEXT_COMPILER_VERSION
    || context.rendererVersion !== TASK_CONTEXT_RENDERER_VERSION
    || context.projectId !== identity.projectId
    || context.taskId !== identity.taskId
    || context.capsuleId !== hostIdentity.capsuleId
    || context.capsuleGeneration !== hostIdentity.capsuleGeneration
    || context.dependencyDigest !== hostIdentity.dependencyDigest
    || recompiled.value.capsuleDigest !== context.capsuleDigest
    || recompiled.value.bytes !== context.bytes
    || recompiled.value.chars !== context.chars
    || recompiled.value.tokenCeiling !== context.tokenCeiling
    || !Number.isSafeInteger(context.consideredCount)
    || !Number.isSafeInteger(context.uniqueCount)
    || !Number.isSafeInteger(context.droppedOptionalCount)
    || context.selectedCount !== context.records.length
    || context.uniqueCount < context.selectedCount
    || context.consideredCount < context.uniqueCount
    || context.droppedOptionalCount !== context.uniqueCount - context.selectedCount
    || context.droppedStaleCount !== recompiled.value.droppedStaleCount
    || context.droppedUnavailableCount !== recompiled.value.droppedUnavailableCount
    || context.droppedConflictedCount !== recompiled.value.droppedConflictedCount
    || !Array.isArray(context.droppedOptionalPriorities)
    || context.droppedOptionalPriorities.length !== recompiled.value.droppedOptionalPriorities.length
    || !context.droppedOptionalPriorities.every(
      (priority, index) => priority === recompiled.value.droppedOptionalPriorities[index],
    )) return null;

  const safeProjection = {
    contractVersion: MANDATORY_TASK_PROJECTION_CONTRACT,
    watermark,
    compiled: {
      ...recompiled.value,
      consideredCount: context.consideredCount,
      uniqueCount: context.uniqueCount,
      droppedOptionalCount: context.droppedOptionalCount,
    },
  };
  return {
    schemaVersion: '2',
    ...identity,
    hostCapsuleDigest: hostIdentity.capsuleDigest,
    taskContext: safeProjection,
  };
}

export function createClaudeHostControlAdapter(
  options: ClaudeHostControlAdapterOptions,
): HostControlAdapter {
  return {
    capabilities: { ...CLAUDE_HOST_CONTROL_CONTROLS },

    async start(execution) {
      // Already-running or finished work is reported, never redelivered: a
      // second delivery would be a second host run for one admitted execution.
      if (execution?.state === 'running') return { status: 'already_active' };
      if (execution?.state === 'terminal') return { status: 'already_terminal' };

      const intent = buildClaudeStartIntent(execution);
      if (!intent) return { status: 'rejected' };
      try {
        const delivered = await options.deliverStartIntent(intent);
        if (delivered?.status === 'delivered') return { status: 'started' };
        // The host already holds this intent; the execution is live on its side.
        if (delivered?.status === 'duplicate') return { status: 'already_active' };
        return { status: 'rejected' };
      } catch {
        // Host transport detail (addresses, ports, stack) never reaches a
        // control response.
        return { status: 'rejected' };
      }
    },

    // Unsupported by the real seam. These stay rejected rather than simulated;
    // `createHostControlService` gates them on capabilities before ever calling.
    async stop() {
      return { status: 'rejected' };
    },
    async sendLiveInput() {
      return { status: 'rejected' };
    },
    async resume() {
      return { status: 'rejected' };
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Bounded event ingestion                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Bounded lifecycle type per host-control event. An explicit table, not a
 * template: a new host event type must be added deliberately rather than
 * flowing through as an unreviewed `host:execution:<whatever>`.
 */
const EVENT_TYPES: Record<HostControlEvent['type'], string> = {
  acknowledged: 'host:execution:acknowledged',
  heartbeat: 'host:execution:heartbeat',
  progress: 'host:execution:progress',
  result: 'host:execution:result',
  cancelled: 'host:execution:cancelled',
  failed: 'host:execution:failed',
};

/**
 * Per-type field allowlist. The validated event's `data` is NEVER spread: only
 * these keys are copied, so a host that adds a field cannot widen what Nous
 * persists without a change here.
 */
const EVENT_FIELDS: Record<HostControlEvent['type'], readonly string[]> = {
  acknowledged: ['status'],
  heartbeat: ['sequence'],
  progress: ['completedSteps', 'totalSteps', 'phase'],
  result: ['outcome'],
  cancelled: ['reason'],
  failed: ['code'],
};

export type HostControlLifecycleMapResult =
  | { status: 'mapped'; envelope: LifecycleEventEnvelope }
  | { status: 'failed'; reason: 'invalid_event' };

function digest(parts: string[]): string {
  return createHash('sha256').update(parts.join('\0')).digest('hex');
}

function boundedPayload(event: HostControlEvent): Record<string, unknown> {
  const data = (event.data ?? {}) as Record<string, unknown>;
  const payload: Record<string, unknown> = {};
  for (const field of EVENT_FIELDS[event.type]) {
    if (data[field] !== undefined) payload[field] = data[field];
  }
  return payload;
}

/**
 * Maps a VALIDATED host-control event to a bounded lifecycle envelope.
 *
 * `taskId` comes from the resolved canonical execution, never from the event:
 * the host reports what happened, Nous decides what work it happened to.
 */
export function mapHostControlEventToLifecycle(
  event: unknown,
  context: { taskId: string; receivedAt?: string },
): HostControlLifecycleMapResult {
  const validation = validateHostControlEvent(event);
  if (!validation.ok) return { status: 'failed', reason: 'invalid_event' };
  const validated = validation.event;
  if (!validId(context?.taskId)) return { status: 'failed', reason: 'invalid_event' };

  const payload = boundedPayload(validated);
  // Identity is the observed event, not its arrival: a redelivery of the same
  // host observation dedupes, while changed content is a new event.
  const identity = digest([
    validated.executionId,
    validated.type,
    validated.occurredAt,
    JSON.stringify(payload),
  ]);
  const envelope: LifecycleEventEnvelope = {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    idempotencyKey: digest(['claude-host-control', validated.projectId, identity]),
    projectId: validated.projectId,
    sessionId: validated.sessionId,
    taskId: context.taskId,
    runId: null,
    hostEventId: identity,
    eventClass: 'RAW_EVENT',
    source: 'claude-code-hook',
    type: EVENT_TYPES[validated.type],
    subject: { type: 'host_execution', id: validated.executionId },
    generation: 0,
    trustLevel: 'high',
    causationId: null,
    correlationId: validated.executionId,
    occurredAt: validated.occurredAt,
    receivedAt: context.receivedAt ?? new Date().toISOString(),
    payload,
  };

  // The lifecycle contract is the final authority on what may be persisted.
  return validateEventEnvelope(envelope).ok
    ? { status: 'mapped', envelope }
    : { status: 'failed', reason: 'invalid_event' };
}

export type ClaudeHostControlIngestResult =
  | { ok: true; status: 'success' | 'deduped'; eventId: string }
  | {
      ok: false;
      reason:
        | 'invalid_event'
        | 'event_too_large'
        | 'forbidden_event_payload'
        | 'unknown_execution'
        | 'project_mismatch'
        | 'session_mismatch'
        | 'append_failed';
    };

export type ClaudeHostControlEventIngestOptions = {
  resolveCanonicalExecution: (
    projectId: string,
    executionId: string,
  ) => Promise<CanonicalExecutionResolution>;
  append: (event: LifecycleEventEnvelope) => Promise<EventPersistResult>;
  now?: () => string;
};

/**
 * Validate → resolve canonical identity → map → bounded append.
 *
 * No raw host output reaches the ledger: only the typed, allowlisted fields of
 * an event that already passed `validateHostControlEvent` (which rejects raw
 * payload keys, bare secrets, and oversized bodies).
 */
export function createClaudeHostControlEventIngest(
  options: ClaudeHostControlEventIngestOptions,
): (event: unknown) => Promise<ClaudeHostControlIngestResult> {
  return async (event) => {
    const validation = validateHostControlEvent(event);
    if (!validation.ok) return { ok: false, reason: validation.reason };
    const validated = validation.event;

    let resolution: CanonicalExecutionResolution;
    try {
      resolution = await options.resolveCanonicalExecution(validated.projectId, validated.executionId);
    } catch {
      return { ok: false, reason: 'unknown_execution' };
    }
    if (!resolution || resolution.found === false) {
      return {
        ok: false,
        reason: resolution?.reason === 'cross_project' ? 'project_mismatch' : 'unknown_execution',
      };
    }

    const execution = resolution.execution;
    if (execution.projectId !== validated.projectId) return { ok: false, reason: 'project_mismatch' };
    // The resolver stamps the server-owned session. An event naming a different
    // one is refused rather than silently rebound to the server's scope.
    if (execution.sessionId !== validated.sessionId) return { ok: false, reason: 'session_mismatch' };

    const mapped = mapHostControlEventToLifecycle(validated, {
      taskId: execution.taskId,
      receivedAt: options.now?.() ?? new Date().toISOString(),
    });
    if (mapped.status !== 'mapped') return { ok: false, reason: 'invalid_event' };

    const appended = await options.append(mapped.envelope).catch(() => null);
    // Persistence detail (connection strings, hosts, driver errors) is collapsed
    // into one bounded reason before it can reach a control response.
    if (!appended?.ok) return { ok: false, reason: 'append_failed' };
    return { ok: true, status: appended.status, eventId: appended.eventId };
  };
}
