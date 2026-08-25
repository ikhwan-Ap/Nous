import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';
import { useAuthStore, type WorkspaceBootstrapStatus } from '@/stores/authStore';

import { isSameOriginApi } from '@/lib/api';
import { config } from '@/config';

/**
 * Hard bound on an accepted SSE frame. The server caps a redacted payload at
 * NOUS_EVENT_PAYLOAD_MAX_BYTES (10 KiB) and wraps it in a small envelope, so a
 * frame far above this is not something the writer in
 * `architecture/src/routes/events-routes.ts` can legitimately produce. Checked
 * before JSON.parse so a hostile frame is never materialised.
 */
const MAX_FRAME_CHARS = 64 * 1024;

/** Bound on any single field rendered into a toast. */
const MAX_TEXT_CHARS = 200;

/** The exact sentinel the server substitutes when the payload exceeds its cap. */
const PAYLOAD_CAP_SENTINEL = 'payload_exceeds_cap';

/**
 * A plain, non-array object. `z.record` would also admit arrays, which are not
 * a shape the server payload contract can emit.
 */
const plainObjectSchema = z.custom<Record<string, unknown>>(
  (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
);

/**
 * Boundary schema for one SSE frame, mirroring the server writer `formatSseEvent`
 * in `architecture/src/routes/events-routes.ts`.
 *
 * Constructed once at module scope: never inside a component, effect, or handler,
 * so no schema is rebuilt per event or per render.
 *
 * Unknown keys are stripped rather than rejected. The frame is a live transport
 * contract, so an additive server field must not silently kill the notification
 * lane on deploy — but stripping means unvalidated data can never reach render.
 */
const eventFrameSchema = z.object({
  eventType: z.string().min(1).max(MAX_TEXT_CHARS),
  source: z.string().max(MAX_TEXT_CHARS).optional(),
  subjectType: z.string().max(MAX_TEXT_CHARS).nullish(),
  subjectId: z.string().max(MAX_TEXT_CHARS).nullish(),
  payload: plainObjectSchema.nullish(),
  createdAt: z.string().max(MAX_TEXT_CHARS).optional(),
});

type NousEvent = z.infer<typeof eventFrameSchema>;

export type EventFrameDecision =
  | { status: 'notify'; level: 'error' | 'success'; title: string; description: string }
  | { status: 'ignored' }
  | { status: 'malformed' };

function text(value: unknown, fallback: string): string {
  const candidate = typeof value === 'string' && value.trim() ? value : fallback;
  return candidate.length > MAX_TEXT_CHARS ? candidate.slice(0, MAX_TEXT_CHARS) : candidate;
}

function titleFor(eventType: string): string | null {
  if (eventType === 'executor:failed') return 'Executor failed';
  if (eventType === 'executor:complete') return 'Executor finished';
  return null;
}

/**
 * True only for the server's cap sentinel: a payload whose sole key is `error`
 * set to the sentinel value. A real payload that merely happens to carry an
 * `error` field alongside its own data is not a capped frame.
 */
function isCappedPayload(payload: Record<string, unknown> | null | undefined): boolean {
  if (!payload) return false;
  const keys = Object.keys(payload);
  return keys.length === 1 && keys[0] === 'error' && payload.error === PAYLOAD_CAP_SENTINEL;
}

function messageFor(event: NousEvent): string {
  const payload = event.payload ?? {};
  const jobId = text(payload.jobId, event.subjectId || 'unknown job');

  // A capped frame carries no usable payload fields, so rendering `status`
  // would print a misleading default. Report the truncation instead, without
  // echoing the raw server error code.
  if (isCappedPayload(event.payload)) {
    return `${jobId} · details withheld · payload over size cap`;
  }

  const status = text(payload.status, 'done');
  const verdict = text(payload.judgeVerdict, '');
  return verdict ? `${jobId} · ${status} · ${verdict}` : `${jobId} · ${status}`;
}

/**
 * Decode one raw SSE `data` string into a rendering decision.
 *
 * Pure and total: it never throws and never surfaces validator internals. A
 * ZodError is collapsed to `malformed` — its issue paths and received values
 * are deliberately discarded rather than shown to the user.
 */
export function parseEventFrame(raw: string): EventFrameDecision {
  if (typeof raw !== 'string' || raw.length > MAX_FRAME_CHARS) return { status: 'malformed' };

  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return { status: 'malformed' };
  }

  const parsed = eventFrameSchema.safeParse(decoded);
  if (!parsed.success) return { status: 'malformed' };

  const event = parsed.data;
  const title = titleFor(event.eventType);
  if (!title) return { status: 'ignored' };

  return {
    status: 'notify',
    level: event.eventType === 'executor:failed' ? 'error' : 'success',
    title,
    description: messageFor(event),
  };
}

export function canOpenEventStream(baseUrl: string, origin: string, bootstrapStatus: WorkspaceBootstrapStatus = 'ready'): boolean {
  if (bootstrapStatus !== 'ready') return false;
  if (!baseUrl) return true;
  try {
    return new URL(baseUrl, origin).origin === origin;
  } catch {
    return false;
  }
}

export function useEventStream() {
  const connected = useRef(false);
  const bootstrapStatus = useAuthStore((state) => state.bootstrapStatus);

  useEffect(() => {
    if (typeof window === 'undefined' || !canOpenEventStream(config.api.baseUrl, window.location.origin, bootstrapStatus) || !isSameOriginApi()) {
      return;
    }
    const events = new EventSource('/api/events/stream');

    events.onopen = () => {
      if (!connected.current) {
        connected.current = true;
        toast.success('Nous live events connected');
      }
    };

    events.onmessage = (message) => {
      const decision = parseEventFrame(message.data);
      if (decision.status === 'ignored') return;
      if (decision.status === 'malformed') {
        toast.warning('Nous event ignored', { description: 'Malformed SSE payload' });
        return;
      }
      const notify = decision.level === 'error' ? toast.error : toast.success;
      notify(decision.title, { description: decision.description });
    };

    events.onerror = () => {
      if (connected.current) {
        connected.current = false;
        toast.warning('Nous live events reconnecting');
      }
    };

    return () => {
      events.close();
    };
  }, [bootstrapStatus]);
}
