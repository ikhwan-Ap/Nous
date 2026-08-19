/**
 * Nous memory hybrid — PostgreSQL only.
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
 *
 * This file owns common types, constants, validation, classification, format
 * helpers, DB wrapper, row mapping, transactional record+outbox insert, and
 * memoryRetain. Checkpoint and recall logic lives in sibling files.
 */

import { createHash, randomUUID } from 'crypto';
import { redactSecrets } from '../security/redaction.js';
import {
  resolveAuthorityChain,
  type StoredDecisionAuthority,
} from '../lifecycle/invalidation.js';
import { getPool, resolveProjectId } from './executor-persistence-internal.js';
import {
  inspectEvidence,
  type EvidenceInspectDeps,
  type EvidenceInspectResult,
} from './evidence-inspect.js';

export const GIT_REVISION_RE = /^[0-9a-f]{40}$/i;

/**
 * Caller-supplied idempotency keys (retain + checkpoint) must be stable retry
 * identifiers — no spaces, no control chars, bounded length. Same rule as
 * checkpoint keys; enforced before any DB write.
 */
export const MEMORY_IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{1,200}$/;

export const MEMORY_RETAIN_CONTRACT = 'memory_retain/v1' as const;
export const MEMORY_CHECKPOINT_CONTRACT = 'memory_checkpoint/v1' as const;
export const MEMORY_RECALL_CONTRACT = 'memory_recall/v1' as const;
export const MEMORY_STATUS_CONTRACT = 'memory_status/v1' as const;
export const MEMORY_FORGET_PLAN_CONTRACT = 'memory_forget_plan/v1' as const;
export const MEMORY_FORGET_APPLY_CONTRACT = 'memory_forget_apply/v1' as const;

export const MEMORY_CONTINUITY_NOTES =
  'Memory is continuity only — not live PASS / current-state proof. Revalidate with repo_* / evidence_inspect (claimClass) before asserting now.';

/** Length bound + secret redaction for any caller-supplied body we persist (recall re-surfaces it). */
export function boundedStorableContent(content: string): string {
  return redactSecrets(content.slice(0, 50_000)).redacted;
}

export const MEMORY_SUMMARY_MAX_CHARS = 240;
export const MEMORY_STATUS_LAST_N = 5;

/**
 * Supported decision-authority vocabulary. Single source for classification
 * AND extraction so a mismatch (e.g. DEC-1000 classifying as decision while
 * extracting zero IDs) cannot recur. Do not widen without ratification proof
 * for the authority-store write path (invalidation worker writes whatever
 * decisionId the ratified event carries).
 */
export const MEMORY_DECISION_AUTHORITY_ID_RE = /\b(DEC-\d{1,3}|C-\d{3})\b/i;

/** Hard scan cap for recall overfetch/paging (bounded, deterministic). */
export const MEMORY_RECALL_SCAN_CAP = 200;

/** Bounds for the explicit historical decision-authority annotation. */
export const DECISION_ANNOTATION_ACTIVE_RATIONALE_MAX = 400;
export const DECISION_ANNOTATION_CHAIN_MAX = 8;
export const DECISION_ANNOTATION_CHAIN_RATIONALE_MAX = 200;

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
  /** Internal projects.id relational UUID, not the lifecycle project ID. */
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
  /**
   * Bounded structured supersession annotation. Present only on decision-class
   * hits when recall is explicitly historical (includeSupersededDecisionAuthority=true).
   */
  decisionAuthority?: DecisionAuthorityAnnotation | null;
};

/** Auditable supersession metadata for an explicitly-recalled decision hit. */
export type DecisionAuthorityAnnotation = {
  requestedId: string;
  isActive: boolean;
  supersededByDecisionId: string | null;
  activeAuthorityId: string;
  activeRationale: string;
  predecessorChain: Array<{
    decisionId: string;
    state: 'active' | 'superseded';
    rationale: string;
    supersedesDecisionId: string | null;
    supersededByDecisionId: string | null;
  }>;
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
  /**
   * Optional caller-supplied stable retry key (e.g. hook-delivery id) for
   * exactly-once retains. When omitted, idempotency is derived from stable
   * facts (projectSlug, kind, sessionId, content digest) so replays still
   * dedupe. Validated against the same charset/range as checkpoint keys.
   */
  idempotencyKey?: string;
};

