/**
 * Route-context adapter factories for the Nous HTTP server's typed RouteHandler table.
 *
 * Extracted from architecture/src/server.ts (US-12a).
 */
import type { IncomingMessage, ServerResponse } from 'http';
import { getWorkspaceSession, initWorkspaceSession, switchProject as switchWorkspaceProject } from '../conversation/workspace-state.js';
import { isKnownProject, listKnownProjects, projectLabel, projectProfile } from '../core/domain.js';
import type { ServerEnv } from '../core/runtime-config.js';
import { runtimeLabel, runtimeMode, runtimeStateSummary } from '../core/runtime-state.js';
import { withNousEventClient } from '../events/index.js';
import { routeGovernance } from '../../routes/governance-routes.js';
import { routeNativeSession } from '../../routes/native-session-routes.js';
import type { ResolvedSessionProject, SessionProjectBindingStore } from './session-project-binding.js';
import { extractSessionToken, inferEventSource, type ResolvedSession } from './session-resolution.js';

export interface RouteDispatchContext {
  requestSession: ResolvedSessionProject;
  requestProject: string;
  nativeAuthorized?: boolean;
}

export type RouteHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  ctx: RouteDispatchContext,
) => boolean | Promise<boolean>;

export interface ServerRouteFactoryDeps {
  env: ServerEnv;
  configuredProjectSlug: string;
  allowedOrigins: string[];
  maxBodyBytes: number;
  sessionBindings: SessionProjectBindingStore;
  resolveSession: (
    req: IncomingMessage,
    body?: { sessionId?: unknown; source?: unknown; projectSlug?: unknown } | null,
    options?: { autoInit?: boolean },
  ) => Promise<ResolvedSession>;
}

export function createNativeSessionHandler(deps: ServerRouteFactoryDeps): RouteHandler {
  const { env, configuredProjectSlug, maxBodyBytes } = deps;
  return (req, res) => routeNativeSession(req, res, {
    configuredProject: configuredProjectSlug,
    sessionToken: extractSessionToken(req) ?? '',
    maxBodyBytes,
    lookupSession: async (token) => {
      if (!env.NOUS_DATABASE_URL) throw new Error('database_unavailable');
      return getWorkspaceSession(token, env.NOUS_DATABASE_URL);
    },
    registeredProjectId: async (slug) => {
      if (!isKnownProject(slug) || !env.NOUS_DATABASE_URL) return null;
      const result = await withNousEventClient(async (client) => {
        const rows = await client.query('SELECT id FROM projects WHERE slug = $1', [slug]);
        return typeof rows.rows[0]?.id === 'string' ? rows.rows[0].id : null;
      }, env.NOUS_DATABASE_URL);
      return result.ok ? result.value : null;
    },
    initSession: async (slug) => {
      if (!env.NOUS_DATABASE_URL) throw new Error('database_unavailable');
      return initWorkspaceSession({
        databaseUrl: env.NOUS_DATABASE_URL,
        source: 'cli',
        projectSlug: slug,
        nousRoot: env.NOUS_ROOT,
      });
    },
  });
}

export function createGovernanceHandler(deps: ServerRouteFactoryDeps): RouteHandler {
  const { env, configuredProjectSlug, allowedOrigins, maxBodyBytes, sessionBindings, resolveSession } = deps;
  return (req, res) => routeGovernance(req, res, {
    allowedOrigins,
    databaseUrl: env.NOUS_DATABASE_URL,
    nousRoot: env.NOUS_ROOT,
    defaultProjectSlug: configuredProjectSlug,
    maxBodyBytes,
    sessionBindings,
    lookupWorkspaceSession: (token, databaseUrl) => getWorkspaceSession(token, databaseUrl),
    initWorkspaceSession: async (slug) => {
      const session = await initWorkspaceSession({
        databaseUrl: env.NOUS_DATABASE_URL,
        source: inferEventSource(req, null),
        projectSlug: slug,
        nousRoot: env.NOUS_ROOT,
      });
      return { sessionToken: session.sessionToken, activeProject: session.activeProject };
    },
    projectProfile,
    runtimeStateSummary,
    runtimeLabel,
    runtimeMode,
    projectLabel,
    listKnownProjects,
    isKnownProject,
    resolveSession,
    switchWorkspaceProject,
    extractSessionToken,
  });
}
