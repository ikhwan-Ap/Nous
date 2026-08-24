import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  HARNESS_DETECTOR_CONTRACT_VERSION,
  REGISTERED_HARNESS_KINDS,
  createExecutableProbe,
  createSystemExecutableProbe,
  detectHarness,
  detectInstalledHarnesses,
  type ExecutableResolver,
  type HarnessInstallProbe,
} from '../harness-detector.js';

const SOURCE = readFileSync(fileURLToPath(new URL('../harness-detector.ts', import.meta.url)), 'utf8');
// Comments document the forbidden boundary by name; the purity guard must scan
// executable code only, or the documentation would trip its own rule.
const CODE = SOURCE.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

type ProbeCalls = { onPath: string[] };

function probe(
  options: { onPath?: readonly string[]; throwOnPath?: boolean } = {},
): HarnessInstallProbe & { calls: ProbeCalls } {
  const calls: ProbeCalls = { onPath: [] };
  return {
    calls,
    isOnPath(executableName) {
      calls.onPath.push(executableName);
      if (options.throwOnPath) throw new Error('D:/private/secret-path exploded');
      return (options.onPath ?? []).includes(executableName);
    },
  };
}

type ResolverCall = { name: string; nothrow: true; path?: string; pathExt?: string };

/**
 * A fake standing in for `which.sync`, reproducing its documented resolution:
 * split PATH on the platform separator, join each entry with the command, and
 * on Windows retry each PATHEXT suffix. Returns an absolute path on a hit so
 * the detector is proven to discard a real path shape, not a pre-sanitised one.
 */
function fakeResolver(
  present: readonly string[],
  platform: 'win32' | 'posix',
): ExecutableResolver & { calls: ResolverCall[] } {
  const calls: ResolverCall[] = [];
  const separator = platform === 'win32' ? ';' : ':';
  const slash = platform === 'win32' ? '\\' : '/';
  const files = new Set(present.map((entry) => entry.toLowerCase()));

  const resolver = (
    name: string,
    options: { readonly nothrow: true; readonly path?: string; readonly pathExt?: string },
  ): string | null => {
    calls.push({ name, ...options });
    const directories = (options.path ?? '').split(separator).filter(Boolean);
    const suffixes = platform === 'win32' ? (options.pathExt ?? '').split(separator).filter(Boolean) : [''];
    for (const directory of directories) {
      for (const suffix of suffixes) {
        const candidate = `${directory}${slash}${name}${suffix}`;
        if (files.has(candidate.toLowerCase())) return candidate;
      }
    }
    return null;
  };
  return Object.assign(resolver, { calls });
}

test('every registered kind is detectable and the registry is the server-owned allowlist', () => {
  assert.ok(REGISTERED_HARNESS_KINDS.length > 0);
  assert.deepEqual([...REGISTERED_HARNESS_KINDS], [...new Set(REGISTERED_HARNESS_KINDS)]);
  assert.ok(REGISTERED_HARNESS_KINDS.includes('claude-code'));
  // The allowlist is frozen: callers cannot widen what the detector will probe.
  assert.throws(() => (REGISTERED_HARNESS_KINDS as unknown as string[]).push('injected'));
});

test('production executable probe resolves known PATH entries without exposing their path', () => {
  const result = createSystemExecutableProbe({ path: process.env.PATH }).isOnPath('node');
  assert.equal(result, true);
});

test('reports installed when the allowlisted executable resolves on PATH', () => {
  const result = detectHarness('claude-code', probe({ onPath: ['claude'] }));
  assert.equal(result.installed, true);
  if (!result.installed) return;
  assert.equal(result.kind, 'claude-code');
  assert.equal(result.reason, null);
});

test('absent harness is unavailable with a stable reason and no capabilities', () => {
  const result = detectHarness('claude-code', probe());
  assert.equal(result.installed, false);
  if (result.installed) return;
  assert.equal(result.kind, 'claude-code');
  assert.equal(result.reason, 'not_installed');
  assert.equal(result.capabilities, null);
});

test('unknown harness is unavailable with a stable reason and never reaches the probe', () => {
  const spy = probe({ onPath: ['claude'] });
  const result = detectHarness('totally-unregistered' as never, spy);
  assert.equal(result.installed, false);
  if (result.installed) return;
  assert.equal(result.kind, 'unknown');
  assert.equal(result.reason, 'unknown_harness');
  assert.equal(result.capabilities, null);
  assert.deepEqual(spy.calls.onPath, []);
});

test('caller-supplied executable strings never become probe input', () => {
  const spy = probe();
  detectHarness('claude --dangerously-skip-permissions' as never, spy);
  detectHarness('../../usr/bin/curl' as never, spy);
  assert.deepEqual(spy.calls.onPath, []);

  const registered = probe({ onPath: ['claude'] });
  detectHarness('claude-code', registered);
  // Only server-owned allowlisted executable names are probed.
  for (const name of registered.calls.onPath) assert.match(name, /^[a-z][a-z0-9-]*$/);
});

