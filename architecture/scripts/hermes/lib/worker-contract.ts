/**
 * Worker Contract — deterministic patch application and safe command execution.
 *
 * Shared by executor-pool.ts (EXECUTOR lane) and composer-chain executor role.
 * All functions are pure/deterministic — no LLM, no evidence lookup.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname, normalize, isAbsolute, resolve } from 'path';
import { execSync } from 'child_process';

export type WorkerPatch = {
  path: string;
  oldString: string;
  newString: string;
};

export type WorkerContract = {
  runId: string;
  workerId: number;
  patches: WorkerPatch[];
  commands?: string[];
};

export type PatchApplyResult = {
  path: string;
  applied: boolean;
  reason?: string;
  originalChars?: number;
  newChars?: number;
};

export type CommandResult = {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  allowed: boolean;
};

/** Allowlisted commands for safe executor mode. */
const SAFE_COMMANDS = [
  /^npx tsc --noEmit/,
  /^npx tsc -p /,
  /^npm run build/,
  /^npm run lint/,
  /^npm test/,
  /^node --check /,
  /^git status/,
  /^git diff --stat/,
  /^git diff --name-only/,
];

function isCommandAllowed(command: string): boolean {
  const trimmed = command.trim();
  return SAFE_COMMANDS.some(pattern => pattern.test(trimmed));
}

export function parseWorkerContract(raw: unknown): WorkerContract | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const runId = typeof obj.runId === 'string' ? obj.runId : '';
  const workerId = typeof obj.workerId === 'number' ? obj.workerId : 0;
  if (!Array.isArray(obj.patches)) return null;
  const patches: WorkerPatch[] = (obj.patches as any[])
    .filter((p: any) => p && typeof p.path === 'string' && typeof p.oldString === 'string' && typeof p.newString === 'string')
    .map((p: any) => ({ path: p.path, oldString: p.oldString, newString: p.newString }));
  const commands = Array.isArray(obj.commands)
    ? obj.commands.filter((c: unknown) => typeof c === 'string') as string[]
    : undefined;
  return { runId, workerId, patches, commands };
}

export function needsJudgeFromContracts(contracts: WorkerContract[]): boolean {
  if (contracts.length <= 1) return false;
  // Check if multiple workers touch the same file
  const fileOwners = new Map<string, number[]>();
  for (const c of contracts) {
    for (const p of c.patches) {
      const normalizedPath = p.path.replace(/\\/g, '/');
      const owners = fileOwners.get(normalizedPath) ?? [];
      owners.push(c.workerId);
      fileOwners.set(normalizedPath, owners);
    }
  }
  for (const [, owners] of fileOwners) {
    if (new Set(owners).size > 1) return true; // multiple workers on same file
  }
  return false;
}

export function applyWorkerPatches(
  patches: WorkerPatch[],
  repoRoot: string,
  allowedFiles: string[],
  safeExecutor: boolean,
  runId: string,
  projectSlug: string,
): PatchApplyResult[] {
  const results: PatchApplyResult[] = [];
  const allowedSet = new Set(allowedFiles.map(f => f.replace(/\\/g, '/')));

  for (const patch of patches) {
    const normalizedPath = patch.path.replace(/\\/g, '/');

    // Boundary check: only allowed files
    if (!allowedSet.has(normalizedPath)) {
      results.push({
        path: normalizedPath,
        applied: false,
        reason: `File not in allowedFiles: ${normalizedPath}`,
      });
      continue;
    }

    // Resolve absolute path
    const absPath = isAbsolute(normalizedPath)
      ? normalizedPath
      : resolve(repoRoot, normalizedPath);

    // Safety: prevent path traversal outside repoRoot
    const resolvedAbs = normalize(absPath);
    const resolvedRoot = normalize(repoRoot);
    if (!resolvedAbs.startsWith(resolvedRoot)) {
      results.push({
        path: normalizedPath,
        applied: false,
        reason: 'Path traversal detected: escapes repo root.',
      });
      continue;
    }

    if (!existsSync(absPath)) {
      results.push({
        path: normalizedPath,
        applied: false,
        reason: 'File does not exist.',
      });
      continue;
    }

    try {
      const content = readFileSync(absPath, 'utf8');
      const originalChars = content.length;

      // Uniqueness check: oldString must appear exactly once
      const occurrences = content.split(patch.oldString).length - 1;
      if (occurrences === 0) {
        results.push({
          path: normalizedPath,
          applied: false,
          reason: 'oldString not found in file.',
        });
        continue;
      }
      if (occurrences > 1) {
        results.push({
          path: normalizedPath,
          applied: false,
          reason: `oldString found ${occurrences} times — must be unique.`,
        });
        continue;
      }

      const newContent = content.replace(patch.oldString, patch.newString);
      writeFileSync(absPath, newContent, 'utf8');
      results.push({
        path: normalizedPath,
        applied: true,
        originalChars,
        newChars: newContent.length,
      });
    } catch (err) {
      results.push({
        path: normalizedPath,
        applied: false,
        reason: `Error: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  return results;
}

export function runSafeExecutorCommands(
  commands: string[],
  repoRoot: string,
  safeExecutor: boolean,
  projectSlug: string,
): CommandResult[] {
  if (!safeExecutor) {
    return commands.map(cmd => ({
      command: cmd,
      exitCode: -1,
      stdout: '',
      stderr: 'safeExecutor disabled.',
      allowed: false,
    }));
  }

  return commands.map(cmd => {
    const allowed = isCommandAllowed(cmd);
    if (!allowed) {
      return {
        command: cmd,
        exitCode: -1,
        stdout: '',
        stderr: `Command not in allowlist: ${cmd}`,
        allowed: false,
      };
    }
    try {
      const stdout = execSync(cmd, {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 60_000,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      return { command: cmd, exitCode: 0, stdout: stdout.slice(0, 4000), stderr: '', allowed: true };
    } catch (err: any) {
      return {
        command: cmd,
        exitCode: err.status ?? 1,
        stdout: (err.stdout ?? '').slice(0, 4000),
        stderr: (err.stderr ?? err.message ?? '').slice(0, 4000),
        allowed: true,
      };
    }
  });
}

export function writeWorkerArtifact(
  repoRoot: string,
  runId: string,
  type: string,
  workerId: number,
  data: Record<string, unknown>,
  projectSlug: string,
): string {
  const artifactDir = join(repoRoot, '.hermes', 'runs', runId, 'external-workers', `executor-${workerId}`);
  if (!existsSync(artifactDir)) mkdirSync(artifactDir, { recursive: true });
  const artifactPath = join(artifactDir, `${type}-result.json`);
  writeFileSync(artifactPath, JSON.stringify(data, null, 2), 'utf8');
  return artifactPath;
}