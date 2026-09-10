import type { IncomingMessage, ServerResponse } from 'node:http';
import { ID_RE } from '../lib/lifecycle/contracts.js';
import { readJson } from '../lib/http/json.js';
import { resolveAdmittedStartExecution, type StartAdmissionOptions } from '../lib/integrations/host-control-admission.js';
import { buildClaudeStartIntent } from '../lib/integrations/claude-host-control-adapter.js';
import { isNativeAdmissionPath } from '../lib/integrations/host-endpoint-startup.js';

const VERSION = 'nous_local_host/v1';
export type NativeAdmissionContext = StartAdmissionOptions & {
  activeProjectId: string;
  activeSessionId: string;
  maxBodyBytes: number;
};

/** Called only after native bearer auth and trusted session/project resolution. */
export async function routeNativeAdmission(req: IncomingMessage, res: ServerResponse, ctx: NativeAdmissionContext): Promise<boolean> {
  if (!isNativeAdmissionPath(req.url ?? '')) return false;
  const respond = (reason?: string) => {
    const text = JSON.stringify({ contractVersion: VERSION, status: reason ? 'refused' : 'admitted', ...(reason ? { reason } : {}) });
    // The Rust reader requires Content-Length; never stream a chunked reply.
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)), 'Cache-Control': 'no-store' });
    res.end(text);
    return true;
  };
  if (req.method !== 'POST') return respond('not_admitted');
  let value: unknown;
  try { value = await readJson(req, Math.min(ctx.maxBodyBytes, 4096)); } catch { return respond('not_admitted'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return respond('not_admitted');
  const body = value as Record<string, unknown>;
  if (body.contractVersion !== VERSION || Object.keys(body).length !== 4
    || !['projectId', 'sessionId', 'executionId'].every(key => typeof body[key] === 'string' && ID_RE.test(body[key] as string))) return respond('not_admitted');
  if (!ctx.activeProjectId || !ctx.activeSessionId) return respond('not_admitted');
  if (body.projectId !== ctx.activeProjectId || body.sessionId !== ctx.activeSessionId) return respond('identity_mismatch');
  const identity = { projectId: ctx.activeProjectId, sessionId: ctx.activeSessionId, executionId: body.executionId as string };
  if (!ctx.composeTaskContext) return respond('context_incomplete');
  const result = await resolveAdmittedStartExecution(identity, ctx);
  if (!result.ok) {
    const reason = result.reason === 'context_unavailable' ? 'authority_unavailable'
      : result.reason === 'project_mismatch' || result.reason === 'session_mismatch' ? 'identity_mismatch'
        : result.reason === 'invalid_identity' || result.reason === 'execution_not_admitted' ? 'not_admitted' : result.reason;
    return respond(reason);
  }
  if (result.execution.state !== 'admitted') return respond('not_admitted');
  const intent = buildClaudeStartIntent(result.execution);
  if (!intent) return respond('context_incomplete');
  if (req.url!.endsWith('/resume')) return respond('resume_unavailable');
  // The current Rust response is admission-only. Until its transport carries
  // validated V2 bytes, never discard mandatory context and admit anyway.
  if (intent.schemaVersion === '2') return respond('context_incomplete');
  return respond();
}
