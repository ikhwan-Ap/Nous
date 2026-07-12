import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { generateNonce, INJECTED_SELECT_UI_SCRIPT } from './inject.js';
import { captureEvidence, buildSummary } from './evidence.js';
import { attachSelectionToTask, insertSelection, updateSelectionEvidence, writeEvidenceFile } from './store.js';
import { emitHermesEvent } from '../events/emit.js';
import { createTask } from '../browser-tasks/store.js';
import { browserError, BrowserToolFailure } from './errors.js';
import { isUrlAllowed } from './url-policy.js';
import type { BrowserConnectOptions, BrowserEvidencePaths, BrowserSelection, BrowserSelectionInput, BrowserToolError } from './types.js';

interface ActiveSession {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  nonce: string;
  connectedAt: Date;
}

let activeSession: ActiveSession | null = null;
let browserWriteLocked = false;

async function withBrowserWriteLock<T>(where: string, fn: () => Promise<T>): Promise<T> {
  if (browserWriteLocked) throw new BrowserToolFailure('BROWSER_ACTION_FAILED', 'Browser write lock is busy', where, 'Retry after the current browser action completes.');
  browserWriteLocked = true;
  try {
    return await fn();
  } finally {
    browserWriteLocked = false;
  }
}

export function getActiveSession(): ActiveSession | null {
  return activeSession;
}

