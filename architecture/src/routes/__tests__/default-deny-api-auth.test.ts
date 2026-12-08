import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BRAND_SESSION_HEADER } from '../../lib/brand/brand-identity.js';
import { readHostEndpointHandoff } from '../../lib/integrations/host-endpoint-handoff.js';

const REPO_ROOT = join(import.meta.dirname, '..', '..', '..', '..');
const SERVER_ENTRY = join(REPO_ROOT, 'architecture', 'src', 'server.ts');
const TEST_TOKEN = 'us02-default-deny-test-token-0123456789abcdef';
const ALLOWED_ORIGIN = 'http://127.0.0.1:4501';

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createNetServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('failed to allocate loopback port')));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function extractStartupJson(stdout: string): Record<string, unknown> | null {
  const markerIdx = stdout.indexOf('"NOUS_V2_SERVER_RUNNING"');
  if (markerIdx < 0) return null;
  const openIdx = stdout.lastIndexOf('{', markerIdx);
  if (openIdx < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = openIdx; i < stdout.length; i++) {
    const ch = stdout[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(stdout.slice(openIdx, i + 1)) as Record<string, unknown>;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function rawHttpRequest(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, method, path, headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.once('error', reject);
    req.end();
  });
}

describe('US-02 default-deny /api auth and single CORS source (live HTTP)', () => {
  let tmpDir = '';
  let tempUserDir = '';
  let serverPort = 0;
  let baseUrl = '';
  let child: ChildProcess | null = null;
  let startupPayload: Record<string, unknown> = {};

  before(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'nous-us02-auth-'));
    const tempRoot = join(tmpDir, 'root');
    tempUserDir = join(tmpDir, 'user');
    mkdirSync(tempRoot, { recursive: true });
    mkdirSync(tempUserDir, { recursive: true });

    serverPort = await getFreePort();
    baseUrl = `http://127.0.0.1:${serverPort}`;

    child = spawn(process.execPath, ['--import', 'tsx', SERVER_ENTRY], {
      cwd: REPO_ROOT,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: tempUserDir,
        USERPROFILE: tempUserDir,
        LOCALAPPDATA: tempUserDir,
        NOUS_ROOT: tempRoot,
        NOUS_PROJECT_SLUG: 'nous',
        NOUS_DATABASE_URL: '',
        NOUS_V2_BIND: '127.0.0.1',
        NOUS_V2_PORT: String(serverPort),
        NOUS_V2_API_TOKEN: TEST_TOKEN,
        NOUS_V2_ALLOWED_ORIGIN: ALLOWED_ORIGIN,
        NOUS_V2_RATE_LIMIT_PER_MINUTE: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    startupPayload = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`server startup timed out.\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      }, 15_000);

      child!.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
        const parsed = extractStartupJson(stdout);
        if (parsed) {
          clearTimeout(timer);
          resolve(parsed);
        }
      });

      child!.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });

      child!.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });

      child!.once('exit', (code, signal) => {
        clearTimeout(timer);
        reject(new Error(`server exited before ready (code=${code}, signal=${signal}).\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      });
    });
  });

  after(async () => {
    if (child && child.exitCode === null) {
      const exited = new Promise<void>((resolve) => {
        child!.once('exit', () => resolve());
      });
      child.kill('SIGTERM');
      const forceKill = setTimeout(() => {
        if (child && child.exitCode === null) child.kill('SIGKILL');
      }, 3_000);
      await exited;
      clearTimeout(forceKill);
    }
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  test('startup JSON reports truthful token_or_native_handoff auth mode', () => {
    assert.equal(startupPayload.status, 'NOUS_V2_SERVER_RUNNING');
    assert.equal(startupPayload.auth, 'token_or_native_handoff');

    const source = readFileSync(SERVER_ENTRY, 'utf8');
    assert.match(source, /auth:\s*API_TOKEN \? 'token_or_native_handoff' : 'native_handoff_only'/);
    assert.doesNotMatch(source, /open_localhost/);
  });

  test('GET /api/health returns 200 without a token', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = await res.json() as { status?: string };
    assert.equal(body.status, 'ok');
  });

  test('unauthenticated /api variants including multi-slash, HEAD /api/health, and query-bearing health return 401', async () => {
    for (const [method, path] of [
      ['GET', '/api/unmapped-future-endpoint'],
      ['GET', '/api/unmapped-future-endpoint?probe=1'],
      ['POST', '/api/health'],
      ['POST', '/api/health?probe=1'],
      ['PUT', '/api/health'],
      ['DELETE', '/api/health'],
      ['HEAD', '/api/health'],
      // M-1: routeGovernance only serves exact GET /api/health without a query
      // string, so requiresProtection exempts only exact GET /api/health and
      // consistently denies GET /api/health?probe=1 with 401 when unauthenticated.
      ['GET', '/api/health?probe=1'],
      ['GET', '/api'],
      ['GET', '/api/'],
      ['GET', '/api//x'],
      ['GET', '/api//health'],
      ['GET', '/api/health/extra'],
      ['GET', '/api/healthz'],
      ['GET', '/api/dashboard/settings'],
      // C-1 / I-1: leading multi-slash bypasses must never evade /api default-deny
      // auth (even for removed /api/browser-tasks paths) or exempt /api/health.
      ['GET', '//api/browser-tasks/123'],
      ['GET', '///api/browser-tasks/123'],
      ['GET', '//api/browser-tasks/123/evidence'],
      ['GET', '//api/browser-tasks/123/activity'],
      ['POST', '//api/browser-tasks/123/actions'],
      ['GET', '//api/health'],
      ['GET', '///api/health'],
    ] as const) {
      const rawRes = await rawHttpRequest(serverPort, method, path);
      assert.equal(rawRes.status, 401, `raw ${method} ${path} must return 401 without a token (never 404 or open)`);
      assert.match(String(rawRes.headers['www-authenticate'] ?? ''), /Bearer/);
      if (method === 'HEAD') {
        assert.equal(rawRes.body, '');
      } else {
        const body = JSON.parse(rawRes.body) as { error?: { message?: string } };
        assert.equal(body.error?.message, 'unauthorized');
      }

      const fetchRes = await fetch(`${baseUrl}${path}`, { method });
      assert.equal(fetchRes.status, 401, `fetch ${method} ${path} must return 401 without a token`);
      assert.match(fetchRes.headers.get('www-authenticate') ?? '', /Bearer/);
      if (method !== 'HEAD') {
        const fetchBody = await fetchRes.json() as { error?: { message?: string } };
        assert.equal(fetchBody.error?.message, 'unauthorized');
      }
    }

    const wrongTokenRes = await fetch(`${baseUrl}/api/unmapped-future-endpoint`, {
      headers: { Authorization: 'Bearer invalid-token-value' },
    });
    assert.equal(wrongTokenRes.status, 401);
  });

  test('authorized request with valid token reaches protected routes while removed routes return 404', async () => {
    const projectRes = await fetch(`${baseUrl}/api/project`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    assert.equal(projectRes.status, 200);

    const gatesRes = await fetch(`${baseUrl}/api/governance/gates`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    assert.equal(gatesRes.status, 200);

    // Removed legacy /api/dashboard/settings returns 404 when authenticated
    // (while still returning 401 when unauthenticated above).
    const removedRes = await fetch(`${baseUrl}/api/dashboard/settings`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    assert.equal(removedRes.status, 404);

    // With a valid token, unmapped /api paths (including query-bearing /api/health)
    // clear auth and fall through to 404.
    const unmappedRes = await fetch(`${baseUrl}/api/unmapped-future-endpoint`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    assert.equal(unmappedRes.status, 404);

    const healthQueryAuthed = await fetch(`${baseUrl}/api/health?probe=1`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    assert.equal(healthQueryAuthed.status, 404);
  });

  test('native handoff credential acceptance logic remains unchanged', async () => {
    const handoff = readHostEndpointHandoff(tempUserDir);
    assert.ok(handoff, 'server must publish host endpoint handoff on startup');

    // Origin-less native desktop read succeeds with handoff token.
    const okRes = await fetch(`${baseUrl}/api/project`, {
      headers: { Authorization: `Bearer ${handoff.token}` },
    });
    assert.equal(okRes.status, 200);

    // Presenting an Origin header refuses the native credential.
    const originRes = await fetch(`${baseUrl}/api/project`, {
      headers: {
        Origin: ALLOWED_ORIGIN,
        Authorization: `Bearer ${handoff.token}`,
      },
    });
    assert.equal(originRes.status, 401);
  });

  test('OPTIONS preflight allows BRAND_SESSION_HEADER and enforces explicit origin allow-list', async () => {
    const allowedRes = await fetch(`${baseUrl}/api/project`, {
      method: 'OPTIONS',
      headers: {
        Origin: ALLOWED_ORIGIN,
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': BRAND_SESSION_HEADER,
      },
    });
    assert.equal(allowedRes.status, 204);
    const allowHeadersRaw = allowedRes.headers.get('access-control-allow-headers') ?? '';
    const allowHeaders = allowHeadersRaw
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);
    assert.ok(
      allowHeaders.includes(BRAND_SESSION_HEADER.toLowerCase()),
      `Access-Control-Allow-Headers (${allowHeadersRaw}) must include ${BRAND_SESSION_HEADER}`,
    );
    assert.doesNotMatch(allowHeadersRaw, /\*/);
    assert.equal(allowedRes.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
    assert.equal(allowedRes.headers.get('access-control-allow-credentials'), 'true');
    assert.equal(allowedRes.headers.get('vary'), 'Origin');

    const deniedRes = await fetch(`${baseUrl}/api/project`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://evil.example',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': BRAND_SESSION_HEADER,
      },
    });
    assert.equal(deniedRes.status, 204);
    assert.equal(deniedRes.headers.get('access-control-allow-origin'), null);
    assert.equal(deniedRes.headers.get('access-control-allow-credentials'), null);

    // 401 replies also use the shared corsHeaders helper with ALLOWED_ORIGINS.
    const unauthAllowed = await fetch(`${baseUrl}/api/unmapped-future-endpoint`, {
      headers: { Origin: ALLOWED_ORIGIN },
    });
    assert.equal(unauthAllowed.status, 401);
    assert.equal(unauthAllowed.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
    assert.equal(unauthAllowed.headers.get('access-control-allow-credentials'), 'true');

    const unauthDenied = await fetch(`${baseUrl}/api/unmapped-future-endpoint`, {
      headers: { Origin: 'http://evil.example' },
    });
    assert.equal(unauthDenied.status, 401);
    assert.equal(unauthDenied.headers.get('access-control-allow-origin'), null);
    assert.equal(unauthDenied.headers.get('access-control-allow-credentials'), null);
  });
});
