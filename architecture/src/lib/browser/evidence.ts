import { writeEvidenceFile } from './store.js';
import { browserError } from './errors.js';
import type { BrowserEvidencePaths } from './types.js';
import type { Page } from 'playwright-core';

export interface EvidenceCaptureResult {
  evidencePaths: BrowserEvidencePaths;
  pageText: string;
}

export async function captureEvidence(
  page: Page,
  hermesRoot: string,
  projectSlug: string,
  selectionId: string,
  selector?: string,
): Promise<EvidenceCaptureResult> {
  const evidencePaths: BrowserEvidencePaths = {};
  const errors: string[] = [];
  const pageText: string[] = [];

  try {
    const buf = await page.screenshot({ type: 'png' });
    evidencePaths.page_screenshot = writeEvidenceFile(hermesRoot, projectSlug, selectionId, 'page.png', buf);
  } catch (err) {
    errors.push(`page_screenshot: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const buf = selector
      ? await page.locator(selector).screenshot({ type: 'png' })
      : await page.screenshot({ type: 'png' });
    evidencePaths.element_screenshot = writeEvidenceFile(hermesRoot, projectSlug, selectionId, 'element.png', buf);
  } catch (err) {
    errors.push(`element_screenshot: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const cdp = await page.context().newCDPSession(page);
    const a11y = await cdp.send('Accessibility.getFullAXTree');
    const allNodes = Array.isArray(a11y?.nodes) ? a11y.nodes : [];
    const trimmed = allNodes.slice(0, 250);
    evidencePaths.a11y_tree = writeEvidenceFile(hermesRoot, projectSlug, selectionId, 'a11y.json', JSON.stringify({ node_count: allNodes.length, trimmed: true, nodes: trimmed }, null, 2));
  } catch (err) {
    errors.push(`a11y_tree: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const text = await page.evaluate(() => document.body?.innerText?.slice(0, 5000) ?? '');
    pageText.push(text);
    evidencePaths.page_text = writeEvidenceFile(hermesRoot, projectSlug, selectionId, 'page-text.txt', text);
  } catch (err) {
    errors.push(`page_text: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const dom = await page.evaluate(() => document.documentElement.outerHTML.slice(0, 12000));
    evidencePaths.dom_snapshot = writeEvidenceFile(hermesRoot, projectSlug, selectionId, 'dom-snapshot.html', dom);
  } catch (err) {
    errors.push(`dom_snapshot: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (errors.length) evidencePaths.errors = errors;

  return { evidencePaths, pageText: pageText.join('\n') };
}

export function buildSummary(selector: string, pageUrl: string | null, pageTitle: string | null): string {
  const urlPart = pageUrl ? ` at ${pageUrl}` : '';
  const titlePart = pageTitle ? ` on "${pageTitle}"` : '';
  return `Element "${selector}"${urlPart}${titlePart}`;
}