test('capabilities are the adapter-declared flags, frozen and independent of the install probe', () => {
  const detection = detectHarness('claude-code', probe({ onPath: ['claude'] }));
  assert.ok(detection.installed);
  if (!detection.installed) return;

  // Declared, not inferred from version, model, account, or provider configuration.
  assert.equal(detection.capabilities.hookEventIngestion, true);
  assert.equal(detection.capabilities.startupContextDelivery, true);
  // H0 transport is not frozen: these must stay false until the contract lands.
  assert.equal(detection.capabilities.genericLaunch, false);
  assert.equal(detection.capabilities.liveInput, false);
  assert.equal(detection.capabilities.nativeResume, false);
  assert.equal(detection.capabilities.cancelStop, false);

  assert.throws(() => {
    (detection.capabilities as { genericLaunch: boolean }).genericLaunch = true;
  });
});

test('capabilities do not vary with where or how the executable resolved', () => {
  const windows = detectHarness(
    'claude-code',
    createExecutableProbe({
      resolve: fakeResolver(['C:\\Program Files\\nodejs\\claude.CMD'], 'win32'),
      path: 'C:\\Program Files\\nodejs',
      pathExt: '.COM;.EXE;.BAT;.CMD',
    }),
  );
  const posix = detectHarness(
    'claude-code',
    createExecutableProbe({ resolve: fakeResolver(['/usr/local/bin/claude'], 'posix'), path: '/usr/local/bin' }),
  );
  assert.ok(windows.installed && posix.installed);
  if (!windows.installed || !posix.installed) return;
  assert.deepEqual(windows.capabilities, posix.capabilities);
});

test('probe failure fails closed with a stable reason instead of throwing', () => {
  const failure = detectHarness('claude-code', probe({ throwOnPath: true }));
  assert.equal(failure.installed, false);
  if (failure.installed) return;
  assert.equal(failure.reason, 'probe_failed');
  assert.doesNotMatch(JSON.stringify(failure), /secret-path/);
});

test('detection is deterministic and exposes only bounded contract keys', () => {
  const first = detectHarness('claude-code', probe({ onPath: ['claude'] }));
  const second = detectHarness('claude-code', probe({ onPath: ['claude'] }));
  assert.deepEqual(first, second);
  assert.deepEqual(Object.keys(first).sort(), ['capabilities', 'installed', 'kind', 'reason']);

  const absent = detectHarness('claude-code', probe());
  assert.deepEqual(Object.keys(absent).sort(), ['capabilities', 'installed', 'kind', 'reason']);
});

test('no raw executable path, version, account, or provider data can leak into a detection', () => {
  const leaky: HarnessInstallProbe = { isOnPath: () => true };
  const serialized = JSON.stringify(detectInstalledHarnesses(leaky));
  assert.doesNotMatch(serialized, /[A-Za-z]:[\\/]|\/usr\/|\/home\/|node_modules/);
  assert.doesNotMatch(serialized, /version|model|token|api[_-]?key|account|provider|profile/i);
});

test('detectInstalledHarnesses returns one stable-ordered entry per registered kind', () => {
  const results = detectInstalledHarnesses(probe({ onPath: ['claude'] }));
  assert.deepEqual(results.map((entry) => entry.kind), [...REGISTERED_HARNESS_KINDS]);
  assert.deepEqual(results, detectInstalledHarnesses(probe({ onPath: ['claude'] })));

  const none = detectInstalledHarnesses(probe());
  assert.deepEqual(none.map((entry) => entry.installed), REGISTERED_HARNESS_KINDS.map(() => false));
});

test('Windows resolution honours PATHEXT and reports a boolean, never the resolved path', () => {
  const resolver = fakeResolver(['C:\\Program Files\\nodejs\\claude.CMD'], 'win32');
  const installed = createExecutableProbe({
    resolve: resolver,
    path: 'C:\\Program Files\\nodejs;C:\\Windows\\System32',
    pathExt: '.COM;.EXE;.BAT;.CMD',
  }).isOnPath('claude');
  // A bare `claude` only resolves because PATHEXT supplied the `.CMD` suffix.
  assert.equal(installed, true);
  assert.equal(typeof installed, 'boolean');

  // The resolver is asked for the name only; the caller's PATH/PATHEXT are
  // forwarded verbatim and `nothrow` is pinned so a miss never throws.
  assert.deepEqual(resolver.calls, [
    {
      name: 'claude',
      nothrow: true,
      path: 'C:\\Program Files\\nodejs;C:\\Windows\\System32',
      pathExt: '.COM;.EXE;.BAT;.CMD',
    },
  ]);
});

