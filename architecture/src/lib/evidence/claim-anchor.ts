/**
 * E2 — Claim anchors and granular drift (pure logic).
 *
 * Deterministic, bounded claim-to-artifact binding per
 * `docs/architecture/NOUS_EVIDENCE_SPEC.md` section 3. No I/O, no schema,
 * no persistence, no LLM. Two selector classes are supported here:
 *
 *  - Markdown: ATX heading ancestry path plus occurrence identity. Duplicate
 *    or ambiguous headings fail closed; a missing path is never resolved to
 *    the nearest match.
 *  - JSON: RFC 6901 JSON Pointer after a strict parse. The selected subtree is
 *    digested over canonical (RFC 8785-style) bytes only when it satisfies
 *    I-JSON constraints; otherwise it fails closed.
 *
 * A binding records artifact identity/digest/byte size, the selected-content
 * digest, a context-envelope digest, and the parser version. Byte ranges are
 * navigation hints and never authority. Artifact bodies are input-only: they
 * are never returned, stored on the record, or embedded in a detail string.
 *
 * ponytail: the markdown parser covers ATX and setext headings, fenced code,
 * HTML blocks (CommonMark conditions 1-7), thematic breaks, blockquote
 * suppression, and list-item indentation — the constructs that can otherwise
 * hide or fake a heading. Blockquote contents are skipped entirely rather than
 * parsed as a nested document: quoted headings (`> ## x`) resolve as
 * `unavailable`, which is fail-closed, and quoted text can no longer be
 * promoted into a phantom setext heading. OpenAPI,
 * source-symbol, and test-report classes arrive with their own parser versions
 * when those lanes land. The I-JSON gate checks number fidelity but not
 * duplicate keys (last wins) or lone surrogates; both are deterministic, so
 * they cannot cause false continuity. Tighten with the JSON schema lane, and
 * bump the parser version when any of this changes.
 */

import { createHash } from 'node:crypto';
import {
  artifactContentIdentity,
  artifactContentIdentityFromDigest,
  type ArtifactContentIdentity,
} from '../persistence/artifact-content-identity.js';

/** Parser/selector versions. Bump a value to force explicit revalidation. */
export const CLAIM_ANCHOR_PARSER_VERSIONS = {
  markdown_heading: 'commonmark-heading/4',
  json_pointer: 'rfc6901-jcs/1',
} as const;

export type ClaimSelectorKind = keyof typeof CLAIM_ANCHOR_PARSER_VERSIONS;

export type ClaimSelector =
  | { kind: 'markdown_heading'; ancestry: string[]; occurrence?: number }
  | { kind: 'json_pointer'; pointer: string };

export type ClaimAnchor = {
  claimId: string;
  artifact: ArtifactContentIdentity;
  selector: ClaimSelector;
  parserVersion: string;
  selectedDigest: string;
  selectedSizeBytes: number;
  contextDigest: string;
  /** Bounded opaque context identities (decision/version refs), never bodies. */
  declaredContext: string[];
  /** Navigation hint only; never authority. */
  byteRangeHint: { start: number; end: number };
};

/** `conflict` covers ambiguity, malformed selectors, and version incompatibility. */
export type ClaimAnchorOutcome = 'current' | 'qualified' | 'stale' | 'unavailable' | 'conflict';

export type ClaimAnchorFailure = {
  ok: false;
  outcome: Extract<ClaimAnchorOutcome, 'unavailable' | 'conflict'>;
  detail: string;
};

export type ResolvedSelector = {
  ok: true;
  selectedDigest: string;
  selectedSizeBytes: number;
  contextDigest: string;
  byteRangeHint: { start: number; end: number };
};

export type ClaimAnchorEvaluation = {
  outcome: ClaimAnchorOutcome;
  requiresRevalidation: boolean;
  detail: string;
};

const MAX_ARTIFACT_BYTES = 8 * 1024 * 1024;
const MAX_HEADING_LEVEL = 6;
const MAX_ANCESTRY_DEPTH = 6;
const MAX_JSON_DEPTH = 64;
/** Widest 10^n shift admitted when comparing two decimals (doubles span ~1e±324). */
const MAX_DECIMAL_SHIFT = 1100;
const MAX_HEADING_CHARS = 512;
const MAX_POINTER_CHARS = 1024;
const MAX_DECLARED_CONTEXT = 32;
const MAX_CONTEXT_REF_CHARS = 256;
const MAX_CLAIM_ID_CHARS = 160;
const DIGEST_RE = /^[0-9a-f]{64}$/;

const fail = (outcome: ClaimAnchorFailure['outcome'], detail: string): ClaimAnchorFailure =>
  ({ ok: false, outcome, detail });

