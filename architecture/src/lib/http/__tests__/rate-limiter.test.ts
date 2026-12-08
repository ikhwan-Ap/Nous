import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULTS, parseRateLimit, serverEnvSchema } from '../../core/runtime-config.js';
import { createServerRateLimiters } from '../rate-limit.js';
import { clientIp, FixedWindowLimiter, MAX_BUCKETS } from '../rate-limiter.js';

const REPO_ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..');
const SERVER_ENTRY = join(REPO_ROOT, 'architecture', 'src', 'server.ts');
const TEST_TOKEN = 'us04-rate-limiter-test-token-0123456789abcdef';

function fakeReq(
  headers: Record<string, string | string[] | undefined> = {},
  remoteAddress = '127.0.0.1',
): Pick<IncomingMessage, 'headers' | 'socket'> {
  return {
    headers,
    socket: { remoteAddress } as IncomingMessage['socket'],
  };
}

function spoofedIpv4(index: number): string {
  const b = Math.floor(index / 65536) % 256;
  const c = Math.floor(index / 256) % 256;
  const d = index % 256;
  return `10.${b}.${c}.${d}`;
}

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
  for (let i = openIdx; i < stdout.length; i += 1) {
    const ch = stdout[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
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

interface LiveServer {
  baseUrl: string;
  startup: Record<string, unknown>;
  close: () => Promise<void>;
}

async function startTestServer(extraEnv: Record<string, string> = {}): Promise<LiveServer> {
  const tmpDir = mkdtempSync(join(tmpdir(), 'nous-us04-ratelimit-'));
  const tempRoot = join(tmpDir, 'root');
  const tempUserDir = join(tmpDir, 'user');
  mkdirSync(tempRoot, { recursive: true });
  mkdirSync(tempUserDir, { recursive: true });

  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child: ChildProcess = spawn(process.execPath, ['--import', 'tsx', SERVER_ENTRY], {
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
      NOUS_V2_PORT: String(port),
      NOUS_V2_API_TOKEN: TEST_TOKEN,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const close = async () => {
    if (child.exitCode === null) {
      const exited = new Promise<void>((resolve) => {
        child.once('exit', () => resolve());
      });
      child.kill('SIGTERM');
      const forceKill = setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL');
      }, 3_000);
      await exited;
      clearTimeout(forceKill);
    }
    rmSync(tmpDir, { recursive: true, force: true });
  };

  let stdout = '';
  let stderr = '';
  try {
    const startup = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`server startup timed out.\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      }, 15_000);

      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
        const parsed = extractStartupJson(stdout);
        if (parsed) {
          clearTimeout(timer);
          resolve(parsed);
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });

      child.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });

      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        reject(new Error(`server exited before ready (code=${code}, signal=${signal}).\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      });
    });
    return { baseUrl, startup, close };
  } catch (err) {
    await close();
    throw err;
  }
}

describe('runtime-config rate limit defaults and parsing', () => {
  test('DEFAULTS.V2_RATE_LIMIT_PER_MINUTE is 120 and explicit 0 opts out', () => {
    assert.equal(DEFAULTS.V2_RATE_LIMIT_PER_MINUTE, '120');

    const base = {
      NOUS_PROJECT_SLUG: 'nous',
      NOUS_V2_API_TOKEN: 'a'.repeat(32),
    };

    const defaulted = serverEnvSchema.parse(base);
    assert.equal(defaulted.NOUS_V2_RATE_LIMIT_PER_MINUTE, '120');
    assert.equal(parseRateLimit(defaulted.NOUS_V2_RATE_LIMIT_PER_MINUTE, 120), 120);

    const optOut = serverEnvSchema.parse({ ...base, NOUS_V2_RATE_LIMIT_PER_MINUTE: '0' });
    assert.equal(optOut.NOUS_V2_RATE_LIMIT_PER_MINUTE, '0');
    assert.equal(parseRateLimit(optOut.NOUS_V2_RATE_LIMIT_PER_MINUTE, 120), 0);

    // Malformed, empty, or negative strings fall back safely instead of silently disabling the limit.
    for (const bad of [undefined, '', '   ', '-1', 'abc', '1.5', '999999999999999999999']) {
      assert.equal(parseRateLimit(bad, 120), 120, `expected fallback 120 for ${String(bad)}`);
    }
    assert.equal(parseRateLimit('45', 120), 45);
  });
});

