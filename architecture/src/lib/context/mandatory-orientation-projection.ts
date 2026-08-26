/**
 * The production caller for the first Context Compiler purpose.
 *
 * This module is the ONE seam where the accepted mandatory-context ledger
 * becomes a compiled orientation that a session can actually read. It resolves
 * the project's attestation snapshot, builds the P0 mandatory floor from it,
 * folds in an ALREADY-RESOLVED K4 overview as P2, and calls `compileOrientation`
 * exactly once. The result is the compiler's own body, carried whole.
 *
 * WHAT CROSSES, AND WHY IT IS THE WHOLE BODY
 *
 * `compileOrientation` returns selected `records[]` — the metadata identities a
 * reader orients from. A projection that published only a digest and some counts
 * would deliver NO compiled context at all: SessionStart would learn that a
 * compilation happened and nothing about what it selected. So the wrapper below
 * is deliberately closed over `watermark` plus EVERY member of
 * `COMPILED_ORIENTATION_KEYS`, records included. The wrapper adds no field the
 * compiler did not produce, and drops none.
 *
 * METADATA ONLY
 *
 * A record is `projectId`, `recordId`, `version`, `digest`, `priority`,
 * `authorityClass`, and `inclusionReasons`. There is no field here for a
 * statement, prompt, source body, evidence body, or path — what a record SAYS
 * stays behind its identity, and the host reads current bytes through its own
 * permissioned tools. The ledger's idempotency key, source event id, source
 * provenance, and its two timestamps are equally absent: they are ingestion
 * bookkeeping, not orientation.
 *
 * ONE BUDGET AUTHORITY
 *
 * The source ceiling is the compiler's record ceiling minus the reserved K4
 * maximum (224 + 32 = 256), so a full mandatory snapshot and a full overview
 * compose without ever exceeding the compiler's own bound. Past that, this
 * module measures nothing and trims nothing: `compileOrientation` alone owns
 * record selection, byte budgeting, and every `context_overflow` refusal. A
 * second truncation here would silently execute a contract the compiler had
 * already declared whole.
 *
 * DEFAULT OFF, AND OFF MEANS ZERO WORK
 *
 * The flag is checked BEFORE the resolver, so a disabled deployment issues no
 * statement at all — not one that returns nothing, but none. This is the same
 * posture the K4 overview resolver takes, and the same accepted truth values.
 *
 * REFUSAL IS NOT ABSENCE
 *
 * `null` means the lane is switched off. `false` means it was ON and could not
 * be satisfied — a resolver failure, a missing or degraded required kind, a
 * malformed overview, or a compiler refusal. The two are kept distinct because
 * collapsing them would let a real failure read as ordinary disabled behavior,
 * and the lane would publish a projection that quietly lost its mandatory floor.
 */

import {
  resolveMandatoryContextSnapshot,
} from './mandatory-context-store.js';
import {
  buildMandatoryOrientationRecords,
  MANDATORY_ORIENTATION_SOURCE_MAX,
} from './mandatory-orientation-records.js';
import { mapOverviewToOrientationRecords } from './orientation-record-mapping.js';
import {
  compileOrientation,
  COMPILED_ORIENTATION_KEYS,
  ORIENTATION_AUTHORITY_CLASSES,
  ORIENTATION_COMPILER_CONTRACT,
  ORIENTATION_COMPILER_VERSION,
  ORIENTATION_DEFAULT_MAX_BYTES,
  ORIENTATION_INCLUSION_REASONS,
  ORIENTATION_PRIORITIES,
  ORIENTATION_PURPOSE,
  ORIENTATION_RECORD_KEYS,
  ORIENTATION_RECORD_MAX,
  ORIENTATION_RENDERER_VERSION,
  type CompiledOrientation,
  type OrientationRecordInput,
} from './orientation-compiler.js';

export const MANDATORY_ORIENTATION_PROJECTION_CONTRACT = 'context_mandatory_orientation_projection/v1' as const;

/**
 * The flag. Default OFF, and it accepts exactly the spellings the K4 overview
 * flag accepts — a control that admitted more would be the one that silently
 * switched a compiled surface on.
 */
export const MANDATORY_ORIENTATION_PROJECTION_FLAG = 'NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED' as const;

/**
 * The exact published surface, frozen and closed.
 *
 * `watermark` is the resolver's exact decimal event watermark; `compiled` is the
 * compiler's whole body. Nothing else crosses, and both directions are asserted.
 */
