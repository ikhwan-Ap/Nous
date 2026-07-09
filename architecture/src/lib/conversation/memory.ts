import pg from 'pg';
import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

const { Pool } = pg;

let sharedPool: pg.Pool | null = null;
let sharedPoolUrl: string | null = null;

function getPool(databaseUrl: string): pg.Pool {
  if (sharedPool && sharedPoolUrl === databaseUrl) return sharedPool;
  if (sharedPool) sharedPool.end().catch(() => undefined);
  sharedPool = new Pool({ connectionString: databaseUrl, max: 4, idleTimeoutMillis: 30_000 });
  sharedPoolUrl = databaseUrl;
  return sharedPool;
}

async function withClient<T>(databaseUrl: string, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const pool = getPool(databaseUrl);
  const client = await pool.connect();
  try { return await fn(client); } finally { client.release(); }
}

export type PriorWorkHit = {
  source: string;
  line: string;
};

const PRIOR_WORK_FILES = [
  'TASK_LEDGER.md',
  'PM_DECISION_QUEUE.md',
  'FINAL_DECISIONS.md',
  'AGENT_CONTROL_LEDGER.md',
  'RISK_REGISTER.md',
];

function keywordsFrom(text: string): string[] {
  const stop = new Set(['review', 'cek', 'audit', 'status', 'tolong', 'bantu', 'saya', 'yang', 'untuk', 'dari', 'apa', 'apakah', 'tentang', 'terkait', 'dong', 'mau', 'ingin', 'coba', 'gimana', 'bagaimana']);
  return [...new Set(
    text.toLowerCase().replace(/[^a-z0-9_\-/. ]+/g, ' ').split(/\s+/).filter((token) => token.length >= 4 && !stop.has(token)),
  )].slice(0, 8);
}

export function scanPriorWork(hermesRoot: string, question: string): PriorWorkHit[] {
  const keywords = keywordsFrom(question);
  if (!keywords.length) return [];
  const hits: PriorWorkHit[] = [];
  for (const file of PRIOR_WORK_FILES) {
    const full = join(hermesRoot, file);
    if (!existsSync(full)) continue;
    let content = '';
    try { content = readFileSync(full, 'utf8'); } catch { continue; }
    const lines = content.split(/\r?\n/);
    for (const line of lines) {
      const lower = line.toLowerCase();
      const matchCount = keywords.filter((keyword) => lower.includes(keyword)).length;
      if (matchCount >= 2 && line.trim().length > 12) {
        hits.push({ source: file, line: line.trim().slice(0, 200) });
        if (hits.length >= 12) return hits;
      }
    }
  }
  return hits;
}

export type MemoryDeps = {
  databaseUrl: string;
  projectSlug: string;
  topic?: string;
  allowUnknownFallback?: boolean;
  minTrustTier?: number;
};

export type MemoryHit = {
  id: string;
  topic: string;
  question: string;
  answer: string;
  confidence: number;
  trustLabel: string;
  createdAt: string;
  reusedCount: number;
};

const FINGERPRINT_STOPWORDS = new Set([
  'saya', 'kamu', 'kita', 'aku', 'gue', 'lu', 'lo', 'tolong', 'bantu', 'mohon',
  'yang', 'untuk', 'dari', 'dengan', 'apa', 'apakah', 'gimana', 'bagaimana',
  'tentang', 'terkait', 'pada', 'di', 'ke', 'ini', 'itu', 'dong', 'sih', 'aja',
  'mau', 'ingin', 'pengin', 'coba', 'kasih', 'berikan', 'jelaskan', 'cek',
  'periksa', 'lihat', 'show', 'review', 'audit', 'status', 'kondisi', 'gimana',
  'and', 'the', 'for', 'with', 'about', 'this', 'that', 'please', 'help',
]);

function normalizeForFingerprint(text: string): string {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9_\-]+/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 3 && !FINGERPRINT_STOPWORDS.has(token));
  return [...new Set(tokens)].sort().join(' ');
}

export function fingerprint(text: string): string {
  const normalized = normalizeForFingerprint(text) || text.toLowerCase().replace(/\s+/g, ' ').trim();
  return createHash('sha256').update(normalized).digest('hex').slice(0, 24);
}

export function questionTokens(text: string): string[] {
  return [...new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9_\-]+/g, ' ')
      .split(/\s+/)
      .filter((token) => token.length >= 3 && !FINGERPRINT_STOPWORDS.has(token)),
  )];
}

function topicFrom(text: string): string {
  return classifyDomain(text);
}

export type ConversationTopic = 'hermes_meta' | 'project' | 'general_tech' | 'unknown';

export function shouldRecallEntry(input: {
  candidateConversationTopic: string | null | undefined;
  candidateConfidence: number;
  currentConversationTopic: ConversationTopic;
  allowUnknownFallback?: boolean;
}): boolean {
  const candidate = (input.candidateConversationTopic || 'unknown').toLowerCase();
  if (candidate === input.currentConversationTopic) return true;
  if (candidate === 'unknown') {
    if (input.allowUnknownFallback === false) return false;
    return input.candidateConfidence >= 80;
  }
  return false;
}

