/**
 * Worker Contract — deterministic patch application and safe command execution.
 *
 * Shared by executor-pool.ts (EXECUTOR lane) and composer-chain planner/executor-alias role.
 * All functions are pure/deterministic — no LLM, no evidence lookup.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, realpathSync } from 'fs';
import { join, dirname, normalize, isAbsolute, relative, resolve, sep } from 'path';
import { execFileSync } from 'child_process';
import { createHash } from 'crypto';

export type WorkerPatch = {
  path: string;
  oldString: string;
  newString: string;
};

export type WorkerContract = {
  runId?: string;
  workerId?: number;
  role?: string;
  verdict?: 'PASS' | 'NEEDS_REVIEW' | 'FAIL';
  confidence?: number;
  files?: string[];
  patchIntent?: string[];
  patches: WorkerPatch[];
  commands?: string[];
  blockers?: string[];
  needsJudge?: boolean;
};

export type ContractParseResult = { ok: true; contract: WorkerContract } | { ok: false; reason: string };

export const WORKER_JSON_CONTRACT_PROMPT = 'CRITICAL: Your FINAL output MUST be valid JSON only. All keys and string values MUST be double-quoted. Example: {"verdict":"PASS","confidence":90,"files":[],"patchIntent":[],"patches":[{"path":"file.ts","oldString":"old","newString":"new"}],"commands":[],"blockers":[],"needsJudge":false}. No markdown, no explanation, ONLY the JSON object.';

export type PatchApplyResult = {
  path: string;
  applied: boolean;
  reason?: string;
  originalChars?: number;
  newChars?: number;
  /** On-disk scratch copy of the pre-edit body. Pointer only — the body itself must never be persisted. */
  backupPath?: string;
  /** sha256 of the pre-edit body; safe to store in executor_jobs.result. */
  backupDigest?: string;
};

export type CommandResult = {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  stderrTail?: string;
  allowed: boolean;
};

type SafeCommand = {
  executable: 'git' | 'node' | 'npm' | 'npx';
  args: string[];
  pathArg?: string;
};

const NPM_SCRIPTS = new Set(['build', 'lint', 'typecheck', 'type-check']);
const GIT_STATUS_FLAGS = new Set(['--short', '--branch', '--porcelain', '--porcelain=v1']);

function safeRelativePath(value: string): boolean {
  if (!/^[A-Za-z0-9_./-]+$/.test(value) || isAbsolute(value)) return false;
  return !value.split('/').some((part) => part === '..');
}

function safeGitRevision(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_./@~^:+-]*$/.test(value);
}

function parseSafeExecutorCommand(command: string): SafeCommand | null {
  const parts = command.trim().split(/\s+/);
  if (parts.join(' ') !== command.trim()) return null;

  if (parts[0] === 'npm') {
    if (parts.length === 2 && parts[1] === 'test') {
      return { executable: 'npm', args: ['test'] };
    }
    if (
      parts.length === 3
      && parts[1] === 'run'
      && NPM_SCRIPTS.has(parts[2])
    ) return { executable: 'npm', args: parts.slice(1) };
    if (
      parts.length === 5
      && parts[1] === '--prefix'
      && safeRelativePath(parts[2])
      && parts[3] === 'run'
      && parts[4] === 'type-check'
    ) {
      return {
        executable: 'npm',
        args: parts.slice(1),
        pathArg: parts[2],
      };
    }
    return null;
  }

  if (parts[0] === 'npx' && parts[1] === 'tsc') {
    if (parts.length === 3 && parts[2] === '--noEmit') {
      return { executable: 'npx', args: parts.slice(1) };
    }
    if (
      parts.length === 4
      && parts[2] === '-p'
      && safeRelativePath(parts[3])
    ) {
      return {
        executable: 'npx',
        args: parts.slice(1),
        pathArg: parts[3],
      };
    }
    return null;
  }

  if (
    parts[0] === 'node'
    && parts.length === 3
    && parts[1] === '--check'
    && safeRelativePath(parts[2])
  ) {
    return { executable: 'node', args: parts.slice(1), pathArg: parts[2] };
  }

  if (parts[0] === 'git' && parts[1] === 'status') {
    const flags = parts.slice(2);
    if (flags.length <= 3 && flags.every((flag) => GIT_STATUS_FLAGS.has(flag))) {
      return { executable: 'git', args: parts.slice(1) };
    }
    return null;
  }

  if (
    parts[0] === 'git'
    && parts[1] === 'diff'
    && (parts[2] === '--stat' || parts[2] === '--name-only')
    && (parts.length === 3 || (parts.length === 4 && safeGitRevision(parts[3])))
  ) return { executable: 'git', args: parts.slice(1) };

  return null;
}

