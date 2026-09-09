#!/usr/bin/env tsx
/**
 * Hermes K4 pointer-metadata pilot.
 *
 * This pilot compares historical UJI pointer/digest metadata to one exact Git
 * HEAD and runs the frozen task compiler over a lane-declared P0 floor. It never
 * reads semantic statements, publishes knowledge, or treats runtime pointers as
 * Git authority. Tracked blob bodies may be read transiently only to derive
 * SHA-256; no body is retained, logged, returned, or written.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { validateAcceptanceDatabaseUrl } from './guard.js';
import type { MandatoryContextAttestation } from '../../architecture/src/lib/context/mandatory-context-authority.js';
import { ingestMandatoryContextAttestation } from '../../architecture/src/lib/context/mandatory-context-store.js';
import {
  composeMandatoryTaskProjection,
  type MandatoryTaskProjectionDeps,
  type MandatoryTaskProjectionInput,
  type MandatoryTaskProjectionResult,
} from '../../architecture/src/lib/context/mandatory-task-projection.js';
import type { CompiledTaskContext } from '../../architecture/src/lib/context/task-context-compiler.js';
import { compileTaskContext } from '../../architecture/src/lib/context/task-context-compiler.js';
import type { TaskInclusionReason, TaskRecordInput } from '../../architecture/src/lib/context/task-context-limits.js';
import {
  resolveOrientationKnowledgeOverview,
  type OrientationOverviewInput,
  type ResolvedOrientationKnowledgeOverview,
} from '../../architecture/src/lib/knowledge/orientation-overview.js';

export const HERMES_PILOT_CONTRACT = 'pilot_k4_hermes/v1' as const;
export const HERMES_PILOT_BASELINE_MAX = 2_000;
export const HERMES_PILOT_ACTIVATION_BLOCKED_REASONS = Object.freeze([
  'historical_baseline_not_reviewer_published',
  'baseline_pointer_namespace_not_git_authority',
  'lifecycle_floor_not_project_derived',
  'single_project_sample',
  'no_semantic_quality_baseline',
  'no_latency_gate',
  'no_measured_cost',
  'human_activation_decision_required',
] as const);

export type HermesPilotDisposition = 'included' | 'version_update' | 'stale' | 'degraded';
export type HermesPilotReason =
  | 'head_digest_equal'
  | 'head_digest_changed'
  | 'tracked_candidate_absent_from_head'
  | 'baseline_pointer_untracked_by_git';

export type HermesPointerBaselineEntry = {
  pointer: string;
  root: 'runtime' | 'nous-workspace';
  relativePath: string;
  digest: string;
  byteSize: number;
  classification: string;
  freshness: 'current' | 'stale_risk';
};

export type HermesPointerBaseline = {
  projectSlug: 'hermes';
  generatedAt: string;
  entries: readonly HermesPointerBaselineEntry[];
};

export type HermesHeadEntry = {
  path: string;
  mode: string;
  digest: string;
  byteSize: number;
};

export type HermesHeadInventory = {
  headSha: string;
  tracked: readonly HermesHeadEntry[];
  ignoredPaths: readonly string[];
};

export type HermesPilotRecord = HermesPointerBaselineEntry & {
  disposition: HermesPilotDisposition;
  reason: HermesPilotReason;
  headPath: string;
  headDigest: string | null;
  headByteSize: number | null;
};

export type HermesPilotComparison = {
  contract: typeof HERMES_PILOT_CONTRACT;
  label: 'Hermes-derived pointer metadata';
  projectSlug: 'hermes';
  baselineGeneratedAt: string;
  headSha: string;
  records: readonly HermesPilotRecord[];
  counts: {
    considered: number;
    included: number;
    versionUpdate: number;
    stale: number;
    degraded: number;
  };
  activationEligible: false;
  activationBlockedReasons: typeof HERMES_PILOT_ACTIVATION_BLOCKED_REASONS;
  semanticLearningClaimed: false;
};

type ParseResult =
  | { ok: true; value: HermesPointerBaseline }
  | { ok: false; error: 'invalid_baseline' | 'baseline_limit_exceeded' };
type CompareResult =
  | { ok: true; value: HermesPilotComparison }
  | { ok: false; error: 'invalid_head_inventory' };
type CompileResult =
  | { ok: true; value: CompiledTaskContext }
  | { ok: false; error: 'context_refused' };

const DIGEST_RE = /^[a-f0-9]{64}$/;
const HEAD_RE = /^[a-f0-9]{40,64}$/;
const PATH_RE = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_.@%+~()\[\] -]+(?:\/[A-Za-z0-9_.@%+~()\[\] -]+)*$/;
const POINTER_PREFIX = 'nous://project/hermes/';

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  try {
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  } catch {
    return false;
  }
}

function read(value: Record<string, unknown>, key: string): unknown {
  try { return value[key]; } catch { return undefined; }
}

function dense(array: unknown[]): boolean {
  for (let index = 0; index < array.length; index += 1) {
    if (!Object.hasOwn(array, index)) return false;
  }
  return Reflect.ownKeys(array).length === array.length + 1;
}

export function parseHermesPointerBaseline(value: unknown): ParseResult {
  if (!plain(value)) return { ok: false, error: 'invalid_baseline' };
  let snapshot: unknown;
  try { snapshot = structuredClone(value); } catch { return { ok: false, error: 'invalid_baseline' }; }
  if (!plain(snapshot) || read(snapshot, 'projectSlug') !== 'hermes') {
    return { ok: false, error: 'invalid_baseline' };
  }
  const generatedAt = read(snapshot, 'generatedAt');
  const corpus = read(snapshot, 'corpus');
  if (typeof generatedAt !== 'string' || !plain(corpus)) {
    return { ok: false, error: 'invalid_baseline' };
  }
  const rawEntries = read(corpus, 'entries');
  if (!Array.isArray(rawEntries) || !dense(rawEntries)) {
    return { ok: false, error: 'invalid_baseline' };
  }
  if (rawEntries.length > HERMES_PILOT_BASELINE_MAX) {
    return { ok: false, error: 'baseline_limit_exceeded' };
  }

  const entries: HermesPointerBaselineEntry[] = [];
  for (const raw of rawEntries) {
    if (!plain(raw) || read(raw, 'status') !== 'eligible') continue;
    const pointer = read(raw, 'pointer');
    const root = read(raw, 'root');
    const relativePath = read(raw, 'relativePath');
    const digest = read(raw, 'digest');
    const byteSize = read(raw, 'byteSize');
    const classification = read(raw, 'classification');
    const freshness = read(raw, 'freshness');
    if (typeof pointer !== 'string' || !pointer.startsWith(POINTER_PREFIX)
      || (root !== 'runtime' && root !== 'nous-workspace')
      || typeof relativePath !== 'string' || !PATH_RE.test(relativePath)
      || typeof digest !== 'string' || !DIGEST_RE.test(digest)
      || typeof byteSize !== 'number' || !Number.isSafeInteger(byteSize) || byteSize < 0
      || typeof classification !== 'string' || classification.length < 1 || classification.length > 80
      || (freshness !== 'current' && freshness !== 'stale_risk')) {
      return { ok: false, error: 'invalid_baseline' };
    }
    entries.push({ pointer, root, relativePath, digest, byteSize, classification, freshness });
  }
  if (entries.length === 0) return { ok: false, error: 'invalid_baseline' };
  entries.sort((left, right) => left.pointer.localeCompare(right.pointer));
  return {
    ok: true,
    value: Object.freeze({ projectSlug: 'hermes', generatedAt, entries: Object.freeze(entries) }),
  };
}

function headPath(entry: HermesPointerBaselineEntry): string {
  return `projects/hermes/${entry.root}/${entry.relativePath}`;
}

function freezeComparison(value: HermesPilotComparison): HermesPilotComparison {
  for (const record of value.records) Object.freeze(record);
  Object.freeze(value.records);
  Object.freeze(value.counts);
  return Object.freeze(value);
}

export function compareHermesPointerBaseline(
  baseline: HermesPointerBaseline,
  head: HermesHeadInventory,
): CompareResult {
  if (!baseline || !head || !HEAD_RE.test(head.headSha)
    || !Array.isArray(head.tracked) || !Array.isArray(head.ignoredPaths)) {
    return { ok: false, error: 'invalid_head_inventory' };
  }
  const tracked = new Map<string, HermesHeadEntry>();
  for (const item of head.tracked) {
    if (!item || typeof item !== 'object' || typeof item.path !== 'string' || !PATH_RE.test(item.path)
      || typeof item.mode !== 'string' || !/^100(?:644|755)$/.test(item.mode)
      || typeof item.digest !== 'string' || !DIGEST_RE.test(item.digest)
      || !Number.isSafeInteger(item.byteSize) || item.byteSize < 0 || tracked.has(item.path)) {
      return { ok: false, error: 'invalid_head_inventory' };
    }
    tracked.set(item.path, { ...item });
  }
  const ignored = new Set<string>();
  for (const path of head.ignoredPaths) {
    if (typeof path !== 'string' || !PATH_RE.test(path)) return { ok: false, error: 'invalid_head_inventory' };
    ignored.add(path);
  }

  const records = baseline.entries.map((entry): HermesPilotRecord => {
    const path = headPath(entry);
    const current = tracked.get(path);
    if (current) {
      const equal = current.digest === entry.digest;
      return {
        ...entry,
        disposition: equal ? 'included' : 'version_update',
        reason: equal ? 'head_digest_equal' : 'head_digest_changed',
        headPath: path,
        headDigest: current.digest,
        headByteSize: current.byteSize,
      };
    }
    const untracked = ignored.has(path) || entry.root === 'runtime';
    return {
      ...entry,
      disposition: untracked ? 'degraded' : 'stale',
      reason: untracked ? 'baseline_pointer_untracked_by_git' : 'tracked_candidate_absent_from_head',
      headPath: path,
      headDigest: null,
      headByteSize: null,
    };
  }).sort((left, right) => left.relativePath.localeCompare(right.relativePath));

  const count = (disposition: HermesPilotDisposition) =>
    records.filter((record) => record.disposition === disposition).length;
  return {
    ok: true,
    value: freezeComparison({
      contract: HERMES_PILOT_CONTRACT,
      label: 'Hermes-derived pointer metadata',
      projectSlug: 'hermes',
      baselineGeneratedAt: baseline.generatedAt,
      headSha: head.headSha,
      records,
      counts: {
        considered: records.length,
        included: count('included'),
        versionUpdate: count('version_update'),
        stale: count('stale'),
        degraded: count('degraded'),
      },
      activationEligible: false,
      activationBlockedReasons: HERMES_PILOT_ACTIVATION_BLOCKED_REASONS,
      semanticLearningClaimed: false,
    }),
  };
}

const FLOOR = Object.freeze([
  { id: 'pilot.hermes.task', reason: 'active_task' },
  { id: 'pilot.hermes.acceptance', reason: 'acceptance_criterion' },
  { id: 'pilot.hermes.scope', reason: 'scope_bound' },
  { id: 'pilot.hermes.stop', reason: 'stop_condition' },
] as const);

type HeadInventoryResult =
  | { ok: true; value: HermesHeadInventory }
  | { ok: false; error: 'git_head_unavailable' | 'git_inventory_failed' };

type GitIndexRow = { mode: string; objectId: string; path: string };

function git(repoRoot: string, args: string[], encoding: BufferEncoding | 'buffer' = 'utf8'): string | Buffer {
  return execFileSync('git', args, {
    cwd: repoRoot,
    encoding: encoding === 'buffer' ? 'buffer' : encoding,
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 16 * 1024 * 1024,
  });
}

function exactHeadEntry(repoRoot: string, path: string): GitIndexRow | null {
  const raw = String(git(repoRoot, ['ls-tree', '-z', 'HEAD', '--', path]));
  if (!raw) return null;
  const lines = raw.split('\0').filter(Boolean);
  if (lines.length !== 1) throw new Error('invalid_git_index');
  const separator = lines[0].indexOf('\t');
  const metadata = separator >= 0 ? lines[0].slice(0, separator) : '';
  const returnedPath = separator >= 0 ? lines[0].slice(separator + 1) : '';
  const [mode, type, objectId] = metadata.split(' ');
  if (!mode || type !== 'blob' || !objectId || returnedPath !== path) {
    throw new Error('invalid_git_index');
  }
  return { mode, objectId, path };
}

function ignoredAtHead(repoRoot: string, paths: readonly string[]): string[] {
  const ignored: string[] = [];
  for (const path of paths) {
    try {
      git(repoRoot, ['check-ignore', '--no-index', '--quiet', '--', path]);
      ignored.push(path);
    } catch (error) {
      const status = (error as { status?: unknown }).status;
      if (status !== 1) throw error;
    }
  }
  return ignored.sort();
}

/** Build an exact-HEAD inventory. Working-tree bytes are never read. */
export function loadHermesHeadInventory(
  repoRoot: string,
  candidatePaths: readonly string[],
): HeadInventoryResult {
  try {
    const headSha = String(git(repoRoot, ['rev-parse', 'HEAD'])).trim();
    if (!HEAD_RE.test(headSha) || !Array.isArray(candidatePaths)) {
      return { ok: false, error: 'git_head_unavailable' };
    }
    if (candidatePaths.length > HERMES_PILOT_BASELINE_MAX
      || candidatePaths.some((path) => typeof path !== 'string' || !PATH_RE.test(path))) {
      return { ok: false, error: 'git_inventory_failed' };
    }
    const requested = [...new Set(candidatePaths)].sort();
    const tracked: HermesHeadEntry[] = [];
    for (const path of requested) {
      const row = exactHeadEntry(repoRoot, path);
      if (!row) continue;
      if (!/^100(?:644|755)$/.test(row.mode)) throw new Error('unsupported_git_mode');
      const bytes = git(repoRoot, ['cat-file', 'blob', row.objectId], 'buffer') as Buffer;
      tracked.push({
        path: row.path,
        mode: row.mode,
        digest: createHash('sha256').update(bytes).digest('hex'),
        byteSize: bytes.length,
      });
    }
    const untracked = requested.filter((path) => !tracked.some((item) => item.path === path));
    return {
      ok: true,
      value: { headSha, tracked, ignoredPaths: ignoredAtHead(repoRoot, untracked) },
    };
  } catch {
    return { ok: false, error: 'git_inventory_failed' };
  }
}

