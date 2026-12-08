import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const server = [
  readFileSync(new URL('../../server.ts', import.meta.url), 'utf8'),
  readFileSync(new URL('../../lib/server/http-app.ts', import.meta.url), 'utf8'),
  readFileSync(new URL('../../lib/server/route-handlers.ts', import.meta.url), 'utf8'),
].join('\n');
const hostDispatch = readFileSync(new URL('../../routes/host-control-dispatch.ts', import.meta.url), 'utf8');

test('server owns native endpoint publication and installs a separate restricted auth branch', () => {
  assert.match(server, /const nativeEndpoint = attachHostEndpoint\(server\)/);
  assert.match(server, /nativeEndpoint\.authorized\(req\.url/);
  // The branch may be commented between its condition and its arms, so the
  // separate auth path is asserted by both parts existing rather than by them
  // being adjacent.
  assert.match(server, /isNativeAdmissionPath\(req\.url\)/);
  assert.match(server, /^\s*\?\s*nativeAuthorized\s*$/m);
  assert.ok(server.indexOf('nativeEndpoint.authorized(req.url') < server.indexOf('const requestSession = await requestSessionScope(req)'));
});

test('native route reuses resolved session and canonical composer without an outbound adapter', () => {
  assert.match(server, /routeHostControlDispatch\(req, res, \{/);
  assert.match(hostDispatch, /const nativeContext = \{/);
  assert.match(hostDispatch, /routeNativeAdmission\(req, res, nativeContext\)/);
  assert.match(hostDispatch, /activeSessionId: sessionToken/);
  assert.match(hostDispatch, /composeTaskContext,/);
  assert.ok(hostDispatch.indexOf('const sessionToken = requestSession.boundSessionToken') < hostDispatch.indexOf('routeNativeAdmission(req'));
  // No endpoint, port, or host credential may be configured at this seam:
  // choosing where and how a host runs is not Nous's to decide. The bound
  // SESSION token is the request's own resolved scope and is required above,
  // so the forbidden set names host location and secrets rather than "token".
  const seam = hostDispatch.slice(hostDispatch.indexOf('const nativeContext = {'), hostDispatch.indexOf('routeNativeStartContext(req'));
  assert.doesNotMatch(seam, /endpoint|\bport\b|apiKey|credential|password|Bearer/i);
});

test('the start-context pickup shares the admission route\'s exact scope', () => {
  // A pickup built from its own context could resolve a different project,
  // session, or composer than the start route validated — a second and weaker
  // path to the mandatory floor. Passing the same object is what forbids that.
  assert.match(hostDispatch, /routeNativeStartContext\(req, res, nativeContext\)/);
  assert.ok(hostDispatch.indexOf('routeNativeAdmission(req, res, nativeContext)') < hostDispatch.indexOf('routeNativeStartContext(req, res, nativeContext)'));
  assert.equal(hostDispatch.match(/nativeContext\b/g)?.length, 3, 'one context, built once and passed to both routes');
});
