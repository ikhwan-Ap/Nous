/**
 * HTTP error class and error response helpers.
 * Extracted from hermes-v2-server.ts (Batch R1).
 */

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/**
 * Extract status and message from an unknown error.
 */
export function errorStatus(err: unknown): { status: number; message: string } {
  if (err instanceof HttpError) return { status: err.status, message: err.message };
  const message = err instanceof Error ? err.message : String(err);
  return { status: 500, message };
}