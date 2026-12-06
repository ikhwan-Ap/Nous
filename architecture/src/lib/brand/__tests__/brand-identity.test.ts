import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { Readable } from 'node:stream';
import {
  BRAND_ACP_EVENT_CHANNEL,
  BRAND_ENV_PREFIX,
  BRAND_EVENTS_ALIAS_VIEW,
  BRAND_EVENTS_TABLE,
  BRAND_IPC_SCHEME,
  BRAND_NAME,
  BRAND_SCHEME,
  BRAND_SCHEME_NAME,
  BRAND_SESSION_HEADER,
  BRAND_SESSION_HEADER_LOWER,
  ENV_PREFIX_ALIASES,
  KEYCHAIN_SERVICE,
  POINTER_SCHEME_ALIASES,
  SESSION_HEADER_ALIASES,
  hasExplicitInvalidSessionHeader,
  normalizeBrandPointer,
  readBrandEnv,
  resolveSessionHeader,
} from '../brand-identity.js';
import { validatePointer } from '../../lifecycle/contracts.js';
import { resolveCanonicalArtifactPointer } from '../../persistence/evidence-inspect.js';
import { corsHeaders } from '../../http/cors.js';
import { routeGovernance } from '../../../routes/governance-routes.js';
import { createSessionProjectBindingStore } from '../../server/session-project-binding.js';

test('canonical brand constants stay non-breaking across backend module', () => {
  assert.equal(BRAND_NAME, 'Nous');
  assert.equal(BRAND_SCHEME_NAME, 'nous');
  assert.equal(BRAND_SCHEME, 'nous://');
  assert.equal(BRAND_IPC_SCHEME, 'nous://');
  assert.equal(BRAND_ACP_EVENT_CHANNEL, 'nous://acp');
  assert.equal(BRAND_EVENTS_TABLE, 'nous_events');
  assert.equal(BRAND_EVENTS_ALIAS_VIEW, 'lifecycle_events');
  assert.equal(BRAND_ENV_PREFIX, 'NOUS_');
  assert.deepEqual(ENV_PREFIX_ALIASES, ['LIFECYCLE_']);
  assert.equal(BRAND_SESSION_HEADER, 'X-Nous-Session');
  assert.equal(BRAND_SESSION_HEADER_LOWER, 'x-nous-session');
  assert.deepEqual(SESSION_HEADER_ALIASES, ['X-Lifecycle-Session']);
  assert.deepEqual(POINTER_SCHEME_ALIASES, ['lifecycle']);
  assert.equal(KEYCHAIN_SERVICE, 'nous');
});

test('Dissent Mitigation 1: readBrandEnv trims non-empty values and empty env never shadows aliases', () => {
  assert.equal(readBrandEnv({ NOUS_PROJECT_SLUG: '  nous  ' }, 'PROJECT_SLUG'), 'nous');
  // Empty and whitespace-only canonical vars MUST NOT shadow alias or explicit fallbacks.
  assert.equal(
    readBrandEnv(
      { NOUS_PORT: '', LIFECYCLE_PORT: '  4501  ' },
      'PORT',
    ),
    '4501',
  );
  assert.equal(
    readBrandEnv(
      { NOUS_PORT: '   \t\n  ', LIFECYCLE_PORT: '4501', FALLBACK_PORT: ' 4599 ' },
      'PORT',
      ['FALLBACK_PORT'],
    ),
    '4599',
  );
  assert.equal(
    readBrandEnv(
      { NOUS_PORT: '   \t\n  ', FALLBACK_PORT: '   ', LIFECYCLE_PORT: ' 4501 ' },
      'PORT',
      ['FALLBACK_PORT'],
    ),
    '4501',
  );
  // Explicit caller fallback aliases precede built-in prefix alias if canonical is unset.
  assert.equal(
    readBrandEnv(
      { ALT_PORT: '4502', LIFECYCLE_PORT: '4503' },
      'PORT',
      ['ALT_'],
    ),
    '4502',
  );
  // Canonical non-empty still wins over every alias.
  assert.equal(
    readBrandEnv(
      { NOUS_PORT: ' 4500 ', LIFECYCLE_PORT: '4501', FALLBACK_PORT: '4599' },
      'PORT',
      ['FALLBACK_PORT'],
    ),
    '4500',
  );
  // All blank/unset -> undefined (never empty string).
  assert.equal(readBrandEnv({ NOUS_PORT: '   ', LIFECYCLE_PORT: '' }, 'PORT'), undefined);
  // Hostile/invalid keys or overlong/NUL values fail closed.
  assert.equal(readBrandEnv({} as Record<string, string>, 'toString'), undefined);
  assert.equal(readBrandEnv({ NOUS_PORT: 'ok\0bad' }, 'PORT'), undefined);
  assert.equal(readBrandEnv({ NOUS_PORT: 'x'.repeat(4097) }, 'PORT'), undefined);
  assert.equal(readBrandEnv({ NOUS_BAD: 'ok' }, 'bad;rm'), undefined);
});

