import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachHostEndpoint } from '../host-endpoint-startup.js';
import { readHostEndpointHandoff } from '../host-endpoint-handoff.js';

const startPath = '/api/host-control/admission/start';
test('listening publishes a generated bearer for native routes only; close removes it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nous-startup-'));
  const server = createServer((_req, res) => res.end());
  const endpoint = attachHostEndpoint(server, dir);
  try {
    assert.equal(readHostEndpointHandoff(dir), null);
    assert.equal(endpoint.authorized(startPath, 'Bearer guessed'), false);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const handoff = readHostEndpointHandoff(dir);
    assert.ok(handoff);
    assert.match(handoff.token, /^[a-f0-9]{64}$/);
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    assert.equal(handoff.port, address.port);
    assert.equal(endpoint.authorized(startPath, `Bearer ${handoff.token}`), true);
    assert.equal(endpoint.authorized('/api/host-control/admission/resume', `Bearer ${handoff.token}`), true);
    assert.equal(endpoint.authorized('/api/project/switch', `Bearer ${handoff.token}`), false);
    assert.equal(endpoint.authorized(startPath, 'Bearer guessed'), false);
    assert.equal(endpoint.authorized(startPath, undefined), false);
    await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
    assert.equal(readHostEndpointHandoff(dir), null);
    assert.equal(endpoint.authorized(startPath, `Bearer ${handoff.token}`), false);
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
    assert.equal(b.authorized(startPath, `Bearer ${old.token}`), false);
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
    assert.equal(endpoint.authorized(startPath, 'Bearer guessed'), false);
  } finally { endpoint.dispose(); server.close(); rmSync(dir, { recursive: true, force: true }); }
});