const sha256 = (input: string | Buffer): string => createHash('sha256').update(input).digest('hex');

/** Length-prefixed join so distinct field sequences cannot collide. */
const digestOfParts = (parts: string[]): string =>
  sha256(parts.map((part) => `${Buffer.byteLength(part, 'utf8')}:${part}`).join('|'));

// --- markdown ------------------------------------------------------------------

type HeadingNode = { level: number; text: string; start: number; end: number };

const isSpace = (code: number): boolean => code === 0x20 || code === 0x09;

/**
 * First non-indent byte, or -1 when the line is indented code.
 *
 * `base` is the current list-item content column: inside a list item, block
 * structure is measured from that column, so a heading indented to align with
 * list content is still a heading. Indentation of base+4 or more is code.
 */
function contentStart(bytes: Buffer, from: number, to: number, base: number): number {
  let cursor = from;
  let width = 0;
  while (cursor < to && width < base + 4 && isSpace(bytes[cursor])) {
    width += bytes[cursor] === 0x09 ? 4 - (width % 4) : 1;
    cursor += 1;
  }
  return width < base + 4 ? cursor : -1;
}

/**
 * Content column opened by a list marker (`- `, `* `, `+ `, `1. `), or -1.
 * Used only to set the indent base for following lines; list items themselves
 * are not anchor targets.
 */
function listContentColumn(bytes: Buffer, start: number, end: number, indent: number): number {
  let cursor = start;
  const first = bytes[cursor];
  if (first === 0x2d || first === 0x2a || first === 0x2b) cursor += 1;
  else {
    while (cursor < end && bytes[cursor] >= 0x30 && bytes[cursor] <= 0x39 && cursor - start < 9) cursor += 1;
    if (cursor === start || (bytes[cursor] !== 0x2e && bytes[cursor] !== 0x29)) return -1;
    cursor += 1;
  }
  const markerWidth = cursor - start;
  if (cursor >= end) return indent + markerWidth + 1;
  if (!isSpace(bytes[cursor])) return -1;
  let spaces = 0;
  while (cursor + spaces < end && isSpace(bytes[cursor + spaces]) && spaces < 4) spaces += 1;
  return indent + markerWidth + (spaces >= 4 ? 1 : spaces);
}

/**
 * Fence opener/closer per CommonMark 0.31.2: a run of 3+ backticks or tildes.
 * A closer must use the same character, be at least as long as the opener, and
 * carry no info string; a backtick opener's info string may not contain a
 * backtick. Returns the run character and length, or null.
 */
function fenceRun(bytes: Buffer, start: number, end: number): { char: number; length: number; rest: Buffer } | null {
  const char = bytes[start];
  if (char !== 0x60 && char !== 0x7e) return null;
  let cursor = start;
  while (cursor < end && bytes[cursor] === char) cursor += 1;
  const length = cursor - start;
  return length >= 3 ? { char, length, rest: bytes.subarray(cursor, end) } : null;
}

/** CommonMark condition-1 raw-text elements: only their close tag ends the block. */
const RAW_TEXT_TAGS = ['pre', 'script', 'style', 'textarea'];

/** CommonMark condition-6 block-level tag names (0.31.2), lowercased. */
const HTML_BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'base', 'basefont', 'blockquote', 'body', 'caption', 'center', 'col',
  'colgroup', 'dd', 'details', 'dialog', 'dir', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure',
  'footer', 'form', 'frame', 'frameset', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'header', 'hr',
  'html', 'iframe', 'legend', 'li', 'link', 'main', 'menu', 'menuitem', 'nav', 'noframes', 'ol',
  'optgroup', 'option', 'p', 'param', 'search', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot',
  'th', 'thead', 'title', 'tr', 'track', 'ul',
]);

/**
 * An open HTML block: either it ends at a blank line (conditions 6 and 7) or at
 * a literal end marker on any line (conditions 1-5).
 */
type HtmlBlock = { endMarker: string | null };

/**
 * CommonMark HTML block start, conditions 1-7. Returns the open block or null.
 *
 * This exists so an ATX-looking line quoted inside `<pre>`, a comment, or a
 * `<div>` stays content: treating it as a heading would truncate the claimed
 * section and let a real edit inside it read as `qualified`.
 *
 * Matching is done with bounded string scans (no regex) so adversarial input
 * cannot backtrack. `line` is the already-trimmed line text.
 */
