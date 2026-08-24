/**
 * Frontend session binding.
 *
 * The server resolves the active project per trusted `X-Nous-Session`. A browser
 * that sends no session header is indistinguishable from any other browser, so
 * every tab silently collapses onto the configured default project. These tests
 * pin the browser half of that contract: one stable opaque token per browser
 * session, attached to every request, derived from nothing the caller controls.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { afterEach, describe } from 'node:test';
import {
  authHeaders,
  browserSessionToken,
  fetchWithAuth,
  loadWorkspaceIdentity,
  SESSION_HEADER,
} from './api';
import { useAuthStore } from '@/stores/authStore';

const apiSource = () => readFileSync(join(process.cwd(), 'src', 'lib', 'api.ts'), 'utf8');

/** The body of one named function, so a guard scans derivation and nothing else. */
function functionSource(name: string): string {
  const source = apiSource();
  const start = source.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} must exist in api.ts`);
  const end = source.indexOf('\n}', start);
  assert.ok(end > start, `${name} must be a closed function body`);
  return source.slice(start, end);
}

/** A sessionStorage double. Each instance is an independent browser session. */
function fakeStorage(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (key: string) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key: string, value: string) => void map.set(key, String(value)),
    removeItem: (key: string) => void map.delete(key),
    clear: () => map.clear(),
    key: (index: number) => [...map.keys()][index] ?? null,
    get length() {
      return map.size;
    },
  };
}

type Slot = { value: unknown; existed: boolean };

function takeSlot(name: string): Slot {
  const existed = name in globalThis;
  return { value: (globalThis as Record<string, unknown>)[name], existed };
}

function restoreSlot(name: string, slot: Slot) {
  if (slot.existed) {
    Object.defineProperty(globalThis, name, { value: slot.value, configurable: true, writable: true });
  } else {
    delete (globalThis as Record<string, unknown>)[name];
  }
}

function installStorage(storage: unknown) {
  Object.defineProperty(globalThis, 'sessionStorage', { value: storage, configurable: true, writable: true });
}

const realFetch = globalThis.fetch;
const storageSlot = takeSlot('sessionStorage');
const localSlot = takeSlot('localStorage');

afterEach(() => {
  globalThis.fetch = realFetch;
  restoreSlot('sessionStorage', storageSlot);
  restoreSlot('localStorage', localSlot);
  useAuthStore.getState().reset();
});

describe('one opaque session token per browser session', () => {
  test('generates a token once and persists it in sessionStorage', () => {
    const storage = fakeStorage();
    installStorage(storage);

    const first = browserSessionToken();
    assert.equal(typeof first, 'string');
    assert.ok(first && first.length > 0, 'a browser session must have an identity to send');

    // The very same tab, asked again, must not mint a second identity.
    assert.equal(browserSessionToken(), first, 'a token is generated once per browser session');

    const persisted = [...Array(storage.length).keys()].map((i) => storage.key(i));
    assert.equal(persisted.length, 1, 'exactly one storage slot backs the session identity');
    assert.equal(storage.getItem(persisted[0] as string), first, 'the token is what gets persisted');
  });

  test('survives a same-tab reload by reading the persisted value', () => {
    // A reload rebuilds every module but keeps sessionStorage. Modelled by a
    // fresh read against storage that already holds the previous token.
    const storage = fakeStorage();
    installStorage(storage);
    const beforeReload = browserSessionToken();

    installStorage(fakeStorage(Object.fromEntries(
      [...Array(storage.length).keys()].map((i) => {
        const key = storage.key(i) as string;
        return [key, storage.getItem(key) as string];
      }),
    )));

    assert.equal(browserSessionToken(), beforeReload, 'a reload keeps the same server-side session');
  });

  test('independent sessionStorage contexts get independent tokens', () => {
    installStorage(fakeStorage());
    const tabA = browserSessionToken();

    installStorage(fakeStorage());
    const tabB = browserSessionToken();

    assert.ok(tabA && tabB);
    assert.notEqual(tabA, tabB, 'two independent browser sessions must not share a project binding');
  });

  test('the token is a bounded, opaque, safe id', () => {
    installStorage(fakeStorage());
    const token = browserSessionToken() as string;

    assert.match(token, /^[0-9a-f]+$/, 'the token stays header-safe with no delimiters or padding');
    assert.ok(token.length >= 32 && token.length <= 64, `the token is bounded, got length ${token.length}`);
    assert.doesNotMatch(token, /\s|[\r\n]/, 'a header value must not carry whitespace or CRLF');
  });

  test('the token comes from Web Crypto, not Math.random or a clock', () => {
    const cryptoSlot = takeSlot('crypto');
    let getRandomValuesCalls = 0;
    try {
      installStorage(fakeStorage());
      Object.defineProperty(globalThis, 'crypto', {
        configurable: true,
        writable: true,
        value: {
          getRandomValues: (array: Uint8Array) => {
            getRandomValuesCalls += 1;
            array.fill(0xab);
            return array;
          },
        },
      });

      const token = browserSessionToken() as string;
      assert.ok(getRandomValuesCalls > 0, 'the token must be drawn from Web Crypto');
      assert.match(token, /^(ab)+$/, 'the token is built from the crypto bytes themselves');
    } finally {
      restoreSlot('crypto', cryptoSlot);
    }

    const source = apiSource();
    assert.doesNotMatch(source, /Math\.random/, 'a session identity must never come from Math.random');
    assert.doesNotMatch(source, /Date\.now\(\)[^;]*token|token[^;]*Date\.now\(\)/, 'a clock is not an identity source');
  });
});

describe('the token binds the transport, not the caller', () => {
  test('every request carries the session header', async () => {
    installStorage(fakeStorage());
    const token = browserSessionToken();
    const seen: Array<{ path: string; session: string | null }> = [];

    globalThis.fetch = async (input, init) => {
      const request = new Request(String(input).startsWith('/') ? `http://localhost${input}` : input, init);
      seen.push({ path: new URL(request.url).pathname, session: request.headers.get(SESSION_HEADER) });
      const path = new URL(request.url).pathname;
      const body = path === '/api/project'
        ? { activeProject: 'warehouse', known: [{ slug: 'warehouse', label: 'Warehouse' }] }
        : { projectSlug: 'warehouse', sessionToken: 'host-session' };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    await loadWorkspaceIdentity();

    assert.equal(seen.length, 2);
    for (const call of seen) {
      assert.equal(call.session, token, `${call.path} must be bound to this browser session`);
    }
  });

  test('a project switch carries the same session it is switching', async () => {
    installStorage(fakeStorage());
    const token = browserSessionToken();
    let switchSession: string | null = null;

    globalThis.fetch = async (input, init) => {
      const request = new Request(String(input).startsWith('/') ? `http://localhost${input}` : input, init);
      switchSession = request.headers.get(SESSION_HEADER);
      return new Response(JSON.stringify({ switched: true, to: 'warehouse' }), { status: 200 });
    };

    await fetchWithAuth('/api/project', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'warehouse', confirm: true }),
    });

    assert.equal(switchSession, token, 'the switch must rebind the session that issued it');
  });

  test('the header survives caller-supplied headers instead of being overwritten', () => {
    installStorage(fakeStorage());
    const token = browserSessionToken();

    const headers = authHeaders({ 'Content-Type': 'application/json' });
    assert.equal(headers[SESSION_HEADER], token);
    assert.equal(headers['Content-Type'], 'application/json');
    assert.equal(headers['Authorization'], undefined, 'no browser credential is ever attached');
  });

  test('the token is never derived from the project or any caller input', () => {
    installStorage(fakeStorage());
    const before = browserSessionToken();

    useAuthStore.getState().setActiveProject('warehouse');
    assert.equal(browserSessionToken(), before, 'switching project must not re-mint the session');

    useAuthStore.getState().setActiveProject('billing');
    const after = browserSessionToken();
    assert.equal(after, before, 'the session identity outlives any project binding');
    assert.doesNotMatch(String(after), /warehouse|billing/, 'the token must not encode the project');

    // Scoped to the generating functions: elsewhere `projectSlug` legitimately
    // appears as the shape of the /api/session response.
    for (const fn of ['mintSessionToken', 'browserSessionToken']) {
      assert.doesNotMatch(functionSource(fn), /projectSlug|activeProject|useAuthStore|location|href/,
        `${fn} must not read project or caller state`);
    }
  });
});

