/**
 * K2 — Small-model ACP adapter for `grok-build` and `cursor-agent`.
 *
 * Strictly bound to `'grok-build' | 'cursor-agent'` (interactive `agy` is
 * excluded from automated K2 batch classification and fails closed).
 * Runs deterministic prefiltering before spawning any child process, enforces
 * bounded prompts and NDJSON lines, cancels every `session/request_permission`
 * request deterministically (zero-tool mode), selects models exclusively via
 * confined rules or session-advertised `configOptions`, and passes parsed model
 * JSON envelopes unstripped to `validateSemanticResult`.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import type { KnowledgeError } from './contracts.js';
import { selectK2Model } from './k2-model-selection.js';
import {
  EMPTY_CONTENT_SHA256,
  isCompleteSemanticCapsule,
  prefilterSemanticCapsule,
  type K2PrefilterOptions,
} from './k2-prefilter.js';
import type { BoundedHostDispatchRequest, K2SemanticAdapter } from './k2-transport.js';
import { validateSemanticResult, type ValidatedSemanticResult } from './result-validation.js';
import { PROPOSAL_SCHEMA_VERSION, type SemanticCapsule } from './semantic-capsule.js';

export const ACP_K2_HARNESS_KINDS = ['grok-build', 'cursor-agent'] as const;
export type AcpK2HarnessKind = (typeof ACP_K2_HARNESS_KINDS)[number];

export const MAX_K2_ACP_PROMPT_BYTES = 2_048 as const;
export const MAX_K2_ACP_NDJSON_LINE_BYTES = 2 * 1024 * 1024;
export const MAX_K2_ACP_TURN_TEXT_BYTES = 256 * 1024;
export const DEFAULT_K2_ACP_TIMEOUT_MS = 30_000 as const;
const HANDSHAKE_TIMEOUT_MS = 20_000 as const;
const MAX_STDERR_BYTES = 4_096 as const;

/** Safe slug check supporting bracketed Cursor config option values (e.g. `[fast=true]`). */
const ADVERTISED_MODEL_SLUG_RE = /^(?!-)(?!.*--)[A-Za-z0-9._:/[\]=,-]{1,120}$/;
const SIMPLE_MODEL_ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const EMBEDDED_MACHINE_PATH_RE =
  /(?:[A-Za-z]:[\\/][^\s]{2,}|(?:^|\s)\/(?:Users|home|var|tmp|private|workspace)(?:\/[^\s]{1,}|$))/;

export type K2AcpSession = {
  readonly sessionId?: string;
  readonly selectedModel?: string;
  prompt(text: string): Promise<string>;
  close(): void;
};

export type K2AcpSpawnSpec = {
  command: string;
  args: readonly string[];
};

export type K2AcpSpawner = typeof spawn;

export type OpenK2AcpSessionOptions = {
  kind: AcpK2HarnessKind;
  cwd?: string | undefined;
  model?: string | undefined;
  timeoutMs?: number | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  spawner?: K2AcpSpawner | undefined;
};

export type CreateAcpK2AdapterOptions = {
  kind: AcpK2HarnessKind;
  cwd?: string | undefined;
  model?: string | undefined;
  timeoutMs?: number | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  spawner?: K2AcpSpawner | undefined;
  open?: (() => Promise<K2AcpSession>) | undefined;
  prefilterOptions?: K2PrefilterOptions | undefined;
  formatPrompt?: ((request: BoundedHostDispatchRequest) => string) | undefined;
};

export type H1ReplyFailureCategory =
  | 'none'
  | 'parse_failure'
  | 'unknown_key'
  | 'embedded_path'
  | 'bad_distribution_sum'
  | 'schema_invalid';

export type ClassifiedAcpSemanticReply =
  | {
      ok: true;
      failureCategory: 'none';
      envelope: Record<string, unknown>;
      validated: ValidatedSemanticResult;
      errors: [];
    }
  | {
      ok: false;
      failureCategory: Exclude<H1ReplyFailureCategory, 'none'>;
      envelope?: Record<string, unknown>;
      errors: KnowledgeError[];
    };

type PendingRpc = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export function isAcpK2HarnessKind(value: unknown): value is AcpK2HarnessKind {
  return value === 'grok-build' || value === 'cursor-agent';
}

export function isValidAdvertisedModelSlug(value: unknown): value is string {
  return typeof value === 'string' && ADVERTISED_MODEL_SLUG_RE.test(value);
}