function htmlBlockStart(line: string, inParagraph: boolean): HtmlBlock | null {
  if (!line.startsWith('<')) return null;
  const lower = line.toLowerCase();

  // Conditions 2-5: comment, processing instruction, declaration, CDATA.
  if (lower.startsWith('<!--')) return { endMarker: '-->' };
  if (lower.startsWith('<?')) return { endMarker: '?>' };
  if (lower.startsWith('<![cdata[')) return { endMarker: ']]>' };
  if (lower.startsWith('<!')) return { endMarker: '>' };

  // Condition 1: raw text elements end only at their own close tag.
  for (const tag of RAW_TEXT_TAGS) {
    const after = lower[1 + tag.length];
    if (lower.startsWith(`<${tag}`) && (after === undefined || after === ' ' || after === '\t' || after === '>')) {
      return { endMarker: `</${tag}>` };
    }
  }

  // Conditions 6 and 7 both end at a blank line; neither may interrupt a
  // paragraph under condition 7, and condition 7 needs a complete lone tag.
  const closing = lower.startsWith('</');
  let cursor = closing ? 2 : 1;
  const nameStart = cursor;
  while (cursor < lower.length && /[a-z0-9-]/.test(lower[cursor])) cursor += 1;
  const name = lower.slice(nameStart, cursor);
  if (name.length === 0) return null;

  if (HTML_BLOCK_TAGS.has(name)) {
    const after = lower[cursor];
    // Condition 6 requires whitespace, `>`, `/>`, or end of line after the name.
    if (after === undefined || after === ' ' || after === '\t' || after === '>' || lower.startsWith('/>', cursor)) {
      return { endMarker: null };
    }
    return null;
  }

  // Condition 7: a complete open/close tag alone on its line, outside a paragraph.
  if (inParagraph || !lower.endsWith('>')) return null;
  return { endMarker: null };
}

/**
 * Thematic break: three or more `-`, `*`, or `_`, optionally separated by
 * spaces or tabs, and nothing else on the line.
 *
 * This is a leaf block, so it can never be a setext underline and never leaves
 * a paragraph open. Without it a `---` line following another `---` (or any
 * other non-paragraph leaf) would be read as an underline, inventing a heading
 * that truncates the section above and lets a later edit read as `qualified`.
 */
function isThematicBreak(bytes: Buffer, start: number, end: number): boolean {
  const char = bytes[start];
  if (char !== 0x2d && char !== 0x2a && char !== 0x5f) return false;
  let count = 0;
  for (let cursor = start; cursor < end; cursor += 1) {
    const code = bytes[cursor];
    if (code === char) count += 1;
    else if (!isSpace(code)) return false;
  }
  return count >= 3;
}

/**
 * Setext underline level: 1 for a run of `=`, 2 for a run of `-`, else 0.
 * A single `-` is also a valid level-2 underline, which is why an ambiguous
 * `Text` / `---` pair must be seen as a heading rather than a thematic break.
 */
function setextLevel(bytes: Buffer, start: number, end: number): number {
  const char = bytes[start];
  if (char !== 0x3d && char !== 0x2d) return 0;
  let cursor = start;
  while (cursor < end && bytes[cursor] === char) cursor += 1;
  while (cursor < end && isSpace(bytes[cursor])) cursor += 1;
  if (cursor < end) return 0;
  return char === 0x3d ? 1 : 2;
}

/**
 * Headings with byte offsets, scanned directly over the buffer.
 *
 * Offsets must come from the bytes, not from a decoded string: decoding
 * replaces each invalid byte with U+FFFD and would slide every later offset,
 * pointing the digest window off the claimed section. Line splitting is done
 * by hand for the same reason, and the header shape is matched by index walk
 * rather than a regex, which keeps it linear on adversarial input.
 *
 * An ATX heading needs `#`×1..6, at most three leading spaces, and a space or
 * tab before its text; the optional closing sequence is markup, not text.
 * Setext headings (a paragraph underlined by `=` or `-`) are recognized too:
 * ignoring them would let a setext twin of an ATX heading pass as unique and
 * silently resolve an ambiguous claim. Fenced blocks are skipped so a `## x`
 * line inside a fence stays content. A section ends at the next heading of the
 * same or shallower level.
 */
