/**
 * Live ACP desk state.
 *
 * The window holds the turn the operator is watching. Durable Nous rows are a
 * separate list: labels, status, and evidence pointers. They are not a second
 * copy of the message text.
 */

import type { AcpConfigOption } from './acp-types';

export type AgentRole = 'user' | 'agent' | 'thought';
export type AgentRunStatus = 'idle' | 'running' | 'waiting' | 'done' | 'interrupted' | 'history';

/** Shown on a historical row. Resume-after-restart is a later settings slice. */
export const HISTORY_RESUME_NOTE = 'History — resume after restart arrives with Settings (WP-17)';

export interface AgentMessage {
  role: AgentRole;
  text: string;
}

export interface AgentTool {
  id: string;
  name: string;
  title: string;
  status: string;
  target: string;
  diff?: string;
  sha?: string;
}

export interface AgentPermission {
  title: string;
  decision: string;
}

export interface AgentPlanStep {
  title: string;
  status: string;
}

export interface AgentFile {
  path: string;
  status: string;
}

export interface AgentThread {
  executionId: string;
  title: string;
  status: AgentRunStatus;
  harness: string;
  messages: AgentMessage[];
  tools: AgentTool[];
  plan: AgentPlanStep[];
  files: AgentFile[];
  permissions: AgentPermission[];
  step: string;
  usage?: string;
  model?: string;
  headSha?: string;
  baseSha?: string;
  thinkingActive?: boolean;
  thinkingMs?: number;
  configOptions?: readonly AcpConfigOption[];
  /** Recent-work row that is not in the live runtime. */
  historical?: boolean;
  recordedStatus?: string;
  recordedOutcome?: string;
  recordedTime?: string | null;
}

export interface RecordedActivity {
  id: string;
  label: string;
  status?: string;
  outcome?: string;
  time: string | null;
  executionId: string | null;
}

/**
 * Fields `/api/lifecycle/recent-work` actually returns. Historical threads are
 * built from these only.
 */
export interface RecentWorkEntry extends RecordedActivity {
  operation?: string;
  duration?: number;
  runId?: string | null;
  taskId?: string | null;
  sessionId?: string | null;
  workerId?: string;
}

const TEXT_LIMIT = 8_000;
const MESSAGE_LIMIT = 48;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function statusOf(value: unknown, fallback: AgentRunStatus): AgentRunStatus {
  if (
    value === 'running'
    || value === 'waiting'
    || value === 'done'
    || value === 'interrupted'
    || value === 'idle'
    || value === 'history'
  ) {
    return value;
  }
  return fallback;
}

const HOST_CHATTER_LABEL = /^(?:tool|host):/;
const RAW_EXECUTION_ID = /^desktop\.exec\./;

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function optionalSha(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 64) : undefined;
}

function parseConfigOptions(value: unknown): AcpConfigOption[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 16).flatMap((item) => {
    if (!record(item) || typeof item.id !== 'string' || typeof item.label !== 'string') return [];
    const options = Array.isArray(item.options)
      ? item.options.slice(0, 64).flatMap((choice) => {
          if (!record(choice) || typeof choice.id !== 'string' || typeof choice.label !== 'string') return [];
          return [{
            id: choice.id.slice(0, 80),
            label: choice.label.slice(0, 80),
            description: typeof choice.description === 'string' ? choice.description.slice(0, 160) : undefined,
          }];
        })
      : [];
    return [{
      id: item.id.slice(0, 80),
      label: item.label.slice(0, 80),
      category: text(item.category, 40),
      type: text(item.type, 40),
      currentValue: typeof item.currentValue === 'string' ? item.currentValue.slice(0, 120) : undefined,
      options,
    }];
  });
}

function isSafeRelativePath(path: string): boolean {
  return path.length > 0 && !path.startsWith('/') && !path.includes('..');
}

function parseFiles(value: unknown): AgentFile[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((file) => {
    if (!record(file) || typeof file.path !== 'string' || !isSafeRelativePath(file.path)) return [];
    return [{ path: file.path.slice(0, 240), status: text(file.status, 20) }];
  });
}

function humanHistoryTitle(label: string, executionId: string): string {
  const title = label.trim().slice(0, 80);
  if (!title || title === executionId || RAW_EXECUTION_ID.test(title)) return 'Recorded work';
  return title;
}

