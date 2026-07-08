import type { BrowserToolError, BrowserToolErrorCode, BrowserToolResult } from './types.js';

export class BrowserToolFailure extends Error {
  readonly browserError: BrowserToolError;

  constructor(code: BrowserToolErrorCode, message: string, where: string, hint?: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'BrowserToolFailure';
    this.browserError = { code, message, where, hint, details };
  }
}

export function browserError(code: BrowserToolErrorCode, message: string, where: string, hint?: string, details?: Record<string, unknown>): BrowserToolError {
  return { code, message, where, hint, details };
}

export function toBrowserError(err: unknown, where: string): BrowserToolError {
  if (err instanceof BrowserToolFailure) return err.browserError;
  const message = err instanceof Error ? err.message : String(err);
  return browserError('BROWSER_ACTION_FAILED', message || 'Browser action failed', where);
}

export async function safeBrowserCall<T>(where: string, fn: () => Promise<T> | T): Promise<BrowserToolResult<{ data: T }>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    return { ok: false, error: toBrowserError(err, where) };
  }
}