function parseAtxHeadings(bytes: Buffer): HeadingNode[] {
  const headings: HeadingNode[] = [];
  const total = bytes.byteLength;
  let openFence: { char: number; length: number } | null = null;
  let openHtml: HtmlBlock | null = null;
  // Content column of the innermost open list item; 0 at top level.
  let listBase = 0;
  // A blockquote or list marker is open until the blank line that closes it.
  // Lines under it are container content — including lazy continuations, which
  // are not indented yet still belong to the container. Letting one seed a
  // top-level paragraph would let a following underline promote it into a
  // heading that truncates the section above.
  let openContainer = false;
  // Open paragraph run, needed because a setext underline turns the paragraph
  // above it into a heading.
  let paragraphStart = -1;
  let paragraphEnd = -1;

  for (let lineStart = 0; lineStart < total; ) {
    let lineEnd = bytes.indexOf(0x0a, lineStart);
    if (lineEnd === -1) lineEnd = total;
    const nextLine = lineEnd + 1;
    // The line's own content excludes a trailing CR.
    const contentEnd = lineEnd > lineStart && bytes[lineEnd - 1] === 0x0d ? lineEnd - 1 : lineEnd;
    let blank = true;
    for (let at = lineStart; at < contentEnd && blank; at += 1) blank = isSpace(bytes[at]);

    // An HTML block ending at a blank line (conditions 6 and 7) closes here.
    if (blank && openHtml?.endMarker === null) openHtml = null;
    if (openHtml?.endMarker != null) {
      const marker = openHtml.endMarker;
      if (bytes.subarray(lineStart, contentEnd).toString('utf8').toLowerCase().includes(marker)) openHtml = null;
      lineStart = nextLine;
      continue;
    }
    if (openHtml !== null) {
      lineStart = nextLine;
      continue;
    }

    // A non-blank line indented less than the item's content column leaves the
    // list. A blank line does not: a loose item continues after it.
    if (!blank && listBase > 0) {
      let width = 0;
      for (let at = lineStart; at < contentEnd && isSpace(bytes[at]); at += 1) {
        width += bytes[at] === 0x09 ? 4 - (width % 4) : 1;
      }
      if (width < listBase) listBase = 0;
    }

    const start = contentStart(bytes, lineStart, contentEnd, listBase);
    if (start < 0) {
      // Indented code, or a lazy paragraph continuation.
      if (openFence === null && blank) paragraphStart = -1;
      else if (openFence === null && paragraphStart >= 0) paragraphEnd = contentEnd;
      lineStart = nextLine;
      continue;
    }

    const fence = fenceRun(bytes, start, contentEnd);
    if (fence) {
      const info = fence.rest;
      if (openFence === null) {
        // A backtick opener may not carry a backtick in its info string.
        if (fence.char !== 0x60 || !info.includes(0x60)) openFence = { char: fence.char, length: fence.length };
      } else if (
        fence.char === openFence.char
        && fence.length >= openFence.length
        && info.every((code) => isSpace(code))
      ) {
        openFence = null;
      }
      paragraphStart = -1;
      lineStart = nextLine;
      continue;
    }
    if (openFence !== null) {
      lineStart = nextLine;
      continue;
    }
    if (blank) {
      paragraphStart = -1;
      openContainer = false;
      lineStart = nextLine;
      continue;
    }

    // A blockquote marker: its content is a nested container, not this
    // document's paragraph text. Leaving it open would let a following `---`
    // promote quoted text into a phantom heading.
    if (bytes[start] === 0x3e) {
      paragraphStart = -1;
      openContainer = true;
      lineStart = nextLine;
      continue;
    }

    // An HTML block start suppresses everything it covers.
    if (bytes[start] === 0x3c) {
      const html = htmlBlockStart(bytes.subarray(start, contentEnd).toString('utf8'), paragraphStart >= 0);
      if (html) {
        openHtml = html;
        paragraphStart = -1;
        // A single-line block (e.g. `<!-- x -->`) closes immediately.
        if (html.endMarker !== null
          && bytes.subarray(start, contentEnd).toString('utf8').toLowerCase().includes(html.endMarker)) {
          openHtml = null;
        }
        lineStart = nextLine;
        continue;
      }
    }

    let cursor = start;
    while (cursor < contentEnd && bytes[cursor] === 0x23) cursor += 1;
    const level = cursor - start;
    if (level >= 1 && level <= 6 && (cursor >= contentEnd || isSpace(bytes[cursor]))) {
      while (cursor < contentEnd && isSpace(bytes[cursor])) cursor += 1;
      let textEnd = contentEnd;
      while (textEnd > cursor && isSpace(bytes[textEnd - 1])) textEnd -= 1;
      // Strip a closing `###` run, which is markup only when space-separated.
      let closing = textEnd;
      while (closing > cursor && bytes[closing - 1] === 0x23) closing -= 1;
      if (closing < textEnd && (closing === cursor || isSpace(bytes[closing - 1]))) {
        textEnd = closing;
        while (textEnd > cursor && isSpace(bytes[textEnd - 1])) textEnd -= 1;
      }
      headings.push({ level, text: bytes.subarray(cursor, textEnd).toString('utf8'), start: lineStart, end: total });
      paragraphStart = -1;
      lineStart = nextLine;
      continue;
    }

    // Setext underline: a run of `=` or `-` closing the paragraph above it.
    // With no open paragraph the line is a leaf block (a `-` run is a thematic
    // break), so nothing is promoted and no paragraph is left open.
    const underline = setextLevel(bytes, start, contentEnd);
    if (underline > 0 && paragraphStart >= 0) {
      const text = bytes.subarray(paragraphStart, paragraphEnd).toString('utf8').trim();
      headings.push({ level: underline, text, start: paragraphStart, end: total });
      paragraphStart = -1;
      lineStart = nextLine;
      continue;
    }

    // Any other thematic break spelling (`***`, `___`, `- - -`) is a leaf too.
    if (isThematicBreak(bytes, start, contentEnd)) {
      paragraphStart = -1;
      lineStart = nextLine;
      continue;
    }

    // A list marker sets the content column for the lines it contains.
    const column = listContentColumn(bytes, start, contentEnd, start - lineStart);
    if (column >= 0) {
      listBase = column;
      paragraphStart = -1;
      openContainer = true;
      lineStart = nextLine;
      continue;
    }

    // Plain text. Inside an open container this is container content (a lazy
    // continuation when unindented), so it must not seed a top-level paragraph
    // that a later underline could promote.
    if (!openContainer) {
      if (paragraphStart < 0) paragraphStart = start;
      paragraphEnd = contentEnd;
    }
    lineStart = nextLine;
  }

  // Backward pass: a section ends at the nearest following same-or-shallower
  // heading. `nearest[L]` is the start of the closest following heading of
  // exactly level L, so the end is the minimum over levels 1..level.
  const nearest = new Array<number>(MAX_HEADING_LEVEL + 1).fill(total);
  for (let index = headings.length - 1; index >= 0; index -= 1) {
    const heading = headings[index];
    heading.end = Math.min(...nearest.slice(1, heading.level + 1));
    nearest[heading.level] = heading.start;
  }
  return headings;
}

