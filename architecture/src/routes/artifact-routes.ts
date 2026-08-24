import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';

export interface ArtifactRoutesContext {
  allowedOrigins: string[];
  activeProjectSlug: string;
  listArtifacts: (filters: { projectSlug?: string; type?: string; state?: string; jobId?: string; limit?: number }) => Promise<unknown[]>;
  getArtifactDetail: (id: string, projectSlug: string) => Promise<unknown | null>;
}

function json(req: IncomingMessage, res: ServerResponse, ctx: ArtifactRoutesContext, status: number, payload: unknown) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json' }));
  res.end(JSON.stringify(payload));
}

export async function routeArtifacts(req: IncomingMessage, res: ServerResponse, ctx: ArtifactRoutesContext): Promise<boolean> {
  const path = req.url || '';

  if (req.method === 'GET' && path.startsWith('/api/artifacts/')) {
    try {
      const id = decodeURIComponent(path.slice('/api/artifacts/'.length).split('?')[0]);
      // Scope comes from the server's active project, never the URL/query: a
      // caller must not be able to select which project's evidence it reads.
      const artifact = await ctx.getArtifactDetail(id, ctx.activeProjectSlug);
      if (!artifact) {
        json(req, res, ctx, 404, { error: { message: 'artifact not found' } });
        return true;
      }
      json(req, res, ctx, 200, artifact);
    } catch (err) {
      json(req, res, ctx, 500, { error: { message: err instanceof Error ? err.message : String(err) } });
    }
    return true;
  }

  if (req.method === 'GET' && path.startsWith('/api/artifacts')) {
    try {
      const url = new URL(path, 'http://localhost');
      // Scope comes from the server's active project, never the URL/query -- the
      // same rule the detail read already follows. A `projectSlug`/`project`
      // query is accepted by the URL parser but deliberately ignored here.
      const artifacts = await ctx.listArtifacts({
        projectSlug: ctx.activeProjectSlug,
        type: url.searchParams.get('type') ?? undefined,
        state: url.searchParams.get('state') ?? undefined,
        jobId: url.searchParams.get('job_id') ?? undefined,
        limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : undefined,
      });
      json(req, res, ctx, 200, { artifacts, count: artifacts.length });
    } catch (err) {
      json(req, res, ctx, 500, { error: { message: err instanceof Error ? err.message : String(err) } });
    }
    return true;
  }

  return false;
}
