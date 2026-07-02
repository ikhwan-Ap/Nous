export type LlmMetricRecord = {
  role: string;
  model: string;
  provider: string;
  inputTokensEst: number;
  outputLength: number;
  latencyMs: number;
  status: 'ok' | 'timeout' | 'error' | 'no_provider' | 'no_config';
  escalationHops: number;
  at: string;
};

const buffer: LlmMetricRecord[] = [];
const MAX = 500;

export function recordLlmMetric(record: LlmMetricRecord): void {
  buffer.push(record);
  if (buffer.length > MAX) buffer.splice(0, buffer.length - MAX);
}

// Records to the in-memory buffer (live view) AND persists to the llm_metrics
// table (historical) when a database URL is available. DB failure never throws;
// the in-memory buffer is always updated so live metrics stay correct.
export function recordLlmMetricPersist(
  record: LlmMetricRecord,
  opts: { databaseUrl?: string; projectId?: string; sessionId?: string; missionId?: string } = {},
): void {
  recordLlmMetric(record);
  const databaseUrl = opts.databaseUrl || process.env.HERMES_DATABASE_URL || '';
  if (!databaseUrl) return;
  void (async () => {
    try {
      const { persistTokenBurn } = await import('../conversation/workspace-state.js');
      await persistTokenBurn({
        missionId: opts.missionId,
        projectId: opts.projectId,
        sessionId: opts.sessionId,
        role: record.role,
        model: record.model,
        provider: record.provider,
        inputTokensEst: record.inputTokensEst,
        outputTokens: record.outputLength,
        latencyMs: record.latencyMs,
        status: record.status,
        escalationHops: record.escalationHops,
      }, databaseUrl);
    } catch (err) {
      if (process.env.HERMES_DEBUG) console.warn('Hermes recordLlmMetricPersist failed', err instanceof Error ? err.message : String(err));
    }
  })();
}

export type LlmMetricsSummary = {
  total: number;
  byRole: Record<string, { count: number; avgLatencyMs: number; avgInputTokensEst: number; avgOutputLength: number; errorRate: number }>;
  byStatus: Record<string, number>;
  recent: LlmMetricRecord[];
  escalationHopsAvg: number;
  generatedAt: string;
};

export function getLlmMetricsSummary(limit = 20): LlmMetricsSummary {
  const byRole: Record<string, { count: number; latency: number; input: number; output: number; errors: number }> = {};
  const byStatus: Record<string, number> = {};
  let hopsSum = 0;
  for (const r of buffer) {
    if (!byRole[r.role]) byRole[r.role] = { count: 0, latency: 0, input: 0, output: 0, errors: 0 };
    const acc = byRole[r.role];
    acc.count += 1;
    acc.latency += r.latencyMs;
    acc.input += r.inputTokensEst;
    acc.output += r.outputLength;
    if (r.status !== 'ok') acc.errors += 1;
    byStatus[r.status] = (byStatus[r.status] || 0) + 1;
    hopsSum += r.escalationHops;
  }
  const summary: LlmMetricsSummary = {
    total: buffer.length,
    byRole: {},
    byStatus,
    recent: buffer.slice(-limit).reverse(),
    escalationHopsAvg: buffer.length ? Math.round((hopsSum / buffer.length) * 100) / 100 : 0,
    generatedAt: new Date().toISOString(),
  };
  for (const [role, acc] of Object.entries(byRole)) {
    summary.byRole[role] = {
      count: acc.count,
      avgLatencyMs: Math.round(acc.latency / acc.count),
      avgInputTokensEst: Math.round(acc.input / acc.count),
      avgOutputLength: Math.round(acc.output / acc.count),
      errorRate: Math.round((acc.errors / acc.count) * 1000) / 10,
    };
  }
  return summary;
}

export function clearLlmMetricsForTest(): void {
  buffer.length = 0;
}
