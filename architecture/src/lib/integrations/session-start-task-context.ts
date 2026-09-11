import { get } from 'node:http';
import { ID_RE } from '../lifecycle/contracts.js';
import { buildClaudeStartIntent, type ClaudeStartIntent } from './claude-host-control-adapter.js';
import { readHostEndpointHandoff, type HostEndpointHandoff } from './host-endpoint-handoff.js';
import { makeSafeFallbackContext, parseOrientationCliArgs } from './session-start-orientation.js';

// Wire envelope includes accounting and identity outside the compiler's 256 KiB
// record ceiling. Both the buffered response and its total lifetime are capped.
const MAX_RESPONSE_BYTES = 512 * 1024;
const PICKUP_DEADLINE_MS = 2000;
type CliResult = { exitCode: number; stdout: string; stderr: string };
type Identity = { projectId: string; sessionId: string; executionId: string };
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function exact(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function output(context: string): CliResult {
  return { exitCode: 0, stderr: '', stdout: JSON.stringify({
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context },
  }) };
}

function fetchContext(endpoint: HostEndpointHandoff, identity: Identity): Promise<unknown> {
  return new Promise(resolve => {
    let settled = false;
    const finish = (value: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    // Node's HTTP client never follows redirects. Credentials stay on this one
    // loopback request; even an HTTP Location cannot choose another destination.
    const req = get({ hostname: endpoint.bind, port: endpoint.port,
      path: `/api/host-control/start-context?executionId=${encodeURIComponent(identity.executionId)}`,
      headers: { Authorization: `Bearer ${endpoint.token}`, 'X-Nous-Session': identity.sessionId },
    }, res => {
      if (res.statusCode !== 200) { finish(null); res.destroy(); return; }
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_RESPONSE_BYTES) { finish(null); res.destroy(); return; }
        chunks.push(chunk);
      });
      res.on('error', () => finish(null));
      res.on('aborted', () => finish(null));
      res.on('end', () => {
        try { finish(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { finish(null); }
      });
    });
    const timer = setTimeout(() => { finish(null); req.destroy(); }, PICKUP_DEADLINE_MS);
    req.on('error', () => finish(null));
  });
}

/** Validate delivered bytes, not authority. Live authority was resolved by the
 * authenticated server. The existing final outbound validator also checks the
 * metadata floor/digest/accounting here; no database or model is consulted. */
function validateIntent(reply: unknown, identity: Identity): ClaudeStartIntent | null {
  if (!object(reply) || !exact(reply, ['contractVersion', 'status', 'intent'])
    || reply.contractVersion !== 'nous_local_host/v1' || reply.status !== 'admitted'
    || !object(reply.intent)) return null;
  const intent = reply.intent;
  if (!exact(intent, ['schemaVersion', 'projectId', 'sessionId', 'executionId', 'taskId', 'hostCapsuleDigest', 'taskContext'])
    || intent.schemaVersion !== '2' || intent.projectId !== identity.projectId
    || intent.sessionId !== identity.sessionId || intent.executionId !== identity.executionId
    || typeof intent.taskId !== 'string' || typeof intent.hostCapsuleDigest !== 'string'
    || !object(intent.taskContext) || !object(intent.taskContext.compiled)) return null;
  const taskContext = intent.taskContext as Extract<ClaudeStartIntent, { schemaVersion: '2' }>['taskContext'];
  const compiled = taskContext.compiled;
  return buildClaudeStartIntent({ ...identity, taskId: intent.taskId, state: 'admitted', taskContext,
    taskContextIdentity: {
      capsuleId: compiled.capsuleId, capsuleDigest: intent.hostCapsuleDigest,
      capsuleGeneration: compiled.capsuleGeneration, dependencyDigest: compiled.dependencyDigest,
    },
  });
}

/** Null means the ordinary orientation path owns this hook. A correlated fresh
 * launch instead delivers all validated task metadata or a safe fallback. */
export async function runSessionStartTaskContextCli(
  rawStdin: string, argv: string[], env: Record<string, string | undefined>,
): Promise<CliResult | null> {
  if (env.NOUS_START_EXECUTION_ID === undefined) return null;
  const fallback = () => output(makeSafeFallbackContext('context_incomplete'));
  try {
    const input: unknown = JSON.parse(rawStdin);
    if (!object(input)) return fallback();
    if (input.hook_event_name !== 'SessionStart') return null;
    if (input.source !== 'startup') return fallback();
    const { NOUS_START_PROJECT_ID: projectId, NOUS_START_SESSION_ID: sessionId, NOUS_START_EXECUTION_ID: executionId } = env;
    if (![projectId, sessionId, executionId].every(id => typeof id === 'string' && ID_RE.test(id))) return fallback();
    const parsed = parseOrientationCliArgs(argv, env);
    if (!parsed.ok || (parsed.options.projectId && parsed.options.projectId !== projectId)) return fallback();
    const endpoint = readHostEndpointHandoff(env.LOCALAPPDATA?.trim() || undefined);
    if (!endpoint) return fallback();
    const identity = { projectId: projectId!, sessionId: sessionId!, executionId: executionId! };
    const intent = validateIntent(await fetchContext(endpoint, identity), identity);
    return intent?.schemaVersion === '2' ? output(JSON.stringify(intent)) : fallback();
  } catch {
    // Neither endpoint secrets nor errors (including malformed reply bytes)
    // enter hook output, logs, or durable lifecycle state.
    return fallback();
  }
}
