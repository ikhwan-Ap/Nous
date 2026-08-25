/**
 * Session-scoped active-project binding.
 *
 * A single process-global active project cannot serve two concurrent sessions:
 * whichever session switched last silently re-scopes every other session's
 * reads. The active project is therefore a property of a *session*, never of the
 * process.
 *
 * Authority split, in order of precedence:
 *   1. `workspace_sessions` (durable, survives restart) — when a workspace DB is
 *      configured, the session row is the authority.
 *   2. this bounded in-process map — the fallback when no durable session store
 *      is reachable. Its ceiling is explicit: bindings are lost on restart and
 *      are not shared across processes. Callers are told which one applied via
 *      `durability` so nothing downstream can assume durability it did not get.
 *   3. the server's configured default — used only when a request carries no
 *      trusted session identity at all.
 *
 * Governance: a caller may *request* a transition; it can never assert one. The
 * requested slug is validated against the project registry and stored against a
 * server-trusted session identity, so a caller's query/body cannot scope any
 * subsequent route.
 */
import { randomBytes } from 'crypto';

export type SessionProjectSource = 'session_durable' | 'session_memory' | 'server_default';
export type BindingDurability = 'durable' | 'in_process';

/** Default ceiling on retained bindings; oldest is evicted first. */
const DEFAULT_MAX_ENTRIES = 1000;
/** Matches the 24h `workspace_sessions.expires_at` window. */
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

export interface SessionProjectBindingStoreOptions {
  maxEntries?: number;
  ttlMs?: number;
  now?: () => number;
}

export interface SessionProjectBindingStore {
  /** Durability ceiling of this store: bindings do not survive a restart. */
  readonly durability: 'in_process';
  bind(sessionToken: string, projectSlug: string): void;
  get(sessionToken: string): string | null;
  release(sessionToken: string): void;
  size(): number;
}

/**
 * Bounded, TTL'd session→project map. Keyed only by an existing trusted session
 * identity — it never mints authorization, it only remembers a binding the
 * server already validated.
 */
export function createSessionProjectBindingStore(
  options: SessionProjectBindingStoreOptions = {},
): SessionProjectBindingStore {
  const maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
  const ttlMs = Math.max(1, options.ttlMs ?? DEFAULT_TTL_MS);
  const now = options.now ?? Date.now;
  // Insertion-ordered: the first key is always the oldest binding.
  const entries = new Map<string, { projectSlug: string; expiresAt: number }>();

  function prune(): void {
    const at = now();
    for (const [token, entry] of entries) {
      if (entry.expiresAt <= at) entries.delete(token);
    }
  }

  return {
    durability: 'in_process',
    bind(sessionToken, projectSlug) {
      if (!sessionToken || !projectSlug) return;
      // Re-inserting refreshes recency so an active session is never the
      // eviction victim while an idle one survives.
      entries.delete(sessionToken);
      entries.set(sessionToken, { projectSlug, expiresAt: now() + ttlMs });
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next();
        if (oldest.done) break;
        entries.delete(oldest.value);
      }
    },
    get(sessionToken) {
      if (!sessionToken) return null;
      const entry = entries.get(sessionToken);
      if (!entry) return null;
      if (entry.expiresAt <= now()) {
        entries.delete(sessionToken);
        return null;
      }
      return entry.projectSlug;
    },
    release(sessionToken) {
      entries.delete(sessionToken);
    },
    size() {
      prune();
      return entries.size;
    },
  };
}

/** Mint an in-process session identity. Durable sessions are issued by the DB layer. */
export function mintSessionToken(): string {
  return `nous-session-${Date.now().toString(36)}-${randomBytes(16).toString('hex')}`;
}

export interface DurableSessionRecord {
  activeProject: string;
}

export interface ResolveSessionProjectInput {
  /** Trusted session identity, or null when the request carries none. */
  sessionToken: string | null;
  /** The server's configured project; used only for requests with no session. */
  defaultProjectSlug: string;
  bindings: SessionProjectBindingStore;
  isKnownProject: (slug: string) => boolean;
  /** Durable session lookup; omitted when no workspace DB is configured. */
  lookupDurableSession?: (sessionToken: string) => Promise<DurableSessionRecord | null>;
}

export interface ResolvedSessionProject {
  projectSlug: string;
  source: SessionProjectSource;
  sessionToken: string | null;
  /**
   * The session identity a surface may SPEAK FOR, or null.
   *
   * `sessionToken` is only the token the caller presented; it stays populated
   * even when the token proved stale, so existing callers keep their behaviour.
   * `boundSessionToken` is narrower: it is non-null only when the token was
   * actually resolved to this session's project (durable row or its own
   * in-process binding). A surface that scopes writes by session must use this
   * one, so an unbound or expired token can never be paired with the server's
   * default project and pass as trusted scope.
   */
  boundSessionToken: string | null;
}

