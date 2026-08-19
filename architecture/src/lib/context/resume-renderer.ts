/**
 * Task #250 rev4 — deterministic main-agent resume renderer + once-per-digest claim guard.
 *
 * Renderer: builds a bounded resume capsule from active plan/task, blockers,
 * active decisions (max 3), latest checkpoint, freshness warnings, and the next
 * safe action, in a fixed deterministic section order. Output is capped at
 * {@link MAIN_RESUME_CAPSULE_MAX_TOKENS} tokens using the same tokenizer as the
 * rest of the context layer.
 *
 * Current renderer invariants (building on the rejected rev3):
 *  1. Secret redaction at the output boundary — every free-form input field is
 *     passed through `redactSecrets` BEFORE it can enter rendered text or the
 *     digest. A resume capsule is a context-output boundary just like
 *     task-capsule.ts, so secrets never reach text/digest/persistence.
 *  2. `prioritizedTrimDetailed` fallback removed entirely. The final cap is now
 *     enforced by the same priority-aware section-model shrink as the primary
 *     path: char-first shrink to a conservative safe ceiling, then at most a
 *     bounded number of exact token counts on text already under that ceiling.
 *     No exact BPE call ever sees large or high-entropy text.
 *  3. Truthful omission markers: empty strings are absent/invalid input
 *     (`(none: ...)`), never "all 0 rows omitted"; budget-dropped rows report
 *     the exact positive count dropped.
 *  4. Bounded claim memory in both dimensions: per-scope digest set (256) and
 *     a global scope-count bound (fail-closed refusal beyond it).
 *
 * Claim guard: records a bounded session-lifetime set of digests per (host,
 * session) scope so each distinct capsule digest claims at most once per scope,
 * a changed capsule claims again, an A->B->A revisit does not re-claim A, and
 * different scopes stay independent. The state seam returns a defensive
 * snapshot, so mutating the returned value cannot re-arm dedupe. This module
 * only *claims* render readiness — it does not inject anything into Claude
 * Code, because no host activation is available here and we must never report
 * a false delivery.
 */

import { createHash } from 'node:crypto';
import { computeResumeDigest } from './context-lock.js';
import { countTokens } from './tokenizer.js';
import { redactSecrets } from '../security/redaction.js';

export const MAIN_RESUME_CAPSULE_MAX_TOKENS = 1500 as const;
const MAX_ACTIVE_DECISIONS = 3;
const MAX_ITEM_CHARS = 2_048;
const MAX_ITEMS = 100;
const MAX_CLAIMS_PER_SCOPE = 256;
export const MAX_CLAIM_SCOPES = 1024;
const MAX_SHRINK_PASSES = 24;
const MIN_ITEM_CHARS_AFTER_SHRINK = 16;
/** Reserved content floor for input-present REQUIRED item sections — they may
 * shrink but are never dropped, so their meaningful content always survives. */
const REQUIRED_ITEM_RESERVE_CHARS = 32;
/**
 * Hard structural bound: an exact countTokens call is only ever made on text
 * whose character length is at or below this value. Density-aware per-input
 * ceilings are chosen conservatively below this bound.
 */
export const EXACT_COUNT_MAX_CHARS = 3200;
const NON_ASCII_EXACT_COUNT_MAX_CHARS = 1200;
const ASCII_EXACT_COUNT_MAX_CHARS = 1800;
const TARGET_FACTOR = 0.9;
const MAX_EXACT_PASSES = 16;
const CONTROL_RE = /[\x00-\x1f\x7f]/g;
const TRIM_MARKER = ' …[trimmed]';

// ------------------------------------------------------------------- types

export type MainAgentResumeItem = {
  id: string;
  summary?: string;
  title?: string;
};

export type MainAgentResumeInput = {
  activePlan?: MainAgentResumeItem;
  activeTask?: MainAgentResumeItem;
  blockers?: string[];
  activeDecisions?: MainAgentResumeItem[];
  latestCheckpoint?: MainAgentResumeItem;
  freshnessWarnings?: string[];
  nextSafeAction?: string;
};

export type MainAgentResumeCapsule = {
  text: string;
  digest: string;
  tokens: number;
  originalTokens: number;
  truncated: boolean;
  redactedSecrets: number;
  droppedSections?: string[];
  reasons?: string[];
};

