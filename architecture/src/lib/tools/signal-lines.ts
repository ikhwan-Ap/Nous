// Pure required-signal classifier for bounded command-result projection.
// Deterministic, model-free, and zero I/O.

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
