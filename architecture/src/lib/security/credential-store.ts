/**
 * Confined Node credential reader for the Tauri -> Node K2 seam (`WP-12`).
 *
 * Rust (`src-tauri/src/keychain.rs` + `src-tauri/src/acp/provider_env.rs`) is
 * the sole owner of OS credential-store access. Node never opens disk keyfiles
 * or imports native keyring bindings: Tauri-spawned K2 runs receive trimmed
 * credentials strictly through the spawned child process environment alongside
 * `NOUS_K2_ACTIVE_SOURCE`, while standalone `architecture/src/mcp-server.ts`
 * reads `process.env` only (`activeSource: 'env' | 'none'`).
 */

export const ACTIVE_CREDENTIAL_SOURCES = ['env', 'keychain', 'cli_login', 'none'] as const;
export type ActiveCredentialSource = (typeof ACTIVE_CREDENTIAL_SOURCES)[number];

export const K2_JEV_TOKEN_ENV_NAME = 'NOUS_K2_JEV_TOKEN' as const;
export const K2_ACTIVE_SOURCE_ENV_NAME = 'NOUS_K2_ACTIVE_SOURCE' as const;
export const K2_KEYRING_STATUS_ENV_NAME = 'NOUS_K2_KEYRING_STATUS' as const;
export const HARNESS_API_KEY_ENV_NAMES = Object.freeze([
  'XAI_API_KEY',
  'CURSOR_API_KEY',
  'GEMINI_API_KEY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
] as const);

export type CredentialReadResult = {
  token?: string | undefined;
  activeSource: ActiveCredentialSource;
};

export type CredentialReader = {
  read: () => Promise<CredentialReadResult>;
};

const INSPECT_CUSTOM = Symbol.for('nodejs.util.inspect.custom');
const MAX_TOKEN_BYTES = 4096;

function cleanEnvString(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined;
  if (raw.includes('\0')) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || Buffer.byteLength(trimmed, 'utf8') > MAX_TOKEN_BYTES) {
    return undefined;
  }
  return trimmed;
}

function isClosedActiveSource(value: string | undefined): value is ActiveCredentialSource {
  return (
    typeof value === 'string'
    && (ACTIVE_CREDENTIAL_SOURCES as readonly string[]).includes(value)
  );
}

function attachRedactionGuards<T extends object>(
  target: T,
  summary: () => { configured: boolean; activeSource: ActiveCredentialSource },
): T {
  Object.defineProperty(target, INSPECT_CUSTOM, {
    enumerable: false,
    configurable: false,
    value: () => {
      const s = summary();
      return `CredentialHandle { configured: ${String(s.configured)}, activeSource: '${s.activeSource}', token: '<redacted>' }`;
    },
  });
  Object.defineProperty(target, 'toJSON', {
    enumerable: false,
    configurable: false,
    value: () => {
      const s = summary();
      return { configured: s.configured, activeSource: s.activeSource };
    },
  });
  Object.defineProperty(target, 'toString', {
    enumerable: false,
    configurable: false,
    value: () => '[RedactedCredentialHandle]',
  });
  return Object.freeze(target);
}

/**
 * Resolve the effective `ActiveCredentialSource` for a K2 worker invocation.
 * Empty or whitespace-only `NOUS_K2_JEV_TOKEN` values never count as `'env'`
 * or `'keychain'`.
 */
export function resolveK2RuntimeActiveSource(
  env: NodeJS.ProcessEnv = process.env,
): ActiveCredentialSource {
  const token = cleanEnvString(env[K2_JEV_TOKEN_ENV_NAME]);
  const declared = cleanEnvString(env[K2_ACTIVE_SOURCE_ENV_NAME]);
  if (token !== undefined) {
    if (isClosedActiveSource(declared) && declared !== 'none') {
      return declared;
    }
    return 'env';
  }
  if (declared === 'cli_login') {
    return 'cli_login';
  }
  return 'none';
}

export function isKeyringUnavailableFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const token = cleanEnvString(env[K2_JEV_TOKEN_ENV_NAME]);
  if (token !== undefined) {
    // Non-empty trimmed env override wins even when headless OS keyring is absent.
    return false;
  }
  return cleanEnvString(env[K2_KEYRING_STATUS_ENV_NAME]) === 'keyring_unavailable';
}

/**
 * Build an injectable `CredentialReader` over the provided environment snapshot.
 * Never touches disk, never retains raw `env` references in enumerable fields,
 * and redacts `util.inspect` / `JSON.stringify` / `String()` representations.
 */
export function readK2Credential(
  env: NodeJS.ProcessEnv = process.env,
): CredentialReader {
  const resolveNow = (): { token: string | undefined; activeSource: ActiveCredentialSource } => {
    const token = cleanEnvString(env[K2_JEV_TOKEN_ENV_NAME]);
    if (token === undefined) {
      return { token: undefined, activeSource: 'none' };
    }
    const declared = cleanEnvString(env[K2_ACTIVE_SOURCE_ENV_NAME]);
    const activeSource: ActiveCredentialSource =
      isClosedActiveSource(declared) && declared !== 'none' ? declared : 'env';
    return { token, activeSource };
  };

  const reader: CredentialReader = {
    async read(): Promise<CredentialReadResult> {
      const current = resolveNow();
      const result: CredentialReadResult =
        current.token !== undefined
          ? { token: current.token, activeSource: current.activeSource }
          : { token: undefined, activeSource: 'none' };
      return attachRedactionGuards(result, () => ({
        configured: current.token !== undefined,
        activeSource: result.activeSource,
      }));
    },
  };

  return attachRedactionGuards(reader, () => {
    const current = resolveNow();
    return {
      configured: current.token !== undefined,
      activeSource: current.activeSource,
    };
  });
}

/**
 * Return a shallow environment copy with unrelated harness API keys and blank
 * K2 secret entries stripped before spawning a child process.
 */
export function isolateK2WorkerEnv(
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };
  for (const harnessVar of HARNESS_API_KEY_ENV_NAMES) {
    delete next[harnessVar];
  }
  if (cleanEnvString(next[K2_JEV_TOKEN_ENV_NAME]) === undefined) {
    delete next[K2_JEV_TOKEN_ENV_NAME];
  }
  if (!isClosedActiveSource(cleanEnvString(next[K2_ACTIVE_SOURCE_ENV_NAME]))) {
    delete next[K2_ACTIVE_SOURCE_ENV_NAME];
  }
  return next;
}
