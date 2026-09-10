/** Local desktop rendezvous. Credentials stay outside the checkout and child env.
 * The token authenticates the native HTTP bridge; it is NOT x-nous-session.
 * The user profile is the local trust boundary, not a same-user sandbox.
 */
import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface HostEndpointHandoff {
  bind: string;
  port: number;
  /** Bearer credential for the native admission routes only. */
  token: string;
}

const MAX_HANDOFF_BYTES = 4096;
const TOKEN = /^[\x21-\x7e]{1,512}$/;
function isLoopback(bind: string): boolean {
  return bind === '127.0.0.1' || bind === 'localhost' || bind === '::1';
}

export function defaultUserDir(): string {
  return process.env.LOCALAPPDATA?.trim() || homedir();
}

export function handoffPath(userDir: string = defaultUserDir()): string {
  return join(userDir, 'nous', 'host-endpoint.json');
}

export function writeHostEndpointHandoff(handoff: HostEndpointHandoff, userDir: string = defaultUserDir()): void {
  if (!isLoopback(handoff.bind)) throw new Error('host endpoint handoff refused: bind must be loopback');
  if (!TOKEN.test(handoff.token)) throw new Error('host endpoint handoff refused: invalid token');
  if (!Number.isInteger(handoff.port) || handoff.port < 1 || handoff.port > 65535) {
    throw new Error('host endpoint handoff refused: port out of range');
  }
  const directory = join(userDir, 'nous');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!lstatSync(directory).isDirectory() || lstatSync(directory).isSymbolicLink()) {
    throw new Error('host endpoint handoff refused: invalid directory');
  }
  const path = handoffPath(userDir);
  try {
    const existing = lstatSync(path);
    if (!existing.isFile() || existing.isSymbolicLink() || !readHostEndpointHandoff(userDir)) {
      throw new Error('host endpoint handoff refused: unknown existing file');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  // Exclusive random staging never truncates a pre-existing file. On Windows
  // protection is inherited from the local user directory, not POSIX mode bits.
  const temp = `${path}.${randomUUID()}.tmp`;
  let created = false;
  try {
    const fd = openSync(temp, 'wx', 0o600);
    created = true;
    try { writeFileSync(fd, JSON.stringify(handoff)); } finally { closeSync(fd); }
    renameSync(temp, path);
  } finally {
    if (created) rmSync(temp, { force: true });
  }
}

export function readHostEndpointHandoff(userDir: string = defaultUserDir()): HostEndpointHandoff | null {
  let parsed: unknown;
  try {
    const path = handoffPath(userDir);
    const entry = lstatSync(path);
    if (!entry.isFile() || entry.isSymbolicLink()) return null;
    const fd = openSync(path, 'r');
    try {
      const metadata = fstatSync(fd);
      if (!metadata.isFile() || metadata.size > MAX_HANDOFF_BYTES) return null;
      const bytes = Buffer.alloc(MAX_HANDOFF_BYTES + 1);
      const length = readSync(fd, bytes, 0, bytes.length, 0);
      if (length > MAX_HANDOFF_BYTES) return null;
      parsed = JSON.parse(bytes.subarray(0, length).toString('utf8'));
    } finally { closeSync(fd); }
  } catch { return null; }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const { bind, port, token } = parsed as Record<string, unknown>;
  if (typeof bind !== 'string' || !isLoopback(bind)) return null;
  if (typeof token !== 'string' || !TOKEN.test(token)) return null;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { bind, port, token };
}

/** Best-effort shutdown; never remove a handoff belonging to another instance. */
export function removeHostEndpointHandoff(token: string, userDir: string = defaultUserDir()): boolean {
  const current = readHostEndpointHandoff(userDir);
  if (!current || current.token !== token) return false;
  try { rmSync(handoffPath(userDir)); return true; } catch { return false; }
}