/**
 * Resolve the active project for one request. Never consults, and never
 * mutates, process-wide state.
 */
export async function resolveSessionProjectSlug(input: ResolveSessionProjectInput): Promise<ResolvedSessionProject> {
  const { sessionToken, defaultProjectSlug, bindings, isKnownProject } = input;
  // The default project is never a bound session scope: reaching this fallback
  // means the token proved nothing, so `boundSessionToken` stays null.
  const fallback: ResolvedSessionProject = {
    projectSlug: defaultProjectSlug,
    source: 'server_default',
    sessionToken: sessionToken || null,
    boundSessionToken: null,
  };
  if (!sessionToken) return { ...fallback, sessionToken: null };

  if (input.lookupDurableSession) {
    try {
      const record = await input.lookupDurableSession(sessionToken);
      const slug = record?.activeProject?.trim();
      // A durable row wins over memory, but only for a still-registered project.
      if (slug && isKnownProject(slug)) {
        return { projectSlug: slug, source: 'session_durable', sessionToken, boundSessionToken: sessionToken };
      }
    } catch {
      // Durable store unreachable: fall through to this session's own in-process
      // binding. Never to another session's, and never to a shared global.
    }
  }

  const remembered = bindings.get(sessionToken);
  if (remembered && isKnownProject(remembered)) {
    return { projectSlug: remembered, source: 'session_memory', sessionToken, boundSessionToken: sessionToken };
  }
  return fallback;
}

export interface BindSessionProjectInput {
  /** Existing session identity, or null when the caller has none yet. */
  sessionToken: string | null;
  /** The project the caller is *requesting*; validated before it is stored. */
  projectSlug: string;
  /** What this session resolves to today, reported back when a switch is refused. */
  previousProjectSlug: string;
  bindings: SessionProjectBindingStore;
  isKnownProject: (slug: string) => boolean;
  mintSessionToken?: () => string;
  /** Move an existing durable session; resolves null when the token is stale. */
  switchDurableSession?: (sessionToken: string, projectSlug: string) => Promise<DurableSessionRecord | null>;
  /** Issue a durable session bound to the project. */
  initDurableSession?: (projectSlug: string) => Promise<{ sessionToken: string; activeProject: string } | null>;
}

export type BindSessionProjectResult =
  | { ok: true; sessionToken: string; projectSlug: string; durability: BindingDurability }
  | { ok: false; reason: 'unknown_project' | 'bind_unavailable'; projectSlug: string; message: string };

/**
 * Apply a requested project transition to one session.
 *
 * Either the whole transition applies or none of it does: a durable write that
 * fails leaves the in-process binding untouched, so a refused switch always
 * preserves the session's previous project rather than stranding it between two.
 */
export async function bindSessionProjectSlug(input: BindSessionProjectInput): Promise<BindSessionProjectResult> {
  const { bindings, isKnownProject, previousProjectSlug } = input;
  const requested = (input.projectSlug || '').trim();
  const mint = input.mintSessionToken ?? mintSessionToken;

  // Registration is the server's decision, not the caller's claim.
  if (!requested || !isKnownProject(requested)) {
    return {
      ok: false,
      reason: 'unknown_project',
      projectSlug: previousProjectSlug,
      message: `unknown project '${requested}'`,
    };
  }

  let token = input.sessionToken;
  let durability: BindingDurability = 'in_process';

  if (token && input.switchDurableSession) {
    try {
      const moved = await input.switchDurableSession(token, requested);
      if (moved?.activeProject) {
        durability = 'durable';
      } else if (input.initDurableSession) {
        // The token is expired or unknown to the durable store: issue a fresh
        // session rather than silently dropping the caller's identity.
        token = null;
      }
    } catch {
      // Stable, driver-free reason: the client learns the switch did not apply,
      // not how the database failed.
      return {
        ok: false,
        reason: 'bind_unavailable',
        projectSlug: previousProjectSlug,
        message: 'project binding could not be persisted',
      };
    }
  }

  if (!token && input.initDurableSession) {
    try {
      const created = await input.initDurableSession(requested);
      if (created?.sessionToken) {
        token = created.sessionToken;
        durability = 'durable';
      }
    } catch {
      return {
        ok: false,
        reason: 'bind_unavailable',
        projectSlug: previousProjectSlug,
        message: 'project binding could not be persisted',
      };
    }
  }

  if (!token) token = mint();

  // Mirror durable bindings in memory too: the read path stays correct for the
  // rest of this process even if the durable store becomes unreachable later.
  bindings.bind(token, requested);
  return { ok: true, sessionToken: token, projectSlug: requested, durability };
}