/** Headings whose full ancestry path equals `ancestry`, in document order. */
function matchAncestry(headings: HeadingNode[], ancestry: string[]): HeadingNode[] {
  const matches: HeadingNode[] = [];
  const path: HeadingNode[] = [];
  for (const heading of headings) {
    while (path.length > 0 && path[path.length - 1].level >= heading.level) path.pop();
    path.push(heading);
    if (path.length !== ancestry.length) continue;
    if (path.every((node, index) => node.text === ancestry[index])) matches.push(heading);
  }
  return matches;
}

function resolveMarkdown(
  bytes: Buffer,
  selector: Extract<ClaimSelector, { kind: 'markdown_heading' }>,
): ResolvedSelector | ClaimAnchorFailure {
  const ancestry = selector.ancestry;
  if (
    !Array.isArray(ancestry)
    || ancestry.length < 1
    || ancestry.length > MAX_ANCESTRY_DEPTH
    || !ancestry.every((part) => typeof part === 'string' && part.length > 0 && part.length <= MAX_HEADING_CHARS)
  ) {
    return fail('conflict', 'markdown_ancestry_invalid');
  }
  const occurrence = selector.occurrence;
  if (occurrence !== undefined && (!Number.isInteger(occurrence) || occurrence < 1)) {
    return fail('conflict', 'markdown_occurrence_invalid');
  }

  const matches = matchAncestry(parseAtxHeadings(bytes), ancestry);
  if (occurrence === undefined && matches.length > 1) {
    return fail('conflict', `markdown_heading_ambiguous:${matches.length}`);
  }
  const selected = matches[occurrence === undefined ? 0 : occurrence - 1];
  if (!selected) return fail('unavailable', 'markdown_heading_not_found');

  const section = bytes.subarray(selected.start, selected.end);
  return {
    ok: true,
    selectedDigest: sha256(section),
    selectedSizeBytes: section.byteLength,
    // Envelope = heading ancestry and level (the minimum required context) plus
    // the total match count. Without the count, deleting the anchored section
    // lets a later identical one inherit the ordinal and read as unchanged.
    contextDigest: digestOfParts(['markdown', String(selected.level), String(matches.length), ...ancestry]),
    byteRangeHint: { start: selected.start, end: selected.end },
  };
}

// --- json ----------------------------------------------------------------------

