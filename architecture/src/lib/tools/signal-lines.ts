// Pure signal-line extractor and sandwich composer (rev 8).
// Deterministic, LLM-free, zero I/O. This module is required-signal AUTHORITY
// for any distillation of captured command output — never the distiller itself.
// Callers prove no signal was lost via verifyNoRequiredSignalLoss.
//
// rev8 forge-resistance rule: grouped warning multiplicity is NEVER granted
// from distilled marker text alone. composeSandwich returns an immutable,
// deep-frozen proof object whose per-group binding is a SHA-256 over a
// versioned canonical tuple (raw digest, composed distilled digest, base,
// multiplicity, marker). verifyNoRequiredSignalLoss recomputes both digests
// from the raw/distilled it is given and accepts group credit only when the
// proof binding, base, count, and exact marker multiplicity all match.
// Without a proof, a `base [nous xN]` line counts only as an exact literal
// line (exact-1 semantics); forged xN cannot cover plain raw multiplicity.

import { createHash } from 'node:crypto';

export type PreservedSignal = {
  lineNo: number;
  line: string;
  /** True for required signal lines; false for context lines around them. */
  required: boolean;
};

export type ExtractPreservedSignalsOptions = {
  /** Lines at the top that composeSandwich already keeps as `head`. */
  headLines?: number;
  /** Lines at the bottom that composeSandwich already keeps as `tail`. */
  tailLines?: number;
  /** Upper bound on emitted lines; extra matches set `truncated`. */
  maxLines?: number;
};

export type ExtractPreservedSignalsResult = {
  lines: PreservedSignal[];
  truncated: boolean;
};

export type WarningGroupProof = Readonly<{
  /** Proof scheme version. */
  version: 2;
  /** Exact canonical warning base line this group represents. */
  base: string;
  /** Exact middle multiplicity the group marker represents. */
  multiplicity: number;
  /** Exact marker text emitted for this group. */
  marker: string;
  /** SHA-256 over the versioned canonical tuple (see canonicalGroupTuple). */
  binding: string;
}>;

export type ComposeSignalProof = Readonly<{
  /** Proof scheme version. */
  version: 2;
  /** SHA-256 of the exact raw input composeSandwich received. */
  rawDigest: string;
  /** SHA-256 of the exact composed distilled text composeSandwich emitted. */
  distilledDigest: string;
  /** One proof per grouped warning base (multiplicity >= 2). */
  groups: ReadonlyArray<WarningGroupProof>;
}>;

export type ComposeSandwichResult = {
  text: string;
  /** Number of required signal occurrences represented in the middle. */
  preservedCount: number;
  /** True when the extractor hit maxLines and dropped required signals. */
  truncated: boolean;
  /**
   * Immutable forge-resistant proof (rev8). The verifier recomputes digests
   * and bindings from the raw/distilled it is given; this object is never
   * trusted for its own sake, only as a claim that must re-bind.
   */
  proof: ComposeSignalProof;
};

export type VerifyNoRequiredSignalLossResult = {
  ok: boolean;
  /** Exact number of required occurrences missing from distilled. */
  missingCount: number;
  /** Exact number of occurrences over-counted by grouped warning markers. */
  overcountCount: number;
  /** True when `missing` details are capped (never affects `ok`/`missingCount`). */
  missingTruncated: boolean;
  missing: PreservedSignal[];
};

export const PRESERVED_SIGNALS_DELIMITER =
  '--- preserved-signals (nous) ---';

export const DEFAULT_MAX_PRESERVED_SIGNALS = 200;
export const CONTEXT_WINDOW = 2;
export const MAX_MISSING_DETAILS = 100;
export const WARNING_GROUP_RE = /^(.*) \[nous x(\d+)\]$/;
export const SIGNAL_PROOF_VERSION = 2 as const;
/**
 * Frozen hash-domain separator. These exact bytes are mixed into every group
 * marker and proof binding, so the literal is behavior, not a name: changing it
 * would silently invalidate previously derived markers and bindings. It is
 * retained verbatim from the module's original home for exact compatibility.
 */
