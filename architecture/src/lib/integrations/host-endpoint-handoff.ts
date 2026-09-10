/**
 * How the desktop host learns where Nous listens, and how to prove it is the
 * host when it asks.
 *
 * # Why a file, and why this one
 *
 * The Rust host resolves admission over loopback HTTP (`src-tauri/src/bridge.rs`).
 * It needs two facts Nous alone knows at startup: the port, and the session
 * token that `x-nous-session` carries. Those facts have to cross a process
 * boundary somehow.
 *
 * An environment variable is the obvious choice and the wrong one **here**:
 * this host spawns CLI child processes, and a child inherits its parent's
 * environment. The admission credential would end up attached to every CLI the
 * host launches, readable from an ordinary process listing. A file the host
 * reads once at startup and keeps in memory is not inherited by anything.
 *
 * # What this is not
 *
 * This is not authentication of a *user*, and loopback is not authentication
 * of a *caller*. Binding to 127.0.0.1 keeps other machines out; it says
 * nothing about which local process is talking. The token is what distinguishes
 * the host from any other program on the same machine — which is exactly why
 * it must not be handed to every child process, and why this module refuses to
 * publish it next to a non-loopback bind.
 *
 * The known residual risk, unresolved and worth stating: the file is protected
 * by filesystem permissions, so anything already running as this user can read
 * it. That is the same trust boundary as the user's own shell history and SSH
 * keys. Defending past it needs OS-level secret storage, which is a different
 * decision than this one.
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** What the host needs in order to ask Nous about admission. */
export interface HostEndpointHandoff {
  /** Must be a loopback address; see `isLoopback`. */
  bind: string;
  port: number;
  /** The value the host sends as `x-nous-session`. */
  token: string;
}

/**
 * Loopback, spelled the several ways it is actually written.
 *
 * `0.0.0.0` is deliberately absent: it is a wildcard bind reachable from the
 * network, not a loopback one, and is the single most likely way a token would
 * end up advertised beyond this machine.
 */
function isLoopback(bind: string): boolean {
  return bind === '127.0.0.1' || bind === 'localhost' || bind === '::1';
}

/**
 * The default user directory for the handoff.
 *
 * Deliberately NOT the repository: a repository is shared and committed, so a
 * credential written there would leak through the ordinary act of pushing.
 */
export function defaultUserDir(): string {
  return process.env.LOCALAPPDATA?.trim() || homedir();
}

export function handoffPath(userDir: string = defaultUserDir()): string {
  return join(userDir, 'nous', 'host-endpoint.json');
}

/**
 * Publish the endpoint for the host to find.
 *
 * Refuses rather than writes when the endpoint would be unsafe to advertise:
 * a token beside a non-loopback bind, or an endpoint with no token at all.
 * Both refusals exist because the failure they prevent is silent — nothing
 * would look wrong until something else was already reading the port.
 */
export function writeHostEndpointHandoff(
  handoff: HostEndpointHandoff,
  userDir: string = defaultUserDir(),
): void {
  if (!isLoopback(handoff.bind)) {
    throw new Error('host endpoint handoff refused: bind must be loopback');
  }
  if (!handoff.token.trim()) {
    throw new Error('host endpoint handoff refused: token must not be empty');
  }
  if (!Number.isInteger(handoff.port) || handoff.port < 1 || handoff.port > 65535) {
    throw new Error('host endpoint handoff refused: port out of range');
  }

  const path = handoffPath(userDir);
  mkdirSync(join(userDir, 'nous'), { recursive: true });

  // Write-then-rename: a host reading mid-write would otherwise see a
  // truncated file and treat a live endpoint as absent. The temporary file is
  // created with owner-only permissions before it holds the token, not after.
  const temp = `${path}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(handoff), { mode: 0o600 });
    // writeFileSync's mode applies only on creation; an existing temp file
    // keeps its old mode, so this is set explicitly rather than assumed.
    chmodSync(temp, 0o600);
    renameSync(temp, path);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
}

/**
 * Read the endpoint, or null when there is nothing usable to read.
 *
 * Null covers every unusable case — absent, corrupt, or unsafe — because the
 * caller's response to all of them is identical: refuse admission and say the
 * bridge is not connected. An absent handoff simply means Nous is not running,
 * which is an ordinary state at boot rather than an error.
 *
 * The safety checks run again here, on read. The file lives on disk and could
 * have been edited since it was written; trusting it because this module once
 * wrote it correctly would trust someone else's edit just as readily.
 */
export function readHostEndpointHandoff(
  userDir: string = defaultUserDir(),
): HostEndpointHandoff | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(handoffPath(userDir), 'utf8'));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;

  const { bind, port, token } = parsed as Record<string, unknown>;
  if (typeof bind !== 'string' || !isLoopback(bind)) return null;
  if (typeof token !== 'string' || !token.trim()) return null;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return null;

  return { bind, port, token };
}