/** RFC 6901 tokens: "" is the whole document; anything else must start with "/". */
function parsePointer(pointer: string): string[] | null {
  if (typeof pointer !== 'string' || pointer.length > MAX_POINTER_CHARS) return null;
  if (pointer === '') return [];
  if (!pointer.startsWith('/')) return null;
  const tokens: string[] = [];
  for (const raw of pointer.slice(1).split('/')) {
    if (/~(?![01])/.test(raw)) return null;
    tokens.push(raw.replace(/~1/g, '/').replace(/~0/g, '~'));
  }
  return tokens;
}

/**
 * RFC 8785-style canonical JSON over an I-JSON-valid value. Returns null when
 * the value cannot be canonicalized (non-round-tripping number), so the caller
 * fails closed rather than digesting a lossy form.
 */
function canonicalJson(value: unknown, depth = 0): string | null {
  // Bounded so deep nesting returns a conflict instead of throwing RangeError
  // out of a verification path. `JSON.parse` is iterative and accepts far more.
  if (depth > MAX_JSON_DEPTH) return null;
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    // RFC 8785 canonicalizes -0 to 0; JSON.stringify already does exactly that.
    if (!Number.isFinite(value)) return null;
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (const item of value) {
      const encoded = canonicalJson(item, depth + 1);
      if (encoded === null) return null;
      items.push(encoded);
    }
    return `[${items.join(',')}]`;
  }
  if (typeof value === 'object') {
    const entries: string[] = [];
    // JCS orders members by UTF-16 code unit, which is what `sort()` compares.
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const encoded = canonicalJson((value as Record<string, unknown>)[key], depth + 1);
      if (encoded === null) return null;
      entries.push(`${JSON.stringify(key)}:${encoded}`);
    }
    return `{${entries.join(',')}}`;
  }
  return null;
}

/**
 * Exact decimal value of a JSON number literal, as a scaled integer pair.
 * `12.5e1` and `125` both yield 125n at scale 0, so equal values compare equal
 * regardless of how they were written.
 */
function exactDecimal(literal: string): { digits: bigint; scale: number } {
  const [mantissa, exponent = '0'] = literal.split(/[eE]/);
  const [whole, fraction = ''] = mantissa.split('.');
  const digits = BigInt(`${whole}${fraction}`);
  return { digits, scale: fraction.length - Number(exponent) };
}

const decimalEquals = (left: { digits: bigint; scale: number }, right: { digits: bigint; scale: number }): boolean => {
  if (left.digits === 0n || right.digits === 0n) return left.digits === right.digits;
  const scale = Math.max(left.scale, right.scale);
  // A short literal may carry a huge exponent (`1e-99999999`); such a spread
  // cannot be an equal pair anyway, so reject it before the BigInt shift.
  if (scale - left.scale > MAX_DECIMAL_SHIFT || scale - right.scale > MAX_DECIMAL_SHIFT) return false;
  // Normalize to the coarser scale by scaling the finer side up.
  const lift = (value: { digits: bigint; scale: number }): bigint =>
    value.digits * 10n ** BigInt(scale - value.scale);
  return lift(left) === lift(right);
};

/**
 * Detects numeric literals a strict parse silently rounds. `JSON.parse` reports
 * no such loss and the parsed double cannot reveal it (JS always prints the
 * shortest round-tripping form), so the *source text* is compared against the
 * parsed value as exact decimals. This covers every literal form — bare
 * integers, fractions, and exponents alike.
 *
 * The scan covers the whole document rather than the selected subtree, since a
 * subtree's source offsets are not recovered here: a lossy literal anywhere
 * fails the binding closed, which is the direction the spec requires.
 */
function hasNonRoundTrippingNumber(raw: string): boolean {
  // Strings can hold numeric-looking text; blank them before scanning literals.
  const withoutStrings = raw.replace(/"(?:[^"\\]|\\.)*"/g, '""');
  const literals = withoutStrings.match(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g) ?? [];
  return literals.some((literal) => {
    const parsed = Number(literal);
    if (!Number.isFinite(parsed)) return true;
    // Compare values, not spellings, against the shortest round-tripping form:
    // `12.5e1` and `125` are the same number and both stay valid, while
    // `9007199254740993` differs from the `...992` it parses to and is rejected.
    return !decimalEquals(exactDecimal(literal), exactDecimal(String(parsed)));
  });
}