test('resolveSessionHeader reads canonical X-Nous-Session, supports safe alias fallback, and fails closed on hostile headers', () => {
  assert.equal(
    resolveSessionHeader({ 'X-Nous-Session': '  sess-canonical-1  ', 'X-Lifecycle-Session': 'sess-alias-1' }),
    'sess-canonical-1',
  );
  assert.equal(
    resolveSessionHeader({ 'x-nous-session': '   ', 'x-lifecycle-session': ' sess-alias-2 ' }),
    'sess-alias-2',
  );
  const headersObj = new Headers([['X-Nous-Session', 'sess-headers-api']]);
  assert.equal(resolveSessionHeader(headersObj), 'sess-headers-api');

  // Hostile or malformed canonical header MUST fail closed without falling back to an alias.
  assert.equal(hasExplicitInvalidSessionHeader({ 'x-nous-session': ['a', 'b'], 'x-lifecycle-session': 'safe' }), true);
  assert.equal(resolveSessionHeader({ 'x-nous-session': ['a', 'b'], 'x-lifecycle-session': 'safe' }), null);
  assert.equal(resolveSessionHeader({ 'x-nous-session': 'bad\r\nheader', 'x-lifecycle-session': 'safe' }), null);
  assert.equal(resolveSessionHeader({ 'x-nous-session': 'bad space' }), null);
  assert.equal(resolveSessionHeader({ 'x-nous-session': 'x'.repeat(161) }), null);
  assert.equal(resolveSessionHeader(undefined), null);
});

test('normalizeBrandPointer maps canonical and non-breaking alias schemes and preserves fail-closed bounds', () => {
  assert.equal(
    normalizeBrandPointer('nous://project/demo/runtime/report.json'),
    'nous://project/demo/runtime/report.json',
  );
  assert.equal(
    normalizeBrandPointer('lifecycle://project/demo/runtime/report.json'),
    'nous://project/demo/runtime/report.json',
  );
  assert.equal(normalizeBrandPointer('NOUS://project/demo/runtime/a.txt'), 'nous://project/demo/runtime/a.txt');
  assert.equal(normalizeBrandPointer('nous://'), null);
  assert.equal(normalizeBrandPointer('lifecycle://'), null);
  assert.equal(normalizeBrandPointer('artifact://demo/a.txt'), null);
  assert.equal(normalizeBrandPointer('git://commit/abc123'), null);
  assert.equal(normalizeBrandPointer('nous://project\x00/demo'), null);
  assert.equal(normalizeBrandPointer(`nous://${'x'.repeat(2045)}`), null);
});

test('validatePointer and resolveCanonicalArtifactPointer support nous:// and lifecycle:// consistently', () => {
  const canonicalPtr = validatePointer({
    uri: 'nous://project/demo/runtime/ev.json',
    trust: 'evidence',
    freshness: 'current',
    durable: true,
    maySupportCurrentState: false,
  });
  const aliasPtr = validatePointer({
    uri: 'lifecycle://project/demo/runtime/ev.json',
    trust: 'evidence',
    freshness: 'current',
    durable: true,
    maySupportCurrentState: false,
  });
  assert.equal(canonicalPtr.ok, true);
  assert.equal(aliasPtr.ok, true);

  const unknownPtr = validatePointer({
    uri: 'unknown-scheme://project/demo/runtime/ev.json',
    trust: 'evidence',
    freshness: 'current',
    durable: true,
    maySupportCurrentState: false,
  });
  assert.equal(unknownPtr.ok, false);

  const root = join(process.cwd(), 'tmp-nonexistent-root');
  const resolvedCanonical = resolveCanonicalArtifactPointer(root, 'nous://project/demo/runtime/out.txt', 'demo');
  const resolvedAlias = resolveCanonicalArtifactPointer(root, 'lifecycle://project/demo/runtime/out.txt', 'demo');
  assert.ok(resolvedCanonical);
  assert.deepEqual(resolvedAlias, resolvedCanonical);
});