export type HermesPilotProductionInput = {
  databaseUrl: string;
  projectId: string;
  projectSlug: 'hermes';
  comparisonDigest: string;
  /** Historical project-only pilots must supply a real admitted task now. */
  taskIdentity?: Pick<MandatoryTaskProjectionInput,
    'planId' | 'runId' | 'bindingGeneration' | 'capsuleDigest'>;
};

export type HermesPilotProductionResult = {
  p0Count: number;
  p2Count: number;
  semanticKnowledgeProjected: false;
  knowledgeOverviewResolverInvoked: boolean;
  knowledgeOverviewProjected: boolean;
  watermark: string;
  capsuleDigest: string;
  bytes: number;
  chars: number;
  tokenCeiling: number;
};

export type HermesPilotProductionDeps = {
  ingest?: (
    attestation: MandatoryContextAttestation,
    options: { databaseUrl: string },
  ) => Promise<{ ok: boolean; status?: string; error?: string; eventSequence?: string }>;
  compose?: (
    input: MandatoryTaskProjectionInput,
    deps: MandatoryTaskProjectionDeps,
  ) => Promise<MandatoryTaskProjectionResult>;
  resolveOverview?: (
    input: OrientationOverviewInput,
    deps: { env: NodeJS.ProcessEnv },
  ) => Promise<ResolvedOrientationKnowledgeOverview | null>;
};

