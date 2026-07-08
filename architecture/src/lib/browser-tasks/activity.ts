import { emitHermesEvent } from '../events/emit.js';
import type { ActivityEventInput } from './types.js';

export async function appendActivityEvent(
  input: ActivityEventInput,
  databaseUrl = process.env.HERMES_DATABASE_URL || '',
): Promise<{ ok: true } | { ok: false; error: { code: string; message: string; where: string } }> {
  const result = await emitHermesEvent({
    eventType: 'agent:activity',
    source: 'agent',
    subjectType: 'browser_task',
    subjectId: input.taskId,
    taskId: input.taskId,
    payload: {
      taskId: input.taskId,
      agentId: input.agentId ?? null,
      agentName: input.agentName ?? null,
      type: input.type,
      message: input.message.slice(0, 2000),
      toolName: input.toolName ?? null,
      toolInputSummary: input.toolInputSummary?.slice(0, 500) ?? null,
      toolOutputSummary: input.toolOutputSummary?.slice(0, 500) ?? null,
      artifactPath: input.artifactPath ?? null,
    },
  }, { databaseUrl, ensureSchema: true });

  return result.ok ? { ok: true } : { ok: false, error: { code: 'ACTIVITY_EMIT_FAILED', message: result.error, where: 'appendActivityEvent' } };
}
