/**
 * Token estimation + context trim helpers.
 * Prefers js-tiktoken BPE (cl100k_base); falls back to chars/4 heuristic if init/encode fails.
 */

import { getEncoding, type Tiktoken } from 'js-tiktoken';

export type TokenBackend = 'bpe' | 'heuristic';

export type ContextTrimResult = {
  text: string;
  truncated: boolean;
  originalChars: number;
  keptChars: number;
  originalTokens: number;
  keptTokens: number;
  tokenBackend: TokenBackend;
  droppedSections?: string[];
  reasons?: string[];
};

const ENCODE_CHUNK_CHARS = 40_000;

let encoder: Tiktoken | null = null;
let backend: TokenBackend = 'heuristic';

try {
  encoder = getEncoding('cl100k_base');
  backend = 'bpe';
} catch {
  // TODO: if js-tiktoken install/runtime fails in an environment, heuristic remains the fallback.
  encoder = null;
  backend = 'heuristic';
}

function heuristicCount(text: string): number {
  const raw = String(text || '');
  if (!raw) return 0;
  return Math.ceil(raw.length / 4);
}

/**
 * js-tiktoken encode is pathologically slow on long low-entropy runs (e.g. 'n'.repeat(10k) ~20s).
 * Prefer heuristic for those inputs; still use BPE for normal code/prose.
 */
function prefersHeuristicFastPath(raw: string): boolean {
  if (raw.length < 2048) return false;
  const sample = raw.slice(0, Math.min(raw.length, 2048));
  const seen = new Set<string>();
  for (const ch of sample) {
    seen.add(ch);
    if (seen.size > 24) return false;
  }
  return seen.size <= 16;
}

export function getTokenBackend(): TokenBackend {
  return backend;
}

/** @internal test helper */
export function __resetTokenizerForTests(opts?: { forceHeuristic?: boolean }): void {
  if (opts?.forceHeuristic) {
    encoder = null;
    backend = 'heuristic';
    return;
  }
  try {
    encoder = getEncoding('cl100k_base');
    backend = 'bpe';
  } catch {
    encoder = null;
    backend = 'heuristic';
  }
}

function encodeLength(raw: string, enc: Tiktoken): number {
  if (raw.length <= ENCODE_CHUNK_CHARS) return enc.encode(raw).length;
  let total = 0;
  for (let i = 0; i < raw.length; i += ENCODE_CHUNK_CHARS) {
    total += enc.encode(raw.slice(i, i + ENCODE_CHUNK_CHARS)).length;
  }
  return total;
}

export function countTokens(text: string): number {
  const raw = String(text || '');
  if (!raw) return 0;
  if (prefersHeuristicFastPath(raw)) return heuristicCount(raw);
  if (encoder && backend === 'bpe') {
    try {
      return encodeLength(raw, encoder);
    } catch {
      /* fall through */
    }
  }
  return heuristicCount(raw);
}

export function trimContextByTokensDetailed(text: string, maxTokens: number): ContextTrimResult {
  const raw = String(text || '');
  const originalTokens = countTokens(raw);
  const tokenBackend = getTokenBackend();

  if (!maxTokens || maxTokens <= 0) {
    return {
      text: '',
      truncated: raw.length > 0,
      originalChars: raw.length,
      keptChars: 0,
      originalTokens,
      keptTokens: 0,
      tokenBackend,
      reasons: raw.length > 0 ? ['maxTokens<=0 dropped all context'] : [],
    };
  }

  if (originalTokens <= maxTokens) {
    return {
      text: raw,
      truncated: false,
      originalChars: raw.length,
      keptChars: raw.length,
      originalTokens,
      keptTokens: originalTokens,
      tokenBackend,
    };
  }

  if (encoder && backend === 'bpe' && !prefersHeuristicFastPath(raw)) {
    try {
      const marker = '\n...[trimmed]';
      const all = encoder.encode(raw);
      const markerToks = encoder.encode(marker);
      const keep = Math.max(0, maxTokens - markerToks.length);
      const textOut = encoder.decode(all.slice(0, keep)) + marker;
      return {
        text: textOut,
        truncated: true,
        originalChars: raw.length,
        keptChars: textOut.length,
        originalTokens: all.length,
        keptTokens: countTokens(textOut),
        tokenBackend: 'bpe',
        reasons: ['token budget trim (head keep + [trimmed] marker)'],
      };
    } catch {
      /* heuristic below */
    }
  }

  const maxChars = Math.max(0, Math.floor(maxTokens * 4));
  const textOut = raw.slice(0, maxChars) + '\n...[trimmed]';
  return {
    text: textOut,
    truncated: true,
    originalChars: raw.length,
    keptChars: textOut.length,
    originalTokens,
    keptTokens: heuristicCount(textOut),
    tokenBackend: 'heuristic',
    reasons: ['heuristic char budget trim (js-tiktoken unavailable or encode failed)'],
  };
}