export function classifyDomain(text: string): string {
  const lower = text.toLowerCase();
  if (/rbac|permission|owner asisten|asisten owner|tenant_assistant|moduleaccess|module access/.test(lower)) return 'rbac';
  if (/laundry|kiloan|cucian/.test(lower)) return 'laundry';
  if (/superadmin|breadcrumb|platform/.test(lower)) return 'superadmin';
  if (/stock|stok|inventory|product\.stock|stockbalance/.test(lower)) return 'stock';
  if (/payment|refund|billing|fee|tax|gateway/.test(lower)) return 'payment';
  if (/restaurant|kds|table|meja/.test(lower)) return 'restaurant';
  if (/notification|notifikasi|whatsapp|telegram/.test(lower)) return 'notification';
  if (/(cashier|kasir|role)\b/.test(lower)) return 'rbac';
  if (/sidebar|menu registry|navigasi/.test(lower)) return 'sidebar';
  if (/smart\s*pos|smartpos|\bpos\b|shift|dashboard|admin dashboard/.test(lower)) return 'smartpos';
  return 'general';
}

async function projectId(client: pg.PoolClient, slug: string): Promise<string> {
  const row = await client.query<{ id: string }>('SELECT id FROM projects WHERE slug = $1 LIMIT 1', [slug]);
  if (row.rows[0]?.id) return row.rows[0].id;
  const created = await client.query<{ id: string }>('INSERT INTO projects (slug, name, type, lifecycle_stage) VALUES ($1, $1, $2, $3) RETURNING id', [slug, 'hermes_v2', 'runtime_assistant']);
  if (!created.rows[0]?.id) throw new Error('Failed to insert project ' + slug);
  return created.rows[0].id;
}

export async function recallMemory(deps: MemoryDeps, question: string): Promise<MemoryHit | null> {
  if (!deps.databaseUrl) return null;
  return withClient(deps.databaseUrl, async (client) => {
    const pid = await projectId(client, deps.projectSlug);
    const fp = fingerprint(question);
    const ttlDays = 30;
    const conversationTopic = (deps.topic || 'unknown') as ConversationTopic;
    const allowUnknownFallback = deps.allowUnknownFallback !== false;
    const minTrustTier = Math.max(1, Math.min(6, Math.floor(deps.minTrustTier ?? 1)));
    const exact = await client.query<{
      id: string;
      topic: string;
      question: string;
      answer: string;
      confidence: string;
      trust_label: string;
      created_at: string;
      reused_count: number;
      conversation_topic: string | null;
    }>(
      `SELECT id, topic, question, answer, confidence, trust_label, created_at, reused_count, COALESCE(conversation_topic, 'unknown') AS conversation_topic
       FROM assistant_knowledge
       WHERE project_id = $1 AND question_fingerprint = $2 AND status = 'active'
          AND COALESCE(updated_at, created_at) > now() - ($3 || ' days')::interval
          AND (${TRUST_TIER_CASE_SQL}) >= $4
        LIMIT 1`,
      [pid, fp, String(ttlDays), minTrustTier],
    );
    if (exact.rows[0]) {
      const row = exact.rows[0];
      if (!shouldRecallEntry({ candidateConversationTopic: row.conversation_topic, candidateConfidence: Number(row.confidence), currentConversationTopic: conversationTopic, allowUnknownFallback })) return null;
      await client.query('UPDATE assistant_knowledge SET reused_count = reused_count + 1, updated_at = now() WHERE id = $1', [row.id]);
      return { id: row.id, topic: row.topic, question: row.question, answer: row.answer, confidence: Number(row.confidence), trustLabel: row.trust_label, createdAt: row.created_at, reusedCount: row.reused_count + 1 };
    }
    const tokens = questionTokens(question).slice(0, 8);
    if (tokens.length < 2) return null;
    const topic = topicFrom(question);
    const fuzzy = await client.query<{
      id: string;
      topic: string;
      question: string;
      answer: string;
      confidence: string;
      trust_label: string;
      created_at: string;
      reused_count: number;
      hits: string;
      conversation_topic: string | null;
    }>(
      `SELECT k.id, k.topic, k.question, k.answer, k.confidence, k.trust_label, k.created_at, k.reused_count,
              COALESCE(k.conversation_topic, 'unknown') AS conversation_topic,
              (SELECT count(*) FROM unnest($3::text[]) t WHERE lower(k.question) LIKE '%' || t || '%')::text AS hits
       FROM assistant_knowledge k
       WHERE k.project_id = $1 AND k.status = 'active'
         AND COALESCE(k.updated_at, k.created_at) > now() - ($4 || ' days')::interval
         AND k.topic = $2
         AND k.confidence >= 70
          AND (COALESCE(k.conversation_topic, 'unknown') = $5 OR (COALESCE(k.conversation_topic, 'unknown') = 'unknown' AND $6))
          AND (${TRUST_TIER_CASE_SQL.replace(/trust_label/g, 'k.trust_label')}) >= $7
        ORDER BY hits DESC NULLS LAST, k.confidence DESC, k.reused_count DESC
        LIMIT 1`,
      [pid, topic, tokens, String(ttlDays), conversationTopic, allowUnknownFallback, minTrustTier],
    );
    const fuzzyRow = fuzzy.rows[0];
    if (!fuzzyRow) return null;
    const overlap = Number(fuzzyRow.hits || 0);
    // Tightened threshold: at least 60% overlap and minimum 3 distinct token matches; topic must already match (filtered above).
    const minOverlap = Math.max(3, Math.ceil(tokens.length * 0.6));
    if (overlap < minOverlap) return null;
    if (!shouldRecallEntry({ candidateConversationTopic: fuzzyRow.conversation_topic, candidateConfidence: Number(fuzzyRow.confidence), currentConversationTopic: conversationTopic, allowUnknownFallback })) return null;
    await client.query('UPDATE assistant_knowledge SET reused_count = reused_count + 1, updated_at = now() WHERE id = $1', [fuzzyRow.id]);
    return { id: fuzzyRow.id, topic: fuzzyRow.topic, question: fuzzyRow.question, answer: fuzzyRow.answer, confidence: Number(fuzzyRow.confidence), trustLabel: fuzzyRow.trust_label, createdAt: fuzzyRow.created_at, reusedCount: fuzzyRow.reused_count + 1 };
  });
}

