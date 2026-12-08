// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
/**
 * Secret-safe logging and database URL redaction for the Nous desktop supervisor.
 *
 * Extracted from scripts/nous-desktop.ts (PR-M1).
 */
import { redactSecrets } from '../../architecture/src/lib/security/redaction.js';

export type RuntimeTag = 'desktop' | 'pg' | 'migrate' | 'bootstrap' | 'build' | 'server' | 'vite' | 'host';

// ── Secret-safe logging & URL redaction ─────────────────────────────────

const REDACT_PLACEHOLDER = '__NOUS_REDACTED__';
const QUERY_SECRET_KEYS = new Set(['password', 'sslpassword']);
const QUERY_SECRET_RE = /([?&](?:ssl)?password=)[^&#\s]+/gi;

export function redactDatabaseUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    let mutated = false;
    if (parsed.password) {
      parsed.password = REDACT_PLACEHOLDER;
      mutated = true;
    }
    for (const key of [...new Set(parsed.searchParams.keys())]) {
      if (QUERY_SECRET_KEYS.has(key.toLowerCase())) {
        parsed.searchParams.set(key, REDACT_PLACEHOLDER);
        mutated = true;
      }
    }
    const rendered = parsed.toString();
    return mutated ? rendered.split(REDACT_PLACEHOLDER).join('[REDACTED]') : rendered;
  } catch {
    return rawUrl
      .replace(
        /((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^/@\s:]+:)[^/@\s]+(@)/gi,
        '$1[REDACTED]$2',
      )
      .replace(QUERY_SECRET_RE, '$1[REDACTED]');
  }
}

export function extractSecretValues(
  env: Readonly<NodeJS.ProcessEnv>,
  extras: readonly string[] = [],
): string[] {
  const found = new Set<string>();
  const add = (value: string | undefined) => {
    if (!value) return;
    const trimmed = value.trim();
    if (trimmed.length >= 4) found.add(trimmed);
  };
  const addUrlPassword = (rawUrl: string | undefined) => {
    if (!rawUrl) return;
    const trimmedUrl = rawUrl.trim();
    try {
      const parsed = new URL(trimmedUrl);
      if (parsed.password) {
        add(parsed.password);
        try {
          add(decodeURIComponent(parsed.password));
        } catch {
          // Malformed percent-encoding; raw form is already added.
        }
      }
      for (const [key, value] of parsed.searchParams.entries()) {
        if (QUERY_SECRET_KEYS.has(key.toLowerCase())) {
          add(value);
        }
      }
      for (const match of parsed.search.matchAll(/[?&](?:ssl)?password=([^&#\s]+)/gi)) {
        if (match[1]) add(match[1]);
      }
    } catch {
      const match = /:\/\/[^/@\s:]+:([^/@\s]+)@/.exec(trimmedUrl);
      if (match?.[1]) add(match[1]);
      for (const qm of trimmedUrl.matchAll(/[?&](?:ssl)?password=([^&#\s]+)/gi)) {
        if (qm[1]) {
          add(qm[1]);
          try { add(decodeURIComponent(qm[1])); } catch { /* ignore */ }
        }
      }
    }
  };

  addUrlPassword(env.DATABASE_URL);
  addUrlPassword(env.NOUS_DATABASE_URL);
  addUrlPassword(env.NOUS_WORKER_DATABASE_URL);
  addUrlPassword(env.NOUS_HOOK_DATABASE_URL);
  add(env.NOUS_V2_API_TOKEN);
  add(env.N8N_API_KEY);
  for (const extra of extras) add(extra);

  return [...found].sort((a, b) => b.length - a.length);
}

export function sanitizeLogLine(line: string, knownSecrets: readonly string[] = []): string {
  let out = line;
  for (const secret of knownSecrets) {
    if (secret && out.includes(secret)) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  out = out
    .replace(
      /((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^/@\s:]+:)[^/@\s]+(@)/gi,
      '$1[REDACTED]$2',
    )
    .replace(QUERY_SECRET_RE, '$1[REDACTED]');
  return redactSecrets(out).redacted;
}

export type DesktopLogger = {
  info: (tag: RuntimeTag, message: string) => void;
  error: (tag: RuntimeTag, message: string) => void;
  pipeStream: (tag: RuntimeTag, stream: NodeJS.ReadableStream | null | undefined, isError?: boolean) => void;
  addSecret: (secret: string) => void;
};

export function createDesktopLogger(opts: {
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
  secrets?: readonly string[];
} = {}): DesktopLogger {
  const writeOut = opts.writeOut ?? ((text: string) => { process.stdout.write(text); });
  const writeErr = opts.writeErr ?? ((text: string) => { process.stderr.write(text); });
  const secretSet = new Set<string>((opts.secrets ?? []).filter((s) => s.length >= 4));
  let sortedSecrets = [...secretSet].sort((a, b) => b.length - a.length);

  const emit = (target: (text: string) => void, tag: RuntimeTag, message: string) => {
    const lines = message.split(/\r?\n/);
    for (const raw of lines) {
      if (raw.length === 0 && lines.length > 1) continue;
      target(`[${tag}] ${sanitizeLogLine(raw, sortedSecrets)}\n`);
    }
  };

  return {
    addSecret(secret: string) {
      const trimmed = secret.trim();
      if (trimmed.length < 4 || secretSet.has(trimmed)) return;
      secretSet.add(trimmed);
      sortedSecrets = [...secretSet].sort((a, b) => b.length - a.length);
    },
    info(tag, message) {
      emit(writeOut, tag, message);
    },
    error(tag, message) {
      emit(writeErr, tag, message);
    },
    pipeStream(tag, stream, isError = false) {
      if (!stream) return;
      const writer = isError ? writeErr : writeOut;
      let remainder = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        remainder += chunk;
        const parts = remainder.split('\n');
        remainder = parts.pop() ?? '';
        for (const part of parts) {
          const line = part.replace(/\r$/, '');
          if (line.length > 0) emit(writer, tag, line);
        }
      });
      stream.on('end', () => {
        const line = remainder.replace(/\r$/, '');
        remainder = '';
        if (line.length > 0) emit(writer, tag, line);
      });
    },
  };
}