export function isSafeExecutorCommand(command: string): boolean {
  return parseSafeExecutorCommand(command) !== null;
}

function pathArgInsideRepo(repoRoot: string, pathArg: string | undefined): boolean {
  if (!pathArg) return true;
  const target = resolve(repoRoot, pathArg);
  const rel = relative(repoRoot, target);
  if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) return false;
  if (!existsSync(target)) return true;
  try {
    const canonicalRoot = realpathSync(repoRoot);
    const canonicalTarget = realpathSync(target);
    const canonicalRel = relative(canonicalRoot, canonicalTarget);
    return !isAbsolute(canonicalRel)
      && canonicalRel !== '..'
      && !canonicalRel.startsWith(`..${sep}`);
  } catch {
    return false;
  }
}

function shellFreeInvocation(command: SafeCommand): {
  executable: string;
  args: string[];
} | null {
  if (command.executable !== 'npm' && command.executable !== 'npx') {
    return command;
  }
  if (process.platform !== 'win32') return command;
  const cli = join(
    dirname(process.execPath),
    'node_modules',
    'npm',
    'bin',
    command.executable === 'npm' ? 'npm-cli.js' : 'npx-cli.js',
  );
  return existsSync(cli)
    ? { executable: process.execPath, args: [cli, ...command.args] }
    : null;
}

export function parseWorkerContract(raw: unknown, role?: string): ContractParseResult {
  let obj: Record<string, unknown>;
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/```json|```/g, '').trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start < 0 || end < start) return { ok: false, reason: 'json_not_found' };
    try { obj = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>; }
    catch { return { ok: false, reason: 'invalid_json' }; }
  } else if (raw && typeof raw === 'object') {
    obj = raw as Record<string, unknown>;
  } else {
    return { ok: false, reason: 'invalid_contract' };
  }
  const patches: WorkerPatch[] = Array.isArray(obj.patches)
    ? (obj.patches as any[])
      .filter((p: any) => p && typeof p.path === 'string' && typeof p.oldString === 'string' && typeof p.newString === 'string')
      .map((p: any) => ({ path: p.path, oldString: p.oldString, newString: p.newString }))
    : [];
  const verdictRaw = String(obj.verdict || 'NEEDS_REVIEW').toUpperCase();
  const verdict = verdictRaw === 'PASS' || verdictRaw === 'FAIL' ? verdictRaw : 'NEEDS_REVIEW';
  const confidence = typeof obj.confidence === 'number' ? obj.confidence : 0;
  const contract: WorkerContract = {
    runId: typeof obj.runId === 'string' ? obj.runId : undefined,
    workerId: typeof obj.workerId === 'number' ? obj.workerId : undefined,
    role: typeof obj.role === 'string' ? obj.role : role,
    verdict,
    confidence,
    files: Array.isArray(obj.files) ? obj.files.filter((v): v is string => typeof v === 'string') : [],
    patchIntent: Array.isArray(obj.patchIntent) ? obj.patchIntent.filter((v): v is string => typeof v === 'string') : [],
    patches,
    commands: Array.isArray(obj.commands) ? obj.commands.filter((v): v is string => typeof v === 'string') : [],
    blockers: Array.isArray(obj.blockers) ? obj.blockers.filter((v): v is string => typeof v === 'string') : [],
    needsJudge: obj.needsJudge === true,
  };
  return { ok: true, contract };
}

