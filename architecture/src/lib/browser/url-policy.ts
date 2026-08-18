const SENSITIVE_QUERY_KEYS = ['token', 'key', 'session', 'password', 'auth', 'access_token', 'refresh_token', 'api_key', 'apikey', 'secret'];

export function stripSensitiveQueryParams(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    for (const key of [...parsed.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEYS.some(s => key.toLowerCase().includes(s))) {
        parsed.searchParams.set(key, '[REDACTED]');
      }
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

const DEFAULT_ALLOWED_HOSTS = ['localhost', '127.0.0.1', '0.0.0.0'];

export interface UrlPolicyOptions {
  /** Host list to allow. Defaults to localhost-only. */
  allowedHosts?: string[];
  /** If set, only URLs matching this exact origin (scheme://host:port) are allowed. */
  pinnedOrigin?: string;
}

export function isUrlAllowed(
  url: string | null | undefined,
  opts: string[] | UrlPolicyOptions = DEFAULT_ALLOWED_HOSTS,
): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);

    // Require http/https scheme
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;

    // Pinned origin mode: exact match required
    if (typeof opts === 'object' && !Array.isArray(opts) && opts.pinnedOrigin) {
      const urlOrigin = parsed.origin;
      return urlOrigin === opts.pinnedOrigin;
    }

    // Array mode: hostname allowlist
    const allowedHosts = Array.isArray(opts) ? opts : (opts.allowedHosts ?? DEFAULT_ALLOWED_HOSTS);
    return allowedHosts.includes(parsed.hostname);
  } catch {
    return false;
  }
}

export const DEFAULT_ALLOWED_HOSTS_READONLY = DEFAULT_ALLOWED_HOSTS;
