/**
 * CORS preflight must admit the session header the browser always sends.
 *
 * The frontend attaches `X-Nous-Session` to every request (src/lib/api.ts,
 * `authHeaders`). That header is not CORS-safelisted, so a configured
 * cross-origin deployment (VITE_API_BASE_URL pointing at the service rather
 * than the same origin) makes the browser preflight it. A preflight whose
 * `Access-Control-Allow-Headers` omits the header is rejected by the browser
 * and the real request is never sent — every API call fails.
 *
 * These tests pin the exact allowance: the session header is admitted by name,
 * and nothing about origin admission or arbitrary-header admission widens.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { BRAND_SESSION_HEADER } from '../../brand/brand-identity.js';
import { corsHeaders, resolveOrigin } from '../cors.js';

const ORIGIN = 'http://127.0.0.1:4501';

/** A request carrying only the headers a preflight actually presents. */
function preflight(headers: Record<string, string> = {}): IncomingMessage {
  return { method: 'OPTIONS', headers } as unknown as IncomingMessage;
}

/** The advertised header names, normalised for comparison. */
function allowedHeaderNames(headers: Record<string, string>): string[] {
  return String(headers['Access-Control-Allow-Headers'] ?? '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name.length > 0);
}

describe('common corsHeaders admits the session header', () => {
  test('the preflight advertises X-Nous-Session by name', () => {
    const headers = corsHeaders(preflight({ origin: ORIGIN }), [ORIGIN]);
    assert.ok(
      allowedHeaderNames(headers).includes('x-nous-session'),
      'the browser sends X-Nous-Session on every request; a preflight that omits it blocks the call',
    );
  });

  test('the headers the client already depended on stay allowed', () => {
    const names = allowedHeaderNames(corsHeaders(preflight({ origin: ORIGIN }), [ORIGIN]));
    assert.ok(names.includes('content-type'), 'JSON bodies still need Content-Type');
    assert.ok(names.includes('authorization'), 'the proxy-injected bearer still needs Authorization');
  });

  test('the allowance is exact, not a wildcard', () => {
    const value = String(corsHeaders(preflight({ origin: ORIGIN }), [ORIGIN])['Access-Control-Allow-Headers']);
    assert.doesNotMatch(value, /\*/, 'an arbitrary-header wildcard is a wider grant than the defect requires');
    assert.deepEqual(
      allowedHeaderNames({ 'Access-Control-Allow-Headers': value }).slice().sort(),
      ['authorization', 'content-type', 'x-nous-session'],
      'exactly the three headers the client sends, and nothing else',
    );
  });
});

describe('origin admission does not widen', () => {
  test('an unlisted origin is still refused', () => {
    const headers = corsHeaders(preflight({ origin: 'http://evil.example' }), [ORIGIN]);
    assert.equal(headers['Access-Control-Allow-Origin'], undefined, 'an unlisted origin gets no allow-origin');
    assert.equal(headers['Access-Control-Allow-Credentials'], undefined, 'and no credential grant');
    assert.equal(resolveOrigin(preflight({ origin: 'http://evil.example' }), [ORIGIN]), null);
  });

  test('a wildcard never becomes a credentialed origin grant', () => {
    const request = preflight({ origin: 'http://evil.example' });
    const headers = corsHeaders(request, ['*']);
    assert.equal(resolveOrigin(request, ['*']), null);
    assert.equal(headers['Access-Control-Allow-Origin'], undefined);
    assert.equal(headers['Access-Control-Allow-Credentials'], undefined);
  });

  test('a configured origin is echoed with credentials, and Vary stays on Origin', () => {
    const headers = corsHeaders(preflight({ origin: ORIGIN }), [ORIGIN]);
    assert.equal(headers['Access-Control-Allow-Origin'], ORIGIN);
    assert.equal(headers['Access-Control-Allow-Credentials'], 'true');
    assert.equal(headers['Vary'], 'Origin');
  });

  test('a request with no Origin is not granted one', () => {
    const headers = corsHeaders(preflight(), [ORIGIN]);
    assert.equal(headers['Access-Control-Allow-Origin'], undefined);
  });

  test('extra headers still merge and callers can still override', () => {
    const headers = corsHeaders(preflight({ origin: ORIGIN }), [ORIGIN], { 'Content-Type': 'application/json' });
    assert.equal(headers['Content-Type'], 'application/json');
    assert.ok(allowedHeaderNames(headers).includes('x-nous-session'), 'the session allowance survives extras');
  });
});

describe('the server preflight path uses the single common CORS helper', () => {
  test('server.ts imports corsHeaders from ./lib/http/cors.js with no duplicate implementation', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const serverRoot = join(import.meta.dirname, '..', '..', '..');
    const source = [
      readFileSync(join(serverRoot, 'server.ts'), 'utf8'),
      readFileSync(join(serverRoot, 'lib', 'server', 'http-app.ts'), 'utf8'),
      readFileSync(join(serverRoot, 'lib', 'server', 'route-handlers.ts'), 'utf8'),
    ].join('\n');

    assert.match(
      source,
      /import\s*\{[^}]*\bcorsHeaders\b[^}]*\}\s*from\s*'\.\.\/http\/cors\.js';/,
      'server HTTP pipeline must import corsHeaders from the single CORS module',
    );
    assert.doesNotMatch(source, /\bfunction resolveOrigin\s*\(/, 'server.ts must not keep a duplicate resolveOrigin');
    assert.doesNotMatch(source, /\bfunction corsHeaders\s*\(/, 'server.ts must not keep a duplicate corsHeaders');
    assert.doesNotMatch(source, /\bALLOWED_REQUEST_HEADERS\b/, 'server.ts must not duplicate ALLOWED_REQUEST_HEADERS');
    assert.doesNotMatch(source, /'Access-Control-Allow-Headers'/, 'server.ts must not inline Access-Control-Allow-Headers');
    assert.doesNotMatch(source, /'Access-Control-Allow-Origin'/, 'server.ts must not inline Access-Control-Allow-Origin');
  });

  test('server.ts passes ALLOWED_ORIGINS into corsHeaders for preflight and error replies', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const serverRoot = join(import.meta.dirname, '..', '..', '..');
    const source = [
      readFileSync(join(serverRoot, 'server.ts'), 'utf8'),
      readFileSync(join(serverRoot, 'lib', 'server', 'http-app.ts'), 'utf8'),
      readFileSync(join(serverRoot, 'lib', 'server', 'route-handlers.ts'), 'utf8'),
    ].join('\n');

    assert.match(source, /res\.writeHead\(204,\s*corsHeaders\(req,\s*ALLOWED_ORIGINS\)\)/);
    assert.match(source, /res\.writeHead\(401,\s*corsHeaders\(req,\s*ALLOWED_ORIGINS,/);
    assert.match(source, /res\.writeHead\(429,\s*corsHeaders\(req,\s*ALLOWED_ORIGINS,/);
    assert.match(source, /res\.writeHead\(known \? err\.status : 500,\s*corsHeaders\(req,\s*ALLOWED_ORIGINS,/);
  });

  test('the shared CORS helper binds BRAND_SESSION_HEADER and never reflects wildcard origins', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const corsSource = readFileSync(join(import.meta.dirname, '..', 'cors.ts'), 'utf8');

    assert.match(corsSource, /BRAND_SESSION_HEADER/, 'cors.ts must derive the session header from BRAND_SESSION_HEADER');
    const resolveOriginBlock = corsSource.match(
      /export function resolveOrigin\([\s\S]*?\n\}/,
    )?.[0];
    assert.ok(resolveOriginBlock, 'cors.ts must keep an explicit origin resolver');
    assert.doesNotMatch(resolveOriginBlock, /includes\(['"]\*['"]\)/);
    assert.doesNotMatch(resolveOriginBlock, /return origin/);

    const headers = corsHeaders(preflight({ origin: ORIGIN }), [ORIGIN]);
    assert.ok(
      allowedHeaderNames(headers).includes(BRAND_SESSION_HEADER.toLowerCase()),
      `preflight must allow ${BRAND_SESSION_HEADER}`,
    );
    assert.doesNotMatch(String(headers['Access-Control-Allow-Headers']), /\*/);
  });
});