function appendMessage(messages: AgentMessage[], role: AgentRole, chunk: string): AgentMessage[] {
  if (!chunk) return messages;
  const next = messages.slice();
  const last = next[next.length - 1];
  if (last && last.role === role && last.text.length < TEXT_LIMIT) {
    next[next.length - 1] = { role, text: (last.text + chunk).slice(0, TEXT_LIMIT) };
  } else {
    next.push({ role, text: chunk.slice(0, TEXT_LIMIT) });
  }
  return next.length > MESSAGE_LIMIT ? next.slice(next.length - MESSAGE_LIMIT) : next;
}

/** Apply one `nous://acp` payload. Unknown payloads leave the list unchanged. */
export function applyAcpUpdate(threads: readonly AgentThread[], payload: unknown): AgentThread[] {
  if (!record(payload) || typeof payload.executionId !== 'string') return [...threads];
  const executionId = payload.executionId;
  const index = threads.findIndex((thread) => thread.executionId === executionId);
  const current: AgentThread = index >= 0
    ? threads[index]
    : {
        executionId,
        title: 'New thread',
        status: 'idle',
        harness: '',
        messages: [],
        tools: [],
        plan: [],
        files: [],
        permissions: [],
        step: '',
      };
  const nextStatus = statusOf(payload.status, current.status);
  const leftRunning = current.status === 'running' && nextStatus !== 'running';
  let next: AgentThread = {
    ...current,
    status: nextStatus,
    step: leftRunning || nextStatus === 'done' || nextStatus === 'interrupted' ? '' : current.step,
  };
  if (payload.kind === 'message') {
    const role: AgentRole = payload.role === 'user' || payload.role === 'thought' ? payload.role : 'agent';
    next = { ...next, messages: appendMessage(next.messages, role, text(payload.text, TEXT_LIMIT)) };
    if (role === 'thought') next = { ...next, thinkingActive: true };
    else if (role === 'agent') next = { ...next, thinkingActive: false };
    if (role === 'user' && next.title === 'New thread') {
      const title = text(payload.text, 48).trim();
      if (title) next = { ...next, title };
    }
  } else if (payload.kind === 'tool') {
    const id = text(payload.toolId, 80) || 'tool';
    const tools = next.tools.slice();
    const toolIndex = tools.findIndex((item) => item.id === id);
    const previous = toolIndex >= 0 ? tools[toolIndex] : undefined;
    const tool: AgentTool = {
      id,
      name: text(payload.toolName, 40) || previous?.name || 'tool',
      title: text(payload.title, 80) || previous?.title || text(payload.toolName, 40) || 'tool',
      status: text(payload.status, 20) || previous?.status || 'running',
      target: text(payload.target, 120) || previous?.target || '',
      diff: text(payload.diff, 4_000) || previous?.diff,
      sha: text(payload.sha, 40) || previous?.sha,
    };
    if (toolIndex >= 0) tools[toolIndex] = tool;
    else tools.push(tool);
    let files = next.files;
    if (typeof payload.path === 'string' && isSafeRelativePath(payload.path)) {
      const fileStatus = payload.opened === true ? 'opened' : tool.status;
      const fileIndex = files.findIndex((file) => file.path === payload.path);
      if (fileIndex >= 0) {
        if (files[fileIndex]?.status !== 'opened') {
          files = files.map((file, index) => index === fileIndex ? { ...file, status: fileStatus } : file);
        }
      } else files = [...files, { path: payload.path, status: fileStatus }];
    }
    next = { ...next, tools, files, step: tool.status === 'completed' || tool.status === 'failed' ? '' : tool.title };
  } else if (payload.kind === 'permission') {
    const title = text(payload.title, 80) || 'Permission';
    const settled = next.permissions.filter((item) => item.decision !== 'pending');
    const decision = text(payload.decision, 20) || 'allowed';
    const permissions = [...settled, { title, decision }].slice(-12);
    const hasPending = permissions.some((item) => item.decision === 'pending');
    next = {
      ...next,
      step: hasPending ? title : '',
      permissions,
    };
  } else if (payload.kind === 'permission_pending') {
    const title = text(payload.title, 80) || 'Permission';
    next = {
      ...next,
      step: title,
      permissions: [...next.permissions, { title, decision: 'pending' }].slice(-12),
    };
  } else if (payload.kind === 'config_options') {
    next = { ...next, configOptions: parseConfigOptions(payload.configOptions) };
  } else if (payload.kind === 'title') {
    const title = text(payload.title, 80);
    if (title) next = { ...next, title };
  } else if (payload.kind === 'usage') {
    next = { ...next, usage: text(payload.text, 40) };
  } else if (payload.kind === 'model') {
    next = { ...next, model: text(payload.text, 80) };
  } else if (payload.kind === 'plan' && Array.isArray(payload.entries)) {
    const plan = payload.entries.slice(0, 12).flatMap((entry) => {
      if (!record(entry) || typeof entry.title !== 'string') return [];
      return [{ title: entry.title.slice(0, 80), status: text(entry.status, 20) || 'pending' }];
    });
    next = { ...next, plan };
  }
  const copy = threads.slice();
  if (index >= 0) copy[index] = next;
  else copy.push(next);
  return copy;
}

