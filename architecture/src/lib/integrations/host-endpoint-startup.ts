import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import { isAuthorized } from '../security/auth.js';
import { removeHostEndpointHandoff, writeHostEndpointHandoff } from './host-endpoint-handoff.js';

export function isNativeSessionPath(path: string): boolean {
  return path === '/api/host-control/session/bootstrap';
}

/**
 * The renderer's one way to ask lifecycle authority for an admitted interactive
 * execution. Exact and native-only, like bootstrap: this is not a prefix and
 * cannot turn the handoff credential into a general write proxy.
 */
export function isNativeSessionStartPath(path: string): boolean {
  return path === '/api/host-control/session/start';
}

/** One bounded ACP observation. Exact path, POST, native credential only. */
export function isNativeAcpActivityPath(path: string): boolean {
  const [route] = path.split('?', 1);
  return route === '/api/host-control/acp-activity';
}

export function isNativeAdmissionPath(path: string): boolean {
  return path === '/api/host-control/admission/start' || path === '/api/host-control/admission/resume';
}

/**
 * The host's own readiness read.
 *
 * Kept out of the desktop read set on purpose. Reading readiness CONSUMES the
 * signal, so a renderer that could reach it would silently steal the one
 * observation the host needs to promote its process to `ready`. This path is
 * therefore authorized for the credential holder — the Rust host — and is not
 * in the allow-list the host will spend that credential on for the webview.
 */
export function isNativeReadinessPath(path: string): boolean {
  const [route] = path.split('?', 1);
  return route === '/api/host-control/start-readiness';
}

/**
 * Reads the packaged desktop needs to render its own UI.
 *
 * The packaged origin serves static assets with no Vite proxy, so it holds no
 * `NOUS_V2_API_TOKEN` and every protected read answers 401 — workspace
 * bootstrap fails and the operator sees the service-unavailable screen instead
 * of their work. The native handoff credential is the one secret the desktop
 * legitimately has, so it also authorizes this bounded read set.
 *
 * Exact paths, never prefixes. A prefix match on `/api/project` would carry
 * `/api/project/switch` with it and turn a read credential into one that can
 * re-scope the operator's active project. The query string is stripped before
 * matching because callers append `?projectSlug=`; nothing else is tolerated.
 */
const DESKTOP_READ_PATHS = new Set([
  '/api/project',
  '/api/session',
  '/api/lifecycle/recent-work',
  // Direct read of ratified/superseded decision events from nous_events so
  // cross-harness handoff capsules carry current authority and stale markers
  // even when the background invalidation worker is not running.
  '/api/lifecycle/decisions',
  // The canonical acceptance projection, so the packaged desktop can read what
  // the lifecycle model records as accepted rather than falling back to smoke
  // diagnostics. Same guard shape as recent-work: GET, validated slug, known
  // project, and a 403 unless it matches the active project.
  '/api/lifecycle/workspace-projection',
  '/api/host-control/admission-status',
  // The other rail pages. Exact GETs only. A prefix would also admit a write
  // that happens to share the first segment.
  '/api/artifacts',
  '/api/knowledge/overview',
  '/api/projects',
  '/api/graphify/status',
  '/api/graphify/view',
  '/api/health',
  '/api/governance/gates',
  '/api/alerts',
  '/api/smoke/summary',
  '/api/smoke/checklist/v2',
  // Start-context pickup. The reader is the SessionStart hook of a CLI this
  // host spawned — a same-user child that finds the credential in the handoff
  // file rather than receiving it through argv or the environment. It is a GET
  // because collecting context must not be able to change lifecycle state.
  '/api/host-control/start-context',
]);

export function isDesktopReadPath(path: string): boolean {
  const [route] = path.split('?', 1);
  return DESKTOP_READ_PATHS.has(route);
}

/** Generate a per-server native credential, publish only after listen succeeds. */
export function attachHostEndpoint(server: Server, userDir?: string) {
  let token = randomBytes(32).toString('hex');
  let published = false;
  const publish = () => {
    const address = server.address();
    if (!address || typeof address === 'string' || !token) return;
    try {
      writeHostEndpointHandoff({ bind: address.address, port: address.port, token }, userDir);
      published = true;
    } catch {
      // Endpoint discovery failing must not stop the website preview. No error
      // body or credential is logged; native calls remain unauthenticated.
      published = false;
    }
  };
  const dispose = () => {
    server.off('listening', publish);
    server.off('close', dispose);
    process.off('exit', dispose);
    if (published) removeHostEndpointHandoff(token, userDir);
    published = false;
    token = '';
  };
  server.once('listening', publish);
  server.once('close', dispose);
  process.once('exit', dispose);
  return {
    /**
     * Whether this credential may serve the given request.
     *
     * The method is part of the decision, not decoration: admission is POST
     * and the desktop read set is GET, so a read path can never be written
     * through this credential and admission can never be triggered by a
     * navigation. An unnamed method authorizes nothing.
     */
    authorized(path: string, header: string | undefined, method: string | undefined): boolean {
      if (!published) return false;
      const permitted = method === 'POST'
        ? isNativeAdmissionPath(path) || isNativeSessionPath(path) || isNativeSessionStartPath(path) || isNativeAcpActivityPath(path)
        : method === 'GET' && (isDesktopReadPath(path) || isNativeReadinessPath(path));
      return permitted && isAuthorized(header ?? null, token);
    },
    dispose,
  };
}
