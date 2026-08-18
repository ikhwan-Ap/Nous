import { containsBareSecret } from '../security/redaction.js';

export const GRAPH_TAG_TYPES = [
  'task_link',
  'acceptance_link',
  'decision_link',
  'changed_since_checkpoint',
  'evidence_missing',
  'risk',
  'stale_reference',
] as const;
export type GraphTagType = (typeof GRAPH_TAG_TYPES)[number];

export const GRAPH_AUTHORITY_KINDS = [
  'plan',
  'task',
  'acceptance',
  'decision',
  'checkpoint',
  'evidence',
] as const;
export type GraphAuthorityKind = (typeof GRAPH_AUTHORITY_KINDS)[number];

export const GRAPH_ANNOTATION_STATUSES = [
  'active',
  'stale_requires_revalidation',
] as const;
export type GraphAnnotationStatus = (typeof GRAPH_ANNOTATION_STATUSES)[number];

export type GraphAnnotationError = { code: string; field?: string; message: string };
export type GraphAnnotationResult = { ok: true } | { ok: false; errors: GraphAnnotationError[] };

export type AnnotationWriteInput = {
  projectId: string;
  graphDigest: string;
  nodeId: string;
  tagType: string;
  authorityRef: string;
  authorityKind: string;
  metadata: Record<string, unknown>;
  status: string;
};

export type AnnotationAuthorityResolution = {
  resolvable: boolean;
  state: string;
};

const ok = (): GraphAnnotationResult => ({ ok: true });
const fail = (errors: GraphAnnotationError[]): GraphAnnotationResult => ({ ok: false, errors });

export const GRAPH_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
export const GRAPH_DIGEST_RE = /^[0-9a-f]{64}$/;
const NODE_ID_MAX_CHARS = 240;
const METADATA_MAX_BYTES = 8 * 1024;
const METADATA_MAX_DEPTH = 32;

const DRIVE_LETTER_RE = /^[A-Za-z]:[\\/]/;
const TRAVERSAL_SEGMENT_RE = /(^|[\\/])\.\.([\\/]|$)/;

const RAW_KEY_PREFIXES = [
  'transcript',
  'stdout',
  'stderr',
  'rawoutput',
  'prompttext',
  'toolresponse',
  'toolresult',
] as const;
const RAW_KEY_EXACT = new Set([
  'sourcecode',
  'filecontent',
  'assistantmessage',
  'prompt',
  'source',
  'body',
  'content',
  'logs',
  'diff',
]);
const RAW_KEY_BODY_SUFFIXES = ['body', 'content', 'excerpt', 'output', 'outputs', 'raw', 'tail', 'text'] as const;
const normalizeKey = (key: string): string => key.toLowerCase().replace(/[^a-z0-9]/g, '');
const rawKey = (key: string): boolean => {
  const normalized = normalizeKey(key);
  if (RAW_KEY_EXACT.has(normalized)) return true;
  return RAW_KEY_PREFIXES.some((prefix) => {
    if (!normalized.startsWith(prefix)) return false;
    const suffix = normalized.slice(prefix.length);
    return suffix === '' || RAW_KEY_BODY_SUFFIXES.some((body) => suffix.startsWith(body));
  });
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function metadataByteSize(metadata: unknown): number | null {
  try {
    return Buffer.byteLength(JSON.stringify(metadata) ?? '', 'utf8');
  } catch {
    return null;
  }
}

// Iterative traversal so an arbitrarily deep object can never overflow the call
// stack; depth is bounded to METADATA_MAX_DEPTH. Returns rawKey/forbidden/depth
// signals, never throws.
function inspectMetadata(metadata: unknown):
  | { ok: true }
  | { ok: false; reason: 'raw'; key: string }
  | { ok: false; reason: 'depth' }
  | { ok: false; reason: 'secret' } {
  const stack: Array<{ value: unknown; depth: number }> = [{ value: metadata, depth: 0 }];
  while (stack.length) {
    const { value, depth } = stack.pop()!;
    if (depth > METADATA_MAX_DEPTH) return { ok: false, reason: 'depth' };
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== null && typeof item === 'object') stack.push({ value: item, depth: depth + 1 });
      }
      continue;
    }
    if (!isPlainObject(value)) continue;
    for (const [key, nested] of Object.entries(value)) {
      if (rawKey(key)) return { ok: false, reason: 'raw', key };
      if (nested !== null && typeof nested === 'object') stack.push({ value: nested, depth: depth + 1 });
    }
  }
  const serialized = (() => {
    try {
      return JSON.stringify(metadata);
    } catch {
      return null;
    }
  })();
  if (serialized === null) return { ok: false, reason: 'secret' };
  if (containsBareSecret(serialized)) return { ok: false, reason: 'secret' };
  return { ok: true };
}

