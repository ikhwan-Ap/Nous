import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';

export interface ArtifactRoutesContext {
  allowedOrigins: string[];
  activeProjectSlug: string;
  listArtifacts: (filters: { projectSlug?: string; type?: string; state?: string; jobId?: string; limit?: number }) => Promise<unknown[]>;
  getArtifactDetail: (id: string) => Promise<unknown | null>;
  canPromoteToKnowledge: (id: string) => Promise<{ promotable: boolean; reason?: string; state?: string; expiresAt?: string }>;
  promoteToKnowledge: (id: string, projectId: string) => Promise<{ ok: boolean; knowledgeId?: string; reason?: string }>;
  resolveProjectIdForArtifact: (artifactId: string, fallbackProjectSlug: string) => Promise<string | null>;
}

function json(req: IncomingMessage, res: ServerResponse, ctx: ArtifactRoutesContext, status: number, payload: unknown) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json' }));
  res.end(JSON.stringify(payload));
}

export async function routeArtifacts(req: IncomingMessage, res: ServerResponse, ctx: ArtifactRoutesContext): Promise<boolean> {
  const path = req.url || '';

  if (req.method === 'POST' && /^\/api\/artifacts\/[^/]+\/promote$/.test(path)) {
    try {
      const id = decodeURIComponent(path.slice('/api/artifacts/'.length, -'/promote'.length));
      const check = await ctx.canPromoteToKnowledge(id);
      if (!check.promotable) {
        json(req, res, ctx, 400, { error: { message: `cannot promote: ${check.reason}`, state: check.state, expiresAt: check.expiresAt } });
        return true;
      }
      const projectId = await ctx.resolveProjectIdForArtifact(id, ctx.activeProjectSlug);
      if (!projectId) {
        json(req, res, ctx, 503, { error: { message: 'project not resolved or DB unavailable' } });
        return true;
      }
      const result = await ctx.promoteToKnowledge(id, projectId);
      if (!result.ok) {
        json(req, res, ctx, 400, { error: { message: `promote failed: ${result.reason}` } });
        return true;
      }
      json(req, res, ctx, 200, { ok: true, knowledgeId: result.knowledgeId, artifactId: id });
    } catch (err) {
      json(req, res, ctx, 500, { error: { message: err instanceof Error ? err.message : String(err) } });
    }
    return true;
  }

  if (req.method === 'GET' && path.startsWith('/api/artifacts/')) {
    try {
      const id = decodeURIComponent(path.slice('/api/artifacts/'.length).split('?')[0]);
      const artifact = await ctx.getArtifactDetail(id);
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
      const artifacts = await ctx.listArtifacts({
        projectSlug: url.searchParams.get('project') ?? undefined,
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
