/**
 * D2 — installed coding-harness detector core.
 *
 * Authority boundary (`AGENTS.md` core rules): the harness owns its model loop,
 * credentials, native tools, permissions, and private session state. This module
 * answers exactly one bounded question — "is a registered adapter's executable
 * present on PATH, and what did that adapter declare?" — so a caller can choose
 * an adapter.
 *
 * What this module must never do, by construction:
 *
 *   - no child process, no `--version` / capability interrogation command;
 *   - no config, state, cache, or home-directory scan;
 *   - no credential, API-key, account, model, or provider read;
 *   - no `process.env` read (PATH and PATHEXT are supplied by the caller, which
 *     also makes detection deterministic under test).
 *
 * Capability flags are *declared* by the registered adapter, never inferred from
 * an installed version, model, account, or configuration. Executable names come
 * from a server-owned allowlist; caller input selects a registered kind or
 * nothing at all, so no caller string ever reaches the resolver.
 *
 * Durable-field boundary: a resolved absolute executable path is a broad machine
 * path. The resolver returns one, so this module discards it immediately and
 * narrows to a boolean before the value can reach a caller, a log, or a record.
 */

import { whichSync } from '@isaacs/which';

export const HARNESS_DETECTOR_CONTRACT_VERSION = 1;

/** Adapter kinds registered with Nous. Server-owned; not caller-extensible. */
export type HarnessKind = 'claude-code' | 'grok-build' | 'cursor-agent' | 'agy';

/**
 * Bounded static capability flags an adapter declares about itself.
 *
 * These describe which parts of the harness-neutral adapter contract the
 * registered adapter implements. They are constants of the adapter, not
 * observations of the installed binary.
 */
export type HarnessCapabilityFlags = {
  /** Maps declared host hook events into validated lifecycle envelopes. */
  readonly hookEventIngestion: boolean;
  /** Delivers precomputed bounded continuation at harness startup. */
  readonly startupContextDelivery: boolean;
  /** Generic H0 launch transport at a registered project root. */
  readonly genericLaunch: boolean;
  /** Bounded live input into a running harness process. */
  readonly liveInput: boolean;
  /** Optional harness-native resume of a prior session. */
  readonly nativeResume: boolean;
  /** Cooperative cancel/stop of a running harness process. */
  readonly cancelStop: boolean;
};

/** Stable, non-leaking reasons a harness is unavailable. */
export type HarnessUnavailableReason = 'not_installed' | 'unknown_harness' | 'probe_failed';

export type HarnessDetection =
  | {
      readonly kind: HarnessKind;
      readonly installed: true;
      readonly capabilities: HarnessCapabilityFlags;
      readonly reason: null;
    }
  | {
      readonly kind: HarnessKind | 'unknown';
      readonly installed: false;
      readonly capabilities: null;
      readonly reason: HarnessUnavailableReason;
    };

/**
 * Injected install lookup. Implementations resolve an allowlisted executable
 * name against a supplied PATH and must return a boolean only — never a path,
 * version, or configuration body.
 */
export type HarnessInstallProbe = {
  isOnPath(executableName: string): boolean;
};

/**
 * The `which.sync` shape, narrowed to the only call this module is allowed to
 * make. Declared structurally rather than imported so the core carries no
 * runtime dependency and the resolver stays swappable under test.
 *
 * `nothrow` is pinned to `true`: a miss is an ordinary negative answer, not an
 * exception, and the thrown error would embed the searched command.
 *
 * `name` is an absolute candidate built from one supplied PATH directory, so
 * `path` is deliberately never passed: a separator-bearing command makes the
 * library check that single file instead of walking `process.cwd()` and PATH.
 */
export type ExecutableResolver = (
  name: string,
  options: { readonly nothrow: true; readonly path?: string; readonly pathExt?: string },
) => string | null | undefined;

/**
 * Host lookup inputs. Supplied by the caller so this module never reads
 * `process.env`: `path` is the PATH list, `pathExt` the Windows PATHEXT list
 * (ignored by POSIX resolution).
 */
export type ExecutableProbeOptions = {
  readonly resolve: ExecutableResolver;
  readonly path?: string;
  readonly pathExt?: string;
};

type HarnessRegistration = {
  readonly kind: HarnessKind;
  /** Server-owned allowlisted executable names, in deterministic probe order. */
  readonly executableNames: readonly string[];
  readonly capabilities: HarnessCapabilityFlags;
};

/**
 * The registry is the allowlist. Adding a harness is a server-side change,
 * reviewed alongside its adapter — never a runtime or caller-driven decision.
 *
 * Claude Code declares only what the reference adapter proves today: hook
 * ingestion and bounded startup delivery. Generic launch/input/resume/cancel
 * stay `false` until the H0 transport contract is frozen; flipping them is an
 * H0 deliverable, not a detector change.
 */
