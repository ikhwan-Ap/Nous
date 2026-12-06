/**
 * K2 stand-in that drives the local Grok CLI over ACP.
 *
 * Nous does not call a model API. `grok agent stdio` owns the model, the
 * account, and the credential (`XAI_API_KEY` or `grok login`). This module
 * sends one bounded capsule and reads one JSON object back. A missing CLI, a
 * refused login, or an unreadable reply fails the dispatch. It does not invent
 * proposals.
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { BoundedHostDispatchRequest, K2SemanticAdapter } from './k2-transport.js';

export type K2AcpSession = {
  prompt(text: string): Promise<string>;
  close(): void;
};

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

function instruction(request: BoundedHostDispatchRequest): string {
  return [
    'Reply with one JSON object and no other text.',
    'The only key is proposals. Its value is an array.',
    'Each item has proposalId, knowledgeKind, deltaClass, statement, dependencies, governingDecisionIds.',
    'proposalId is 1-160 characters from [A-Za-z0-9_.:-].',
    'dependencies and governingDecisionIds are arrays of the same token shape.',
    'Do not include a file path, a credential, or a transcript.',
    'If nothing is grounded, return {"proposals":[]}.',
    'Capsule:',
    JSON.stringify(request.capsule),
  ].join('\n');
}

/** Pull the proposal array out of the CLI's text. Identities stay the capsule's. */
export function proposalsFromStandInText(
  text: string,
  request: BoundedHostDispatchRequest,
): unknown | undefined {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const proposals = (parsed as { proposals?: unknown }).proposals;
  if (!Array.isArray(proposals)) return undefined;
  return {
    proposalSchemaVersion: request.resultContract.proposalSchemaVersion,
    capsuleId: request.capsuleId,
    capsuleDigest: request.capsuleDigest,
    jobId: request.jobId,
    projectId: request.projectId,
    evidenceId: request.capsule.source.evidenceId,
    sourceDigest: request.capsule.source.contentDigest,
    proposals,
  };
}

function chooseAuth(methods: string[], apiKeyPresent: boolean): string | null {
  if (apiKeyPresent && methods.includes('xai.api_key')) return 'xai.api_key';
  if (methods.includes('cached_token')) return 'cached_token';
  if (methods.length === 0) return '';
  return null;
}

/** Open one `grok agent stdio` process and speak ACP until `close`. */
export function openGrokAcpSession(): Promise<K2AcpSession> {
  const child = spawn('grok', ['agent', '--always-approve', 'stdio'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const pending = new Map<number, Pending>();
  let nextId = 1;
  let text = '';
  let settled = false;

  const failAll = (error: Error) => {
    if (settled) return;
    settled = true;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
  };

  child.on('error', () => failAll(new Error('harness_missing')));
  child.on('exit', () => failAll(new Error('harness_exited')));
  child.stderr?.on('data', () => undefined);

  const lines = createInterface({ input: child.stdout! });
  lines.on('line', (line) => {
    let message: { id?: number; method?: string; result?: unknown; error?: { message?: string }; params?: { update?: { sessionUpdate?: string; content?: { text?: string } } } };
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.method === 'session/update') {
      const update = message.params?.update;
      if (update?.sessionUpdate === 'agent_message_chunk' && typeof update.content?.text === 'string') {
        text += update.content.text;
      }
      return;
    }
    if (typeof message.id !== 'number') return;
    const entry = pending.get(message.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(message.id);
    if (message.error) entry.reject(new Error('harness_refused'));
    else entry.resolve(message.result ?? {});
  });

  function request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (!child.stdin?.writable) return Promise.reject(new Error('harness_missing'));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('harness_timeout'));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  async function handshake(): Promise<string> {
    const init = await request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'nous-k2', version: '0.1.0' },
    }, 20_000) as { authMethods?: Array<{ id?: string }> };
    const methods = (init.authMethods ?? []).map((method) => method.id).filter((id): id is string => typeof id === 'string');
    const methodId = chooseAuth(methods, Boolean(process.env.XAI_API_KEY));
    if (methodId === null) throw new Error('auth_required');
    if (methodId) await request('authenticate', { methodId }, 20_000);
    const created = await request('session/new', { cwd: process.cwd(), mcpServers: [] }, 20_000) as { sessionId?: string };
    if (typeof created.sessionId !== 'string' || !created.sessionId) throw new Error('harness_refused');
    return created.sessionId;
  }

  const ready = handshake();

  return ready.then((sessionId) => ({
    async prompt(userText: string) {
      text = '';
      await request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: userText }],
      }, 120_000);
      return text;
    },
    close() {
      failAll(new Error('closed'));
      child.kill();
    },
  })).catch((error: unknown) => {
    child.kill();
    throw error;
  });
}

export function createGrokAcpK2Adapter(options?: {
  open?: () => Promise<K2AcpSession>;
}): K2SemanticAdapter {
  const open = options?.open ?? openGrokAcpSession;
  return {
    async dispatch(request) {
      const session = await open();
      try {
        const text = await session.prompt(instruction(request));
        const parsed = proposalsFromStandInText(text, request);
        if (parsed === undefined) throw new Error('unreadable');
        return parsed;
      } finally {
        session.close();
      }
    },
  };
}
