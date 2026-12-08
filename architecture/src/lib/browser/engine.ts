import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createServer } from 'node:net';
import { performance } from 'node:perf_hooks';
import { generateNonce, INJECTED_SELECT_UI_SCRIPT } from './inject.js';
import { captureEvidentiaryDigest, buildSummary } from './evidence.js';
import { insertSelection } from './store.js';
import { emitNousEvent } from '../events/emit.js';
import { browserError, BrowserToolFailure } from './errors.js';
import { isUrlAllowed, stripSensitiveQueryParams } from './url-policy.js';
import type { BrowserConnectOptions, BrowserDisconnectOptions, BrowserSelectionInput, BrowserToolError, MutationApproval } from './types.js';

// ── Session ceiling (configurable, bounded) ──

const HARD_CEILING = 8;

/** Parse env as positive integer, clamp to hard ceiling. Fail closed on invalid. */
export function maxBrowserSessions(): number {
  const raw = process.env.NOUS_MAX_BROWSER_SESSIONS;
  if (raw === undefined) return Math.min(4, HARD_CEILING);
  const n = parseInt(raw, 10);
  if (isNaN(n) || n < 1) return 1; // fail closed: invalid → minimum
  return Math.min(n, HARD_CEILING);
}

let _reservedSessions = 0;
let _shuttingDown = false;

/** Acquire a session slot before allocating resources. Bounded, testable. */
export function reserveSessionSlot(): { ok: true } | { ok: false; error: { code: string; message: string } } {
  if (_shuttingDown) {
    return { ok: false, error: { code: 'SESSION_DRAINING', message: 'Server is shutting down' } };
  }
  if (_reservedSessions >= maxBrowserSessions()) {
    return { ok: false, error: { code: 'SESSION_CAPACITY_FULL', message: `Max ${maxBrowserSessions()} browser sessions reached` } };
  }
  _reservedSessions++;
  return { ok: true };
}

/** Release a reservation (never drops below 0). */
export function releaseSessionSlot(): void {
  if (_reservedSessions > 0) _reservedSessions--;
}

export function releaseSessionSlotAfter(cleanup: Promise<void>): Promise<void> {
  return cleanup.finally(releaseSessionSlot).catch(() => {});
}

// ── Runtime stores ──

interface StoredTarget { targetId: string; page: Page; url: string }
interface StoredSession {
  sessionId: string; projectSlug: string; context: BrowserContext; browser: Browser | null; page: Page;
  profileDir: string; targets: Map<string, StoredTarget>;
  connectedAt: Date; nonce: string; cancelled: boolean;
}
const sessions = new Map<string, StoredSession>();
const targetLocks = new Map<string, string>();

// ── Controlled launch helpers ──

/** Reserve a free loopback port for --remote-debugging-port. */
async function reserveLoopbackPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr !== 'string') { const p = addr.port; srv.close(() => resolve(p)); }
      else srv.close(() => reject(new Error('no loopback port')));
    });
  });
}