function carried<T>(present: boolean, snapshotValue: T, priorValue: T | undefined): T | undefined {
  return present ? snapshotValue : priorValue;
}

/**
 * Replace the live list from host snapshots.
 *
 * Client-side permissions, the current step, and the selected model are not
 * on the snapshot, so a refresh keeps them. Files, thinking metrics, SHAs,
 * and config options come from the snapshot when it carries the field and
 * stay as they were when the field is absent.
 */
export function replaceThreads(snapshots: unknown, previous: readonly AgentThread[] = []): AgentThread[] {
  if (!Array.isArray(snapshots)) return [];
  return snapshots.flatMap((item) => {
    if (!record(item) || typeof item.executionId !== 'string') return [];
    const prior = previous.find((thread) => thread.executionId === item.executionId);
    const filesPresent = Array.isArray(item.files);
    const thinkingActivePresent = typeof item.thinkingActive === 'boolean';
    const thinkingMsPresent = finiteNumber(item.thinkingMs) !== undefined;
    const configPresent = Array.isArray(item.configOptions);
    const headPresent = typeof item.headSha === 'string' || item.headSha === null;
    const basePresent = typeof item.baseSha === 'string' || item.baseSha === null;
    const nextStatus = statusOf(item.status, prior?.status ?? 'idle');
    const permissions = prior?.permissions ?? [];
    const hasPendingPermission = permissions.some((permission) => permission.decision === 'pending');
    const leftRunning = prior?.status === 'running' && nextStatus !== 'running';
    const step = leftRunning
      || nextStatus === 'done'
      || nextStatus === 'interrupted'
      || (nextStatus !== 'running' && !hasPendingPermission)
      ? ''
      : (prior?.step ?? '');
    return [{
      executionId: item.executionId,
      title: text(item.title, 80) || prior?.title || 'New thread',
      status: nextStatus,
      harness: text(item.harness, 40) || prior?.harness || '',
      messages: Array.isArray(item.messages)
        ? item.messages.flatMap((message) => {
            if (!record(message) || (message.role !== 'user' && message.role !== 'agent' && message.role !== 'thought')) return [];
            return [{ role: message.role, text: text(message.text, TEXT_LIMIT) }];
          })
        : (prior?.messages ?? []),
      tools: Array.isArray(item.tools)
        ? item.tools.flatMap((tool) => {
            if (!record(tool) || typeof tool.id !== 'string') return [];
            return [{
              id: tool.id,
              name: text(tool.name, 40),
              title: text(tool.title, 80),
              status: text(tool.status, 20),
              target: text(tool.target, 120),
              diff: text(tool.diff, 4_000) || undefined,
              sha: text(tool.sha, 40) || undefined,
            }];
          })
        : (prior?.tools ?? []),
      plan: Array.isArray(item.plan)
        ? item.plan.flatMap((step) => {
            if (!record(step) || typeof step.title !== 'string') return [];
            return [{ title: step.title.slice(0, 80), status: text(step.status, 20) }];
          })
        : (prior?.plan ?? []),
      files: filesPresent ? parseFiles(item.files) : (prior?.files ?? []),
      permissions,
      step,
      usage: text(item.usage, 40) || prior?.usage,
      model: prior?.model,
      headSha: carried(headPresent, optionalSha(item.headSha), prior?.headSha),
      baseSha: carried(basePresent, optionalSha(item.baseSha), prior?.baseSha),
      thinkingActive: carried(thinkingActivePresent, item.thinkingActive === true, prior?.thinkingActive),
      thinkingMs: carried(thinkingMsPresent, finiteNumber(item.thinkingMs), prior?.thinkingMs),
      configOptions: configPresent ? parseConfigOptions(item.configOptions) : prior?.configOptions,
      historical: false,
    }];
  });
}

