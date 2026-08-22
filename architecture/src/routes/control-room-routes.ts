import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';

export interface ControlRoomRouteContext {
  allowedOrigins: string[];
  nousRoot: string;
  databaseUrl: string;
  activeProjectSlug: string;
  n8nBaseUrl: string;
  n8nApiKey?: string;
  n8nStatusCache: { at: number; ttlMs: number; value: null | object };
  controlRoomHealth: (nousRoot: string, projectSlug: string, databaseUrl: string) => unknown;
  backupStatus: (nousRoot: string) => unknown;
  controlRoomDbUnavailable: (err: unknown) => boolean;
}

function json(req: IncomingMessage, res: ServerResponse, ctx: ControlRoomRouteContext, status: number, payload: unknown, extra: Record<string, string> = {}) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json', ...extra }));
  res.end(JSON.stringify(payload));
}

export async function routeControlRoom(req: IncomingMessage, res: ServerResponse, ctx: ControlRoomRouteContext): Promise<boolean> {
  const path = req.url || '';

  if (req.method === 'GET' && path === '/api/control-room/health') {
    try {
      json(req, res, ctx, 200, { ...(ctx.controlRoomHealth(ctx.nousRoot, ctx.activeProjectSlug, ctx.databaseUrl) as object), backup: ctx.backupStatus(ctx.nousRoot) });
    } catch {
      // Stable code only: a failed inspection is never reported as a healthy control room.
      json(req, res, ctx, 503, { state: 'unavailable', reason: 'health_read_failed' });
    }
    return true;
  }

  if (req.method === 'GET' && path === '/api/n8n/status') {
    try {
      const now = Date.now();
      if (ctx.n8nStatusCache.value && now - ctx.n8nStatusCache.at < ctx.n8nStatusCache.ttlMs) {
        json(req, res, ctx, 200, ctx.n8nStatusCache.value, { 'X-Cache': 'HIT' });
        return true;
      }

      const ac = new AbortController();
      const timeout = setTimeout(() => ac.abort(), 5000);
      let n8nOnline = false;
      try {
        const h = await fetch(`${ctx.n8nBaseUrl}/healthz`, { signal: ac.signal });
        n8nOnline = h.ok;
      } catch { n8nOnline = false; }

      type WorkflowMeta = { id: string; name: string; active: boolean; updatedAt?: string };
      let workflows: WorkflowMeta[] = [];
      let workflowsError: string | null = null;
      if (n8nOnline && ctx.n8nApiKey) {
        try {
          const w = await fetch(`${ctx.n8nBaseUrl}/api/v1/workflows`, {
            headers: { 'X-N8N-API-KEY': ctx.n8nApiKey, Accept: 'application/json' },
            signal: ac.signal,
          });
          if (w.ok) {
            const json = await w.json() as { data?: WorkflowMeta[] };
            workflows = Array.isArray(json.data) ? json.data : [];
          } else {
            workflowsError = `workflows API ${w.status}`;
          }
        } catch (err) {
          workflowsError = err instanceof Error ? err.message : String(err);
        }
      } else if (n8nOnline && !ctx.n8nApiKey) {
        workflowsError = 'N8N_API_KEY not set';
      }
      clearTimeout(timeout);

      const expected = ['control-room-intake', 'metrics-monitor', 'risk-audit-ledger', 'security-health-ops', 'project-onboarding'];
      const workflowNames = workflows.map((w) => w.name.toLowerCase());
      const missing = expected.filter((slug) => !workflowNames.some((name) => name.includes(slug)));
      const body = {
        n8nOnline,
        apiKeyConfigured: Boolean(ctx.n8nApiKey),
        totalWorkflows: workflows.length,
        activeWorkflows: workflows.filter((w) => w.active).length,
        inactiveWorkflows: workflows.filter((w) => !w.active).length,
        expectedWorkflows: expected,
        missingWorkflows: missing,
        workflows: workflows.map((w) => ({ id: w.id, name: w.name, active: w.active, updatedAt: w.updatedAt ?? null })),
        workflowsError,
        checkedAt: new Date().toISOString(),
      };
      ctx.n8nStatusCache.value = body;
      ctx.n8nStatusCache.at = now;
      json(req, res, ctx, n8nOnline ? 200 : 503, body, { 'X-Cache': 'MISS' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (ctx.controlRoomDbUnavailable(err)) {
        json(req, res, ctx, 200, { n8nOnline: false, warning: msg });
      } else {
        json(req, res, ctx, 503, { error: { message: msg } });
      }
    }
    return true;
  }

  return false;
}
