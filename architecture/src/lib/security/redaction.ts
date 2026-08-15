// M2 + M4: redaction (secret filter) and prompt-injection sanitization.
// Applied to evidence snippets and user input before they reach the LLM/context pack,
// so SmartPOS secrets do not leak to 9router logs and injection verbs are neutralized.

const SECRET_LINE_RE = /(?:^|\b)(?:api[_-]?key|secret|password|passwd|passphrase|token|bearer|authorization|private[_-]?key|client[_-]?secret|access[_-]?key|aws[_-]?secret|db[_-]?pass|connection[_-]?string)\b/i;
const ASSIGNMENT_RE = /\b([A-Z0-9_]{3,})\s*[:=]\s*["']?[A-Za-z0-9_\-\/+.=]{12,}["']?/g;
const PEM_RE = /-----BEGIN (?:RSA |OPENSSH |EC |DSA |PGP )?PRIVATE KEY-----[\s\S]*?-----END[^-]*-----/g;
const BARE_SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\bsk-(?:ant|live|proj)-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED_API_KEY]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[REDACTED_GITHUB_TOKEN]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED_AWS_ACCESS_KEY]'],
  [/\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED_JWT]'],
  [/\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s/@:]+:[^\s/@]+@[^\s]+/gi, '[REDACTED_CREDENTIAL_URL]'],
];
const ENV_PATH_RE = /(?:^|[\/\\\s])\.env(?:\.[a-z0-9]+)?(?:[\/\\\s]|$)/i;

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
    if (/^(id|name|path|type|status|count|size|index|version)$/i.test(key)) return m;
    hits += 1;
    return `${key}=[REDACTED]`;
  });
  out = out.split('\n').map((line) => {
    if (SECRET_LINE_RE.test(line) && /[:=]/.test(line)) {
      const idx = line.search(/[:=]/);
      const head = line.slice(0, idx + 1);
      if (/[A-Za-z0-9]{6,}/.test(line.slice(idx + 1))) { hits += 1; return `${head} [REDACTED]`; }
    }
    return line;
  }).join('\n');
  return { redacted: out, hits };
}

export function looksLikeSecretPath(path: string): boolean {
  return ENV_PATH_RE.test(' ' + path + ' ') || /(secret|credential|private[_-]?key|\.pem|\.key)/i.test(path);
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