export async function runHermesPilotProductionComposition(
  input: HermesPilotProductionInput,
  deps: HermesPilotProductionDeps = {},
): Promise<
  | { ok: true; value: HermesPilotProductionResult }
  | { ok: false; error: 'mandatory_ingest_failed' | 'production_composition_refused' }
> {
  if (!input || !DIGEST_RE.test(input.comparisonDigest)) {
    return { ok: false, error: 'production_composition_refused' };
  }
  if (!input.taskIdentity && !deps.compose) {
    return { ok: false, error: 'production_composition_refused' };
  }
  const ingest = deps.ingest ?? ingestMandatoryContextAttestation;
  const compose = deps.compose ?? composeMandatoryTaskProjection;
  const resolveOverview = deps.resolveOverview ?? resolveOrientationKnowledgeOverview;
  const occurredAt = '2026-08-29T00:00:00.000Z';
  const taskId = 'pilot.hermes.task';
  const attestations: MandatoryContextAttestation[] = ([
    ['active_task', taskId],
    ['acceptance_criterion', 'pilot.hermes.acceptance'],
    ['scope_bound', 'pilot.hermes.scope'],
    ['stop_condition', 'pilot.hermes.stop'],
  ] as const).map(([kind, recordId], index) => ({
    projectId: input.projectId,
    kind,
    recordId,
    version: 1,
    digest: createHash('sha256')
      .update(`${kind}|${recordId}|${input.comparisonDigest}`, 'utf8')
      .digest('hex'),
    digestSchemaVersion: 'mandatory-context-digest/v1',
    availability: 'current',
    sourceProvenance: 'k4.hermes.pointer.pilot',
    sourceEventId: `pilot.event.${index + 1}`,
    idempotencyKey: `pilot.context.${index + 1}`,
    occurredAt,
    receivedAt: occurredAt,
  }));
  for (const attestation of attestations) {
    const result = await ingest(attestation, { databaseUrl: input.databaseUrl });
    if (!result.ok) return { ok: false, error: 'mandatory_ingest_failed' };
  }

  let knowledgeOverviewResolverInvoked = false;
  let knowledgeOverviewProjected = false;
  const projection = await compose({
    projectId: input.projectId,
    planId: input.taskIdentity?.planId ?? '',
    runId: input.taskIdentity?.runId ?? '',
    bindingGeneration: input.taskIdentity?.bindingGeneration ?? 0,
    capsuleDigest: input.taskIdentity?.capsuleDigest ?? '',
    taskId,
    capsuleId: 'pilot.hermes.pointer.metadata',
    capsuleGeneration: 1,
    dependencyDigest: createHash('sha256')
      .update(`dependency|${input.comparisonDigest}`, 'utf8')
      .digest('hex'),
    databaseUrl: input.databaseUrl,
  }, {
    env: { NOUS_MANDATORY_CONTEXT_TASK_ENABLED: 'true' },
    registeredProjectSlug: input.projectSlug,
    resolveKnowledgeOverview: async (overviewInput) => {
      knowledgeOverviewResolverInvoked = true;
      const resolved = await resolveOverview(overviewInput, {
        env: { NOUS_ORIENTATION_KNOWLEDGE_OVERVIEW_ENABLED: 'true' },
      });
      knowledgeOverviewProjected = resolved !== null;
      return resolved;
    },
  });
  if (!projection) {
    return { ok: false, error: 'production_composition_refused' };
  }
  const p0Count = projection.compiled.records.filter((record) => record.priority === 'P0').length;
  const p2Count = projection.compiled.records.filter((record) => record.priority === 'P2').length;
  if (p0Count !== 4 || p2Count !== 0) {
    return { ok: false, error: 'production_composition_refused' };
  }
  return {
    ok: true,
    value: {
      p0Count,
      p2Count,
      semanticKnowledgeProjected: false,
      knowledgeOverviewResolverInvoked,
      knowledgeOverviewProjected,
      watermark: projection.watermark,
      capsuleDigest: projection.compiled.capsuleDigest,
      bytes: projection.compiled.bytes,
      chars: projection.compiled.chars,
      tokenCeiling: projection.compiled.tokenCeiling,
    },
  };
}

