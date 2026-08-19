import { createHash } from 'node:crypto';
import {
  MAIN_RESUME_CAPSULE_MAX_TOKENS,
  renderMainAgentResume,
  type MainAgentResumeInput,
} from '../context/resume-renderer.js';
import { computeResumeDigest } from '../context/context-lock.js';
import { enforcePayloadCap } from '../events/redact.js';
import type { EventPersistResult } from '../events/types.js';
import {
  ID_RE,
  LIFECYCLE_CONTRACT_VERSION,
  validateEventEnvelope,
  type LifecycleEventEnvelope,
} from './contracts.js';

export const MAIN_RESUME_EVENT_TYPE = 'lifecycle:main_resume:published' as const;
export const MAIN_RESUME_RENDERER_VERSION = '8' as const;
export const MAIN_RESUME_PUBLICATION_VERSION = '1' as const;

const DIGEST_RE = /^[0-9a-f]{64}$/;
const WORKER_SESSION_ID = 'nous-main-resume';

type MainResumePublication = {
  summary: string;
  digest: string;
  sourceDigest: string;
  rendererVersion: string;
  tokens: number;
  envelope: LifecycleEventEnvelope;
};

export function computeMainResumePublicationIdentity(input: {
  projectId: string;
  digest: string;
  sourceDigest: string;
  rendererVersion: string;
}): string {
  return createHash('sha256').update([
    'main-resume-publication',
    input.projectId,
    input.digest,
    input.sourceDigest,
    input.rendererVersion,
  ].join('\0')).digest('hex');
}

export function buildMainResumePublication(input: {
  projectId: string;
  sourceDigest: string;
  resumeInput: MainAgentResumeInput;
  now?: () => Date | string;
}): { ok: true; publication: MainResumePublication } | { ok: false; error: string } {
  if (!ID_RE.test(input.projectId)) return { ok: false, error: 'invalid_project_id' };
  if (!DIGEST_RE.test(input.sourceDigest)) return { ok: false, error: 'invalid_source_digest' };

  const rendered = renderMainAgentResume(input.resumeInput);
  if (rendered.tokens > MAIN_RESUME_CAPSULE_MAX_TOKENS) return { ok: false, error: 'main_resume_too_large' };
  if (rendered.digest !== computeResumeDigest(rendered.text)) return { ok: false, error: 'main_resume_digest_mismatch' };

  const identity = computeMainResumePublicationIdentity({
    projectId: input.projectId,
    digest: rendered.digest,
    sourceDigest: input.sourceDigest,
    rendererVersion: MAIN_RESUME_RENDERER_VERSION,
  });
  const timestamp = input.now?.() ?? new Date();
  const occurredAt = timestamp instanceof Date ? timestamp.toISOString() : String(timestamp);
  if (!Number.isFinite(Date.parse(occurredAt))) return { ok: false, error: 'invalid_now' };

  const payload = {
    publicationVersion: MAIN_RESUME_PUBLICATION_VERSION,
    rendererVersion: MAIN_RESUME_RENDERER_VERSION,
    summary: rendered.text,
    digest: rendered.digest,
    sourceDigest: input.sourceDigest,
    summaryUnits: rendered.tokens,
  };
  const capped = enforcePayloadCap(payload);
  if (!capped.ok) return { ok: false, error: capped.error };

  const envelope: LifecycleEventEnvelope = {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    idempotencyKey: identity,
    projectId: input.projectId,
    sessionId: WORKER_SESSION_ID,
    taskId: null,
    runId: null,
    hostEventId: identity,
    eventClass: 'INSIGHT_EVENT',
    source: 'nous-worker',
    type: MAIN_RESUME_EVENT_TYPE,
    subject: { type: 'lifecycle_main_resume', id: identity },
    generation: 0,
    trustLevel: 'high',
    causationId: null,
    correlationId: input.projectId,
    occurredAt,
    receivedAt: occurredAt,
    payload: capped.payload,
  };
  const validation = validateEventEnvelope(envelope);
  if (!validation.ok) return { ok: false, error: validation.errors.map((item) => item.code).join(',') };

  return {
    ok: true,
    publication: {
      summary: rendered.text,
      digest: rendered.digest,
      sourceDigest: input.sourceDigest,
      rendererVersion: MAIN_RESUME_RENDERER_VERSION,
      tokens: rendered.tokens,
      envelope,
    },
  };
}

export async function publishMainResume(
  publication: MainResumePublication,
  deps: { append: (event: LifecycleEventEnvelope) => Promise<EventPersistResult> },
): Promise<
  | { ok: true; status: 'published' | 'deduped'; eventId: string }
  | { ok: false; status: 'degraded' | 'failed'; error: string }
> {
  const result = await deps.append(publication.envelope);
  if (!result.ok) return result;
  return {
    ok: true,
    status: result.status === 'success' ? 'published' : 'deduped',
    eventId: result.eventId,
  };
}
