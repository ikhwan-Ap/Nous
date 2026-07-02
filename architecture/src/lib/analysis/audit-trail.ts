import pg from 'pg';
import type { SignalTier, SignalDetectionResult } from '../tools/signal-detector.js';

const { Pool } = pg;

let auditPool: pg.Pool | null = null;
let auditPoolUrl: string | null = null;

function getAuditPool(databaseUrl: string): pg.Pool {
  if (auditPool && auditPoolUrl === databaseUrl) return auditPool;
  if (auditPool) auditPool.end().catch(() => undefined);
  auditPool = new Pool({ connectionString: databaseUrl, max: 2, idleTimeoutMillis: 30_000 });
  auditPoolUrl = databaseUrl;
  return auditPool;
}

async function withAuditClient<T>(databaseUrl: string, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const pool = getAuditPool(databaseUrl);
  const client = await pool.connect();
  try { return await fn(client); } finally { client.release(); }
}

export type AuditEvent = {
  id?: string;
  eventType: 'signal_detected' | 'compression_applied' | 'cache_hit' | 'cache_miss' | 'role_assigned' | 'pm_gate_triggered' | 'pm_override_event' | 'execution_blocked';
  signalTier?: SignalTier;
  question: string;
  projectSlug: string;
  sessionToken: string;
  metadata: Record<string, unknown>;
  timestamp: number;
};

export type AuditTrailDeps = {
  databaseUrl: string;
  projectSlug: string;
  sessionToken: string;
};

export async function recordAuditEvent(deps: AuditTrailDeps, event: Omit<AuditEvent, 'projectSlug' | 'sessionToken' | 'timestamp'>): Promise<void> {
  const fullEvent: AuditEvent = {
    ...event,
    projectSlug: deps.projectSlug,
    sessionToken: deps.sessionToken,
    timestamp: Date.now(),
  };

  try {
    await withAuditClient(deps.databaseUrl, async (client) => {
      await client.query(
        `INSERT INTO signal_audit_trail (event_type, signal_tier, question, project_slug, session_token, metadata, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
        [
          fullEvent.eventType,
          fullEvent.signalTier ?? null,
          fullEvent.question.slice(0, 500),
          fullEvent.projectSlug,
          fullEvent.sessionToken,
          JSON.stringify(fullEvent.metadata),
        ],
      );
    });
  } catch (err) {
    if (process.env.HERMES_DEBUG) {
      console.warn('Hermes: recordAuditEvent failed', (err as Error)?.message);
    }
  }
}

export async function recordSignalDetection(deps: AuditTrailDeps, detection: SignalDetectionResult, question: string): Promise<void> {
  await recordAuditEvent(deps, {
    eventType: 'signal_detected',
    signalTier: detection.tier,
    question,
    metadata: {
      handler: detection.handler,
      shouldCompress: detection.shouldCompress,
      maxRoles: detection.maxRoles,
      estimatedTokens: detection.estimatedTokens,
      reason: detection.reason,
      matchedRules: detection.matchedRules.map((r) => r.rule.id),
    },
  });
}

export async function recordCacheEvent(deps: AuditTrailDeps, hit: boolean, question: string, compressionRatio?: number): Promise<void> {
  await recordAuditEvent(deps, {
    eventType: hit ? 'cache_hit' : 'cache_miss',
    question,
    metadata: {
      compressionRatio: compressionRatio ?? null,
    },
  });
}

export async function recordCompressionEvent(deps: AuditTrailDeps, question: string, originalSize: number, compressedSize: number): Promise<void> {
  await recordAuditEvent(deps, {
    eventType: 'compression_applied',
    question,
    metadata: {
      originalSize,
      compressedSize,
      ratio: originalSize / compressedSize,
    },
  });
}

export async function recordRoleAssignment(deps: AuditTrailDeps, question: string, role: string, caseId?: string): Promise<void> {
  await recordAuditEvent(deps, {
    eventType: 'role_assigned',
    question,
    metadata: {
      role,
      caseId: caseId ?? null,
    },
  });
}

export async function recordPmGateTriggered(deps: AuditTrailDeps, question: string, reason: string, tier: SignalTier): Promise<void> {
  await recordAuditEvent(deps, {
    eventType: 'pm_gate_triggered',
    signalTier: tier,
    question,
    metadata: {
      reason,
    },
  });
}

export async function recordPmOverrideEvent(deps: AuditTrailDeps, input: {
  question: string;
  caseId: string;
  originalStatus?: string;
  currentRole?: string | null;
  overridePhrase?: string;
  source?: string;
  effect?: string;
}): Promise<void> {
  await recordAuditEvent(deps, {
    eventType: 'pm_override_event',
    question: input.question,
    metadata: {
      caseId: input.caseId,
      originalStatus: input.originalStatus ?? null,
      currentRole: input.currentRole ?? null,
      overridePhrase: input.overridePhrase ?? 'pm_approve_next_role',
      source: input.source ?? 'mcp.pm_approve_next_role',
      effect: input.effect ?? 'advance_composer_role_only_no_execution_unlock',
    },
  });
}

export async function recordExecutionBlocked(deps: AuditTrailDeps, question: string, reason: string, policy?: string): Promise<void> {
  await recordAuditEvent(deps, {
    eventType: 'execution_blocked',
    question,
    metadata: {
      reason,
      policy: policy ?? null,
    },
  });
}

export async function getRecentAuditEvents(deps: AuditTrailDeps, limit = 50): Promise<AuditEvent[]> {
  try {
    return await withAuditClient(deps.databaseUrl, async (client) => {
      const result = await client.query(
        `SELECT id, event_type, signal_tier, question, project_slug, session_token, metadata, created_at
         FROM signal_audit_trail
         WHERE project_slug = $1
         ORDER BY created_at DESC
         LIMIT $2`,
        [deps.projectSlug, limit],
      );

      return result.rows.map((row: { id: string; event_type: string; signal_tier: string | null; question: string; project_slug: string; session_token: string; metadata: Record<string, unknown>; created_at: Date }) => ({
        id: row.id,
        eventType: row.event_type as AuditEvent['eventType'],
        signalTier: row.signal_tier as SignalTier | undefined,
        question: row.question,
        projectSlug: row.project_slug,
        sessionToken: row.session_token,
        metadata: row.metadata,
        timestamp: row.created_at.getTime(),
      }));
    });
  } catch (err) {
    if (process.env.HERMES_DEBUG) {
      console.warn('Hermes: getRecentAuditEvents failed', (err as Error)?.message);
    }
    return [];
  }
}