export type MemoryHybridDeps = {
  nousRoot: string;
  defaultProjectSlug: string;
  /** Inject for tests */
  getPool?: typeof getPool;
  resolveProjectId?: typeof resolveProjectId;
  resolveLifecycleProjectId?: (slug: string) => string | null;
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

export type MemoryQueryClient = {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number }>;
  release?: () => void;
};

const RECORD_CLASSES = new Set<MemoryRecordClass>(['briefing', 'decision', 'continuity', 'unknown']);

export function dbSkipped(contract: string): MemoryDbFail {
  return {
    ok: false,
    error: 'db: skipped — NOUS_DATABASE_URL not set or pool unavailable',
    contract,
    db: {
      status: 'skipped',
      note: 'db: skipped — NOUS_DATABASE_URL not set or pool unavailable; memory hybrid requires Postgres',
    },
  };
}

export function dbError(contract: string, msg: string): MemoryDbFail {
  return {
    ok: false,
    error: `db: error — ${msg}`,
    contract,
    db: { status: 'error', note: `db: error — ${msg}` },
  };
}

/**
 * Stable write-time rejection for decision-class content that carries no
 * supported authority ID. Such rows would be unreadable through the
 * active-only recall gate, so we fail closed instead of retaining
 * permanently invisible decision continuity.
 */
export function decisionAuthorityIdRequiredReject(contract: string): MemoryDbFail & { reason: string } {
  return {
    ok: false,
    error: `decision authority ID required — content is decision-class but no supported authority ID (${MEMORY_DECISION_AUTHORITY_ID_RE.source}) was found.`,
    contract,
    db: { status: 'error', note: 'validation: decision-class content requires a supported authority ID' },
    reason: 'decision_authority_id_required',
  };
}