export type MainAgentResumeScope = {
  host: string;
  session: string;
};

export type MainAgentResumeClaimResult = {
  claimed: boolean;
  alreadyClaimed: boolean;
  digest: string;
  scopeKey: string;
  reason?: string;
};

export type MainAgentResumeClaimState = {
  /** Most recently claimed digest; informational only — the set is the authority. */
  latestDigest: string;
  /** Number of distinct digests claimed for this scope. */
  claimedCount: number;
  /** Every distinct digest claimed for this scope, in claim order. */
  claimedDigests: string[];
  firstClaimedAt: string;
  lastClaimedAt: string;
};

// --------------------------------------------------------------- rendering

const SHA256_RE = /^[0-9a-f]{64}$/i;

type CapReport = string;

/** Cleaned free-form field; secrets are redacted before anything else. */
function cleanText(value: unknown): { text: string; redacted: number } {
  const raw = typeof value === 'string' ? value : '';
  const redacted = redactSecrets(raw);
  const text = redacted.redacted
    .replace(CONTROL_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ITEM_CHARS);
  return { text, redacted: redacted.hits };
}

type CleanStats = { redacted: number };

function cleanRow(item: MainAgentResumeItem | undefined, stats: CleanStats): string {
  const id = cleanText(item?.id);
  const detail = cleanText(item?.summary ?? item?.title);
  stats.redacted += id.redacted + detail.redacted;
  if (id.text && detail.text) return `${id.text} — ${detail.text}`;
  return id.text || detail.text;
}

function cleanValue(value: unknown, stats: CleanStats): string {
  const cleaned = cleanText(value);
  stats.redacted += cleaned.redacted;
  return cleaned.text;
}

type SectionModel =
  | {
      title: string;
      /** Lower number = shrink later = preserve more. */
      priority: number;
      fallback: string;
      /** Input-present REQUIRED sections keep a reserved content floor. */
      required: boolean;
      kind: 'list';
      rows: string[];
      /** Rows that entered the model before any budget shrink. */
      initialRowCount: number;
      /** True when the input supplied at least one non-empty row before shrink. */
      hadInput: boolean;
      droppedRows: number;
    }
  | {
      title: string;
      priority: number;
      fallback: string;
      /** Input-present REQUIRED sections keep a reserved content floor. */
      required: boolean;
      kind: 'item';
      row: string;
      /** True when the input supplied a non-empty value before cleaning. */
      hadInput: boolean;
      truncatedOnce: boolean;
      dropped: boolean;
    };

function itemSection(
  title: string,
  priority: number,
  fallback: string,
  row: string,
  hadInput: boolean,
  required = false,
): SectionModel {
  return {
    title,
    priority,
    fallback,
    required,
    kind: 'item',
    row,
    hadInput,
    truncatedOnce: false,
    dropped: false,
  };
}

function listSection(
  title: string,
  priority: number,
  fallback: string,
  rows: string[],
  hadInput: boolean,
): SectionModel {
  return {
    title,
    priority,
    fallback,
    required: false,
    kind: 'list',
    rows,
    initialRowCount: rows.length,
    hadInput,
    droppedRows: 0,
  };
}

function omissionMarker(section: SectionModel): string {
  if (section.kind === 'list') {
    if (section.hadInput && section.rows.length === 0) {
      return `- (all ${section.initialRowCount} rows omitted: too large for budget)`;
    }
    return `- (none: ${section.fallback})`;
  }
  if (section.dropped) {
    return section.hadInput
      ? `- (omitted: too large for budget)`
      : `- (none: ${section.fallback})`;
  }
  if (!section.row) return `- (none: ${section.fallback})`;
  return `- ${section.row}`;
}

function renderSection(section: SectionModel): string {
  if (section.kind === 'list') {
    const rows = section.rows.slice(0, MAX_ITEMS);
    const body = rows.length ? rows.map((row) => `- ${row}`).join('\n') : omissionMarker(section);
    return `## ${section.title}\n${body}`;
  }
  return `## ${section.title}\n${omissionMarker(section)}`;
}

/** Char length of a rendered item section (header + `- ` + row). */
function itemCharLength(section: SectionModel & { kind: 'item' }): number {
  return `## ${section.title}\n- `.length + section.row.length;
}