const TRUST_LABEL_TIER: Record<string, number> = {
  canonical: 6,
  promoted: 5,
  code: 5,
  curated: 4,
  usable: 4,
  governance: 3,
  metadata_index: 3,
  reference: 2,
  needs_review: 2,
  raw_sample: 2,
  llm_general: 1,
  unverified: 1,
};

export function trustTier(label: string | null | undefined): number {
  if (!label) return 1;
  return TRUST_LABEL_TIER[label.toLowerCase()] ?? 2;
}

const TRUST_TIER_CASE_SQL = `CASE trust_label
  WHEN 'canonical' THEN 6
  WHEN 'promoted' THEN 5
  WHEN 'code' THEN 5
  WHEN 'curated' THEN 4
  WHEN 'usable' THEN 4
  WHEN 'governance' THEN 3
  WHEN 'metadata_index' THEN 3
  WHEN 'reference' THEN 2
  WHEN 'needs_review' THEN 2
  WHEN 'raw_sample' THEN 2
  WHEN 'llm_general' THEN 1
  WHEN 'unverified' THEN 1
  ELSE 2
END`;

export async function storeMetadataKnowledge(deps: MemoryDeps, input: {
  question: string;
  answer: string;
  topic: string;
  domain: string;
  confidence: number;
  trustLabel?: string;
  conversationTopic?: ConversationTopic;
}): Promise<void> {
  if (!deps.databaseUrl) return;
  await withClient(deps.databaseUrl, async (client) => {
    const pid = await projectId(client, deps.projectSlug);
    const fp = fingerprint(input.question);
    const conversationTopic = input.conversationTopic || 'unknown';
    const confidence = Math.max(40, Math.min(95, Math.round(input.confidence)));
    await client.query(
      `INSERT INTO assistant_knowledge (project_id, topic, conversation_topic, domain, question, question_fingerprint, answer, evidence, sources, confidence, trust_label, llm_model, llm_iterations)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13)
       ON CONFLICT (project_id, question_fingerprint) DO UPDATE SET answer = EXCLUDED.answer, conversation_topic = EXCLUDED.conversation_topic, confidence = EXCLUDED.confidence, trust_label = EXCLUDED.trust_label, updated_at = now()
       WHERE $14::int > (${TRUST_TIER_CASE_SQL.replace(/trust_label/g, 'assistant_knowledge.trust_label')})
          OR ($14::int = (${TRUST_TIER_CASE_SQL.replace(/trust_label/g, 'assistant_knowledge.trust_label')}) AND EXCLUDED.confidence >= assistant_knowledge.confidence)`,
      [pid, input.topic, conversationTopic, input.domain, input.question, fp, input.answer, JSON.stringify([]), JSON.stringify([]), confidence, input.trustLabel || 'metadata_index', null, 0, trustTier(input.trustLabel || 'metadata_index')],
    );
  });
}