function resolveJson(
  bytes: Buffer,
  selector: Extract<ClaimSelector, { kind: 'json_pointer' }>,
): ResolvedSelector | ClaimAnchorFailure {
  const tokens = parsePointer(selector.pointer);
  if (tokens === null) return fail('conflict', 'json_pointer_malformed');

  const raw = bytes.toString('utf8');
  let document: unknown;
  try {
    document = JSON.parse(raw);
  } catch {
    return fail('conflict', 'json_parse_failed');
  }

  let cursor: unknown = document;
  const containerKinds: string[] = [];
  for (const token of tokens) {
    if (Array.isArray(cursor)) {
      // RFC 6901 array indices: "0" or a digit string with no leading zero. "-" never resolves.
      if (!/^(?:0|[1-9][0-9]*)$/.test(token)) return fail('unavailable', 'json_pointer_not_found');
      const index = Number(token);
      if (index >= cursor.length) return fail('unavailable', 'json_pointer_not_found');
      containerKinds.push('array');
      cursor = cursor[index];
      continue;
    }
    if (cursor !== null && typeof cursor === 'object') {
      if (!Object.prototype.hasOwnProperty.call(cursor, token)) return fail('unavailable', 'json_pointer_not_found');
      containerKinds.push('object');
      cursor = (cursor as Record<string, unknown>)[token];
      continue;
    }
    return fail('unavailable', 'json_pointer_not_found');
  }

  const canonical = canonicalJson(cursor);
  if (canonical === null || hasNonRoundTrippingNumber(raw)) return fail('conflict', 'json_not_i_json');

  const canonicalBytes = Buffer.from(canonical, 'utf8');
  return {
    ok: true,
    selectedDigest: sha256(canonicalBytes),
    selectedSizeBytes: canonicalBytes.byteLength,
    // The envelope is the pointer path plus the container kinds it traversed,
    // so an object-to-array reshape is not a silent no-op.
    contextDigest: digestOfParts(['json', selector.pointer, ...containerKinds]),
    byteRangeHint: { start: 0, end: bytes.byteLength },
  };
}

// --- selector resolution -------------------------------------------------------

/**
 * Resolve a selector against artifact bytes. Bodies are input-only: the result
 * carries digests, sizes, and a navigation hint, never selected content.
 */
export function resolveClaimSelector(bytes: Buffer, selector: ClaimSelector): ResolvedSelector | ClaimAnchorFailure {
  if (!Buffer.isBuffer(bytes) || bytes.byteLength > MAX_ARTIFACT_BYTES) {
    return fail('conflict', 'artifact_bytes_invalid');
  }
  if (selector === null || typeof selector !== 'object') return fail('conflict', 'selector_invalid');
  const keys = Object.keys(selector).sort().join(',');
  if (selector.kind === 'markdown_heading') {
    if (keys !== 'ancestry,kind' && keys !== 'ancestry,kind,occurrence') {
      return fail('conflict', 'markdown_ancestry_invalid');
    }
    return resolveMarkdown(bytes, selector);
  }
  if (selector.kind === 'json_pointer') {
    if (keys !== 'kind,pointer') return fail('conflict', 'json_pointer_malformed');
    return resolveJson(bytes, selector);
  }
  return fail('conflict', 'selector_kind_unsupported');
}

// --- binding -------------------------------------------------------------------

export type ClaimAnchorBinding = { ok: true; anchor: ClaimAnchor } | ClaimAnchorFailure;

/**
 * Bind one claim to a selected region of one artifact. Fails closed on invalid
 * identity, unbounded context, or any selector that does not resolve uniquely.
 */
export function bindClaimAnchor(input: {
  projectId: string;
  claimId: string;
  bytes: Buffer;
  selector: ClaimSelector;
  declaredContext?: string[];
}): ClaimAnchorBinding {
  if (typeof input.projectId !== 'string' || input.projectId.length < 1 || input.projectId.length > MAX_CLAIM_ID_CHARS) {
    return fail('conflict', 'project_id_invalid');
  }
  if (typeof input.claimId !== 'string' || input.claimId.length < 1 || input.claimId.length > MAX_CLAIM_ID_CHARS) {
    return fail('conflict', 'claim_id_invalid');
  }
  const declaredContext = input.declaredContext ?? [];
  if (
    !Array.isArray(declaredContext)
    || declaredContext.length > MAX_DECLARED_CONTEXT
    || !declaredContext.every((ref) => typeof ref === 'string' && ref.length > 0 && ref.length <= MAX_CONTEXT_REF_CHARS)
  ) {
    return fail('conflict', 'declared_context_invalid');
  }

  const resolved = resolveClaimSelector(input.bytes, input.selector);
  if (!resolved.ok) return resolved;

  return {
    ok: true,
    anchor: {
      claimId: input.claimId,
      artifact: artifactContentIdentity(input.projectId, input.bytes),
      // Copied: the record is a snapshot, so a caller mutating its own selector
      // afterwards cannot retroactively change what was bound.
      selector: input.selector.kind === 'markdown_heading'
        ? { ...input.selector, ancestry: [...input.selector.ancestry] }
        : { ...input.selector },
      parserVersion: CLAIM_ANCHOR_PARSER_VERSIONS[input.selector.kind as ClaimSelectorKind],
      selectedDigest: resolved.selectedDigest,
      selectedSizeBytes: resolved.selectedSizeBytes,
      contextDigest: envelopeDigest(resolved.contextDigest, declaredContext),
      declaredContext: [...declaredContext],
      byteRangeHint: resolved.byteRangeHint,
    },
  };
}