function rawStrings(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function buildSections(input: MainAgentResumeInput): {
  sections: SectionModel[];
  droppedDecisionCount: number;
  capReports: CapReport[];
  redactedCount: number;
} {
  const capReports: CapReport[] = [];
  const stats: CleanStats = { redacted: 0 };

  const decisions = Array.isArray(input.activeDecisions) ? input.activeDecisions : [];
  const shownDecisions = decisions.slice(0, MAX_ACTIVE_DECISIONS);
  const droppedDecisionCount = Math.max(0, decisions.length - shownDecisions.length);
  const decisionRows: string[] = [];
  for (const decision of shownDecisions) {
    const row = cleanRow(decision, stats);
    if (row) decisionRows.push(row);
  }

  const blockersRaw = rawStrings(input.blockers);
  if (blockersRaw.length > MAX_ITEMS) {
    capReports.push(`Blockers: kept first ${MAX_ITEMS} of ${blockersRaw.length} rows (MAX_ITEMS)`);
  }
  const blockers: string[] = [];
  for (const value of blockersRaw.slice(0, MAX_ITEMS)) {
    const raw = typeof value === 'string' ? value : '';
    if (raw.length > MAX_ITEM_CHARS) {
      capReports.push(`Blockers: item truncated to ${MAX_ITEM_CHARS} chars (MAX_ITEM_CHARS)`);
    }
    const row = cleanValue(value, stats);
    if (row) blockers.push(row);
  }

  const warningsRaw = rawStrings(input.freshnessWarnings);
  if (warningsRaw.length > MAX_ITEMS) {
    capReports.push(`Freshness Warnings: kept first ${MAX_ITEMS} of ${warningsRaw.length} rows (MAX_ITEMS)`);
  }
  const warnings: string[] = [];
  for (const value of warningsRaw.slice(0, MAX_ITEMS)) {
    const raw = typeof value === 'string' ? value : '';
    if (raw.length > MAX_ITEM_CHARS) {
      capReports.push(`Freshness Warnings: item truncated to ${MAX_ITEM_CHARS} chars (MAX_ITEM_CHARS)`);
    }
    const row = cleanValue(value, stats);
    if (row) warnings.push(row);
  }

  for (const [section, item] of [
    ['Active Plan / Task', input.activePlan],
    ['Latest Checkpoint', input.latestCheckpoint],
  ] as const) {
    const id = item?.id;
    const detail = item?.summary ?? item?.title;
    if ((typeof id === 'string' && id.length > MAX_ITEM_CHARS) || (typeof detail === 'string' && detail.length > MAX_ITEM_CHARS)) {
      capReports.push(`${section}: item truncated to ${MAX_ITEM_CHARS} chars (MAX_ITEM_CHARS)`);
    }
  }

  const planRow = input.activePlan ? cleanRow(input.activePlan, stats) : '';
  const taskRow = input.activeTask ? cleanRow(input.activeTask, stats) : '';
  const planTaskRow =
    planRow && taskRow
      ? `plan: ${planRow || '(unnamed)'} | task: ${taskRow || '(unnamed)'}`
      : planRow || taskRow;
  const planTaskHadInput = planTaskRow.length > 0;

  const checkpointRow = cleanRow(input.latestCheckpoint, stats);
  const checkpointHadInput = checkpointRow.length > 0;

  const nextActionRaw = typeof input.nextSafeAction === 'string' ? input.nextSafeAction : '';
  if (nextActionRaw.length > MAX_ITEM_CHARS) {
    capReports.push(`Next Safe Action: item truncated to ${MAX_ITEM_CHARS} chars (MAX_ITEM_CHARS)`);
  }
  const nextActionRow = cleanValue(input.nextSafeAction, stats);
  const nextActionHadInput = nextActionRow.length > 0;

  // Fixed render order. Priority numbers drive which section shrinks first:
  // freshness warnings (5) -> checkpoint (4) -> blockers (3) -> decisions (2)
  // -> next safe action (1) -> active plan/task (0).
  const sections: SectionModel[] = [
    itemSection('Active Plan / Task', 0, 'no active plan/task', planTaskRow, planTaskHadInput, true),
    listSection('Blockers', 3, 'no blockers', blockers, blockers.length > 0),
    listSection('Active Decisions', 2, 'no active decisions', decisionRows, decisionRows.length > 0),
    itemSection('Latest Checkpoint', 4, 'no checkpoint', checkpointRow, checkpointHadInput),
    listSection('Freshness Warnings', 5, 'no freshness warnings', warnings, warnings.length > 0),
    itemSection('Next Safe Action', 1, 'no next safe action known', nextActionRow, nextActionHadInput, true),
  ];
  return { sections, droppedDecisionCount, capReports, redactedCount: stats.redacted };
}

function joinSections(sections: SectionModel[]): string {
  return sections.map(renderSection).join('\n\n');
}

function listCharLength(section: SectionModel & { kind: 'list' }): number {
  // `## title\n` + each row prefixed with `- ` and joined by `\n`.
  let chars = `## ${section.title}\n`.length;
  for (const row of section.rows) chars += row.length + 2; // `- ` prefix
  if (section.rows.length > 1) chars += section.rows.length - 1; // `\n` joiners
  return chars;
}

function shrinkSectionToChars(section: SectionModel, maxChars: number): void {
  if (section.kind === 'list') {
    // Incremental char accounting — never re-render the whole list per pop.
    while (section.rows.length > 0 && listCharLength(section) > maxChars) {
      section.rows.pop();
      section.droppedRows += 1;
    }
    return;
  }
  if (section.dropped) return;
  const headerLen = `## ${section.title}\n- `.length;
  const targetRowLen = maxChars - headerLen;
  if (targetRowLen < MIN_ITEM_CHARS_AFTER_SHRINK) {
    section.dropped = true;
    return;
  }
  if (section.row.length > targetRowLen) {
    // The marker is part of the row length — never exceed the target.
    const keep = Math.max(0, targetRowLen - TRIM_MARKER.length);
    section.row = `${section.row.slice(0, keep).trimEnd()}${TRIM_MARKER}`;
    section.truncatedOnce = true;
  }
}

/** Truncate a required item row to exactly `rowLen` chars including the trim
 * marker, never below the reserved floor when input was present. */
function truncateRequiredItemRow(section: SectionModel & { kind: 'item' }, rowLen: number): void {
  if (!section.hadInput || section.row.length <= rowLen) return;
  const keep = Math.max(0, rowLen - TRIM_MARKER.length);
  section.row = `${section.row.slice(0, keep).trimEnd()}${TRIM_MARKER}`;
  section.truncatedOnce = true;
}

/**
 * Char-only, priority-aware shrink. Never runs an exact tokenizer pass.
 * Deterministic and bounded: at most MAX_SHRINK_PASSES passes, each cutting at
 * most 50% of the current overshoot so high-priority sections are not gutted by
 * a single over-aggressive pass.
 *
 * Phase A reserves an explicit per-required-section floor BEFORE any
 * discretionary content is cut: every input-present REQUIRED item section is
 * truncated down to its reserved content floor first (reported as truncated),
 * so declared priority order — shrink plan/task, never drop a present next
 * action — holds even under pathological per-item shapes.
 */
function shrinkToCharTarget(sections: SectionModel[], targetChars: number): string {
  let text = joinSections(sections);

  // Phase A: reserve required sections down to their floor before cutting
  // anything else. This runs once per call; the floor only ever shrinks, never
  // grows, so repeated calls are idempotent and monotonic.
  const requiredItems = sections.filter(
    (section): section is SectionModel & { kind: 'item' } => section.kind === 'item' && section.required && section.hadInput,
  );
  for (const section of requiredItems) {
    if (section.dropped) continue;
    const reserve = REQUIRED_ITEM_RESERVE_CHARS;
    if (section.row.length > reserve) {
      truncateRequiredItemRow(section, reserve);
      section.dropped = false;
    }
  }
  text = joinSections(sections);

  // Phase B: priority-ordered cut over all sections. Required sections can
  // still shrink (declared priority) but item sections never drop when input
  // was present and a reserve floor remains available.
  for (let pass = 0; pass < MAX_SHRINK_PASSES && text.length > targetChars; pass++) {
    const excessChars = Math.min(text.length - targetChars, Math.ceil(text.length * 0.5));
    const ordered = [...sections].sort(
      (left, right) => (right.priority - left.priority) || (sections.indexOf(left) - sections.indexOf(right)),
    );
    let remainingCut = excessChars;
    for (const section of ordered) {
      if (remainingCut <= 0) break;
      if (section.kind === 'item' && section.required && section.hadInput) {
        // Reserve floor already applied; skip if at floor, otherwise trim
        // only the overflow above the floor and then report truncation.
        const before = renderSection(section).length;
        const floor = REQUIRED_ITEM_RESERVE_CHARS;
        const minChars = itemCharLength(section) - section.row.length + floor;
        if (before <= minChars) continue;
        shrinkSectionToChars(section, Math.max(minChars, before - remainingCut));
        const after = renderSection(section).length;
        remainingCut -= before - after;
        continue;
      }
      const before = renderSection(section).length;
      shrinkSectionToChars(section, Math.max(0, before - remainingCut));
      const after = renderSection(section).length;
      remainingCut -= before - after;
    }
    text = joinSections(sections);
  }
  return text;
}

function estimateTokens(chars: number, charsPerToken: number): number {
  return Math.ceil(chars / Math.max(1, charsPerToken));
}

/** Test seam — every exact tokenizer call is recorded so tests can assert the
 * structural bound (no exact count on large/high-entropy text) without relying
 * on wall-clock timing. */
const exactCountStats = { calls: 0, maxChars: 0 };
function exactCount(text: string): number {
  exactCountStats.calls += 1;
  exactCountStats.maxChars = Math.max(exactCountStats.maxChars, text.length);
  return countTokens(text);
}

export function __getResumeExactCountStats(): { calls: number; maxChars: number } {
  return { ...exactCountStats };
}

export function __resetResumeExactCountStats(): void {
  exactCountStats.calls = 0;
  exactCountStats.maxChars = 0;
}

/**
 * Original-size token count. Exact only when the text is at or below the
 * conservative structural ceiling (and therefore cheap); otherwise it is a chars/4
 * estimate, labeled in `reasons`. No hidden exact call ever sees large or
 * high-entropy text.
 */
function countOriginalTokens(text: string, ceiling: number): { tokens: number; estimated: boolean } {
  if (text.length <= ceiling) {
    return { tokens: exactCount(text), estimated: false };
  }
  return { tokens: estimateTokens(text.length, 4), estimated: true };
}


/** Full capsule text before any token budget is applied (stable, deterministic). */
export function renderMainAgentResumeFullText(input: MainAgentResumeInput): {
  text: string;
  droppedDecisionCount: number;
} {
  const { sections, droppedDecisionCount } = buildSections(input);
  return { text: joinSections(sections), droppedDecisionCount };
}

/** Deterministic, token-capped main-agent resume capsule. */
export function renderMainAgentResume(input: MainAgentResumeInput = {}): MainAgentResumeCapsule {
  const { sections, droppedDecisionCount, capReports, redactedCount } = buildSections(input);
  const fullText = joinSections(sections);

  // Bounded sampling cannot prove the density of an unsampled suffix. Select a
  // conservative whole-input bound without tokenizing any sample: non-ASCII
  // takes the pathological ceiling; ASCII-only input takes the random-ASCII one.
  const ceiling = /[^\x00-\x7f]/.test(fullText)
    ? NON_ASCII_EXACT_COUNT_MAX_CHARS
    : ASCII_EXACT_COUNT_MAX_CHARS;
  const originalCount = countOriginalTokens(fullText, ceiling);
  const originalTokens = originalCount.tokens;
  const reasons: string[] = [...capReports];

  if (redactedCount > 0) {
    reasons.push(`${redactedCount} secret value(s) redacted before rendering`);
  }
  if (droppedDecisionCount > 0) {
    reasons.push(`Active Decisions (kept first ${MAX_ACTIVE_DECISIONS} of ${MAX_ACTIVE_DECISIONS + droppedDecisionCount} active decisions)`);
  }
  if (originalCount.estimated) {
    reasons.push('originalTokens is a chars/4 estimate (input exceeds the exact-count ceiling)');
  }

  let text = fullText;
  let truncated = false;

  // Char-first: shrink without any exact tokenizer pass until the text is at
  // most the conservative structural ceiling, so every later exact count is cheap.
  if (text.length > ceiling) {
    text = shrinkToCharTarget(sections, ceiling);
    truncated = true;
  }
  // Hard guarantee: the shrink above is deterministic and normally exact, but
  // never let an exact count see text above the conservative structural ceiling. If any
  // section structure still exceeds it, continue shrinking monotonically —
  // required sections retain their reserved floor, so meaningful plan/action
  // content survives and structure is never sliced mid-section.
  for (let guard = 0; guard < MAX_SHRINK_PASSES && text.length > ceiling; guard++) {
    const ordered = [...sections].sort(
      (left, right) => (right.priority - left.priority) || (sections.indexOf(left) - sections.indexOf(right)),
    );
    let cut = text.length - ceiling;
    for (const section of ordered) {
      if (cut <= 0) break;
      const before = renderSection(section).length;
      if (section.kind === 'item' && section.required && section.hadInput) {
        // Keep the reserved floor for input-present required sections.
        const floor = REQUIRED_ITEM_RESERVE_CHARS;
        const minChars = itemCharLength(section) - section.row.length + floor;
        if (before <= minChars) continue;
        shrinkSectionToChars(section, Math.max(minChars, before - cut));
      } else if (before > 0) {
        shrinkSectionToChars(section, Math.max(0, before - cut));
      }
      const after = renderSection(section).length;
      cut -= before - after;
    }
    text = joinSections(sections);
  }

  // Bounded exact refinement: every exact count below operates on text whose
  // length is ≤ ceiling ≤ EXACT_COUNT_MAX_CHARS. Priority-aware shrink keeps
  // plan/task and next-safe-action longest, and each over-budget pass cuts the
  // char length by at least ~10% so the loop provably converges well before the
  // minimum-section floor.
  for (let pass = 0; pass < MAX_EXACT_PASSES; pass++) {
    const currentTokens = exactCount(text);
    if (currentTokens <= MAIN_RESUME_CAPSULE_MAX_TOKENS) break;
    const targetChars = Math.floor(text.length * (MAIN_RESUME_CAPSULE_MAX_TOKENS / currentTokens) * TARGET_FACTOR);
    text = shrinkToCharTarget(sections, Math.max(1, targetChars));
    truncated = true;
  }

  const tokens = exactCount(text);

  const droppedSections: string[] = [...capReports];
  if (droppedDecisionCount > 0) {
    // Honest omission: this is an intentional cap, not a token-truncation.
    droppedSections.push(`Active Decisions (kept first ${MAX_ACTIVE_DECISIONS} of ${MAX_ACTIVE_DECISIONS + droppedDecisionCount})`);
  }
  for (const section of sections) {
    if (section.kind === 'list' && section.droppedRows > 0) {
      const total = section.initialRowCount;
      droppedSections.push(`${section.title} (dropped ${section.droppedRows} of ${total} rows)`);
    }
    if (section.kind === 'item') {
      if (section.dropped) {
        droppedSections.push(`${section.title} (dropped: too large for budget)`);
      } else if (section.truncatedOnce) {
        droppedSections.push(`${section.title} (truncated to fit)`);
      }
    }
  }

  if (truncated) {
    reasons.push('resume capsule exceeded MAIN_RESUME_CAPSULE_MAX_TOKENS; priority-aware trim applied');
    if (droppedSections.length) reasons.push(`dropped/truncated: ${droppedSections.join('; ')}`);
  }

  const digest = computeResumeDigest(text);
  return {
    text,
    digest,
    tokens,
    originalTokens,
    truncated,
    redactedSecrets: redactedCount,
    droppedSections: droppedSections.length ? droppedSections : undefined,
    reasons: reasons.length ? reasons : undefined,
  };
}

// ---------------------------------------------------------------- claim guard

const claimsByScope = new Map<string, MainAgentResumeClaimState>();

function normalizeScopeField(value: unknown): string | null {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!raw) return null;
  // Reject control characters: normalizing them away would collapse distinct
  // scopes into one identity. Whitespace-only trimming is the only coercion.
  if (/[\x00-\x1f\x7f]/.test(raw)) return null;
  return raw;
}

