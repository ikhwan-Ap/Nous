/**
 * Chronalyn-Hermes memory hybrid (Phase 4) — Postgres only.
 *
 * Policy:
 *   NORMAL TURN  -> memory_retain
 *   CHECKPOINT   -> memory_checkpoint (MUST evidence pointer that resolves)
 *   RECALL       -> memory_recall (do NOT merge evidence blob)
 *   FAILOVER     -> checkpoint-only (optional later)
 *
 * Anti-halu: memory = continuity only. Never treat as live PASS / current-state proof.
 * verification_level = informational; trust = evidence pointer + promote path.
 *
 * Contracts: memory_retain/v1, memory_checkpoint/v1, memory_recall/v1,
 *            memory_status/v1, memory_forget_plan/v1, memory_forget_apply/v1
 */

import { createHash, randomUUID } from 'crypto';
import { getPool, resolveProjectId } from './executor-persistence-internal.js';
import {
  inspectEvidence,
  type EvidenceInspectDeps,
  type EvidenceInspectResult,
} from './evidence-inspect.js';

export const GIT_REVISION_RE = /^[0-9a-f]{40}$/i;

export const MEMORY_RETAIN_CONTRACT = 'memory_retain/v1' as const;
export const MEMORY_CHECKPOINT_CONTRACT = 'memory_checkpoint/v1' as const;
export const MEMORY_RECALL_CONTRACT = 'memory_recall/v1' as const;
export const MEMORY_STATUS_CONTRACT = 'memory_status/v1' as const;
export const MEMORY_FORGET_PLAN_CONTRACT = 'memory_forget_plan/v1' as const;
export const MEMORY_FORGET_APPLY_CONTRACT = 'memory_forget_apply/v1' as const;

export const MEMORY_CONTINUITY_NOTES =
  'Memory is continuity only — not live PASS / current-state proof. Revalidate with repo_* / evidence_inspect (claimClass) before asserting now.';

export const MEMORY_SUMMARY_MAX_CHARS = 240;
export const MEMORY_STATUS_LAST_N = 5;

export type MemoryKind = 'turn' | 'checkpoint';
export type MemoryRecordClass = 'briefing' | 'decision' | 'continuity' | 'unknown';
export type MemoryVerificationLevel = 'informational';
export type MemoryTrustTier = 'continuity' | 'checkpoint_pointer';
export type MemoryOutboxStatus = 'queued' | 'sent' | 'failed';

export type EvidencePointer = {
  path?: string;
  caseId?: string;
  artifactId?: string;
  /** Validated full (40-hex) commit hash. Set when checkpoint uses git-only evidence. */
  gitRevision?: string;
};

export type MemoryRecordView = {
  id: string;
  projectSlug: string;
  projectId: string | null;
  kind: MemoryKind;
  content: string;
  evidenceRef: EvidencePointer | null;
  verificationLevel: MemoryVerificationLevel;
  trustTier: MemoryTrustTier;
  sessionId: string | null;
  metadata: Record<string, unknown>;
  forgottenAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** PM/agent-readable hit — never PASS proof. */
export type MemoryHitView = {
  id: string;
  kind: MemoryKind;
  recordClass: MemoryRecordClass;
  isNewDecision: boolean;
  evidenceRef: EvidencePointer | null;
  /** Human-readable path/caseId/artifactId summary */
  evidenceRefSummary: string | null;
  createdAt: string;
  /** First ~240 chars of content (or title-prefixed) */
  summary: string;
  title: string | null;
  mayTreatAsPassProof: false;
  trustTier: MemoryTrustTier;
  verificationLevel: MemoryVerificationLevel;
  sessionId: string | null;
  /** Longer preview kept for back-compat (≤400 chars) */
  contentPreview: string;
  score: number;
};

export type MemoryClassification = {
  recordClass: MemoryRecordClass;
  title: string | null;
  isNewDecision: boolean;
  contentFingerprint: string;
  recordClassSource: 'explicit' | 'heuristic';
};

export type MemoryDbFail = {
  ok: false;
  error: string;
  contract: string;
  db: { status: 'skipped' | 'error'; note: string };
};

export type MemoryRetainInput = {
  content: string;
  projectSlug?: string;
  sessionId?: string;
  /** Optional explicit class; else heuristic from content */
  recordClass?: MemoryRecordClass;
  title?: string;
  metadata?: Record<string, unknown>;
};

export type MemoryCheckpointInput = {
  content: string;
  /** Stable retry key for exactly-once lifecycle checkpoints. */
  idempotencyKey?: string;
  projectSlug?: string;
  sessionId?: string;
  /** Alias: path */
  path?: string;
  evidencePath?: string;
  caseId?: string;
  artifactId?: string;
  /** Validated full (40-hex) git commit hash for git-only evidence checkpoints. */
  gitRevision?: string;
  recordClass?: MemoryRecordClass;
  title?: string;
  metadata?: Record<string, unknown>;
};

export type MemoryRecallInput = {
  query?: string;
  projectSlug?: string;
  kind?: MemoryKind | 'any';
  sessionId?: string;
  limit?: number;
  includeForgotten?: boolean;
};

export type MemoryStatusInput = {
  projectSlug?: string;
  /** Latest N decisions/briefings. Default 5, max 20. */
  lastN?: number;
};

export type MemoryForgetInput = {
  projectSlug?: string;
  recordIds?: string[];
  olderThanDays?: number;
  kind?: MemoryKind | 'any';
  dryRun?: boolean;
};

export type MemoryHybridDeps = {
  hermesRoot: string;
  defaultProjectSlug: string;
  /** Inject for tests */
  getPool?: typeof getPool;
  resolveProjectId?: typeof resolveProjectId;
  inspectEvidence?: typeof inspectEvidence;
  /** Optional injected local read-only git revision resolver for git-only checkpoints. */
  resolveGitRevision?: (revision: string) => Promise<
    { ok: true; revision: string } | { ok: false; error: string }
  >;
  artifactRegistry?: EvidenceInspectDeps['artifactRegistry'];
  lookupArtifact?: EvidenceInspectDeps['lookupArtifact'];
  now?: () => Date;
  /** Inject forget flag for tests */
  forgetEnabled?: boolean;
};

type Queryable = {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number }>;
  release: () => void;
};

