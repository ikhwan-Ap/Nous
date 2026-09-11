#!/usr/bin/env npx tsx
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { runSessionStartOrientationCli } from '../lib/integrations/session-start-orientation.js';
import { runSessionStartTaskContextCli } from '../lib/integrations/session-start-task-context.js';

const MAX_STDIN_BYTES = 64 * 1024; // 64 KiB

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.byteLength;
    if (bytes > MAX_STDIN_BYTES) throw new Error('stdin_too_large');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function main(
  argv: string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
  stdinReader: () => Promise<string> = readStdin,
): Promise<void> {
  let rawStdin = '';
  try {
    rawStdin = await stdinReader();
  } catch {
    // On stdin read failure, runSessionStartOrientationCli handles invalid stdin gracefully
    rawStdin = '';
  }

  const result = await runSessionStartTaskContextCli(rawStdin, argv, env)
    ?? runSessionStartOrientationCli(rawStdin, argv, env);
  if (result.stdout) {
    process.stdout.write(result.stdout);
  }
  if (result.stderr) {
    process.stderr.write(result.stderr);
  }
  process.exitCode = result.exitCode;
}

/**
 * Encoding-safe direct-entry check. `import.meta.url` percent-encodes spaces and
 * non-ASCII characters; `process.argv[1]` does not. Comparing the raw strings
 * (endsWith or ===) silently reports "not the entry point" for any checkout path
 * containing a space or non-ASCII character, so the hook CLI never runs. Convert
 * argv to a file URL and compare whole hrefs — that also rejects a mere suffix
 * match against an unrelated deeper module. Node normally resolves entrypoint
 * symlinks in import.meta.url but leaves argv untouched (e.g. /var on macOS).
 * Retry with the real argv path while preserving full URL identity, including
 * rejection of imported query/fragment variants.
 */
export function isDirectCliEntry(moduleUrl: string, argv1: string | undefined): boolean {
  if (!argv1) return false;
  try {
    return moduleUrl === pathToFileURL(argv1).href
      || moduleUrl === pathToFileURL(realpathSync(argv1)).href;
  } catch {
    return false;
  }
}

if (isDirectCliEntry(import.meta.url, process.argv[1])) {
  void main();
}
