import type { IncomingMessage, ServerResponse } from 'node:http';
import { readJson } from '../lib/http/json.js';
import { ID_RE } from '../lib/lifecycle/contracts.js';
import { REGISTERED_SLUG_RE } from '../lib/lifecycle/project-identity.js';
import { isNativeSessionPath } from '../lib/integrations/host-endpoint-startup.js';

interface NativeSession {
  sessionToken: string;
  activeProject: string;
  projectId: string | null;
}
export interface NativeSessionContext {
  configuredProject: string;
  sessionToken: string;
  maxBodyBytes: number;
  lookupSession: (token: string) => Promise<NativeSession | null>;
  registeredProjectId: (slug: string) => Promise<string | null>;
  initSession: (slug: string) => Promise<NativeSession>;
}

// Authentication is enforced by server.ts before routing. This is a dedicated
// native POST, not a side effect of a renderer GET or a project-switch proxy.
export async function routeNativeSession(req: IncomingMessage, res: ServerResponse, ctx: NativeSessionContext): Promise<boolean> {
  if (!isNativeSessionPath(req.url ?? '')) return false;
  const respond = (status: number, body: object) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)), 'Cache-Control': 'no-store' });
    res.end(text);
    return true;
  };
  if (req.method !== 'POST') return respond(405, { reason: 'unsupported_operation' });
  let body: unknown;
  try { body = await readJson(req, Math.min(ctx.maxBodyBytes, 4096)); }
  catch { return respond(400, { reason: 'not_admitted' }); }
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) {
    return respond(400, { reason: 'not_admitted' });
  }
  if (ctx.sessionToken && !ID_RE.test(ctx.sessionToken)) return respond(400, { reason: 'identity_mismatch' });
  try {
    const existing = ctx.sessionToken ? await ctx.lookupSession(ctx.sessionToken) : null;
    // A stale supplied identity is not permission to silently switch projects.
    if (ctx.sessionToken && !existing) return respond(409, { reason: 'not_admitted' });
    const slug = existing?.activeProject ?? ctx.configuredProject;
    if (!REGISTERED_SLUG_RE.test(slug)) return respond(503, { reason: 'authority_unavailable' });
    const projectId = await ctx.registeredProjectId(slug);
    if (!projectId) return respond(503, { reason: 'authority_unavailable' });
    const session = existing ?? await ctx.initSession(slug);
    if (!ID_RE.test(session.sessionToken) || session.projectId !== projectId || session.activeProject !== slug
      || (existing && session.sessionToken !== ctx.sessionToken)) {
      return respond(503, { reason: 'authority_unavailable' });
    }
    // The initializer can return a slug even when it inserted project_id=NULL.
    // Only a subsequent durable lookup proves the binding survives this call.
    const durable = await ctx.lookupSession(session.sessionToken);
    if (!durable || durable.projectId !== projectId || durable.activeProject !== slug
      || durable.sessionToken !== session.sessionToken) {
      return respond(503, { reason: 'authority_unavailable' });
    }
    return respond(200, { projectSlug: slug, sessionToken: session.sessionToken });
  } catch {
    return respond(503, { reason: 'authority_unavailable' });
  }
}