export function trimContextByTokens(text: string, maxTokens: number): string {
  return trimContextByTokensDetailed(text, maxTokens).text;
}

function sectionTitle(section: string): string {
  const m = section.match(/^##\s*([^\n]+)/);
  return m ? m[1].trim() : section.slice(0, 40).replace(/\s+/g, ' ');
}

export function prioritizedTrimDetailed(text: string, maxTokens: number, question?: string): ContextTrimResult {
  const raw = String(text || '');
  const originalTokens = countTokens(raw);
  const tokenBackend = getTokenBackend();

  if (!maxTokens || maxTokens <= 0) {
    return trimContextByTokensDetailed(raw, maxTokens);
  }
  if (originalTokens <= maxTokens) {
    return {
      text: raw,
      truncated: false,
      originalChars: raw.length,
      keptChars: raw.length,
      originalTokens,
      keptTokens: originalTokens,
      tokenBackend,
    };
  }

  const q = String(question || '').trim();
  const sections = raw.split(/\n(?=##\s+)/g).filter((section) => section.trim());
  if (!sections.length) return trimContextByTokensDetailed(raw, maxTokens);

  const score = (section: string): number => {
    const lower = section.toLowerCase();
    if (q && lower.includes(q.toLowerCase().slice(0, 120))) return 0;
    if (/^##\s*(authority|override|case packet|task|question|pertanyaan|original task)/i.test(section)) return 1;
    if (/^##\s*(repo(?:sitory)?\s*map|scanned files evidence|evidence|target|file|files)/i.test(section)) return 2;
    if (/^##\s*(memory recall|role outputs|worker role outputs|read-only worker evidence)/i.test(section)) return 3;
    return 4;
  };

  const ordered = sections
    .map((section, index) => ({ section, index, score: score(section) }))
    .sort((a, b) => a.score - b.score || a.index - b.index);

  const kept: Array<{ section: string; index: number }> = [];
  const droppedSections: string[] = [];
  let usedTokens = 0;
  let truncated = false;

  for (let i = 0; i < ordered.length; i++) {
    const item = ordered[i];
    const chunk = item.section.trim();
    if (!chunk) continue;
    const chunkTokens = countTokens(chunk);
    if (usedTokens + chunkTokens + 2 <= maxTokens) {
      kept.push({ section: chunk, index: item.index });
      usedTokens += chunkTokens + 2;
      continue;
    }
    const remaining = maxTokens - usedTokens - 8;
    if (remaining > 80) {
      const partial = trimContextByTokensDetailed(chunk, remaining);
      kept.push({ section: partial.text, index: item.index });
      usedTokens += partial.keptTokens;
      droppedSections.push(`${sectionTitle(chunk)} (partial)`);
    } else {
      droppedSections.push(sectionTitle(chunk));
    }
    truncated = true;
    for (let j = i + 1; j < ordered.length; j++) {
      droppedSections.push(sectionTitle(ordered[j].section));
    }
    break;
  }

  if (kept.length < ordered.length) truncated = true;

  const textOut = kept.sort((a, b) => a.index - b.index).map((item) => item.section).join('\n\n');
  const reasons: string[] = [];
  if (truncated) {
    reasons.push('priority-aware section trim under token budget');
    if (droppedSections.length) reasons.push(`dropped/partial: ${[...new Set(droppedSections)].join(', ')}`);
  }

  return {
    text: textOut,
    truncated: truncated || textOut.length < raw.length,
    originalChars: raw.length,
    keptChars: textOut.length,
    originalTokens,
    keptTokens: countTokens(textOut),
    tokenBackend,
    droppedSections: droppedSections.length ? [...new Set(droppedSections)] : undefined,
    reasons: reasons.length ? reasons : undefined,
  };
}

export function prioritizedTrim(text: string, maxTokens: number, question?: string): string {
  return prioritizedTrimDetailed(text, maxTokens, question).text;
}