function badNodeId(nodeId: string): string | null {
  if (nodeId.length > NODE_ID_MAX_CHARS) return 'GRA_NODE_ID_TOO_LONG';
  if (DRIVE_LETTER_RE.test(nodeId)) return 'GRA_NODE_ID_TRAVERSAL';
  if (nodeId.startsWith('/') || nodeId.startsWith('\\')) return 'GRA_NODE_ID_TRAVERSAL';
  if (TRAVERSAL_SEGMENT_RE.test(nodeId)) return 'GRA_NODE_ID_TRAVERSAL';
  return null;
}

/**
 * Validate an annotation-write input against the ratified lifecycle-annotation
 * contract. Pure: every external fact (worker-computed digest, the node-id set
 * for that digest, and the authority lookup result) is injected.
 */
export function validateAnnotationWrite(options: {
  input: AnnotationWriteInput;
  computedDigest: string;
  nodeIds: ReadonlySet<string>;
  authority: AnnotationAuthorityResolution | null;
}): GraphAnnotationResult {
  const errors: GraphAnnotationError[] = [];
  const input = options.input as Partial<AnnotationWriteInput> | null | undefined;

  const projectId = typeof input?.projectId === 'string' ? input.projectId : '';
  if (!GRAPH_ID_RE.test(projectId)) {
    errors.push({ code: 'GRA_PROJECT_ID_INVALID', field: 'projectId', message: 'project_id must match the repo ID_RE pattern' });
  }

  const graphDigest = typeof input?.graphDigest === 'string' ? input.graphDigest : '';
  if (!GRAPH_DIGEST_RE.test(graphDigest)) {
    errors.push({ code: 'GRA_DIGEST_INVALID', field: 'graphDigest', message: 'graph_digest must be a lowercase 64-char sha256 hex digest' });
  } else if (graphDigest !== options.computedDigest) {
    errors.push({ code: 'GRA_DIGEST_MISMATCH', field: 'graphDigest', message: 'graph_digest must match the worker-computed graph digest' });
  }

  const nodeId = typeof input?.nodeId === 'string' ? input.nodeId : '';
  const traversalCode = nodeId === '' ? null : badNodeId(nodeId);
  if (traversalCode) {
    errors.push({ code: traversalCode, field: 'nodeId', message: 'node_id must be a bounded Graphify node identifier without traversal, drive letters, or leading slashes' });
  } else if (nodeId === '' || !options.nodeIds.has(nodeId)) {
    errors.push({ code: 'GRA_NODE_ID_ABSENT', field: 'nodeId', message: 'node_id is not present in the node set for this digest' });
  }

  if (!(GRAPH_TAG_TYPES as readonly string[]).includes(input?.tagType as string)) {
    errors.push({ code: 'GRA_TAG_TYPE_UNKNOWN', field: 'tagType', message: 'unknown graph annotation tag type' });
  }
  if (!(GRAPH_ANNOTATION_STATUSES as readonly string[]).includes(input?.status as string)) {
    errors.push({ code: 'GRA_STATUS_UNKNOWN', field: 'status', message: 'unknown graph annotation status' });
  }
  if (!(GRAPH_AUTHORITY_KINDS as readonly string[]).includes(input?.authorityKind as string)) {
    errors.push({ code: 'GRA_AUTHORITY_KIND_UNKNOWN', field: 'authorityKind', message: 'unknown authority kind' });
  }

  const authorityRef = typeof input?.authorityRef === 'string' ? input.authorityRef : '';
  if (!authorityRef) {
    errors.push({ code: 'GRA_AUTHORITY_REF_EMPTY', field: 'authorityRef', message: 'authority_ref is required' });
  } else if (authorityRef.length > 240) {
    errors.push({ code: 'GRA_AUTHORITY_REF_TOO_LONG', field: 'authorityRef', message: 'authority_ref exceeds 240 characters' });
  } else if (!options.authority || !options.authority.resolvable) {
    errors.push({ code: 'GRA_AUTHORITY_UNRESOLVED', field: 'authorityRef', message: 'authority_ref must resolve to an existing authority record' });
  } else if (options.authority.state !== 'active') {
    errors.push({ code: 'GRA_AUTHORITY_INACTIVE', field: 'authorityRef', message: 'authority_ref must resolve to an ACTIVE authority record' });
  }

  const metadata = input?.metadata;
  if (!isPlainObject(metadata)) {
    errors.push({ code: 'GRA_METADATA_INVALID', field: 'metadata', message: 'metadata must be a JSON object' });
  } else {
    const size = metadataByteSize(metadata);
    if (size === null) {
      errors.push({ code: 'GRA_METADATA_UNSERIALIZABLE', field: 'metadata', message: 'metadata cannot be serialized' });
    } else if (size > METADATA_MAX_BYTES) {
      errors.push({ code: 'GRA_METADATA_TOO_LARGE', field: 'metadata', message: 'metadata exceeds 8 KiB serialized' });
    }
    const inspected = inspectMetadata(metadata);
    if (inspected.ok === false && inspected.reason === 'depth') {
      errors.push({ code: 'GRA_METADATA_TOO_DEEP', field: 'metadata', message: 'metadata exceeds 32 levels of nesting' });
    } else if (inspected.ok === false && inspected.reason === 'raw') {
      errors.push({ code: 'GRA_METADATA_RAW_FORBIDDEN', field: inspected.key, message: 'raw prompt/transcript/output content is forbidden in annotation metadata' });
    } else if (inspected.ok === false && inspected.reason === 'secret') {
      errors.push({ code: 'GRA_METADATA_SECRET_FORBIDDEN', field: 'metadata', message: 'metadata must not contain bare secret material' });
    }
  }

  return errors.length ? fail(errors) : ok();
}

