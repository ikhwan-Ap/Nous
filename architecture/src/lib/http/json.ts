/**
 * JSON body reader for HTTP requests.
 * Extracted from nous-v2-server.ts (Batch R1).
 */
import type { IncomingMessage } from 'http';
import { HttpError } from './errors.js';

/**
 * Read and parse a JSON request body.
 * Throws HttpError(415) for non-JSON content-type,
 * HttpError(413) for oversized bodies,
 * HttpError(400) for invalid JSON.
 */
export async function readJson(req: IncomingMessage, maxBodyBytes: number): Promise<unknown> {
  const contentType = (req.headers['content-type'] || '').toString().toLowerCase();
  const mediaType = contentType.split(';', 1)[0]?.trim();
  if (contentType && mediaType !== 'application/json') {
    throw new HttpError(415, 'unsupported content type, expected application/json');
  }
  const declared = Number(req.headers['content-length'] || '0');
  if (declared > maxBodyBytes) throw new HttpError(413, 'request body too large');
  return await new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let received = 0;
    let aborted = false;
    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      received += chunk.length;
      if (received > maxBodyBytes) {
        aborted = true;
        reject(new HttpError(413, 'request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted) return;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (raw && mediaType !== 'application/json') {
          reject(new HttpError(415, 'unsupported content type, expected application/json'));
          return;
        }
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        const message = err instanceof Error ? err.message : 'invalid json';
        reject(new HttpError(400, `invalid json: ${message}`));
      }
    });
    req.on('error', (err) => {
      if (!aborted) reject(new HttpError(400, err.message));
    });
  });
}