export type HermesPilotReport = {
  contract: typeof HERMES_PILOT_CONTRACT;
  label: 'Hermes-derived pointer metadata';
  generatedAt: string;
  projectSlug: 'hermes';
  baselineGeneratedAt: string;
  headSha: string;
  counts: HermesPilotComparison['counts'];
  overlapCount: number;
  production: HermesPilotProductionResult;
  durationMs?: number;
  measuredCostUsd?: null;
  activationEligible: false;
  activationBlockedReasons: typeof HERMES_PILOT_ACTIVATION_BLOCKED_REASONS;
  semanticLearningClaimed: false;
};

export function renderHermesPilotReport(report: HermesPilotReport): string {
  return [
    '# Hermes K4 pointer-metadata pilot',
    '',
    `- label: ${report.label}`,
    `- project: ${report.projectSlug}`,
    `- exact HEAD: ${report.headSha}`,
    `- baseline generated: ${report.baselineGeneratedAt}`,
    `- considered: ${report.counts.considered}`,
    `- overlap: ${report.overlapCount}/${report.counts.considered}`,
    `- included: ${report.counts.included}`,
    `- version updates: ${report.counts.versionUpdate}`,
    `- stale: ${report.counts.stale}`,
    `- degraded: ${report.counts.degraded}`,
    `- P0 records: ${report.production.p0Count}`,
    `- P2 records: ${report.production.p2Count}`,
    `- K4 overview resolver invoked: ${report.production.knowledgeOverviewResolverInvoked}`,
    `- K4 overview projected: ${report.production.knowledgeOverviewProjected}`,
    `- compiled bytes: ${report.production.bytes}`,
    `- compiled characters: ${report.production.chars}`,
    `- compiled token ceiling: ${report.production.tokenCeiling}`,
    `- capsule digest: ${report.production.capsuleDigest}`,
    `- learned semantic knowledge: ${report.semanticLearningClaimed}`,
    `- activation eligible: ${report.activationEligible}`,
    '',
    '## Activation blockers',
    ...report.activationBlockedReasons.map((reason) => `- ${reason}`),
    '',
    'This report contains bounded pointer metadata and compiler accounting only. '
      + 'It contains no artifact body, source body, prompt, transcript, stdout, stderr, credential, or secret.',
    '',
  ].join('\n');
}

