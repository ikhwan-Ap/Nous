import { useEffect, useRef } from 'react';
import { toast } from 'sonner';

type HermesEvent = {
  eventType: string;
  source: string;
  subjectId: string | null;
  payload: Record<string, unknown>;
};

function text(value: unknown, fallback: string) {
  return typeof value === 'string' && value.trim() ? value : fallback;
}

function titleFor(event: HermesEvent) {
  if (event.eventType === 'executor:failed') return 'Executor failed';
  if (event.eventType === 'executor:complete') return 'Executor finished';
  if (event.eventType === 'composer:complete') return 'Composer finished';
  return null;
}

function messageFor(event: HermesEvent) {
  const jobId = text(event.payload.jobId, event.subjectId || 'unknown job');
  const status = text(event.payload.status, 'done');
  const verdict = text(event.payload.judgeVerdict, '');
  return verdict ? `${jobId} · ${status} · ${verdict}` : `${jobId} · ${status}`;
}

export function useEventStream() {
  const connected = useRef(false);

  useEffect(() => {
    const events = new EventSource('/api/events/stream');

    events.onopen = () => {
      if (!connected.current) {
        connected.current = true;
        toast.success('Hermes live events connected');
      }
    };

    events.onmessage = (message) => {
      try {
        const event = JSON.parse(message.data) as HermesEvent;
        const title = titleFor(event);
        if (!title) return;
        const notify = event.eventType === 'executor:failed' ? toast.error : toast.success;
        notify(title, { description: messageFor(event) });
      } catch {
        toast.warning('Hermes event ignored', { description: 'Malformed SSE payload' });
      }
    };

    events.onerror = () => {
      if (connected.current) {
        connected.current = false;
        toast.warning('Hermes live events reconnecting');
      }
    };

    return () => {
      events.close();
    };
  }, []);
}