export function spawnSpecForAcpK2Harness(kind: AcpK2HarnessKind): K2AcpSpawnSpec {
  if (kind === 'grok-build') {
    return { command: 'grok', args: ['agent', 'stdio'] };
  }
  if (kind === 'cursor-agent') {
    return { command: 'cursor-agent', args: ['acp'] };
  }
  throw new Error('harness_unsupported');
}

export function scrubK2AcpChildEnv(
  kind: AcpK2HarnessKind,
  sourceEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const scrubbed: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();

    if (upper.startsWith('NOUS_K2_')) continue;
    if (
      upper === 'DATABASE_URL'
      || upper.endsWith('_DATABASE_URL')
      || upper === 'NOUS_V2_API_TOKEN'
      || upper === 'PGPASSWORD'
      || upper === 'POSTGRES_PASSWORD'
    ) {
      continue;
    }
    if (
      upper === 'GEMINI_API_KEY'
      || upper === 'ANTHROPIC_API_KEY'
      || upper === 'ANTHROPIC_AUTH_TOKEN'
      || upper === 'CLAUDE_CODE_OAUTH_TOKEN'
    ) {
      continue;
    }

    if (upper === 'XAI_API_KEY') {
      if (kind !== 'grok-build') continue;
      const trimmed = value.trim();
      if (trimmed.length > 0) scrubbed[key] = trimmed;
      continue;
    }

    if (upper === 'CURSOR_API_KEY') {
      if (kind !== 'cursor-agent') continue;
      const trimmed = value.trim();
      if (trimmed.length > 0) scrubbed[key] = trimmed;
      continue;
    }

    scrubbed[key] = value;
  }
  return scrubbed;
}

function chooseAuthMethod(
  kind: AcpK2HarnessKind,
  methods: string[],
  env: NodeJS.ProcessEnv,
): string | null {
  if (kind === 'grok-build') {
    const hasXaiKey = typeof env.XAI_API_KEY === 'string' && env.XAI_API_KEY.trim().length > 0;
    if (hasXaiKey && methods.includes('xai.api_key')) return 'xai.api_key';
    if (methods.includes('cached_token')) return 'cached_token';
    if (methods.length === 0) return '';
    return null;
  }
  if (methods.includes('cursor_login')) return 'cursor_login';
  if (methods.includes('cached_token')) return 'cached_token';
  if (methods.length === 0) return '';
  return null;
}

function classifyRpcFailure(rawMessage: string, stderrText: string): Error {
  const combined = `${rawMessage}\n${stderrText}`.toLowerCase();
  if (
    combined.includes('429')
    || combined.includes('rate_limit')
    || combined.includes('rate limit')
    || combined.includes('too many requests')
    || combined.includes('quota')
  ) {
    return new Error('rate_limited');
  }
  if (
    combined.includes('401')
    || combined.includes('403')
    || combined.includes('auth_required')
    || combined.includes('unauthorized')
    || combined.includes('unauthenticated')
    || combined.includes('not authenticated')
    || combined.includes('not logged in')
    || combined.includes('logged out')
    || combined.includes('missing api key')
  ) {
    return new Error('auth_required');
  }
  return new Error('harness_refused');
}

type AdvertisedModelSelection = {
  configId: string;
  currentValue?: string;
  options: string[];
};

function extractAdvertisedModels(created: unknown): AdvertisedModelSelection | undefined {
  if (!created || typeof created !== 'object' || Array.isArray(created)) return undefined;
  const record = created as {
    configOptions?: unknown;
    models?: { currentModelId?: unknown; availableModels?: unknown };
  };

  if (Array.isArray(record.configOptions)) {
    for (const rawOption of record.configOptions) {
      if (!rawOption || typeof rawOption !== 'object' || Array.isArray(rawOption)) continue;
      const opt = rawOption as {
        id?: unknown;
        category?: unknown;
        currentValue?: unknown;
        options?: unknown;
      };
      if (opt.category !== 'model' && opt.id !== 'model') continue;
      const configId = typeof opt.id === 'string' && opt.id ? opt.id : 'model';
      const values: string[] = [];
      if (Array.isArray(opt.options)) {
        for (const choice of opt.options) {
          if (!choice || typeof choice !== 'object') continue;
          const val = (choice as { value?: unknown; id?: unknown }).value
            ?? (choice as { id?: unknown }).id;
          if (isValidAdvertisedModelSlug(val) && !values.includes(val)) {
            values.push(val);
          }
        }
      }
      return {
        configId,
        currentValue: typeof opt.currentValue === 'string' ? opt.currentValue : undefined,
        options: values,
      };
    }
  }

  if (record.models && Array.isArray(record.models.availableModels)) {
    const values: string[] = [];
    for (const entry of record.models.availableModels) {
      if (!entry || typeof entry !== 'object') continue;
      const modelId = (entry as { modelId?: unknown; id?: unknown }).modelId
        ?? (entry as { id?: unknown }).id;
      if (isValidAdvertisedModelSlug(modelId) && !values.includes(modelId)) {
        values.push(modelId);
      }
    }
    return {
      configId: 'model',
      currentValue: typeof record.models.currentModelId === 'string'
        ? record.models.currentModelId
        : undefined,
      options: values,
    };
  }

  return undefined;
}

