/**
 * Reading the local service from the packaged desktop window.
 *
 * The packaged window is served from `tauri.localhost` as static assets, with
 * no development proxy in front of it, so it carries no `NOUS_V2_API_TOKEN`
 * and every protected read answers 401. That is why a packaged build with a
 * healthy service still showed "Nous service unavailable": the data was there,
 * the window simply had no way to ask for it.
 *
 * The Rust host holds the local endpoint credential and makes the request on
 * the window's behalf, against a path allow-list enforced on both sides. The
 * credential never enters renderer state — this module sends a path and gets an
 * answer back.
 */
import { invoke, isTauri } from '@tauri-apps/api/core';

/** The host's literal report: the service's status and its unread body. */
export interface DesktopApiReply {
  status: number;
  body: string;
}

export type DesktopApiResult =
  | { ok: true; data: unknown }
  /**
   * `status` is the service's own status when it answered, and `0` when there
   * was no usable answer at all. The distinction is what lets the UI separate
   * "refused" from "unreachable" instead of reporting every failure as an
   * outage.
   */
  | { ok: false; status: number };

function isReply(value: unknown): value is DesktopApiReply {
  return typeof value === 'object' && value !== null
    && typeof (value as DesktopApiReply).status === 'number'
    && typeof (value as DesktopApiReply).body === 'string';
}

/**
 * Decide what the host's reply actually was.
 *
 * A non-2xx status is passed through as itself: the service refused, and
 * saying so is more useful than claiming it was unreachable. A 2xx whose body
 * will not parse is a failure too — treating it as an empty success would let
 * a truncated answer look like a service with nothing to report.
 */
export function readDesktopApiReply(reply: DesktopApiReply): DesktopApiResult {
  if (!isReply(reply)) return { ok: false, status: 0 };
  if (reply.status < 200 || reply.status >= 300) return { ok: false, status: reply.status };
  try {
    return { ok: true, data: JSON.parse(reply.body) };
  } catch {
    return { ok: false, status: reply.status };
  }
}

interface DesktopSession { projectSlug: string; sessionToken: string }
let boundSession: DesktopSession | null = null;
let bootstrapping: Promise<DesktopSession> | null = null;

/** Native scope is server-issued and kept only for this renderer lifetime. */
export function desktopSessionToken(): string | null {
  return boundSession?.sessionToken ?? null;
}

export function bootstrapDesktopSession(): Promise<DesktopSession> {
  if (bootstrapping) return bootstrapping;
  bootstrapping = (async () => {
    try {
      const reply = await invoke('host_session_bootstrap', { session: boundSession?.sessionToken ?? '' });
      const decoded = readDesktopApiReply(reply as DesktopApiReply);
      if (!decoded.ok || !decoded.data || typeof decoded.data !== 'object') throw new Error();
      const value = decoded.data as Record<string, unknown>;
      if (typeof value.sessionToken !== 'string' || !/^[A-Za-z0-9_.:-]{1,160}$/.test(value.sessionToken)
        || typeof value.projectSlug !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value.projectSlug)
        || (boundSession && (value.sessionToken !== boundSession.sessionToken || value.projectSlug !== boundSession.projectSlug))) {
        throw new Error();
      }
      boundSession = { projectSlug: value.projectSlug, sessionToken: value.sessionToken };
      return boundSession;
    } catch {
      // Never fall back to a browser-minted token or silently replace an old
      // binding on failure. A later explicit bootstrap may retry the same scope.
      throw new Error('desktop_session_unavailable');
    } finally {
      bootstrapping = null;
    }
  })();
  return bootstrapping;
}

/** Whether reads should go through the host rather than `fetch`. */
export function desktopTransportAvailable(): boolean {
  try {
    return isTauri();
  } catch {
    return false;
  }
}

/**
 * Ask the host to read one allow-listed path.
 *
 * Returns `null` when the host itself could not be reached or refused the
 * path, which is distinct from the service answering — the caller decides what
 * to do with each.
 */
export async function readThroughDesktopHost(
  path: string,
  session: string,
): Promise<DesktopApiResult | null> {
  try {
    const reply = await invoke('host_api_read', { path, session });
    return readDesktopApiReply(reply as DesktopApiReply);
  } catch {
    return null;
  }
}
