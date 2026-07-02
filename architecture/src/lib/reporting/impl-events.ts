import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'fs';
import { join } from 'path';

export type ImplementationEvent = {
  at: string;
  projectSlug: string;
  kind: 'implementation' | 'milestone' | 'fix' | 'audit' | 'decision';
  title: string;
  files?: string[];
  commands?: string[];
  verify?: string;
  runId?: string;
  source: string;
};

function eventLogPath(hermesRoot: string, projectSlug: string): string {
  const safe = projectSlug.replace(/[^A-Za-z0-9_.-]/g, '_') || 'default';
  return join(hermesRoot, 'Hermes', 'registry', `events.${safe}.jsonl`);
}

/**
 * Append an implementation/milestone event. This is the feedback-loop seam:
 * unlike record_answer_learning (which rejects events lacking governance-trust
 * evidence), this captures real implementation milestones so task_index and the
 * dashboard can surface what actually shipped.
 */
export function recordImplementationEvent(hermesRoot: string, event: Omit<ImplementationEvent, 'at'> & { at?: string }): ImplementationEvent {
  const full: ImplementationEvent = { at: event.at || new Date().toISOString(), ...event };
  const path = eventLogPath(hermesRoot, event.projectSlug);
  mkdirSync(join(hermesRoot, 'Hermes', 'registry'), { recursive: true });
  appendFileSync(path, JSON.stringify(full) + '\n', 'utf8');
  return full;
}

export function readImplementationEvents(hermesRoot: string, projectSlug: string, limit = 50): ImplementationEvent[] {
  const path = eventLogPath(hermesRoot, projectSlug);
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
  const out: ImplementationEvent[] = [];
  for (const line of lines.slice(-Math.max(1, Math.min(500, limit)))) {
    try {
      out.push(JSON.parse(line) as ImplementationEvent);
    } catch {
      // skip malformed line
    }
  }
  return out.reverse();
}