describe('FixedWindowLimiter bounded bucket behavior', () => {
  test('10,000 distinct spoofed X-Forwarded-For IPs under TRUST_PROXY=true never exceed 4,096 buckets for rate and mutation limiters', () => {
    assert.equal(MAX_BUCKETS, 4_096);
    let now = 1_000_000;
    const rateLimiter = new FixedWindowLimiter({ limit: 120, windowMs: 60_000, maxBuckets: MAX_BUCKETS, now: () => now });
    const mutationLimiter = new FixedWindowLimiter({ limit: 20, windowMs: 60_000, maxBuckets: MAX_BUCKETS, now: () => now });

    for (let i = 0; i < 10_000; i += 1) {
      const req = fakeReq({ 'x-forwarded-for': `${spoofedIpv4(i)}, 198.51.100.1` }, '127.0.0.1');
      const key = clientIp(req, true);
      assert.equal(rateLimiter.isLimited(key), false);
      assert.equal(mutationLimiter.isLimited(key), false);
      assert.ok(rateLimiter.size <= MAX_BUCKETS, `rateLimiter grew past ${MAX_BUCKETS} at i=${i}`);
      assert.ok(mutationLimiter.size <= MAX_BUCKETS, `mutationLimiter grew past ${MAX_BUCKETS} at i=${i}`);
    }

    assert.equal(rateLimiter.size, MAX_BUCKETS);
    assert.equal(mutationLimiter.size, MAX_BUCKETS);

    // Oldest spoofed IPs were evicted while the newest 4,096 remain tracked and enforce limits.
    assert.equal(rateLimiter.has(spoofedIpv4(0)), false);
    assert.equal(rateLimiter.has(spoofedIpv4(9_999)), true);
    assert.equal(mutationLimiter.has(spoofedIpv4(0)), false);
    assert.equal(mutationLimiter.has(spoofedIpv4(9_999)), true);

    const activeKey = spoofedIpv4(9_999);
    // Already recorded 1 hit above; hits 2..120 allowed, hit 121 rate-limited.
    for (let n = 2; n <= 120; n += 1) {
      assert.equal(rateLimiter.isLimited(activeKey), false, `rate hit ${n} should pass`);
    }
    assert.equal(rateLimiter.isLimited(activeKey), true, 'rate hit 121 must be limited');

    // Already recorded 1 hit above; hits 2..20 allowed, hit 21 rate-limited.
    for (let n = 2; n <= 20; n += 1) {
      assert.equal(mutationLimiter.isLimited(activeKey), false, `mutation hit ${n} should pass`);
    }
    assert.equal(mutationLimiter.isLimited(activeKey), true, 'mutation hit 21 must be limited');
  });

  test('evicts expired entries first when at capacity before evicting any live key', () => {
    let now = 10_000;
    const limiter = new FixedWindowLimiter({ limit: 2, windowMs: 1_000, maxBuckets: 3, now: () => now });

    limiter.isLimited('ip-1'); // resetAt 11_000
    now = 10_400;
    limiter.isLimited('ip-2'); // resetAt 11_400
    limiter.isLimited('ip-3'); // resetAt 11_400
    assert.equal(limiter.size, 3);

    // Advance so only ip-1 is expired; inserting ip-4 must evict ip-1 and keep ip-2 and ip-3.
    now = 11_000;
    assert.equal(limiter.isLimited('ip-4'), false);
    assert.equal(limiter.size, 3);
    assert.equal(limiter.has('ip-1'), false);
    assert.equal(limiter.has('ip-2'), true);
    assert.equal(limiter.has('ip-3'), true);
    assert.equal(limiter.has('ip-4'), true);

    // Now all 3 entries are unexpired; inserting ip-5 evicts oldest insertion key (ip-2).
    now = 11_100;
    assert.equal(limiter.isLimited('ip-5'), false);
    assert.equal(limiter.size, 3);
    assert.equal(limiter.has('ip-2'), false);
    assert.equal(limiter.has('ip-3'), true);
    assert.equal(limiter.has('ip-4'), true);
    assert.equal(limiter.has('ip-5'), true);
  });

  test('re-inserting an expired key refreshes its window and moves it to the newest insertion slot', () => {
    let now = 1_000;
    const limiter = new FixedWindowLimiter({ limit: 1, windowMs: 500, maxBuckets: 2, now: () => now });

    assert.equal(limiter.isLimited('ip-a'), false);
    assert.equal(limiter.isLimited('ip-a'), true);

    now = 1_200;
    assert.equal(limiter.isLimited('ip-b'), false); // resetAt 1_700

    // ip-a is expired at 1_500 while ip-b is still live; refreshing ip-a makes ip-b the oldest.
    now = 1_500;
    assert.equal(limiter.isLimited('ip-a'), false); // resetAt 2_000 (newest)

    now = 1_600;
    assert.equal(limiter.isLimited('ip-c'), false); // evicts ip-b (oldest), keeps ip-a
    assert.equal(limiter.has('ip-b'), false);
    assert.equal(limiter.has('ip-a'), true);
    assert.equal(limiter.has('ip-c'), true);
  });

  test('limit 0 opts out completely without allocating buckets, and sweep removes expired buckets', () => {
    const disabled = new FixedWindowLimiter({ limit: 0 });
    for (let i = 0; i < 500; i += 1) {
      assert.equal(disabled.isLimited(spoofedIpv4(i)), false);
    }
    assert.equal(disabled.size, 0);

    let now = 5_000;
    const active = new FixedWindowLimiter({ limit: 5, windowMs: 1_000, now: () => now });
    active.isLimited('a');
    now = 5_500;
    active.isLimited('b');
    assert.equal(active.sweep(5_999), 0);
    assert.equal(active.sweep(6_000), 1);
    assert.equal(active.has('a'), false);
    assert.equal(active.has('b'), true);
    assert.equal(active.sweep(6_500), 1);
    assert.equal(active.size, 0);
  });

  test('clientIp trusts X-Forwarded-For only when trustProxy is true and bounds key length', () => {
    const spoofed = fakeReq({ 'x-forwarded-for': '203.0.113.9, 10.0.0.2' }, '127.0.0.1');
    assert.equal(clientIp(spoofed, false), '127.0.0.1');
    assert.equal(clientIp(spoofed, true), '203.0.113.9');

    const emptyHeader = fakeReq({ 'x-forwarded-for': '   , 10.0.0.2' }, '127.0.0.1');
    assert.equal(clientIp(emptyHeader, true), '127.0.0.1');

    const hugeHeader = fakeReq({ 'x-forwarded-for': 'x'.repeat(10_000) }, '127.0.0.1');
    assert.equal(clientIp(hugeHeader, true).length, 128);
  });

  test('server.ts uses bounded FixedWindowLimiter and calls .unref() on the 60s cleanup interval', () => {
    const serverSource = [
      readFileSync(SERVER_ENTRY, 'utf8'),
      readFileSync(join(REPO_ROOT, 'architecture', 'src', 'lib', 'server', 'http-app.ts'), 'utf8'),
      readFileSync(join(REPO_ROOT, 'architecture', 'src', 'lib', 'server', 'route-handlers.ts'), 'utf8'),
    ].join('\n');
    const rateLimitSource = readFileSync(
      join(REPO_ROOT, 'architecture', 'src', 'lib', 'http', 'rate-limit.ts'),
      'utf8',
    );
    assert.match(
      serverSource,
      /import\s*\{[^}]*\bcreateServerRateLimiters\b[^}]*\}\s*from\s*'\.\.\/http\/rate-limit\.js';/,
    );
    const limiterCallMatch = serverSource.match(/createServerRateLimiters\(\{[^}]*\}\)/);
    assert.ok(limiterCallMatch, 'server.ts must call createServerRateLimiters({...})');
    const limiterCall = limiterCallMatch[0];
    assert.match(limiterCall, /rateLimit:\s*RATE_LIMIT[\s\S]*?mutationRateLimit:\s*MUTATION_RATE_LIMIT/);
    assert.doesNotMatch(limiterCall, /\bcleanupIntervalMs\b/, 'server.ts must keep the default 60_000 ms cleanup sweep interval');
    assert.doesNotMatch(limiterCall, /\bwindowMs\b/, 'server.ts must keep the default 60_000 ms fixed window');

    for (const [label, src] of [
      ['server.ts', serverSource],
      ['lib/http/rate-limit.ts', rateLimitSource],
    ] as const) {
      assert.doesNotMatch(src, /\bconst\s+rateBuckets\s*=\s*new\s+Map\b/, label);
      assert.doesNotMatch(src, /\bconst\s+mutationBuckets\s*=\s*new\s+Map\b/, label);
    }

    assert.match(
      rateLimitSource,
      /import\s*\{[^}]*\bFixedWindowLimiter\b[^}]*\bMAX_BUCKETS\b[^}]*\}\s*from\s*'\.\/rate-limiter\.js';/,
    );
    assert.match(rateLimitSource, /\bconst\s+windowMs\s*=\s*options\.windowMs\s*\?\?\s*60_000;/);
    assert.match(rateLimitSource, /\bconst\s+cleanupIntervalMs\s*=\s*options\.cleanupIntervalMs\s*\?\?\s*60_000;/);
    assert.match(rateLimitSource, /new\s+FixedWindowLimiter\s*\([\s\S]*?limit:\s*options\.rateLimit[\s\S]*?maxBuckets:\s*MAX_BUCKETS/);
    assert.match(rateLimitSource, /new\s+FixedWindowLimiter\s*\([\s\S]*?limit:\s*options\.mutationRateLimit[\s\S]*?maxBuckets:\s*MAX_BUCKETS/);
    assert.match(rateLimitSource, /setInterval\s*\([\s\S]*?rateLimiter\.sweep\([\s\S]*?mutationLimiter\.sweep\([\s\S]*?cleanupIntervalMs\s*\)\.unref\(\)/);
  });
});