export function isMemoryForgetEnabled(env: NodeJS.ProcessEnv = process.env, override?: boolean): boolean {
  if (typeof override === 'boolean') return override;
  const raw = (env.NOUS_MEMORY_FORGET_ENABLED || env.NOUS_MEMORY_FORGET || '').trim().toLowerCase();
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
  // Decision: DEC-{1,3}, C-{3} (supported authority vocabulary),
  // keputusan/decide/decision keywords.
  if (
    new RegExp(MEMORY_DECISION_AUTHORITY_ID_RE.source, 'i').test(text) ||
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
  // A supported authority ID alone is decision-shaped even without an
  // explicit keyword, so extraction and classification cannot disagree.
  if (new RegExp(MEMORY_DECISION_AUTHORITY_ID_RE.source, 'i').test(text)) {
    return { recordClass: 'decision', recordClassSource: 'heuristic' };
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

/**
 * Derive a stable idempotency key for a retain from stable facts only:
 * projectSlug, kind ('turn'), sessionId (or empty), and a bounded digest of
 * the storable (secret-redacted) content. Never uses timestamps, random, or
 * volatile metadata, so replays of the same retain converge to one row while
 * distinct content/sessions stay separate. The returned key fits the same
 * charset/length rule as caller-supplied keys.
 */
export function deriveRetainIdempotencyKey(args: {
  projectSlug: string;
  sessionId: string | null;
  content: string;
}): string {
  const projectSlug = (args.projectSlug || '').slice(0, 80);
  const sessionId = (args.sessionId || '').slice(0, 200);
  // Single composite digest keeps the key fixed-length (fits the ≤200-char
  // idempotency key rule) regardless of slug/session sizes.
  const digest = createHash('sha256')
    .update(canonicalJson({ projectSlug, sessionId, content: args.content }))
    .digest('hex');
  return `retain:${digest}`;
}

/**
 * Stable fingerprint of the retain request used for conflict detection.
 * For explicit keys the caller promised "same operation", so caller metadata
 * is part of the promise (matches checkpoint's idempotency_conflict check).
 * For derived keys the content digest is already in the key, so volatile
 * metadata (attempt counters etc.) is excluded — replays must dedupe, not conflict.
 */
export function retainRequestFingerprint(args: {
  content: string;
  evidenceRef: EvidencePointer | null;
  metadata?: Record<string, unknown>;
}): string {
  return createHash('sha256')
    .update(canonicalJson(
      args.metadata
        ? { content: args.content, evidenceRef: args.evidenceRef, metadata: args.metadata }
        : { content: args.content, evidenceRef: args.evidenceRef },
    ))
    .digest('hex');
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

/**
 * Extract unique decision authority IDs from content (DEC-xxx / C-xxx).
 * Fails closed: non-string or malformed input yields [] and never throws.
 */
export function extractDecisionAuthorityIds(input: unknown): string[] {
  const text = typeof input === 'string' ? input : '';
  if (!text) return [];
  const ids = new Set<string>();
  // Same source as classification (single vocabulary), but a fresh global
  // instance per call so lastIndex state can never hang or skip matches.
  const re = new RegExp(MEMORY_DECISION_AUTHORITY_ID_RE.source, 'gi');
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    ids.add(match[1].toUpperCase());
    if (match.index === re.lastIndex) re.lastIndex++;
  }
  return [...ids];
}

/** Bound + redact a rationale string for annotation output. */
export function boundedRationale(text: string, max: number): string {
  return redactSecrets(String(text || '').slice(0, max)).redacted;
}

/** Convert a raw decision_authority_store row into the invalidation-core row shape. */
export function storedAuthorityFromRow(row: Record<string, unknown>): StoredDecisionAuthority {
  return {
    decisionId: String(row.decision_id),
    eventId: String(row.event_id),
    supersedesDecisionId: row.supersedes_decision_id ? String(row.supersedes_decision_id) : null,
    supersededByDecisionId: row.superseded_by_decision_id ? String(row.superseded_by_decision_id) : null,
    state: row.state === 'superseded' ? 'superseded' : 'active',
    rationale: String(row.rationale ?? ''),
  };
}

/**
 * Read ALL decision_authority_store rows for one project (active + superseded).
 * Callers must issue this exactly once per recall/status and pass the single
 * snapshot into every page gate — never per-hit and never per-page. Fails
 * closed on any error.
 */
export async function readProjectDecisionAuthorities(opts: {
  projectId: string;
  client: MemoryQueryClient;
}): Promise<
  | { ok: true; authorities: StoredDecisionAuthority[] }
  | { ok: false; error: string }
> {
  if (!opts.projectId) return { ok: false, error: 'missing_project_id' };
  try {
    const result = await opts.client.query(
      'SELECT * FROM decision_authority_store WHERE project_id = $1',
      [opts.projectId],
    );
    const authorities = (result.rows ?? []).map(storedAuthorityFromRow);
    return { ok: true, authorities };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Resolve one decision ID to its bounded, redacted supersession annotation (null = unresolvable). */
export function decisionAnnotationFor(
  authorities: StoredDecisionAuthority[],
  requestedId: string,
): DecisionAuthorityAnnotation | null {
  // Reuse the ratified invalidation core for forward-walk / cycle / broken-chain
  // semantics; never keep a private duplicate of authority chain resolution.
  const resolved = resolveAuthorityChain(authorities, requestedId);
  if (!resolved.ok) return null;

  const predecessorChain: DecisionAuthorityAnnotation['predecessorChain'] = resolved.predecessorChain
    .slice(0, DECISION_ANNOTATION_CHAIN_MAX)
    .map((entry) => ({
      decisionId: entry.decisionId,
      state: entry.state,
      rationale: boundedRationale(entry.rationale, DECISION_ANNOTATION_CHAIN_RATIONALE_MAX),
      supersedesDecisionId: entry.supersedesDecisionId,
      supersededByDecisionId: entry.supersededByDecisionId,
    }));

  return {
    requestedId: resolved.decision.decisionId,
    isActive: resolved.isActive,
    supersededByDecisionId: resolved.decision.supersededByDecisionId,
    activeAuthorityId: resolved.activeAuthority.decisionId,
    activeRationale: boundedRationale(
      resolved.activeAuthority.rationale,
      DECISION_ANNOTATION_ACTIVE_RATIONALE_MAX,
    ),
    predecessorChain,
  };
}

type DecisionGateResult = {
  rows: any[];
  excluded: number;
  annotations: Map<string, DecisionAuthorityAnnotation> | null;
};

/**
 * Default generic recall/status gate: decision-class rows are kept only when every
 * extracted DEC-N/C-N authority ID resolves to an active row (fail-closed).
 * Explicit includeSupersededDecisionAuthority may keep superseded decision rows
 * with a bounded annotation. Unknown IDs stay excluded in both modes.
 *
 * Returns only the number of excluded decision rows (and annotations); the
 * caller aggregates counts across pages so each recall/status emits exactly
 * one warning, not one per page.
 */
export async function gateDecisionRows(opts: {
  rows: any[];
  authorities: StoredDecisionAuthority[] | null;
  includeSupersededDecisionAuthority: boolean;
}): Promise<DecisionGateResult> {
  const decisionRows = opts.rows.filter((row) => {
    const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
    const resolved = resolveRecordClassification(String(row.content ?? ''), meta);
    return resolved.recordClass === 'decision';
  });
  if (decisionRows.length === 0) {
    return { rows: opts.rows, excluded: 0, annotations: null };
  }

  if (!opts.authorities) {
    return {
      rows: opts.rows.filter((row) => !decisionRows.includes(row)),
      excluded: decisionRows.length,
      annotations: null,
    };
  }

  const byId = new Map(opts.authorities.map((a) => [a.decisionId, a]));
  const annotations = opts.includeSupersededDecisionAuthority
    ? new Map<string, DecisionAuthorityAnnotation>()
    : null;
  const kept: any[] = [];
  let excluded = 0;

  for (const row of opts.rows) {
    const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
    const resolved = resolveRecordClassification(String(row.content ?? ''), meta);
    if (resolved.recordClass !== 'decision') {
      kept.push(row);
      continue;
    }

    const ids = extractDecisionAuthorityIds(String(row.content ?? ''));
    const rowAnnotations: DecisionAuthorityAnnotation[] = [];
    for (const id of ids) {
      const annotation = decisionAnnotationFor(opts.authorities, id);
      if (annotation) rowAnnotations.push(annotation);
    }
    const allResolved = ids.length > 0 && rowAnnotations.length === ids.length;
    if (!allResolved) {
      // Unknown ID (or broken/cyclic chain) stays excluded in both modes.
      excluded++;
      continue;
    }

    const allActive = ids.every((id) => {
      const authority = byId.get(id);
      return authority !== undefined
        && authority.state === 'active'
        && !authority.supersededByDecisionId;
    });
    if (!opts.includeSupersededDecisionAuthority && !allActive) {
      excluded++;
      continue;
    }

    kept.push(row);
    if (annotations) annotations.set(String(row.id), rowAnnotations[0]);
  }

  return { rows: kept, excluded, annotations };
}

export function clampLimit(n: unknown, def = 10, max = 50): number {
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.floor(n) : def;
  return Math.max(1, Math.min(max, v));
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => `${JSON.stringify(key)}:${canonicalJson(nested)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function rowToRecord(row: any): MemoryRecordView {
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

export async function withDbClient<T>(
  deps: MemoryHybridDeps,
  contract: string,
  fn: (client: MemoryQueryClient, poolNote: string) => Promise<T | MemoryDbFail>,
): Promise<T | MemoryDbFail> {
  const poolFn = deps.getPool ?? getPool;
  const pool = await poolFn();
  if (!pool) return dbSkipped(contract);

  let client: MemoryQueryClient | null = null;
  try {
    client = (await (pool as { connect: () => Promise<MemoryQueryClient> }).connect()) as MemoryQueryClient;
    if (!client) return dbError(contract, 'pool.connect returned null');
    return await fn(client, 'db: ok');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return dbError(contract, msg);
  } finally {
    if (client) {
      try {
        client.release?.();
      } catch {
        /* ignore */
      }
    }
  }
}

export async function withMemoryTransaction<T>(
  client: MemoryQueryClient,
  fn: () => Promise<T>,
): Promise<T> {
  await client.query('BEGIN');
  try {
    const result = await fn();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* preserve the original failure */
    }
    throw error;
  }
}

export async function countPriorDecisionFingerprints(
  client: MemoryQueryClient,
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

export async function buildClassificationForWrite(
  client: MemoryQueryClient,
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

export async function insertRecordAndOutbox(
  client: MemoryQueryClient,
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

export function classificationMeta(classification: MemoryClassification): Record<string, unknown> {
  return {
    recordClass: classification.recordClass,
    recordClassSource: classification.recordClassSource,
    title: classification.title,
    isNewDecision: classification.isNewDecision,
    contentFingerprint: classification.contentFingerprint,
  };
}

export async function loadPriorDecisionFingerprints(
  client: MemoryQueryClient,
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

export function hitsFromRows(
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

export function forgetDisabledReject(contract: string): MemoryDbFail & { reason: string; forgetEnabled: false } {
  return {
    ok: false,
    error:
      'memory forget is disabled (set NOUS_MEMORY_FORGET_ENABLED=true to enable). Safe reject — no records changed.',
    contract,
    db: { status: 'skipped', note: 'forget disabled by env/flag' },
    reason: 'forget_disabled',
    forgetEnabled: false,
  };
}

export async function selectForgetCandidates(
  client: MemoryQueryClient,
  input: {
    projectSlug?: string;
    recordIds?: string[];
    olderThanDays?: number;
    kind?: MemoryKind | 'any';
  },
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

export async function memoryRetain(
  input: MemoryRetainInput,
  deps: MemoryHybridDeps,
): Promise<
  | {
      ok: true;
      contract: typeof MEMORY_RETAIN_CONTRACT;
      record: MemoryRecordView;
      classification: MemoryClassification;
      /** True when this retain replayed an existing idempotency key (no new row). */
      deduped: boolean;
      notes: string[];
      mayTreatAsPassProof: false;
      db: { status: 'ok'; note: string };
    }
  | (MemoryDbFail & { reason?: string })
> {
  const content = typeof input.content === 'string' ? input.content.trim() : '';
  if (!content) {
    return {
      ok: false,
      error: 'content is required',
      contract: MEMORY_RETAIN_CONTRACT,
      db: { status: 'error', note: 'validation: content is required' },
      reason: 'missing_content',
    };
  }

  const idempotencyKey = input.idempotencyKey?.trim() || null;
  if (idempotencyKey && !MEMORY_IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
    return {
      ok: false,
      error: 'invalid idempotency key',
      contract: MEMORY_RETAIN_CONTRACT,
      db: { status: 'error', note: 'validation: invalid idempotency key' },
      reason: 'invalid_idempotency_key',
    };
  }

  const projectSlug = (input.projectSlug?.trim() || deps.defaultProjectSlug).slice(0, 80);
  const sessionId = input.sessionId?.trim()?.slice(0, 200) || null;
  const metadata = input.metadata && typeof input.metadata === 'object' ? input.metadata : {};

  return withDbClient(deps, MEMORY_RETAIN_CONTRACT, async (client) => withMemoryTransaction(client, async () => {
    const classification = await buildClassificationForWrite(client, projectSlug, content, input);
    if (
      classification.recordClass === 'decision'
      && extractDecisionAuthorityIds(content).length === 0
    ) {
      return decisionAuthorityIdRequiredReject(MEMORY_RETAIN_CONTRACT);
    }
    const storableContent = boundedStorableContent(content);
    // Replay idempotency from stable facts only — never timestamps, random ids,
    // or volatile retry metadata. Explicit caller keys win when supplied.
    const effectiveKey = idempotencyKey
      ?? deriveRetainIdempotencyKey({ projectSlug, sessionId, content: storableContent });
    // Conflict fingerprint: for explicit keys the caller's metadata is part of
    // the exactly-once promise (same rule as checkpoint); for derived keys the
    // content digest is already inside the key, so volatile metadata is excluded.
    const requestFingerprint = retainRequestFingerprint(
      idempotencyKey
        ? { content: storableContent, evidenceRef: null, metadata }
        : { content: storableContent, evidenceRef: null },
    );
    const { record, deduped } = await insertRecordAndOutbox(client, deps, {
      projectSlug,
      kind: 'turn',
      idempotencyKey: effectiveKey,
      content: storableContent,
      evidenceRef: null,
      trustTier: 'continuity',
      sessionId,
      metadata: {
        ...metadata,
        ...classificationMeta(classification),
        source: 'memory_retain',
        idempotencyFingerprint: requestFingerprint,
      },
    });
    if (deduped && idempotencyKey && record.metadata.idempotencyFingerprint !== requestFingerprint) {
      return {
        ok: false as const,
        error: 'retain idempotency conflict',
        contract: MEMORY_RETAIN_CONTRACT,
        db: {
          status: 'error' as const,
          note: 'validation: idempotency key reused with changed input',
        },
        reason: 'idempotency_conflict',
      };
    }
    return {
      ok: true as const,
      contract: MEMORY_RETAIN_CONTRACT,
      record,
      classification,
      deduped,
      notes: [
        MEMORY_CONTINUITY_NOTES,
        deduped
          ? 'Replay deduped — existing record returned; no duplicate row (idempotency key).'
          : 'Turn retained; not evidence; not PASS proof.',
      ],
      mayTreatAsPassProof: false as const,
      db: {
        status: 'ok' as const,
        note: deduped
          ? 'db: ok — deduped (idempotent retain replay)'
          : 'db: ok — turn + outbox(postgres/sent)',
      },
    };
  }));
}