export async function storePromotedEvidenceKnowledge(deps: MemoryDeps, input: {
  question: string;
  answer: string;
  topic: string;
  domain: string;
  confidence: number;
  sources: string[];
  caseId: string;
}): Promise<{ inserted: boolean; superseded: number }> {
  if (!deps.databaseUrl) return { inserted: false, superseded: 0 };
  return withClient(deps.databaseUrl, async (client) => {
    const pid = await projectId(client, deps.projectSlug);
    const fp = fingerprint(input.question);
    const confidence = Math.max(60, Math.min(95, Math.round(input.confidence)));
    await client.query('BEGIN');
    try {
      const superseded = await client.query<{ id: string }>(
        `UPDATE assistant_knowledge
         SET status = 'superseded', updated_at = now()
         WHERE project_id = $1 AND status = 'active' AND trust_label = 'promoted'
           AND topic = $2 AND domain = $3 AND question_fingerprint <> $4
         RETURNING id`,
        [pid, input.topic, input.domain, fp],
      );
      await client.query(
        `INSERT INTO assistant_knowledge (project_id, topic, conversation_topic, domain, question, question_fingerprint, answer, evidence, sources, confidence, trust_label, llm_model, llm_iterations)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13)
         ON CONFLICT (project_id, question_fingerprint) DO UPDATE SET answer = EXCLUDED.answer, conversation_topic = EXCLUDED.conversation_topic, evidence = EXCLUDED.evidence, sources = EXCLUDED.sources, confidence = EXCLUDED.confidence, trust_label = EXCLUDED.trust_label, llm_model = EXCLUDED.llm_model, llm_iterations = EXCLUDED.llm_iterations, status = 'active', updated_at = now()
         WHERE $14::int > (${TRUST_TIER_CASE_SQL.replace(/trust_label/g, 'assistant_knowledge.trust_label')})
            OR ($14::int = (${TRUST_TIER_CASE_SQL.replace(/trust_label/g, 'assistant_knowledge.trust_label')}) AND EXCLUDED.confidence >= assistant_knowledge.confidence)`,
        [pid, input.topic, 'project', input.domain, input.question, fp, input.answer, JSON.stringify([{ caseId: input.caseId, sources: input.sources }]), JSON.stringify(input.sources), confidence, 'promoted', 'promote_to_evidence', 0, trustTier('promoted')],
      );
      await client.query('COMMIT');
      return { inserted: true, superseded: superseded.rowCount ?? 0 };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  });
}

export async function storeGeneralKnowledge(deps: MemoryDeps, input: {
  question: string;
  answer: string;
  domain: string;
  llmModel?: string;
  confidence?: number;
}): Promise<void> {
  if (!deps.databaseUrl) return;
  await withClient(deps.databaseUrl, async (client) => {
    const pid = await projectId(client, deps.projectSlug);
    const fp = fingerprint(input.question);
    const conversationTopic = deps.topic || 'general_tech';
    const confidence = Math.max(40, Math.min(70, Math.round(input.confidence ?? 55)));
    const tier = trustTier('llm_general');
    await client.query(
      `INSERT INTO assistant_knowledge (project_id, topic, conversation_topic, domain, question, question_fingerprint, answer, evidence, sources, confidence, trust_label, llm_model, llm_iterations)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13)
       ON CONFLICT (project_id, question_fingerprint) DO UPDATE SET answer = EXCLUDED.answer, conversation_topic = EXCLUDED.conversation_topic, confidence = EXCLUDED.confidence, trust_label = EXCLUDED.trust_label, llm_model = EXCLUDED.llm_model, updated_at = now()
       WHERE $14::int > (${TRUST_TIER_CASE_SQL.replace(/trust_label/g, 'assistant_knowledge.trust_label')})
          OR ($14::int = (${TRUST_TIER_CASE_SQL.replace(/trust_label/g, 'assistant_knowledge.trust_label')}) AND EXCLUDED.confidence >= assistant_knowledge.confidence)`,
      [pid, input.domain, conversationTopic, input.domain, input.question, fp, input.answer, JSON.stringify([]), JSON.stringify([]), confidence, 'llm_general', input.llmModel || null, 1, tier],
    );
  });
}

export async function storeKnowledge(deps: MemoryDeps, input: {
  question: string;
  answer: string;
  domain?: string;
  evidence: unknown[];
  sources: unknown[];
  confidence: number;
  trustLabel: string;
  llmModel?: string;
  llmIterations: number;
}): Promise<void> {
  if (!deps.databaseUrl) return;
  if (input.confidence < 50) return;
  if (input.trustLabel === 'discuss_further') return;
  if (/tidak cukup informasi|belum cukup bukti|context kurang|data project terbatas|tidak punya data internal/i.test(input.answer)) return;
  if (/processed_reference_candidate|draft_domain_registry|source_batch|retrieval_policy|authority_level|```txt|###\s+.*\.(md|yaml|ts|js)/i.test(input.answer)) return;
  await withClient(deps.databaseUrl, async (client) => {
    const pid = await projectId(client, deps.projectSlug);
    const fp = fingerprint(input.question);
    const topic = topicFrom(input.question);
    const conversationTopic = deps.topic || 'unknown';
    if (topic === 'general') return;
    await client.query(
      `INSERT INTO assistant_knowledge (project_id, topic, conversation_topic, domain, question, question_fingerprint, answer, evidence, sources, confidence, trust_label, llm_model, llm_iterations)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13)
       ON CONFLICT (project_id, question_fingerprint) DO UPDATE SET answer = EXCLUDED.answer, conversation_topic = EXCLUDED.conversation_topic, evidence = EXCLUDED.evidence, sources = EXCLUDED.sources, confidence = EXCLUDED.confidence, trust_label = EXCLUDED.trust_label, llm_model = EXCLUDED.llm_model, llm_iterations = EXCLUDED.llm_iterations, updated_at = now()
       WHERE $14::int > (${TRUST_TIER_CASE_SQL.replace(/trust_label/g, 'assistant_knowledge.trust_label')})
          OR ($14::int = (${TRUST_TIER_CASE_SQL.replace(/trust_label/g, 'assistant_knowledge.trust_label')}) AND EXCLUDED.confidence >= assistant_knowledge.confidence)`,
      [pid, topic, conversationTopic, input.domain || topic, input.question, fp, input.answer, JSON.stringify(input.evidence), JSON.stringify(input.sources), input.confidence, input.trustLabel, input.llmModel || null, input.llmIterations, trustTier(input.trustLabel)],
    );
  });
}

export async function storeFeedback(deps: MemoryDeps, input: { question: string; priorAnswer?: string; feedbackType: 'challenge' | 'correction' | 'confirmation' | 'reuse' | 'reject'; signal?: string; detail?: string }): Promise<void> {
  if (!deps.databaseUrl) return;
  await withClient(deps.databaseUrl, async (client) => {
    const pid = await projectId(client, deps.projectSlug);
    await client.query('INSERT INTO assistant_feedback (project_id, conversation_topic, question, prior_answer, feedback_type, signal, detail) VALUES ($1,$2,$3,$4,$5,$6,$7)', [pid, deps.topic || 'unknown', input.question, input.priorAnswer || null, input.feedbackType, input.signal || null, input.detail || null]);
  });
}

export async function supersedeKnowledge(deps: MemoryDeps, question: string, reason: string): Promise<void> {
  if (!deps.databaseUrl) return;
  await withClient(deps.databaseUrl, async (client) => {
    const pid = await projectId(client, deps.projectSlug);
    const fp = fingerprint(question);
    await client.query("UPDATE assistant_knowledge SET status = 'superseded', updated_at = now() WHERE project_id = $1 AND question_fingerprint = $2 AND status = 'active'", [pid, fp]);
    await client.query('INSERT INTO assistant_feedback (project_id, question, feedback_type, signal, detail) VALUES ($1,$2,$3,$4,$5)', [pid, question, 'correction', 'superseded', reason]);
  });
}

export async function rejectKnowledgeById(deps: MemoryDeps, id: string, reason: string): Promise<void> {
  if (!deps.databaseUrl) return;
  await withClient(deps.databaseUrl, async (client) => {
    const pid = await projectId(client, deps.projectSlug);
    const row = await client.query<{ question: string }>("UPDATE assistant_knowledge SET status = 'rejected', updated_at = now() WHERE project_id = $1 AND id = $2 AND status = 'active' RETURNING question", [pid, id]);
    if (row.rows[0]) await client.query('INSERT INTO assistant_feedback (project_id, question, feedback_type, signal, detail) VALUES ($1,$2,$3,$4,$5)', [pid, row.rows[0].question, 'reject', 'memory_quality_gate', reason]);
  });
}

export type PruneResult = {
  expired: number;
  garbage: number;
  lowConfidence: number;
};

export async function pruneMemory(deps: MemoryDeps, options: { ttlDays?: number; minConfidence?: number; reservedTopics?: string[] } = {}): Promise<PruneResult | null> {
  if (!deps.databaseUrl) return null;
  const ttlDays = Math.max(1, options.ttlDays ?? 30);
  const minConfidence = options.minConfidence ?? 50;
  const reserved = options.reservedTopics ?? ['general'];
  return withClient(deps.databaseUrl, async (client) => {
    const pid = await projectId(client, deps.projectSlug);
    const expired = await client.query<{ count: string }>(
      `WITH updated AS (
         UPDATE assistant_knowledge SET status = 'superseded', updated_at = now()
         WHERE project_id = $1 AND status = 'active'
           AND COALESCE(updated_at, created_at) <= now() - ($2 || ' days')::interval
         RETURNING 1
       ) SELECT count(*)::text AS count FROM updated`,
      [pid, String(ttlDays)],
    );
    const garbage = await client.query<{ count: string }>(
      `WITH updated AS (
         UPDATE assistant_knowledge SET status = 'rejected', updated_at = now()
         WHERE project_id = $1 AND status = 'active' AND topic = ANY($2::text[])
         RETURNING 1
       ) SELECT count(*)::text AS count FROM updated`,
      [pid, reserved],
    );
    const lowConfidence = await client.query<{ count: string }>(
      `WITH updated AS (
         UPDATE assistant_knowledge SET status = 'rejected', updated_at = now()
         WHERE project_id = $1 AND status = 'active' AND confidence < $2
         RETURNING 1
       ) SELECT count(*)::text AS count FROM updated`,
      [pid, minConfidence],
    );
    return {
      expired: Number(expired.rows[0]?.count || 0),
      garbage: Number(garbage.rows[0]?.count || 0),
      lowConfidence: Number(lowConfidence.rows[0]?.count || 0),
    };
  });
}

export type MemoryStats = {
  totalKnowledge: number;
  activeKnowledge: number;
  supersededKnowledge: number;
  rejectedKnowledge: number;
  totalFeedback: number;
  feedbackByType: Record<string, number>;
  topTopics: Array<{ topic: string; count: number; reuseTotal: number }>;
  recent: Array<{ topic: string; question: string; verdict: string; confidence: number; reusedCount: number; createdAt: string }>;
};

export async function memoryStats(deps: MemoryDeps, options: { limit?: number; topicFilter?: string } = {}): Promise<MemoryStats | null> {
  if (!deps.databaseUrl) return null;
  const limit = Math.min(20, Math.max(1, options.limit || 5));
  return withClient(deps.databaseUrl, async (client) => {
    const pid = await projectId(client, deps.projectSlug);
    const totals = await client.query<{ total: string; active: string; superseded: string; rejected: string }>(
      `SELECT count(*)::text AS total,
              count(*) FILTER (WHERE status = 'active')::text AS active,
              count(*) FILTER (WHERE status = 'superseded')::text AS superseded,
              count(*) FILTER (WHERE status = 'rejected')::text AS rejected
       FROM assistant_knowledge WHERE project_id = $1`,
      [pid],
    );
    const feedback = await client.query<{ feedback_type: string; total: string }>(
      `SELECT feedback_type, count(*)::text AS total FROM assistant_feedback WHERE project_id = $1 GROUP BY feedback_type ORDER BY total DESC`,
      [pid],
    );
    const topics = await client.query<{ topic: string; count: string; reuse_total: string }>(
      `SELECT topic, count(*)::text AS count, COALESCE(sum(reused_count),0)::text AS reuse_total
       FROM assistant_knowledge WHERE project_id = $1 AND status = 'active' GROUP BY topic ORDER BY count DESC, reuse_total DESC LIMIT 8`,
      [pid],
    );
    const recentParams: unknown[] = [pid];
    let recentSql = `SELECT topic, question, trust_label, confidence, reused_count, created_at FROM assistant_knowledge WHERE project_id = $1 AND status = 'active'`;
    if (options.topicFilter) {
      recentParams.push(options.topicFilter);
      recentSql += ' AND topic = $2';
    }
    recentParams.push(limit);
    recentSql += ` ORDER BY updated_at DESC NULLS LAST, created_at DESC LIMIT $${recentParams.length}`;
    const recent = await client.query<{ topic: string; question: string; trust_label: string; confidence: string; reused_count: number; created_at: string }>(recentSql, recentParams);
    const totalsRow = totals.rows[0];
    const totalFeedback = feedback.rows.reduce((acc, row) => acc + Number(row.total), 0);
    const feedbackByType: Record<string, number> = {};
    for (const row of feedback.rows) feedbackByType[row.feedback_type] = Number(row.total);
    return {
      totalKnowledge: Number(totalsRow?.total || 0),
      activeKnowledge: Number(totalsRow?.active || 0),
      supersededKnowledge: Number(totalsRow?.superseded || 0),
      rejectedKnowledge: Number(totalsRow?.rejected || 0),
      totalFeedback,
      feedbackByType,
      topTopics: topics.rows.map((row) => ({ topic: row.topic, count: Number(row.count), reuseTotal: Number(row.reuse_total) })),
      recent: recent.rows.map((row) => ({
        topic: row.topic,
        question: row.question.slice(0, 200),
        verdict: row.trust_label,
        confidence: Number(row.confidence),
        reusedCount: Number(row.reused_count),
        createdAt: typeof row.created_at === 'string' ? row.created_at : new Date(row.created_at).toISOString(),
      })),
    };
  });
}

export type KnowledgeSearchResult = {
  id: string;
  question: string;
  answer: string;
  topic: string;
  domain: string | null;
  confidence: number;
  trust_label: string;
  status: string;
  created_at: string;
};

export async function searchKnowledge(deps: MemoryDeps, query: string, limit = 10): Promise<KnowledgeSearchResult[]> {
  if (!deps.databaseUrl || !query.trim()) return [];
  return withClient(deps.databaseUrl, async (client) => {
    const pid = await projectId(client, deps.projectSlug);
    const searchTerms = query.toLowerCase().split(/\s+/).filter(t => t.length > 2).slice(0, 5);
    if (searchTerms.length === 0) return [];
    const likePatterns = searchTerms.map(t => `%${t}%`);
    const conditions = likePatterns.map((_, i) => `(LOWER(question) LIKE $${i + 2} OR LOWER(answer) LIKE $${i + 2})`).join(' OR ');
    const rows = await client.query<KnowledgeSearchResult>(
      `SELECT id, question, answer, topic, domain, confidence::int, trust_label, status, created_at
       FROM assistant_knowledge
       WHERE project_id = $1 AND status = 'active' AND (${conditions})
       ORDER BY confidence DESC, reused_count DESC, created_at DESC
       LIMIT ${Math.min(limit, 20)}`,
      [pid, ...likePatterns],
    );
    return rows.rows;
  });
}

export type MemoryAnalytics = {
  generatedAt: string;
  projectSlug: string;
  totals: { total: number; active: number; superseded: number; rejected: number };
  coverageByTopic: Array<{ topic: string; count: number; reuseTotal: number; avgConfidence: number }>;
  confidenceBuckets: Array<{ bucket: string; count: number }>;
  sourceMix: Array<{ sourceType: string; count: number }>;
  trustLabelMix: Array<{ trustLabel: string; count: number; avgConfidence: number }>;
  riskMix: Array<{ risk: string; count: number }>;
  reuse: { reusedRows: number; totalReuse: number };
  topReused: Array<{ topic: string; question: string; trustLabel: string; confidence: number; reusedCount: number }>;
  challenges: { total: number; superseded: number };
  llmGeneralRatio: number;
};

export async function memoryAnalytics(deps: MemoryDeps): Promise<MemoryAnalytics | null> {
  if (!deps.databaseUrl) return null;
  return withClient(deps.databaseUrl, async (client) => {
    const pid = await projectId(client, deps.projectSlug);
    const totals = await client.query<{ total: string; active: string; superseded: string; rejected: string }>(
      `SELECT count(*)::text AS total,
              count(*) FILTER (WHERE status = 'active')::text AS active,
              count(*) FILTER (WHERE status = 'superseded')::text AS superseded,
              count(*) FILTER (WHERE status = 'rejected')::text AS rejected
       FROM assistant_knowledge WHERE project_id = $1`,
      [pid],
    );
    const coverage = await client.query<{ topic: string; count: string; reuse_total: string; avg_conf: string }>(
      `SELECT topic, count(*)::text AS count, COALESCE(sum(reused_count),0)::text AS reuse_total, COALESCE(avg(confidence),0)::text AS avg_conf
       FROM assistant_knowledge WHERE project_id = $1 AND status = 'active' GROUP BY topic ORDER BY count DESC`,
      [pid],
    );
    const buckets = await client.query<{ bucket: string; count: string }>(
      `SELECT CASE
                WHEN confidence < 41 THEN '0-40'
                WHEN confidence < 61 THEN '41-60'
                WHEN confidence < 81 THEN '61-80'
                ELSE '81-100' END AS bucket,
              count(*)::text AS count
       FROM assistant_knowledge WHERE project_id = $1 AND status = 'active' GROUP BY bucket ORDER BY bucket`,
      [pid],
    );
    const sources = await client.query<{ source_type: string; count: string }>(
      `SELECT CASE
                WHEN trust_label IN ('canonical', 'code') THEN 'canonical_code'
                WHEN trust_label IN ('curated', 'usable') THEN 'curated_usable'
                WHEN trust_label IN ('governance', 'metadata_index') THEN 'metadata_index'
                WHEN trust_label = 'llm_general' THEN 'llm_general'
                WHEN trust_label = 'needs_review' THEN 'needs_review'
                ELSE 'other'
              END AS source_type,
              count(*)::text AS count
       FROM assistant_knowledge WHERE project_id = $1 AND status = 'active' GROUP BY source_type ORDER BY count DESC`,
      [pid],
    );
    const trustLabels = await client.query<{ trust_label: string; count: string; avg_conf: string }>(
      `SELECT trust_label, count(*)::text AS count, COALESCE(avg(confidence),0)::text AS avg_conf
       FROM assistant_knowledge WHERE project_id = $1 AND status = 'active' GROUP BY trust_label ORDER BY count DESC`,
      [pid],
    );
    const reuse = await client.query<{ reused_rows: string; total_reuse: string }>(
      `SELECT count(*) FILTER (WHERE reused_count > 0)::text AS reused_rows, COALESCE(sum(reused_count),0)::text AS total_reuse
       FROM assistant_knowledge WHERE project_id = $1 AND status = 'active'`,
      [pid],
    );
    const topReuse = await client.query<{ topic: string; question: string; trust_label: string; confidence: string; reused_count: number }>(
      `SELECT topic, question, trust_label, confidence, reused_count
       FROM assistant_knowledge
       WHERE project_id = $1 AND status = 'active' AND reused_count > 0
       ORDER BY reused_count DESC, confidence DESC
       LIMIT 8`,
      [pid],
    );
    const challenges = await client.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM assistant_feedback WHERE project_id = $1 AND feedback_type = 'challenge'`,
      [pid],
    );
    const activeCount = Number(totals.rows[0]?.active || 0);
    const llmGeneralCount = Number(sources.rows.find((r) => r.source_type === 'llm_general')?.count || 0);
    const riskAgg: Record<string, number> = { low: 0, medium: 0, high: 0, critical: 0 };
    for (const row of coverage.rows) {
      const avg = Number(row.avg_conf);
      const risk = avg >= 80 ? 'low' : avg >= 60 ? 'medium' : avg >= 40 ? 'high' : 'critical';
      riskAgg[risk] += Number(row.count);
    }
    return {
      generatedAt: new Date().toISOString(),
      projectSlug: deps.projectSlug,
      totals: {
        total: Number(totals.rows[0]?.total || 0),
        active: activeCount,
        superseded: Number(totals.rows[0]?.superseded || 0),
        rejected: Number(totals.rows[0]?.rejected || 0),
      },
      coverageByTopic: coverage.rows.map((row) => ({ topic: row.topic, count: Number(row.count), reuseTotal: Number(row.reuse_total), avgConfidence: Math.round(Number(row.avg_conf)) })),
      confidenceBuckets: buckets.rows.map((row) => ({ bucket: row.bucket, count: Number(row.count) })),
      sourceMix: sources.rows.map((row) => ({ sourceType: row.source_type, count: Number(row.count) })),
      trustLabelMix: trustLabels.rows.map((row) => ({ trustLabel: row.trust_label, count: Number(row.count), avgConfidence: Math.round(Number(row.avg_conf)) })),
      riskMix: Object.entries(riskAgg).map(([risk, count]) => ({ risk, count })),
      reuse: { reusedRows: Number(reuse.rows[0]?.reused_rows || 0), totalReuse: Number(reuse.rows[0]?.total_reuse || 0) },
      topReused: topReuse.rows.map((row) => ({ topic: row.topic, question: row.question.slice(0, 90), trustLabel: row.trust_label, confidence: Number(row.confidence), reusedCount: Number(row.reused_count) })),
      challenges: { total: Number(challenges.rows[0]?.total || 0), superseded: Number(totals.rows[0]?.superseded || 0) },
      llmGeneralRatio: activeCount > 0 ? Math.round((llmGeneralCount / activeCount) * 100) : 0,
    };
  });
}