function chooseTargetModel(
  kind: AcpK2HarnessKind,
  requestedModel: string | undefined,
  advertised: AdvertisedModelSelection | undefined,
): string | undefined {
  const staticChoice = selectK2Model({
    adapter: kind,
    operatorModel: requestedModel && SIMPLE_MODEL_ID_RE.test(requestedModel)
      ? requestedModel
      : undefined,
  });

  const advertisedList = advertised?.options ?? [];
  const requested = requestedModel?.trim();
  if (requested) {
    if (!isValidAdvertisedModelSlug(requested)) {
      throw new Error('binding_unconfigured');
    }
    if (advertisedList.length === 0) return requested;
    const exact = advertisedList.find((slug) => slug === requested);
    if (exact) return exact;
    const baseMatch = advertisedList.find((slug) => slug.split('[')[0] === requested);
    if (baseMatch) return baseMatch;
    throw new Error('binding_unconfigured');
  }

  if (advertisedList.length === 0) {
    return staticChoice.modelId;
  }

  if (kind === 'cursor-agent') {
    return advertisedList.find((slug) => slug.startsWith('composer-') && /fast=true/i.test(slug))
      ?? advertisedList.find((slug) => slug.startsWith('composer-'))
      ?? advertisedList.find((slug) => /fast=true/i.test(slug))
      ?? advertisedList.find((slug) => slug.split('[')[0] === staticChoice.modelId)
      ?? (isValidAdvertisedModelSlug(advertised?.currentValue) ? advertised.currentValue : advertisedList[0]);
  }

  return advertisedList.find((slug) => slug.split('[')[0] === staticChoice.modelId)
    ?? advertisedList.find((slug) => /fast/i.test(slug))
    ?? (isValidAdvertisedModelSlug(advertised?.currentValue) ? advertised.currentValue : advertisedList[0]);
}

function extractResultText(result: unknown): string {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return '';
  const record = result as {
    text?: unknown;
    content?: unknown;
    message?: { content?: unknown };
  };
  if (typeof record.text === 'string') return record.text;
  const blocks = Array.isArray(record.content)
    ? record.content
    : Array.isArray(record.message?.content)
      ? record.message.content
      : undefined;
  if (!blocks) return '';
  const parts: string[] = [];
  for (const block of blocks) {
    if (block && typeof block === 'object' && (block as { type?: unknown }).type === 'text') {
      const text = (block as { text?: unknown }).text;
      if (typeof text === 'string') parts.push(text);
    }
  }
  return parts.join('');
}

/**
 * Open one local ACP harness child process (`grok agent stdio` or `cursor-agent acp`).
 * Answers `session/request_permission` deterministically with `cancelled` (zero-tool mode).
 */
