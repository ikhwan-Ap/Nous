#!/usr/bin/env npx tsx
import { runSessionStartOrientationCli } from '../lib/integrations/session-start-orientation.js';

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

  const result = runSessionStartOrientationCli(rawStdin, argv, env);
  if (result.stdout) {
    process.stdout.write(result.stdout);
  }
  if (result.stderr) {
    process.stderr.write(result.stderr);
  }
  process.exitCode = result.exitCode;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  void main();
}