export const MANDATORY_ORIENTATION_PROJECTION_KEYS = [
  'contractVersion',
  'watermark',
  'compiled',
] as const;
export type MandatoryOrientationProjectionKey =
  (typeof MANDATORY_ORIENTATION_PROJECTION_KEYS)[number];

/**
 * The byte bound this seam passes to the compiler: its ratified default.
 *
 * COUNT AND BYTES ARE DIFFERENT AXES, and conflating them is the mistake this
 * note exists to prevent. The 224 + 32 = 256 composition is a bound on how many
 * attestations and mapped items may be CONSIDERED; it says nothing about how
 * many bytes the selection occupies. A request past the count bound is refused
 * by the provider before any compilation; a selection past the byte bound is
 * refused by the compiler as `context_overflow`.
 *
 * Both refusals are correct and neither trims. A full 224-record floor is about
 * 49 KiB compact and therefore DOES overflow this bound — that is fail-closed
 * behavior, not a defect: every mandatory record sits at P0, so there is no
 * optional tier to surrender, and the honest answer is that the orientation is
 * too large to execute rather than a floor quietly cut down to fit.
 *
 * The bound also keeps publication coherent. The worker writes the manifest with
 * two-space indentation, which at this nesting depth expands records by roughly
 * 1.6x against its own 64 KiB manifest cap. A looser compiled bound would admit
 * bodies the publisher then refuses — a compilation that succeeded and could
 * never ship.
 */
export const MANDATORY_ORIENTATION_COMPILED_MAX_BYTES = ORIENTATION_DEFAULT_MAX_BYTES;

export type MandatoryOrientationProjection = {
  contractVersion: typeof MANDATORY_ORIENTATION_PROJECTION_CONTRACT;
  /** Exact decimal string. A BIGSERIAL narrowed to a JS number merges states. */
  watermark: string;
  compiled: CompiledOrientation;
};

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

export type MandatoryOrientationProjectionInput = {
  /** The lifecycle TEXT identity. Never a durable knowledge UUID. */
  projectId: string;
  client?: QueryClient;
  databaseUrl?: string;
};

export type MandatoryOrientationProjectionDeps = {
  env?: Record<string, string | undefined>;
  /** Injected for tests; production uses the real resolver. */
  resolveSnapshot?: typeof resolveMandatoryContextSnapshot;
  /**
   * An ALREADY-RESOLVED K4 overview body, or nothing. This module resolves no
   * knowledge itself: the lane hands in what it already holds, exactly as the
   * orientation projection worker requires.
   */
  knowledgeOverview?: unknown;
  /** Bounded caller override, still governed by the compiler's own range. */
  maxBytes?: number;
};

/**
 * `null` — the lane is disabled. `false` — the lane was on and refused.
 * A projection — the lane compiled one whole orientation.
 */
export type MandatoryOrientationProjectionResult =
  | MandatoryOrientationProjection
  | null
  | false;

const WATERMARK_RE = /^(?:0|[1-9][0-9]{0,38})$/;
const PROJECT_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const SOURCE_STATE_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const VERSION_MAX = 100_000;

const PROJECTION_KEY_SET = new Set<string>(MANDATORY_ORIENTATION_PROJECTION_KEYS);
const COMPILED_KEY_SET = new Set<string>(COMPILED_ORIENTATION_KEYS);
const RECORD_KEY_SET = new Set<string>(ORIENTATION_RECORD_KEYS);
const PRIORITY_SET = new Set<string>(ORIENTATION_PRIORITIES);
const AUTHORITY_CLASS_SET = new Set<string>(ORIENTATION_AUTHORITY_CLASSES);
const REASON_SET = new Set<string>(ORIENTATION_INCLUSION_REASONS);

/**
 * Whether the compiled orientation lane is explicitly enabled.
 *
 * Mirrors `isOrientationKnowledgeOverviewEnabled` rather than inventing a looser
 * law: two adjacent controls that disagreed about what "on" means would be the
 * pair that switched one surface on by accident.
 */
