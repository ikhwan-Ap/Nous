/**
 * Centralized Nous brand identity and non-breaking compatibility aliases.
 *
 * Keeps protocol schemes, table/view names, HTTP session headers, env prefixes,
 * and keychain identifiers defined in one bounded, side-effect-free module so
 * downstream routes, contracts, and desktop IPC never diverge.
 */

export const BRAND_NAME = 'Nous' as const;
export const BRAND_SCHEME_NAME = 'nous' as const;
export const BRAND_SCHEME = 'nous://' as const;
export const BRAND_IPC_SCHEME = 'nous://' as const;
export const BRAND_ACP_EVENT_CHANNEL = 'nous://acp' as const;
export const BRAND_EVENTS_TABLE = 'nous_events' as const;
export const BRAND_EVENTS_ALIAS_VIEW = 'lifecycle_events' as const;
export const BRAND_ENV_PREFIX = 'NOUS_' as const;
export const ENV_PREFIX_ALIASES = Object.freeze(['LIFECYCLE_'] as const);
export const BRAND_SESSION_HEADER = 'X-Nous-Session' as const;
export const BRAND_SESSION_HEADER_LOWER = 'x-nous-session' as const;
export const SESSION_HEADER_ALIASES = Object.freeze(['X-Lifecycle-Session'] as const);
export const POINTER_SCHEME_ALIASES = Object.freeze(['lifecycle'] as const);
export const KEYCHAIN_SERVICE = 'nous' as const;

const ENV_SUFFIX_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SESSION_VALUE_MAX = 160;
const ENV_VALUE_MAX = 4096;
const POINTER_URI_MAX = 2048;

export type EnvRecord = Readonly<Record<string, string | undefined>>;

export type HeaderBag =
  | Headers
  | Readonly<Record<string, string | readonly string[] | undefined>>;

function readNonEmptyEnvKey(env: EnvRecord, key: string): string | undefined {
  if (!ENV_KEY_RE.test(key) || !Object.hasOwn(env, key)) return undefined;
  const raw = env[key];
  if (typeof raw !== 'string' || raw.includes('\0')) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > ENV_VALUE_MAX) return undefined;
  return trimmed;
}

/**
 * Resolve `NOUS_<SUFFIX>` from `env`, falling back through `fallbackAliases` and
 * `ENV_PREFIX_ALIASES` (`LIFECYCLE_<SUFFIX>`).
 *
 * Trims resolved values and treats `""` / whitespace-only entries as unset so a
 * blank env override never shadows fallback values or downstream credentials.
 */
export function readBrandEnv(
  env: EnvRecord,
  suffix: string,
  fallbackAliases: readonly string[] = [],
): string | undefined {
  if (!env || typeof env !== 'object' || !ENV_SUFFIX_RE.test(suffix)) return undefined;

  const candidates: string[] = [`${BRAND_ENV_PREFIX}${suffix}`];
  for (const alias of fallbackAliases) {
    if (typeof alias !== 'string' || !alias) continue;
    const key = alias.endsWith('_') ? `${alias}${suffix}` : alias;
    if (!candidates.includes(key)) candidates.push(key);
  }
  for (const prefix of ENV_PREFIX_ALIASES) {
    const key = `${prefix}${suffix}`;
    if (!candidates.includes(key)) candidates.push(key);
  }

  for (const key of candidates) {
    const value = readNonEmptyEnvKey(env, key);
    if (value !== undefined) return value;
  }
  return undefined;
}

function inspectHeader(
  headers: HeaderBag | null | undefined,
  targetLower: string,
): { invalid: boolean; value: string | null } {
  if (!headers || typeof headers !== 'object') return { invalid: false, value: null };

  let raw: unknown;
  if (typeof (headers as Headers).get === 'function') {
    const found = (headers as Headers).get(targetLower);
    if (found === null) return { invalid: false, value: null };
    raw = found;
  } else {
    const record = headers as Record<string, unknown>;
    for (const [k, v] of Object.entries(record)) {
      if (k.toLowerCase() === targetLower && v !== undefined) {
        raw = v;
        break;
      }
    }
    if (raw === undefined) return { invalid: false, value: null };
  }

  if (Array.isArray(raw)) {
    if (raw.length === 0) return { invalid: false, value: null };
    if (raw.length > 1) return { invalid: true, value: null };
    raw = raw[0];
  }
  if (typeof raw !== 'string') return { invalid: true, value: null };
  if (/[\r\n\0]/.test(raw)) return { invalid: true, value: null };

  const trimmed = raw.trim();
  if (!trimmed) return { invalid: false, value: null };
  if (trimmed.length > SESSION_VALUE_MAX || /[\x00-\x1f\x7f\s]/.test(trimmed)) {
    return { invalid: true, value: null };
  }
  return { invalid: false, value: trimmed };
}

/** True when a session header or alias is present with malformed/duplicate framing. */
export function hasExplicitInvalidSessionHeader(headers: HeaderBag | null | undefined): boolean {
  const canonical = inspectHeader(headers, BRAND_SESSION_HEADER_LOWER);
  if (canonical.invalid) return true;
  for (const alias of SESSION_HEADER_ALIASES) {
    if (inspectHeader(headers, alias.toLowerCase()).invalid) return true;
  }
  return false;
}

/**
 * Read the canonical `X-Nous-Session` header, falling back safely to documented
 * non-breaking aliases when absent or blank. Malformed or duplicate headers
 * always fail closed (`null`).
 */
export function resolveSessionHeader(headers: HeaderBag | null | undefined): string | null {
  const canonical = inspectHeader(headers, BRAND_SESSION_HEADER_LOWER);
  if (canonical.invalid) return null;
  if (canonical.value !== null) return canonical.value;

  for (const alias of SESSION_HEADER_ALIASES) {
    const candidate = inspectHeader(headers, alias.toLowerCase());
    if (candidate.invalid) return null;
    if (candidate.value !== null) return candidate.value;
  }
  return null;
}

/**
 * Normalize canonical (`nous://...`) and documented non-breaking alias
 * (`lifecycle://...`) pointers to canonical `nous://...` URIs. Returns `null`
 * for other schemes, empty targets, control characters, or overlong URIs.
 */
export function normalizeBrandPointer(uri: string): string | null {
  if (typeof uri !== 'string' || !uri || uri.length > POINTER_URI_MAX) return null;
  if (/[\x00-\x1f\x7f]/.test(uri)) return null;
  const match = /^([a-z-]+):\/\/(.+)$/i.exec(uri);
  if (!match) return null;
  const scheme = match[1].toLowerCase();
  const rest = match[2];
  if (
    scheme !== BRAND_SCHEME_NAME
    && !(POINTER_SCHEME_ALIASES as readonly string[]).includes(scheme)
  ) {
    return null;
  }
  if (!rest.trim()) return null;
  return `${BRAND_SCHEME}${rest}`;
}