test('Windows resolution misses when PATHEXT does not cover the installed suffix', () => {
  const probeWithoutCmd = createExecutableProbe({
    resolve: fakeResolver(['C:\\Program Files\\nodejs\\claude.CMD'], 'win32'),
    path: 'C:\\Program Files\\nodejs',
    pathExt: '.COM;.EXE',
  });
  assert.equal(probeWithoutCmd.isOnPath('claude'), false);
  assert.equal(detectHarness('claude-code', probeWithoutCmd).installed, false);
});

test('POSIX resolution walks colon-separated PATH without extension suffixes', () => {
  const resolver = fakeResolver(['/usr/local/bin/claude'], 'posix');
  const posixProbe = createExecutableProbe({ resolve: resolver, path: '/usr/bin:/usr/local/bin' });
  assert.equal(posixProbe.isOnPath('claude'), true);
  assert.equal(posixProbe.isOnPath('definitely-absent'), false);
  assert.equal(detectHarness('claude-code', posixProbe).installed, true);
  assert.deepEqual(resolver.calls[0], { name: 'claude', nothrow: true, path: '/usr/bin:/usr/local/bin', pathExt: undefined });
});

test('an absent executable yields a stable not_installed detection on both platforms', () => {
  const windows = createExecutableProbe({
    resolve: fakeResolver([], 'win32'),
    path: 'C:\\Windows\\System32',
    pathExt: '.COM;.EXE;.BAT;.CMD',
  });
  const posix = createExecutableProbe({ resolve: fakeResolver([], 'posix'), path: '/usr/bin' });
  for (const hostProbe of [windows, posix]) {
    const result = detectHarness('claude-code', hostProbe);
    assert.equal(result.installed, false);
    if (result.installed) return;
    assert.equal(result.reason, 'not_installed');
  }
});

test('the probe narrows the resolver result to a boolean and keeps the path unreachable', () => {
  const absolute = 'C:\\Program Files\\nodejs\\claude.CMD';
  const leakyProbe = createExecutableProbe({ resolve: () => absolute, path: 'C:\\Program Files\\nodejs' });
  const answer = leakyProbe.isOnPath('claude');
  assert.equal(answer, true);
  assert.equal(typeof answer, 'boolean');
  assert.doesNotMatch(JSON.stringify(answer), /Program Files|claude\.CMD/);

  // The path is absent from the detection the probe feeds, too.
  const serialized = JSON.stringify(detectHarness('claude-code', leakyProbe));
  assert.doesNotMatch(serialized, /Program Files|claude\.CMD|[A-Za-z]:\\/);
});

test('a resolver returning a non-string miss is treated as not installed', () => {
  for (const miss of [null, undefined]) {
    const missingProbe = createExecutableProbe({ resolve: () => miss, path: '/usr/bin' });
    assert.equal(missingProbe.isOnPath('claude'), false);
    assert.equal(detectHarness('claude-code', missingProbe).installed, false);
  }
});

test('the detector never launches a process, reads config/state/home, or touches credentials', () => {
  const forbidden = [
    // No process launch of any shape.
    /child_process/,
    /\bexecSync\b|\bspawnSync\b|\bexecFile\b|\bspawn\(|\bexec\(/,
    // No filesystem, config, state, cache, or home-directory scan. The install
    // lookup is injected precisely so this module never opens anything itself.
    /from 'node:fs'|from 'node:os'|from 'node:path'|require\('node:fs'\)/,
    /readFileSync|readdirSync|existsSync|statSync|\bhomedir\b|\.claude|\.config/,
    /from 'node:http|from 'node:net'|\bfetch\(|XMLHttpRequest/,
    // No environment read: PATH and PATHEXT arrive as caller-supplied inputs.
    /process\.env/,
    // No version/capability interrogation, and no capability derived from a
    // parsed version, model, account, or provider value.
    /['"`]--?(version|v)['"`]|\bsemver\b|parseVersion|versionAtLeast/i,
    /\bcredential|\bapiKey\b|\bapi_key\b|\btoken\b|\bsettings\.json\b/i,
  ];
  for (const pattern of forbidden) assert.doesNotMatch(CODE, pattern, `forbidden pattern ${pattern}`);
  const imports = [...CODE.matchAll(/^import .* from ['"]([^'"]+)['"];?$/gm)].map((match) => match[1]);
  assert.deepEqual(imports, ['@isaacs/which'], 'detector may depend only on the reviewed filesystem-only resolver');
});

test('the resolver is always called with nothrow pinned and never with capability-widening options', () => {
  // `nothrow: true` is a literal in the source, so a miss is a value and the
  // thrown "not found: <cmd>" error never forms.
  assert.match(CODE, /nothrow:\s*true/);
  assert.doesNotMatch(CODE, /nothrow:\s*false/);
  // `all: true` would return every match as an array of paths; never requested.
  assert.doesNotMatch(CODE, /\ball:\s*true\b/);
});

test('contract version is stable and bounded', () => {
  assert.equal(HARNESS_DETECTOR_CONTRACT_VERSION, 1);
});
