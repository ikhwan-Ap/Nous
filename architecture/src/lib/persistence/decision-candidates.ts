import { createHash, randomUUID } from 'crypto';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { getPool, resolveProjectId, toIso } from './executor-persistence-internal.js';
import { loadFeedbackState } from '../composer/feedback-loop.js';
import { redactSecrets } from '../security/redaction.js';

export type CandidateType = 'rule' | 'decision_note' | 'workflow_preference' | 'evidence_note' | 'supersession';
export type CandidateScope = 'global' | 'workspace' | 'project';
export type CandidateStatus = 'draft' | 'pending_pm' | 'approved' | 'rejected' | 'deferred' | 'superseded';
export type CandidateHealth = 'active' | 'stale' | 'contradicted' | 'superseded' | 'retired';
export type ResolutionKind = 'new' | 'duplicate' | 'update' | 'conflict' | 'supersede' | 'obsolete';

export type SourceRef = {
  kind: 'chat' | 'artifact' | 'memory' | 'decision' | 'file' | 'critic' | 'explicit';
  id?: string;
  path?: string;
  quote?: string;
  createdAt?: string;
};

export type CandidateResolution = {
  kind: ResolutionKind;
  targetIds: string[];
  previousSummary?: string;
  why: string;
  newestApprovedWins: boolean;
  shouldSurfacePriorContext: boolean;
};

export type DecisionCandidate = {
  id: string;
  type: CandidateType;
  scope: CandidateScope;
  projectSlug: string | null;
  title: string;
  summary: string;
  content: string;
  proposedAction: string;
  status: CandidateStatus;
  health: CandidateHealth;
  resolution: CandidateResolution;
  sourceRefs: SourceRef[];
  relatedRuleIds: string[];
  relatedDecisionIds: string[];
  supersedesIds: string[];
  supersededById: string | null;
  confidence: number;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  approvedAt: string | null;
};

type CandidateInput = {
  text: string;
  sourceKind?: SourceRef['kind'];
  sourceId?: string;
  scope?: CandidateScope;
  projectSlug?: string;
  type?: CandidateType;
};

const STRONG_SIGNALS = /\b(harusnya|yang benar|jangan|kalau .+ harus|sebelumnya salah|terlalu rigid|source of truth|replaces?|mengganti|supersede|approve this|jadikan rule)\b/i;
const WEAK_SIGNALS = /\b(mungkin|kayaknya|brainstorm|coba|sementara|workaround)\b/i;