export function openK2AcpSession(options: OpenK2AcpSessionOptions): Promise<K2AcpSession> {
  if (!isAcpK2HarnessKind(options.kind)) {
    return Promise.reject(new Error('harness_unsupported'));
  }

  const spec = spawnSpecForAcpK2Harness(options.kind);
  const env = scrubK2AcpChildEnv(options.kind, options.env ?? process.env);
  const cwd = options.cwd ?? process.cwd();
  const turnTimeoutMs = typeof options.timeoutMs === 'number'
    && Number.isFinite(options.timeoutMs)
    && options.timeoutMs > 0
    ? Math.trunc(options.timeoutMs)
    : DEFAULT_K2_ACP_TIMEOUT_MS;
  const spawner = options.spawner ?? spawn;

  let child: ChildProcess;
  try {
    child = spawner(spec.command, [...spec.args], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env,
    });
  } catch {
    return Promise.reject(new Error('harness_missing'));
  }

  if (!child.stdout || !child.stdin) {
    try {
      child.kill();
    } catch {
      // ignore kill error during startup cleanup
    }
    return Promise.reject(new Error('harness_missing'));
  }

  const pending = new Map<number, PendingRpc>();
  let nextId = 1;
  let turnChunks: string[] = [];
  let turnTextBytes = 0;
  let settled = false;
  let closed = false;
  let activeSessionId: string | undefined;
  let stderrBytes = 0;
  let stderrText = '';

  const failAll = (error: Error) => {
    if (settled) return;
    settled = true;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
  };

  const appendTurnChunk = (chunkText: string) => {
    turnTextBytes += Buffer.byteLength(chunkText, 'utf8');
    if (turnTextBytes > MAX_K2_ACP_TURN_TEXT_BYTES) {
      turnChunks = [];
      closed = true;
      failAll(new Error('output_overflow'));
      try {
        child.kill();
      } catch {
        // ignore kill failure after output overflow
      }
      return;
    }
    turnChunks.push(chunkText);
  };

  child.on('error', (err: NodeJS.ErrnoException) => {
    const code = err?.code === 'ENOENT' ? 'harness_missing' : 'harness_exited';
    failAll(new Error(code));
  });
  child.on('exit', () => {
    failAll(stderrText ? classifyRpcFailure('', stderrText) : new Error('harness_exited'));
  });

  child.stderr?.on('data', (chunk: Buffer | string) => {
    if (stderrBytes >= MAX_STDERR_BYTES) return;
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    const take = Math.min(buf.length, MAX_STDERR_BYTES - stderrBytes);
    if (take > 0) {
      stderrText += buf.subarray(0, take).toString('utf8');
      stderrBytes += take;
    }
  });

  const handleParsedMessage = (raw: unknown) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const message = raw as {
      id?: unknown;
      method?: unknown;
      result?: unknown;
      error?: { code?: unknown; message?: unknown };
      params?: {
        sessionId?: unknown;
        delta?: unknown;
        text?: unknown;
        update?: {
          sessionUpdate?: unknown;
          content?: { type?: unknown; text?: unknown };
        };
      };
    };

    if (typeof message.method === 'string') {
      if (message.method === 'session/request_permission') {
        if (
          (typeof message.id === 'number' || typeof message.id === 'string')
          && child.stdin?.writable
          && !closed
        ) {
          child.stdin.write(`${JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            result: { outcome: { outcome: 'cancelled' } },
          })}\n`);
        }
        return;
      }

      if (message.method === 'session/update') {
        if (
          activeSessionId !== undefined
          && typeof message.params?.sessionId === 'string'
          && message.params.sessionId !== activeSessionId
        ) {
          return;
        }
        const update = message.params?.update;
        if (
          update?.sessionUpdate === 'agent_message_chunk'
          && (update.content?.type === undefined || update.content.type === 'text')
          && typeof update.content?.text === 'string'
        ) {
          appendTurnChunk(update.content.text);
        }
        return;
      }

      if (message.method === '_xai.grok/message_delta') {
        const delta = message.params?.delta ?? message.params?.text;
        if (typeof delta === 'string') {
          appendTurnChunk(delta);
        }
        return;
      }

      // Reply with -32601 to any other agent-originated request; ignore notifications without id.
      if (
        (typeof message.id === 'number' || typeof message.id === 'string')
        && child.stdin?.writable
        && !closed
      ) {
        child.stdin.write(`${JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32601, message: 'method_not_supported' },
        })}\n`);
      }
      return;
    }

    const hasResult = Object.prototype.hasOwnProperty.call(raw, 'result');
    const hasError = Object.prototype.hasOwnProperty.call(raw, 'error');
    if (!hasResult && !hasError) return;
    if (typeof message.id !== 'number') return;
    const entry = pending.get(message.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(message.id);
    if (message.error) {
      const msg = typeof message.error.message === 'string' ? message.error.message : '';
      const codePrefix = message.error.code !== undefined ? `${String(message.error.code)} ` : '';
      entry.reject(classifyRpcFailure(`${codePrefix}${msg}`, stderrText));
    } else {
      entry.resolve(message.result ?? {});
    }
  };

  let lineChunks: Buffer[] = [];
  let lineByteLen = 0;

  child.stdout.on('data', (chunk: Buffer | string) => {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    let offset = 0;
    while (offset < buf.length) {
      const nlIndex = buf.indexOf(0x0a, offset);
      if (nlIndex === -1) {
        const tail = buf.subarray(offset);
        lineByteLen += tail.length;
        if (lineByteLen > MAX_K2_ACP_NDJSON_LINE_BYTES) {
          lineChunks = [];
          lineByteLen = 0;
          failAll(new Error('line_overflow'));
          try {
            child.kill();
          } catch {
            // ignore kill error after overflow
          }
          return;
        }
        lineChunks.push(tail);
        break;
      }

      const segment = buf.subarray(offset, nlIndex);
      if (lineByteLen + segment.length > MAX_K2_ACP_NDJSON_LINE_BYTES) {
        lineChunks = [];
        lineByteLen = 0;
        failAll(new Error('line_overflow'));
        try {
          child.kill();
        } catch {
          // ignore kill error after overflow
        }
        return;
      }

      const completeLine = lineChunks.length > 0
        ? Buffer.concat([...lineChunks, segment]).toString('utf8')
        : segment.toString('utf8');
      lineChunks = [];
      lineByteLen = 0;
      offset = nlIndex + 1;

      const trimmed = completeLine.trim();
      if (!trimmed) continue;
      try {
        handleParsedMessage(JSON.parse(trimmed));
      } catch {
        // Ignore malformed noise lines; valid JSON-RPC frames settle RPC calls or timeout triggers.
      }
    }
  });

  function request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (!child.stdin?.writable || settled || closed) {
      return Promise.reject(new Error('harness_missing'));
    }
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('harness_timeout'));
        try {
          child.kill();
        } catch {
          // ignore kill failure
        }
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  async function handshake(): Promise<{ sessionId: string; selectedModel?: string }> {
    const handshakeTimeout = Math.min(turnTimeoutMs, HANDSHAKE_TIMEOUT_MS);
    const init = await request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'nous-k2-acp', version: '0.1.0' },
    }, handshakeTimeout) as { authMethods?: Array<{ id?: unknown }> };

    const methods = Array.isArray(init.authMethods)
      ? init.authMethods.map((m) => m?.id).filter((id): id is string => typeof id === 'string')
      : [];
    const methodId = chooseAuthMethod(options.kind, methods, env);
    if (methodId === null) throw new Error('auth_required');
    if (methodId) {
      try {
        await request('authenticate', { methodId }, handshakeTimeout);
      } catch {
        throw new Error('auth_required');
      }
    }

    const created = await request('session/new', {
      cwd,
      mcpServers: [],
    }, handshakeTimeout) as { sessionId?: unknown };
    if (typeof created.sessionId !== 'string' || !created.sessionId) {
      throw new Error('harness_refused');
    }
    activeSessionId = created.sessionId;

    const advertised = extractAdvertisedModels(created);
    const selectedModel = chooseTargetModel(options.kind, options.model, advertised);
    if (
      selectedModel
      && advertised
      && advertised.options.includes(selectedModel)
      && advertised.currentValue !== selectedModel
    ) {
      await request('session/set_config_option', {
        sessionId: created.sessionId,
        configId: advertised.configId,
        value: selectedModel,
      }, handshakeTimeout);
    }

    return { sessionId: created.sessionId, selectedModel };
  }

  return handshake()
    .then(({ sessionId, selectedModel }) => ({
      sessionId,
      selectedModel,
      async prompt(userText: string) {
        if (Buffer.byteLength(userText, 'utf8') > MAX_K2_ACP_PROMPT_BYTES) {
          throw new Error('prompt_too_large');
        }
        turnChunks = [];
        turnTextBytes = 0;
        const result = await request('session/prompt', {
          sessionId,
          prompt: [{ type: 'text', text: userText }],
        }, turnTimeoutMs);
        if (turnChunks.length > 0) {
          return turnChunks.join('');
        }
        const fallbackText = extractResultText(result);
        if (Buffer.byteLength(fallbackText, 'utf8') > MAX_K2_ACP_TURN_TEXT_BYTES) {
          closed = true;
          failAll(new Error('output_overflow'));
          try {
            child.kill();
          } catch {
            // ignore kill failure after output overflow
          }
          throw new Error('output_overflow');
        }
        return fallbackText;
      },
      close() {
        if (closed) return;
        closed = true;
        failAll(new Error('closed'));
        try {
          child.kill();
        } catch {
          // ignore kill failure
        }
      },
    }))
    .catch((err: unknown) => {
      closed = true;
      failAll(err instanceof Error ? err : new Error('harness_refused'));
      try {
        child.kill();
      } catch {
        // ignore kill failure
      }
      throw err;
    });
}

