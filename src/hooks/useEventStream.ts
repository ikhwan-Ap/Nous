import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { useAuthStore, type WorkspaceBootstrapStatus } from '@/stores/authStore';

import { isSameOriginApi } from '@/lib/api';
import { config } from '@/config';

type NousEvent = {
  eventType: string;
  source: string;
  subjectId: string | null;
  payload: Record<string, unknown>;
};

function text(value: unknown, fallback: string) {
  return typeof value === 'string' && value.trim() ? value : fallback;
}

function titleFor(event: NousEvent) {
  if (event.eventType === 'executor:failed') return 'Executor failed';
  if (event.eventType === 'executor:complete') return 'Executor finished';
  return null;
}

function messageFor(event: NousEvent) {
  const jobId = text(event.payload.jobId, event.subjectId || 'unknown job');
  const status = text(event.payload.status, 'done');
  const verdict = text(event.payload.judgeVerdict, '');
  return verdict ? `${jobId} · ${status} · ${verdict}` : `${jobId} · ${status}`;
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
      try {
        const event = JSON.parse(message.data) as NousEvent;
        const title = titleFor(event);
        if (!title) return;
        const notify = event.eventType === 'executor:failed' ? toast.error : toast.success;
        notify(title, { description: messageFor(event) });
      } catch {
        toast.warning('Nous event ignored', { description: 'Malformed SSE payload' });
      }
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
