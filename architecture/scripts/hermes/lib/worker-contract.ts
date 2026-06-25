import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join, basename, normalize, resolve } from 'path';
import { spawnSync } from 'child_process';

export type WorkerVerdict = 'PASS' | 'FAIL' | 'NEEDS_REVIEW' | 'BLOCKED';

export type WorkerPatch = { path: string; oldString: string; newString: string };

export type WorkerContract = {
  role: string;
  verdict: WorkerVerdict;
  confidence: number;
  files: string[];
  patchIntent: string[];
  commands: string[];
  patches: WorkerPatch[];
  blockers: string[];
  needsJudge: boolean;
};

export type ContractParseResult =
  | { ok: true; contract: WorkerContract }
  | { ok: false; reason: string };

export type PatchApplyResult = { path: string; applied: boolean; reason?: string; originalChars?: number; newChars?: number };
type SafeCommandResult = { command: string; exitCode: number | null; stdoutTail: string; stderrTail: string; allowed?: boolean };

const VERDICTS = new Set(['PASS', 'FAIL', 'NEEDS_REVIEW', 'BLOCKED']);

export const WORKER_JSON_CONTRACT_PROMPT = [
  'WAJIB output JSON valid saja, tanpa markdown, tanpa <think>, tanpa penjelasan luar JSON.',
  'Schema:',
  '{"role":"executor|planner|architect|reviewer|audit|qa|composer","verdict":"PASS|FAIL|NEEDS_REVIEW|BLOCKED","confidence":0.0,"files":[],"patchIntent":[],"commands":[],"patches":[{"path":"relative/file.ts","oldString":"exact unique text","newString":"replacement"}],"blockers":[],"needsJudge":false}',
  'Jika butuh narasi, masukkan ringkas ke patchIntent/blockers. Jangan tulis raw log.',
].join('\n');

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string').slice(0, 50);
}

function asPatchArray(value: unknown): WorkerPatch[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw): WorkerPatch[] => {
    if (!raw || typeof raw !== 'object') return [];
    const obj = raw as Record<string, unknown>;
    const path = typeof obj.path === 'string' ? obj.path : '';
    const oldString = typeof obj.oldString === 'string' ? obj.oldString : '';
    const newString = typeof obj.newString === 'string' ? obj.newString : '';
    if (!path || !oldString) return [];
    return [{ path, oldString, newString }];
  }).slice(0, 10);
}

function extractJsonObject(text: string): string | null {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = (fence?.[1] || text).trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  return raw.slice(start, end + 1);
}

export function parseWorkerContract(answer: string, expectedRole = 'executor'): ContractParseResult {
  const jsonText = extractJsonObject(answer);
  if (!jsonText) return { ok: false, reason: 'json_not_found' };
  try {
    const obj = JSON.parse(jsonText) as Record<string, unknown>;
    const verdict = String(obj.verdict || '').toUpperCase();
    if (!VERDICTS.has(verdict)) return { ok: false, reason: 'invalid_verdict' };
    const confidenceRaw = Number(obj.confidence);
    const confidence = Number.isFinite(confidenceRaw) ? Math.max(0, Math.min(1, confidenceRaw)) : 0;
    return {
      ok: true,
      contract: {
        role: String(obj.role || expectedRole),
        verdict: verdict as WorkerVerdict,
        confidence,
        files: asStringArray(obj.files),
        patchIntent: asStringArray(obj.patchIntent),
        commands: asStringArray(obj.commands),
        patches: asPatchArray(obj.patches),
        blockers: asStringArray(obj.blockers),
        needsJudge: Boolean(obj.needsJudge),
      },
    };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

function ensureDir(path: string): void {
  if (!existsSync(path)) mkdirSync(path, { recursive: true });
}

function safeSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9_.-]/g, '_') || 'unknown';
}

export function writeWorkerArtifact(root: string, runId: string, role: string, attempt: number, data: unknown, projectSlug = 'default'): string {
  const safeRunId = safeSegment(runId);
  const safeRole = safeSegment(role);
  const path = join(root, 'Hermes', 'evidence', safeSegment(projectSlug), 'advisor-runs', safeRunId, `${String(attempt).padStart(2, '0')}_${safeRole}.json`);
  ensureDir(dirname(path));
  writeFileSync(path, JSON.stringify(data, null, 2), 'utf8');
  return path;
}

