import { redactSecrets } from '../security/redaction.js';
import { HERMES_EVENT_PAYLOAD_MAX_BYTES } from './types.js';

const SECRET_KEY_RE = /(?:api[_-]?key|secret|password|passwd|passphrase|token|bearer|authorization|private[_-]?key|client[_-]?secret|access[_-]?key|aws[_-]?secret|db[_-]?pass|connection[_-]?string)/i;
const REDACT_MAX_DEPTH = 100;

type WorkItem = {
  source: Record<string, unknown> | unknown[];
  target: Record<string, unknown> | unknown[];
  depth: number;
};

function assign(target: Record<string, unknown> | unknown[], key: string | number, value: unknown): void {
  if (Array.isArray(target)) target[key as number] = value;
  else target[key as string] = value;
}

export function redactPayload<TPayload extends Record<string, unknown>>(payload: TPayload): TPayload {
  const output: Record<string, unknown> = {};
  const seen = new WeakMap<object, Record<string, unknown> | unknown[]>([[payload, output]]);
  const stack: WorkItem[] = [{ source: payload, target: output, depth: 0 }];

  while (stack.length) {
    const current = stack.pop()!;
    if (current.depth > REDACT_MAX_DEPTH) throw new Error('payload_too_deep');
    const entries: Array<[string | number, unknown]> = Array.isArray(current.source)
      ? current.source.map((value, index) => [index, value])
      : Object.entries(current.source);
    for (const [key, value] of entries) {
      if (typeof key === 'string' && SECRET_KEY_RE.test(key)) {
        assign(current.target, key, '[REDACTED]');
      } else if (typeof value === 'string') {
        assign(current.target, key, redactSecrets(value).redacted);
      } else if (value && typeof value === 'object') {
        const existing = seen.get(value as object);
        if (existing) {
          assign(current.target, key, existing);
          continue;
        }
        const nested: Record<string, unknown> | unknown[] = Array.isArray(value) ? [] : {};
        seen.set(value as object, nested);
        assign(current.target, key, nested);
        stack.push({ source: value as Record<string, unknown> | unknown[], target: nested, depth: current.depth + 1 });
      } else {
        assign(current.target, key, value);
      }
    }
  }
  return output as TPayload;
}

export function enforcePayloadCap<TPayload extends Record<string, unknown>>(
  payload: TPayload,
  maxBytes: number = HERMES_EVENT_PAYLOAD_MAX_BYTES,
): { ok: true; payload: TPayload } | { ok: false; error: string; bytes: number } {
  let serialized: string;
  try {
    serialized = JSON.stringify(payload);
  } catch {
    return { ok: false, error: 'payload_not_serializable', bytes: -1 };
  }
  const bytes = Buffer.byteLength(serialized, 'utf8');
  if (bytes <= maxBytes) return { ok: true, payload };
  return { ok: false, error: `payload exceeds cap: ${bytes} > ${maxBytes} bytes`, bytes };
}
