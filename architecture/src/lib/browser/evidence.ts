import { createHash } from 'node:crypto';
import { browserError } from './errors.js';

/** Digest-only evidence capture — no raw data persisted by default. */
export interface EvidentiaryDigest {
  textDigest: string;
  domDigest: string;
  textLength: number;
  domLength: number;
  nodeCount: number;
  /** Opaque relative evidence pointer (only set with explicit approval). */
  evidencePointer?: string;
  /** Only set with explicit evidence:write approval. */
  screenshotDigest?: string;
}

/**
 * Capture evidentiary digest — hashes raw content in memory, emits counts/digests only.
 * No raw page text, DOM, a11y, or screenshot is written to disk by default.
 *
 * ponytail: screenshot only captured as digest; full screenshot write requires
 * separate explicit evidence:write approval call. Upgrade when evidence retention policy is finalized.
 */
export async function captureEvidentiaryDigest(
  page: { evaluate: (fn: Function) => Promise<string>; screenshot: () => Promise<Buffer>; context: () => { newCDPSession: (page: unknown) => Promise<{ send: (method: string) => Promise<{ nodes?: unknown[] }> }> }; url: () => string },
  pageUrl: string,
): Promise<EvidentiaryDigest> {
  let text = '';
  let dom = '';
  let nodeCount = 0;

  try {
    text = await page.evaluate(() => {
      try { return (document.body as HTMLElement)?.innerText?.slice(0, 5000) ?? ''; } catch { return ''; }
    });
  } catch { /* non-blocking */ }

  try {
    dom = await page.evaluate(() => {
      try { return document.documentElement.outerHTML.slice(0, 12000); } catch { return ''; }
    });
  } catch { /* non-blocking */ }

  try {
    const cdp = await page.context().newCDPSession(page);
    const a11y = await cdp.send('Accessibility.getFullAXTree');
    nodeCount = Array.isArray(a11y?.nodes) ? a11y.nodes.length : 0;
  } catch { /* non-blocking */ }

  const textDigest = createHash('sha256').update(text, 'utf8').digest('hex');
  const domDigest = createHash('sha256').update(dom, 'utf8').digest('hex');

  return {
    textDigest,
    domDigest,
    textLength: text.length,
    domLength: dom.length,
    nodeCount,
  };
}

export function buildSummary(selector: string, pageUrl: string | null, pageTitle: string | null): string {
  const urlPart = pageUrl ? ` at ${pageUrl}` : '';
  const titlePart = pageTitle ? ` on "${pageTitle}"` : '';
  return `Element "${selector}"${urlPart}${titlePart}`;
}
