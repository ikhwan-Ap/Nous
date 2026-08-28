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

describe('the server preflight path matches the common helper', () => {
  /**
   * server.ts carries its own copy of corsHeaders for the OPTIONS short-circuit
   * and its 401/429 replies, and it is not importable (it binds a listener at
   * module scope), so the allowance is read from source. The value may be an
   * inline literal or a named constant; both are resolved so the guard pins the
   * advertised headers rather than the spelling.
   */
  function advertisedAllowHeaders(source: string): string {
    const assigned = source.match(/'Access-Control-Allow-Headers':\s*([^\n]+?)(?:,\s*)?$/m)?.[1]?.trim();
    assert.ok(assigned, 'server.ts still declares an allow-headers list');
    const literal = assigned.match(/^'([^']*)'$/)?.[1];
    if (literal !== undefined) return literal;

    const resolved = source.match(new RegExp(`const ${assigned}\\s*=\\s*'([^']*)'`))?.[1];
    assert.ok(resolved !== undefined, `server.ts must define ${assigned} as a string literal`);
    return resolved;
  }

  test('the source guard resolves an inline multi-header literal', () => {
    const source = "'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Nous-Session',";
    assert.equal(advertisedAllowHeaders(source), 'Content-Type, Authorization, X-Nous-Session');
  });

  test('server.ts advertises the same session header', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const source = readFileSync(join(import.meta.dirname, '..', '..', '..', 'server.ts'), 'utf8');
    const advertised = advertisedAllowHeaders(source);

    assert.ok(
      advertised.toLowerCase().includes('x-nous-session'),
      'the server preflight must admit the session header the browser always sends',
    );
    assert.doesNotMatch(advertised, /\*/, 'the server must not widen to an arbitrary-header wildcard');
  });

  test('server.ts never reflects wildcard origins into credentialed CORS', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const source = readFileSync(join(import.meta.dirname, '..', '..', '..', 'server.ts'), 'utf8');
    const resolveOriginBlock = source.match(
      /function resolveOrigin\([\s\S]*?\n\}/,
    )?.[0];
    assert.ok(resolveOriginBlock, 'server.ts must keep an explicit origin resolver');
    assert.doesNotMatch(resolveOriginBlock, /includes\(['"]\*['"]\)/);
    assert.doesNotMatch(resolveOriginBlock, /return origin/);
  });

  test('the server and the common helper advertise the same list', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const source = readFileSync(join(import.meta.dirname, '..', '..', '..', 'server.ts'), 'utf8');

    const fromServer = advertisedAllowHeaders(source)
      .split(',').map((name) => name.trim().toLowerCase()).sort();
    const fromHelper = allowedHeaderNames(corsHeaders(preflight({ origin: ORIGIN }), [ORIGIN])).sort();

    assert.deepEqual(fromServer, fromHelper, 'a browser cannot tell the two paths apart; neither may drift');
  });
});