/**
 * Forward-only SQL DDL TEXT for migration file
 * `architecture/db/migrations/2026-08-16_graph_lifecycle_annotations.sql`.
 * This file is NEVER applied by this module; the constant is documentation +
 * the single source of truth the apply-kit ships verbatim.
 */
export const GRAPH_LIFECYCLE_ANNOTATIONS_DDL = `-- ============================================================
-- Graphify lifecycle-annotation contract (slice G0).
--
-- Annotations are written ONLY by the graph worker during build
-- reconciliation; they are never an MCP write mode. This DDL is
-- forward-only and is NEVER applied by application code.
--
-- Ratified changed-reference detection: node-id absence only.
-- graph_digest = sha256 hex of whole graph.json bytes (never an
-- in-file topology_signature). Retention-deleted graph leaves
-- annotations active until the next build reconciliation; matching
-- active refs are copied to the new digest on reconcile.
--
-- No FK to replaceable graph files. No CHECK enums for tag/kind:
-- those vocabularies are app-layer validated (this module).
-- ============================================================

CREATE TABLE IF NOT EXISTS graph_lifecycle_annotations (
  id BIGSERIAL PRIMARY KEY,
  project_id TEXT NOT NULL,
  graph_digest CHAR(64) NOT NULL,
  node_id VARCHAR(240) NOT NULL,
  tag_type VARCHAR(64) NOT NULL,
  authority_ref VARCHAR(240) NOT NULL,
  authority_kind VARCHAR(32) NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(32) NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, graph_digest, node_id, tag_type, authority_ref)
);

CREATE INDEX IF NOT EXISTS idx_graph_lifecycle_annotations_digest
  ON graph_lifecycle_annotations (project_id, graph_digest);

CREATE INDEX IF NOT EXISTS idx_graph_lifecycle_annotations_status
  ON graph_lifecycle_annotations (project_id, status, updated_at DESC);

-- Ratified second table: worker-owned per-project build state. Mirrors the
-- decision_invalidation_cursor shape (one row per project, worker advances it
-- only after a reconciled batch commits).
CREATE TABLE IF NOT EXISTS graphify_build_state (
  project_id TEXT PRIMARY KEY,
  pending_build_at TIMESTAMPTZ,
  source_fingerprint TEXT,
  prepared_fingerprint CHAR(64),
  prepared_digest CHAR(64),
  last_published_digest CHAR(64),
  last_published_at TIMESTAMPTZ,
  in_flight BOOLEAN NOT NULL DEFAULT FALSE,
  cursor_last_event_id BIGINT NOT NULL DEFAULT 0,
  stale_queued INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;
