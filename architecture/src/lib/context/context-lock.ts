import { createHash } from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

export type ContextIntentParts = {
  question?: string;
  mode?: string;
  projectSlug?: string;
  targets?: unknown;
  includePaths?: unknown;
  patterns?: unknown;
  roles?: unknown;
  evidenceMode?: unknown;
  maxContextChars?: unknown;
};

export type ContextSnapshotScanFileBlock = {
  path: string;
  content: string;
  status: string;
};

/** Structured scan sidecar so file_review/batch_audit can slice frozen evidence without live re-scan. */
export type ContextSnapshotScanV1 = {
  files: string[];
  evidence: string;
  completeness: {
    complete: boolean;
    requestedFiles: number;
    fullFiles: number;
    summarizedFiles: number;
    truncatedFiles: number;
    omittedFiles: number;
  };
  fileBlocks: ContextSnapshotScanFileBlock[];
};

export type ContextLockInfo = {
  /** True when a pack snapshot was pinned for this job (in-process or async disk freeze). */
  frozen: boolean;
  /** sha256 hex prefix of request intent (args), not file contents. */
  intentDigest?: string;
  /** sha256 hex prefix of pinned pack text when frozen. */
  digest?: string;
  /** Absolute or hermes-relative path to frozen pack JSON (async freeze). */
  snapshotPath?: string;
  scope?: 'dispatch' | 'in_process_job' | 'async_dispatch_snapshot';
  packPolicy?: string;
  /** Present when freeze failed or freeze is incomplete — never set alongside fake frozen:true. */
  warning?: string | null;
  /** Snapshot itself was built truncated/degraded. */
  contextTruncated?: boolean;
  /** Documented residual risk even when frozen:true (informational; not a failure). */
  residualRisk?: string;
  /**
   * True when live evidence was appended after freeze (e.g. evidenceWorkers).
   * Forces degraded / blocks auto-promote — never treat as clean frozen PASS.
   */
  liveEvidenceAppended?: boolean;
};

export type ContextSnapshotV1 = {
  version: 1;
  caseId: string;
  projectSlug: string;
  intentDigest: string;
  digest: string;
  createdAt: string;
  context: string;
  contextTruncated: boolean;
  evidenceMode?: string;
  mode?: string;
  question?: string;
  packPolicy: 'async_dispatch_snapshot';
  residualRisk?: string;
  /** Optional structured scan for per-file / per-batch slice (file_review / batch_audit). */
  scan?: ContextSnapshotScanV1;
};

const ASYNC_FREEZE_RESIDUAL_RISK =
  'Frozen pack+scan snapshot is authoritative for role LLM context (team_review/execution/file_review/batch_audit async). Residual: mission/route metadata may still be built live; evidenceWorkers are disabled under frozenContext — if live append somehow occurs, liveEvidenceAppended=true forces degraded and blocks auto-promote.';

/** Modes that can consume a dispatch-time pack(+scan) snapshot. */
export const ASYNC_FREEZE_CONSUMABLE_MODES = ['team_review', 'execution', 'file_review', 'batch_audit'] as const;
export type AsyncFreezeConsumableMode = (typeof ASYNC_FREEZE_CONSUMABLE_MODES)[number];

export function modeConsumesAsyncFreeze(mode: string): mode is AsyncFreezeConsumableMode {
  return (ASYNC_FREEZE_CONSUMABLE_MODES as readonly string[]).includes(mode);
}

const pinnedPacks = new Map<string, { digest: string; context: string }>();

