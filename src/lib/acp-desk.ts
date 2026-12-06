/**
 * Live ACP desk state.
 *
 * The window holds the transcript so the operator can see the turn. Durable
 * Nous rows are a separate list: labels, status, and evidence pointers. They
 * are not a second copy of the message text.
 */

export type AgentRole = 'user' | 'agent' | 'thought';
export type AgentRunStatus = 'idle' | 'running' | 'waiting' | 'done' | 'interrupted';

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
}

export interface RecordedActivity {
  id: string;
  label: string;
  status?: string;
  outcome?: string;
  time: string | null;
  executionId: string | null;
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
  if (value === 'running' || value === 'waiting' || value === 'done' || value === 'interrupted' || value === 'idle') {
    return value;
  }
  return fallback;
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
  let next = { ...current, status: statusOf(payload.status, current.status) };
  if (payload.kind === 'message') {
    const role: AgentRole = payload.role === 'user' || payload.role === 'thought' ? payload.role : 'agent';
    next = { ...next, messages: appendMessage(next.messages, role, text(payload.text, TEXT_LIMIT)) };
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
    if (typeof payload.path === 'string' && payload.path && !payload.path.startsWith('/') && !payload.path.includes('..')) {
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
    next = {
      ...next,
      step: title,
      permissions: [...next.permissions, { title, decision: text(payload.decision, 20) || 'allowed' }].slice(-12),
    };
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

export function replaceThreads(snapshots: unknown): AgentThread[] {
  if (!Array.isArray(snapshots)) return [];
  return snapshots.flatMap((item) => {
    if (!record(item) || typeof item.executionId !== 'string') return [];
    return [{
      executionId: item.executionId,
      title: text(item.title, 80) || 'New thread',
      status: statusOf(item.status, 'idle'),
      harness: text(item.harness, 40),
      messages: Array.isArray(item.messages)
        ? item.messages.flatMap((message) => {
            if (!record(message) || (message.role !== 'user' && message.role !== 'agent' && message.role !== 'thought')) return [];
            return [{ role: message.role, text: text(message.text, TEXT_LIMIT) }];
          })
        : [],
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
        : [],
      plan: Array.isArray(item.plan)
        ? item.plan.flatMap((step) => {
            if (!record(step) || typeof step.title !== 'string') return [];
            return [{ title: step.title.slice(0, 80), status: text(step.status, 20) }];
          })
        : [],
      files: Array.isArray(item.files)
        ? item.files.flatMap((file) => {
            if (!record(file) || typeof file.path !== 'string') return [];
            return [{ path: file.path, status: text(file.status, 20) }];
          })
        : [],
      permissions: [],
      step: '',
      usage: text(item.usage, 40) || undefined,
    }];
  });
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
  if (reason === 'auth_required') {
    return 'Authentication required. Run `grok login --device-auth` on this machine, or set XAI_API_KEY if this CLI offers that method.';
  }
  if (reason === 'harness_missing' && harness === 'cursor-agent') {
    return 'cursor-agent is not on PATH. Install the Cursor CLI, or choose another harness.';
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