/**
 * Build one compact, bounded JSON-only prompt carrying only non-raw capsule
 * metadata and asking for `CalibratedProbability` proposals without tools.
 */
export function buildK2AcpPrompt(request: BoundedHostDispatchRequest): string {
  const schema = request.capsule?.requestedProposalSchema;
  const kinds = schema?.allowedKnowledgeKinds?.join(',') ?? 'entity,workflow,constraint';
  const deltas = schema?.allowedDeltaClasses?.join(',') ?? 'stated,inferred,unknown';
  const maxProposals = schema?.maxProposals ?? 4;
  const statementMaxBytes = schema?.statementMaxBytes ?? 240;

  return [
    'Use ZERO tools. Output ONLY one JSON object {"proposals":[...]}.',
    `Ids: capsuleId=${request.capsuleId} capsuleDigest=${request.capsuleDigest} jobId=${request.jobId} projectId=${request.projectId} evidenceId=${request.capsule.source.evidenceId} sourceDigest=${request.capsule.source.contentDigest}.`,
    `Limits: maxProposals=${maxProposals} statementMaxBytes=${statementMaxBytes}.`,
    `Allowed knowledgeKind=[${kinds}] deltaClass=[${deltas}].`,
    'Proposal keys: proposalId,knowledgeKind,deltaClass,statement,dependencies,governingDecisionIds,calibratedProbability{pCalibrated,uncertainty,calibrationProfileId,classDistribution}.',
    'classDistribution keys come from deltaClass and must sum to 1.0. Never include file paths or credentials.',
  ].join('\n');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function tryParseJsonObject(candidate: string): Record<string, unknown> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return undefined;
  }
  return isPlainRecord(parsed) ? parsed : undefined;
}

