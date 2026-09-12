/**
 * Canvas → inspector selection producers.
 *
 * The shell owns the InspectorSelection contract and the render-time guard that
 * decides whether a held selection may be shown; these are the other half — what
 * each canvas projects when an operator picks one item.
 *
 * Three rules bind every producer here:
 *   1. A selection carries its exact route AND the authoritative active project.
 *      Without both, the shell cannot prove the item belongs to what is on
 *      screen, so an unresolved project yields no selection at all.
 *   2. Rows come only from fields the bounded DTO actually carried. An absent
 *      value drops its row rather than rendering a placeholder, and no status,
 *      URL, lineage edge, agent claim, or evidence authority is invented.
 *   3. Rows stay compact and below the panel's cap even with every optional
 *      field present, so nothing is silently clipped.
 *
 * Read-only throughout: nothing here fetches, mutates, or dispatches.
 */

import type { InspectorSelection } from './shell-design';
import {
  describeLifecycleWorkDetail,
  describeSessionProgress,
  describeTaskStatus,
  type LifecycleWorkEntry,
  type SessionTask,
} from './work-canvas';

/** Statuses the canvas contract speaks. Anything else drops its row. */
const KNOWN_STATUSES: ReadonlySet<string> = new Set([
  'pending', 'in_progress', 'blocked', 'problem', 'done', 'cancelled',
]);

/** Longest single row value. Beyond this the panel becomes a text dump. */
const MAX_VALUE = 160;

type Row = { label: string; value: string };

/**
 * A DTO field as a safe row value, or null to drop the row.
 * The payload is remote, so a field typed as a string may still arrive as an
 * object; that is dropped rather than rendered as "[object Object]".
 */
function text(value: unknown): string | null {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > MAX_VALUE ? `${trimmed.slice(0, MAX_VALUE - 1)}…` : trimmed;
}

/**
 * A DTO field the contract promises as a number, or null to drop the row.
 * Stricter than text() on purpose: a measurement must be a measurement the
 * service actually took. A numeric string is unvalidated remote input, and
 * NaN/Infinity are the absence of a value wearing a number's type.
 */
function count(value: unknown): string | null {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : null;
}

/** Keeps only the rows whose source field actually carried a value. */
function rows(entries: readonly (readonly [string, unknown])[]): Row[] {
  const kept: Row[] = [];
  for (const [label, raw] of entries) {
    const value = text(raw);
    if (value !== null) kept.push({ label, value });
  }
  return kept;
}

/** The bounded Graphify view node, structurally. */
export interface GraphNodeSelectable {
  id: string;
  label: string;
  kind: string;
  path?: string;
}

/** The artifact registry row, widened to the detail response's extra fields. */
export interface ArtifactSelectable {
  id: string;
  artifactType: string;
  lifecycleState: string;
  jobId?: string | null;
  jobType?: string | null;
  sizeBytes?: number | null;
  digest?: string | null;
  path?: string | null;
  retentionUntil?: string | null;
  digestAlgorithm?: string | null;
  digestAlgorithmVersion?: string | null;
  sourceBranch?: string | null;
  sourceCommit?: string | null;
  generatedBy?: string | null;
}

/** The browser-task queue row. */
export interface TaskSelectable {
  id: string;
  instruction: string;
  status: string;
  priority: string;
  assignedAgentName?: string | null;
  lockStatus?: string | null;
  lockExpiresAt?: string | null;
  aggregatorCaseId?: string | null;
  executorJobId?: string | null;
  selectionId?: string | null;
  currentStep?: string | null;
  stepIndex?: number | null;
  stepTotal?: number | null;
}

/**
 * A tapped structure node. Graphify is a non-authoritative structural index
 * (AGENTS.md rule 9), so the node travels with that boundary attached rather
 * than arriving in the panel looking like verified state.
 */
export function graphifyNodeSelection(
  node: GraphNodeSelectable,
  project: string | null,
): InspectorSelection | null {
  if (!project) return null;
  return {
    route: '/structure',
    project,
    kind: 'Node',
    id: node.id,
    rows: rows([
      ['Label', node.label],
      ['Kind', node.kind],
      ['Path', node.path],
      ['Authority', 'Structural hint only; native repo and LSP tools remain authority.'],
    ]),
  };
}

/**
 * An activated artifact. The list row and the detail response share this
 * producer, so opening the detail simply replaces a thinner selection with a
 * richer one. Fields the endpoint does not expose — url, promotedAt, and the
 * version-lineage edge — are absent here exactly as they are absent there.
 */