export const SIGNAL_PROOF_SCHEME = 'omni-signal-proof' as const;
/** Marker derivation scheme version bumped for rev10 rawDigest binding. */
export const MARKER_DERIVATION_VERSION = 'v2' as const;

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * rev10 collision-free group marker bound to the exact raw output.
 * A reserved marker line looks like:
 *   base [nous g<16-hex>]
 * The 16 hex chars are derived from (scheme, marker-derivation-v2, base,
 * multiplicity, rawDigest), so it is unique per raw+base+n tuple and a
 * natural line can never collide with a composed group marker.
 * Grouped multiplicity is NEVER granted from any marker a caller could type.
 */
export const RESERVED_GROUP_RE = /^(.*) \[nous g([0-9a-f]{16})\]$/;

export function deriveGroupMarkerCode(base: string, multiplicity: number): string {
  return sha256Hex([
    SIGNAL_PROOF_SCHEME,
    MARKER_DERIVATION_VERSION,
    'group-marker',
    base,
    String(multiplicity),
  ].join('\0')).slice(0, 16);
}

export function deriveGroupMarkerCodeBound(base: string, multiplicity: number, rawDigest: string): string {
  return sha256Hex([
    SIGNAL_PROOF_SCHEME,
    MARKER_DERIVATION_VERSION,
    'group-marker',
    base,
    String(multiplicity),
    rawDigest,
  ].join('\0')).slice(0, 16);
}

/**
 * Unbound derivation (no rawDigest) — kept for legacy diagnostic use only.
 * composeSandwich NEVER calls this; verifier NEVER uses it for credit.
 */
export function deriveGroupMarker(base: string, multiplicity: number): string {
  return `${base} [nous g${deriveGroupMarkerCode(base, multiplicity)}]`;
}

function deriveBoundMarker(base: string, multiplicity: number, rawDigest: string): string {
  return `${base} [nous g${deriveGroupMarkerCodeBound(base, multiplicity, rawDigest)}]`;
}

/**
 * Versioned canonical tuple used for per-group proof bindings. Every field is
 * NUL-separated so base/marker text cannot shift boundaries; the leading
 * scheme + version prevents cross-version confusion.
 */
function canonicalGroupTuple(input: {
  rawDigest: string;
  distilledDigest: string;
  base: string;
  multiplicity: number;
  marker: string;
}): string {
  return [
    SIGNAL_PROOF_SCHEME,
    `v${SIGNAL_PROOF_VERSION}`,
    input.rawDigest,
    input.distilledDigest,
    input.base,
    String(input.multiplicity),
    input.marker,
  ].join('\0');
}

const ERROR_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:error|fatal|exception|traceback|segmentation fault|segfault|SIGSEGV|SIGABRT|panic)\b/gi,
  /\b(?:assertion[-_ ]?(?:error|failure))\b/gi,
];

const FAIL_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:assert(?:ion)?|failed|failure|fail)\b/gi,
];

const RESOURCE_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:killed|oom|out of memory|non-?zero(?:-| )exit|timeout|timed out|kehabisan memori|waktu habis|terbunuh)\b/gi,
  /\bSIG(?:KILL|TERM|QUIT|HUP|INT)\b/g,
  /\b(?:exit(?:ed)?\s+(?:status|code)\s+(?:non-?zero|[1-9]\d*)|process\s+exited\s+with\s+(?:code|status)\s+(?:non-?zero|[1-9]\d*))\b/gi,
];

const WARNING_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:warn(?:ing)?|peringatan|perhatian)\b/gi,
];

const INDONESIAN_ERROR_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:gagal|kesalahan|galat|kegagalan|error(?:nya)?|fatal(?:nya)?|dibatalkan|terputus|tumpukan panggilan|penelusuran balik|jejak tumpukan)\b/gi,
];

// TAP failure indicators that always carry failure semantics.
// Leading whitespace is honored because node --test nests subtests with indentation.
const TAP_NOT_OK_RE = /^[\t ]*not\s+ok\b/i;
const TAP_BAIL_OUT_RE = /^[\t ]*Bail\s+out!/i;
const TAP_FAIL_N_RE = /^[\t ]*#\s*fail\s+(\d+)\s*$/i;

// Mocha / Jest failure markers.
const MOCHA_FAIL_N_RE = /^(0|[1-9]\d*)\s+failing\s*$/i;
const JEST_FAIL_MARK_RE = /✕/;

