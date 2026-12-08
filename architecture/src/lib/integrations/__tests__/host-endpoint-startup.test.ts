import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachHostEndpoint, isDesktopReadPath } from '../host-endpoint-startup.js';
import { readHostEndpointHandoff } from '../host-endpoint-handoff.js';

const startPath = '/api/host-control/admission/start';

/**
 * The packaged desktop origin has no Vite proxy, so it carries no
 * `NOUS_V2_API_TOKEN` and every protected read 401s — workspace bootstrap
 * halts and the Work page never mounts. The native handoff credential is the
 * only secret the desktop legitimately holds, so it authorizes a bounded set
 * of READS as well as admission. What must never widen: the method, and the
 * exactness of the paths.
 */
test('the desktop read allow-list admits only exact GET read paths', () => {
  for (const allowed of ['/api/project', '/api/session', '/api/lifecycle/recent-work',
    '/api/lifecycle/decisions',
    // The canonical acceptance read. Same guard shape as recent-work: GET,
    // validated slug, known project, and a 403 unless it matches the active
    // project. It is one exact bounded read, never a family or a proxy.
    '/api/lifecycle/workspace-projection',
    '/api/host-control/admission-status', '/api/health', '/api/governance/gates',
    '/api/host-control/start-context']) {
    assert.equal(isDesktopReadPath(allowed), true, allowed);
    assert.equal(isDesktopReadPath(`${allowed}?projectSlug=nous`), true, `${allowed} with a query`);
  }
  for (const denied of [
    // Mutations that a prefix match would have swept in.
    '/api/project/switch', '/api/session/switch',
    // The privileged control surface: admission-status is a read, start is not.
    '/api/host-control', '/api/host-control/admission/start',
    // Path trickery around the exact match.
    '/api/projectile', '/api/project/', '//api/project', '/API/PROJECT',
    '/api/project/../project/switch', '/api/lifecycle', '',
    // The start-context pickup is one exact read, not a family of them.
    '/api/host-control/start-context/', '/api/host-control/start',
    '/api/host-control/start-contexts',
    // The canonical read is exact too: no sibling, no trailing-slash family,
    // and no lifecycle prefix that would sweep in every route beneath it.
    '/api/lifecycle/workspace-projections', '/api/lifecycle/workspace-projection/',
    '/api/lifecycle/workspace', '/api/lifecycle/workspace-projection/write',
    '/api/lifecycle/decisions/', '/api/lifecycle/decision',
    // CUT-5 removed routes stay absent from the desktop read allow-list.
    '/api/artifacts', '/api/projects', '/api/graphify/status', '/api/graphify/view',
    '/api/alerts', '/api/smoke/summary', '/api/smoke/checklist/v2',
  ]) {
    assert.equal(isDesktopReadPath(denied), false, denied);
  }
});
test('listening publishes a generated bearer for native routes only; close removes it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nous-startup-'));
  const server = createServer((_req, res) => res.end());
  const endpoint = attachHostEndpoint(server, dir);
  try {
    assert.equal(readHostEndpointHandoff(dir), null);
    assert.equal(endpoint.authorized(startPath, 'Bearer guessed', 'POST'), false);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const handoff = readHostEndpointHandoff(dir);
    assert.ok(handoff);
    assert.match(handoff.token, /^[a-f0-9]{64}$/);
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    assert.equal(handoff.port, address.port);
    assert.equal(endpoint.authorized(startPath, `Bearer ${handoff.token}`, 'POST'), true);
    assert.equal(endpoint.authorized('/api/host-control/admission/resume', `Bearer ${handoff.token}`, 'POST'), true);
    const bootstrap = '/api/host-control/session/bootstrap';
    const newSession = '/api/host-control/session/start';
    for (const nativeSessionPath of [bootstrap, newSession]) {
      assert.equal(endpoint.authorized(nativeSessionPath, `Bearer ${handoff.token}`, 'POST'), true);
      for (const method of ['GET', 'PUT', 'DELETE']) {
        assert.equal(endpoint.authorized(nativeSessionPath, `Bearer ${handoff.token}`, method), false);
      }
      assert.equal(endpoint.authorized(`${nativeSessionPath}?projectSlug=foreign`, `Bearer ${handoff.token}`, 'POST'), false);
      assert.equal(endpoint.authorized(nativeSessionPath, 'Bearer guessed', 'POST'), false);
    }
    assert.equal(endpoint.authorized('/api/project/switch', `Bearer ${handoff.token}`, 'POST'), false);
    assert.equal(endpoint.authorized(startPath, 'Bearer guessed', 'POST'), false);
    assert.equal(endpoint.authorized(startPath, undefined, 'POST'), false);
    await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
    assert.equal(readHostEndpointHandoff(dir), null);
    assert.equal(endpoint.authorized(startPath, `Bearer ${handoff.token}`, 'POST'), false);
  } finally {
    endpoint.dispose();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the published credential authorizes bounded desktop reads, and only as GET', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nous-startup-'));
  const server = createServer();
  const endpoint = attachHostEndpoint(server, dir);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const handoff = readHostEndpointHandoff(dir)!;
    const bearer = `Bearer ${handoff.token}`;

    assert.equal(endpoint.authorized('/api/project', bearer, 'GET'), true);
    assert.equal(endpoint.authorized('/api/session?projectSlug=nous', bearer, 'GET'), true);
    // A read path is not a write seam: the same credential must not POST it.
    assert.equal(endpoint.authorized('/api/project', bearer, 'POST'), false);
    // Admission stays POST-only, exactly as before this allow-list existed.
    assert.equal(endpoint.authorized(startPath, bearer, 'POST'), true);
    assert.equal(endpoint.authorized(startPath, bearer, 'GET'), false);
    // Neither surface is reachable with the wrong credential.
    assert.equal(endpoint.authorized('/api/project', 'Bearer guessed', 'GET'), false);
    assert.equal(endpoint.authorized('/api/project', undefined, 'GET'), false);
    // Paths outside both allow-lists stay closed to this credential.
    assert.equal(endpoint.authorized('/api/project/switch', bearer, 'GET'), false);
    assert.equal(endpoint.authorized('/api/graphify', bearer, 'GET'), false);
    // An unnamed or unexpected method authorizes nothing: Node leaves
    // `req.method` optional, and defaulting it would silently pick a boundary.
    assert.equal(endpoint.authorized(startPath, bearer, undefined), false);
    assert.equal(endpoint.authorized('/api/project', bearer, undefined), false);
    assert.equal(endpoint.authorized('/api/project', bearer, 'DELETE'), false);
    assert.equal(endpoint.authorized('/api/project', bearer, 'get'), false);
  } finally {
    endpoint.dispose();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('restarts rotate the credential and older shutdown preserves a newer instance', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nous-startup-'));
  const first = createServer();
  const second = createServer();
  const a = attachHostEndpoint(first, dir);
  const b = attachHostEndpoint(second, dir);
  try {
    first.listen(0, '127.0.0.1'); await once(first, 'listening');
    const old = readHostEndpointHandoff(dir)!;
    second.listen(0, '127.0.0.1'); await once(second, 'listening');
    const current = readHostEndpointHandoff(dir)!;
    assert.notEqual(old.token, current.token);
    assert.equal(b.authorized(startPath, `Bearer ${old.token}`, 'POST'), false);
    a.dispose();
    assert.deepEqual(readHostEndpointHandoff(dir), current);
    b.dispose();
    assert.equal(readHostEndpointHandoff(dir), null);
  } finally { a.dispose(); b.dispose(); first.close(); second.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a public listener never publishes a native credential', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nous-startup-'));
  const server = createServer();
  const endpoint = attachHostEndpoint(server, dir);
  try {
    server.listen(0, '0.0.0.0'); await once(server, 'listening');
    assert.equal(readHostEndpointHandoff(dir), null);
    assert.equal(endpoint.authorized(startPath, 'Bearer guessed', 'POST'), false);
  } finally { endpoint.dispose(); server.close(); rmSync(dir, { recursive: true, force: true }); }
});
