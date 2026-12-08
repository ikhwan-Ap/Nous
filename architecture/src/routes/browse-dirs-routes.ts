import type { IncomingMessage, ServerResponse } from 'http';
import { existsSync, readdirSync, realpathSync, statSync, type Dirent } from 'fs';
import { isAbsolute, relative, resolve } from 'path';
import { corsHeaders } from '../lib/http/cors.js';

function projectsRoot(nousRoot: string): string {
  return resolve(process.env.NOUS_PROJECTS_ROOT || resolve(nousRoot, '..', '..'));
}

export interface BrowseDirsRouteContext {
  allowedOrigins: string[];
  nousRoot: string;
  readdirSync?: (path: string, options: { withFileTypes: true }) => Dirent[];
}

function json(req: IncomingMessage, res: ServerResponse, ctx: BrowseDirsRouteContext, status: number, payload: unknown) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json' }));
  res.end(JSON.stringify(payload));
}

function isOutsideRoot(rel: string): boolean {
  return rel.startsWith('..') || isAbsolute(rel);
}

export async function routeBrowseDirs(req: IncomingMessage, res: ServerResponse, ctx: BrowseDirsRouteContext): Promise<boolean> {
  if (!(req.method === 'GET' && req.url && (req.url === '/api/browse-dirs' || req.url.startsWith('/api/browse-dirs?')))) return false;
  try {
    const url = new URL(req.url, 'http://localhost');
    const requestedPath = url.searchParams.get('path') || '';
    if (requestedPath.includes('\0')) {
      json(req, res, ctx, 400, { error: 'path must be an existing directory' });
      return true;
    }
    const workspaceRoot = projectsRoot(ctx.nousRoot);
    if (!existsSync(workspaceRoot)) {
      json(req, res, ctx, 400, { error: 'path must be an existing directory' });
      return true;
    }
    const realRoot = realpathSync(workspaceRoot);
    const target = requestedPath ? resolve(workspaceRoot, requestedPath) : workspaceRoot;
    const resolved = resolve(target);
    const lexicalRel = relative(workspaceRoot, resolved);
    if (isOutsideRoot(lexicalRel)) {
      json(req, res, ctx, 403, { error: 'path must be inside projects root' });
      return true;
    }
    if (!existsSync(resolved)) {
      json(req, res, ctx, 400, { error: 'path must be an existing directory' });
      return true;
    }
    const realTarget = realpathSync(resolved);
    const rel = relative(realRoot, realTarget);
    if (isOutsideRoot(rel)) {
      json(req, res, ctx, 403, { error: 'path must be inside projects root' });
      return true;
    }
    if (!statSync(realTarget).isDirectory()) {
      json(req, res, ctx, 400, { error: 'path must be an existing directory' });
      return true;
    }
    const readDir = ctx.readdirSync ?? readdirSync;
    const entries = readDir(realTarget, { withFileTypes: true })
      .filter((d) => {
        if (d.name.startsWith('.') || d.name === 'node_modules') return false;
        if (!d.isDirectory() && !d.isSymbolicLink()) return false;
        const entryPath = resolve(realTarget, d.name);
        try {
          const entryReal = realpathSync(entryPath);
          const entryRel = relative(realRoot, entryReal);
          if (isOutsideRoot(entryRel)) return false;
          return d.isDirectory() || statSync(entryReal).isDirectory();
        } catch {
          return false;
        }
      })
      .map((d) => d.name)
      .sort();
    const parent = rel && rel !== '.' ? relative(realRoot, resolve(realTarget, '..')) : null;
    json(req, res, ctx, 200, {
      current: (rel || '.').replace(/\\/g, '/'),
      parent: parent && !isOutsideRoot(parent) ? parent.replace(/\\/g, '/') : null,
      entries,
    });
  } catch {
    json(req, res, ctx, 500, { error: 'directory_browse_failed' });
  }
  return true;
}
