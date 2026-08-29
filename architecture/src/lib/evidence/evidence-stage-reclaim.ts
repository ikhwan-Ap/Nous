import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { SCRATCH_RE, SLUG_RE, SOURCE_STAGE_RE, pathHasReparsePoint, stagingDir } from './evidence-publication.js';

export type EvidenceStageReclaimResult = {
  /** Total files removed; the sum of the two categories below. */
  removed: number;
  /** Orphaned private scratch temps removed. */
  removedScratch: number;
  /** Durable shared source stages removed; always 0 without reservation facts. */
  removedStages: number;
  totalFilesBefore: number;
  totalBytesBefore: number;
};

export type EvidenceStageReclaimCeilings = {
  maxFiles?: number;
  maxBytes?: number;
  /**
   * Digests that an admitted-but-unfinalized reservation may still need as its
   * only recovery source. Supplying this set is what makes durable stages
   * eligible at all.
   *
   * Its ABSENCE and an EMPTY SET mean different things, deliberately.
   * `undefined` is "I have no reservation facts", and the lane fails closed by
   * treating every stage as potentially needed. An empty set is a positive
   * statement from a caller that did query: "nothing is unfinalized", which
   * makes every aged unreferenced stage reclaimable. Collapsing the two would
   * either delete stages a crashed publisher still needs, or grow forever.
   */
  protectedDigests?: ReadonlySet<string>;
};

/**
 * Reclaim this lane's own orphaned artifacts inside its own bounded directory.
 *
 * TWO CATEGORIES, TWO DIFFERENT SAFETY ARGUMENTS.
 *
 * Private scratch (`.<digest>.<pid>.<n>.tmp`) is owned by exactly one attempt.
 * It is only ever an intermediate: every success path renames it away, so one
 * that is still present past the age ceiling is by definition abandoned. Age
 * alone is sufficient to reclaim it.
 *
 * Durable source stages (`<digest>.stage`) are the opposite: shared, immutable,
 * and possibly the ONLY surviving source for a body that is admitted but not
 * finalized. Age proves nothing about them — an old stage may be exactly the
 * one a crashed publisher's recovery still needs, and a reservation conflict
 * must never delete material another operation legitimately shares. So a stage
 * is eligible only when the caller supplies reservation facts AND its digest is
 * absent from them. Without facts, no stage is touched.
 *
 * That asymmetry is the whole design: it bounds growth on the happy path, where
 * finalized bodies leave stages nothing references, without turning
 * shared-stage preservation into eager deletion. Unknown content is never
 * deleted in either category.
 */
export function reclaimEvidenceStage(
  nousRoot: string,
  projectSlug: string,
  olderThanMs: number,
  nowMs: number = Date.now(),
  ceilings: EvidenceStageReclaimCeilings = {},
): EvidenceStageReclaimResult {
  const empty = {
    removed: 0, removedScratch: 0, removedStages: 0, totalFilesBefore: 0, totalBytesBefore: 0,
  };
  if (typeof projectSlug !== 'string' || !SLUG_RE.test(projectSlug)) return empty;
  const dir = stagingDir(nousRoot, projectSlug);
  if (pathHasReparsePoint(nousRoot, dir)) return empty;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return empty;
  }

  type Candidate = { name: string; mtimeMs: number; size: number; stage: boolean };
  let totalFilesBefore = 0;
  let totalBytesBefore = 0;
  const candidates: Candidate[] = [];
  const protectedDigests = ceilings.protectedDigests;
  for (const name of entries) {
    const full = join(dir, name);
    try {
      const stat = lstatSync(full);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) continue;
      // Accounting covers the whole directory, including entries that are not
      // eligible for deletion: a ceiling that ignored retained bytes would
      // report a directory as under budget while it grew.
      totalFilesBefore += 1;
      totalBytesBefore += stat.size;
      if (SCRATCH_RE.test(name)) {
        candidates.push({ name, mtimeMs: stat.mtimeMs, size: stat.size, stage: false });
        continue;
      }
      const stageMatch = SOURCE_STAGE_RE.exec(name);
      // No facts, or this digest is still referenced: not a candidate at all.
      if (stageMatch && protectedDigests && !protectedDigests.has(stageMatch[1])) {
        candidates.push({ name, mtimeMs: stat.mtimeMs, size: stat.size, stage: true });
      }
    } catch {
      /* unknown content remains untouched and is not trusted for accounting */
    }
  }

  const maxFiles = ceilings.maxFiles ?? Number.MAX_SAFE_INTEGER;
  const maxBytes = ceilings.maxBytes ?? Number.MAX_SAFE_INTEGER;
  let retainedFiles = totalFilesBefore;
  let retainedBytes = totalBytesBefore;
  let removedScratch = 0;
  let removedStages = 0;
  // Oldest first, and scratch before stages at equal age: abandoned scratch is
  // never useful to anyone, so it is always the cheaper thing to give up.
  const ordered = candidates.sort((a, b) =>
    Number(a.stage) - Number(b.stage)
    || a.mtimeMs - b.mtimeMs
    || a.name.localeCompare(b.name));
  for (const candidate of ordered) {
    const aged = nowMs - candidate.mtimeMs >= olderThanMs;
    const exceedsCeiling = retainedFiles > maxFiles || retainedBytes > maxBytes;
    if (!aged && !exceedsCeiling) continue;
    try {
      rmSync(join(dir, candidate.name), { force: true });
      retainedFiles -= 1;
      retainedBytes -= candidate.size;
      if (candidate.stage) removedStages += 1;
      else removedScratch += 1;
    } catch {
      /* leave anything we cannot prove or remove */
    }
  }
  return {
    removed: removedScratch + removedStages,
    removedScratch,
    removedStages,
    totalFilesBefore,
    totalBytesBefore,
  };
}