describe('storage boundaries fail closed', () => {
  test('returns no token when storage is unavailable, and never throws', () => {
    installStorage(undefined);
    assert.doesNotThrow(() => browserSessionToken());
    assert.equal(browserSessionToken(), null, 'no storage means no stable identity to claim');
    assert.equal(authHeaders()[SESSION_HEADER], undefined, 'fail closed rather than send an unstable token');
  });

  test('a throwing storage (private mode, blocked cookies) fails closed', () => {
    installStorage({
      getItem: () => { throw new Error('SecurityError: storage is disabled'); },
      setItem: () => { throw new Error('SecurityError: storage is disabled'); },
      removeItem: () => {},
      clear: () => {},
      key: () => null,
      length: 0,
    });

    assert.doesNotThrow(() => browserSessionToken());
    assert.equal(browserSessionToken(), null);
  });

  test('a request still succeeds without a session, simply unbound', async () => {
    installStorage(undefined);
    let hadHeader = true;
    globalThis.fetch = async (input, init) => {
      const request = new Request(String(input).startsWith('/') ? `http://localhost${input}` : input, init);
      hadHeader = request.headers.has(SESSION_HEADER);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    await fetchWithAuth('/api/session');
    assert.equal(hadHeader, false, 'an unbound browser sends no session rather than a guessed one');
  });

  test('a tampered or oversized stored value is replaced, not trusted', () => {
    const hostile = 'nous\r\nX-Injected: 1';
    for (const bad of [hostile, '', '   ', 'x'.repeat(4096), 'not-hex-value']) {
      const storage = fakeStorage();
      installStorage(storage);
      const key = (() => {
        browserSessionToken();
        return storage.key(0) as string;
      })();

      storage.setItem(key, bad);
      const token = browserSessionToken() as string;

      assert.match(token, /^[0-9a-f]+$/, `a stored value of ${JSON.stringify(bad.slice(0, 16))} must be rejected`);
      assert.ok(token.length >= 32 && token.length <= 64);
      assert.equal(storage.getItem(key), token, 'the repaired token is persisted for the rest of the session');
    }
  });

  test('the session identity never touches localStorage or cookies', () => {
    const source = apiSource();
    assert.doesNotMatch(source, /localStorage/, 'a session identity must not outlive the browser session');
    assert.doesNotMatch(source, /document\.cookie/, 'no ambient cookie credential');

    let localStorageTouched = false;
    installStorage(fakeStorage());
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: new Proxy({}, {
        get: () => { localStorageTouched = true; return () => null; },
        set: () => { localStorageTouched = true; return true; },
      }),
    });

    browserSessionToken();
    assert.equal(localStorageTouched, false, 'generating a session must not reach for localStorage');
  });
});

describe('a failed project switch leaves the active project alone', () => {
  test('a rejected switch preserves the previously active project', async () => {
    installStorage(fakeStorage());
    useAuthStore.getState().setActiveProject('warehouse');

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: "unknown project 'ghost'" }), { status: 409 });

    await assert.rejects(fetchWithAuth('/api/project', {
      method: 'POST',
      body: JSON.stringify({ slug: 'ghost', confirm: true }),
    }));

    assert.equal(useAuthStore.getState().activeProject, 'warehouse', 'a failed switch must not move the operator');
  });

  test('a failed switch does not rotate the session token', async () => {
    installStorage(fakeStorage());
    const before = browserSessionToken();
    useAuthStore.getState().setActiveProject('warehouse');

    globalThis.fetch = async () => new Response(JSON.stringify({ error: 'boom' }), { status: 500 });
    await assert.rejects(fetchWithAuth('/api/project', { method: 'POST' }));

    assert.equal(browserSessionToken(), before, 'a failure must not orphan the browser onto a new session');
    assert.equal(useAuthStore.getState().activeProject, 'warehouse');
  });
});
