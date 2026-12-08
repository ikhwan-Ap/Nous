/**
 * A user who can never reach Start has no path into the product.
 *
 * Measured against the live service before this suite existed: every row from
 * `/api/lifecycle/recent-work` came back with an EMPTY `executionId` — they are
 * `tool:Bash` and `host:turn:completed` rows — and the live database held ZERO
 * `orchestration_executions`. So `selectedExecutionId` was always null, the
 * admission read was never enabled, and the Start pane bound to nothing. The
 * route was not at fault: it selects the id correctly when one exists. Nothing
 * reachable from the desktop could create one.
 *
 * These are the two rules that follow:
 *   1. With no admitted execution the surface must OFFER to create one, rather
 *      than rendering nothing at all.
 *   2. What it offers must be a real request to lifecycle authority — never a
 *      renderer-invented identity, which is what admission exists to refuse.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { describe } from 'node:test';
import {
  describeSessionLauncher,
  readStartedDesktopSession,
} from './desktop-session-start';

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

describe('the surface offers a way to get an admitted execution', () => {
  test('with no execution selected, starting a new session is offered', () => {
    // RED: the canvas rendered `<HostSessionPane executionId={null} …/>` and the
    // pane bound nothing, so no Start control appeared anywhere on screen.
    const launcher = describeSessionLauncher({ hostPresent: true, executionId: null, starting: false });
    assert.equal(launcher.offered, true, 'the operator needs a way in');
    assert.equal(launcher.enabled, true);
    assert.match(launcher.label, /new session/i);
  });

  test('it is not offered once an execution is already open', () => {
    // A second launcher beside a live session would be a second way to start
    // work the pane already owns.
    const launcher = describeSessionLauncher({ hostPresent: true, executionId: 'exec-1', starting: false });
    assert.equal(launcher.offered, false);
  });

  test('after the operator closes the session, the way back in returns', () => {
    // RED, measured on the live window: pressing Close left Start and Close
    // both disabled, the composer back to its refusal, and NO New Session
    // control anywhere — the execution id outlived the session it named, so
    // the launcher stayed hidden and the operator was stranded for good.
    const launcher = describeSessionLauncher({
      hostPresent: true,
      executionId: 'exec-1',
      ended: true,
      starting: false,
    });
    assert.equal(launcher.offered, true, 'a finished session must not close the only door');
    assert.equal(launcher.enabled, true);
  });

  test('without a host it states the frozen reason instead of offering a dead control', () => {
    const launcher = describeSessionLauncher({ hostPresent: false, executionId: null, starting: false });
    assert.equal(launcher.enabled, false);
    assert.equal(launcher.refusal, 'This build has no local host, so it cannot run a coding CLI.');
  });

  test('a request in flight shows progress rather than accepting a second one', () => {
    const launcher = describeSessionLauncher({ hostPresent: true, executionId: null, starting: true });
    assert.equal(launcher.enabled, false);
    assert.match(launcher.label, /starting/i);
    assert.equal(launcher.refusal, null, 'working is not a refusal');
  });
});

describe('the created session is the authority’s answer, never the renderer’s', () => {
  test('a well-formed answer yields the execution the service named', () => {
    const parsed = readStartedDesktopSession({
      status: 'started',
      executionId: 'desktop-session-abc',
      taskId: 'desktop-session-abc',
    });
    assert.deepEqual(parsed, { ok: true, executionId: 'desktop-session-abc' });
  });

  test('an answer that names no execution is not a started session', () => {
    for (const body of [
      { status: 'started' },
      { status: 'started', executionId: '' },
      { status: 'refused', reason: 'authority_unavailable' },
      { status: 'started', executionId: 'has spaces' },
      { executionId: 'desktop-session-abc' },
      null,
      'started',
      [],
    ]) {
      const parsed = readStartedDesktopSession(body);
      assert.equal(parsed.ok, false, `${JSON.stringify(body)} must not be read as a session`);
    }
  });

  test('the refusal reason is carried when the service gave one', () => {
    const parsed = readStartedDesktopSession({ status: 'refused', reason: 'authority_unavailable' });
    assert.equal(parsed.ok, false);
    assert.equal(parsed.ok === false ? parsed.reason : null, 'authority_unavailable');
  });
});

describe('creation belongs to lifecycle authority', () => {
  test('the renderer never mints an execution identity', () => {
    const source = read('src', 'lib', 'desktop-session-start.ts');
    for (const minted of ['randomUUID', 'Math.random', 'Date.now()']) {
      assert.equal(source.includes(minted), false,
        `${minted} would invent an identity no authority admitted`);
    }
  });

  test('the service route registers through the existing submission authority', () => {
    // Not ad-hoc SQL: `registerActiveSubmission` is what writes
    // `orchestration_executions`, emits the `started` event and projects the
    // mandatory floor, all on one transaction.
    const route = read('architecture', 'src', 'routes', 'desktop-session-routes.ts');
    assert.match(route, /registerActiveSubmission/,
      'execution identity must be created by its existing owner');
    assert.doesNotMatch(route, /INSERT\s+INTO/i,
      'the route must not write orchestration tables itself');
  });

  test('the renderer names no execution and the host supplies one bounded receipt', () => {
    const renderer = read('src', 'lib', 'desktop-session-start.ts');
    assert.match(renderer, /invoke\(['"]host_session_start['"],\s*\{\s*session\s*\}\)/,
      'the renderer sends only its durable session binding');
    const invokeCall = /invoke\(['"]host_session_start['"],\s*(\{[^}]*\})\)/.exec(renderer);
    assert.ok(invokeCall);
    for (const chosen of ['executionId', 'taskId', 'runId', 'planId', 'receipt']) {
      assert.equal(invokeCall[1].includes(chosen), false,
        `${chosen} would make the renderer a dispatch authority`);
    }

    const route = read('architecture', 'src', 'routes', 'desktop-session-routes.ts');
    // Project and session scope are the server's own, exactly as every other
    // host-control surface resolves them. The host receipt cannot select either.
    assert.match(route, /activeProjectId/);
    assert.match(route, /activeSessionId/);
    assert.match(route, /validateHostDispatchReceipt/);

    const rust = read('src-tauri', 'src', 'bridge.rs');
    assert.match(rust, /"receipt"/,
      'native run/task/execution identity is a host fact, so Rust produces the receipt');
  });

  test('every active kept host command the renderer invokes is declared to the host ACL, and removed V1 PTY commands stay absent', () => {
    // Registration, permission and grant are three separate facts in Tauri v2,
    // so this asserts all three for every active kept host command the renderer
    // calls (`desktop-api-transport.ts`), and verifies the removed V1 PTY
    // commands stay absent from the Rust host manifest, ACL, and binary.
    const sources = read('src', 'lib', 'desktop-api-transport.ts');
    const invoked = new Set(Array.from(sources.matchAll(/invoke\(['"]([a-z_]+)['"]/g), (m) => m[1]));
    assert.ok(invoked.has('host_session_bootstrap'), 'desktop bootstrap must still call host_session_bootstrap');
    assert.ok(invoked.has('host_api_read'), 'desktop reads must still call host_api_read');

    const manifest = read('src-tauri', 'build.rs');
    const capability = read('src-tauri', 'capabilities', 'operator.json');
    const bin = read('src-tauri', 'src', 'bin', 'nous-host.rs');
    for (const command of invoked) {
      assert.match(bin, new RegExp(`fn ${command}\\b`),
        `${command} has no handler`);
      assert.ok(manifest.includes(`"${command}"`),
        `${command} is not in the Tauri command manifest, so its permission is never generated`);
      assert.ok(capability.includes(`"allow-${command.replace(/_/g, '-')}"`),
        `${command} is not granted to the operator webview, so every call is refused`);
    }
    for (const removed of ['host_control', 'host_epoch', 'host_terminal_reply', 'host_session_start']) {
      assert.doesNotMatch(bin, new RegExp(`fn ${removed}\\b`),
        `removed V1 PTY command ${removed} must not have a handler`);
      assert.equal(manifest.includes(`"${removed}"`), false,
        `removed V1 PTY command ${removed} must not stay in build.rs`);
      assert.equal(capability.includes(`"allow-${removed.replace(/_/g, '-')}"`), false,
        `removed V1 PTY command ${removed} must not stay granted in operator.json`);
    }
  });
});
