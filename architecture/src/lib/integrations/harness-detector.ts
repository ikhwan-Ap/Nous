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
export type HarnessKind = 'claude-code';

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
]);

/** Registered adapter kinds in stable order. Frozen: callers cannot widen it. */
export const REGISTERED_HARNESS_KINDS: readonly HarnessKind[] = Object.freeze(
  REGISTRY.map((entry) => entry.kind),
);

/**
 * Build an install probe over a `which.sync`-shaped resolver.
 *
 * The resolver performs a filesystem-only PATH walk (stat/executable-bit test);
 * it launches nothing. Its resolved absolute path is deliberately not returned,
 * not stored, and not stringified here — it is coerced to a boolean in the same
 * expression that produces it.
 */
export function createExecutableProbe(options: ExecutableProbeOptions): HarnessInstallProbe {
  const { resolve, path, pathExt } = options;
  return Object.freeze({
    isOnPath(executableName: string): boolean {
      // The resolved path dies here: `typeof === 'string'` keeps the location
      // out of every value this function can hand back.
      return typeof resolve(executableName, { nothrow: true, path, pathExt }) === 'string';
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
