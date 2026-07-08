import { redactSecrets } from '../security/redaction.js';
import { HERMES_EVENT_PAYLOAD_MAX_BYTES } from './types.js';

const SECRET_KEY_RE = /(?:api[_-]?key|secret|password|passwd|passphrase|token|bearer|authorization|private[_-]?key|client[_-]?secret|access[_-]?key|aws[_-]?secret|db[_-]?pass|connection[_-]?string)/i;

function redactValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return redactSecrets(value).redacted;
  }
  if (Array.isArray(value)) {
    return value.map(redactValue);
  }
  if (value && typeof value === 'object') {
    return redactObject(value as Record<string, unknown>);
  }
  return value;
}

function redactObject<TPayload extends Record<string, unknown>>(payload: TPayload): TPayload {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (SECRET_KEY_RE.test(key)) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = redactValue(value);
    }
  }
  return out as TPayload;
}

export function redactPayload<TPayload extends Record<string, unknown>>(payload: TPayload): TPayload {
  return redactObject(payload);
}

export function enforcePayloadCap<TPayload extends Record<string, unknown>>(
  payload: TPayload,
  maxBytes: number = HERMES_EVENT_PAYLOAD_MAX_BYTES,
): { ok: true; payload: TPayload } | { ok: false; error: string; bytes: number } {
  const bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
  if (bytes <= maxBytes) return { ok: true, payload };
  return { ok: false, error: `payload exceeds cap: ${bytes} > ${maxBytes} bytes`, bytes };
}
