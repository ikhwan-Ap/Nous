/**
 * Debounced post-turn lifecycle and workspace projection trigger for the HTTP server.
 *
 * Extracted from architecture/src/server.ts (US-12a).
 */
import { createDebouncedPostTurnTrigger, type PostTurnTrigger } from '../../routes/acp-activity-routes.js';
import { projectPendingLifecycleEvents } from '../events/subscribers/host-event-projector.js';
import { repairPendingWorkspaceProjections } from '../lifecycle/achievement.js';
import { redactSecrets } from '../security/redaction.js';

export interface PostTurnProjectionOptions {
  databaseUrl: string;
  nousRoot: string;
  debounceMs?: number;
}

export function resolvePostTurnProjectionDebounceMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.NOUS_POST_TURN_PROJECTION_DEBOUNCE_MS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return 250;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? Math.max(0, Math.min(parsed, 60_000)) : 250;
}

function logPostTurnProjectionError(context: string, detail: unknown): void {
  const raw = detail instanceof Error ? detail.message : String(detail);
  const safe = redactSecrets(raw).redacted;
  console.error(`[post-turn-projection] ${context}: ${safe}`);
}

export function createPostTurnProjection(options: PostTurnProjectionOptions): PostTurnTrigger {
  const debounceMs = options.debounceMs ?? resolvePostTurnProjectionDebounceMs();

  async function runPostTurnProjectionPass(): Promise<void> {
    const databaseUrl = (process.env.NOUS_WORKER_DATABASE_URL?.trim() || options.databaseUrl || '').trim();
    if (!databaseUrl) return;

    // Bounded drain: pass 1 may observe & persist the commit-visibility watermark
    // (returning eventsProcessed=0, halted=true), and pass 2 consumes once settled.
    const MAX_PROJECTION_PASSES = 4;
    for (let pass = 0; pass < MAX_PROJECTION_PASSES; pass += 1) {
      const projected = await projectPendingLifecycleEvents({ databaseUrl, limit: 100 });
      if (!projected.ok) {
        logPostTurnProjectionError('projection failed', projected.error);
        break;
      }
      if (!projected.halted) break;
      if (projected.eventsProcessed === 0 && pass + 1 < MAX_PROJECTION_PASSES) {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
      }
    }

    const repaired = await repairPendingWorkspaceProjections({
      nousRoot: options.nousRoot,
      databaseUrl,
      limit: 100,
    });
    if (!repaired.ok) {
      logPostTurnProjectionError('workspace_projection failed', repaired.error);
    }
  }

  return createDebouncedPostTurnTrigger({
    debounceMs,
    run: runPostTurnProjectionPass,
    onError: (err) => logPostTurnProjectionError('unexpected error', err),
  });
}