export function computeContextIntentDigest(parts: ContextIntentParts): string {
  const payload = JSON.stringify({
    question: parts.question ?? '',
    mode: parts.mode ?? '',
    projectSlug: parts.projectSlug ?? '',
    targets: parts.targets ?? null,
    includePaths: parts.includePaths ?? null,
    patterns: parts.patterns ?? null,
    roles: parts.roles ?? null,
    evidenceMode: parts.evidenceMode ?? null,
    maxContextChars: parts.maxContextChars ?? null,
  });
  return createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

export function computePackDigest(context: string): string {
  return createHash('sha256').update(String(context || '')).digest('hex').slice(0, 16);
}

/**
 * Pin pack once per caseId for the in-process job. Subsequent calls return the
 * original pack and refuse mid-run rebuild (callers must use returned context).
 */
export function pinContextPack(caseId: string, context: string): { digest: string; context: string; reused: boolean } {
  const key = String(caseId || '').trim();
  if (!key) {
    const digest = computePackDigest(context);
    return { digest, context: String(context || ''), reused: false };
  }
  const existing = pinnedPacks.get(key);
  if (existing) {
    return { digest: existing.digest, context: existing.context, reused: true };
  }
  const text = String(context || '');
  const digest = computePackDigest(text);
  pinnedPacks.set(key, { digest, context: text });
  return { digest, context: text, reused: false };
}

export function getPinnedContextPack(caseId: string): { digest: string; context: string } | undefined {
  const key = String(caseId || '').trim();
  if (!key) return undefined;
  return pinnedPacks.get(key);
}

/** Test helper — clear in-process pins. */
export function clearPinnedContextPacks(): void {
  pinnedPacks.clear();
}

function safeSlug(projectSlug: string): string {
  return (projectSlug || '_hermes').replace(/[^a-z0-9_-]/gi, '_');
}

export function contextSnapshotsDir(hermesRoot: string, projectSlug: string): string {
  const dir = join(hermesRoot, 'projects', safeSlug(projectSlug), 'runtime', 'evidence', 'context-snapshots');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

export function contextSnapshotPath(hermesRoot: string, projectSlug: string, caseId: string): string {
  const safeCase = String(caseId || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  return join(contextSnapshotsDir(hermesRoot, projectSlug), `${safeCase}.json`);
}

export function writeContextSnapshot(
  hermesRoot: string,
  projectSlug: string,
  snapshot: Omit<ContextSnapshotV1, 'version' | 'digest' | 'createdAt' | 'packPolicy'> & {
    digest?: string;
    createdAt?: string;
  },
): { snapshotPath: string; digest: string; snapshot: ContextSnapshotV1 } {
  const context = String(snapshot.context || '');
  const digest = snapshot.digest || computePackDigest(context);
  const full: ContextSnapshotV1 = {
    version: 1,
    caseId: snapshot.caseId,
    projectSlug: safeSlug(projectSlug),
    intentDigest: snapshot.intentDigest,
    digest,
    createdAt: snapshot.createdAt || new Date().toISOString(),
    context,
    contextTruncated: snapshot.contextTruncated === true,
    evidenceMode: snapshot.evidenceMode,
    mode: snapshot.mode,
    question: snapshot.question,
    packPolicy: 'async_dispatch_snapshot',
    residualRisk: snapshot.residualRisk || ASYNC_FREEZE_RESIDUAL_RISK,
    ...(snapshot.scan ? { scan: snapshot.scan } : {}),
  };
  const snapshotPath = contextSnapshotPath(hermesRoot, projectSlug, snapshot.caseId);
  writeFileSync(snapshotPath, JSON.stringify(full, null, 2), 'utf8');
  return { snapshotPath, digest, snapshot: full };
}

export function loadContextSnapshot(snapshotPath: string): ContextSnapshotV1 | null {
  const path = String(snapshotPath || '').trim();
  if (!path || !existsSync(path)) return null;
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as ContextSnapshotV1;
    if (!raw || raw.version !== 1 || typeof raw.context !== 'string' || typeof raw.digest !== 'string') {
      return null;
    }
    const recomputed = computePackDigest(raw.context);
    if (recomputed !== raw.digest) {
      // Tamper / corruption — refuse to use
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

/** Honest unfrozen lock when async freeze failed or mode cannot consume snapshot. */
export function buildDispatchContextLock(intentDigest: string, warning?: string): ContextLockInfo {
  return {
    frozen: false,
    intentDigest,
    scope: 'dispatch',
    packPolicy: 'build_once_at_job_start_in_process',
    warning:
      warning
      || 'Context is NOT frozen across async dispatch/process boundary. Intent digest recorded only. Pack pins once at job start in-process; mid-run rebuild forbidden for that caseId. Repo/files may still change before job start — revalidate with repo_* before treating PASS as current-state truth.',
  };
}

export function buildInProcessFrozenLock(opts: {
  intentDigest?: string;
  digest: string;
}): ContextLockInfo {
  return {
    frozen: true,
    intentDigest: opts.intentDigest,
    digest: opts.digest,
    scope: 'in_process_job',
    packPolicy: 'pinned_once_per_case',
    warning: null,
  };
}

/** Async dispatch succeeded in writing a pack snapshot the runner must load. */
export function buildAsyncFrozenLock(opts: {
  intentDigest: string;
  digest: string;
  snapshotPath: string;
  contextTruncated?: boolean;
  residualRisk?: string;
  liveEvidenceAppended?: boolean;
}): ContextLockInfo {
  const live = opts.liveEvidenceAppended === true;
  return {
    frozen: true,
    intentDigest: opts.intentDigest,
    digest: opts.digest,
    snapshotPath: opts.snapshotPath,
    scope: 'async_dispatch_snapshot',
    packPolicy: 'disk_snapshot_at_dispatch',
    warning: live
      ? 'Frozen snapshot loaded but live evidence was appended after freeze (liveEvidenceAppended=true). Treat as degraded; do not auto-promote.'
      : null,
    contextTruncated: opts.contextTruncated === true ? true : undefined,
    residualRisk: opts.residualRisk || ASYNC_FREEZE_RESIDUAL_RISK,
    ...(live ? { liveEvidenceAppended: true } : {}),
  };
}

/**
 * Freeze pack text (+ optional structured scan) to disk + in-process pin.
 * Returns frozen:true only when write+pin succeed. Never fakes frozen:true on failure.
 */
export function freezeContextAtDispatch(input: {
  hermesRoot: string;
  projectSlug: string;
  caseId: string;
  intentDigest: string;
  context: string;
  contextTruncated?: boolean;
  evidenceMode?: string;
  mode?: string;
  question?: string;
  scan?: ContextSnapshotScanV1;
}): { ok: true; contextLock: ContextLockInfo; snapshot: ContextSnapshotV1; snapshotPath: string }
  | { ok: false; contextLock: ContextLockInfo; error: string } {
  try {
    const text = String(input.context || '');
    if (!text.trim()) {
      return {
        ok: false,
        error: 'empty_context',
        contextLock: buildDispatchContextLock(input.intentDigest, 'Async context freeze failed: empty context pack.'),
      };
    }
    const written = writeContextSnapshot(input.hermesRoot, input.projectSlug, {
      caseId: input.caseId,
      projectSlug: input.projectSlug,
      intentDigest: input.intentDigest,
      context: text,
      contextTruncated: input.contextTruncated === true,
      evidenceMode: input.evidenceMode,
      mode: input.mode,
      question: input.question,
      scan: input.scan,
    });
    pinContextPack(input.caseId, text);
    return {
      ok: true,
      snapshot: written.snapshot,
      snapshotPath: written.snapshotPath,
      contextLock: buildAsyncFrozenLock({
        intentDigest: input.intentDigest,
        digest: written.digest,
        snapshotPath: written.snapshotPath,
        contextTruncated: input.contextTruncated === true,
      }),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: message,
      contextLock: buildDispatchContextLock(
        input.intentDigest,
        `Async context freeze failed: ${message}. Job will rebuild at start (frozen=false).`,
      ),
    };
  }
}

function normSnapPath(path: string): string {
  return String(path || '').replace(/\\/g, '/').replace(/^\.\//, '');
}

/** Look up a single frozen file evidence block by path (normalized). */
export function getFrozenFileBlock(
  scan: ContextSnapshotScanV1 | undefined,
  path: string,
): ContextSnapshotScanFileBlock | undefined {
  if (!scan?.fileBlocks?.length) return undefined;
  const want = normSnapPath(path);
  return scan.fileBlocks.find((b) => normSnapPath(b.path) === want);
}

/** Join frozen evidence blocks for a subset of paths (batch_audit / multi-target). */
export function sliceFrozenScanEvidence(
  scan: ContextSnapshotScanV1 | undefined,
  paths: string[],
): { evidence: string; missing: string[]; found: string[] } {
  const found: string[] = [];
  const missing: string[] = [];
  const blocks: string[] = [];
  for (const path of paths) {
    const block = getFrozenFileBlock(scan, path);
    if (block) {
      found.push(path);
      blocks.push(block.content);
    } else {
      missing.push(path);
    }
  }
  return {
    evidence: blocks.join('\n\n---\n\n'),
    missing,
    found,
  };
}

export const ASYNC_CONTEXT_FREEZE_RESIDUAL_RISK = ASYNC_FREEZE_RESIDUAL_RISK;
