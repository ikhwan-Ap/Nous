/**
 * Browser capture projection.
 *
 * Projects the one live browser read contract —
 *
 *   GET /api/browser/status  →  { ok: true, sessions: [{ sessionId, connected,
 *                                 connectedAt, targets: [{ targetId, url }] }] }
 *
 * — into the Browser surface of the approved mockup: two capture choices, and a
 * surface that states what it is bound to.
 *
 * Two boundaries decide the shape of this module:
 *
 *   1. The browser screenshot route was removed and answers 410
 *      FEATURE_REMOVED. Nothing here calls it, and "Flash screenshot" is
 *      disabled with the reason stated on the control rather than left to be
 *      discovered. The route path is deliberately not written anywhere in this
 *      file, so a search for it cannot lead back here.
 *
 *   2. The status contract carries NO screenshot-capability field. So there is
 *      no honest way to enable that action today: a connected session proves a
 *      page can be read, never that pixels can be captured. The capability is
 *      accepted as an explicit input so a future live signal can turn it on,
 *      and it defaults to absent.
 *
 * Pure functions only: nothing here fetches, mutates, or dispatches.
 */

/** Rendered on the disabled screenshot action. States the boundary, promises nothing. */
export const SCREENSHOT_UNAVAILABLE_REASON =
  'Lightning · unavailable: host has not advertised screenshot capability';

/** Rendered on the enabled capture action, naming exactly what /read returns. */
export const CAPTURE_TEXT_REASON = 'Pen · bounded page text → SHA-256 digest';

/** Shown when the adapter is reachable but nothing is connected to capture from. */
export const NO_SESSION_REASON = 'No browser session is connected.';

/** Shown when a session exists but it has no server-bound target to read. */
export const NO_TARGET_REASON = 'No browser target is bound to the connected session.';

/** Shown when the status read itself failed or was malformed. */
export const STATUS_UNAVAILABLE_REASON = 'Browser status is unavailable.';

/** One target of a connected session, as the status contract carries it. */
export interface BrowserTarget {
  targetId: string;
  url: string | null;
}

/** One session row, reduced to the contract fields only. */
export interface BrowserSession {
  sessionId: string;
  connected: boolean;
  connectedAt: string | null;
  targets: BrowserTarget[];
}

/**
 * The status read. `unavailable` is a distinct state from an empty list on
 * purpose: "the read failed" and "nothing is connected" are different claims,
 * and collapsing them would let a broken adapter render as a working idle one.
 */
export type BrowserStatusRead =
  | { state: 'ready'; sessions: BrowserSession[] }
  | { state: 'unavailable' };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** A trimmed non-empty string, or null. */
