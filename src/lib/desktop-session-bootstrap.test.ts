import assert from 'node:assert/strict';
import test from 'node:test';
import * as transport from './desktop-api-transport';

test('native bootstrap is single-flight, retries failure and keeps server scope out of browser storage', async () => {
  const runtime = globalThis as typeof globalThis & { window?: unknown };
  const original = runtime.window;
  const module = transport as unknown as {
    bootstrapDesktopSession?: () => Promise<{ projectSlug: string; sessionToken: string }>;
    desktopSessionToken?: () => string | null;
  };
  assert.equal(typeof module.bootstrapDesktopSession, 'function', 'native session bootstrap must exist');
  const bootstrap = module.bootstrapDesktopSession!;
  const token = 'cli-server-minted-session';
  const calls: Array<{ command: string; args: unknown }> = [];
  let answer: unknown = { status: 503, body: '{"reason":"authority_unavailable"}' };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    __TAURI_INTERNALS__: { invoke: async (command: string, args: unknown) => {
      calls.push({ command, args });
      return answer;
    } },
  } });
  try {
    await assert.rejects(bootstrap(), /desktop_session_unavailable/);
    assert.equal(module.desktopSessionToken!(), null);
    for (const sessionToken of ['', 'bad\r\nheader', 'x'.repeat(161), 42]) {
      answer = { status: 200, body: JSON.stringify({ projectSlug: 'nous', sessionToken }) };
      await assert.rejects(bootstrap(), /desktop_session_unavailable/);
    }
    answer = { status: 200, body: JSON.stringify({ projectSlug: 'nous', sessionToken: token }) };
    const before = calls.length;
    const [first, second] = await Promise.all([bootstrap(), bootstrap()]);
    assert.deepEqual(first, { projectSlug: 'nous', sessionToken: token });
    assert.deepEqual(first, second);
    assert.equal(calls.length - before, 1);
    assert.deepEqual(calls.at(-1), { command: 'host_session_bootstrap', args: { session: '' } });
    assert.equal(module.desktopSessionToken!(), token);
    await bootstrap();
    assert.deepEqual(calls.at(-1), { command: 'host_session_bootstrap', args: { session: token } });
  } finally {
    if (original === undefined) Reflect.deleteProperty(globalThis, 'window');
    else Object.defineProperty(globalThis, 'window', { configurable: true, value: original });
  }
});