export function writeHermesPilotReport(
  nousRoot: string,
  report: HermesPilotReport,
): { jsonPath: string; reportPath: string } {
  const dir = join(nousRoot, 'projects', 'hermes', 'runtime', 'evidence', 'k4-pilot');
  mkdirSync(dir, { recursive: true });
  const jsonPath = join(dir, 'k4-hermes-pilot.json');
  const reportPath = join(dir, 'k4-hermes-pilot.md');
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  writeFileSync(reportPath, renderHermesPilotReport(report), 'utf8');
  return { jsonPath, reportPath };
}

const HERMES_PILOT_BASELINE_BYTES_MAX = 8 * 1024 * 1024;

function loadBaselineFile(path: string): unknown {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > HERMES_PILOT_BASELINE_BYTES_MAX) {
    throw new Error('baseline_file_refused');
  }
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

export type RunHermesPilotInput = {
  env: NodeJS.ProcessEnv;
  repoRoot: string;
  baselinePath: string;
};

export type RunHermesPilotDeps = {
  loadBaseline?: (path: string) => unknown;
  loadInventory?: typeof loadHermesHeadInventory;
  compose?: typeof runHermesPilotProductionComposition;
  now?: () => string;
};

export async function runHermesPilot(
  input: RunHermesPilotInput,
  deps: RunHermesPilotDeps = {},
): Promise<
  | { ok: true; value: HermesPilotReport }
  | { ok: false; error: string }