function scopeKey(scope: MainAgentResumeScope | undefined | null): string | null {
  if (!scope) return null;
  const host = normalizeScopeField(scope.host);
  const session = normalizeScopeField(scope.session);
  if (!host || !session) return null;
  // Length-prefixed NUL framing: `len\0value` per field. No concatenation of two
  // different (host, session) pairs can yield the same payload, so distinct
  // scopes can never collide inside the claims map.
  const payload = `${host.length}\0${host}\0${session.length}\0${session}`;
  return createHash('sha256').update(payload).digest('hex');
}

/**
 * Test seam — inspect one scope's claim state.
 *
 * Returns a defensive snapshot (deep-copied digest array). Mutating the
 * returned object cannot re-arm the A->B->A dedupe invariant.
 */
export function getMainAgentResumeClaimState(scope: MainAgentResumeScope): MainAgentResumeClaimState | undefined {
  const key = scopeKey(scope);
  const state = key ? claimsByScope.get(key) : undefined;
  if (!state) return undefined;
  return {
    latestDigest: state.latestDigest,
    claimedCount: state.claimedCount,
    claimedDigests: [...state.claimedDigests],
    firstClaimedAt: state.firstClaimedAt,
    lastClaimedAt: state.lastClaimedAt,
  };
}

/** Test seam — clear one scope, or every scope when omitted. */
export function clearMainAgentResumeClaims(scope?: MainAgentResumeScope): void {
  if (!scope) {
    claimsByScope.clear();
    return;
  }
  const key = scopeKey(scope);
  if (key) claimsByScope.delete(key);
}