function normalizeText(text: string): string {
  return text.toLowerCase().replace(/`[^`]+`/g, '`code`').replace(/\s+/g, ' ').trim();
}

function fingerprint(parts: string[]): string {
  return createHash('sha256').update(parts.map(normalizeText).join('\n')).digest('hex').slice(0, 16);
}

function inferType(text: string, explicit?: CandidateType): CandidateType {
  if (explicit) return explicit;
  if (/\b(rule|jangan|harus|always|never)\b/i.test(text)) return 'rule';
  if (/\b(workflow|cara kerja|preference|preferensi|planning|execute)\b/i.test(text)) return 'workflow_preference';
  if (/\b(artifact|evidence|bukti|source of truth)\b/i.test(text)) return 'evidence_note';
  if (/\b(replace|replaces|supersede|mengganti|retire)\b/i.test(text)) return 'supersession';
  return 'decision_note';
}

function inferAction(type: CandidateType, text: string): string {
  if (type === 'rule') return `Apply future behavior: ${text.slice(0, 240)}`;
  if (type === 'supersession') return `Supersede or retire prior item: ${text.slice(0, 240)}`;
  return `Persist decision context: ${text.slice(0, 240)}`;
}

function rowToCandidate(row: any): DecisionCandidate {
  return {
    id: row.id,
    type: row.type,
    scope: row.scope,
    projectSlug: row.project_slug ?? null,
    title: row.title,
    summary: row.summary,
    content: row.content ?? '',
    proposedAction: row.proposed_action ?? '',
    status: row.status,
    health: row.health,
    resolution: {
      kind: row.resolution_kind,
      targetIds: row.resolution_target_ids ?? [],
      previousSummary: row.resolution_previous_summary ?? undefined,
      why: row.resolution_why ?? '',
      newestApprovedWins: row.newest_approved_wins !== false,
      shouldSurfacePriorContext: row.surface_prior_context !== false,
    },
    sourceRefs: row.source_refs ?? [],
    relatedRuleIds: row.related_rule_ids ?? [],
    relatedDecisionIds: row.related_decision_ids ?? [],
    supersedesIds: row.supersedes_ids ?? [],
    supersededById: row.superseded_by_id ?? null,
    confidence: Number(row.confidence ?? 0),
    metadata: row.metadata ?? {},
    createdAt: toIso(row.created_at) || '',
    updatedAt: toIso(row.updated_at) || '',
    approvedAt: row.approved_at ? toIso(row.approved_at) : null,
  };
}

export function detectDecisionCandidate(input: CandidateInput): { detected: boolean; candidate?: Omit<DecisionCandidate, 'createdAt' | 'updatedAt' | 'approvedAt'>; reason: string } {
  const text = input.text.trim();
  if (!text) return { detected: false, reason: 'empty_text' };
  if (!STRONG_SIGNALS.test(text) && WEAK_SIGNALS.test(text)) return { detected: false, reason: 'weak_or_temporary_signal' };
  if (!STRONG_SIGNALS.test(text) && text.length < 80) return { detected: false, reason: 'no_repeatable_decision_signal' };
  const scope = input.scope ?? (input.projectSlug ? 'project' : 'workspace');
  const type = inferType(text, input.type);
  const now = new Date().toISOString();
  const id = `dc_${fingerprint([scope, input.projectSlug ?? '', type, text])}`;
  const { redacted, hits } = redactSecrets(text);
  const summary = redacted.replace(/\s+/g, ' ').trim().slice(0, 500);
  return {
    detected: true,
    reason: 'candidate_signal_detected',
    candidate: {
      id,
      type,
      scope,
      projectSlug: scope === 'project' ? input.projectSlug ?? null : null,
      title: summary.split(/[.!?\n]/)[0].trim().slice(0, 120) || `${type} candidate`,
      summary,
      content: summary,
      proposedAction: inferAction(type, summary),
      status: 'draft',
      health: 'active',
      resolution: { kind: 'new', targetIds: [], why: 'No resolver run yet.', newestApprovedWins: true, shouldSurfacePriorContext: true },
      sourceRefs: [{ kind: input.sourceKind ?? 'chat', id: input.sourceId, createdAt: now }],
      relatedRuleIds: [],
      relatedDecisionIds: [],
      supersedesIds: [],
      supersededById: null,
      confidence: STRONG_SIGNALS.test(text) ? 0.85 : 0.55,
      metadata: {
        detector: 'phase6',
        signal: STRONG_SIGNALS.test(text) ? 'strong' : 'inferred',
        sourceByteLength: Buffer.byteLength(text),
        sourceDigest: createHash('sha256').update(text).digest('hex'),
        redactionHits: hits,
      },
    },
  };
}

export function resolveDecisionCandidate(candidate: Pick<DecisionCandidate, 'id' | 'type' | 'scope' | 'projectSlug' | 'summary' | 'content'>, existing: Array<Pick<DecisionCandidate, 'id' | 'type' | 'scope' | 'projectSlug' | 'summary' | 'content' | 'status' | 'health'>>): CandidateResolution {
  const sameScope = existing.filter((item) => item.id !== candidate.id && item.type === candidate.type && item.scope === candidate.scope && item.projectSlug === candidate.projectSlug);
  const normalized = normalizeText(candidate.content || candidate.summary);
  const exact = sameScope.find((item) => normalizeText(item.content || item.summary) === normalized);
  if (exact) return { kind: 'duplicate', targetIds: [exact.id], previousSummary: exact.summary, why: 'Same scope/type/content already captured.', newestApprovedWins: true, shouldSurfacePriorContext: true };
  const overlap = sameScope.find((item) => {
    const words = new Set(normalized.split(/\W+/).filter((w) => w.length > 4));
    const oldWords = new Set(normalizeText(item.content || item.summary).split(/\W+/).filter((w) => w.length > 4));
    const hits = [...words].filter((w) => oldWords.has(w)).length;
    return hits >= Math.min(8, Math.max(3, Math.floor(words.size * 0.35)));
  });
  if (!overlap) return { kind: 'new', targetIds: [], why: 'No strong prior match in same scope/type.', newestApprovedWins: true, shouldSurfacePriorContext: true };
  if (overlap.health === 'retired' || overlap.health === 'stale') return { kind: 'obsolete', targetIds: [overlap.id], previousSummary: overlap.summary, why: 'Related item is already retired/stale.', newestApprovedWins: true, shouldSurfacePriorContext: false };
  if (/\b(jangan|not|bukan|salah|conflict|contradict)\b/i.test(candidate.content)) return { kind: 'conflict', targetIds: [overlap.id], previousSummary: overlap.summary, why: 'Candidate appears to contradict a related item.', newestApprovedWins: true, shouldSurfacePriorContext: true };
  if (/\b(replace|supersede|mengganti|retire)\b/i.test(candidate.content)) return { kind: 'supersede', targetIds: [overlap.id], previousSummary: overlap.summary, why: 'Candidate explicitly replaces a related item.', newestApprovedWins: true, shouldSurfacePriorContext: true };
  return { kind: 'update', targetIds: [overlap.id], previousSummary: overlap.summary, why: 'Candidate overlaps prior item and likely updates it.', newestApprovedWins: true, shouldSurfacePriorContext: true };
}

async function candidateRows(projectSlug: string, status?: string, limit = 50): Promise<DecisionCandidate[]> {
  const pool = await getPool();
  if (!pool) throw new Error('HERMES_DATABASE_URL not set');
  const client = await (pool as any).connect();
  try {
    const params: any[] = [limit, projectSlug];
    let where = 'WHERE (scope <> \'project\' OR project_slug = $2)';
    if (status) { where += ' AND status = $3'; params.push(status); }
    const { rows } = await client.query(
      `SELECT * FROM decision_candidates ${where}
       ORDER BY updated_at DESC LIMIT $1`,
      params,
    );
    return rows.map(rowToCandidate);
  } finally {
    client.release();
  }
}

export async function listDecisionCandidates(opts: { projectSlug: string; status?: string; limit?: number }): Promise<DecisionCandidate[]> {
  return candidateRows(opts.projectSlug, opts.status, Math.max(1, Math.min(200, opts.limit ?? 50)));
}

export async function getDecisionCandidate(id: string): Promise<DecisionCandidate | null> {
  const pool = await getPool();
  if (!pool) throw new Error('HERMES_DATABASE_URL not set');
  const client = await (pool as any).connect();
  try {
    const { rows } = await client.query('SELECT * FROM decision_candidates WHERE id = $1', [id]);
    return rows[0] ? rowToCandidate(rows[0]) : null;
  } finally {
    client.release();
  }
}

export function projectDecisionCandidateForStorage(candidate: Omit<DecisionCandidate, 'createdAt' | 'updatedAt' | 'approvedAt'>): Omit<DecisionCandidate, 'createdAt' | 'updatedAt' | 'approvedAt'> {
  const title = redactSecrets(candidate.title).redacted.replace(/\s+/g, ' ').trim().slice(0, 120);
  const summary = redactSecrets(candidate.summary || candidate.content).redacted.replace(/\s+/g, ' ').trim().slice(0, 500);
  const proposedAction = redactSecrets(candidate.proposedAction).redacted.replace(/\s+/g, ' ').trim().slice(0, 240);
  return {
    ...candidate,
    title,
    summary,
    content: summary,
    proposedAction,
    sourceRefs: candidate.sourceRefs.map(({ kind, id, createdAt }) => ({
      kind,
      ...(id ? { id } : {}),
      ...(createdAt ? { createdAt } : {}),
    })),
  };
}

export async function saveDecisionCandidate(candidate: Omit<DecisionCandidate, 'createdAt' | 'updatedAt' | 'approvedAt'>): Promise<DecisionCandidate> {
  const stored = projectDecisionCandidateForStorage(candidate);
  const pool = await getPool();
  if (!pool) throw new Error('HERMES_DATABASE_URL not set');
  const client = await (pool as any).connect();
  try {
    const projectId = stored.scope === 'project' && stored.projectSlug ? await resolveProjectId(client, stored.projectSlug) : null;
    const { rows } = await client.query(
      `INSERT INTO decision_candidates (id, type, scope, project_id, project_slug, title, summary, content, proposed_action, status, health, resolution_kind, resolution_target_ids, resolution_previous_summary, resolution_why, newest_approved_wins, surface_prior_context, source_refs, related_rule_ids, related_decision_ids, supersedes_ids, superseded_by_id, confidence, metadata, idempotency_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)
       ON CONFLICT (id) DO UPDATE SET title=EXCLUDED.title, summary=EXCLUDED.summary, content=EXCLUDED.content, proposed_action=EXCLUDED.proposed_action, status=EXCLUDED.status, health=EXCLUDED.health, resolution_kind=EXCLUDED.resolution_kind, resolution_target_ids=EXCLUDED.resolution_target_ids, resolution_previous_summary=EXCLUDED.resolution_previous_summary, resolution_why=EXCLUDED.resolution_why, source_refs=EXCLUDED.source_refs, confidence=EXCLUDED.confidence, metadata=EXCLUDED.metadata, updated_at=now()
       RETURNING *`,
      [stored.id, stored.type, stored.scope, projectId, stored.projectSlug, stored.title, stored.summary, stored.content, stored.proposedAction, stored.status, stored.health, stored.resolution.kind, JSON.stringify(stored.resolution.targetIds), stored.resolution.previousSummary ?? null, stored.resolution.why, stored.resolution.newestApprovedWins, stored.resolution.shouldSurfacePriorContext, JSON.stringify(stored.sourceRefs), JSON.stringify(stored.relatedRuleIds), JSON.stringify(stored.relatedDecisionIds), JSON.stringify(stored.supersedesIds), stored.supersededById, stored.confidence, JSON.stringify(stored.metadata), stored.id],
    );
    return rowToCandidate(rows[0]);
  } finally {
    client.release();
  }
}

export async function detectAndSaveDecisionCandidate(input: CandidateInput): Promise<{ detected: boolean; candidate?: DecisionCandidate; resolution?: CandidateResolution; reason: string }> {
  const detected = detectDecisionCandidate(input);
  if (!detected.detected || !detected.candidate) return { detected: false, reason: detected.reason };
  const existing = await listDecisionCandidates({ projectSlug: input.projectSlug ?? '', limit: 200 }).catch(() => []);
  const resolution = resolveDecisionCandidate(detected.candidate, existing);
  const candidate = await saveDecisionCandidate({ ...detected.candidate, status: 'pending_pm', resolution, supersedesIds: resolution.kind === 'supersede' ? resolution.targetIds : [] });
  return { detected: true, candidate, resolution, reason: detected.reason };
}

export async function updateDecisionCandidateStatus(id: string, action: 'approve_new' | 'approve_update' | 'approve_supersede' | 'reject' | 'defer' | 'retire', reviewedBy: string): Promise<DecisionCandidate> {
  const pool = await getPool();
  if (!pool) throw new Error('HERMES_DATABASE_URL not set');
  const client = await (pool as any).connect();
  try {
    await client.query('BEGIN');
    const current = await client.query('SELECT * FROM decision_candidates WHERE id = $1 FOR UPDATE', [id]);
    if (!current.rows[0]) throw new Error('candidate not found');
    const row = current.rows[0];
    const approved = action.startsWith('approve');
    const status = approved ? 'approved' : action === 'reject' ? 'rejected' : action === 'defer' ? 'deferred' : row.status;
    const health = action === 'retire' ? 'retired' : row.health;
    if (action === 'approve_supersede') {
      for (const targetId of row.resolution_target_ids ?? []) {
        await client.query('UPDATE decision_candidates SET status=$1, health=$2, superseded_by_id=$3, updated_at=now() WHERE id=$4', ['superseded', 'superseded', id, targetId]);
      }
    }
    const result = await client.query(
      `UPDATE decision_candidates
       SET status=$2, health=$3, approved_by=CASE WHEN $4 THEN $5 ELSE approved_by END, approved_at=CASE WHEN $4 THEN now() ELSE approved_at END, rejected_by=CASE WHEN $2 = 'rejected' THEN $5 ELSE rejected_by END, rejected_at=CASE WHEN $2 = 'rejected' THEN now() ELSE rejected_at END, updated_at=now()
       WHERE id=$1 RETURNING *`,
      [id, status, health, approved, reviewedBy],
    );
    await client.query('COMMIT');
    return rowToCandidate(result.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function editDecisionCandidate(id: string, patch: { title?: string; summary?: string; proposedAction?: string }): Promise<DecisionCandidate> {
  const title = patch.title === undefined ? null : redactSecrets(patch.title).redacted.replace(/\s+/g, ' ').trim().slice(0, 120);
  const summaryInput = patch.summary;
  const summary = summaryInput === undefined ? null : redactSecrets(summaryInput).redacted.replace(/\s+/g, ' ').trim().slice(0, 500);
  const proposedAction = patch.proposedAction === undefined ? null : redactSecrets(patch.proposedAction).redacted.replace(/\s+/g, ' ').trim().slice(0, 240);
  const pool = await getPool();
  if (!pool) throw new Error('HERMES_DATABASE_URL not set');
  const client = await (pool as any).connect();
  try {
    const { rows } = await client.query(
      `UPDATE decision_candidates SET title=COALESCE($2,title), summary=COALESCE($3,summary), content=COALESCE($3,content), proposed_action=COALESCE($4,proposed_action), updated_at=now() WHERE id=$1 RETURNING *`,
      [id, title, summary, proposedAction],
    );
    if (!rows[0]) throw new Error('candidate not found');
    return rowToCandidate(rows[0]);
  } finally {
    client.release();
  }
}

export async function linkDecisionCandidateArtifact(candidateId: string, artifactId: string, relation = 'source'): Promise<{ linked: boolean }> {
  const pool = await getPool();
  if (!pool) throw new Error('HERMES_DATABASE_URL not set');
  const client = await (pool as any).connect();
  try {
    const { rowCount } = await client.query('SELECT 1 FROM decision_candidates WHERE id = $1', [candidateId]);
    if (!rowCount) throw new Error('candidate not found');
    await client.query(
      `INSERT INTO decision_candidate_artifacts (candidate_id, artifact_id, relation)
       VALUES ($1, $2, $3)
       ON CONFLICT (candidate_id, artifact_id, relation) DO NOTHING`,
      [candidateId, artifactId, relation],
    );
    return { linked: true };
  } finally {
    client.release();
  }
}

export function projectLegacyRuleCandidate(file: string, raw: string): Omit<DecisionCandidate, 'createdAt' | 'updatedAt' | 'approvedAt'> {
  if (!/^[A-Za-z0-9._-]+\.md$/.test(file)) throw new Error('invalid legacy rule filename');
  const { redacted, hits } = redactSecrets(raw);
  const summary = redacted.replace(/\s+/g, ' ').trim().slice(0, 500);
  return {
    id: `dc_${fingerprint(['legacy-rule-file', file])}`,
    type: 'rule',
    scope: 'workspace',
    projectSlug: null,
    title: file.replace(/\.md$/, ''),
    summary,
    content: summary,
    proposedAction: 'Preserve approved legacy rule file.',
    status: 'approved',
    health: 'active',
    resolution: { kind: 'new', targetIds: [], why: 'Migrated from config/rules legacy file.', newestApprovedWins: true, shouldSurfacePriorContext: true },
    sourceRefs: [{ kind: 'file' }],
    relatedRuleIds: [],
    relatedDecisionIds: [],
    supersedesIds: [],
    supersededById: null,
    confidence: 0.8,
    metadata: {
      legacyRuleFile: file,
      sourcePath: `config/rules/${file}`,
      sourceByteLength: Buffer.byteLength(raw),
      sourceDigest: createHash('sha256').update(raw).digest('hex'),
      redactionHits: hits,
    },
  };
}

export async function migrateLegacyFeedbackCandidates(hermesRoot: string, projectSlug: string): Promise<{ migrated: number; skipped: number }> {
  let state: { proposals: any[] } = { proposals: [] };
  try { state = loadFeedbackState(hermesRoot); } catch { /* file missing or corrupt — continue with empty */ }
  const rulesDir = join(hermesRoot, 'config', 'rules');
  const items: Array<Omit<DecisionCandidate, 'createdAt' | 'updatedAt' | 'approvedAt'>> = [];
  for (const proposal of state.proposals) {
    items.push({
      id: `dc_${fingerprint(['legacy-proposal', proposal.id])}`,
      type: 'rule',
      scope: 'workspace',
      projectSlug: null,
      title: proposal.title,
      summary: proposal.description,
      content: proposal.description,
      proposedAction: proposal.action,
      status: proposal.status === 'pending' ? 'pending_pm' : proposal.status,
      health: 'active',
      resolution: { kind: 'new', targetIds: [], why: 'Migrated from legacy feedback-loop proposal.', newestApprovedWins: true, shouldSurfacePriorContext: true },
      sourceRefs: [{ kind: 'critic', id: proposal.patternId }],
      relatedRuleIds: [],
      relatedDecisionIds: [],
      supersedesIds: [],
      supersededById: null,
      confidence: 0.7,
      metadata: { legacyProposalId: proposal.id, projectSlug },
    });
  }
  if (existsSync(rulesDir)) {
    for (const file of readdirSync(rulesDir).filter((name) => name.endsWith('.md'))) {
      const path = join(rulesDir, file);
      const raw = readFileSync(path, 'utf8');
      items.push(projectLegacyRuleCandidate(file, raw));
    }
  }
  let migrated = 0;
  let skipped = 0;
  for (const item of items) {
    try { await saveDecisionCandidate(item); migrated++; } catch { skipped++; }
  }
  return { migrated, skipped };
}
