import { appendFileSync, mkdirSync, statSync } from 'fs';
import { join } from 'path';
import { hermesBus, type HermesBusEvent } from '../bus.js';
import { redactPayload, enforcePayloadCap } from '../redact.js';

let initialized = false;

function dailyLogPath(dir: string): string {
  const date = new Date().toISOString().split('T')[0];
  return join(dir, `events-${date}.jsonl`);
}

function rotatedPathIfNeeded(dir: string, currentPath: string, maxSizeBytes: number): string {
  try {
    const stat = statSync(currentPath);
    if (stat.size < maxSizeBytes) return currentPath;
  } catch {
    return currentPath;
  }
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  return join(dir, `events-${ts}.jsonl`);
}

export function initEvidenceLogger(hermesRoot: string, projectSlug = 'hermes', opts: { maxSizeBytes?: number } = {}): () => void {
  if (initialized) return () => undefined;
  initialized = true;
  const dir = join(hermesRoot, 'projects', projectSlug.replace(/[^a-z0-9_-]/gi, '_'), 'runtime', 'evidence', 'events');
  mkdirSync(dir, { recursive: true });
  const maxSizeBytes = opts.maxSizeBytes ?? 10 * 1024 * 1024;

  const listener = (event: HermesBusEvent): void => {
    try {
      const path = rotatedPathIfNeeded(dir, dailyLogPath(dir), maxSizeBytes);
      const capped = enforcePayloadCap(redactPayload(event.payload as Record<string, unknown>));
      const line = JSON.stringify({
        id: event.id ?? null,
        eventType: event.eventType,
        source: event.source,
        subjectType: event.subjectType ?? null,
        subjectId: event.subjectId ?? null,
        taskId: event.taskId ?? null,
        sessionId: event.sessionId ?? null,
        projectId: event.projectId ?? null,
        runId: event.runId ?? null,
        hostEventId: event.hostEventId ?? null,
        eventClass: event.eventClass ?? null,
        causationId: event.causationId ?? null,
        correlationId: event.correlationId ?? null,
        generation: event.generation ?? 0,
        trustLevel: event.trustLevel ?? null,
        occurredAt: event.occurredAt ?? null,
        receivedAt: event.receivedAt ?? null,
        payload: capped.ok ? capped.payload : { error: 'payload_exceeds_cap' },
        loggedAt: new Date().toISOString(),
      }) + '\n';
      appendFileSync(path, line, 'utf8');
    } catch (err) {
      if (process.env.HERMES_DEBUG) console.error('evidence-logger write failed', err);
    }
  };

  hermesBus.onEvent('*', listener);
  return () => {
    hermesBus.off('*', listener);
    initialized = false;
  };
}
