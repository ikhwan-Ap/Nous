import type { IncomingMessage, ServerResponse } from 'http';
import { existsSync, readdirSync, statSync } from 'fs';
import { isAbsolute, relative, resolve } from 'path';
import { corsHeaders } from '../lib/http/cors.js';
import { projectsRoot } from '../lib/reporting/control-room.js';

export interface BrowseDirsRouteContext {
  allowedOrigins: string[];
  hermesRoot: string;
}

function json(req: IncomingMessage, res: ServerResponse, ctx: BrowseDirsRouteContext, status: number, payload: unknown) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json' }));
  res.end(JSON.stringify(payload));
}

export async function routeBrowseDirs(req: IncomingMessage, res: ServerResponse, ctx: BrowseDirsRouteContext): Promise<boolean> {
  if (!(req.method === 'GET' && req.url && req.url.startsWith('/api/browse-dirs'))) return false;
  try {
    const url = new URL(req.url, 'http://localhost');
    const requestedPath = url.searchParams.get('path') || '';
    const workspaceRoot = projectsRoot(ctx.hermesRoot);
    const target = requestedPath ? resolve(workspaceRoot, requestedPath) : workspaceRoot;
    const resolved = resolve(target);
    const rel = relative(workspaceRoot, resolved);
    if (rel.startsWith('..') || isAbsolute(rel)) {
      json(req, res, ctx, 403, { error: 'path must be inside projects root' });
      return true;
    }
    if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
      json(req, res, ctx, 400, { error: 'path must be an existing directory' });
      return true;
    }
    const entries = readdirSync(resolved, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && d.name !== 'node_modules')
      .map((d) => d.name)
      .sort();
    const parent = rel && rel !== '.' ? relative(workspaceRoot, resolve(resolved, '..')) : null;
    json(req, res, ctx, 200, {
      current: (rel || '.').replace(/\\/g, '/'),
      parent: parent && !parent.startsWith('..') ? parent.replace(/\\/g, '/') : null,
      entries,
      workspaceRoot,
    });
  } catch (err) {
    json(req, res, ctx, 500, { error: err instanceof Error ? err.message : String(err) });
  }
  return true;
}