/**
 * Claim a rendered capsule digest for a (host, session) scope.
 *
 * Honest naming: this records the claim; it does not claim delivery. The
 * calling layer decides `shouldInject` only when real host activation exists.
 *
 * Bounded lifetime: a scope remembers at most {@link MAX_CLAIMS_PER_SCOPE}
 * distinct digests, and the process remembers at most {@link MAX_CLAIM_SCOPES}
 * scopes. Beyond either bound new claims are refused (fail-closed) rather than
 * evicting old entries — eviction would silently re-arm A->B->A.
 */
export function claimMainAgentResume(
  scope: MainAgentResumeScope,
  digest: string,
): MainAgentResumeClaimResult {
  const key = scopeKey(scope);
  const normalizedDigest = typeof digest === 'string' ? digest.toLowerCase() : '';
  if (!key) {
    return { claimed: false, alreadyClaimed: false, digest: normalizedDigest, scopeKey: '', reason: 'invalid scope' };
  }
  if (!SHA256_RE.test(normalizedDigest)) {
    return { claimed: false, alreadyClaimed: false, digest: normalizedDigest, scopeKey: key, reason: 'invalid digest' };
  }
  const now = new Date().toISOString();
  const existing = claimsByScope.get(key);
  if (existing) {
    // Session-lifetime set: every distinct digest is remembered so a later
    // A->B->A revisit can never claim A twice in the same scope.
    if (existing.claimedDigests.includes(normalizedDigest)) {
      existing.lastClaimedAt = now;
      return { claimed: false, alreadyClaimed: true, digest: normalizedDigest, scopeKey: key };
    }
    if (existing.claimedDigests.length >= MAX_CLAIMS_PER_SCOPE) {
      return {
        claimed: false,
        alreadyClaimed: false,
        digest: normalizedDigest,
        scopeKey: key,
        reason: 'scope claim memory bound reached',
      };
    }
    existing.latestDigest = normalizedDigest;
    existing.claimedCount += 1;
    existing.claimedDigests.push(normalizedDigest);
    existing.lastClaimedAt = now;
    return { claimed: true, alreadyClaimed: false, digest: normalizedDigest, scopeKey: key };
  }
  if (claimsByScope.size >= MAX_CLAIM_SCOPES) {
    return {
      claimed: false,
      alreadyClaimed: false,
      digest: normalizedDigest,
      scopeKey: key,
      reason: 'global claim scope memory bound reached',
    };
  }
  claimsByScope.set(key, {
    latestDigest: normalizedDigest,
    claimedCount: 1,
    claimedDigests: [normalizedDigest],
    firstClaimedAt: now,
    lastClaimedAt: now,
  });
  return { claimed: true, alreadyClaimed: false, digest: normalizedDigest, scopeKey: key };
}

/** Convenience: claim a rendered capsule by its own digest. */
export function claimMainAgentResumeCapsule(
  scope: MainAgentResumeScope,
  capsule: Pick<MainAgentResumeCapsule, 'digest'>,
): MainAgentResumeClaimResult {
  return claimMainAgentResume(scope, capsule.digest);
}
