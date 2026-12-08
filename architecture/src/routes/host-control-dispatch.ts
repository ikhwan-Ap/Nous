/**
 * H0 `/api/host-control` dispatch seam.
 *
 * Scope is server-owned on every request: the project id comes from the active
 * slug's DURABLE registered lifecycle identity and the session from the
 * request's already-resolved bound session token, so a request body can name
 * neither. No outbound host adapter is bound in web/dev yet, so the service
 * advertises fail-closed capabilities rather than pretending a host is
 * reachable.
 *
 * Extracted from architecture/src/server.ts (US-12a).
 */
import type { IncomingMessage, ServerResponse } from 'http';
import { composeMandatoryTaskProjection } from '../lib/context/mandatory-task-projection.js';
import type { CompiledContextCache } from '../lib/context/compiled-context-cache.js';
import { projectRoot } from '../lib/core/domain.js';
import type { ServerEnv } from '../lib/core/runtime-config.js';
import { appendNousEvent, withNousEventClient } from '../lib/events/index.js';
import {
  createHostControlService,
  type HostControlServiceOptions,
} from '../lib/integrations/host-control-adapter.js';
import type { StartReadiness } from '../lib/integrations/native-start-readiness.js';
import { resolveOrientationKnowledgeOverview } from '../lib/knowledge/orientation-overview.js';
import { resolveRegisteredLifecycleProjectId } from '../lib/lifecycle/project-identity.js';
import { createCanonicalExecutionResolver } from '../lib/persistence/host-control-executions.js';
import type { ResolvedSessionProject } from '../lib/server/session-project-binding.js';
import { routeAcpActivity, type PostTurnTrigger } from './acp-activity-routes.js';
import { routeDesktopSessionStart } from './desktop-session-routes.js';
import { routeHostControl } from './host-control-routes.js';
import { routeNativeAdmission, routeNativeStartContext } from './native-admission-routes.js';
import { routeNativeStartReadiness } from './native-start-readiness-route.js';

export interface HostControlDispatchContext {
  env: ServerEnv;
  allowedOrigins: string[];
  maxBodyBytes: number;
  requestSession: ResolvedSessionProject;
  requestProject: string;
  taskContextCache: CompiledContextCache;
  startReadiness: StartReadiness;
  postTurnProjection: PostTurnTrigger;
}