function findJsonObjectCandidate(text: string): Record<string, unknown> | undefined {
  const direct = tryParseJsonObject(text);
  if (direct) return direct;

  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first >= 0 && last > first) {
    const outer = tryParseJsonObject(text.slice(first, last + 1));
    if (outer) return outer;
  }

  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== '{') continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let j = i; j < text.length; j += 1) {
      const ch = text[j]!;
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          const parsed = tryParseJsonObject(text.slice(i, j + 1));
          if (parsed && Array.isArray(parsed.proposals)) return parsed;
          break;
        }
      }
    }
  }
  return undefined;
}

/**
 * Extract the model's returned JSON envelope WITHOUT stripping unknown or
 * forbidden fields (`modelId`, `promptVersion`, `state`, extra keys, etc.) so
 * downstream `validateSemanticResult` refuses them truthfully.
 */
export function extractUnstrippedSemanticEnvelope(
  text: string,
  request: BoundedHostDispatchRequest,
): Record<string, unknown> | undefined {
  const trimmed = text.trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const parsed = findJsonObjectCandidate(unfenced);
  if (!parsed) return undefined;
  if (!Array.isArray(parsed.proposals)) return undefined;

  return {
    proposalSchemaVersion: request.resultContract?.proposalSchemaVersion ?? PROPOSAL_SCHEMA_VERSION,
    capsuleId: request.capsuleId,
    capsuleDigest: request.capsuleDigest,
    jobId: request.jobId,
    projectId: request.projectId,
    evidenceId: request.capsule.source.evidenceId,
    sourceDigest: request.capsule.source.contentDigest,
    ...parsed,
  };
}

function buildRequestFromCapsule(capsule: SemanticCapsule): BoundedHostDispatchRequest {
  return {
    contractVersion: 'k2_transport/v1',
    capsuleId: capsule.capsuleId,
    capsuleDigest: capsule.capsuleDigest,
    jobId: capsule.source.jobId,
    projectId: capsule.projectId,
    leaseId: 'eval-lease',
    attempt: 1,
    operationIdempotencyKey: capsule.operationIdempotencyKey,
    capsule,
    resultContract: {
      proposalSchemaVersion: PROPOSAL_SCHEMA_VERSION,
      maxResultBytes: 64 * 1024,
    },
  };
}