export function summarizeContract(contract: WorkerContract): string {
  return [
    `verdict=${contract.verdict}`,
    `confidence=${contract.confidence}`,
    `files=${contract.files.length}`,
    `blockers=${contract.blockers.length}`,
    `needsJudge=${contract.needsJudge}`,
  ].join(' ');
}

const SAFE_COMMANDS: Record<string, { projects?: string[]; cmd: string; args: string[]; cwd: (repoRoot: string) => string }> = {
  'hermes:typecheck': { projects: ['hermes'], cmd: 'npm', args: ['run', 'typecheck'], cwd: (repoRoot) => repoRoot },
  'hermes:md-index': { projects: ['hermes'], cmd: 'npm', args: ['run', 'md:index'], cwd: (repoRoot) => repoRoot },
  'admin:type-check': { projects: ['my-monorepo', 'smartpos'], cmd: 'npm', args: ['run', 'type-check'], cwd: (repoRoot) => join(repoRoot, 'apps', 'admin') },
  'admin:vitest': { projects: ['my-monorepo', 'smartpos'], cmd: 'npm', args: ['run', 'test'], cwd: (repoRoot) => join(repoRoot, 'apps', 'admin') },
  'admin:e2e': { projects: ['my-monorepo', 'smartpos'], cmd: 'npm', args: ['run', 'test:e2e'], cwd: (repoRoot) => join(repoRoot, 'apps', 'admin') },
  'smartpos:runtime-probe': { projects: ['my-monorepo', 'smartpos'], cmd: 'node', args: ['scripts/runtime-multi-probe.mjs'], cwd: (repoRoot) => repoRoot },
  'smartpos:transactional-smoke': { projects: ['my-monorepo', 'smartpos'], cmd: 'node', args: ['scripts/transactional-smoke.mjs'], cwd: (repoRoot) => repoRoot },
  'smartpos:s3-fetch-scanner': { projects: ['my-monorepo', 'smartpos'], cmd: 'uv', args: ['run', 'python', 'scripts/rbac-fetch-necessity-scanner.py'], cwd: (repoRoot) => repoRoot },
  'git:diff-name-only': { cmd: 'git', args: ['diff', '--name-only'], cwd: (repoRoot) => repoRoot },
};

export function runSafeExecutorCommands(commands: string[], repoRoot: string, enabled: boolean, projectSlug = 'default'): SafeCommandResult[] {
  if (!enabled) return [];
  const results: SafeCommandResult[] = [];
  for (const requestedCommand of commands.slice(0, 5)) {
    const spec = SAFE_COMMANDS[requestedCommand];
    if (!spec) {
      results.push({ command: requestedCommand, exitCode: null, stdoutTail: '', stderrTail: 'command_not_allowlisted', allowed: false });
      continue;
    }
    if (spec.projects && !spec.projects.includes(projectSlug)) {
      results.push({ command: requestedCommand, exitCode: null, stdoutTail: '', stderrTail: `command_not_allowed_for_project:${projectSlug}`, allowed: false });
      continue;
    }
    const executable = process.platform === 'win32' && spec.cmd === 'npm' ? 'npm.cmd' : spec.cmd;
    const res = spawnSync(executable, spec.args, { cwd: spec.cwd(repoRoot), encoding: 'utf8', timeout: 180_000, shell: false });
    results.push({
      command: requestedCommand,
      exitCode: res.status,
      stdoutTail: String(res.stdout || '').slice(-1200),
      stderrTail: String(res.stderr || '').slice(-1200),
      allowed: true,
    });
  }
  return results;
}

function isSafeRelativePath(path: string): boolean {
  return Boolean(path)
    && !path.includes('..')
    && !path.startsWith('/')
    && !/^[A-Za-z]:/.test(path);
}