export async function connectBrowser(opts: BrowserConnectOptions): Promise<{ ok: true; session: { connectedAt: string } } | { ok: false; error: BrowserToolError }> {
  if (activeSession) {
    return { ok: false, error: browserError('BROWSER_CDP_CONNECT_FAILED', 'Browser already connected. Call browser_disconnect first.', 'connectBrowser') };
  }

  const port = opts.port ?? 9222;
  const wsEndpoint = opts.wsEndpoint ?? `http://${opts.host ?? '127.0.0.1'}:${port}`;

  let browser: Browser;
  try {
    browser = await chromium.connectOverCDP(wsEndpoint);
  } catch (err) {
    return { ok: false, error: browserError('BROWSER_CDP_CONNECT_FAILED', err instanceof Error ? err.message : String(err), 'connectBrowser', 'Start Chrome with --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1') };
  }

  let context: BrowserContext;
  let page: Page;
  try {
    context = browser.contexts()[0] ?? await browser.newContext();
    page = context.pages()[0] ?? await context.newPage();
  } catch (err) {
    await browser.close().catch((closeErr) => {
      console.error('browser close after context failure failed', closeErr instanceof Error ? closeErr.message : String(closeErr));
    });
    return { ok: false, error: browserError('BROWSER_CDP_CONNECT_FAILED', err instanceof Error ? err.message : String(err), 'connectBrowser') };
  }

  const nonce = generateNonce();

  try {
    await page.addInitScript(INJECTED_SELECT_UI_SCRIPT);
    await page.evaluate(INJECTED_SELECT_UI_SCRIPT);
    await page.evaluate((n) => { (window as any).__hermesNonce = n; (window as any).__hermesSetNonce?.(n); }, nonce);
    try {
      await page.exposeFunction('__hermesSelectCallback', async (payload: any) => {
        if (payload?.token !== nonce) return;
        await handleSelectionCallback(payload, opts.hermesRoot, opts.projectSlug ?? 'hermes');
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!/already|exists|registered|exposed/i.test(message)) throw err;
      console.error('browser exposeFunction already registered; nonce rebound');
    }
  } catch (err) {
    await browser.close().catch((closeErr) => {
      console.error('browser close after inject failure failed', closeErr instanceof Error ? closeErr.message : String(closeErr));
    });
    return { ok: false, error: browserError('BROWSER_INJECT_FAILED', err instanceof Error ? err.message : String(err), 'connectBrowser') };
  }

  activeSession = { browser, context, page, nonce, connectedAt: new Date() };

  // Listen for new pages in the context and inject select UI
  context.on('page', async (newPage) => {
    try {
      await newPage.addInitScript(INJECTED_SELECT_UI_SCRIPT);
      await newPage.evaluate(INJECTED_SELECT_UI_SCRIPT);
      await newPage.evaluate((n) => { (window as any).__hermesNonce = n; (window as any).__hermesSetNonce?.(n); }, nonce);
      try {
        await newPage.exposeFunction('__hermesSelectCallback', async (payload: any) => {
          if (payload?.token !== nonce) return;
          await handleSelectionCallback(payload, opts.hermesRoot, opts.projectSlug ?? 'hermes');
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!/already|exists|registered|exposed/i.test(message)) console.error('new page exposeFunction failed', message);
      }
    } catch (err) {
      console.error('inject on new page failed', err instanceof Error ? err.message : String(err));
    }
  });

  return { ok: true, session: { connectedAt: activeSession.connectedAt.toISOString() } };
}

async function handleSelectionCallback(
  payload: {
    selector: string;
    textContent?: string;
    outerHtml?: string;
    boundingRect?: Record<string, unknown>;
    pageUrl?: string;
    pageTitle?: string;
    viewport?: Record<string, unknown>;
    instruction?: string;
  },
  hermesRoot: string,
  projectSlug: string,
): Promise<void> {
  if (!activeSession) throw new BrowserToolFailure('BROWSER_NOT_CONNECTED', 'No active browser session', 'handleSelectionCallback');

  const input: BrowserSelectionInput = {
    selector: payload.selector,
    textContent: payload.textContent ?? null,
    outerHtml: payload.outerHtml ?? null,
    boundingRect: payload.boundingRect ?? null,
    pageUrl: payload.pageUrl ?? null,
    pageTitle: payload.pageTitle ?? null,
    viewport: payload.viewport ?? null,
    sourceFileCandidates: [],
    evidencePaths: {},
  };

  const result = await insertSelection(input);
  if (!result.ok) throw new BrowserToolFailure(result.error.code, result.error.message, result.error.where, result.error.hint, result.error.details);

  let selection = result.selection;
  const { evidencePaths } = await captureEvidence(activeSession.page, hermesRoot, projectSlug, selection.id, input.selector);
  const updated = await updateSelectionEvidence(selection.id, evidencePaths);
  if (updated.ok) selection = updated.selection;

  await emitHermesEvent({
    eventType: 'browser:selection:created',
    source: 'browser-engine',
    subjectType: 'browser_selection',
    subjectId: selection.id,
    payload: {
      selectionId: selection.id,
      selector: selection.selector,
      summary: buildSummary(selection.selector, selection.pageUrl, selection.pageTitle),
      evidencePaths: selection.evidencePaths,
    },
  }).catch((err) => {
    console.error('browser selection event emit failed', err instanceof Error ? err.message : String(err));
  });

  const instruction = (payload.instruction || '').trim();
  if (instruction) {
    const taskResult = await createTask({
      selectionId: selection.id,
      instruction,
      createdBy: 'browser-bubble',
      priority: 'normal',
    });
    if (taskResult.ok) {
      await attachSelectionToTask(selection.id, taskResult.task.id).catch((err) => {
        console.error('attach selection to task failed', err instanceof Error ? err.message : String(err));
      });
    }
  }
}

export async function disconnectBrowser(): Promise<{ ok: true } | { ok: false; error: BrowserToolError }> {
  if (!activeSession) return { ok: false, error: browserError('BROWSER_NOT_CONNECTED', 'No active browser session', 'disconnectBrowser') };
  try {
    await activeSession.browser.close().catch((closeErr) => {
      console.error('browser disconnect close failed', closeErr instanceof Error ? closeErr.message : String(closeErr));
    });
  } finally {
    activeSession = null;
  }
  return { ok: true };
}

export async function takeScreenshot(opts: { hermesRoot: string; projectSlug: string; selector?: string }): Promise<{ ok: true; path: string } | { ok: false; error: BrowserToolError }> {
  if (!activeSession) return { ok: false, error: browserError('BROWSER_NOT_CONNECTED', 'No active browser session', 'takeScreenshot') };
  try {
    const id = `screenshot-${Date.now()}`;
    const buf = opts.selector
      ? await activeSession.page.locator(opts.selector).screenshot({ type: 'png' })
      : await activeSession.page.screenshot({ type: 'png' });
    const path = writeEvidenceFile(opts.hermesRoot, opts.projectSlug ?? 'hermes', id, 'screenshot.png', buf);
    return { ok: true, path };
  } catch (err) {
    return { ok: false, error: browserError('BROWSER_ACTION_FAILED', err instanceof Error ? err.message : String(err), 'takeScreenshot') };
  }
}

export async function navigateBrowser(url: string): Promise<{ ok: true; url: string; title: string } | { ok: false; error: BrowserToolError }> {
  if (!isUrlAllowed(url)) return { ok: false, error: browserError('BROWSER_URL_BLOCKED', 'Only localhost browser navigation is allowed by default', 'navigateBrowser') };
  if (!activeSession) return { ok: false, error: browserError('BROWSER_NOT_CONNECTED', 'No active browser session', 'navigateBrowser') };
  try {
    return await withBrowserWriteLock('navigateBrowser', async () => {
      await activeSession!.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15_000 });
      const title = await activeSession!.page.title();
      return { ok: true, url, title };
    });
  } catch (err) {
    return { ok: false, error: browserError('BROWSER_ACTION_FAILED', err instanceof Error ? err.message : String(err), 'navigateBrowser') };
  }
}

