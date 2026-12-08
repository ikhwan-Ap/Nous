/**
 * Route-context adapter factories for the Nous HTTP server's typed RouteHandler table.
 *
 * Extracted from architecture/src/server.ts (US-12a).
 */
import type { IncomingMessage, ServerResponse } from 'http';
import { getWorkspaceSession, initWorkspaceSession, switchProject as switchWorkspaceProject } from '../conversation/workspace-state.js';
import { isKnownProject, listKnownProjects, projectLabel, projectProfile } from '../core/domain.js';
import { DEFAULTS, type ServerEnv } from '../core/runtime-config.js';
import { runtimeLabel, runtimeMode, runtimeStateSummary } from '../core/runtime-state.js';
import { withNousEventClient } from '../events/index.js';
import { acknowledgeAlertById, acknowledgeAlertsBulk, createAlert, listAlerts } from '../reporting/alerts.js';
import {
  buildProjectImportFromPath,
  detectProjectStack,
  projectsRoot,
  readAuditEvents,
  riskLogs,
  sessions as listControlRoomSessions,
  validateAuditEvent,
  validateProjectImport,
  validateProjectPathImport,
  writeAuditEvent,
} from '../reporting/control-room.js';
import {
  dashboardEvidencePayload,
  dashboardPlansPayload,
  dashboardSettingsPayload,
  smokeSummaryPayload,
} from '../reporting/dashboard-payloads.js';
import { readImplementationEvents, recordImplementationEvent } from '../reporting/impl-events.js';
import {
  smokeChecklistSummary,
  smokeChecklistV2Payload,
  toggleSmokeChecklistItem,
  updateSmokeChecklistNotes,
  updateSmokeChecklistSignoff,
} from '../reporting/smoke-checklist.js';
import { getCodeIndex } from '../search/code-index.js';
import { buildMdIndex, resolveProjectRoot } from '../search/md-index.js';
import { searchSources, searchSourcesForTopic } from '../search/search.js';
import { sanitizePromptInjection } from '../security/redaction.js';
import { reconcileHighRisk } from '../tools/reconcile.js';
import { routeAlerts } from '../../routes/alerts-routes.js';
import { routeDashboard } from '../../routes/dashboard-routes.js';
import { routeGovernanceData } from '../../routes/governance-data-routes.js';
import { routeGovernance } from '../../routes/governance-routes.js';
import { routeNativeSession } from '../../routes/native-session-routes.js';
import { routeProjectImport } from '../../routes/project-import-routes.js';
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
  nousRepoRoot: string;
  configuredProjectSlug: string;
  allowedOrigins: string[];
  maxBodyBytes: number;
  maxMessageChars: number;
  trustProxy: boolean;
  sessionBindings: SessionProjectBindingStore;
  resolveSession: (
    req: IncomingMessage,
    body?: { sessionId?: unknown; source?: unknown; projectSlug?: unknown } | null,
    options?: { autoInit?: boolean },
  ) => Promise<ResolvedSession>;
  mutationRateLimited: (req: IncomingMessage) => boolean;
  controlRoomDbUnavailable: (err: unknown) => boolean;
  wantsDebug: (req: IncomingMessage) => boolean;
  listProjectsWithProfiles: (databaseUrl: string, nousRoot: string) => Promise<{
    projects: Array<Record<string, unknown>>;
    topicCountsAvailable: boolean;
  }>;
  importProjectAndPersistProfile: (
    databaseUrl: string,
    input: Parameters<typeof import('../reporting/control-room.js').importProject>[1],
  ) => ReturnType<typeof import('../reporting/control-room.js').importProject>;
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