/** Strip ANSI SGR + BOM only for anchored matching; never mutate the signal. */
function stripAnsiAndBom(line: string): string {
  let out = line;
  if (out.charCodeAt(0) === 0xFEFF) out = out.slice(1);
  // eslint-disable-next-line no-control-regex
  return out.replace(/\x1b\[[0-9;]*m/g, '');
}

function matchTappable(line: string, re: RegExp): boolean {
  if (re.test(line)) return true;
  const stripped = stripAnsiAndBom(line);
  return stripped !== line && re.test(stripped);
}

// Signal AUTHORITY vocabulary. Mid-stream test-runner failure markers
// (English + Indonesian) that head/tail distillation is known to drop.
export const REQUIRED_SIGNAL_PATTERNS: ReadonlyArray<RegExp> = [
  ...ERROR_PATTERNS,
  ...FAIL_PATTERNS,
  ...RESOURCE_PATTERNS,
  ...WARNING_PATTERNS,
  ...INDONESIAN_ERROR_PATTERNS,
];

function anyPatternMatches(patterns: ReadonlyArray<RegExp>, line: string): boolean {
  return patterns.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(line);
  });
}

/**
 * TAP summary success lines are NOT required signals (avoids false positives).
 * `# fail N` is excluded only when N = 0; `not ok` and `Bail out!` are always required.
 */
export function isExcludedSuccessLine(line: string): boolean {
  const trimmed = stripAnsiAndBom(line).trim();
  const failMatch = TAP_FAIL_N_RE.exec(trimmed);
  if (failMatch) return Number.parseInt(failMatch[1], 10) === 0;
  const mochaMatch = MOCHA_FAIL_N_RE.exec(trimmed);
  if (mochaMatch) return Number.parseInt(mochaMatch[1], 10) === 0;
  return /^(?:0\s+failed|no\s+failures?)\s*$/i.test(trimmed);
}

export function isRequiredSignalLine(line: string): boolean {
  if (isExcludedSuccessLine(line)) return false;
  if (matchTappable(line, TAP_NOT_OK_RE) || matchTappable(line, TAP_BAIL_OUT_RE)) return true;
  const stripped = stripAnsiAndBom(line);
  const mochaMatch = MOCHA_FAIL_N_RE.exec(stripped.trim());
  if (mochaMatch && Number.parseInt(mochaMatch[1], 10) > 0) return true;
  if (JEST_FAIL_MARK_RE.test(line)) return true;
  return anyPatternMatches(REQUIRED_SIGNAL_PATTERNS, line);
}

export function isWarningLine(line: string): boolean {
  if (isExcludedSuccessLine(line)) return false;
  if (matchTappable(line, TAP_NOT_OK_RE) || matchTappable(line, TAP_BAIL_OUT_RE)) return false;
  if (JEST_FAIL_MARK_RE.test(line)) return false;
  const stripped = stripAnsiAndBom(line);
  const mochaMatch = MOCHA_FAIL_N_RE.exec(stripped.trim());
  if (mochaMatch) return false;
  if (!anyPatternMatches(WARNING_PATTERNS, line)) return false;
  return !anyPatternMatches(
    [...ERROR_PATTERNS, ...FAIL_PATTERNS, ...RESOURCE_PATTERNS, ...INDONESIAN_ERROR_PATTERNS],
    line,
  );
}