test('corsHeaders keeps ALLOWED_REQUEST_HEADERS exact while governance routes honor session header alias fallback', async () => {
  const headers = corsHeaders(
    { headers: { origin: 'http://127.0.0.1:4501' } } as never,
    ['http://127.0.0.1:4501'],
  );
  assert.equal(headers['Access-Control-Allow-Headers'], 'Content-Type, Authorization, X-Nous-Session');

  const bindings = createSessionProjectBindingStore();
  const ctx = {
    allowedOrigins: [],
    databaseUrl: '',
    nousRoot: 'root',
    defaultProjectSlug: 'nous',
    maxBodyBytes: 4096,
    sessionBindings: bindings,
    projectProfile: () => null,
    runtimeStateSummary: () => ({ runtime: 'NOT_ENABLED', mode: 'READ_ONLY', autonomousExecution: false, writeAccess: false }),
    runtimeLabel: () => 'NOT_ENABLED',
    runtimeMode: () => 'READ_ONLY',
    projectLabel: (slug: string) => slug,
    listKnownProjects: () => [{ slug: 'nous' }, { slug: 'proj-a' }],
    isKnownProject: (slug: string) => slug === 'nous' || slug === 'proj-a',
    resolveSession: async () => ({ sessionToken: null, projectSlug: 'nous', source: 'unknown', reason: 'test', session: null }),
    switchWorkspaceProject: async () => ({ activeProject: 'proj-a', activeBranch: null, eventSource: 'unknown' }),
    extractSessionToken: () => null,
  };

  const makeReq = (method: string, url: string, reqHeaders: Record<string, string>, bodyObj?: unknown) => {
    const raw = bodyObj ? JSON.stringify(bodyObj) : '';
    let pushed = false;
    const req = new Readable({
      read() {
        if (pushed) return;
        pushed = true;
        if (raw) this.push(Buffer.from(raw));
        this.push(null);
      },
    });
    Object.assign(req, {
      method,
      url,
      headers: {
        ...(raw ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(raw)) } : {}),
        ...reqHeaders,
      },
    });
    return req as never;
  };
  const callRoute = async (method: string, url: string, reqHeaders: Record<string, string>, bodyObj?: unknown) => {
    let text = '';
    const res = { writeHead() {}, end(v = '') { text += String(v); } };
    const handled = await routeGovernance(makeReq(method, url, reqHeaders, bodyObj), res as never, ctx as never);
    assert.equal(handled, true);
    return JSON.parse(text) as Record<string, unknown>;
  };

  const switched = await callRoute('POST', '/api/project', { 'x-lifecycle-session': 'sess-alias-gw' }, { slug: 'proj-a', confirm: true });
  assert.equal(switched.switched, true);
  assert.equal(switched.sessionToken, 'sess-alias-gw');

  const viaCanonical = await callRoute('GET', '/api/project', { 'x-nous-session': 'sess-alias-gw' });
  assert.equal(viaCanonical.activeProject, 'proj-a');
});

test('frontend src/lib/brand-identity.ts and Rust src-tauri/src/brand.rs align cleanly on constants', async () => {
  const frontendUrl = pathToFileURL(join(process.cwd(), 'src', 'lib', 'brand-identity.ts')).href;
  const frontend = await import(frontendUrl) as {
    BRAND_NAME: string;
    BRAND_SCHEME: string;
    BRAND_ACP_EVENT_CHANNEL: string;
    BRAND_EVENTS_TABLE: string;
    BRAND_ENV_PREFIX: string;
    BRAND_SESSION_HEADER: string;
    KEYCHAIN_SERVICE: string;
    readBrandEnv: typeof readBrandEnv;
    normalizeBrandPointer: typeof normalizeBrandPointer;
  };
  assert.equal(frontend.BRAND_NAME, BRAND_NAME);
  assert.equal(frontend.BRAND_SCHEME, BRAND_SCHEME);
  assert.equal(frontend.BRAND_ACP_EVENT_CHANNEL, BRAND_ACP_EVENT_CHANNEL);
  assert.equal(frontend.BRAND_EVENTS_TABLE, BRAND_EVENTS_TABLE);
  assert.equal(frontend.BRAND_ENV_PREFIX, BRAND_ENV_PREFIX);
  assert.equal(frontend.BRAND_SESSION_HEADER, BRAND_SESSION_HEADER);
  assert.equal(frontend.KEYCHAIN_SERVICE, KEYCHAIN_SERVICE);
  assert.equal(frontend.readBrandEnv({ NOUS_X: '  ', LIFECYCLE_X: ' ok ' }, 'X'), 'ok');
  assert.equal(frontend.normalizeBrandPointer('lifecycle://acp'), 'nous://acp');

  const rustBrand = readFileSync(join(process.cwd(), 'src-tauri', 'src', 'brand.rs'), 'utf8');
  assert.match(rustBrand, /pub const KEYCHAIN_SERVICE:\s*&str\s*=\s*"nous";/);
  assert.match(rustBrand, /pub const SESSION_HEADER:\s*&str\s*=\s*"X-Nous-Session";/);
  assert.match(rustBrand, /pub const ENV_PREFIX:\s*&str\s*=\s*"NOUS_";/);
  assert.match(rustBrand, /pub const IPC_SCHEME:\s*&str\s*=\s*"nous:\/\/";/);
  assert.match(rustBrand, /pub const ACP_EVENT_CHANNEL:\s*&str\s*=\s*"nous:\/\/acp";/);

  const rustLib = readFileSync(join(process.cwd(), 'src-tauri', 'src', 'lib.rs'), 'utf8');
  assert.match(rustLib, /\bpub mod brand;/);
  assert.match(rustLib, /\bKEYCHAIN_SERVICE\b/);
  assert.match(rustLib, /\bSESSION_HEADER\b/);
  assert.match(rustLib, /\bENV_PREFIX\b/);
  assert.match(rustLib, /\bIPC_SCHEME\b/);
});