export async function clickElement(selector: string): Promise<{ ok: true; selector: string } | { ok: false; error: BrowserToolError }> {
  if (!activeSession) return { ok: false, error: browserError('BROWSER_NOT_CONNECTED', 'No active browser session', 'clickElement') };
  try {
    return await withBrowserWriteLock('clickElement', async () => {
      await activeSession!.page.locator(selector).click({ timeout: 5_000 });
      return { ok: true, selector };
    });
  } catch (err) {
    return { ok: false, error: browserError('BROWSER_ACTION_FAILED', err instanceof Error ? err.message : String(err), 'clickElement') };
  }
}

export async function typeIntoElement(selector: string, text: string): Promise<{ ok: true; selector: string } | { ok: false; error: BrowserToolError }> {
  if (!activeSession) return { ok: false, error: browserError('BROWSER_NOT_CONNECTED', 'No active browser session', 'typeIntoElement') };
  try {
    return await withBrowserWriteLock('typeIntoElement', async () => {
      await activeSession!.page.locator(selector).fill(text, { timeout: 5_000 });
      return { ok: true, selector };
    });
  } catch (err) {
    return { ok: false, error: browserError('BROWSER_ACTION_FAILED', err instanceof Error ? err.message : String(err), 'typeIntoElement') };
  }
}

export async function readPageContent(): Promise<{ ok: true; text: string; url: string; title: string } | { ok: false; error: BrowserToolError }> {
  if (!activeSession) return { ok: false, error: browserError('BROWSER_NOT_CONNECTED', 'No active browser session', 'readPageContent') };
  try {
    const text = await activeSession.page.evaluate(() => document.body?.innerText?.slice(0, 10000) ?? '');
    const url = activeSession.page.url();
    const title = await activeSession.page.title();
    return { ok: true, text, url, title };
  } catch (err) {
    return { ok: false, error: browserError('BROWSER_ACTION_FAILED', err instanceof Error ? err.message : String(err), 'readPageContent') };
  }
}

export function browserStatus(): { ok: true; connected: boolean; connectedAt: string | null; url: string | null } {
  if (!activeSession) return { ok: true, connected: false, connectedAt: null, url: null };
  try {
    const url = activeSession.page.url();
    if (!activeSession.browser.isConnected()) {
      activeSession = null;
      return { ok: true, connected: false, connectedAt: null, url: null };
    }
    return { ok: true, connected: true, connectedAt: activeSession.connectedAt.toISOString(), url };
  } catch {
    activeSession = null;
    return { ok: true, connected: false, connectedAt: null, url: null };
  }
}
