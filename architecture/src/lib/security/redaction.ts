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
const PEM_RE = /-----BEGIN (?:RSA |OPENSSH |EC |DSA |PGP )?PRIVATE KEY-----[\s\S]*?-----END[^-]*-----/g;
const BARE_SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\bsk-(?:ant|live|proj)-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED_API_KEY]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[REDACTED_GITHUB_TOKEN]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED_AWS_ACCESS_KEY]'],
  [/\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED_JWT]'],
  [/\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s/@:]+:[^\s/@]+@[^\s]+/gi, '[REDACTED_CREDENTIAL_URL]'],
  [/https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+/g, '[REDACTED_SLACK_WEBHOOK]'],
];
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