export function extractPreservedSignals(
  rawLines: string[],
  options: ExtractPreservedSignalsOptions = {},
): ExtractPreservedSignalsResult {
  const headLines = Math.max(0, Math.trunc(options.headLines ?? 0));
  const tailLines = Math.max(0, Math.trunc(options.tailLines ?? 0));
  const maxLines = Math.max(0, Math.trunc(options.maxLines ?? DEFAULT_MAX_PRESERVED_SIGNALS));
  const firstMid = headLines + 1;
  const lastMid = Math.max(0, rawLines.length - tailLines);

  const requiredIndices = new Set<number>();
  for (let index = headLines; index < lastMid; index += 1) {
    if (isRequiredSignalLine(rawLines[index])) requiredIndices.add(index);
  }

  const contextIndices = new Set<number>();
  for (const signalIndex of requiredIndices) {
    const from = Math.max(headLines, signalIndex - CONTEXT_WINDOW);
    const to = Math.min(lastMid - 1, signalIndex + CONTEXT_WINDOW);
    for (let index = from; index <= to; index += 1) {
      if (!requiredIndices.has(index) && !isExcludedSuccessLine(rawLines[index])) {
        contextIndices.add(index);
      }
    }
  }

  const lines: PreservedSignal[] = [];
  let truncated = false;

  // Required signals first — the bound must never starve them in favor of context.
  for (let index = headLines; index < lastMid; index += 1) {
    if (!requiredIndices.has(index)) continue;
    if (lines.length >= maxLines) {
      truncated = true;
      break;
    }
    lines.push({ lineNo: index + 1, line: rawLines[index], required: true });
  }

  // Context lines fill whatever room remains.
  if (!truncated) {
    for (let index = headLines; index < lastMid; index += 1) {
      if (!contextIndices.has(index)) continue;
      if (lines.length >= maxLines) {
        truncated = true;
        break;
      }
      lines.push({ lineNo: index + 1, line: rawLines[index], required: false });
    }
  }

  return { lines, truncated };
}

export function composeSandwich(input: {
  head: string;
  tail: string;
  raw: string;
  options?: ExtractPreservedSignalsOptions;
}): ComposeSandwichResult {
  const rawLines = input.raw.split('\n');
  const n = rawLines.length;
  const maxLines = Math.max(0, Math.trunc(input.options?.maxLines ?? DEFAULT_MAX_PRESERVED_SIGNALS));

  // Align head/tail with raw by INDEX, not text, so repeated identical lines
  // stay distinct and overlapping head/tail ranges are never double-counted.
  const headOpt = input.options?.headLines;
  const tailOpt = input.options?.tailLines;
  let headSection: string[];
  let headLen: number;
  if (headOpt !== undefined && headOpt > 0) {
    headLen = Math.min(n, Math.trunc(headOpt));
    headSection = rawLines.slice(0, headLen);
  } else if (input.head === '') {
    headLen = 0;
    headSection = [];
  } else {
    const parsed = input.head.split('\n');
    headSection = parsed;
    headLen = parsed.length > 0 && rawLines.slice(0, parsed.length).join('\n') === input.head
      ? parsed.length
      : 0;
  }

  let tailSection: string[];
  let tailLen: number;
  if (tailOpt !== undefined && tailOpt > 0) {
    tailLen = Math.min(n, Math.trunc(tailOpt));
    tailSection = rawLines.slice(n - tailLen);
  } else if (input.tail === '') {
    tailLen = 0;
    tailSection = [];
  } else {
    const parsed = input.tail.split('\n');
    tailSection = parsed;
    tailLen = parsed.length > 0 && rawLines.slice(n - parsed.length).join('\n') === input.tail
      ? parsed.length
      : 0;
  }

  // Unique kept indices: head prefix ∪ tail suffix (overlap counted once).
  const keptIndices = new Set<number>();
  for (let index = 0; index < headLen; index += 1) keptIndices.add(index);
  for (let index = n - tailLen; index < n; index += 1) keptIndices.add(index);

  const middleStart = headLen;
  const middleEnd = Math.max(headLen, n - tailLen); // overlap → empty middle
  const middleIndices: number[] = [];
  for (let index = middleStart; index < middleEnd; index += 1) {
    if (!keptIndices.has(index)) middleIndices.push(index);
  }

  // Count required signals in the middle range only.
  const middleCounts = new Map<string, number>();
  for (const index of middleIndices) {
    const line = rawLines[index];
    if (!isRequiredSignalLine(line)) continue;
    middleCounts.set(line, (middleCounts.get(line) ?? 0) + 1);
  }

  const seen = new Set<string>();
  const requiredEmissions: Array<{ line: string; count: number; warning: boolean }> = [];
  for (const index of middleIndices) {
    const line = rawLines[index];
    if (!isRequiredSignalLine(line) || seen.has(line)) continue;
    seen.add(line);
    const count = middleCounts.get(line) ?? 0;
    if (count > 0) {
      requiredEmissions.push({ line, count, warning: isWarningLine(line) });
    }
  }

  // Compute rawDigest BEFORE building parts so group markers bind to it.
  const rawDigest = sha256Hex(input.raw);

  const parts: string[] = [];
  let preservedCount = 0;
  let truncated = false;
  let emitted = 0;
  const warningGroupCredits = new Map<string, number>();

  for (const entry of requiredEmissions) {
    if (entry.warning) {
      if (emitted >= maxLines) {
        truncated = true;
        break;
      }
      emitted += 1;
      preservedCount += entry.count;
      if (entry.count > 1) {
        const marker = deriveBoundMarker(entry.line, entry.count, rawDigest);
        parts.push(marker);
        warningGroupCredits.set(entry.line, entry.count);
      } else {
        parts.push(entry.line);
      }
      continue;
    }
    for (let copy = 0; copy < entry.count; copy += 1) {
      if (emitted >= maxLines) {
        truncated = true;
        break;
      }
      emitted += 1;
      preservedCount += 1;
      parts.push(entry.line);
    }
    if (truncated) break;
  }

  // Context lines fill whatever room remains after required multiplicity.
  if (!truncated && middleIndices.length > 0) {
    const middleResult = extractPreservedSignals(rawLines, {
      headLines: headLen,
      tailLines: tailLen,
      maxLines,
    });
    for (const context of middleResult.lines) {
      if (context.required) continue;
      if (emitted >= maxLines) {
        truncated = true;
        break;
      }
      emitted += 1;
      parts.push(context.line);
    }
  }

  const tailEmitStart = Math.max(headLen, n - tailLen);
  const tailPart = tailLen > 0 ? rawLines.slice(tailEmitStart) : tailSection;

  const textParts: string[] = [];
  textParts.push(headSection.join('\n'));
  if (parts.length > 0) {
    textParts.push(PRESERVED_SIGNALS_DELIMITER);
    textParts.push(...parts);
  }
  textParts.push(tailPart.join('\n'));

  const text = textParts.join('\n');
  const distilledDigest = sha256Hex(text);

  const groups: WarningGroupProof[] = [];
  for (const [base, multiplicity] of warningGroupCredits) {
    if (multiplicity < 2) continue;
    const marker = deriveBoundMarker(base, multiplicity, rawDigest);
    groups.push(Object.freeze({
      version: SIGNAL_PROOF_VERSION,
      base,
      multiplicity,
      marker,
      binding: sha256Hex(canonicalGroupTuple({
        rawDigest,
        distilledDigest,
        base,
        multiplicity,
        marker,
      })),
    }));
  }

  const proof: ComposeSignalProof = Object.freeze({
    version: SIGNAL_PROOF_VERSION,
    rawDigest,
    distilledDigest,
    groups: Object.freeze(groups),
  });

  return {
    text,
    preservedCount,
    truncated,
    proof,
  };
}

