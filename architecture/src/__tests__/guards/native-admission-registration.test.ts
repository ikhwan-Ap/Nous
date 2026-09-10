import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const server = readFileSync(new URL('../../server.ts', import.meta.url), 'utf8');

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
  assert.match(server, /routeNativeAdmission\(req, res, \{/);
  assert.match(server, /activeSessionId: sessionToken/);
  assert.match(server, /composeTaskContext,/);
  assert.ok(server.indexOf('const sessionToken = requestSession.boundSessionToken') < server.indexOf('routeNativeAdmission(req'));
});