export function needsJudgeFromContracts(contracts: WorkerContract[], minConfidence = 50): boolean {
  if (contracts.some(c => c.needsJudge || c.verdict === 'FAIL' || (c.confidence ?? 100) < minConfidence)) return true;
  if (contracts.length <= 1) return false;
  // Check if multiple workers touch the same file
  const fileOwners = new Map<string, number[]>();
  for (const c of contracts) {
    for (const p of c.patches) {
      const normalizedPath = p.path.replace(/\\/g, '/');
      const owners = fileOwners.get(normalizedPath) ?? [];
      owners.push(c.workerId ?? 0);
      fileOwners.set(normalizedPath, owners);
    }
  }
  for (const [, owners] of fileOwners) {
    if (new Set(owners).size > 1) return true; // multiple workers on same file
  }
  return false;
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Store the pre-edit body in job-scoped scratch and return its path. */
function writePatchBackup(
  repoRoot: string,
  runId: string,
  projectSlug: string,
  normalizedPath: string,
  content: string,
): string {
  const dir = join(repoRoot, '.nous', 'advisor-runs', projectSlug, runId.replace(/[\\/]/g, '-'), 'patch-backups');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const backupPath = join(dir, `${sha256(normalizedPath).slice(0, 16)}.bak`);
  writeFileSync(backupPath, content, 'utf8');
  return backupPath;
}

export function applyWorkerPatches(
  patches: WorkerPatch[],
  repoRoot: string,
  allowedFiles: string[],
  safeExecutor: boolean,
  runId = 'run',
  projectSlug = 'nous',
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
        reason: 'outside_allowed_files',
      });
      continue;
    }

    // Resolve absolute path
    const absPath = isAbsolute(normalizedPath)
      ? normalizedPath
      : resolve(repoRoot, normalizedPath);

    // Safety: prevent path traversal outside repoRoot.
    // Append sep so sibling-prefix dirs (root-evil) never match root containment.
    const resolvedAbs = normalize(absPath);
    const resolvedRoot = normalize(repoRoot);
    const rootPrefix = resolvedRoot.endsWith(sep) ? resolvedRoot : resolvedRoot + sep;
    if (!resolvedAbs.startsWith(rootPrefix) && resolvedAbs !== resolvedRoot) {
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
      // The pre-edit body may contain credentials, so it goes to job-scoped scratch on disk;
      // only the pointer + digest travel in the result that gets persisted to executor_jobs.result.
      const backupPath = writePatchBackup(repoRoot, runId, projectSlug, normalizedPath, content);
      writeFileSync(absPath, newContent, 'utf8');
      results.push({
        path: normalizedPath,
        applied: true,
        originalChars,
        newChars: newContent.length,
        backupPath,
        backupDigest: sha256(content),
        reason: `backup:${backupPath}`,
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
    const parsed = parseSafeExecutorCommand(cmd);
    const invocation = parsed && pathArgInsideRepo(repoRoot, parsed.pathArg)
      ? shellFreeInvocation(parsed)
      : null;
    if (!invocation) {
      return {
        command: cmd,
        exitCode: -1,
        stdout: '',
        stderr: `Command not in allowlist: ${cmd}`,
        stderrTail: projectSlug === 'nous' ? 'command_not_allowed_for_project:nous' : `command_not_allowed:${cmd}`,
        allowed: false,
      };
    }
    try {
      const stdout = execFileSync(invocation.executable, invocation.args, {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 60_000,
        stdio: ['ignore', 'pipe', 'pipe'],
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
  const safeRunId = runId.replace(/[\\/]/g, '-');
  const artifactDir = join(repoRoot, '.nous', 'advisor-runs', projectSlug, safeRunId, `executor-${workerId}`);
  if (!existsSync(artifactDir)) mkdirSync(artifactDir, { recursive: true });
  const artifactPath = join(artifactDir, `${type}-result.json`);
  writeFileSync(artifactPath, JSON.stringify(data, null, 2), 'utf8');
  return artifactPath;
}

export function summarizeContract(contract: WorkerContract): string {
  return [
    `verdict=${contract.verdict || 'NEEDS_REVIEW'}`,
    `confidence=${contract.confidence ?? 0}`,
    `files=${(contract.files || []).join(',')}`,
    `patches=${contract.patches.length}`,
    `blockers=${(contract.blockers || []).join(';')}`,
  ].join(' | ');
}

export function restorePatchBackups(results: PatchApplyResult[], repoRoot: string): PatchApplyResult[] {
  return results.map((result) => {
    if (!result.applied || !result.backupPath || !existsSync(result.backupPath)) return { ...result, applied: false, reason: 'no backup' };
    const target = resolve(repoRoot, result.path);
    if (!normalize(target).startsWith(normalize(repoRoot))) return { ...result, applied: false, reason: 'Path traversal detected: escapes repo root.' };
    const backup = readFileSync(result.backupPath, 'utf8');
    if (result.backupDigest && sha256(backup) !== result.backupDigest) return { ...result, applied: false, reason: 'backup digest mismatch' };
    writeFileSync(target, backup, 'utf8');
    return { ...result, applied: true };
  });
}