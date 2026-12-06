/**
 * Frontend Nous brand identity constants and pure helpers aligned with
 * `src-tauri/src/brand.rs` and `architecture/src/lib/brand/brand-identity.ts`.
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
export const VITE_BRAND_ENV_PREFIX = 'VITE_NOUS_' as const;
export const VITE_ENV_PREFIX_ALIASES = Object.freeze(['VITE_'] as const);
export const BRAND_SESSION_HEADER = 'X-Nous-Session' as const;
export const BRAND_SESSION_HEADER_LOWER = 'x-nous-session' as const;
export const SESSION_HEADER_ALIASES = Object.freeze(['X-Lifecycle-Session'] as const);
export const BRAND_SESSION_STORAGE_KEY = 'nous.session' as const;
export const POINTER_SCHEME_ALIASES = Object.freeze(['lifecycle'] as const);
export const KEYCHAIN_SERVICE = 'nous' as const;

const ENV_SUFFIX_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SESSION_VALUE_MAX = 160;
const ENV_VALUE_MAX = 4096;
const POINTER_URI_MAX = 2048;

export type BrandEnvMap = Readonly<Record<string, string | undefined>>;

function readNonEmptyEnvKey(env: BrandEnvMap, key: string): string | undefined {
  if (!ENV_KEY_RE.test(key) || !Object.hasOwn(env, key)) return undefined;
  const raw = env[key];
  if (typeof raw !== 'string' || raw.includes('\0')) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > ENV_VALUE_MAX) return undefined;
  return trimmed;
}

/**
 * Resolve `NOUS_<SUFFIX>` from `env` cleanly; blank/whitespace values never
 * shadow fallback aliases.
 */
export function readBrandEnv(
  env: BrandEnvMap,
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

/** Resolve `X-Nous-Session` (or safe non-breaking alias) from response/request headers. */
export function resolveSessionHeader(
  headers: Headers | Readonly<Record<string, string | undefined>> | null | undefined,
): string | null {
  if (!headers || typeof headers !== 'object') return null;
  const lookup = (nameLower: string): { invalid: boolean; value: string | null } => {
    let raw: unknown;
    if (typeof (headers as Headers).get === 'function') {
      const found = (headers as Headers).get(nameLower);
      if (found === null) return { invalid: false, value: null };
      raw = found;
    } else {
      for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === nameLower && v !== undefined) {
          raw = v;
          break;
        }
      }
      if (raw === undefined) return { invalid: false, value: null };
    }
    if (typeof raw !== 'string' || /[\r\n\0]/.test(raw)) return { invalid: true, value: null };
    const trimmed = raw.trim();
    if (!trimmed) return { invalid: false, value: null };
    if (trimmed.length > SESSION_VALUE_MAX || /[\x00-\x1f\x7f\s]/.test(trimmed)) {
      return { invalid: true, value: null };
    }
    return { invalid: false, value: trimmed };
  };

  const canonical = lookup(BRAND_SESSION_HEADER_LOWER);
  if (canonical.invalid) return null;
  if (canonical.value !== null) return canonical.value;

  for (const alias of SESSION_HEADER_ALIASES) {
    const candidate = lookup(alias.toLowerCase());
    if (candidate.invalid) return null;
    if (candidate.value !== null) return candidate.value;
  }
  return null;
}

/** Normalize `nous://...` and non-breaking `lifecycle://...` pointers to `nous://...`. */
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