/**
 * Live runtime threads plus recent-work rows the runtime does not have.
 *
 * History rows use the recent-work fields only. They do not invent message
 * text, a harness, a SHA, or a path. `tool:` and `host:` labels are chatter.
 */
export function mergeHistoricalThreads(
  live: readonly AgentThread[],
  recorded: readonly RecentWorkEntry[],
): AgentThread[] {
  const liveIds = new Set(live.map((thread) => thread.executionId));
  const seen = new Set<string>();
  const history: AgentThread[] = [];
  for (const entry of recorded) {
    const executionId = typeof entry.executionId === 'string' ? entry.executionId : '';
    if (!executionId || liveIds.has(executionId) || seen.has(executionId)) continue;
    if (HOST_CHATTER_LABEL.test(entry.label)) continue;
    seen.add(executionId);
    history.push({
      executionId,
      title: humanHistoryTitle(entry.label, executionId),
      status: 'history',
      harness: '',
      messages: [],
      tools: [],
      plan: [],
      files: [],
      permissions: [],
      step: '',
      historical: true,
      recordedStatus: entry.status,
      recordedOutcome: entry.outcome,
      recordedTime: entry.time,
    });
  }
  return [...live, ...history];
}

/** Static sign-in copy. Never passed to a Tauri invoke. */
export function describeHarnessLoginHint(harness: string): string | null {
  if (harness === 'cursor-agent') return 'NO_OPEN_BROWSER=1 cursor-agent login';
  if (harness === 'grok-build') return 'grok login --device-auth';
  if (harness === 'agy') return 'agy acp --login';
  return null;
}

/** Rows Nous stored for this execution. The work canvas hides these as chatter. */
export function recordedForExecution(
  entries: readonly RecordedActivity[],
  executionId: string | null,
): RecordedActivity[] {
  if (!executionId) return [];
  return entries.filter((entry) => entry.executionId === executionId);
}

export function describeAcpRefusal(reason: string | null, harness: string): string | null {
  if (!reason) return null;
  if (reason === 'auth_required' && harness === 'cursor-agent') {
    return 'Authentication required. Run NO_OPEN_BROWSER=1 cursor-agent login once and approve the link it prints. Nous will not start another login.';
  }
  if (reason === 'auth_required' && harness === 'agy') {
    return 'Authentication required. Run `agy acp --login` once on this machine. Nous will not start another login.';
  }
  if (reason === 'auth_required') {
    return 'Authentication required. Run `grok login --device-auth` on this machine, or set XAI_API_KEY if this CLI offers that method.';
  }
  if (reason === 'harness_missing' && harness === 'cursor-agent') {
    return 'cursor-agent is not on PATH. Install the Cursor CLI, or choose another harness.';
  }
  if (reason === 'harness_missing' && harness === 'agy') {
    return 'agy is not on PATH. Install the Agy CLI, or choose another harness.';
  }
  if (reason === 'harness_missing') {
    return 'grok is not on PATH. Install the Grok Build CLI, or choose another harness.';
  }
  if (reason === 'harness_unsupported') {
    return 'NOUS_HARNESS=claude-code is not driven by this desk. Use grok-build or cursor-agent.';
  }
  if (reason === 'model_rejected') {
    return 'That model is not one this Cursor session advertised. The provider default stays selected.';
  }
  if (reason === 'authority_unavailable') return 'Nous did not admit this session. Check that the backend and Postgres are running.';
  if (reason === 'resume_unavailable') return 'This harness did not resume the session.';
  if (reason === 'busy') return 'This thread is already running.';
  if (reason === 'unknown_thread') return 'That thread is not open in this host.';
  return 'The harness did not accept that.';
}
