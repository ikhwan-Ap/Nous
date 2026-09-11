// The official Tauri API owns invoke/listener registration and cleanup. This
// wrapper binds one epoch and checks replies before they reach the UI.
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { HOST_CONTRACT_VERSION, HOST_OUTPUT_EVENT, HOST_STATUS_EVENT,
  type HostIdentity, type HostResponse } from './host-session';

export type HostOperation = 'start' | 'input' | 'interrupt' | 'resume' | 'resize' | 'close';
export type HostOperationBody = Record<string, never> | { text: string } | { cols: number; rows: number };
export interface HostRuntime {
  present(): boolean;
  invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
  listen(event: string, handler: (payload: unknown) => void): Promise<() => void>;
}
export interface HostBridge {
  readonly epoch: string;
  send(operation: HostOperation, identity: HostIdentity, body?: HostOperationBody, requestId?: string): Promise<HostResponse>;
  onOutput(handler: (payload: unknown) => void): Promise<() => void>;
  onEvent(handler: (payload: unknown) => void): Promise<() => void>;
  terminalReply(identity: HostIdentity, incarnation: string, sequence: number, count: number): Promise<boolean>;
}

const native: HostRuntime = {
  present: isTauri,
  invoke,
  listen: (event, handler) => listen<unknown>(event, (message) => handler(message.payload), {
    target: { kind: 'WebviewWindow', label: 'operator' },
  }),
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const acceptedPhase: Record<HostOperation, string> = {
  start: 'launch_requested', resume: 'resume_requested', input: 'input_written',
  interrupt: 'interrupt_requested', resize: 'resized', close: 'close_requested',
};
const refusals = new Set([
  'invalid_request', 'unsupported_version', 'unauthorized_window', 'stale_host',
  'request_conflict', 'request_capacity', 'unknown_execution', 'identity_mismatch',
  'not_admitted', 'authority_unavailable', 'context_incomplete', 'context_overflow',
  'host_unavailable', 'unsupported_operation', 'not_owned', 'not_running',
  'process_limit', 'invalid_input', 'invalid_size', 'resume_unavailable', 'transport_failed',
]);
export function isHostRefusal(value: unknown): value is string {
  return typeof value === 'string' && refusals.has(value);
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function sameIdentity(value: unknown, identity: HostIdentity): boolean {
  return record(value) && value.projectId === identity.projectId
    && value.sessionId === identity.sessionId && value.executionId === identity.executionId;
}

export async function connectHostBridge(runtime: HostRuntime = native): Promise<HostBridge | null> {
  let epoch: string;
  try {
    if (!runtime.present()) return null;
    const value = await runtime.invoke('host_epoch');
    if (typeof value !== 'string' || !UUID.test(value)) return null;
    epoch = value;
  } catch { return null; }

  async function subscribe(event: string, handler: (payload: unknown) => void) {
    let active = true;
    const unlisten = await runtime.listen(event, (payload) => {
      if (active && record(payload) && payload.hostEpoch === epoch) handler(payload);
    });
    return () => {
      if (!active) return;
      active = false;
      unlisten();
    };
  }

  return {
    epoch,
    async send(operation, identity, body = {}, requestId = crypto.randomUUID()) {
      const boundIdentity = { ...identity };
      const base = { contractVersion: HOST_CONTRACT_VERSION, requestId, hostEpoch: epoch, identity: boundIdentity };
      const failed: HostResponse = { ...base, status: 'rejected', phase: 'none', reason: 'transport_failed' };
      try {
        // Never refresh epoch here: an old pane must not drive a restarted host.
        const reply = await runtime.invoke('host_control', {
          request: { ...base, operation, body },
        });
        if (!record(reply) || reply.contractVersion !== base.contractVersion
          || reply.requestId !== requestId || reply.hostEpoch !== epoch
          || !sameIdentity(reply.identity, boundIdentity)) return failed;
        if (reply.status === 'accepted' && reply.phase === acceptedPhase[operation] && reply.reason === undefined) {
          return { ...base, status: 'accepted', phase: reply.phase };
        }
        if ((reply.status === 'already_active' || reply.status === 'already_closed')
          && reply.phase === 'none' && reply.reason === undefined) {
          return { ...base, status: reply.status, phase: 'none' };
        }
        if (reply.status === 'rejected' && reply.phase === 'none'
          && isHostRefusal(reply.reason)) {
          return { ...base, status: 'rejected', phase: 'none', reason: reply.reason };
        }
        return failed;
      } catch { return failed; }
    },
    async terminalReply(identity, incarnation, sequence, count) {
      if (!UUID.test(incarnation) || !Number.isSafeInteger(sequence) || sequence < 0
        || !Number.isInteger(count) || count < 1 || count > 8) return false;
      try {
        // No arbitrary text: Rust constructs only the fixed protocol reply.
        const reply = await runtime.invoke('host_terminal_reply', { request: {
          contractVersion: 'nous_terminal_reply/v1', hostEpoch: epoch,
          identity: { ...identity }, incarnation, sequence, cursorPositionReplies: count,
        } });
        // `Result<(), Refusal>` puts `Ok(())` on the wire as null/undefined; a
        // refusal rejects. Anything else is a shape this build did not expect.
        return reply === null || reply === undefined;
      } catch { return false; }
    },
    onOutput: (handler) => subscribe(HOST_OUTPUT_EVENT, handler),
    onEvent: (handler) => subscribe(HOST_STATUS_EVENT, handler),
  };
}