function globMatch(pattern: string, path: string): boolean {
  if (!pattern.includes('*')) return pattern === path;
  const parts = pattern.split('/');
  const pathParts = path.split('/');
  let pi = 0;
  for (let gi = 0; gi < parts.length; gi++) {
    const g = parts[gi];
    if (g === '**') {
      if (gi === parts.length - 1) return true;
      const next = parts[gi + 1];
      for (; pi < pathParts.length; pi++) {
        if (globMatch(next, pathParts.slice(pi).join('/'))) return true;
      }
      return false;
    }
    if (g === '*') { pi++; continue; }
    if (pi >= pathParts.length || g !== pathParts[pi]) return false;
    pi++;
  }
  return pi === pathParts.length;
}

function isAllowedFile(rel: string, allowedFiles: string[]): boolean {
  const normalized = rel.replace(/\\/g, '/');
  return allowedFiles.some((pattern) => globMatch(pattern.replace(/\\/g, '/'), normalized));
}

export function applyWorkerPatches(patches: WorkerPatch[], repoRoot: string, allowedFiles: string[], enabled = true, runId = 'manual', projectSlug = 'default'): PatchApplyResult[] {
  if (!enabled) return [];
  const results: PatchApplyResult[] = [];
  for (const item of patches.slice(0, 10)) {
    const rel = item.path.replace(/\\/g, '/');
    if (!isSafeRelativePath(rel)) { results.push({ path: item.path, applied: false, reason: 'unsafe_path' }); continue; }
    if (!isAllowedFile(rel, allowedFiles)) { results.push({ path: rel, applied: false, reason: 'outside_allowed_files' }); continue; }
    const abs = resolve(repoRoot, rel);
    const root = normalize(repoRoot);
    if (!normalize(abs).startsWith(root)) { results.push({ path: rel, applied: false, reason: 'unsafe_path' }); continue; }
    if (!existsSync(abs)) { results.push({ path: rel, applied: false, reason: 'missing_file' }); continue; }
    const before = readFileSync(abs, 'utf8');
    const count = before.split(item.oldString).length - 1;
    if (count !== 1) { results.push({ path: rel, applied: false, reason: count === 0 ? 'old_string_not_found' : 'old_string_not_unique' }); continue; }
    const backupPath = join(repoRoot, '.hermes', 'autoloop-backups', safeSegment(projectSlug), safeSegment(runId), rel + `.bak.${Date.now()}.${basename(rel)}`);
    ensureDir(dirname(backupPath));
    writeFileSync(backupPath, before, 'utf8');
    const next = before.replace(item.oldString, item.newString);
    writeFileSync(abs, next, 'utf8');
    results.push({ path: rel, applied: true, reason: `backup:${backupPath}`, originalChars: before.length, newChars: next.length });
  }
  return results;
}

export function restorePatchBackups(results: PatchApplyResult[], repoRoot: string): PatchApplyResult[] {
  const restored: PatchApplyResult[] = [];
  for (const result of results) {
    if (!result.applied || !result.reason?.startsWith('backup:')) continue;
    const backupPath = result.reason.slice('backup:'.length);
    const rel = result.path.replace(/\\/g, '/');
    if (!isSafeRelativePath(rel) || !existsSync(backupPath)) {
      restored.push({ path: result.path, applied: false, reason: 'backup_missing_or_unsafe' });
      continue;
    }
    writeFileSync(join(repoRoot, rel), readFileSync(backupPath, 'utf8'), 'utf8');
    restored.push({ path: result.path, applied: true, reason: 'restored_from_backup' });
  }
  return restored;
}

export function needsJudgeFromContracts(contracts: WorkerContract[], badStatuses = 0): boolean {
  if (badStatuses > 0) return true;
  if (!contracts.length) return true;
  if (contracts.some((c) => c.needsJudge || c.confidence < 0.75)) return true;
  const verdicts = new Set(contracts.map((c) => c.verdict));
  if (verdicts.size > 1) return true;
  if (contracts.some((c) => c.verdict !== 'PASS')) return true;
  const fileOwners = new Map<string, string[]>();
  for (const contract of contracts) {
    for (const patch of contract.patches) {
      const rel = patch.path.replace(/\\/g, '/');
      fileOwners.set(rel, [...(fileOwners.get(rel) || []), contract.role]);
    }
  }
  return [...fileOwners.values()].some((owners) => new Set(owners).size > 1);
}