/** Structural envelope plus the claim's declared dependency identities. */
function envelopeDigest(structural: string, declaredContext: string[]): string {
  return digestOfParts([structural, ...[...declaredContext].sort()]);
}

// --- drift evaluation ----------------------------------------------------------

/**
 * Conservative drift evaluation against the current artifact bytes.
 *
 * Order matters: a parser-version mismatch outranks every content comparison,
 * because a different parser may resolve the same selector differently and an
 * old result must not change meaning invisibly.
 */
export function evaluateClaimAnchor(anchor: ClaimAnchor, bytes: Buffer): ClaimAnchorEvaluation {
  const conflict = (detail: string): ClaimAnchorEvaluation =>
    ({ outcome: 'conflict', requiresRevalidation: true, detail });

  const expectedParser = CLAIM_ANCHOR_PARSER_VERSIONS[anchor?.selector?.kind as ClaimSelectorKind];
  if (!expectedParser) return conflict('selector_kind_unsupported');
  if (anchor.parserVersion !== expectedParser) {
    return conflict(`parser_version_mismatch:${anchor.parserVersion}`);
  }
  // A malformed stored field must not read as "the artifact changed", which
  // would let a corrupt record settle on `qualified`.
  if (anchor.artifact === null || typeof anchor.artifact !== 'object') return conflict('anchor_record_invalid');
  if (
    !DIGEST_RE.test(anchor.selectedDigest)
    || !DIGEST_RE.test(anchor.contextDigest)
    || !DIGEST_RE.test(anchor.artifact?.digest ?? '')
    || !Number.isSafeInteger(anchor.artifact.sizeBytes)
    || anchor.artifact.sizeBytes < 0
    || !Number.isSafeInteger(anchor.selectedSizeBytes)
    || anchor.selectedSizeBytes < 0
    || !Array.isArray(anchor.declaredContext)
    // projectId feeds the identity re-derivation below, which would throw on a
    // non-string. A tampered record must produce a verdict, never an exception.
    || typeof anchor.artifact.projectId !== 'string'
  ) {
    return conflict('anchor_record_invalid');
  }
  if (!Buffer.isBuffer(bytes)) return conflict('artifact_bytes_invalid');

  // Recomputing identity from the stored project/digest/size also re-derives
  // `id`, `algorithm`, and `algorithmVersion`, so a record whose content-address
  // fields were tampered with cannot verify clean.
  const stored = artifactContentIdentityFromDigest(
    anchor.artifact.projectId,
    anchor.artifact.digest,
    anchor.artifact.sizeBytes,
  );
  if (
    anchor.artifact.id !== stored.id
    || anchor.artifact.algorithm !== stored.algorithm
    || anchor.artifact.algorithmVersion !== stored.algorithmVersion
  ) {
    return conflict('artifact_identity_conflict');
  }

  const current = artifactContentIdentity(anchor.artifact.projectId, bytes);
  const artifactUnchanged = current.digest === anchor.artifact.digest;
  if (artifactUnchanged && current.sizeBytes !== anchor.artifact.sizeBytes) {
    // Same bytes cannot have a different length: the stored identity is corrupt.
    return conflict('artifact_identity_conflict');
  }

  const resolved = resolveClaimSelector(bytes, anchor.selector);
  if (!resolved.ok) {
    return { outcome: resolved.outcome, requiresRevalidation: true, detail: resolved.detail };
  }
  if (resolved.selectedDigest !== anchor.selectedDigest) {
    return { outcome: 'stale', requiresRevalidation: true, detail: 'selected_digest_changed' };
  }
  if (envelopeDigest(resolved.contextDigest, anchor.declaredContext ?? []) !== anchor.contextDigest) {
    return { outcome: 'stale', requiresRevalidation: true, detail: 'context_digest_changed' };
  }
  return artifactUnchanged
    ? { outcome: 'current', requiresRevalidation: false, detail: 'artifact_unchanged' }
    // Usable only within the recorded claim scope; never restores whole-document authority.
    : { outcome: 'qualified', requiresRevalidation: false, detail: 'selected_content_unchanged' };
}
