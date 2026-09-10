// Bounded Windows desktop smoke: existing packaged UI and real Tauri IPC.
// No backend, model calls, screenshots, browser storage reuse, or raw logs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const root = fileURLToPath(new URL('../../', import.meta.url));
const binary = path.join(process.env.CARGO_TARGET_DIR || path.join(root, '.cache/cargo-target-shared'), 'debug/nous-host.exe');
assert.equal(process.platform, 'win32', 'this proof requires the Windows desktop host');
const scratch = path.join(root, 'projects/nous/test');
await mkdir(scratch, { recursive: true });
const profile = await mkdtemp(path.join(scratch, 'tauri-window-'));
const server = net.createServer();
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = server.address().port;
await new Promise(resolve => server.close(resolve));
let browser;
let child;
let exited;
let spawnError;
let failure;
try {
  child = spawn(binary, [], {
    cwd: root,
    stdio: 'ignore',
    env: {
      ...process.env,
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`,
    },
  });
  child.once('exit', code => { exited = code; });
  child.once('error', () => { spawnError = true; });
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    assert.ok(!spawnError, 'desktop executable could not be launched');
    assert.equal(exited, undefined, `desktop exited before window readiness (code ${exited})`);
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 700 });
      break;
    } catch { await delay(150); }
  }
  assert.ok(browser, 'desktop WebView did not become available within 20 seconds');
  const context = browser.contexts()[0];
  let page;
  const pageDeadline = Date.now() + 10_000;
  while (Date.now() < pageDeadline) {
    page = context.pages().find(p => p.url().startsWith('http://tauri.localhost') || p.url().startsWith('https://tauri.localhost'));
    if (page) break;
    await delay(100);
  }
  assert.ok(page, 'desktop must load packaged tauri.localhost assets, not a development server');
  const failures = [];
  page.on('pageerror', error => failures.push({
    kind: error.name,
    readOnlyProperty: /read.only|readonly/i.test(error.message),
    property: /(?:property|properties) ['"]([A-Za-z_]+)['"]/.exec(error.message)?.[1],
    stackLocations: [...(error.stack || '').matchAll(/index-[A-Za-z0-9_-]+\.js:(\d+):(\d+)/g)].slice(0, 3).map(m => [Number(m[1]), Number(m[2])]),
  }));
  await page.reload({ waitUntil: 'domcontentloaded' });
  try {
    await page.locator('#root > *').first().waitFor({ state: 'visible', timeout: 10_000 });
  } catch {
    console.log(JSON.stringify({ renderErrors: failures.slice(0, 5), rootChildren: await page.locator('#root > *').count() }));
    throw new Error('packaged UI did not render');
  }
  try {
    await page.getByRole('status', { name: 'Desktop host connection' })
      .filter({ hasText: 'Desktop connected · launch unavailable' })
      .waitFor({ state: 'visible', timeout: 5_000 });
  } catch {
    // Structural diagnostics only; never dump rendered user content or storage.
    console.log(JSON.stringify(await page.evaluate(() => ({
      route: location.pathname,
      nativePresent: Boolean(window.__TAURI_INTERNALS__),
      statusMounted: Boolean(document.querySelector('[aria-label="Desktop host connection"]')),
      inputCount: document.querySelectorAll('input').length,
      rootChildren: document.querySelector('#root')?.childElementCount,
    }))));
    throw new Error('packaged desktop connection indicator did not become visible');
  }
  // The pane's controls now send, so if one is on screen here it must refuse.
  //
  // Whether the pane mounts depends on whether a Nous service is running. With
  // one, workspace bootstrap succeeds and the Work surface appears; without
  // one, the app stops at its service screen — a desktop that cannot reach its
  // lifecycle authority must not show controls over work it cannot resolve.
  // Both are honest, so the pane is asserted CONDITIONALLY, and its absence is
  // checked to be the bootstrap screen rather than a silent render failure.
  //
  // Bootstrap is asynchronous: sampling the DOM immediately would catch the
  // "Connecting…" frame and misreport a healthy service as a failed one. So
  // wait for either outcome to settle first.
  await page.waitForFunction(() => Boolean(document.querySelector('[aria-label="Live host output"]'))
    || /Nous service unavailable/.test(document.body.textContent ?? ''), null, { timeout: 15_000 })
    .catch(() => {});
  const pane = await page.evaluate(() => {
    const section = document.querySelector('[aria-label="Live host output"]');
    if (!section) {
      return { mounted: false, serviceUnavailable: /Nous service unavailable|Connecting to the local Nous service/.test(document.body.textContent ?? '') };
    }
    const buttons = Array.from(section.querySelectorAll('button'));
    return {
      mounted: true,
      buttons: buttons.length,
      enabled: buttons.filter((button) => !button.disabled).length,
      unbound: /No session is bound\./.test(section.textContent ?? ''),
    };
  });
  if (pane.mounted) {
    assert.equal(pane.buttons, 4, 'every host control is rendered');
    assert.equal(pane.enabled, 0, 'no control may be pressable while nothing is admitted');
    assert.equal(pane.unbound, true, 'an unbound pane says so rather than implying a session');
  } else {
    assert.equal(pane.serviceUnavailable, true,
      'without a lifecycle service the desktop must say so, not render controls or a blank surface');
  }
  // Record how far the app actually got, so a run cannot report success while
  // still sitting on the bootstrap screen.
  const bootstrapped = pane.mounted;

  const result = await page.evaluate(async () => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const epoch = await invoke('host_epoch');
    const response = await invoke('host_control', {
      request: {
        contractVersion: 'nous_local_host/v1',
        requestId: crypto.randomUUID(),
        hostEpoch: epoch,
        identity: { projectId: 'nous', sessionId: 'desktop-smoke', executionId: 'unadmitted' },
        operation: 'start',
        body: {},
      },
    });
    return { epoch, status: response.status, reason: response.reason };
  });
  assert.match(result.epoch, /^[0-9a-f-]{36}$/);
  assert.equal(result.status, 'rejected');
  // An unadmitted start must be refused either way, but WHICH refusal is the
  // interesting part. With no service the host cannot reach an authority at
  // all; with one running it reaches it and is told this execution was never
  // admitted. Both are correct here — what must never appear is acceptance.
  assert.ok(['authority_unavailable', 'not_admitted'].includes(result.reason),
    `an unadmitted start must be refused, got ${result.reason}`);
  // Record which boundary answered, so a run that silently lost its service
  // is not mistaken for one that proved the live path.
  const serviceReachable = result.reason === 'not_admitted';
  const terminal = await page.evaluate(async (epoch) => {
    const runtime = window.__TAURI_INTERNALS__;
    const listeners = [];
    for (const event of ['nous://output', 'nous://event']) {
      const eventId = await runtime.invoke('plugin:event|listen', {
        event, target: { kind: 'WebviewWindow', label: 'operator' },
        handler: runtime.transformCallback(() => {}),
      });
      listeners.push({ event, eventId });
    }
    for (const listener of listeners) await runtime.invoke('plugin:event|unlisten', listener);
    try {
      await runtime.invoke('host_terminal_reply', { request: {
        contractVersion: 'nous_terminal_reply/v1', hostEpoch: epoch,
        identity: { projectId: 'nous', sessionId: 'desktop-smoke', executionId: 'unadmitted' },
        incarnation: crypto.randomUUID(), sequence: 0, cursorPositionReplies: 1,
      } });
      return 'unexpected_success';
    } catch (reason) { return reason === 'not_owned' ? 'not_owned' : 'wrong_refusal'; }
  }, result.epoch);
  assert.equal(terminal, 'not_owned', 'terminal IPC is registered but never writes to an unowned process');
  // The packaged window reads the service through the host, because it holds
  // no API token of its own. With no service running there is no endpoint
  // handoff to read, so the honest answer is that the authority is
  // unavailable — never a fabricated body, and never the credential itself.
  const read = await page.evaluate(async () => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const attempts = {};
    try {
      attempts.allowed = await invoke('host_api_read', { path: '/api/project', session: 'probe' });
    } catch (reason) { attempts.allowed = `refused:${reason}`; }
    try {
      // A path outside the allow-list must be refused by the host itself,
      // before any credential is spent on it.
      attempts.forbidden = await invoke('host_api_read', { path: '/api/project/switch', session: 'probe' });
    } catch (reason) { attempts.forbidden = `refused:${reason}`; }
    return attempts;
  });
  if (serviceReachable) {
    // The live path: the host spent its credential and the service answered.
    // 200 is the proof that a packaged window with no API token of its own can
    // read the data its UI renders.
    assert.equal(read.allowed?.status, 200,
      `an allow-listed read must succeed through the host against a live service, got ${JSON.stringify(read.allowed)}`);
    assert.equal(typeof read.allowed?.body, 'string');
  } else {
    assert.equal(read.allowed, 'refused:authority_unavailable',
      'without a published endpoint the host must report the authority is unavailable');
  }
  // The allow-list is refused by the host itself, before any credential is
  // spent — so this holds whether or not a service is running.
  assert.equal(read.forbidden, 'refused:unsupported_operation',
    'a path outside the read allow-list must be refused by the host, not forwarded');

  const packagedUrl = page.url();
  await page.goto('data:text/html,untrusted-navigation-probe', { timeout: 2_000 }).catch(() => {});
  assert.equal(page.url(), packagedUrl, 'operator window must refuse navigation away from its packaged origin');
  assert.equal(await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('host_epoch')), result.epoch);
  console.log(`PASS: packaged React root visible; real host epoch IPC; unadmitted start refused; external navigation blocked; ${
    serviceReachable
      ? 'live service reached — allow-listed read answered 200, forbidden path refused by the host'
      : 'no service running — reads reported the authority unavailable (live read path NOT exercised)'
  }; workspace ${bootstrapped ? 'BOOTSTRAPPED — the Work surface and its host pane mounted' : 'did not bootstrap — the app stopped at its service screen'}`);
} catch (error) {
  failure = error;
} finally {
  await browser?.close().catch(() => {});
  const cleanupErrors = [];
  try {
    if (child?.pid && exited === undefined) {
      // Only the exact process tree created above, never a name-based kill.
      const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      await Promise.race([once(killer, 'exit'), delay(5_000)]);
      if (exited === undefined) await Promise.race([once(child, 'exit'), delay(5_000)]);
      assert.notEqual(exited, undefined, 'owned desktop process did not exit within cleanup deadline');
    }
  } catch { cleanupErrors.push(new Error('owned desktop process cleanup failed')); }
  try {
    await rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
  } catch { cleanupErrors.push(new Error('disposable WebView profile cleanup failed')); }
  if (cleanupErrors.length) {
    failure = new AggregateError(failure ? [failure, ...cleanupErrors] : cleanupErrors, 'desktop smoke or cleanup failed');
  }
}
if (failure) throw failure;
