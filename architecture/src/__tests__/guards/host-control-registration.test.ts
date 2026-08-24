import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * H0 host-control wiring guard.
 *
 * The control seam is only reachable in web/dev if the server actually
 * registers it, and it is only *safe* if the server keeps owning scope.
 * These assertions are about the wiring contract, not about route behaviour,
 * which host-control-routes.test.ts covers directly.
 */
const ROOT = process.cwd();
const SERVER = readFileSync(join(ROOT, 'architecture/src/server.ts'), 'utf8');

test('server registers the host-control route in the fan-in chain', () => {
  assert.match(SERVER, /import \{ routeHostControl \} from '\.\/routes\/host-control-routes\.js';/);
  assert.match(SERVER, /await routeHostControl\(req, res, \{/);
});

test('server supplies host-control scope it owns, never caller-supplied scope', () => {
  const call = SERVER.slice(
    SERVER.indexOf('await routeHostControl(req, res, {'),
  );
  const block = call.slice(0, call.indexOf('})) return;') + 3);
  assert.notEqual(block.length, 3);

  // Scope comes from server state, not from the request.
  assert.match(block, /activeProjectId\b/);
  assert.match(block, /activeSessionId\b/);
  assert.match(block, /allowedOrigins: ALLOWED_ORIGINS/);
  assert.match(block, /maxBodyBytes: MAX_BODY_BYTES/);

  // Both scope values must be derived from server-owned state: the active slug's
  // registered lifecycle identity and the resolved workspace session.
  assert.match(SERVER, /const activeProjectId = resolveLifecycleProjectId\(requestProject\)/);
  assert.match(block, /activeSessionId: resolved\.sessionToken/);
  // resolveSession is called with a null body so no request field can steer scope.
  assert.match(SERVER, /const resolved = await resolveSession\(req, null, \{ autoInit: false \}\);/);

  // The host owns provider/model/worktree/command/executable/cwd/credentials.
  // None of them may be configured from the Nous side of this seam.
  for (const forbidden of [
    /\bmodel\b/i,
    /\bcommand\b/i,
    /\bexecutable\b/i,
    /\bcwd\b/i,
    /\bworktree\b/i,
    /\bapiKey\b/i,
    /\bcredential/i,
    /\bwsUrl\b/i,
    /\bwebsocket\b/i,
    /\bport\b/i,
    /\bapproval/i,
  ]) {
    assert.doesNotMatch(block, forbidden, `host-control wiring must not carry ${forbidden}`);
  }
});

test('host-control is auth-protected and rate-limited like every other control surface', () => {
  // Starting and stopping admitted work is the most privileged thing this
  // server exposes. It must sit behind the same bearer-token and rate-limit
  // gate as the other mutating API prefixes, not below it.
  const prefixes = SERVER.slice(
    SERVER.indexOf('const PROTECTED_PREFIXES ='),
  ).split('\n')[0];
  assert.match(prefixes, /'\/api\/host-control'/);

  // The gate runs before the fan-in, so registration must come after it.
  assert.ok(
    SERVER.indexOf('if (requiresProtection(req.url))')
      < SERVER.indexOf('await routeHostControl(req, res, {'),
    'host-control must be registered after the protection gate',
  );
});

test('host-control seam never imports a host-specific execution controller', () => {
  const adapter = readFileSync(
    join(ROOT, 'architecture/src/lib/integrations/host-control-adapter.ts'),
    'utf8',
  );
  const routes = readFileSync(
    join(ROOT, 'architecture/src/routes/host-control-routes.ts'),
    'utf8',
  );
  for (const source of [adapter, routes]) {
    assert.doesNotMatch(source, /claude-code-adapter\.js/);
    assert.doesNotMatch(source, /@anthropic-ai\//);
    assert.doesNotMatch(source, /child_process/);
  }
});

test('host-control persistence resolver adds no schema or migration of its own', () => {
  const resolver = readFileSync(
    join(ROOT, 'architecture/src/lib/persistence/host-control-executions.ts'),
    'utf8',
  );
  assert.doesNotMatch(resolver, /CREATE TABLE/i);
  assert.doesNotMatch(resolver, /ALTER TABLE/i);
  assert.doesNotMatch(resolver, /INSERT INTO/i);
  assert.doesNotMatch(resolver, /UPDATE /i);
  assert.doesNotMatch(resolver, /DELETE /i);
});