export function isMandatoryContextOrientationEnabled(envValue?: string): boolean {
  const raw = (envValue ?? '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes';
}

/**
 * TOTALITY UNDER HOSTILE PROXIES.
 *
 * The validator runs on a body read back from a published file, so its input is
 * exactly the value an attacker would control. Every trappable reflection goes
 * through a wrapper that fails CLOSED — a value whose own shape cannot be
 * observed is a value that cannot be interpreted.
 */

/** Distinct from every real prototype, including the legitimate `null`. */
const UNINSPECTABLE: unique symbol = Symbol('uninspectable');

function safeGetPrototypeOf(value: object): unknown {
  try {
    return Object.getPrototypeOf(value);
  } catch {
    return UNINSPECTABLE;
  }
}

function safeOwnKeys(value: object): string[] | null {
  try {
    return Object.keys(value);
  } catch {
    return null;
  }
}

function safeHasOwn(value: object, key: PropertyKey): boolean {
  try {
    return Object.hasOwn(value, key);
  } catch {
    return false;
  }
}

function safeGet(value: object, key: PropertyKey): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: (value as Record<PropertyKey, unknown>)[key] };
  } catch {
    return { ok: false };
  }
}

/**
 * `Array.isArray`, guarded — it unwraps a proxy to inspect its target, and a
 * REVOKED proxy has no target left, so the check itself raises a `TypeError`.
 */