describe('server.ts live HTTP rate limiting (default 120, explicit 0 opt-out, and TRUST_PROXY 429)', () => {
  let defaultServer: LiveServer | null = null;
  let optOutServer: LiveServer | null = null;
  let proxyServer: LiveServer | null = null;

  before(async () => {
    [defaultServer, optOutServer, proxyServer] = await Promise.all([
      startTestServer({}),
      startTestServer({ NOUS_V2_RATE_LIMIT_PER_MINUTE: '0' }),
      startTestServer({
        NOUS_V2_TRUST_PROXY: 'true',
        NOUS_V2_RATE_LIMIT_PER_MINUTE: '5',
        NOUS_V2_MUTATION_RATE_LIMIT_PER_MINUTE: '3',
      }),
    ]);
  });

  after(async () => {
    await Promise.all([
      defaultServer?.close(),
      optOutServer?.close(),
      proxyServer?.close(),
    ]);
  });

  test('default limit is 120/min and request 121 returns 429 with Retry-After header and JSON error', async () => {
    assert.equal(defaultServer!.startup.rateLimitPerMinute, 120);

    const headers = { Authorization: `Bearer ${TEST_TOKEN}` };
    for (let i = 1; i <= 120; i += 1) {
      const res = await fetch(`${defaultServer!.baseUrl}/api/project`, { headers });
      assert.equal(res.status, 200, `request ${i} of 120 must succeed`);
      await res.arrayBuffer();
    }

    const over = await fetch(`${defaultServer!.baseUrl}/api/project`, { headers });
    assert.equal(over.status, 429);
    assert.equal(over.headers.get('retry-after'), '60');
    assert.match(over.headers.get('content-type') ?? '', /application\/json/);
    const body = await over.json() as { error?: { message?: string; type?: string } };
    assert.deepEqual(body, { error: { message: 'rate limit exceeded', type: 'rate_limit_error' } });
  });

  test('explicit NOUS_V2_RATE_LIMIT_PER_MINUTE=0 opts out of rate limiting', async () => {
    assert.equal(optOutServer!.startup.rateLimitPerMinute, 0);

    const headers = { Authorization: `Bearer ${TEST_TOKEN}` };
    for (let i = 1; i <= 125; i += 1) {
      const res = await fetch(`${optOutServer!.baseUrl}/api/project`, { headers });
      assert.equal(res.status, 200, `opt-out request ${i} must not be rate-limited`);
      await res.arrayBuffer();
    }
  });

  test('under TRUST_PROXY=true, over-limit requests get 429 per client IP and mutation limiter enforces its bound', async () => {
    const authHeaders = (ip: string) => ({
      Authorization: `Bearer ${TEST_TOKEN}`,
      'X-Forwarded-For': `${ip}, 10.0.0.1`,
    });

    // General rate limit = 5 for IP A
    for (let i = 1; i <= 5; i += 1) {
      const res = await fetch(`${proxyServer!.baseUrl}/api/project`, { headers: authHeaders('198.51.100.10') });
      assert.equal(res.status, 200, `general request ${i} for IP A must succeed`);
      await res.arrayBuffer();
    }
    const overGeneral = await fetch(`${proxyServer!.baseUrl}/api/project`, { headers: authHeaders('198.51.100.10') });
    assert.equal(overGeneral.status, 429);
    assert.equal(overGeneral.headers.get('retry-after'), '60');
    assert.deepEqual(await overGeneral.json(), {
      error: { message: 'rate limit exceeded', type: 'rate_limit_error' },
    });

    // Distinct IP B is unaffected by IP A's limit.
    const otherIp = await fetch(`${proxyServer!.baseUrl}/api/project`, { headers: authHeaders('198.51.100.11') });
    assert.equal(otherIp.status, 200);
    await otherIp.arrayBuffer();

    // Mutation rate limiter enforces its per-IP bound under TRUST_PROXY=true.
    const limiters = createServerRateLimiters({ rateLimit: 5, mutationRateLimit: 3, trustProxy: true });
    try {
      const reqIpC = fakeReq({ 'x-forwarded-for': '198.51.100.12, 10.0.0.1' }) as IncomingMessage;
      const reqIpD = fakeReq({ 'x-forwarded-for': '198.51.100.13, 10.0.0.1' }) as IncomingMessage;
      for (let i = 1; i <= 3; i += 1) {
        assert.equal(limiters.mutationRateLimited(reqIpC), false, `mutation request ${i} for IP C must pass`);
      }
      assert.equal(limiters.mutationRateLimited(reqIpC), true, 'mutation request 4 for IP C must be limited');
      assert.equal(limiters.mutationRateLimited(reqIpD), false, 'distinct IP D must stay unaffected');
    } finally {
      limiters.dispose();
    }
  });
});