export async function routeHostControlDispatch(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: HostControlDispatchContext,
): Promise<boolean> {
  if (!(req.url || '').startsWith('/api/host-control')) return false;

  const {
    env,
    allowedOrigins: ALLOWED_ORIGINS,
    maxBodyBytes: MAX_BODY_BYTES,
    requestSession,
    requestProject,
    taskContextCache,
    startReadiness,
    postTurnProjection,
  } = ctx;

  // Session scope is the BOUND session from the one resolution this request
  // already performed. Re-reading the raw `x-nous-session` header here would
  // resurrect a token that resolution may have just rejected as stale and pair
  // it with the server's default project — an unbound caller speaking under
  // trusted scope. `boundSessionToken` is null unless the token actually
  // resolved to this session's project, so a stale, missing, or mismatched
  // token fails closed instead.
  const sessionToken = requestSession.boundSessionToken ?? '';

  // Registered project identity is the durable authority: resolveLifecycle
  // ProjectId only answers for the one env-paired startup project, so a
  // registered non-default project would falsely fail host controls. The
  // registry-backed resolver serves every registered slug and stays fail-closed
  // for unregistered ones.
  //
  // Identity is only resolved when a bound session exists: without one there
  // is no scope to speak for, so the lookup is skipped rather than paired with
  // an unbound caller. GET /capabilities therefore also costs no query.
  const activeProjectId = sessionToken && env.NOUS_DATABASE_URL
    ? await withNousEventClient(
        (client) => resolveRegisteredLifecycleProjectId(requestProject, client, env),
        env.NOUS_DATABASE_URL,
      ).then((r) => (r.ok ? r.value : null))
    : null;

  const resolveCanonicalExecution = createCanonicalExecutionResolver({
    sessionId: sessionToken,
    databaseUrl: env.NOUS_DATABASE_URL,
  });
  const composeTaskContext: NonNullable<HostControlServiceOptions['composeTaskContext']> = (execution) => composeMandatoryTaskProjection({
    projectId: execution.projectId,
    planId: execution.taskContextIdentity?.planId ?? '',
    runId: execution.taskContextIdentity?.runId ?? '',
    bindingGeneration: execution.taskContextIdentity?.bindingGeneration ?? 0,
    capsuleDigest: execution.taskContextIdentity?.capsuleDigest ?? '',
    taskId: execution.taskId,
    capsuleId: execution.taskContextIdentity?.capsuleId ?? '',
    capsuleGeneration: execution.taskContextIdentity?.capsuleGeneration ?? 0,
    dependencyDigest: execution.taskContextIdentity?.dependencyDigest ?? '',
    databaseUrl: env.NOUS_DATABASE_URL,
  }, {
    cache: taskContextCache,
    registeredProjectSlug: requestProject,
    resolveKnowledgeOverview: (input) =>
      resolveOrientationKnowledgeOverview(input, { env: process.env }),
  });
  const nativeContext = {
    maxBodyBytes: MAX_BODY_BYTES,
    activeProjectId: activeProjectId ?? '',
    activeSessionId: sessionToken,
    // The registered project's own directory. The host launches the CLI here so
    // the project's hooks are found; started anywhere else it collects no task
    // context while still looking like a healthy session. Read from the
    // registry, never from the request.
    activeProjectRoot: projectRoot(requestProject),
    resolveCanonicalExecution,
    composeTaskContext,
    // A delivered pickup is the correlated startup observation: only a CLI this
    // host spawned can reach that route, so the collection proves the process
    // launched and ran its SessionStart hook. The host reads it back below and
    // promotes its owned process to ready on that evidence.
    onStartContextDelivered: (executionId: string) => { startReadiness.record(executionId); },
  };
  // Creation is lifecycle authority, not a launch: it registers the one
  // execution the pane can subsequently ask this same admission/context
  // boundary to resolve. Exact native-only route; empty caller body.
  if (await routeDesktopSessionStart(req, res, {
    maxBodyBytes: MAX_BODY_BYTES,
    activeProjectId: activeProjectId ?? '',
    activeSessionId: sessionToken,
    databaseUrl: env.NOUS_DATABASE_URL,
  })) return true;
  if (await routeNativeAdmission(req, res, nativeContext)) return true;
  // The host's own readiness read. Not in the desktop read set: taking the
  // signal consumes it, so a renderer that could reach it would steal the one
  // observation the host needs.
  if (routeNativeStartReadiness(req, res, { readiness: startReadiness })) return true;
  // Start-context pickup: the same scope, the same resolver, the same composer.
  // Reusing this context is what keeps the pickup from becoming a second,
  // weaker way to reach the mandatory floor.
  if (await routeNativeStartContext(req, res, nativeContext)) return true;
  if (await routeAcpActivity(req, res, {
    maxBodyBytes: MAX_BODY_BYTES,
    activeProjectId: activeProjectId ?? '',
    activeSessionId: sessionToken,
    appendHostEvent: (event) => appendNousEvent(event, { databaseUrl: env.NOUS_DATABASE_URL }),
    onTurnCompleted: () => { postTurnProjection.schedule(); },
  })) return true;
  if (await routeHostControl(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    maxBodyBytes: MAX_BODY_BYTES,
    activeProjectId: activeProjectId ?? '',
    activeSessionId: sessionToken,
    resolveCanonicalExecution,
    appendHostEvent: (event) => appendNousEvent(event, { databaseUrl: env.NOUS_DATABASE_URL }),
    service: createHostControlService({ resolveCanonicalExecution, composeTaskContext }),
  })) return true;
  return false;
}