function hasEmbeddedPathValue(value: unknown): boolean {
  if (typeof value === 'string') return EMBEDDED_MACHINE_PATH_RE.test(value);
  if (Array.isArray(value)) return value.some((item) => hasEmbeddedPathValue(item));
  if (value && typeof value === 'object') {
    return Object.values(value).some((nested) => hasEmbeddedPathValue(nested));
  }
  return false;
}

/**
 * Parse raw reply text unstripped and validate with `validateSemanticResult`,
 * mapping rejections cleanly to H1 telemetry categories.
 */
export function classifyAcpSemanticReply(
  text: string,
  capsule: SemanticCapsule,
  request?: BoundedHostDispatchRequest,
): ClassifiedAcpSemanticReply {
  const effectiveRequest = request ?? buildRequestFromCapsule(capsule);
  const envelope = extractUnstrippedSemanticEnvelope(text, effectiveRequest);
  if (!envelope) {
    return {
      ok: false,
      failureCategory: 'parse_failure',
      errors: [],
    };
  }

  const graded = validateSemanticResult(envelope, capsule);
  if (graded.ok) {
    return {
      ok: true,
      failureCategory: 'none',
      envelope,
      validated: graded.value,
      errors: [],
    };
  }

  let failureCategory: Exclude<H1ReplyFailureCategory, 'none'> = 'schema_invalid';
  if (graded.errors.some((e) => e.code === 'K2_CLASS_DISTRIBUTION_INVALID')) {
    failureCategory = 'bad_distribution_sum';
  } else if (
    graded.errors.some(
      (e) =>
        e.code === 'K2_FORBIDDEN_CONTENT'
        && (e.field?.endsWith('.statement') || e.message.includes('raw or path content')),
    )
    || hasEmbeddedPathValue(envelope)
  ) {
    failureCategory = 'embedded_path';
  } else if (
    graded.errors.some(
      (e) =>
        e.code === 'K2_FIELD_UNKNOWN'
        || (e.code === 'K2_FORBIDDEN_CONTENT' && e.message.includes('forbidden identity field')),
    )
  ) {
    failureCategory = 'unknown_key';
  }

  return {
    ok: false,
    failureCategory,
    envelope,
    errors: graded.errors,
  };
}

export function createAcpK2Adapter(options: CreateAcpK2AdapterOptions): K2SemanticAdapter {
  if (!isAcpK2HarnessKind(options?.kind)) {
    throw new Error('harness_unsupported');
  }
  const open = options.open
    ?? (() =>
      openK2AcpSession({
        kind: options.kind,
        cwd: options.cwd,
        model: options.model,
        timeoutMs: options.timeoutMs,
        env: options.env,
        spawner: options.spawner,
      }));
  const formatPrompt = options.formatPrompt ?? buildK2AcpPrompt;

  return {
    async dispatch(request: BoundedHostDispatchRequest) {
      if (isCompleteSemanticCapsule(request.capsule)) {
        const decision = prefilterSemanticCapsule(request.capsule, options.prefilterOptions);
        if (!decision.eligible) {
          return decision.noopReceipt;
        }
      } else {
        const rawSource = (request as {
          capsule?: { source?: { sizeBytes?: unknown; contentDigest?: unknown; evidenceId?: unknown } };
        }).capsule?.source;
        if (rawSource?.sizeBytes === 0 || rawSource?.contentDigest === EMPTY_CONTENT_SHA256) {
          return {
            contractVersion: 'k2_prefilter/v1',
            eligible: false,
            noopReason: 'empty_content',
            capsuleId: request.capsuleId,
            evidenceId: typeof rawSource.evidenceId === 'string' ? rawSource.evidenceId : '',
            contentDigest: typeof rawSource.contentDigest === 'string' ? rawSource.contentDigest : '',
            modelCalls: 0,
            proposals: [],
          };
        }
      }

      const promptText = formatPrompt(request);
      if (Buffer.byteLength(promptText, 'utf8') > MAX_K2_ACP_PROMPT_BYTES) {
        throw new Error('prompt_too_large');
      }

      const session = await open();
      try {
        const replyText = await session.prompt(promptText);
        const envelope = extractUnstrippedSemanticEnvelope(replyText, request);
        if (envelope === undefined) throw new Error('unreadable');
        return envelope;
      } finally {
        session.close();
      }
    },
  };
}