async function fetchCdpTargets(port: number): Promise<Array<{ id: string; url: string; type: string }>> {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json`, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`/json returned ${res.status}`);
    const j: unknown = await res.json();
    if (!Array.isArray(j)) throw new Error('/json not an array');
    return j
      .filter((x): x is Record<string, unknown> => !!x && typeof (x as Record<string, unknown>).id === 'string')
      .map(x => ({ id: String(x.id), url: String(x.url ?? ''), type: String(x.type ?? 'page') }));
  } finally { clearTimeout(t); }
}

/** Poll /json until exactly one page target is visible. */
async function awaitSolePageTarget(port: number): Promise<{ id: string; url: string }> {
  let last = 'no /json response';
  for (let i = 0; i < 40; i++) {
    try {
      const pages = (await fetchCdpTargets(port)).filter(t => t.type === 'page');
      if (pages.length === 1) return { id: pages[0]!.id, url: pages[0]!.url };
      if (pages.length > 1) throw new Error(`expected 1 page target, found ${pages.length}`);
      last = 'no page target yet';
    } catch (e) { last = e instanceof Error ? e.message : String(e); }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error(`sole page target not observed: ${last}`);
}

// ── Teardown observability (ephemeral, in-memory, bounded) ──
//
// Diagnostics only. Nothing here is persisted, and nothing here participates in
// teardown's control flow or retry timing. The record exists so that the next
// occurrence of the intermittent "profile still present" failure carries its own
// cause instead of requiring a rerun.

/** One `rm` attempt: when it ran (ms since teardown entry) and how it ended. */
export interface TeardownAttemptRecord {
  attempt: number;
  /** ms from teardown entry to the start of this `rm` call. */
  startedAtMs: number;
  /** ms the `rm` call itself took. */
  durationMs: number;
  outcome: 'ok' | 'error';
  /** errno string (EBUSY / EPERM / ENOTEMPTY / ...), or 'UNKNOWN'. Never a path or message body. */
  code?: string;
  /** numeric errno, useful when the string code is UNKNOWN. */
  errno?: number;
  syscall?: string;
}

export interface TeardownRecord {
  /** Profile directory basename only (`nous-cdp-*`) — never the absolute path. */
  profile: string;
  /** ms spent in page.close / context.close / browser.close before the first `rm`. */
  closeMs: number;
  /** Close-phase failures, previously swallowed entirely. */
  closeErrors: Array<{ phase: 'page' | 'context' | 'browser'; code: string }>;
  attempts: TeardownAttemptRecord[];
  /** 'deleted' = an `rm` returned; 'gave-up' = the whole retry budget was spent. */
  result: 'deleted' | 'gave-up';
  /** ms from teardown entry to the moment the result was decided. */
  totalMs: number;
  /** Entry names still present at give-up (Chromium's own fixed profile entries), capped. */
  residual?: string[];
  residualTruncated?: boolean;
  /** Set when the residual listing itself failed. */
  residualError?: string;
}

const TEARDOWN_LOG_LIMIT = 32;
const RESIDUAL_ENTRY_LIMIT = 24;
const _teardownLog: TeardownRecord[] = [];

/**
 * Read the bounded in-memory teardown diagnostics.
 *
 * Ephemeral runtime output for tests and local debugging. Never written to
 * durable lifecycle state, evidence, or Git.
 */
export function readTeardownRecords(): readonly TeardownRecord[] {
  return _teardownLog.slice();
}

/** Test isolation for the diagnostics buffer. */
export function clearTeardownRecords(): void {
  _teardownLog.length = 0;
}

function errnoCode(e: unknown): string {
  return (e as NodeJS.ErrnoException | undefined)?.code ?? 'UNKNOWN';
}

function recordTeardown(rec: TeardownRecord): void {
  _teardownLog.push(rec);
  if (_teardownLog.length > TEARDOWN_LOG_LIMIT) _teardownLog.shift();
}

/**
 * Owner shutdown: close page/context (interrupts in-flight ops), then delete
 * the profile.
 *
 * The browser process releases its profile handles slightly after `close()`
 * resolves, so on Windows the first unlink can still hit EBUSY/EPERM. The
 * bounded outer loop retries without multiplying `rm`'s recursive retry budget.
 * A profile that survives the whole budget is a real leak of an owned disposable
 * resource, so it is reported instead of being swallowed — silent failure is
 * what let stale profiles accumulate.
 *
 * The retry budget (6 attempts, 250ms apart) is deliberately unchanged here.
 * Everything added below observes it; nothing alters it.
 */
async function teardown(s: Pick<StoredSession, 'context' | 'browser' | 'page' | 'profileDir'>): Promise<void> {
  const t0 = performance.now();
  const profile = basename(s.profileDir);
  const closeErrors: TeardownRecord['closeErrors'] = [];
  try { await s.page.close({ runBeforeUnload: false }); } catch (e) { closeErrors.push({ phase: 'page', code: errnoCode(e) }); /* already gone */ }
  try { await s.context.close(); } catch (e) { closeErrors.push({ phase: 'context', code: errnoCode(e) }); /* already gone */ }
  try { await s.browser?.close(); } catch (e) { closeErrors.push({ phase: 'browser', code: errnoCode(e) }); /* persistent context owns shutdown */ }
  const closeMs = performance.now() - t0;

  const attempts: TeardownAttemptRecord[] = [];
  let last: unknown;
  for (let i = 0; i < 6; i++) {
    const started = performance.now();
    try {
      await rm(s.profileDir, { recursive: true, force: true });
      attempts.push({ attempt: i, startedAtMs: started - t0, durationMs: performance.now() - started, outcome: 'ok' });
      const rec: TeardownRecord = { profile, closeMs, closeErrors, attempts, result: 'deleted', totalMs: performance.now() - t0 };
      recordTeardown(rec);
      // Only noisy when the first attempt did not already succeed: a retry that
      // eventually worked is the signal that separates "slow handle release"
      // from "gave up", and its absence from earlier captures is itself a fact.
      if (i > 0 || closeErrors.length > 0) {
        console.error('browser profile cleanup retried', {
          profile, result: 'deleted', succeededOnAttempt: i,
          closeMs: Math.round(closeMs), totalMs: Math.round(rec.totalMs),
          codes: attempts.filter(a => a.outcome === 'error').map(a => a.code),
          closeErrors,
        });
      }
      return;
    }
    catch (e) {
      const err = e as NodeJS.ErrnoException;
      attempts.push({
        attempt: i, startedAtMs: started - t0, durationMs: performance.now() - started,
        outcome: 'error', code: errnoCode(e), errno: err?.errno, syscall: err?.syscall,
      });
      last = e;
      await new Promise(r => setTimeout(r, 250));
    }
  }

  // Give-up path only. Everything below runs after the retry budget is already
  // spent, so it cannot change how many attempts ran or how long they waited.
  let residual: string[] | undefined;
  let residualTruncated = false;
  let residualError: string | undefined;
  try {
    // Entry names only — these are Chromium's own fixed profile entries in a
    // server-created disposable directory, never user content or a full path.
    const entries = await readdir(s.profileDir);
    residualTruncated = entries.length > RESIDUAL_ENTRY_LIMIT;
    residual = entries.slice(0, RESIDUAL_ENTRY_LIMIT);
  } catch (e) {
    residualError = errnoCode(e);
  }

  const totalMs = performance.now() - t0;
  const code = errnoCode(last);
  recordTeardown({ profile, closeMs, closeErrors, attempts, result: 'gave-up', totalMs, residual, residualTruncated, residualError });

  // Bounded diagnostic: error codes, timings, and Chromium's own entry names.
  // No raw filesystem body, no absolute path, no exception message.
  console.error('browser profile cleanup failed', { code });
  console.error('browser profile cleanup gave up', {
    profile,
    closeMs: Math.round(closeMs),
    closeErrors,
    gaveUpAfterMs: Math.round(totalMs),
    attempts: attempts.map(a => ({ n: a.attempt, atMs: Math.round(a.startedAtMs), tookMs: Math.round(a.durationMs), code: a.code, errno: a.errno, syscall: a.syscall })),
    residual,
    residualTruncated,
    residualError,
  });
}

// ── Locks ──

function lock(targetId: string, lockOwner: string, w: string): void {
  if (targetLocks.get(targetId)) throw new BrowserToolFailure('SESSION_LOCK_BUSY', `Target ${targetId} locked`, w);
  targetLocks.set(targetId, lockOwner);
}
function unlock(targetId: string, lockOwner: string): void { const owner = targetLocks.get(targetId); if (owner === lockOwner) targetLocks.delete(targetId); }

// ── Lookup ──

function reqSession(sid: string, projectSlug?: string): StoredSession {
  const s = sessions.get(sid);
  if (!s) throw new BrowserToolFailure('SESSION_NOT_FOUND', `Session ${sid} not found`, 'reqSession');
  if (s.cancelled) throw new BrowserToolFailure('SESSION_CANCELLED', `Session ${sid} cancelled`, 'reqSession');
  if (!projectSlug || s.projectSlug !== projectSlug) throw new BrowserToolFailure('SESSION_NOT_FOUND', `Session ${sid} is not available in this project`, 'reqSession');
  return s;
}
function reqTarget(s: StoredSession, tid: string): StoredTarget {
  const t = s.targets.get(tid);
  if (!t) throw new BrowserToolFailure('SESSION_TARGET_NOT_FOUND', `Target ${tid} not found`, 'reqTarget');
  try { if (t.page.isClosed()) { s.targets.delete(tid); throw new BrowserToolFailure('SESSION_TAB_GONE', `Target ${tid} closed`, 'reqTarget'); } }
  catch { s.targets.delete(tid); throw new BrowserToolFailure('SESSION_TAB_GONE', `Target ${tid} gone`, 'reqTarget'); }
  return t;
}
function checkSignal(s?: AbortSignal, w?: string): void {
  if (s?.aborted) throw new BrowserToolFailure('SESSION_CANCELLED', 'Cancelled', w ?? 'checkSignal');
}
function checkApproval(_a?: MutationApproval, _act?: string, _url?: string, w?: string): void {
  // Caller-minted approval is not authority. HTTP mutations are disabled until a
  // server-owned scoped approval exists; engine mutations fail closed the same way.
  throw new BrowserToolFailure('SESSION_APPROVAL_REQUIRED', 'Mutation requires server-owned approval', w ?? 'checkApproval');
}

// ── Connect ──

export async function connectBrowser(opts: BrowserConnectOptions): Promise<{ ok: true; sessionId: string; targets: Array<{ targetId: string; url: string; type: string }> } | { ok: false; error: BrowserToolError }> {
  const legacy = ['host', 'port', 'wsEndpoint', 'controlledMarker'].filter(k => (opts as unknown as Record<string, unknown>)?.[k] !== undefined);
  if (legacy.length) return { ok: false, error: browserError('BROWSER_INVALID_ARGUMENT', `Attach arguments are not accepted: ${legacy.join(', ')}. The server launches and owns the browser.`, 'connectBrowser') };
  if (!opts?.nousRoot || typeof opts.nousRoot !== 'string') return { ok: false, error: browserError('BROWSER_INVALID_ARGUMENT', 'nousRoot required (server-owned)', 'connectBrowser') };
  if (!opts?.projectSlug || typeof opts.projectSlug !== 'string' || !opts.projectSlug.trim()) return { ok: false, error: browserError('BROWSER_INVALID_ARGUMENT', 'projectSlug required (host-owned)', 'connectBrowser') };

  // Check ceiling before any resource allocation
  const slot = reserveSessionSlot();
  if (!slot.ok) return { ok: false, error: browserError('SESSION_CAPACITY_FULL', slot.error.message, 'connectBrowser') };

  let profileDir: string;
  try { profileDir = await mkdtemp(join(tmpdir(), 'nous-cdp-')); }
  catch (e) { releaseSessionSlot(); return { ok: false, error: browserError('BROWSER_CDP_CONNECT_FAILED', `temp profile failed: ${(e as Error).message}`, 'connectBrowser') }; }

  let context: BrowserContext;
  let debugPort: number;
  try {
    debugPort = await reserveLoopbackPort();
    context = await chromium.launchPersistentContext(profileDir, {
      headless: true,
      args: [
        `--remote-debugging-port=${debugPort}`,
        '--remote-debugging-address=127.0.0.1',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-sync',
      ],
      viewport: { width: 1280, height: 720 },
    });
  } catch (e) {
    await rm(profileDir, { recursive: true, force: true }).catch(() => {});
    releaseSessionSlot();
    return { ok: false, error: browserError('BROWSER_CDP_CONNECT_FAILED', `launch failed: ${(e as Error).message}`, 'connectBrowser') };
  }

  const browser = context.browser();
  const pages = context.pages();
  const page = pages[0] ?? await context.newPage().catch(() => undefined);
  if (!page || pages.length > 1) {
    await teardown({ context, browser, page: page ?? pages[0]!, profileDir });
    releaseSessionSlot();
    return { ok: false, error: browserError('BROWSER_CDP_CONNECT_FAILED', `expected exactly one page, found ${pages.length}`, 'connectBrowser') };
  }

  let targetId: string;
  let targetUrl: string;
  try {
    const sole = await awaitSolePageTarget(debugPort);
    const cdp = await context.newCDPSession(page);
    const info = await cdp.send('Target.getTargetInfo');
    const owned = info.targetInfo?.targetId;
    if (!owned || owned !== sole.id) throw new Error(`page target ${owned ?? 'unknown'} does not match sole /json target ${sole.id}`);
    targetId = owned; targetUrl = sole.url || page.url();
  } catch (e) {
    await teardown({ context, browser, page, profileDir });
    releaseSessionSlot();
    return { ok: false, error: browserError('BROWSER_CDP_CONNECT_FAILED', (e as Error).message, 'connectBrowser') };
  }

  const sessionId = `sess-${createHash('sha256').update(`${targetId}-${Date.now()}-${randomUUID()}`).digest('hex').slice(0, 16)}`;
  const nonce = generateNonce();
  try {
    await page.addInitScript(INJECTED_SELECT_UI_SCRIPT);
    await page.evaluate(INJECTED_SELECT_UI_SCRIPT);
    await page.evaluate((n) => { (window as any).__nousNonce = n; (window as any).__nousSetNonce?.(n); }, nonce);
    await page.exposeFunction('__nousSelectCallback', async (p: any) => {
      if (p?.token !== nonce) return;
      try {
        await handleSelection(p, opts.projectSlug, sessionId, targetId);
      } catch (e) {
        // Bounded diagnostic: code + session/target IDs only, no exception message
        const code = (e instanceof BrowserToolFailure) ? e.browserError.code : 'SELECTION_CALLBACK_FAILED';
        console.error('selection callback error', { sessionId, targetId, code });
      }
    });
  } catch (e) {
    await teardown({ context, browser, page, profileDir });
    releaseSessionSlot();
    return { ok: false, error: browserError('BROWSER_CDP_CONNECT_FAILED', `inject failed: ${(e as Error).message}`, 'connectBrowser') };
  }

  const targets = new Map<string, StoredTarget>([[targetId, { targetId, page, url: targetUrl }]]);
  sessions.set(sessionId, { sessionId, projectSlug: opts.projectSlug, context, browser, page, profileDir, targets, connectedAt: new Date(), nonce, cancelled: false });

  // The session's project comes from the host-owned connect options and is the
  // same scope every later action is checked against, so it is the trusted
  // binding for anything this session emits.
  emitNousEvent({ eventType: 'browser:selection:created', source: 'browser-engine', subjectType: 'browser_selection', subjectId: sessionId, sessionId, projectId: opts.projectSlug, payload: { sessionId, targetCount: 1, targets: [{ targetId, url: stripSensitiveQueryParams(targetUrl) }] } }).catch(()=>{});

  // ponytail: one target per session is the deliberate MVP ceiling; add multi-target
  // binding when a PM-approved flow needs more than one owned tab.
  return { ok: true, sessionId, targets: [{ targetId, url: stripSensitiveQueryParams(targetUrl) ?? targetUrl, type: 'page' }] };
}

async function handleSelection(p: { selector: string; textContent?: string; outerHtml?: string; boundingRect?: Record<string,unknown>; pageUrl?: string; pageTitle?: string; viewport?: Record<string,unknown>; instruction?: string }, projectSlug: string, sid: string, tid: string): Promise<void> {
  const session = reqSession(sid, projectSlug); const target = reqTarget(session, tid);
  let textDigest = '', domDigest = '';
  try { const d = await captureEvidentiaryDigest(target.page as any, target.page.url()); textDigest = d.textDigest; domDigest = d.domDigest; } catch {}
  const input: BrowserSelectionInput = { projectSlug, selector: p.selector, textContent: null, outerHtml: null, boundingRect: p.boundingRect ?? null, pageUrl: p.pageUrl ?? null, pageTitle: p.pageTitle ?? null, viewport: p.viewport ?? null, sourceFileCandidates: [], evidencePaths: { text_digest: textDigest, dom_digest: domDigest }, sessionId: sid };
  const r = await insertSelection(input);
  if (!r.ok) throw new BrowserToolFailure(r.error.code, r.error.message, r.error.where, r.error.hint, r.error.details);
  const safePageUrl = stripSensitiveQueryParams(r.selection.pageUrl);
  // `reqSession` above already proved this session belongs to `projectSlug`;
  // binding to anything else here would cross a boundary the lookup enforced.
  emitNousEvent({ eventType: 'browser:selection:created', source: 'browser-engine', subjectType: 'browser_selection', subjectId: r.selection.id, sessionId: sid, projectId: session.projectSlug, payload: { selectionId: r.selection.id, selector: r.selection.selector, summary: buildSummary(r.selection.selector, safePageUrl, r.selection.pageTitle), textDigest, domDigest } }).catch(()=>{});
}

// ── Disconnect / cancel ──

/** Remove session + its locks synchronously so no further action can resolve it. */
function dropSession(sid: string): StoredSession | undefined {
  const s = sessions.get(sid);
  if (!s) return undefined;
  s.cancelled = true;
  sessions.delete(sid);
  for (const tid of s.targets.keys()) {
    if (targetLocks.get(tid) === sid) targetLocks.delete(tid);
  }
  return s;
}

export async function disconnectBrowser(opts: BrowserDisconnectOptions): Promise<{ ok: true } | { ok: false; error: BrowserToolError }> {
  if (!opts?.sessionId || !opts.sessionId.trim() || !opts?.projectSlug || !opts.projectSlug.trim()) {
    return { ok: false, error: browserError('SESSION_INVALID_ARGUMENT', 'sessionId and projectSlug are required for disconnect', 'disconnectBrowser') };
  }
  const existing = sessions.get(opts.sessionId);
  if (!existing || existing.projectSlug !== opts.projectSlug) return { ok: false, error: browserError('SESSION_NOT_FOUND', `Session ${opts.sessionId} not found`, 'disconnectBrowser') };
  const s = dropSession(opts.sessionId);
  if (!s) return { ok: false, error: browserError('SESSION_NOT_FOUND', `Session ${opts.sessionId} not found`, 'disconnectBrowser') };
  await teardown(s);
  releaseSessionSlot();
  return { ok: true };
}

/** Internal: disconnect all sessions. Exported only for host shutdown and test isolation. */
export function disconnectAllBrowsers(): void {
  for (const sid of [...sessions.keys()]) {
    cancelSession(sid);
  }
}

let _draining: Promise<void> | null = null;

/** Graceful shutdown: drain all browser sessions, awaiting all teardowns. Idempotent — concurrent drains share one completion. */
export function drainAllBrowsersForShutdown(): Promise<void> {
  if (_draining) return _draining;
  _shuttingDown = true;
  const teardowns: Promise<void>[] = [];
  for (const sid of [...sessions.keys()]) {
    const s = dropSession(sid);
    if (s) teardowns.push(releaseSessionSlotAfter(teardown(s)));
  }
  sessions.clear();
  targetLocks.clear();
  _reservedSessions = 0;
  _draining = Promise.allSettled(teardowns).then(() => { _draining = null; });
  return _draining;
}

/**
 * Async cancel: state is removed synchronously, then page/context close —
 * closing the context is what interrupts an in-flight action.
 */
export function cancelSession(sid: string): void {
  const s = dropSession(sid);
  if (s) void releaseSessionSlotAfter(teardown(s));
}

/** Abort-driven cancel with a listener removed in finally (a precheck alone cannot interrupt). */
function onAbortCancel(sid: string, signal?: AbortSignal): () => void {
  if (!signal) return () => {};
  const handler = () => cancelSession(sid);
  if (signal.aborted) { handler(); return () => {}; }
  signal.addEventListener('abort', handler, { once: true });
  return () => signal.removeEventListener('abort', handler);
}

// ── Actions ──

export async function navigateBrowser(url: string, opts?: { sessionId?: string; targetId?: string; projectSlug?: string; approval?: MutationApproval; signal?: AbortSignal }): Promise<{ ok: true; url: string; title: string } | { ok: false; error: BrowserToolError }> {
  if (!url) return { ok: false, error: browserError('BROWSER_INVALID_ARGUMENT', 'url required', 'navigateBrowser') };
  if (!isUrlAllowed(url)) return { ok: false, error: browserError('BROWSER_URL_BLOCKED', 'URL blocked', 'navigateBrowser') };
  if (!opts?.sessionId) return { ok: false, error: browserError('SESSION_INVALID_ARGUMENT', 'sessionId required', 'navigateBrowser') };
  if (!opts?.targetId) return { ok: false, error: browserError('SESSION_INVALID_ARGUMENT', 'targetId required', 'navigateBrowser') };
  try { checkSignal(opts.signal, 'navigateBrowser'); } catch (e) { if (e instanceof BrowserToolFailure) return { ok: false, error: e.browserError }; throw e; }
  try { checkApproval(opts.approval, 'navigate', url, 'navigateBrowser'); } catch (e) { if (e instanceof BrowserToolFailure) return { ok: false, error: e.browserError }; throw e; }
  let sess: StoredSession; let tgt: StoredTarget;
  try { sess = reqSession(opts.sessionId!, opts.projectSlug); tgt = reqTarget(sess, opts.targetId!); } catch (e) { if (e instanceof BrowserToolFailure) return { ok: false, error: e.browserError }; throw e; }
  const off = onAbortCancel(opts.sessionId, opts.signal);
  try {
    lock(opts.targetId, opts.sessionId, 'navigateBrowser');
    await tgt.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 });
    const actualUrl = tgt.page.url();
    return { ok: true, url: stripSensitiveQueryParams(actualUrl) ?? actualUrl, title: await tgt.page.title() };
  } catch (e) { if (e instanceof BrowserToolFailure) return { ok: false, error: e.browserError }; if (opts.signal?.aborted) return { ok: false, error: browserError('SESSION_CANCELLED', 'Cancelled', 'navigateBrowser') }; return { ok: false, error: browserError('BROWSER_ACTION_FAILED', (e as Error).message, 'navigateBrowser') }; }
  finally { off(); unlock(opts.targetId, opts.sessionId); }
}

export async function clickElement(selector: string, opts?: { sessionId?: string; targetId?: string; projectSlug?: string; approval?: MutationApproval; signal?: AbortSignal }): Promise<{ ok: true; selector: string } | { ok: false; error: BrowserToolError }> {
  if (!selector) return { ok: false, error: browserError('BROWSER_INVALID_ARGUMENT', 'selector required', 'clickElement') };
  if (!opts?.sessionId) return { ok: false, error: browserError('SESSION_INVALID_ARGUMENT', 'sessionId required', 'clickElement') };
  if (!opts?.targetId) return { ok: false, error: browserError('SESSION_INVALID_ARGUMENT', 'targetId required', 'clickElement') };
  try { checkSignal(opts.signal, 'clickElement'); } catch (e) { if (e instanceof BrowserToolFailure) return { ok: false, error: e.browserError }; throw e; }
  try { checkApproval(opts.approval, 'click', undefined, 'clickElement'); } catch (e) { if (e instanceof BrowserToolFailure) return { ok: false, error: e.browserError }; throw e; }
  let sess: StoredSession; let tgt: StoredTarget;
  try { sess = reqSession(opts.sessionId!, opts.projectSlug); tgt = reqTarget(sess, opts.targetId!); } catch (e) { if (e instanceof BrowserToolFailure) return { ok: false, error: e.browserError }; throw e; }
  const off = onAbortCancel(opts.sessionId!, opts.signal);
  try { lock(opts.targetId!, opts.sessionId!, 'clickElement'); await tgt.page.locator(selector).click({ timeout: 5000 }); return { ok: true, selector }; }
  catch (e) { if (e instanceof BrowserToolFailure) return { ok: false, error: e.browserError }; if (opts.signal?.aborted) return { ok: false, error: browserError('SESSION_CANCELLED', 'Cancelled', 'clickElement') }; return { ok: false, error: browserError('BROWSER_ACTION_FAILED', (e as Error).message, 'clickElement') }; }
  finally { off(); unlock(opts.targetId!, opts.sessionId!); }
}

export async function typeIntoElement(selector: string, text: string, opts?: { sessionId?: string; targetId?: string; projectSlug?: string; approval?: MutationApproval; signal?: AbortSignal }): Promise<{ ok: true; selector: string } | { ok: false; error: BrowserToolError }> {
  if (!selector) return { ok: false, error: browserError('BROWSER_INVALID_ARGUMENT', 'selector required', 'typeIntoElement') };
  if (!opts?.sessionId) return { ok: false, error: browserError('SESSION_INVALID_ARGUMENT', 'sessionId required', 'typeIntoElement') };
  if (!opts?.targetId) return { ok: false, error: browserError('SESSION_INVALID_ARGUMENT', 'targetId required', 'typeIntoElement') };
  try { checkSignal(opts.signal, 'typeIntoElement'); } catch (e) { if (e instanceof BrowserToolFailure) return { ok: false, error: e.browserError }; throw e; }
  try { checkApproval(opts.approval, 'fill', undefined, 'typeIntoElement'); } catch (e) { if (e instanceof BrowserToolFailure) return { ok: false, error: e.browserError }; throw e; }
  let sess: StoredSession; let tgt: StoredTarget;
  try { sess = reqSession(opts.sessionId!, opts.projectSlug); tgt = reqTarget(sess, opts.targetId!); } catch (e) { if (e instanceof BrowserToolFailure) return { ok: false, error: e.browserError }; throw e; }
  const off = onAbortCancel(opts.sessionId!, opts.signal);
  try { lock(opts.targetId!, opts.sessionId!, 'typeIntoElement'); await tgt.page.locator(selector).fill(text, { timeout: 5000 }); return { ok: true, selector }; }
  catch (e) { if (e instanceof BrowserToolFailure) return { ok: false, error: e.browserError }; if (opts.signal?.aborted) return { ok: false, error: browserError('SESSION_CANCELLED', 'Cancelled', 'typeIntoElement') }; return { ok: false, error: browserError('BROWSER_ACTION_FAILED', (e as Error).message, 'typeIntoElement') }; }
  finally { off(); unlock(opts.targetId!, opts.sessionId!); }
}

export async function readPageContent(opts?: { sessionId?: string; targetId?: string; projectSlug?: string; signal?: AbortSignal }): Promise<{ ok: true; textDigest: string; url: string; title: string } | { ok: false; error: BrowserToolError }> {
  if (!opts?.sessionId) return { ok: false, error: browserError('SESSION_INVALID_ARGUMENT', 'sessionId required', 'readPageContent') };
  if (!opts?.targetId) return { ok: false, error: browserError('SESSION_INVALID_ARGUMENT', 'targetId required', 'readPageContent') };
  try { checkSignal(opts.signal, 'readPageContent'); } catch (e) { if (e instanceof BrowserToolFailure) return { ok: false, error: e.browserError }; throw e; }
  let sess: StoredSession; let tgt: StoredTarget;
  try { sess = reqSession(opts.sessionId, opts.projectSlug); tgt = reqTarget(sess, opts.targetId); }
  catch (e) { if (e instanceof BrowserToolFailure) return { ok: false, error: e.browserError }; throw e; }
  const off = onAbortCancel(opts.sessionId, opts.signal);
  try {
    const text = await tgt.page.evaluate(() => document.body?.innerText?.slice(0, 10000) ?? '');
    const textDigest = createHash('sha256').update(text, 'utf8').digest('hex');
    const pageUrl = tgt.page.url();
    return { ok: true, textDigest, url: stripSensitiveQueryParams(pageUrl) ?? pageUrl, title: await tgt.page.title() };
  }
  catch (e) { if (opts.signal?.aborted) return { ok: false, error: browserError('SESSION_CANCELLED', 'Cancelled', 'readPageContent') }; return { ok: false, error: browserError('BROWSER_ACTION_FAILED', (e as Error).message, 'readPageContent') }; }
  finally { off(); }
}

export function browserStatus(projectSlug: string): { ok: true; sessions: Array<{ sessionId: string; connected: boolean; connectedAt: string|null; targets: Array<{ targetId: string; url: string|null }> }> } {
  const out: Array<{ sessionId: string; connected: boolean; connectedAt: string|null; targets: Array<{ targetId: string; url: string|null }> }> = [];
  if (!projectSlug?.trim()) return { ok: true, sessions: out };
  for (const [id, s] of sessions) {
    if (s.cancelled) continue;
    try {
      if (s.browser && !s.browser.isConnected()) { cancelSession(id); continue; }
      if (s.page.isClosed()) { cancelSession(id); continue; }
    }
    catch { cancelSession(id); continue; }
    if (s.projectSlug !== projectSlug) continue;
    out.push({ sessionId: id, connected: true, connectedAt: s.connectedAt.toISOString(), targets: [...s.targets.entries()].map(([tid,t])=>{ try{ return { targetId: tid, url: stripSensitiveQueryParams(t.page.url()) }; } catch { return { targetId: tid, url: null }; } }) });
  }
  return { ok: true, sessions: out };
}

export function getSessionTargets(sid: string, projectSlug?: string): Array<{ targetId: string; url: string }>|null {
  const s = sessions.get(sid); if (!s||s.cancelled || !projectSlug || s.projectSlug !== projectSlug) return null;
  return [...s.targets.entries()].map(([tid,t])=>{ try{ return { targetId: tid, url: stripSensitiveQueryParams(t.page.url()) ?? '' }; } catch { return { targetId: tid, url: '' }; } });
}

// Test isolation
export function resetEngineSessions(): void {
  for (const id of [...sessions.keys()]) cancelSession(id);
  targetLocks.clear();
}
