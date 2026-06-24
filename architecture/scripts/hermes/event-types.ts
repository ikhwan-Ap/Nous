export type EventClass =
  | 'RAW_EVENT'
  | 'INSIGHT_EVENT'
  | 'DECISION_EVENT'
  | 'ACTION_EVENT'
  | 'FEEDBACK_EVENT'
  | 'POLICY_PROPOSAL_EVENT'
  | 'CALIBRATION_EVENT';

export type Phase2EventType =
  | 'TASK_CREATED'
  | 'TASK_UPDATED'
  | 'PM_DECISION_RECORDED'
  | 'RISK_REGISTERED'
  | 'AGENT_RUN_FINISHED'
  | 'APPROVAL_REQUESTED'
  | 'APPROVAL_APPROVED'
  | 'APPROVAL_REJECTED';

export type TrustLevel = 'low' | 'medium' | 'high' | 'canonical';

export type HermesEvent<TPayload extends Record<string, unknown> = Record<string, unknown>> = {
  eventId: string;
  projectId: string;
  eventType: Phase2EventType | string;
  eventClass: EventClass;
  source: string;
  subjectFingerprint?: string;
  sequence?: number;
  causationId?: string | null;
  correlationId?: string | null;
  generation: number;
  idempotencyKey: string;
  confidence?: number;
  trustLevel?: TrustLevel;
  payload: TPayload;
  createdAt: string;
};

export function createIdempotencyKey(parts: string[]): string {
  return parts.filter(Boolean).join(':');
}

export function createHermesEvent(params: {
  eventId: string;
  projectId: string;
  eventType: Phase2EventType;
  eventClass: EventClass;
  source: string;
  subjectFingerprint: string;
  sequence: number;
  payload: Record<string, unknown>;
  causationId?: string | null;
  correlationId?: string | null;
  generation?: number;
  confidence?: number;
  trustLevel?: TrustLevel;
}): HermesEvent {
  return {
    eventId: params.eventId,
    projectId: params.projectId,
    eventType: params.eventType,
    eventClass: params.eventClass,
    source: params.source,
    subjectFingerprint: params.subjectFingerprint,
    sequence: params.sequence,
    causationId: params.causationId ?? null,
    correlationId: params.correlationId ?? params.eventId,
    generation: params.generation ?? 0,
    idempotencyKey: createIdempotencyKey([
      params.source,
      params.projectId,
      params.eventType,
      params.subjectFingerprint,
      String(params.sequence),
    ]),
    confidence: params.confidence ?? 1,
    trustLevel: params.trustLevel ?? 'high',
    payload: params.payload,
    createdAt: new Date().toISOString(),
  };
}

export function shouldAnalyzerSkipEvent(params: {
  analyzerName: string;
  event: HermesEvent;
  maxGeneration: number;
  ignoredEventTypes: string[];
}): boolean {
  const { analyzerName, event, maxGeneration, ignoredEventTypes } = params;

  if (event.source === analyzerName) return true;
  if (event.generation > maxGeneration) return true;
  if (ignoredEventTypes.includes(event.eventType)) return true;

  return false;
}
