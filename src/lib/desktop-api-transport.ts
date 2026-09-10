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