> {
  const guard = validateAcceptanceDatabaseUrl({
    acceptanceUrl: input.env.NOUS_ACCEPTANCE_DATABASE_URL,
    developerUrl: input.env.NOUS_DATABASE_URL,
    workerUrl: input.env.NOUS_WORKER_DATABASE_URL,
  });
  if (!guard.ok) return { ok: false, error: 'unsafe_acceptance_database' };

  const started = Date.now();
  let parsed: ParseResult;
  try {
    parsed = parseHermesPointerBaseline((deps.loadBaseline ?? loadBaselineFile)(input.baselinePath));
  } catch {
    return { ok: false, error: 'baseline_load_failed' };
  }
  if (!parsed.ok) return parsed;

  const candidates = parsed.value.entries.map(headPath);
  const inventory = (deps.loadInventory ?? loadHermesHeadInventory)(input.repoRoot, candidates);
  if (!inventory.ok) return inventory;
  const comparison = compareHermesPointerBaseline(parsed.value, inventory.value);
  if (!comparison.ok) return comparison;

  const comparisonDigest = createHash('sha256').update(JSON.stringify({
    headSha: comparison.value.headSha,
    records: comparison.value.records.map((record) => [
      record.pointer, record.digest, record.disposition, record.reason, record.headDigest,
    ]),
  }), 'utf8').digest('hex');
  const production = await (deps.compose ?? runHermesPilotProductionComposition)({
    databaseUrl: guard.url,
    projectId: 'hermes.pointer.pilot',
    projectSlug: 'hermes',
    comparisonDigest,
  });
  if (!production.ok) return production;

  return {
    ok: true,
    value: {
      contract: HERMES_PILOT_CONTRACT,
      label: 'Hermes-derived pointer metadata',
      generatedAt: (deps.now ?? (() => new Date().toISOString()))(),
      projectSlug: 'hermes',
      baselineGeneratedAt: comparison.value.baselineGeneratedAt,
      headSha: comparison.value.headSha,
      counts: comparison.value.counts,
      overlapCount: comparison.value.counts.included + comparison.value.counts.versionUpdate,
      production: production.value,
      durationMs: Date.now() - started,
      measuredCostUsd: null,
      activationEligible: false,
      activationBlockedReasons: HERMES_PILOT_ACTIVATION_BLOCKED_REASONS,
      semanticLearningClaimed: false,
    },
  };
}