export function artifactSelection(
  artifact: ArtifactSelectable,
  project: string | null,
): InspectorSelection | null {
  if (!project) return null;
  const algorithm = text(artifact.digestAlgorithm);
  const version = text(artifact.digestAlgorithmVersion);
  // Every half of a composed row is normalized BEFORE composition. Building the
  // string first and normalizing after would let one malformed or absent half
  // through inside a value that looks whole: a null id beside a present type
  // renders "null (worker_evidence)", which no field ever carried.
  const jobId = text(artifact.jobId);
  const jobType = text(artifact.jobType);
  const size = count(artifact.sizeBytes);
  return {
    route: '/evidence',
    project,
    kind: 'Artifact',
    id: artifact.id,
    // Ordered most- to least-identifying, so the cap would drop the least
    // useful row first. Eleven at most: one under the panel's bound.
    rows: rows([
      ['Type', artifact.artifactType],
      ['State', artifact.lifecycleState],
      // No id means no job to name, whatever the type claims.
      ['Job', jobId && jobType ? `${jobId} (${jobType})` : jobId],
      // The raw byte count the registry sent, not a rounded restatement of it.
      // count() has already rejected NaN, Infinity, and non-numbers, so only a
      // real measurement reaches the panel; zero is a legitimate size.
      ['Size', size === null ? null : `${size} bytes`],
      ['Digest', artifact.digest],
      ['Digest algorithm', algorithm && version ? `${algorithm} v${version}` : algorithm],
      ['Pointer path', artifact.path],
      ['Retention until', artifact.retentionUntil],
      ['Source branch', artifact.sourceBranch],
      ['Source commit', artifact.sourceCommit],
      ['Generated by', artifact.generatedBy],
    ]),
  };
}

/** Priority in human copy. An unrecognised value is dropped, never echoed. */
const PRIORITY_COPY: Record<string, string> = { low: 'Low', normal: 'Normal', high: 'High' };

/**
 * A selected queue task, in the same human copy the canvas speaks.
 *
 * Status and progress come from the work-canvas contract so the panel and the
 * list can never disagree, and an unrecognised token drops its row rather than
 * leaking a backend enum. Lock state, aggregator case, executor job and
 * selection id are internal bookkeeping: they name nothing a person acts on,
 * so they are not projected. Evidence and activity are separately fetched
 * project-scoped feeds; neither their contents nor their authority appears
 * here, and the owner session id is deliberately omitted.
 */
export function taskSelection(
  task: TaskSelectable,
  project: string | null,
): InspectorSelection | null {
  if (!project) return null;
  // Asked WITHOUT currentStep: the status line prefers a running step, and the
  // Step row already carries that. An unknown token yields no row at all.
  const status = KNOWN_STATUSES.has(task.status)
    ? describeTaskStatus({ status: task.status } as SessionTask).line
    : null;
  return {
    route: '/',
    project,
    kind: 'Task',
    id: task.id,
    rows: rows([
      ['Instruction', task.instruction],
      ['Status', status],
      ['Priority', PRIORITY_COPY[task.priority] ?? null],
      ['Agent', task.assignedAgentName],
      ['Step', task.currentStep],
      // Half a count is not a count: a known index with an unknown total would
      // read as real progress. Step 0 of 5 is legitimate, so the contract
      // compares against null rather than truthiness.
      ['Progress', describeSessionProgress(task as SessionTask)],
    ]),
  };
}

/**
 * A selected lifecycle work entry, in the same human copy the canvas speaks.
 *
 * Rows come from the shared work-canvas projection so the panel and the list
 * can never disagree, and only fields the recent-work DTO actually carries are
 * projected. Session and worker ids are internal bookkeeping — they name
 * nothing a person acts on — and evidence pointers are a separate bounded
 * feed whose authority never travels in a selection.
 */
export function lifecycleWorkSelection(
  entry: LifecycleWorkEntry,
  project: string | null,
): InspectorSelection | null {
  if (!project) return null;
  const detail = describeLifecycleWorkDetail(entry, new Date());
  return {
    route: '/',
    project,
    kind: 'Work',
    id: entry.id,
    rows: detail.rows,
    // The bounded pointers this same read already carried. The panel used to
    // take `id` — a lifecycle EVENT id — and ask the browser-task evidence
    // route about it, which is the wrong owner asked about the wrong identity.
    evidence: detail.evidence.map((pointer) => ({
      uri: pointer.uri,
      trust: pointer.trust,
      freshness: pointer.freshness,
    })),
  };
}
