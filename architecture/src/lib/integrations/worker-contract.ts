/**
 * Worker Contract — deterministic patch application and safe command execution.
 *
 * Shared by executor-pool.ts (EXECUTOR lane) and composer-chain planner/executor-alias role.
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
  backupContent?: string;
};

export type CommandResult = {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  stderrTail?: string;
  allowed: boolean;
};

/** Allowlisted commands for safe executor mode. */
const SAFE_COMMANDS = [
  /^npx tsc --noEmit/,
  /^npx tsc -p /,
  /^npm run build/,
  /^npm run lint/,
  /^npm run typecheck/,
  /^npm run type-check/,
  /^npm --prefix [\w./-]+ run type-check/,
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

export function applyWorkerPatches(
  patches: WorkerPatch[],
  repoRoot: string,
  allowedFiles: string[],
  safeExecutor: boolean,
  runId = 'run',
  projectSlug = 'hermes',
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
        backupContent: content,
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
        stderrTail: projectSlug === 'hermes' ? 'command_not_allowed_for_project:hermes' : `command_not_allowed:${cmd}`,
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
  const safeRunId = runId.replace(/[\\/]/g, '-');
  const artifactDir = join(repoRoot, '.hermes', 'advisor-runs', projectSlug, safeRunId, `executor-${workerId}`);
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
    if (!result.applied || result.backupContent === undefined) return { ...result, applied: false, reason: result.reason || 'no backup' };
    const target = resolve(repoRoot, result.path);
    if (!normalize(target).startsWith(normalize(repoRoot))) return { ...result, applied: false, reason: 'Path traversal detected: escapes repo root.' };
    writeFileSync(target, result.backupContent, 'utf8');
    return { ...result, applied: true };
  });
}