export function verifyNoRequiredSignalLoss(input: {
  raw: string;
  distilled: string;
  /**
   * Ignored. Caller maps are untrusted. Never read by the verifier (rev7
   * retained as a sink so forged maps still cannot salvage under-counted
   * markers).
   */
  warningGroupCredits?: ReadonlyMap<string, number>;
  /**
   * Opaque, immutable proof produced by the trusted compose step. Group
   * multiplicity credit is accepted ONLY from this proof after the verifier
   * recomputes rawDigest, distilledDigest, and every per-group binding.
   * Without it, `base [nous xN]` lines count only as exact literal lines.
   */
  signalProof?: ComposeSignalProof;
}): VerifyNoRequiredSignalLossResult {
  const rawLines = input.raw.split('\n');
  const distilledLines = input.distilled.split('\n');

  // Complete scan of raw — deliberately NOT capped by extractor maxLines.
  const rawCounts = new Map<string, number>();
  const rawLineNos = new Map<string, number[]>();
  for (let index = 0; index < rawLines.length; index += 1) {
    const line = rawLines[index];
    if (!isRequiredSignalLine(line)) continue;
    rawCounts.set(line, (rawCounts.get(line) ?? 0) + 1);
    const nos = rawLineNos.get(line) ?? [];
    nos.push(index + 1);
    rawLineNos.set(line, nos);
  }

  // Exact raw-line matches never also parse as grouping markers (rev5 C1).
  // rev9: natural `[nous xN]` lines are NEVER parsed as grouping markers — a
  // natural marker line either matches a raw sibling exactly or is ignored.
  // Only reserved `[nous g<16hex>]` marker lines are tracked for proof credit.
  const exactCounts = new Map<string, number>();
  const markerLineCounts = new Map<string, number>();
  for (const line of distilledLines) {
    if (rawCounts.has(line)) {
      exactCounts.set(line, (exactCounts.get(line) ?? 0) + 1);
      continue;
    }
    const marker = RESERVED_GROUP_RE.exec(line);
    if (!marker) continue;
    const base = marker[1];
    if (!isWarningLine(base)) continue;
    markerLineCounts.set(line, (markerLineCounts.get(line) ?? 0) + 1);
  }

  // Recompute proof digests from the exact raw/distilled the verifier holds.
  // A proof only unlocks group credit when every recomputed value re-binds.
  const acceptedGroupNs = new Map<string, number[]>();
  const proof = input.signalProof;
  if (
    proof
    && proof.version === SIGNAL_PROOF_VERSION
    && Array.isArray(proof.groups)
  ) {
    const recomputedRawDigest = sha256Hex(input.raw);
    const recomputedDistilledDigest = sha256Hex(input.distilled);
    if (
      proof.rawDigest === recomputedRawDigest
      && proof.distilledDigest === recomputedDistilledDigest
    ) {
      for (const group of proof.groups) {
        if (!group || typeof group !== 'object') continue;
        const base = (group as Partial<WarningGroupProof>).base;
        const multiplicity = (group as Partial<WarningGroupProof>).multiplicity;
        const binding = (group as Partial<WarningGroupProof>).binding;
        const markerClaim = (group as Partial<WarningGroupProof>).marker;
        const version = (group as Partial<WarningGroupProof>).version;
        if (version !== SIGNAL_PROOF_VERSION) continue;
        if (typeof base !== 'string' || !isWarningLine(base)) continue;
        if (
          typeof multiplicity !== 'number'
          || !Number.isInteger(multiplicity)
          || multiplicity < 2
        ) continue;
        const marker = deriveBoundMarker(base, multiplicity, recomputedRawDigest);
        if (markerClaim !== marker) continue;
        if (typeof binding !== 'string') continue;
        const expectedBinding = sha256Hex(canonicalGroupTuple({
          rawDigest: recomputedRawDigest,
          distilledDigest: recomputedDistilledDigest,
          base,
          multiplicity,
          marker,
        }));
        if (binding !== expectedBinding) continue;
        // Exact marker multiplicity: exactly one non-exact marker line in the
        // distilled text for this group's exact marker string.
        if (markerLineCounts.get(marker) !== 1) continue;
        const list = acceptedGroupNs.get(base) ?? [];
        list.push(multiplicity);
        acceptedGroupNs.set(base, list);
      }
    }
  }

  const allKeys = new Set<string>();
  for (const key of rawCounts.keys()) allKeys.add(key);
  for (const key of exactCounts.keys()) allKeys.add(key);
  for (const key of acceptedGroupNs.keys()) allKeys.add(key);

  let missingCount = 0;
  let overcountCount = 0;
  let reported = 0;
  const missing: PreservedSignal[] = [];
  for (const line of allKeys) {
    const rawCount = rawCounts.get(line) ?? 0;
    const exactCount = exactCounts.get(line) ?? 0;
    const ns = acceptedGroupNs.get(line) ?? [];
    const groupCredit = ns.length > 0 ? ns[0] : 0;
    const surplusProofs = ns.slice(1).reduce((sum, n) => sum + n, 0);
    const distilledCount = exactCount + groupCredit;

    if (distilledCount < rawCount) {
      const shortfall = rawCount - distilledCount;
      missingCount += shortfall;
      const lineNos = rawLineNos.get(line) ?? [];
      const start = Math.max(0, distilledCount);
      for (let index = start; index < lineNos.length && reported < MAX_MISSING_DETAILS; index += 1) {
        missing.push({ lineNo: lineNos[index], line, required: true });
        reported += 1;
      }
      continue;
    }

    overcountCount += distilledCount - rawCount + surplusProofs;
  }

  return {
    ok: missingCount === 0 && overcountCount === 0,
    missingCount,
    overcountCount,
    missingTruncated: reported < missingCount,
    missing,
  };
}