const REGISTRY: readonly HarnessRegistration[] = Object.freeze([
  Object.freeze({
    kind: 'claude-code' as const,
    executableNames: Object.freeze(['claude']),
    capabilities: Object.freeze({
      hookEventIngestion: true,
      startupContextDelivery: true,
      genericLaunch: false,
      liveInput: false,
      nativeResume: false,
      cancelStop: false,
    }),
  }),
  // ACP desks. Capabilities are what the local host actually drives over
  // stdio. They are constants of that desk, not a probe of the installed
  // binary. Claude's flags above stay exactly as the reference adapter proves.
  Object.freeze({
    kind: 'grok-build' as const,
    executableNames: Object.freeze(['grok']),
    capabilities: Object.freeze({
      hookEventIngestion: false,
      startupContextDelivery: false,
      genericLaunch: true,
      liveInput: true,
      nativeResume: true,
      cancelStop: true,
    }),
  }),
  Object.freeze({
    kind: 'cursor-agent' as const,
    executableNames: Object.freeze(['cursor-agent']),
    capabilities: Object.freeze({
      hookEventIngestion: false,
      startupContextDelivery: false,
      genericLaunch: true,
      liveInput: true,
      nativeResume: true,
      cancelStop: true,
    }),
  }),
  Object.freeze({
    kind: 'agy' as const,
    executableNames: Object.freeze(['agy']),
    capabilities: Object.freeze({
      hookEventIngestion: false,
      startupContextDelivery: false,
      genericLaunch: true,
      liveInput: true,
      nativeResume: true,
      cancelStop: true,
    }),
  }),
]);

/** Registered adapter kinds in stable order. Frozen: callers cannot widen it. */
export const REGISTERED_HARNESS_KINDS: readonly HarnessKind[] = Object.freeze(
  REGISTRY.map((entry) => entry.kind),
);

/**
 * Lexical path style. Derived from the caller-supplied PATH so resolution stays
 * deterministic under test on any host, and so no platform global is read.
 */
type PathStyle = {
  readonly windows: boolean;
  /** Directory separator used when joining and comparing. */
  readonly separator: string;
  /** PATH list delimiter (`;` on Windows, `:` elsewhere). */
  readonly delimiter: string;
};

const WINDOWS_STYLE: PathStyle = Object.freeze({ windows: true, separator: '\\', delimiter: ';' });
const POSIX_STYLE: PathStyle = Object.freeze({ windows: false, separator: '/', delimiter: ':' });

/**
 * A Windows PATH cannot be split on `:` (drive letters contain one), so the
 * style is inferred from the list itself: a drive-qualified entry, a backslash,
 * or a `;` delimiter all mark a Windows list.
 */
function detectPathStyle(pathList: string): PathStyle {
  const windows =
    pathList.includes('\\') || pathList.includes(';') || /(?:^|;)\s*"?[A-Za-z]:[\\/]/.test(pathList);
  return windows ? WINDOWS_STYLE : POSIX_STYLE;
}

/**
 * Purely lexical canonicalisation: strip surrounding quotes, unify separators,
 * and resolve `.`/`..` segments. Nothing is read from disk and no relative path
 * is expanded against a working directory — an entry that is not already
 * absolute simply canonicalises to itself and will fail containment.
 */