export type MemoryGraphNode = {
  id: string;
  label: string;
  kind: 'knowledge' | 'question' | 'answer' | 'topic' | 'trust' | 'feedback';
  title?: string;
  meta?: Record<string, string | number | boolean | null>;
};

export type MemoryGraphEdge = {
  id: string;
  source: string;
  target: string;
  label: string;
};

export type MemoryGraph = {
  generatedAt: string;
  projectSlug: string;
  limit: number;
  nodes: MemoryGraphNode[];
  edges: MemoryGraphEdge[];
  stats: { knowledgeRows: number; feedbackRows: number };
};

function shortNodeLabel(text: string, limit = 42): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > limit ? clean.slice(0, limit - 1) + '…' : clean;
}

function addNodeOnce(map: Map<string, MemoryGraphNode>, node: MemoryGraphNode): void {
  if (!map.has(node.id)) map.set(node.id, node);
}

export async function memoryGraph(deps: MemoryDeps, options: { limit?: number } = {}): Promise<MemoryGraph | null> {
  if (!deps.databaseUrl) return null;
  const limit = Math.max(1, Math.min(100, Math.floor(options.limit || 60)));
  return withClient(deps.databaseUrl, async (client) => {
    const pid = await projectId(client, deps.projectSlug);
    const knowledge = await client.query<{
      id: string;
      topic: string;
      conversation_topic: string | null;
      domain: string | null;
      question: string;
      answer: string;
      confidence: string;
      trust_label: string;
      llm_model: string | null;
      llm_iterations: number;
      reused_count: number;
      status: string;
      sources: unknown;
      created_at: string;
      updated_at: string | null;
    }>(
      `SELECT id, topic, conversation_topic, domain, question, answer, confidence, trust_label,
              llm_model, llm_iterations, reused_count, status, sources, created_at, updated_at
       FROM assistant_knowledge
       WHERE project_id = $1
       ORDER BY COALESCE(updated_at, created_at) DESC
       LIMIT $2`,
      [pid, limit],
    );
    const feedback = await client.query<{
      id: string;
      knowledge_id: string | null;
      question: string;
      feedback_type: string;
      signal: string | null;
      created_at: string;
    }>(
      `SELECT id, knowledge_id, question, feedback_type, signal, created_at
       FROM assistant_feedback
       WHERE project_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [pid, Math.min(limit, 50)],
    );

    const nodes = new Map<string, MemoryGraphNode>();
    const edges: MemoryGraphEdge[] = [];
    const knowledgeByQuestion = new Map<string, string>();

    for (const row of knowledge.rows) {
      const kId = `k:${row.id}`;
      const qId = `q:${row.id}`;
      const aId = `a:${row.id}`;
      const topicId = `topic:${row.topic || 'unknown'}`;
      const trustId = `trust:${row.trust_label || 'unknown'}`;
      const confidence = Number(row.confidence);
      knowledgeByQuestion.set(row.question.toLowerCase().replace(/\s+/g, ' ').trim(), kId);

      addNodeOnce(nodes, { id: topicId, label: row.topic || 'unknown', kind: 'topic' });
      addNodeOnce(nodes, { id: trustId, label: row.trust_label || 'unknown', kind: 'trust' });
      addNodeOnce(nodes, { id: qId, label: shortNodeLabel(row.question), kind: 'question', title: row.question });
      addNodeOnce(nodes, { id: aId, label: shortNodeLabel(row.answer), kind: 'answer', title: row.answer });
      addNodeOnce(nodes, {
        id: kId,
        label: shortNodeLabel(row.domain || row.topic || row.trust_label || 'memory'),
        kind: 'knowledge',
        title: row.question,
        meta: {
          confidence,
          status: row.status,
          topic: row.topic || 'unknown',
          trustLabel: row.trust_label || 'unverified',
          reusedCount: row.reused_count,
          llmIterations: row.llm_iterations,
          llmModel: row.llm_model,
          createdAt: typeof row.created_at === 'string' ? row.created_at : new Date(row.created_at).toISOString(),
        },
      });

      edges.push({ id: `e:${qId}:${kId}`, source: qId, target: kId, label: 'ASKED' });
      edges.push({ id: `e:${kId}:${aId}`, source: kId, target: aId, label: 'ANSWERED' });
      edges.push({ id: `e:${kId}:${topicId}`, source: kId, target: topicId, label: 'TOPIC' });
      edges.push({ id: `e:${kId}:${trustId}`, source: kId, target: trustId, label: 'TRUST' });
    }

    for (const row of feedback.rows) {
      const fId = `f:${row.id}`;
      const target = row.knowledge_id ? `k:${row.knowledge_id}` : knowledgeByQuestion.get(row.question.toLowerCase().replace(/\s+/g, ' ').trim());
      addNodeOnce(nodes, {
        id: fId,
        label: shortNodeLabel(row.feedback_type + (row.signal ? `:${row.signal}` : ''), 36),
        kind: 'feedback',
        title: row.question,
        meta: { feedbackType: row.feedback_type, signal: row.signal, createdAt: typeof row.created_at === 'string' ? row.created_at : new Date(row.created_at).toISOString() },
      });
      if (target && nodes.has(target)) edges.push({ id: `e:${fId}:${target}`, source: fId, target, label: 'FEEDBACK' });
    }

    return {
      generatedAt: new Date().toISOString(),
      projectSlug: deps.projectSlug,
      limit,
      nodes: [...nodes.values()],
      edges,
      stats: { knowledgeRows: knowledge.rows.length, feedbackRows: feedback.rows.length },
    };
  });
}

export function formatMemoryStats(stats: MemoryStats | null, projectSlug: string) {
  if (!stats) return [
    'HERMES MEMORY (offline)',
    '----------------------------',
    `Project   : ${projectSlug}`,
    'Status    : DB unavailable. Pastikan HERMES_DATABASE_URL terisi.',
  ].join('\n');
  const lines = [
    'HERMES MEMORY',
    '----------------------------',
    `Project       : ${projectSlug}`,
    `Knowledge     : total=${stats.totalKnowledge} active=${stats.activeKnowledge} superseded=${stats.supersededKnowledge} rejected=${stats.rejectedKnowledge}`,
    `Feedback      : total=${stats.totalFeedback}` + (stats.totalFeedback ? ` (${Object.entries(stats.feedbackByType).map(([k, v]) => `${k}=${v}`).join(', ')})` : ''),
    '',
    'Top topics:',
    ...(stats.topTopics.length ? stats.topTopics.map((row) => `- ${row.topic}: ${row.count} entries, ${row.reuseTotal} reuse`) : ['- belum ada knowledge tersimpan']),
    '',
    'Recent answers:',
    ...(stats.recent.length ? stats.recent.map((row) => `- [${row.topic}] ${row.question} (verdict=${row.verdict}, conf=${row.confidence}%, reuse=${row.reusedCount}, ${row.createdAt.slice(0, 16).replace('T', ' ')})`) : ['- belum ada knowledge tersimpan']),
  ];
  return lines.join('\n');
}