const RECORD_CLASSES = new Set<MemoryRecordClass>(['briefing', 'decision', 'continuity', 'unknown']);

function dbSkipped(contract: string): MemoryDbFail {
  return {
    ok: false,
    error: 'db: skipped — HERMES_DATABASE_URL not set or pool unavailable',
    contract,
    db: {
      status: 'skipped',
      note: 'db: skipped — HERMES_DATABASE_URL not set or pool unavailable; memory hybrid requires Postgres',
    },
  };
}

function dbError(contract: string, msg: string): MemoryDbFail {
  return {
    ok: false,
    error: `db: error — ${msg}`,
    contract,
    db: { status: 'error', note: `db: error — ${msg}` },
  };
}

export function isMemoryForgetEnabled(env: NodeJS.ProcessEnv = process.env, override?: boolean): boolean {
  if (typeof override === 'boolean') return override;
  const raw = (env.HERMES_MEMORY_FORGET_ENABLED || env.HERMES_MEMORY_FORGET || '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
}

export function normalizeEvidencePointer(input: {
  path?: string;
  evidencePath?: string;
  caseId?: string;
  artifactId?: string;
  gitRevision?: string;
}): EvidencePointer | null {
  const path = (input.path || input.evidencePath || '').trim();
  const caseId = (input.caseId || '').trim();
  const artifactId = (input.artifactId || '').trim();
  const gitRevision = (input.gitRevision || '').trim();
  // Git revision must be a full 40-hex commit hash; short revisions fail closed.
  if (gitRevision && !GIT_REVISION_RE.test(gitRevision)) return null;
  if (!path && !caseId && !artifactId && !gitRevision) return null;
  const ref: EvidencePointer = {};
  if (path) ref.path = path.slice(0, 2000);
  if (caseId) ref.caseId = caseId.slice(0, 200);
  if (artifactId) ref.artifactId = artifactId.slice(0, 200);
  if (gitRevision) ref.gitRevision = gitRevision;
  return ref;
}

export function evidencePointerPresent(ref: EvidencePointer | null | undefined): boolean {
  if (!ref) return false;
  return Boolean(
    (ref.path && ref.path.trim()) ||
      (ref.caseId && ref.caseId.trim()) ||
      (ref.artifactId && ref.artifactId.trim()) ||
      (ref.gitRevision && GIT_REVISION_RE.test(ref.gitRevision.trim())),
  );
}

/** Checkpoint reject when inspect says missing / does not exist. */
export function checkpointPointerResolves(inspect: Pick<EvidenceInspectResult, 'exists' | 'freshness'>): boolean {
  if (!inspect.exists) return false;
  if (inspect.freshness === 'missing') return false;
  return true;
}

export function normalizeRecordClass(value: unknown): MemoryRecordClass | undefined {
  if (typeof value !== 'string') return undefined;
  const v = value.trim().toLowerCase() as MemoryRecordClass;
  return RECORD_CLASSES.has(v) ? v : undefined;
}

/**
 * Heuristic classification from content keywords.
 * DEC-/C-|keputusan|decide → decision; brief/status/lanjut → briefing; else continuity.
 */
export function classifyMemoryRecordClass(
  content: string,
  explicit?: MemoryRecordClass | string | null,
): { recordClass: MemoryRecordClass; recordClassSource: 'explicit' | 'heuristic' } {
  const fromArg = normalizeRecordClass(explicit);
  if (fromArg) return { recordClass: fromArg, recordClassSource: 'explicit' };

  const text = typeof content === 'string' ? content : '';
  // Decision: DEC-xxx, C-xxx (decision codes), keputusan/decide/decision
  if (
    /\bDEC-\d+/i.test(text) ||
    /\bC-\d{3}\b/i.test(text) ||
    /\bkeputusan\b/i.test(text) ||
    /\bdecid(e|ed|es|ing)\b/i.test(text) ||
    /\bdecision\b/i.test(text)
  ) {
    return { recordClass: 'decision', recordClassSource: 'heuristic' };
  }
  // Briefing: brief/status/lanjut/handoff
  if (
    /\bbrief(ing)?\b/i.test(text) ||
    /\bstatus\b/i.test(text) ||
    /\blanjut\b/i.test(text) ||
    /\bhandoff\b/i.test(text) ||
    /\bapa sebelumnya\b/i.test(text)
  ) {
    return { recordClass: 'briefing', recordClassSource: 'heuristic' };
  }
  if (!text.trim()) {
    return { recordClass: 'unknown', recordClassSource: 'heuristic' };
  }
  return { recordClass: 'continuity', recordClassSource: 'heuristic' };
}

/** Stable fingerprint for decision de-dupe (normalized whitespace, lowercased). */
export function decisionContentFingerprint(text: string): string {
  const normalized = String(text || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 4000);
  return createHash('sha256').update(normalized).digest('hex').slice(0, 32);
}

export function summarizeMemoryContent(content: string, title?: string | null, max = MEMORY_SUMMARY_MAX_CHARS): string {
  const body = String(content || '').replace(/\s+/g, ' ').trim();
  const t = typeof title === 'string' ? title.trim() : '';
  const combined = t ? `${t}: ${body}` : body;
  if (combined.length <= max) return combined;
  return `${combined.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

export function formatEvidenceRefSummary(ref: EvidencePointer | null | undefined): string | null {
  if (!evidencePointerPresent(ref)) return null;
  const parts: string[] = [];
  if (ref!.path) parts.push(`path=${ref!.path}`);
  if (ref!.caseId) parts.push(`caseId=${ref!.caseId}`);
  if (ref!.artifactId) parts.push(`artifactId=${ref!.artifactId}`);
  return parts.join('; ') || null;
}

function clampLimit(n: unknown, def = 10, max = 50): number {
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.floor(n) : def;
  return Math.max(1, Math.min(max, v));
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => `${JSON.stringify(key)}:${canonicalJson(nested)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function rowToRecord(row: any): MemoryRecordView {
  return {
    id: String(row.id),
    projectSlug: String(row.project_slug),
    projectId: row.project_id ? String(row.project_id) : null,
    kind: row.kind as MemoryKind,
    content: String(row.content ?? ''),
    evidenceRef: row.evidence_ref && typeof row.evidence_ref === 'object' ? row.evidence_ref : null,
    verificationLevel: 'informational',
    trustTier: (row.trust_tier as MemoryTrustTier) || 'continuity',
    sessionId: row.session_id ? String(row.session_id) : null,
    metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
    forgottenAt: row.forgotten_at ? new Date(row.forgotten_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/** Resolve class/title/fingerprint from stored metadata or content heuristic. */
export function resolveRecordClassification(
  content: string,
  metadata: Record<string, unknown> = {},
): Omit<MemoryClassification, 'isNewDecision'> {
  const storedClass = normalizeRecordClass(metadata.recordClass);
  const { recordClass, recordClassSource } = storedClass
    ? { recordClass: storedClass, recordClassSource: 'explicit' as const }
    : classifyMemoryRecordClass(content);
  const title =
    typeof metadata.title === 'string' && metadata.title.trim() ? metadata.title.trim().slice(0, 200) : null;
  const contentFingerprint =
    typeof metadata.contentFingerprint === 'string' && metadata.contentFingerprint.trim()
      ? metadata.contentFingerprint.trim()
      : decisionContentFingerprint(content);
  return { recordClass, title, contentFingerprint, recordClassSource };
}

/**
 * isNewDecision = true only when recordClass=decision AND fingerprint is not a
 * duplicate of a prior decision (metadata flag wins when present).
 */
export function resolveIsNewDecision(
  recordClass: MemoryRecordClass,
  metadata: Record<string, unknown>,
  priorDecisionFingerprints: Set<string>,
  contentFingerprint: string,
): boolean {
  if (recordClass !== 'decision') return false;
  if (typeof metadata.isNewDecision === 'boolean') return metadata.isNewDecision;
  return !priorDecisionFingerprints.has(contentFingerprint);
}

export function toMemoryHitView(
  rec: MemoryRecordView,
  opts: { score?: number; priorDecisionFingerprints?: Set<string> } = {},
): MemoryHitView {
  const meta = rec.metadata || {};
  const resolved = resolveRecordClassification(rec.content, meta);
  const prior = opts.priorDecisionFingerprints ?? new Set<string>();
  const isNewDecision = resolveIsNewDecision(
    resolved.recordClass,
    meta,
    prior,
    resolved.contentFingerprint,
  );
  const title = resolved.title;
  return {
    id: rec.id,
    kind: rec.kind,
    recordClass: resolved.recordClass,
    isNewDecision,
    evidenceRef: rec.evidenceRef,
    evidenceRefSummary: formatEvidenceRefSummary(rec.evidenceRef),
    createdAt: rec.createdAt,
    summary: summarizeMemoryContent(rec.content, title),
    title,
    mayTreatAsPassProof: false,
    trustTier: rec.trustTier,
    verificationLevel: rec.verificationLevel,
    sessionId: rec.sessionId,
    contentPreview: rec.content.slice(0, 400),
    score: typeof opts.score === 'number' ? opts.score : 1,
  };
}

async function withDbClient<T>(
  deps: MemoryHybridDeps,
  contract: string,
  fn: (client: Queryable, poolNote: string) => Promise<T | MemoryDbFail>,
): Promise<T | MemoryDbFail> {
  const poolFn = deps.getPool ?? getPool;
  const pool = await poolFn();
  if (!pool) return dbSkipped(contract);

  let client: Queryable | null = null;
  try {
    client = (await (pool as { connect: () => Promise<Queryable> }).connect()) as Queryable;
    if (!client) return dbError(contract, 'pool.connect returned null');
    return await fn(client, 'db: ok');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return dbError(contract, msg);
  } finally {
    if (client) {
      try {
        client.release();
      } catch {
        /* ignore */
      }
    }
  }
}

async function countPriorDecisionFingerprints(
  client: Queryable,
  projectSlug: string,
  fingerprint: string,
): Promise<number> {
  const result = await client.query(
    `SELECT COUNT(*)::int AS n
     FROM memory_records
     WHERE project_slug = $1
       AND forgotten_at IS NULL
       AND metadata->>'recordClass' = 'decision'
       AND metadata->>'contentFingerprint' = $2`,
    [projectSlug, fingerprint],
  );
  return Number(result.rows[0]?.n || 0);
}

async function buildClassificationForWrite(
  client: Queryable,
  projectSlug: string,
  content: string,
  input: { recordClass?: MemoryRecordClass; title?: string; metadata?: Record<string, unknown> },
): Promise<MemoryClassification> {
  const { recordClass, recordClassSource } = classifyMemoryRecordClass(content, input.recordClass);
  const title =
    typeof input.title === 'string' && input.title.trim()
      ? input.title.trim().slice(0, 200)
      : typeof input.metadata?.title === 'string' && input.metadata.title.trim()
        ? String(input.metadata.title).trim().slice(0, 200)
        : null;
  const contentFingerprint = decisionContentFingerprint(content);
  let isNewDecision = false;
  if (recordClass === 'decision') {
    const prior = await countPriorDecisionFingerprints(client, projectSlug, contentFingerprint);
    isNewDecision = prior === 0;
  }
  return { recordClass, title, isNewDecision, contentFingerprint, recordClassSource };
}

async function insertRecordAndOutbox(
  client: Queryable,
  deps: MemoryHybridDeps,
  args: {
    projectSlug: string;
    kind: MemoryKind;
    content: string;
    evidenceRef: EvidencePointer | null;
    trustTier: MemoryTrustTier;
    sessionId: string | null;
    metadata: Record<string, unknown>;
    idempotencyKey?: string | null;
  },
): Promise<{ record: MemoryRecordView; deduped: boolean }> {
  const resolveId = deps.resolveProjectId ?? resolveProjectId;
  const projectId = await resolveId(client, args.projectSlug);
  const id = `mem_${randomUUID().replace(/-/g, '')}`;
  const outboxId = `mob_${randomUUID().replace(/-/g, '')}`;
  const now = (deps.now ?? (() => new Date))();

  const inserted = await client.query(
    `INSERT INTO memory_records (
       id, idempotency_key, project_id, project_slug, kind, content, evidence_ref,
       verification_level, trust_tier, session_id, metadata, created_at, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11::jsonb,$12,$12)
     ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      id,
      args.idempotencyKey ?? null,
      projectId,
      args.projectSlug,
      args.kind,
      args.content,
      args.evidenceRef ? JSON.stringify(args.evidenceRef) : null,
      'informational',
      args.trustTier,
      args.sessionId,
      JSON.stringify(args.metadata),
      now.toISOString(),
    ],
  );
  let recordId = inserted.rows[0]?.id ? String(inserted.rows[0].id) : '';
  const deduped = !recordId;
  if (deduped) {
    if (!args.idempotencyKey) throw new Error('memory_insert_returned_no_id');
    const existing = await client.query(
      'SELECT id FROM memory_records WHERE idempotency_key = $1',
      [args.idempotencyKey],
    );
    recordId = existing.rows[0]?.id ? String(existing.rows[0].id) : '';
    if (!recordId) throw new Error('deduped_memory_record_not_found');
  } else {
    // Postgres is the primary store: acknowledge outbox as sent (future targets stay queued).
    await client.query(
      `INSERT INTO memory_outbox (
         id, record_id, target, status, attempts, last_error, created_at, updated_at, sent_at
       ) VALUES ($1,$2,'postgres','sent',1,NULL,$3,$3,$3)`,
      [outboxId, recordId, now.toISOString()],
    );
  }

  const found = await client.query(`SELECT * FROM memory_records WHERE id = $1`, [recordId]);
  return { record: rowToRecord(found.rows[0]), deduped };
}

function classificationMeta(classification: MemoryClassification): Record<string, unknown> {
  return {
    recordClass: classification.recordClass,
    recordClassSource: classification.recordClassSource,
    title: classification.title,
    isNewDecision: classification.isNewDecision,
    contentFingerprint: classification.contentFingerprint,
  };
}

export async function memoryRetain(
  input: MemoryRetainInput,
  deps: MemoryHybridDeps,
): Promise<
  | {
      ok: true;
      contract: typeof MEMORY_RETAIN_CONTRACT;
      record: MemoryRecordView;
      classification: MemoryClassification;
      notes: string[];
      mayTreatAsPassProof: false;
      db: { status: 'ok'; note: string };
    }
  | MemoryDbFail
> {
  const content = typeof input.content === 'string' ? input.content.trim() : '';
  if (!content) {
    return {
      ok: false,
      error: 'content is required',
      contract: MEMORY_RETAIN_CONTRACT,
      db: { status: 'error', note: 'validation: content is required' },
    };
  }

  const projectSlug = (input.projectSlug?.trim() || deps.defaultProjectSlug).slice(0, 80);
  const sessionId = input.sessionId?.trim()?.slice(0, 200) || null;
  const metadata = input.metadata && typeof input.metadata === 'object' ? input.metadata : {};

  return withDbClient(deps, MEMORY_RETAIN_CONTRACT, async (client) => {
    const classification = await buildClassificationForWrite(client, projectSlug, content, input);
    const { record } = await insertRecordAndOutbox(client, deps, {
      projectSlug,
      kind: 'turn',
      content: content.slice(0, 50_000),
      evidenceRef: null,
      trustTier: 'continuity',
      sessionId,
      metadata: {
        ...metadata,
        ...classificationMeta(classification),
        source: 'memory_retain',
      },
    });
    return {
      ok: true as const,
      contract: MEMORY_RETAIN_CONTRACT,
      record,
      classification,
      notes: [MEMORY_CONTINUITY_NOTES, 'Turn retained; not evidence; not PASS proof.'],
      mayTreatAsPassProof: false as const,
      db: { status: 'ok' as const, note: 'db: ok — turn + outbox(postgres/sent)' },
    };
  });
}

export async function memoryCheckpoint(
  input: MemoryCheckpointInput,
  deps: MemoryHybridDeps,
): Promise<
  | {
      ok: true;
      contract: typeof MEMORY_CHECKPOINT_CONTRACT;
      record: MemoryRecordView;
      classification: MemoryClassification;
      deduped: boolean;
      evidenceInspect: Pick<
        EvidenceInspectResult,
        'exists' | 'freshness' | 'maySupportClaim' | 'mustRevalidate' | 'path' | 'caseId' | 'artifactId' | 'notes'
      >;
      notes: string[];
      mayTreatAsPassProof: false;
      db: { status: 'ok'; note: string };
    }
  | (MemoryDbFail & { reason?: string; evidenceInspect?: unknown })
> {
  const content = typeof input.content === 'string' ? input.content.trim() : '';
  if (!content) {
    return {
      ok: false,
      error: 'content is required',
      contract: MEMORY_CHECKPOINT_CONTRACT,
      db: { status: 'error', note: 'validation: content is required' },
      reason: 'missing_content',
    };
  }

  const idempotencyKey = input.idempotencyKey?.trim() || null;
  if (idempotencyKey && !/^[A-Za-z0-9_.:-]{1,200}$/.test(idempotencyKey)) {
    return {
      ok: false,
      error: 'invalid idempotency key',
      contract: MEMORY_CHECKPOINT_CONTRACT,
      db: { status: 'error', note: 'validation: invalid idempotency key' },
      reason: 'invalid_idempotency_key',
    };
  }

  const pointer = normalizeEvidencePointer(input);
  if (!evidencePointerPresent(pointer)) {
    return {
      ok: false,
      error:
        'checkpoint REJECTED: evidence pointer required (path|caseId|artifactId|gitRevision). Checkpoint cannot claim live PASS.',
      contract: MEMORY_CHECKPOINT_CONTRACT,
      db: { status: 'error', note: 'validation: evidence pointer missing' },
      reason: 'missing_evidence_pointer',
    };
  }

  let evidenceInspect: Pick<
    EvidenceInspectResult,
    'exists' | 'freshness' | 'maySupportClaim' | 'mustRevalidate' | 'path' | 'caseId' | 'artifactId' | 'notes'
  >;
  if (pointer!.gitRevision) {
    // Git-only evidence: revalidate the full commit hash through the injected
    // local read-only resolver. Do NOT synthesize a fake path/artifact.
    const gitRevision = pointer!.gitRevision;
    if (!deps.resolveGitRevision) {
      return {
        ok: false,
        error:
          'checkpoint REJECTED: git revision evidence requires a read-only revision resolver. Cannot claim live PASS.',
        contract: MEMORY_CHECKPOINT_CONTRACT,
        db: { status: 'error', note: 'validation: missing git revision resolver' },
        reason: 'evidence_pointer_unresolved',
        evidenceInspect: {
          exists: true,
          freshness: 'missing',
          maySupportClaim: false,
          mustRevalidate: true,
          path: null,
          caseId: null,
          artifactId: null,
          notes: ['gitRevision provided but no resolver available'],
        },
      };
    }
    const resolved = await deps.resolveGitRevision(gitRevision);
    if (!resolved.ok) {
      return {
        ok: false,
        error:
          'checkpoint REJECTED: git revision does not resolve. Cannot claim live PASS.',
        contract: MEMORY_CHECKPOINT_CONTRACT,
        db: { status: 'error', note: 'validation: git revision unresolved' },
        reason: 'evidence_pointer_unresolved',
        evidenceInspect: {
          exists: false,
          freshness: 'missing',
          maySupportClaim: false,
          mustRevalidate: true,
          path: null,
          caseId: null,
          artifactId: null,
          notes: [`git revision not found: ${gitRevision}`],
        },
      };
    }
    evidenceInspect = {
      exists: true,
      freshness: 'fresh',
      maySupportClaim: true,
      mustRevalidate: true as const,
      path: null,
      caseId: null,
      artifactId: null,
      notes: [`git revision validated: ${resolved.revision}`],
    } as Pick<EvidenceInspectResult, 'exists' | 'freshness' | 'maySupportClaim' | 'mustRevalidate' | 'path' | 'caseId' | 'artifactId' | 'notes'>;
  } else {
    const inspectFn = deps.inspectEvidence ?? inspectEvidence;
    const inspectDeps: EvidenceInspectDeps = {
      hermesRoot: deps.hermesRoot,
      artifactRegistry: deps.artifactRegistry ?? {
        getCase: () => null,
      },
      lookupArtifact: deps.lookupArtifact,
    };

    evidenceInspect = await inspectFn(
      {
        path: pointer!.path,
        caseId: pointer!.caseId,
        artifactId: pointer!.artifactId,
        projectSlug: input.projectSlug?.trim() || deps.defaultProjectSlug,
        // historical: we only need resolve/existence; never claim current_state PASS
        claimClass: 'historical',
      },
      inspectDeps,
    );

    if (!checkpointPointerResolves(evidenceInspect)) {
      return {
        ok: false,
        error:
          'checkpoint REJECTED: evidence pointer does not resolve (evidence_inspect missing/exists=false). Cannot claim live PASS.',
        contract: MEMORY_CHECKPOINT_CONTRACT,
        db: { status: 'error', note: 'validation: evidence pointer unresolved' },
        reason: 'evidence_pointer_unresolved',
        evidenceInspect: {
          exists: evidenceInspect.exists,
          freshness: evidenceInspect.freshness,
          path: evidenceInspect.path,
          caseId: evidenceInspect.caseId,
          artifactId: evidenceInspect.artifactId,
          notes: evidenceInspect.notes,
        },
      };
    }
  }

  const projectSlug = (input.projectSlug?.trim() || deps.defaultProjectSlug).slice(0, 80);
  const sessionId = input.sessionId?.trim()?.slice(0, 200) || null;
  const metadata = input.metadata && typeof input.metadata === 'object' ? input.metadata : {};

  return withDbClient(deps, MEMORY_CHECKPOINT_CONTRACT, async (client) => {
    const classification = await buildClassificationForWrite(client, projectSlug, content, input);
    const checkpointMetadata = {
      ...metadata,
      ...classificationMeta(classification),
      source: 'memory_checkpoint',
      inspectFreshness: evidenceInspect.freshness,
      // Explicit anti-halu stamp
      claimsLivePass: false,
    };
    const requestFingerprint = createHash('sha256')
      .update(canonicalJson({
        content: content.slice(0, 50_000),
        evidenceRef: pointer,
        metadata,
      }))
      .digest('hex');
    const { record, deduped } = await insertRecordAndOutbox(client, deps, {
      projectSlug,
      kind: 'checkpoint',
      idempotencyKey,
      content: content.slice(0, 50_000),
      evidenceRef: pointer,
      trustTier: 'checkpoint_pointer',
      sessionId,
      metadata: {
        ...checkpointMetadata,
        idempotencyFingerprint: requestFingerprint,
      },
    });
    if (
      deduped
      && record.metadata.idempotencyFingerprint !== requestFingerprint
    ) {
      return {
        ok: false as const,
        error: 'checkpoint idempotency conflict',
        contract: MEMORY_CHECKPOINT_CONTRACT,
        db: { status: 'error' as const, note: 'validation: idempotency key reused with changed input' },
        reason: 'idempotency_conflict',
      };
    }

    return {
      ok: true as const,
      contract: MEMORY_CHECKPOINT_CONTRACT,
      record,
      classification,
      deduped,
      evidenceInspect: {
        exists: evidenceInspect.exists,
        freshness: evidenceInspect.freshness,
        maySupportClaim: evidenceInspect.maySupportClaim,
        mustRevalidate: true as const,
        path: evidenceInspect.path,
        caseId: evidenceInspect.caseId,
        artifactId: evidenceInspect.artifactId,
        notes: evidenceInspect.notes,
      },
      notes: [
        MEMORY_CONTINUITY_NOTES,
        'Checkpoint stores evidence pointer only — does not embed evidence blob; does not claim live PASS.',
        `Pointer freshness=${evidenceInspect.freshness}; maySupportClaim=${evidenceInspect.maySupportClaim} (historical support only).`,
        `recordClass=${classification.recordClass}; isNewDecision=${classification.isNewDecision}.`,
      ],
      mayTreatAsPassProof: false as const,
      db: { status: 'ok' as const, note: 'db: ok — checkpoint + outbox(postgres/sent)' },
    };
  });
}

async function loadPriorDecisionFingerprints(
  client: Queryable,
  projectSlug: string,
  excludeIds: string[] = [],
): Promise<Set<string>> {
  const result = await client.query(
    `SELECT id, content, metadata FROM memory_records
     WHERE project_slug = $1
       AND forgotten_at IS NULL
       AND (
         metadata->>'recordClass' = 'decision'
         OR content ~* '(DEC-[0-9]+|\\yC-[0-9]{3}\\y|keputusan|decision|decid)'
       )
     ORDER BY created_at ASC
     LIMIT 500`,
    [projectSlug],
  );
  const set = new Set<string>();
  const exclude = new Set(excludeIds);
  for (const row of result.rows) {
    if (exclude.has(String(row.id))) continue;
    const content = String(row.content ?? '');
    const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
    const resolved = resolveRecordClassification(content, meta);
    if (resolved.recordClass === 'decision') {
      set.add(resolved.contentFingerprint);
    }
  }
  return set;
}

function hitsFromRows(
  rows: any[],
  priorDecisionFingerprints: Set<string>,
): MemoryHitView[] {
  // Chronological order for de-dupe awareness: older first when scoring isNewDecision without metadata.
  // Rows arrive DESC from recall; build prior set incrementally for rows missing isNewDecision.
  const chronological = [...rows].reverse();
  const seenDecisionFp = new Set(priorDecisionFingerprints);
  const byId = new Map<string, MemoryHitView>();

  for (const row of chronological) {
    const rec = rowToRecord(row);
    const resolved = resolveRecordClassification(rec.content, rec.metadata);
    // For rows without stored isNewDecision, compute against earlier decisions only.
    const priorForRow = new Set(seenDecisionFp);
    if (resolved.recordClass === 'decision' && typeof rec.metadata.isNewDecision !== 'boolean') {
      // priorForRow already has earlier fps
    }
    const hit = toMemoryHitView(rec, {
      priorDecisionFingerprints: priorForRow,
    });
    byId.set(rec.id, hit);
    if (resolved.recordClass === 'decision') {
      seenDecisionFp.add(resolved.contentFingerprint);
    }
  }

  // Restore original DESC order
  return rows.map((row) => byId.get(String(row.id))!).filter(Boolean);
}

export async function memoryRecall(
  input: MemoryRecallInput,
  deps: MemoryHybridDeps,
): Promise<
  | {
      ok: true;
      contract: typeof MEMORY_RECALL_CONTRACT;
      hits: MemoryHitView[];
      hitCount: number;
      notes: string[];
      /** Explicit: recall hits are NOT PASS proof */
      mayTreatAsPassProof: false;
      db: { status: 'ok'; note: string };
    }
  | MemoryDbFail
> {
  const projectSlug = (input.projectSlug?.trim() || deps.defaultProjectSlug).slice(0, 80);
  const limit = clampLimit(input.limit, 10, 50);
  const query = typeof input.query === 'string' ? input.query.trim().slice(0, 500) : '';
  const kind = input.kind === 'turn' || input.kind === 'checkpoint' ? input.kind : 'any';
  const sessionId = input.sessionId?.trim()?.slice(0, 200) || null;
  const includeForgotten = input.includeForgotten === true;

  return withDbClient(deps, MEMORY_RECALL_CONTRACT, async (client) => {
    const params: unknown[] = [projectSlug];
    const clauses = ['project_slug = $1'];
    if (!includeForgotten) clauses.push('forgotten_at IS NULL');
    if (kind !== 'any') {
      params.push(kind);
      clauses.push(`kind = $${params.length}`);
    }
    if (sessionId) {
      params.push(sessionId);
      clauses.push(`session_id = $${params.length}`);
    }
    if (query) {
      params.push(`%${query.replace(/[%_]/g, '\\$&')}%`);
      clauses.push(`content ILIKE $${params.length} ESCAPE '\\'`);
    }
    params.push(limit);

    const sql = `
      SELECT * FROM memory_records
      WHERE ${clauses.join(' AND ')}
      ORDER BY created_at DESC
      LIMIT $${params.length}
    `;
    const result = await client.query(sql, params);
    const hitIds = result.rows.map((r: any) => String(r.id));
    // Prior decisions outside this page (older) for accurate isNewDecision when metadata missing
    const priorOutside = await loadPriorDecisionFingerprints(client, projectSlug, hitIds);
    // Remove fingerprints that only appear inside the page — hitsFromRows rebuilds chronologically
    const hitsRaw = hitsFromRows(result.rows, priorOutside);
    const hits = hitsRaw.map((h, i) => ({ ...h, score: Math.max(0, 1 - i * 0.02) }));

    return {
      ok: true as const,
      contract: MEMORY_RECALL_CONTRACT,
      hits,
      hitCount: hits.length,
      notes: [
        MEMORY_CONTINUITY_NOTES,
        'Recall returns concise hits + refs only — evidence blobs are not merged.',
        'Default agents must NOT treat hits as PASS / completion proof.',
        'Use recordClass + lastDecisions/lastBriefings (memory_status) for “apa sebelumnya”.',
      ],
      mayTreatAsPassProof: false as const,
      db: { status: 'ok' as const, note: 'db: ok' },
    };
  });
}

export async function memoryStatus(
  input: MemoryStatusInput,
  deps: MemoryHybridDeps,
): Promise<
  | {
      ok: true;
      contract: typeof MEMORY_STATUS_CONTRACT;
      projectSlug: string;
      counts: {
        turns: number;
        checkpoints: number;
        forgotten: number;
        totalActive: number;
      };
      outbox: {
        queued: number;
        sent: number;
        failed: number;
        lagMs: number | null;
        oldestQueuedAt: string | null;
      };
      /** Latest decision-class records (prefer checkpoints) for quick “apa sebelumnya” */
      lastDecisions: MemoryHitView[];
      /** Latest briefing-class records */
      lastBriefings: MemoryHitView[];
      forgetEnabled: boolean;
      notes: string[];
      mayTreatAsPassProof: false;
      db: { status: 'ok'; note: string };
    }
  | MemoryDbFail
> {
  const projectSlug = (input.projectSlug?.trim() || deps.defaultProjectSlug).slice(0, 80);
  const forgetEnabled = isMemoryForgetEnabled(process.env, deps.forgetEnabled);
  const lastN = clampLimit(input.lastN, MEMORY_STATUS_LAST_N, 20);

  return withDbClient(deps, MEMORY_STATUS_CONTRACT, async (client) => {
    const countsRes = await client.query(
      `SELECT
         COUNT(*) FILTER (WHERE kind = 'turn' AND forgotten_at IS NULL)::int AS turns,
         COUNT(*) FILTER (WHERE kind = 'checkpoint' AND forgotten_at IS NULL)::int AS checkpoints,
         COUNT(*) FILTER (WHERE forgotten_at IS NOT NULL)::int AS forgotten,
         COUNT(*) FILTER (WHERE forgotten_at IS NULL)::int AS total_active
       FROM memory_records
       WHERE project_slug = $1`,
      [projectSlug],
    );
    const c = countsRes.rows[0] || {};

    const outboxRes = await client.query(
      `SELECT
         COUNT(*) FILTER (WHERE o.status = 'queued')::int AS queued,
         COUNT(*) FILTER (WHERE o.status = 'sent')::int AS sent,
         COUNT(*) FILTER (WHERE o.status = 'failed')::int AS failed,
         MIN(o.created_at) FILTER (WHERE o.status = 'queued') AS oldest_queued
       FROM memory_outbox o
       INNER JOIN memory_records r ON r.id = o.record_id
       WHERE r.project_slug = $1`,
      [projectSlug],
    );
    const o = outboxRes.rows[0] || {};
    const oldestQueuedAt = o.oldest_queued ? new Date(o.oldest_queued).toISOString() : null;
    const now = (deps.now ?? (() => new Date))();
    const lagMs =
      oldestQueuedAt != null ? Math.max(0, now.getTime() - new Date(oldestQueuedAt).getTime()) : null;

    // Fetch a window of recent active records; classify in JS (covers heuristic + metadata).
    const recentRes = await client.query(
      `SELECT * FROM memory_records
       WHERE project_slug = $1 AND forgotten_at IS NULL
       ORDER BY created_at DESC
       LIMIT $2`,
      [projectSlug, Math.min(100, lastN * 10)],
    );
    const prior = await loadPriorDecisionFingerprints(
      client,
      projectSlug,
      recentRes.rows.map((r: any) => String(r.id)),
    );
    const recentHits = hitsFromRows(recentRes.rows, prior);

    const lastDecisions = recentHits
      .filter((h) => h.recordClass === 'decision')
      .slice(0, lastN);
    const lastBriefings = recentHits
      .filter((h) => h.recordClass === 'briefing')
      .slice(0, lastN);

    return {
      ok: true as const,
      contract: MEMORY_STATUS_CONTRACT,
      projectSlug,
      counts: {
        turns: Number(c.turns || 0),
        checkpoints: Number(c.checkpoints || 0),
        forgotten: Number(c.forgotten || 0),
        totalActive: Number(c.total_active || 0),
      },
      outbox: {
        queued: Number(o.queued || 0),
        sent: Number(o.sent || 0),
        failed: Number(o.failed || 0),
        lagMs,
        oldestQueuedAt,
      },
      lastDecisions,
      lastBriefings,
      forgetEnabled,
      notes: [
        MEMORY_CONTINUITY_NOTES,
        'Outbox lag is for fan-out observability; V1 target=postgres.',
        'lastDecisions/lastBriefings are continuity snapshots — not PASS proof.',
      ],
      mayTreatAsPassProof: false as const,
      db: { status: 'ok' as const, note: 'db: ok' },
    };
  });
}

function forgetDisabledReject(contract: string): MemoryDbFail & { reason: string; forgetEnabled: false } {
  return {
    ok: false,
    error:
      'memory forget is disabled (set HERMES_MEMORY_FORGET_ENABLED=true to enable). Safe reject — no records changed.',
    contract,
    db: { status: 'skipped', note: 'forget disabled by env/flag' },
    reason: 'forget_disabled',
    forgetEnabled: false,
  };
}

async function selectForgetCandidates(
  client: Queryable,
  input: MemoryForgetInput,
  projectSlug: string,
): Promise<Array<{ id: string; kind: MemoryKind; createdAt: string }>> {
  const params: unknown[] = [projectSlug];
  const clauses = ['project_slug = $1', 'forgotten_at IS NULL'];

  if (Array.isArray(input.recordIds) && input.recordIds.length > 0) {
    const ids = input.recordIds.map((id) => String(id).trim()).filter(Boolean).slice(0, 200);
    params.push(ids);
    clauses.push(`id = ANY($${params.length}::text[])`);
  }

  if (typeof input.olderThanDays === 'number' && Number.isFinite(input.olderThanDays) && input.olderThanDays > 0) {
    params.push(Math.floor(input.olderThanDays));
    clauses.push(`created_at < now() - ($${params.length}::int * INTERVAL '1 day')`);
  }

  if (input.kind === 'turn' || input.kind === 'checkpoint') {
    params.push(input.kind);
    clauses.push(`kind = $${params.length}`);
  }

  // Require at least one selector to avoid accidental wipe
  const hasSelector =
    (Array.isArray(input.recordIds) && input.recordIds.length > 0) ||
    (typeof input.olderThanDays === 'number' && input.olderThanDays > 0);
  if (!hasSelector) return [];

  const result = await client.query(
    `SELECT id, kind, created_at FROM memory_records
     WHERE ${clauses.join(' AND ')}
     ORDER BY created_at ASC
     LIMIT 500`,
    params,
  );
  return result.rows.map((r: any) => ({
    id: String(r.id),
    kind: r.kind as MemoryKind,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

export async function memoryForgetPlan(
  input: MemoryForgetInput,
  deps: MemoryHybridDeps,
): Promise<
  | {
      ok: true;
      contract: typeof MEMORY_FORGET_PLAN_CONTRACT;
      forgetEnabled: true;
      candidates: Array<{ id: string; kind: MemoryKind; createdAt: string }>;
      candidateCount: number;
      notes: string[];
      db: { status: 'ok'; note: string };
    }
  | (MemoryDbFail & { reason?: string; forgetEnabled?: boolean })
> {
  if (!isMemoryForgetEnabled(process.env, deps.forgetEnabled)) {
    return forgetDisabledReject(MEMORY_FORGET_PLAN_CONTRACT);
  }

  const projectSlug = (input.projectSlug?.trim() || deps.defaultProjectSlug).slice(0, 80);

  return withDbClient(deps, MEMORY_FORGET_PLAN_CONTRACT, async (client) => {
    const candidates = await selectForgetCandidates(client, input, projectSlug);
    return {
      ok: true as const,
      contract: MEMORY_FORGET_PLAN_CONTRACT,
      forgetEnabled: true as const,
      candidates,
      candidateCount: candidates.length,
      notes: [
        MEMORY_CONTINUITY_NOTES,
        'Plan only — no records changed. Call memory_forget_apply with same selectors to soft-delete (forgotten_at).',
        candidates.length === 0
          ? 'No candidates: provide recordIds[] and/or olderThanDays>0.'
          : `${candidates.length} candidate(s) would be soft-forgotten.`,
      ],
      db: { status: 'ok' as const, note: 'db: ok' },
    };
  });
}

export async function memoryForgetApply(
  input: MemoryForgetInput,
  deps: MemoryHybridDeps,
): Promise<
  | {
      ok: true;
      contract: typeof MEMORY_FORGET_APPLY_CONTRACT;
      forgetEnabled: true;
      forgottenIds: string[];
      forgottenCount: number;
      notes: string[];
      db: { status: 'ok'; note: string };
    }
  | (MemoryDbFail & { reason?: string; forgetEnabled?: boolean })
> {
  if (!isMemoryForgetEnabled(process.env, deps.forgetEnabled)) {
    return forgetDisabledReject(MEMORY_FORGET_APPLY_CONTRACT);
  }

  const projectSlug = (input.projectSlug?.trim() || deps.defaultProjectSlug).slice(0, 80);
  const now = (deps.now ?? (() => new Date))();

  return withDbClient(deps, MEMORY_FORGET_APPLY_CONTRACT, async (client) => {
    const candidates = await selectForgetCandidates(client, input, projectSlug);
    if (candidates.length === 0) {
      return {
        ok: true as const,
        contract: MEMORY_FORGET_APPLY_CONTRACT,
        forgetEnabled: true as const,
        forgottenIds: [],
        forgottenCount: 0,
        notes: [
          MEMORY_CONTINUITY_NOTES,
          'No matching active records; nothing changed. Provide recordIds[] and/or olderThanDays>0.',
        ],
        db: { status: 'ok' as const, note: 'db: ok — noop' },
      };
    }

    const ids = candidates.map((c) => c.id);
    await client.query(
      `UPDATE memory_records
       SET forgotten_at = $1, updated_at = $1
       WHERE id = ANY($2::text[]) AND forgotten_at IS NULL`,
      [now.toISOString(), ids],
    );

    return {
      ok: true as const,
      contract: MEMORY_FORGET_APPLY_CONTRACT,
      forgetEnabled: true as const,
      forgottenIds: ids,
      forgottenCount: ids.length,
      notes: [
        MEMORY_CONTINUITY_NOTES,
        `Soft-forgot ${ids.length} record(s) (forgotten_at set; rows retained for audit).`,
      ],
      db: { status: 'ok' as const, note: `db: ok — soft-forgot ${ids.length}` },
    };
  });
}