function canonicalPath(raw: string, style: PathStyle): string | null {
  let value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    value = value.slice(1, -1).trim();
  }
  if (!value) return null;
  if (style.windows) {
    value = value.replace(/\//g, '\\');
    const absoluteWindows = /^[A-Za-z]:\\/.test(value) || value.startsWith('\\\\');
    if (!absoluteWindows) return null;
  } else if (!value.startsWith('/')) {
    return null;
  }

  const parts = value.split(style.separator);
  // Leading empties are the root marker (`/` on POSIX, `\\` for a UNC share).
  const root: string[] = [];
  let index = 0;
  while (index < parts.length && parts[index] === '') {
    root.push('');
    index += 1;
  }

  const segments: string[] = [];
  for (; index < parts.length; index += 1) {
    const segment = parts[index];
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  if (root.length === 0 && segments.length === 0) return null;

  const joined = [...root, ...segments].join(style.separator);
  return joined === '' ? style.separator : joined;
}

/** Windows paths compare case-insensitively; POSIX paths do not. */
function fold(value: string, style: PathStyle): string {
  return style.windows ? value.toLowerCase() : value;
}

/** Directory portion of an already-canonical path, or `null` if it has none. */
function parentDirectory(canonical: string, style: PathStyle): string | null {
  const index = canonical.lastIndexOf(style.separator);
  if (index < 0) return null;
  return index === 0 ? style.separator : canonical.slice(0, index);
}

/**
 * Build an install probe over a `which.sync`-shaped resolver.
 *
 * The resolver performs a filesystem-only PATH walk (stat/executable-bit test);
 * it launches nothing. Its resolved absolute path is deliberately not returned,
 * not stored, and not stringified here — it is reduced to a containment verdict
 * and then to a boolean before it can reach a caller, a log, or a record.
 *
 * Two documented resolver behaviours make an unvalidated result unsafe, and a
 * repo-local `claude.CMD` in an untrusted checkout is enough to exploit either:
 *
 *   1. on Windows the library searches `process.cwd()` **before** the supplied
 *      PATH, unconditionally — a scoped PATH does not scope the search;
 *   2. an empty or absent `pathExt` falls back to `.EXE;.CMD;.BAT;.COM` instead
 *      of matching nothing.
 *
 * Both are neutralised here by construction:
 *
 *   - the resolver is asked about one explicit absolute candidate per supplied
 *     PATH directory. A command containing a separator makes the library check
 *     that single file (`pathEnv = ['']`), so the working directory is never
 *     consulted and the `pathExt` fallback can only ever widen *suffixes* of a
 *     file already inside a supplied directory;
 *   - every resolved path is then post-validated: its canonical parent must
 *     equal the canonical supplied directory it was asked about. Equality, not
 *     prefix matching, so `…\nodejs-evil` never passes as `…\nodejs`, and
 *     `..` traversal is resolved away before the comparison.
 *
 * With no PATH supplied there is no directory to be contained by, so detection
 * fails closed rather than falling back to an ambient search.
 */
export function createExecutableProbe(options: ExecutableProbeOptions): HarnessInstallProbe {
  const { resolve, path, pathExt } = options;
  const style = detectPathStyle(path ?? '');
  const directories: readonly { readonly normalized: string; readonly folded: string }[] =
    (path ?? '')
      .split(style.delimiter)
      .map((entry) => canonicalPath(entry, style))
      .filter((entry): entry is string => entry !== null)
      .map((normalized) => ({ normalized, folded: fold(normalized, style) }));

  return Object.freeze({
    isOnPath(executableName: string): boolean {
      for (const directory of directories) {
        const prefix = directory.normalized.endsWith(style.separator)
          ? directory.normalized
          : `${directory.normalized}${style.separator}`;
        const resolved = resolve(`${prefix}${executableName}`, { nothrow: true, pathExt });
        if (typeof resolved !== 'string') continue;

        // The resolved path dies here: it is compared, never returned, stored,
        // or stringified, so the location stays out of every value below.
        const canonical = canonicalPath(resolved, style);
        if (canonical === null) continue;
        const parent = parentDirectory(canonical, style);
        if (parent !== null && fold(parent, style) === directory.folded) return true;
      }
      return false;
    },
  });
}

/** Production PATH probe backed by the maintained, filesystem-only resolver. */
export function createSystemExecutableProbe(
  options: Omit<ExecutableProbeOptions, 'resolve'> = {},
): HarnessInstallProbe {
  return createExecutableProbe({
    ...options,
    resolve: (name, resolveOptions) => whichSync(name, resolveOptions),
  });
}

function unavailable(
  kind: HarnessKind | 'unknown',
  reason: HarnessUnavailableReason,
): HarnessDetection {
  return Object.freeze({ kind, installed: false, capabilities: null, reason });
}

function findRegistration(kind: HarnessKind): HarnessRegistration | undefined {
  // Identity comparison against the frozen registry: an arbitrary caller string
  // matches nothing, so it can never be forwarded to the resolver.
  return REGISTRY.find((entry) => entry.kind === kind);
}

/**
 * Detect one registered harness. Unknown kinds and probe failures both fail
 * closed with a stable reason and no capabilities; a thrown probe value is
 * discarded rather than surfaced, since it may embed a private path.
 */
export function detectHarness(kind: HarnessKind, probe: HarnessInstallProbe): HarnessDetection {
  const registration = findRegistration(kind);
  if (!registration) return unavailable('unknown', 'unknown_harness');

  let installed = false;
  try {
    for (const executableName of registration.executableNames) {
      if (probe.isOnPath(executableName)) {
        installed = true;
        break;
      }
    }
  } catch {
    return unavailable(registration.kind, 'probe_failed');
  }

  if (!installed) return unavailable(registration.kind, 'not_installed');
  return Object.freeze({
    kind: registration.kind,
    installed: true as const,
    capabilities: registration.capabilities,
    reason: null,
  });
}

/** Detect every registered harness, in stable registry order. */
export function detectInstalledHarnesses(probe: HarnessInstallProbe): readonly HarnessDetection[] {
  return Object.freeze(REGISTRY.map((entry) => detectHarness(entry.kind, probe)));
}
