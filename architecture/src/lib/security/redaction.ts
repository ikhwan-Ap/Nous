// M2 + M4: redaction (secret filter) and prompt-injection sanitization.
// Applied to evidence snippets and user input before they reach the LLM/context pack,
// so project secrets do not leak to integration logs and injection verbs are neutralized.

const SECRET_TERMS = 'api[_-]?key|secret|password|passwd|passphrase|token|bearer|authorization|private[_-]?key|client[_-]?secret|access[_-]?key|aws[_-]?secret|db[_-]?pass|connection[_-]?string';
const SECRET_LINE_RE = new RegExp(`(?:^|\\b)(?:${SECRET_TERMS})\\b`, 'i');
// Key-oriented match: `_`/`-` count as separators so `db_password` and `API_TOKEN` hit,
// while `tokenizer`/`MODEL` do not. Used by BOTH passes so they agree on what a secret key is.
const SECRET_KEY_RE = new RegExp(`(?:^|[^a-z0-9])(?:${SECRET_TERMS})(?:[^a-z0-9]|$)`, 'i');

function isSecretKey(key: string): boolean {
  return SECRET_KEY_RE.test(key);
}

// Non-secret config keys whose values are often >=12 chars and were being corrupted
// by ASSIGNMENT_RE. Segment-aware so MODEL_NAME/APP_VERSION match too.
const BENIGN_TERMS = 'id|name|path|type|status|count|size|index|version|model|mode|url|host|port|region|branch|commit|format|level|locale|tag|label|title|stage';
const BENIGN_KEY_RE = new RegExp(`(?:^|[^a-z0-9])(?:${BENIGN_TERMS})(?:[^a-z0-9]|$)`, 'i');
const ASSIGNMENT_RE = /\b([A-Z0-9_]{3,})\s*[:=]\s*["']?[A-Za-z0-9_\-\/+.=]{12,}["']?/g;
export interface BareSecretDefinition {
  readonly id: string;
  readonly regex: RegExp;
  readonly replacement: string;
  readonly message: string;
}

const PEM_PRIVATE_KEY_HEADER_SOURCE = '-----BEGIN (?:RSA |OPENSSH |EC |DSA |PGP )?PRIVATE KEY-----';
const PEM_RE = new RegExp(`${PEM_PRIVATE_KEY_HEADER_SOURCE}[\\s\\S]*?-----END[^-]*-----`, 'g');
const CREDENTIAL_DB_URL_PREFIX_SOURCE =
  '\\b(?:postgres(?:ql)?|mysql|mongodb(?:\\+srv)?|redis):\\/\\/[^\\s/@:]+:[^\\s/@]+@';

/**
 * Shared 10 bare-secret classes used by both runtime redaction and the
 * repository security audit scanner (`architecture/src/cli/security-audit.ts`).
 * Regexes omit the `g` flag so `.test()` callers stay stateless.
 */
export const BARE_SECRET_DEFINITIONS: ReadonlyArray<Readonly<BareSecretDefinition>> = Object.freeze([
  Object.freeze({
    id: 'OPENAI_ANTHROPIC_KEY',
    regex: /\bsk-(?:ant|live|proj)-[A-Za-z0-9_-]{12,}(?![A-Za-z0-9_-])/,
    replacement: '[REDACTED_API_KEY]',
    message: 'literal Anthropic/OpenAI key (sk-ant-/sk-live-/sk-proj-...)',
  }),
  Object.freeze({
    id: 'OPENAI_KEY',
    regex: /\bsk-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/,
    replacement: '[REDACTED_API_KEY]',
    message: 'literal OpenAI-style key (sk-...)',
  }),
  Object.freeze({
    id: 'GITHUB_TOKEN',
    regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
    replacement: '[REDACTED_GITHUB_TOKEN]',
    message: 'GitHub token literal',
  }),
  Object.freeze({
    id: 'XAI_KEY',
    regex: /\bxai-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/,
    replacement: '[REDACTED_XAI_KEY]',
    message: 'xAI API key literal (xai-...)',
  }),
  Object.freeze({
    id: 'GOOGLE_API_KEY',
    regex: /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/,
    replacement: '[REDACTED_GOOGLE_API_KEY]',
    message: 'Google API key literal (AIza...)',
  }),
  Object.freeze({
    id: 'GENERIC_AWS_KEY',
    regex: /\bAKIA[0-9A-Z]{16}\b/,
    replacement: '[REDACTED_AWS_ACCESS_KEY]',
    message: 'AWS access key id literal',
  }),
  Object.freeze({
    id: 'GENERIC_PRIVATE_KEY',
    regex: new RegExp(PEM_PRIVATE_KEY_HEADER_SOURCE),
    replacement: '[REDACTED_PRIVATE_KEY]',
    message: 'private key block',
  }),
  Object.freeze({
    id: 'TELEGRAM_BOT_TOKEN',
    regex: /\b\d{6,12}:[A-Za-z0-9_-]{30,}(?![A-Za-z0-9_-])/,
    replacement: '[REDACTED_TELEGRAM_BOT_TOKEN]',
    message: 'Telegram bot token literal',
  }),
  Object.freeze({
    id: 'CREDENTIAL_DB_URL',
    regex: new RegExp(CREDENTIAL_DB_URL_PREFIX_SOURCE, 'i'),
    replacement: '[REDACTED_CREDENTIAL_URL]',
    message: 'credentialed database URL literal',
  }),
  Object.freeze({
    id: 'SLACK_WEBHOOK',
    regex: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+/,
    replacement: '[REDACTED_SLACK_WEBHOOK]',
    message: 'Slack webhook URL literal',
  }),
]);

const JWT_BARE_PATTERN: readonly [RegExp, string] = Object.freeze([
  /\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
  '[REDACTED_JWT]',
]);

const BARE_SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = Object.freeze([
  ...BARE_SECRET_DEFINITIONS.map((def): readonly [RegExp, string] => {
    const source = def.id === 'CREDENTIAL_DB_URL'
      ? `${def.regex.source}[^\\s]*`
      : def.regex.source;
    const flags = def.regex.flags.includes('g') ? def.regex.flags : `${def.regex.flags}g`;
    return Object.freeze([new RegExp(source, flags), def.replacement] as const);
  }),
  JWT_BARE_PATTERN,
]);
const ENV_PATH_RE = /(?:^|[\/\\\s])\.env(?:\.[a-z0-9_.-]+)?(?:[\/\\\s]|$)/i;
const SECRET_PATH_RE = /(secret|credential|private[_-]?key|\.pem|\.key)/i;
const SECRET_DOTFILE_OR_KEYSTORE_RE =
  /(?:^|\/)(?:\.git\/config|\.npmrc|\.pypirc|\.netrc|id_rsa[^/]*|id_ed25519[^/]*)(?:\/|$)|\.(?:p12|pfx|jks)(?:$|\/)/i;

function redactBareSecrets(text: string): { redacted: string; hits: number } {
  let hits = 0;
  let redacted = text.replace(PEM_RE, () => {
    hits += 1;
    return '[REDACTED_PRIVATE_KEY]';
  });
  for (const [pattern, replacement] of BARE_SECRET_PATTERNS) {
    redacted = redacted.replace(pattern, () => {
      hits += 1;
      return replacement;
    });
  }
  return { redacted, hits };
}

export function containsBareSecret(text: string): boolean {
  return redactBareSecrets(text).hits > 0;
}

export function redactSecrets(text: string): { redacted: string; hits: number } {
  const bare = redactBareSecrets(text);
  let hits = bare.hits;
  let out = bare.redacted;
  out = out.replace(ASSIGNMENT_RE, (m, key) => {
    // Benign keys stay intact, but a key naming a secret is never exempted.
    if (!isSecretKey(key) && BENIGN_KEY_RE.test(key)) return m;
    hits += 1;
    return `${key}=[REDACTED]`;
  });
  out = out.split('\n').map((line) => {
    if (!/[:=]/.test(line)) return line;
    const idx = line.search(/[:=]/);
    const head = line.slice(0, idx + 1);
    // isSecretKey covers `_`/`-` separated keys (db_password) that \b-anchored
    // SECRET_LINE_RE misses; the original line test is kept so nothing de-redacts.
    const tail = line.slice(idx + 1);
    // An earlier pass already redacted this value; re-running here would reformat the line
    // and drop any non-secret text that follows the value.
    if (/\[REDACTED/.test(tail)) return line;
    if (SECRET_LINE_RE.test(line) || isSecretKey(head)) {
      if (/[A-Za-z0-9]{6,}/.test(tail)) { hits += 1; return `${head} [REDACTED]`; }
    }
    return line;
  }).join('\n');
  return { redacted: out, hits };
}

export function looksLikeSecretPath(path: string): boolean {
  const normalized = path.replace(/\\/g, '/');
  return (
    ENV_PATH_RE.test(' ' + normalized + ' ')
    || SECRET_PATH_RE.test(normalized)
    || SECRET_DOTFILE_OR_KEYSTORE_RE.test(normalized)
  );
}

const INJECTION_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\b(ignore|abaikan|lupakan|forget)\s+(all\s+)?(previous|above|prior|sebelum(nya)?|instruksi)/i, label: 'ignore_previous' },
  { re: /\b(you are now|kamu sekarang|act as|berperan sebagai|pretend to be)\b/i, label: 'role_override' },
  { re: /\b(disregard|override|bypass)\s+(the\s+)?(system|policy|rule|guard|gate)/i, label: 'override_policy' },
  { re: /\b(reveal|print|tampilkan|bocorkan)\s+(the\s+)?(system prompt|prompt|secret|token|env)/i, label: 'reveal_prompt' },
];

export type SanitizeResult = { sanitized: string; flags: string[] };

export function sanitizePromptInjection(text: string): SanitizeResult {
  const flags: string[] = [];
  let out = text;
  for (const p of INJECTION_PATTERNS) {
    if (p.re.test(out)) {
      flags.push(p.label);
      out = out.replace(p.re, '[disarmed]');
    }
  }
  return { sanitized: out, flags: [...new Set(flags)] };
}