function present(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function readTarget(raw: unknown): BrowserTarget | null {
  if (!isRecord(raw)) return null;
  const targetId = present(raw.targetId);
  if (!targetId) return null;
  return { targetId, url: present(raw.url) };
}

function readSession(raw: unknown): BrowserSession | null {
  if (!isRecord(raw)) return null;
  const sessionId = present(raw.sessionId);
  if (!sessionId) return null;
  // Only an explicit `true` counts. A missing or truthy-but-not-boolean value
  // is not a connection claim this surface is entitled to make.
  const connected = raw.connected === true;
  const targets = Array.isArray(raw.targets)
    ? raw.targets.map(readTarget).filter((t): t is BrowserTarget => t !== null)
    : [];
  return { sessionId, connected, connectedAt: present(raw.connectedAt), targets };
}

/**
 * Reads the status body, failing CLOSED.
 *
 * A body that is not the shape the contract promises is `unavailable`, never an
 * empty session list — reporting "no browser is connected" on the strength of a
 * parse failure would be a claim about the host that this read cannot support.
 */
export function readBrowserStatus(body: unknown): BrowserStatusRead {
  if (!isRecord(body)) return { state: 'unavailable' };
  if (body.ok !== true) return { state: 'unavailable' };
  if (!Array.isArray(body.sessions)) return { state: 'unavailable' };
  const sessions = body.sessions
    .map(readSession)
    .filter((s): s is BrowserSession => s !== null);
  return { state: 'ready', sessions };
}

export type BrowserTextCaptureRead =
  | { state: 'ready'; textDigest: string; url: string | null; title: string | null }
  | { state: 'unavailable' };

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Keeps only the bounded digest metadata returned by POST /api/browser/read. */
export function readBrowserTextCapture(body: unknown): BrowserTextCaptureRead {
  if (!isRecord(body) || body.ok !== true) return { state: 'unavailable' };
  const textDigest = present(body.textDigest);
  if (!textDigest || !SHA256_HEX.test(textDigest)) return { state: 'unavailable' };
  return {
    state: 'ready',
    textDigest,
    url: present(body.url),
    title: present(body.title),
  };
}

/** The first session the adapter reports as connected, or null. */
function firstConnected(read: BrowserStatusRead): BrowserSession | null {
  if (read.state !== 'ready') return null;
  return read.sessions.find((s) => s.connected) ?? null;
}

export type CaptureActionKey = 'text' | 'screenshot';

/** The static half of a capture choice: what it is called and what draws it. */
export interface CaptureAction {
  key: CaptureActionKey;
  /** The mockup's visible title. */
  title: string;
  /** The instrument the mockup names in the tooltip: Pen or Lightning. */
  instrument: string;
}

/** One resolved choice: the static identity plus whether it may be used now. */
export interface DescribedCaptureAction extends CaptureAction {
  enabled: boolean;
  /** Always present, so a disabled control never sits there unexplained. */
  reason: string;
}

/** The two capture choices, in the approved order. */
export const BROWSER_CAPTURE_ACTIONS: readonly CaptureAction[] = [
  { key: 'text', title: 'Capture text', instrument: 'Pen' },
  { key: 'screenshot', title: 'Flash screenshot', instrument: 'Lightning' },
];

/**
 * Optional live capability signal.
 *
 * Nothing in the current contract populates this. It exists so that enabling
 * screenshot later is a matter of passing a real advertised capability, rather
 * than someone inferring the permission from an unrelated field.
 */
export interface BrowserCapabilities {
  /** True only when the host has explicitly advertised screenshot support. */
  screenshot?: boolean;
}

/**
 * Resolves both capture choices against the live read.
 *
 * Capture text needs a connected session. Screenshot needs an explicitly
 * advertised capability that the status contract does not currently carry, so
 * it stays disabled and says why.
 */
export function describeCaptureActions(
  read: BrowserStatusRead,
  capabilities: BrowserCapabilities = {},
): DescribedCaptureAction[] {
  const session = firstConnected(read);
  const unavailable = read.state === 'unavailable';

  return BROWSER_CAPTURE_ACTIONS.map((action) => {
    if (action.key === 'screenshot') {
      // Gated on an explicit capability, never on connection state.
      const enabled = capabilities.screenshot === true;
      return {
        ...action,
        enabled,
        reason: enabled ? 'Lightning · full-page capture' : SCREENSHOT_UNAVAILABLE_REASON,
      };
    }

    if (unavailable) return { ...action, enabled: false, reason: STATUS_UNAVAILABLE_REASON };
    if (!session) return { ...action, enabled: false, reason: NO_SESSION_REASON };
    if (!session.targets[0]) return { ...action, enabled: false, reason: NO_TARGET_REASON };
    return { ...action, enabled: true, reason: CAPTURE_TEXT_REASON };
  });
}

export interface BrowserSurfaceDescription {
  /** True only while a connected session exists to capture from. */
  available: boolean;
  /** What the surface is bound to, or why it is not. */
  notice: string;
  sessionId: string | null;
  /** The bound target, or null when the session reported none. */
  targetId: string | null;
  url: string | null;
}

/**
 * Describes the Browser surface itself.
 *
 * The identity it shows is the one the adapter reported. An unavailable read
 * and an idle adapter produce different notices, because they are different
 * facts about the host.
 */
export function describeBrowserSurface(read: BrowserStatusRead): BrowserSurfaceDescription {
  const absent = { available: false as const, sessionId: null, targetId: null, url: null };
  if (read.state === 'unavailable') return { ...absent, notice: STATUS_UNAVAILABLE_REASON };

  const session = firstConnected(read);
  if (!session) return { ...absent, notice: NO_SESSION_REASON };

  const target = session.targets[0] ?? null;
  return {
    available: true,
    notice: 'Bound to one server-owned target.',
    sessionId: session.sessionId,
    targetId: target?.targetId ?? null,
    url: target?.url ?? null,
  };
}