export function createDashboardHandler(deps: ServerRouteFactoryDeps): RouteHandler {
  const { env, nousRepoRoot, allowedOrigins, maxBodyBytes, maxMessageChars, trustProxy } = deps;
  return (req, res, { requestProject }) => routeDashboard(req, res, {
    allowedOrigins,
    maxBodyBytes,
    activeProjectSlug: requestProject,
    defaultProjectSlug: DEFAULTS.PROJECT_SLUG,
    smokeSummaryPayload: (slug: string) => smokeSummaryPayload(slug, nousRepoRoot),
    smokeChecklistSummary,
    smokeChecklistV2Payload,
    toggleSmokeChecklistItem,
    updateSmokeChecklistNotes,
    updateSmokeChecklistSignoff,
    dashboardPlansPayload: () => dashboardPlansPayload(nousRepoRoot),
    dashboardEvidencePayload: () => dashboardEvidencePayload(nousRepoRoot),
    dashboardSettingsPayload: () => dashboardSettingsPayload({
      bind: env.NOUS_V2_BIND,
      port: env.NOUS_V2_PORT || DEFAULTS.V2_PORT,
      maxBodyBytes,
      maxMessageChars,
      trustProxy,
      authPolicy: 'default_deny_api_except_health',
      protectedPrefixes: ['/api/*'],
      activeProjectSlug: requestProject,
      knownProjects: listKnownProjects().map(p => typeof p === 'string' ? p : p.slug),
    }),
  });
}

export function createGovernanceDataHandler(deps: ServerRouteFactoryDeps): RouteHandler {
  const { env, allowedOrigins, maxBodyBytes, mutationRateLimited, controlRoomDbUnavailable, wantsDebug } = deps;
  return (req, res, { requestProject }) => routeGovernanceData(req, res, {
    allowedOrigins,
    maxBodyBytes,
    nousRoot: env.NOUS_ROOT,
    databaseUrl: env.NOUS_DATABASE_URL,
    activeProjectSlug: requestProject,
    defaultProjectSlug: DEFAULTS.PROJECT_SLUG,
    mutationRateLimited,
    controlRoomDbUnavailable,
    wantsDebug,
    listControlRoomSessions,
    validateAuditEvent,
    writeAuditEvent,
    readAuditEvents,
    resolveProjectRoot,
    buildMdIndex,
    recordImplementationEvent,
    readImplementationEvents,
    riskLogs,
    getCodeIndex,
    searchSourcesForTopic,
    searchSources,
    reconcileHighRisk,
    sanitizePromptInjection,
  });
}

export function createProjectImportHandler(deps: ServerRouteFactoryDeps): RouteHandler {
  const {
    env,
    allowedOrigins,
    maxBodyBytes,
    mutationRateLimited,
    controlRoomDbUnavailable,
    listProjectsWithProfiles,
    importProjectAndPersistProfile,
  } = deps;
  return (req, res, { requestProject }) => routeProjectImport(req, res, {
    allowedOrigins,
    maxBodyBytes,
    nousRoot: env.NOUS_ROOT,
    databaseUrl: env.NOUS_DATABASE_URL,
    activeProjectSlug: requestProject,
    mutationRateLimited,
    controlRoomDbUnavailable,
    projectLabel,
    detectProjectStack,
    listControlRoomProjects: listProjectsWithProfiles,
    projectsRoot,
    validateProjectImport,
    validateProjectPathImport,
    buildProjectImportFromPath,
    importProject: importProjectAndPersistProfile,
    writeAuditEvent,
  });
}

export function createAlertsHandler(deps: ServerRouteFactoryDeps): RouteHandler {
  const { env, allowedOrigins, maxBodyBytes } = deps;
  return (req, res, { requestProject }) => routeAlerts(req, res, {
    databaseUrl: env.NOUS_DATABASE_URL,
    activeProjectSlug: requestProject,
    maxBodyBytes,
    allowedOrigins,
    listAlerts,
    createAlert,
    acknowledgeAlertById,
    acknowledgeAlertsBulk,
    resolveProjectId: async (slug) => {
      if (!env.NOUS_DATABASE_URL) return null;
      const { withClient } = await import('../conversation/workspace-state.js');
      return withClient(env.NOUS_DATABASE_URL, async (client) => {
        const r = await client.query(`SELECT id FROM projects WHERE slug = $1`, [slug]);
        return (r.rows[0]?.id as string | undefined) ?? null;
      });
    },
  });
}
