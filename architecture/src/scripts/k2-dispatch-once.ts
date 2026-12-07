/**
 * One-shot Node K2 worker CLI entrypoint invoked by the Tauri host (`WP-12` Item 1).
 *
 * Contract:
 *   - argv: `--project <projectSlug>` (required, `ID_RE`, no leading `-`) and
 *     optional `--holder-id <holderId>` (`ID_RE`, default `nous-k2-once:<pid>`).
 *   - stdout: single bounded JSON line (`k2_dispatch_once/v1`) carrying zero
 *     tokens, prompts, source bodies, or raw proposals.
 *   - exit codes:
 *       0 -> `claimed` | `empty`
 *       2 -> `invalid_args` | `missing_database_url`
 *       3 -> `binding_unconfigured` | `keyring_unavailable` | `calibration_below_threshold` | `fallback_target_uncalibrated`
 *       1 -> `dispatch_failed` | `binding_refused`
 */

import { fileURLToPath } from 'node:url';
import { createConfiguredK2Adapter, type K2AdapterSettings } from '../lib/knowledge/k2-adapter-config.js';
import {
  createPostgresKnowledgeDispatchDependencies,
  type K2FallbackRuntimeConfig,
} from '../lib/knowledge/knowledge-dispatch-runtime.js';
import {
  isKeyringUnavailableFromEnv,
  readK2Credential,
  resolveK2RuntimeActiveSource,
  type ActiveCredentialSource,
} from '../lib/security/credential-store.js';

export const K2_DISPATCH_ONCE_CONTRACT_VERSION = 'k2_dispatch_once/v1' as const;

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const CAPSULE_ID_RE = /^kcap_[0-9a-f]{32}$/;

const EXIT_CODE_3_REASONS = new Set([
  'binding_unconfigured',
  'keyring_unavailable',
  'calibration_below_threshold',
  'fallback_target_uncalibrated',
]);

const CLOSED_REJECTION_REASONS = new Set([
  'invalid_args',
  'missing_database_url',
  'binding_unconfigured',
  'keyring_unavailable',
  'calibration_below_threshold',
  'fallback_target_uncalibrated',
  'binding_refused',
  'dispatch_failed',
]);

export type K2DispatchOnceOutput = {
  contractVersion: typeof K2_DISPATCH_ONCE_CONTRACT_VERSION;
  ok: boolean;
  status: 'claimed' | 'empty' | 'rejected';
  capsuleId?: string;
  reason?: string;
  activeSource: ActiveCredentialSource;
};

export type ParsedK2DispatchArgs =
  | { ok: true; projectSlug: string; holderId: string }
  | { ok: false; reason: 'invalid_args'; exitCode: 2 };

function nonEmptyTrimmed(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isValidCliId(value: string | undefined): value is string {
  return typeof value === 'string' && !value.startsWith('-') && ID_RE.test(value);
}

export function parseK2DispatchOnceArgs(
  argv: readonly string[],
  pid: number = process.pid,
): ParsedK2DispatchArgs {
  let projectSlug: string | undefined;
  let holderId: string | undefined;
  let seenProject = false;
  let seenHolder = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--project') {
      if (seenProject || i + 1 >= argv.length) {
        return { ok: false, reason: 'invalid_args', exitCode: 2 };
      }
      const next = argv[i + 1];
      if (!isValidCliId(next)) {
        return { ok: false, reason: 'invalid_args', exitCode: 2 };
      }
      seenProject = true;
      projectSlug = next;
      i += 1;
    } else if (arg === '--holder-id') {
      if (seenHolder || i + 1 >= argv.length) {
        return { ok: false, reason: 'invalid_args', exitCode: 2 };
      }
      const next = argv[i + 1];
      if (!isValidCliId(next)) {
        return { ok: false, reason: 'invalid_args', exitCode: 2 };
      }
      seenHolder = true;
      holderId = next;
      i += 1;
    } else {
      return { ok: false, reason: 'invalid_args', exitCode: 2 };
    }
  }

  if (!projectSlug) {
    return { ok: false, reason: 'invalid_args', exitCode: 2 };
  }

  const effectiveHolder = holderId ?? `nous-k2-once:${pid}`;
  if (!isValidCliId(effectiveHolder)) {
    return { ok: false, reason: 'invalid_args', exitCode: 2 };
  }

  return { ok: true, projectSlug, holderId: effectiveHolder };
}

function normalizeClosedReason(raw: string | undefined): string {
  if (typeof raw === 'string' && CLOSED_REJECTION_REASONS.has(raw)) {
    return raw;
  }
  if (raw === 'adapter_unavailable') {
    return 'binding_unconfigured';
  }
  if (
    raw === 'capsule_identity_conflict'
    || raw === 'lease_not_current'
    || raw === 'project_mismatch'
    || raw === 'job_identity_mismatch'
    || raw === 'claim_invalid'
  ) {
    return 'binding_refused';
  }
  return 'dispatch_failed';
}