async function ensureHermesProject(databaseUrl: string): Promise<{ created: boolean }> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const inserted = await client.query(
      `INSERT INTO projects (slug, name, type, lifecycle_stage)
       VALUES ('hermes', 'hermes', 'acceptance_fixture', 'k4_pointer_pilot')
       ON CONFLICT (slug) DO NOTHING
       RETURNING id`,
    );
    return { created: inserted.rows.length === 1 };
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function cleanupHermesPilot(databaseUrl: string, removeProject: boolean): Promise<void> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("DELETE FROM public.mandatory_context_heads WHERE project_id='hermes.pointer.pilot'");
    await client.query("DELETE FROM public.mandatory_context_events WHERE project_id='hermes.pointer.pilot'");
    await client.query("DELETE FROM public.mandatory_context_project_locks WHERE project_id='hermes.pointer.pilot'");
    if (removeProject) await client.query("DELETE FROM projects WHERE slug='hermes'");
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const baselineFlag = process.argv.indexOf('--baseline');
  const baselinePath = baselineFlag >= 0 ? process.argv[baselineFlag + 1] : '';
  if (!baselinePath || process.argv.length !== 4) {
    process.stderr.write('hermes_pilot_failed:usage --baseline <absolute-json-path>\n');
    process.exitCode = 2;
    return;
  }
  const guard = validateAcceptanceDatabaseUrl({
    acceptanceUrl: process.env.NOUS_ACCEPTANCE_DATABASE_URL,
    developerUrl: process.env.NOUS_DATABASE_URL,
    workerUrl: process.env.NOUS_WORKER_DATABASE_URL,
  });
  if (!guard.ok) {
    process.stderr.write(`hermes_pilot_failed:${guard.error}\n`);
    process.exitCode = 1;
    return;
  }

  let registered: { created: boolean } | null = null;
  try {
    registered = await ensureHermesProject(guard.url);
    const result = await runHermesPilot({
      env: process.env,
      repoRoot,
      baselinePath: resolve(baselinePath),
    });
    if (!result.ok) {
      process.stderr.write(`hermes_pilot_failed:${result.error}\n`);
      process.exitCode = 1;
      return;
    }
    const paths = writeHermesPilotReport(repoRoot, result.value);
    process.stdout.write(`${JSON.stringify({
      status: 'pilot_complete',
      counts: result.value.counts,
      p0Count: result.value.production.p0Count,
      p2Count: result.value.production.p2Count,
      activationEligible: result.value.activationEligible,
      jsonPath: paths.jsonPath,
      reportPath: paths.reportPath,
    })}\n`);
  } finally {
    if (registered) await cleanupHermesPilot(guard.url, registered.created);
  }
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  void main().catch(() => {
    process.stderr.write('hermes_pilot_failed:unexpected_failure\n');
    process.exitCode = 1;
  });
}

export function compileHermesPointerPilotContext(comparison: HermesPilotComparison): CompileResult {
  const stateDigest = createHash('sha256').update(JSON.stringify([
    HERMES_PILOT_CONTRACT,
    comparison.headSha,
    comparison.records.map((record) => [
      record.pointer,
      record.digest,
      record.disposition,
      record.reason,
      record.headDigest,
    ]),
  ]), 'utf8').digest('hex');
  const records: TaskRecordInput[] = FLOOR.map((floor) => ({
    projectId: 'hermes.pointer.pilot',
    recordId: floor.id,
    version: 1,
    digest: createHash('sha256').update(`${floor.id}|${stateDigest}`, 'utf8').digest('hex'),
    priority: 'P0',
    authorityClass: 'lifecycle_state',
    inclusionReasons: [floor.reason as TaskInclusionReason],
    state: 'current',
  }));
  const compiled = compileTaskContext({
    projectId: 'hermes.pointer.pilot',
    taskId: FLOOR[0].id,
    capsuleId: 'pilot.hermes.pointer.metadata',
    capsuleGeneration: 1,
    dependencyDigest: createHash('sha256').update(`dependency|${stateDigest}`, 'utf8').digest('hex'),
    sourceStateDigest: `sha256:${stateDigest}`,
    records,
  });
  return compiled.ok ? compiled : { ok: false, error: 'context_refused' };
}
