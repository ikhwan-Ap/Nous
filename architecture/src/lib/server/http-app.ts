// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
/**
 * HTTP request pipeline, default-deny `/api` auth gate, CORS preflight, and
 * rate-limit enforcement for the Nous HTTP server.
 *
 * Extracted from architecture/src/server.ts (PR-M1).
 */
import { createServer, type IncomingMessage, type Server } from 'http';
import { isAuthorized as checkAuth } from '../security/auth.js';
import { corsHeaders } from '../http/cors.js';
import { HttpError } from '../http/errors.js';
import { createServerRateLimiters } from '../http/rate-limit.js';
import {
  isNativeAcpActivityPath,
  isNativeAdmissionPath,
  isNativeSessionPath,
  isNativeSessionStartPath,
} from '../integrations/host-endpoint-startup.js';
import type { ResolvedSessionProject } from './session-project-binding.js';
import type { RouteDispatchContext, RouteHandler } from './route-handlers.js';

export interface NativeEndpointAuthorizer {
  authorized(path: string, header: string | undefined, method: string | undefined): boolean;
}

export interface NousHttpServerDeps {
  allowedOrigins: string[];
  apiToken: string;
  rateLimit: number;
  mutationRateLimit: number;
  trustProxy: boolean;
  requestSessionScope: (req: IncomingMessage) => Promise<ResolvedSessionProject>;
  routeHandlers: readonly RouteHandler[];
  nativeEndpoint: NativeEndpointAuthorizer;
}

export interface NousHttpServerHandle {
  server: Server;
  disposeRateLimiters: () => void;
}

export function requiresProtection(method: string | undefined, url: string): boolean {
  // Exact GET /api/health (no query string, no extra slashes) is the sole
  // unauthenticated exception, matching routeGovernance's exact path check.
  if (method === 'GET' && url === '/api/health') return false;
  const rawPathname = url.split('?', 1)[0];
  const pathname = rawPathname.replace(/\/+/g, '/');
  if (pathname === '/api' || pathname.startsWith('/api/')) return true;
  return pathname.split('/').filter(Boolean)[0] === 'api';
}

export function createNousHttpServer(deps: NousHttpServerDeps): NousHttpServerHandle {
  const {
    allowedOrigins: ALLOWED_ORIGINS,
    apiToken: API_TOKEN,
    rateLimit: RATE_LIMIT,
    mutationRateLimit: MUTATION_RATE_LIMIT,
    trustProxy: TRUST_PROXY,
    requestSessionScope,
    routeHandlers,
    nativeEndpoint,
  } = deps;

  function authorized(req: IncomingMessage): boolean {
    const header = req.headers['authorization'];
    const authValue = Array.isArray(header) ? header[0] : (typeof header === 'string' ? header : null);
    return checkAuth(authValue, API_TOKEN);
  }

  const { rateLimited, dispose: disposeRateLimiters } = createServerRateLimiters({
    rateLimit: RATE_LIMIT,
    mutationRateLimit: MUTATION_RATE_LIMIT,
    trustProxy: TRUST_PROXY,
  });

  const server = createServer((req, res) => {
    void (async () => {
      if (!req.url) { res.writeHead(400).end('no url'); return; }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, corsHeaders(req, ALLOWED_ORIGINS));
        res.end();
        return;
      }
      let nativeAuthorized = false;
      if (requiresProtection(req.method, req.url)) {
        // The desktop holds the native handoff credential and nothing else: its
        // packaged origin has no Vite proxy, so it never sees NOUS_V2_API_TOKEN.
        // A renderer `fetch` always sends an Origin; the Rust host's loopback
        // request does not, so an absent Origin is what distinguishes the trusted
        // local host from the webview it owns. The allow-list and method live in
        // the endpoint module, not here.
        nativeAuthorized = req.headers.origin === undefined
          && nativeEndpoint.authorized(req.url, req.headers.authorization, req.method);
        const requestAuthorized = (isNativeAdmissionPath(req.url) || isNativeSessionPath(req.url)
          || isNativeSessionStartPath(req.url) || isNativeAcpActivityPath(req.url))
          // Admission, desktop bootstrap and interactive-session creation are
          // native-only: an API token is neither an execution grant nor authority
          // to initialize native scope.
          ? nativeAuthorized
          // Everything else keeps API-token auth — the website preview depends on
          // it — and additionally accepts the native credential for its reads.
          : authorized(req) || nativeAuthorized;
        if (!requestAuthorized) {
          res.writeHead(401, corsHeaders(req, ALLOWED_ORIGINS, { 'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer realm="nous-v2"' }));
          res.end(JSON.stringify({ error: { message: 'unauthorized', type: 'invalid_request_error' } }));
          return;
        }
        if (rateLimited(req)) {
          res.writeHead(429, corsHeaders(req, ALLOWED_ORIGINS, { 'Content-Type': 'application/json', 'Retry-After': '60' }));
          res.end(JSON.stringify({ error: { message: 'rate limit exceeded', type: 'rate_limit_error' } }));
          return;
        }
      }
      // Resolved once per request and passed down; every route below is scoped to
      // the requesting session, never to a value another session left behind.
      const requestSession = await requestSessionScope(req);
      const requestProject = requestSession.projectSlug;
      const routeCtx: RouteDispatchContext = { requestSession, requestProject, nativeAuthorized };
      for (const handle of routeHandlers) {
        if (await handle(req, res, routeCtx)) return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
    })().catch((err) => {
      const known = err instanceof HttpError;
      if (process.env.NOUS_DEBUG) console.error('Nous HTTP handler failed', err);
      if (!res.headersSent) {
        res.writeHead(known ? err.status : 500, corsHeaders(req, ALLOWED_ORIGINS, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify(known
          ? { error: { code: 'HTTP_ERROR', message: err.message } }
          : { error: { code: 'INTERNAL', message: 'internal error' } }));
      } else {
        res.destroy(err instanceof Error ? err : new Error('internal error'));
      }
    });
  });

  return { server, disposeRateLimiters };
}