export function exitCodeForRejection(reason: string): 1 | 2 | 3 {
  if (reason === 'invalid_args' || reason === 'missing_database_url') {
    return 2;
  }
  if (EXIT_CODE_3_REASONS.has(reason)) {
    return 3;
  }
  return 1;
}

export type RunK2DispatchOnceOptions = {
  argv: readonly string[];
  env?: NodeJS.ProcessEnv;
  pid?: number;
  k2Settings?: K2AdapterSettings;
  k2Fallback?: K2FallbackRuntimeConfig;
  createDispatchDeps?: typeof createPostgresKnowledgeDispatchDependencies;
};

export async function runK2DispatchOnce(
  options: RunK2DispatchOnceOptions,
): Promise<{ output: K2DispatchOnceOutput; exitCode: 0 | 1 | 2 | 3; jsonLine: string }> {
  const env = options.env ?? process.env;
  const activeSource = resolveK2RuntimeActiveSource(env);

  const finish = (
    payload: Omit<K2DispatchOnceOutput, 'contractVersion' | 'activeSource'>,
    exitCode: 0 | 1 | 2 | 3,
  ) => {
    const output: K2DispatchOnceOutput = {
      contractVersion: K2_DISPATCH_ONCE_CONTRACT_VERSION,
      ok: payload.ok,
      status: payload.status,
      ...(payload.capsuleId !== undefined ? { capsuleId: payload.capsuleId } : {}),
      ...(payload.reason !== undefined ? { reason: payload.reason } : {}),
      activeSource,
    };
    return {
      output,
      exitCode,
      jsonLine: JSON.stringify(output),
    };
  };

  const parsedArgs = parseK2DispatchOnceArgs(options.argv, options.pid ?? process.pid);
  if (!parsedArgs.ok) {
    return finish({ ok: false, status: 'rejected', reason: 'invalid_args' }, 2);
  }

  const databaseUrl =
    nonEmptyTrimmed(env.NOUS_WORKER_DATABASE_URL) ?? nonEmptyTrimmed(env.NOUS_DATABASE_URL);
  if (!databaseUrl) {
    return finish({ ok: false, status: 'rejected', reason: 'missing_database_url' }, 2);
  }

  if (isKeyringUnavailableFromEnv(env)) {
    return finish({ ok: false, status: 'rejected', reason: 'keyring_unavailable' }, 3);
  }

  const credentialReader = readK2Credential(env);
  const configuredAdapter = createConfiguredK2Adapter(env, {
    credentialReader,
    settings: options.k2Settings,
  });
  if (!configuredAdapter) {
    return finish({ ok: false, status: 'rejected', reason: 'binding_unconfigured' }, 3);
  }

  const factory = options.createDispatchDeps ?? createPostgresKnowledgeDispatchDependencies;
  try {
    const deps = factory({
      holderId: parsedArgs.holderId,
      databaseUrl,
      credentialReader,
      k2Settings: options.k2Settings,
      env,
      requireConfiguredAdapter: true,
      k2Fallback: options.k2Fallback,
    });
    const outcome = await deps.claim(parsedArgs.projectSlug);
    if (outcome.status === 'empty') {
      return finish({ ok: true, status: 'empty' }, 0);
    }
    if (outcome.status === 'claimed') {
      const capsuleId =
        typeof outcome.dispatch?.capsuleId === 'string'
        && CAPSULE_ID_RE.test(outcome.dispatch.capsuleId)
          ? outcome.dispatch.capsuleId
          : undefined;
      return finish(
        {
          ok: true,
          status: 'claimed',
          ...(capsuleId !== undefined ? { capsuleId } : {}),
        },
        0,
      );
    }
    const reason = normalizeClosedReason(outcome.reason);
    return finish({ ok: false, status: 'rejected', reason }, exitCodeForRejection(reason));
  } catch {
    return finish({ ok: false, status: 'rejected', reason: 'dispatch_failed' }, 1);
  }
}

async function main(): Promise<void> {
  const { jsonLine, exitCode } = await runK2DispatchOnce({
    argv: process.argv.slice(2),
    env: process.env,
    pid: process.pid,
  });
  process.stdout.write(`${jsonLine}\n`);
  process.exitCode = exitCode;
}

const isCliEntry =
  typeof process.argv[1] === 'string' && fileURLToPath(import.meta.url) === process.argv[1];
if (isCliEntry) {
  void main();
}