function safeIsArray(value: unknown): value is unknown[] {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function safeLength(value: readonly unknown[]): number | null {
  const read = safeGet(value, 'length');
  if (!read.ok) return null;
  const length = read.value;
  return Number.isSafeInteger(length) && (length as number) >= 0 ? (length as number) : null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || safeIsArray(value)) return false;
  const prototype = safeGetPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isPlainArray(value: unknown): value is unknown[] {
  return safeIsArray(value) && safeGetPrototypeOf(value) === Array.prototype;
}

function isText(value: unknown, re: RegExp): value is string {
  return typeof value === 'string' && re.test(value);
}

function isBoundedInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

/** Own keys read exactly, or `null` when unreadable or carrying an unknown key. */
function keysExactly(value: object, allowed: ReadonlySet<string>, size: number): boolean {
  const keys = safeOwnKeys(value);
  if (keys === null || keys.length !== size) return false;
  for (const key of keys) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

/**
 * Validate ONE compiled record: metadata only, bound to its project.
 *
 * The exact-key check is what keeps a prose field out. A record carrying an
 * extra `prompt` or `body` is refused on shape before any value is read, so a
 * raw sink cannot ride along beside a well-formed identity.
 */
function validCompiledRecord(value: unknown, projectId: string): boolean {
  if (!isPlainRecord(value)) return false;
  if (!keysExactly(value, RECORD_KEY_SET, ORIENTATION_RECORD_KEYS.length)) return false;
  for (const key of ORIENTATION_RECORD_KEYS) {
    if (!safeHasOwn(value, key)) return false;
  }

  const reads = ORIENTATION_RECORD_KEYS.map((key) => safeGet(value, key));
  if (reads.some((read) => !read.ok)) return false;
  const [
    recordProjectId, recordId, version, digest, priority, authorityClass, inclusionReasons,
  ] = reads.map((read) => (read as { ok: true; value: unknown }).value);

  if (!isText(recordProjectId, PROJECT_ID_RE) || recordProjectId !== projectId) return false;
  if (!isText(recordId, ID_RE)) return false;
  if (!isBoundedInteger(version, 1, VERSION_MAX)) return false;
  if (!isText(digest, DIGEST_RE)) return false;
  if (typeof priority !== 'string' || !PRIORITY_SET.has(priority)) return false;
  if (typeof authorityClass !== 'string' || !AUTHORITY_CLASS_SET.has(authorityClass)) return false;

  if (!isPlainArray(inclusionReasons)) return false;
  const reasonCount = safeLength(inclusionReasons);
  // A record must declare why it was included; an empty list explains nothing.
  if (reasonCount === null || reasonCount === 0
    || reasonCount > ORIENTATION_INCLUSION_REASONS.length) return false;
  for (let index = 0; index < reasonCount; index += 1) {
    if (!safeHasOwn(inclusionReasons, index)) return false;
    const read = safeGet(inclusionReasons, index);
    if (!read.ok) return false;
    if (typeof read.value !== 'string' || !REASON_SET.has(read.value)) return false;
  }
  return true;
}

/**
 * Validate one published projection against the project it claims to describe.
 *
 * Total and fail-closed. This is the runtime gate the manifest path and the
 * SessionStart reader both use, so it must never throw on a hostile body and
 * must never accept one whose counts disagree with the records it carries.
 */
export function validateMandatoryOrientationProjection(
  value: unknown,
  projectId: string,
): boolean {
  if (!isText(projectId, PROJECT_ID_RE)) return false;
  if (!isPlainRecord(value)) return false;
  if (!keysExactly(value, PROJECTION_KEY_SET, MANDATORY_ORIENTATION_PROJECTION_KEYS.length)) return false;
  for (const key of MANDATORY_ORIENTATION_PROJECTION_KEYS) {
    if (!safeHasOwn(value, key)) return false;
  }

  const contractRead = safeGet(value, 'contractVersion');
  const watermarkRead = safeGet(value, 'watermark');
  const compiledRead = safeGet(value, 'compiled');
  if (!contractRead.ok || !watermarkRead.ok || !compiledRead.ok) return false;
  if (contractRead.value !== MANDATORY_ORIENTATION_PROJECTION_CONTRACT) return false;
  // Exact decimal, canonically spelled: '01' and '-1' are not watermarks, and a
  // number here would have already lost precision past 2 ** 53.
  if (!isText(watermarkRead.value, WATERMARK_RE)) return false;

  const compiled = compiledRead.value;
  if (!isPlainRecord(compiled)) return false;
  if (!keysExactly(compiled, COMPILED_KEY_SET, COMPILED_ORIENTATION_KEYS.length)) return false;
  for (const key of COMPILED_ORIENTATION_KEYS) {
    if (!safeHasOwn(compiled, key)) return false;
  }

  const read = (key: string): unknown => {
    const outcome = safeGet(compiled, key);
    return outcome.ok ? outcome.value : UNINSPECTABLE;
  };
  const contractVersion = read('contractVersion');
  const compiledProjectId = read('projectId');
  const purpose = read('purpose');
  const sourceStateDigest = read('sourceStateDigest');
  const compilerVersion = read('compilerVersion');
  const rendererVersion = read('rendererVersion');
  const limits = read('limits');
  const records = read('records');
  const digest = read('digest');
  const bytes = read('bytes');
  const consideredCount = read('consideredCount');
  const uniqueCount = read('uniqueCount');
  const selectedCount = read('selectedCount');
  const droppedOptionalCount = read('droppedOptionalCount');
  const droppedOptionalPriorities = read('droppedOptionalPriorities');

  if (contractVersion !== ORIENTATION_COMPILER_CONTRACT) return false;
  if (!isText(compiledProjectId, PROJECT_ID_RE) || compiledProjectId !== projectId) return false;
  // The closed purpose. `task` and `expansion` are ratified but unbuilt.
  if (purpose !== ORIENTATION_PURPOSE) return false;
  if (!isText(sourceStateDigest, SOURCE_STATE_DIGEST_RE)) return false;
  if (compilerVersion !== ORIENTATION_COMPILER_VERSION) return false;
  if (rendererVersion !== ORIENTATION_RENDERER_VERSION) return false;
  if (!isText(digest, DIGEST_RE)) return false;

  if (!isPlainRecord(limits)) return false;
  if (!keysExactly(limits, new Set(['maxBytes']), 1)) return false;
  const maxBytesRead = safeGet(limits, 'maxBytes');
  if (!maxBytesRead.ok || !isBoundedInteger(maxBytesRead.value, 1, 64 * 1024)) return false;

  if (!isPlainArray(records)) return false;
  const recordCount = safeLength(records);
  if (recordCount === null || recordCount > ORIENTATION_RECORD_MAX) return false;
  for (let index = 0; index < recordCount; index += 1) {
    if (!safeHasOwn(records, index)) return false;
    const entry = safeGet(records, index);
    if (!entry.ok || !validCompiledRecord(entry.value, projectId)) return false;
  }

  if (!isBoundedInteger(bytes, 0, 64 * 1024)) return false;
  if (!isBoundedInteger(consideredCount, 0, ORIENTATION_RECORD_MAX)) return false;
  if (!isBoundedInteger(uniqueCount, 0, ORIENTATION_RECORD_MAX)) return false;
  if (!isBoundedInteger(selectedCount, 0, ORIENTATION_RECORD_MAX)) return false;
  if (!isBoundedInteger(droppedOptionalCount, 0, ORIENTATION_RECORD_MAX)) return false;
  // The accounting must describe the list actually carried: a selectedCount that
  // disagrees with `records.length` is not a smaller truth, it is a wrong one.
  if (selectedCount !== recordCount) return false;
  if (uniqueCount < selectedCount || consideredCount < uniqueCount) return false;
  if (uniqueCount - selectedCount !== droppedOptionalCount) return false;

  if (!isPlainArray(droppedOptionalPriorities)) return false;
  const droppedCount = safeLength(droppedOptionalPriorities);
  if (droppedCount === null || droppedCount > ORIENTATION_PRIORITIES.length) return false;
  for (let index = 0; index < droppedCount; index += 1) {
    if (!safeHasOwn(droppedOptionalPriorities, index)) return false;
    const entry = safeGet(droppedOptionalPriorities, index);
    if (!entry.ok || typeof entry.value !== 'string' || !PRIORITY_SET.has(entry.value)) return false;
  }

  return true;
}

/**
 * Compose one compiled mandatory orientation, or decline.
 *
 * Returns `null` when the lane is disabled — before the resolver, so a disabled
 * deployment issues zero statements. Returns `false` when the lane was enabled
 * and could not be satisfied; the caller treats that as a lane failure and
 * publishes nothing. There is no partial success at any step.
 */
export async function composeMandatoryOrientationProjection(
  input: MandatoryOrientationProjectionInput,
  deps: MandatoryOrientationProjectionDeps = {},
): Promise<MandatoryOrientationProjectionResult> {
  const env = deps.env ?? process.env;
  // BEFORE the resolver, and before any option is inspected: a disabled lane
  // must be indistinguishable from one that was never wired at all.
  if (!isMandatoryContextOrientationEnabled(env[MANDATORY_ORIENTATION_PROJECTION_FLAG])) {
    return null;
  }

  if (!input || typeof input !== 'object') return false;
  const projectId = input.projectId;
  if (!isText(projectId, PROJECT_ID_RE)) return false;
  if (!input.client && !input.databaseUrl) return false;

  const resolve = deps.resolveSnapshot ?? resolveMandatoryContextSnapshot;

  let snapshot: Awaited<ReturnType<typeof resolveMandatoryContextSnapshot>>;
  try {
    snapshot = await resolve(
      projectId,
      input.client ? { client: input.client } : { databaseUrl: input.databaseUrl },
    );
  } catch {
    // A driver fault is a lane refusal, never a silent downgrade to disabled.
    return false;
  }
  if (!snapshot || typeof snapshot !== 'object' || !snapshot.ok) return false;

  const { sources, sourceStateDigest, watermark } = snapshot as {
    sources: unknown; sourceStateDigest: unknown; watermark: unknown;
  };
  // The resolver's digest and watermark are PRESERVED, never recomputed: they
  // identify the exact source state this compilation was built from.
  if (!isText(sourceStateDigest, SOURCE_STATE_DIGEST_RE)) return false;
  if (!isText(watermark, WATERMARK_RE)) return false;
  if (!safeIsArray(sources)) return false;

  const mandatory = buildMandatoryOrientationRecords({
    projectId,
    sourceStateDigest,
    sources: sources as never,
  });
  // A missing, stale, or unavailable required kind refuses here. No floor means
  // no orientation, and a truncated floor is the one thing that must never ship.
  if (!mandatory.ok) return false;

  const records: OrientationRecordInput[] = [...mandatory.value.records];

  // K4 → P2, only when the lane already holds a resolved overview. This module
  // resolves no knowledge itself, and a malformed body refuses rather than
  // quietly dropping the P2 tier the caller believed it supplied.
  if (deps.knowledgeOverview !== undefined && deps.knowledgeOverview !== null) {
    const mapped = mapOverviewToOrientationRecords({
      lifecycleProjectId: projectId,
      overview: deps.knowledgeOverview as never,
    });
    if (!mapped.ok) return false;
    records.push(...mapped.value.records);
  }

  const compiled = compileOrientation({
    projectId,
    purpose: ORIENTATION_PURPOSE,
    sourceStateDigest,
    records,
    limits: { maxBytes: deps.maxBytes ?? MANDATORY_ORIENTATION_COMPILED_MAX_BYTES },
  });
  // `context_overflow` and `context_incomplete` are both refusals. The compiler
  // owns that verdict outright; this module never retries with a smaller list,
  // because a compilation that dropped its own mandatory floor to fit is exactly
  // the truncated contract the ladder exists to prevent.
  if (!compiled.ok) return false;

  const projection: MandatoryOrientationProjection = {
    contractVersion: MANDATORY_ORIENTATION_PROJECTION_CONTRACT,
    watermark,
    compiled: compiled.value,
  };

  // Validated against its own project before it can reach a manifest. A body
  // this module cannot validate is one no consumer should be asked to trust.
  if (!validateMandatoryOrientationProjection(projection, projectId)) return false;
  return projection;
}
