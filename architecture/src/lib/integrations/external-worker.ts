import { existsSync, mkdirSync, readFileSync } from 'fs';
import { spawn, spawnSync, execSync } from 'child_process';
import { join } from 'path';
import { WORKER_JSON_CONTRACT_PROMPT, parseWorkerContract, type ContractParseResult, type WorkerPatch } from './worker-contract.js';

export type ExternalWorkerTool = 'opencode' | 'claude-code';
export type ExternalWorkerRole = 'architect' | 'planner' | 'executor' | 'reviewer' | 'audit' | 'qa' | 'composer' | 'general' | string;
export type ExternalWorkerLane = 'composer_in_process' | 'opencode_generic' | 'claude_code_craft' | 'claude_code_experimental_draft';
export type ExternalWorkerCraftRole = 'ui_executor' | 'diff_surgeon' | 'test_repair' | 'pr_reviewer_craft';

export type ExternalWorkerLaneConfig = {
  cli: string;
  description?: string;
  model: string;
  provider?: string;
  roles?: string[];
};

export type ExternalWorkerRoleOverride = {
  lane: string;
  model?: string;
};

export type HermesLlmRuntimeConfig = {
  baseUrl?: string;
  defaultModel?: string;
  models?: Record<string, string>;
  providers?: Record<string, { type?: string; baseUrl?: string; apiKeyEnv?: string }>;
  routing?: Record<string, unknown>;
  parallel?: {
    enabled?: boolean;
    mode?: string;
    strategy?: string;
    maxActiveBatches?: number;
    roles?: Record<string, string[]>;
    judges?: string[];
  };
  externalWorkers?: {
    enabled?: boolean;
    defaultLane?: string;
    lanes?: Record<string, ExternalWorkerLaneConfig>;
    roleOverrides?: Record<string, ExternalWorkerRoleOverride>;
    cliPaths?: Record<string, string>;
    experimentalClaudeCodeModels?: string[];
    // legacy compat
    claudeCodeCraftRoles?: ExternalWorkerCraftRole[];
    claudeCodeCraftModels?: string[];
  };
};

export type ExternalWorkerBatch = {
  id: string;
  role: ExternalWorkerRole;
  tool: ExternalWorkerTool;
  model: string;
  batchIndex: number;
  source: 'primary' | 'parallel';
};

export type ExternalWorkerRunInput = {
  batch: ExternalWorkerBatch;
  task: string;
  context?: string;
  cwd: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  runId?: string;
  workerBaseDir?: string;
  runner?: ExternalWorkerRunner;
};

export type ExternalWorkerCommand = {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
};

export type ExternalWorkerEvidence = {
  batch: ExternalWorkerBatch;
  command: string;
  args: string[];
  exitCode: number | null;
  durationMs: number;
  stdoutTail: string;
  stderrTail: string;
  parsed: ContractParseResult;
};

type RunnerResult = { status: number | null; stdout?: string | Buffer; stderr?: string | Buffer; error?: Error };
export type ExternalWorkerRunner = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number; encoding: BufferEncoding; shell: boolean }) => RunnerResult;
export type ExternalWorkerAsyncRunner = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number; encoding: BufferEncoding; shell: boolean }) => Promise<RunnerResult>;

function unique(values: Array<string | undefined | null>): string[] {
  return [...new Set(values.filter((v): v is string => typeof v === 'string' && v.trim().length > 0))];
}

function roleKey(role: ExternalWorkerRole): string {
  return role === 'composer' ? 'composer_judge' : String(role);
}

function clampBatchCount(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 1;
  return Math.max(1, Math.min(8, Math.floor(parsed)));
}

export function loadHermesLlmRuntimeConfig(hermesRoot: string): HermesLlmRuntimeConfig {
  const path = join(hermesRoot, 'config', 'hermes-llm.json');
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, 'utf8')) as HermesLlmRuntimeConfig;
}

export function roleModelLineup(config: HermesLlmRuntimeConfig, role: ExternalWorkerRole): string[] {
  const key = roleKey(role);
  const primary = config.models?.[String(role)] || config.models?.[key];
  const pool = config.parallel?.roles?.[String(role)] || config.parallel?.roles?.[key] || [];
  return unique([primary, ...pool]);
}

const DEFAULT_CLAUDE_CRAFT_ROLES: ExternalWorkerCraftRole[] = ['ui_executor', 'diff_surgeon', 'test_repair', 'pr_reviewer_craft'];

export function isClaudeFamilyModel(model: string): boolean {
  return /(^|[/_-])(claude|opus|sonnet|haiku)([/_.:-]|$)/i.test(model);
}

export function inferExternalWorkerCraftRole(role: ExternalWorkerRole, task = ''): ExternalWorkerCraftRole | null {
  const normalizedRole = String(role).toLowerCase();
  if ((DEFAULT_CLAUDE_CRAFT_ROLES as string[]).includes(normalizedRole)) return normalizedRole as ExternalWorkerCraftRole;
  const normalizedTask = task.toLowerCase();
  if (/\b(ui|ux|tailwind|shadcn|layout|modal|form|table|card|component|visual|responsive)\b/.test(normalizedTask)) return 'ui_executor';
  if (/\b(typecheck|tsc|compile|build error|import error|diff fix|merge conflict|dead import|type error)\b/.test(normalizedTask)) return 'diff_surgeon';
  if (/\b(test|vitest|jest|playwright|e2e|spec|failing test|unit test)\b/.test(normalizedTask)) return 'test_repair';
  if (/\b(pr review|review diff|code review|reviewer craft|edge case|regression risk)\b/.test(normalizedTask)) return 'pr_reviewer_craft';
  return null;
}

export function inferExternalWorkerLane(role: ExternalWorkerRole, task = ''): ExternalWorkerLane {
  if (['architect', 'planner', 'reviewer', 'audit', 'qa', 'composer'].includes(String(role))) return 'composer_in_process';
  return inferExternalWorkerCraftRole(role, task) ? 'claude_code_craft' : 'opencode_generic';
}

/** Resolve lane + tool from config. Falls back to inference if config missing. */
export function resolveExternalWorkerRouting(
  config: HermesLlmRuntimeConfig,
  role: ExternalWorkerRole,
  task = ''
): { lane: string; tool: ExternalWorkerTool; model: string; cli: string } {
  const ext = config.externalWorkers;
  
  // If disabled or no config, use defaults
  if (!ext?.enabled || !ext.lanes) {
    const lane = inferExternalWorkerLane(role, task);
    return {
      lane,
      tool: lane === 'claude_code_craft' ? 'claude-code' : 'opencode',
      model: config.models?.[String(role)] || config.defaultModel || 'anthropic/claude-sonnet-4',
      cli: lane === 'claude_code_craft' ? 'claude' : 'opencode'
    };
  }
  
  // Check roleOverrides first
  const override = ext.roleOverrides?.[String(role)];
  if (override) {
    const laneConfig = ext.lanes[override.lane];
    return {
      lane: override.lane,
      tool: laneConfig?.cli === 'claude' ? 'claude-code' : 'opencode',
      model: override.model || laneConfig?.model || config.defaultModel || 'anthropic/claude-sonnet-4',
      cli: ext.cliPaths?.[laneConfig?.cli || 'opencode'] || laneConfig?.cli || 'opencode'
    };
  }
  
  // Check lane roles
  for (const [laneName, laneConfig] of Object.entries(ext.lanes)) {
    if (laneConfig.roles?.includes(String(role))) {
      return {
        lane: laneName,
        tool: laneConfig.cli === 'claude' ? 'claude-code' : 'opencode',
        model: laneConfig.model || config.defaultModel || 'anthropic/claude-sonnet-4',
        cli: ext.cliPaths?.[laneConfig.cli] || laneConfig.cli
      };
    }
  }
  
  // Default lane fallback
  const defaultLane = ext.defaultLane || 'opencode';
  const defaultConfig = ext.lanes[defaultLane];
  return {
    lane: defaultLane,
    tool: defaultConfig?.cli === 'claude' ? 'claude-code' : 'opencode',
    model: defaultConfig?.model || config.defaultModel || 'anthropic/claude-sonnet-4',
    cli: ext.cliPaths?.[defaultConfig?.cli || 'opencode'] || defaultConfig?.cli || 'opencode'
  };
}

export function chooseWorkerTool(model: string, preferred: ExternalWorkerTool[] = ['opencode', 'claude-code'], lane: ExternalWorkerLane = 'opencode_generic'): ExternalWorkerTool {
  if (lane === 'claude_code_craft' && isClaudeFamilyModel(model) && preferred.includes('claude-code')) return 'claude-code';
  if (preferred.includes('opencode')) return 'opencode';
  return preferred[0] || 'opencode';
}

const OPENCODE_ROLE_ALIASES: Record<string, string> = {
  executor: 'Executor',
  planner: 'Planner',
  reviewer: 'Reviewer',
  audit: 'Auditor',
  architect: 'Thinking-agent',
  general: 'Hermes-Nous',
};

export function resolveOpenCodeModel(batch: ExternalWorkerBatch): string {
  if (batch.model.startsWith('9router/')) return batch.model;
  if (!batch.model.includes('/')) return `9router/${batch.model}`;
  const alias = OPENCODE_ROLE_ALIASES[String(batch.role)];
  return alias ? `9router/${alias}` : batch.model;
}

export function planExternalWorkerBatches(input: {
  hermesRoot: string;
  role: ExternalWorkerRole;
  task?: string;
  tools?: ExternalWorkerTool[];
  maxBatches?: number;
}): ExternalWorkerBatch[] {
  const config = loadHermesLlmRuntimeConfig(input.hermesRoot);
  const lane = inferExternalWorkerLane(input.role, input.task || '');
  const craftRole = inferExternalWorkerCraftRole(input.role, input.task || '');
  const configuredCraftRoles = config.externalWorkers?.claudeCodeCraftRoles || DEFAULT_CLAUDE_CRAFT_ROLES;
  const craftEnabled = lane === 'claude_code_craft' && (!craftRole || configuredCraftRoles.includes(craftRole));
  const effectiveRole = craftEnabled && craftRole ? craftRole : input.role;
  const craftModels = craftEnabled ? (config.externalWorkers?.claudeCodeCraftModels || []) : [];
  const lineup = unique([...craftModels, ...roleModelLineup(config, input.role)]);
  const maxFromConfig = clampBatchCount(config.parallel?.maxActiveBatches ?? 1);
  const maxBatches = clampBatchCount(input.maxBatches ?? maxFromConfig);
  const tools: ExternalWorkerTool[] = input.tools && input.tools.length ? input.tools : ['opencode', 'claude-code'];

  return lineup.slice(0, maxBatches).map((model, index) => {
    const source: 'primary' | 'parallel' = index === 0 && model === (config.models?.[String(input.role)] || config.models?.[roleKey(input.role)]) ? 'primary' : 'parallel';
    return {
      id: `${String(effectiveRole)}-${index + 1}`,
      role: effectiveRole,
      tool: chooseWorkerTool(model, tools, craftEnabled ? 'claude_code_craft' : 'opencode_generic'),
      model,
      batchIndex: index,
      source,
    };
  });
}

export function buildExternalWorkerPrompt(task: string, context = ''): string {
  return [
    task.trim(),
    context.trim() ? `\n## Context\n${context.trim()}` : '',
    `\n## Worker contract\n${WORKER_JSON_CONTRACT_PROMPT}`,
  ].filter(Boolean).join('\n');
}

function existingCommand(candidates: string[], fallback: string): string {
  for (const candidate of candidates) {
    if ((candidate.includes('/') || candidate.includes('\\')) && existsSync(candidate)) return candidate;
  }
  return fallback;
}

function homeFromEnv(env: NodeJS.ProcessEnv): string | undefined {
  return env.HOME || env.USERPROFILE;
}

function resolveOpenCodeCommand(env: NodeJS.ProcessEnv): string {
  if (env.OPENCODE_BIN) return env.OPENCODE_BIN;
  const home = homeFromEnv(env);
  if (process.platform === 'win32') {
    return existingCommand([
      home ? join(home, '.opencode', 'bin', 'opencode.exe') : '',
      home ? join(home, '.opencode', 'bin', 'opencode.cmd') : '',
    ], 'opencode.cmd');
  }
  return 'opencode';
}

function resolveClaudeCommand(env: NodeJS.ProcessEnv): string {
  if (env.CLAUDE_CODE_BIN) return env.CLAUDE_CODE_BIN;
  return process.platform === 'win32' ? 'claude.cmd' : 'claude';
}

function claudeAllowedToolsForRole(role: ExternalWorkerRole): string[] {
  switch (inferExternalWorkerCraftRole(role) || role) {
    case 'ui_executor':
      return ['Read', 'Edit', 'Bash(npm run typecheck)', 'Bash(npm run lint*)'];
    case 'diff_surgeon':
      return ['Read', 'Edit', 'Bash(npm run typecheck)', 'Bash(npx tsc *)'];
    case 'test_repair':
      return ['Read', 'Edit', 'Bash(npm test *)', 'Bash(npm run test*)', 'Bash(npm run typecheck)'];
    case 'pr_reviewer_craft':
      return ['Read', 'Bash(git diff *)', 'Bash(git status *)'];
    default:
      return ['Read', 'Edit'];
  }
}

export function buildExternalWorkerCommand(batch: ExternalWorkerBatch, prompt: string, env: NodeJS.ProcessEnv = process.env): ExternalWorkerCommand {
  if (batch.tool === 'claude-code') {
    return {
      command: resolveClaudeCommand(env),
      args: [
        '-p', prompt,
        '--max-turns', '8',
        '--allowedTools', ...claudeAllowedToolsForRole(batch.role),
      ],
      env: {
        ...env,
        ANTHROPIC_DEFAULT_OPUS_MODEL: batch.model,
        ANTHROPIC_DEFAULT_SONNET_MODEL: batch.model,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: batch.model,
      },
    };
  }

  const dir = env.OPENCODE_CWD || process.cwd();
  // ponytail: skip --model for edit tasks — OpenCode default model has full tool access
  // Upgrade path: use --model only when confirmed model supports Edit tool
  return {
    command: resolveOpenCodeCommand(env),
    args: ['run', '--dir', dir, prompt],
    env: { ...env },
  };
}

function workerRunEnv(input: Pick<ExternalWorkerRunInput, 'workerBaseDir' | 'runId' | 'cwd' | 'batch'>, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const workerBaseDir = input.workerBaseDir
    || (input.runId ? join(input.cwd, '.hermes', 'runs', input.runId, 'external-workers', input.batch.id) : undefined);
  if (!workerBaseDir) return env;
  const dataDir = join(workerBaseDir, 'data');
  const cacheDir = join(workerBaseDir, 'cache');
  const tmpDir = join(workerBaseDir, 'tmp');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(cacheDir, { recursive: true });
  mkdirSync(tmpDir, { recursive: true });
  return {
    ...env,
    XDG_DATA_HOME: dataDir,
    XDG_CACHE_HOME: cacheDir,
    TMPDIR: tmpDir,
    TMP: tmpDir,
    TEMP: tmpDir,
  };
}

function tail(value: unknown, max = 2000): string {
  return String(value || '').slice(-max);
}

function workerSpawnOptions(input: Pick<ExternalWorkerRunInput, 'cwd' | 'timeoutMs'>, env: NodeJS.ProcessEnv) {
  return {
    cwd: input.cwd,
    env,
    timeout: input.timeoutMs || 300_000,
    encoding: 'utf8' as BufferEncoding,
    shell: false,
  };
}

function evidenceFromResult(input: Pick<ExternalWorkerRunInput, 'batch'>, command: string, args: string[], started: number, result: RunnerResult): ExternalWorkerEvidence {
  const stdout = tail(result.stdout);
  const stderr = tail(result.stderr || result.error?.message || '');
  const combined = [result.stdout, result.stderr].filter(Boolean).join('\n');
  let parsed = parseWorkerContract(stdout, input.batch.role);
  if (!parsed.ok && stderr) {
    parsed = parseWorkerContract(combined, input.batch.role);
  }
  return {
    batch: input.batch,
    command,
    args: args.map((arg, index) => index === args.length - 1 ? '[prompt]' : arg),
    exitCode: result.status,
    durationMs: Date.now() - started,
    stdoutTail: stdout,
    stderrTail: stderr,
    parsed,
  };
}

function spawnAsync(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number; encoding: BufferEncoding; shell: boolean }): Promise<RunnerResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, shell: options.shell, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const timer = setTimeout(() => child.kill('SIGTERM'), options.timeout);
    child.stdout.on('data', (chunk) => stdout.push(Buffer.from(chunk)));
    child.stderr.on('data', (chunk) => stderr.push(Buffer.from(chunk)));
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ status: 1, stdout: Buffer.concat(stdout).toString(options.encoding), stderr: Buffer.concat(stderr).toString(options.encoding), error });
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout: Buffer.concat(stdout).toString(options.encoding), stderr: Buffer.concat(stderr).toString(options.encoding) });
    });
  });
}

export function runExternalWorkerBatch(input: ExternalWorkerRunInput): ExternalWorkerEvidence {
  const started = Date.now();
  const prompt = buildExternalWorkerPrompt(input.task, input.context || '');
  const env = workerRunEnv(input, { ...(input.env || process.env) });
  const built = buildExternalWorkerCommand(input.batch, prompt, env);
  const runner = input.runner || ((command, args, options) => spawnSync(command, args, options));
  const result = runner(built.command, built.args, workerSpawnOptions(input, built.env));
  return evidenceFromResult(input, built.command, built.args, started, result);
}

export async function runExternalWorkerBatchAsync(input: Omit<ExternalWorkerRunInput, 'runner'> & { runner?: ExternalWorkerAsyncRunner }): Promise<ExternalWorkerEvidence> {
  const started = Date.now();
  const prompt = buildExternalWorkerPrompt(input.task, input.context || '');
  const env = workerRunEnv(input, { ...(input.env || process.env) });
  const built = buildExternalWorkerCommand(input.batch, prompt, env);
  const runner = input.runner || spawnAsync;
  const result = await runner(built.command, built.args, workerSpawnOptions(input, built.env));
  return evidenceFromResult(input, built.command, built.args, started, result);
}

export function summarizeExternalWorkerEvidence(evidence: ExternalWorkerEvidence[]): string {
  return evidence.map((item) => {
    const parsed = item.parsed.ok ? `parsed=${item.parsed.contract.verdict}/${item.parsed.contract.confidence}` : `parse_error=${item.parsed.reason}`;
    return `${item.batch.id} tool=${item.batch.tool} model=${item.batch.model} exit=${item.exitCode} ${parsed}`;
  }).join('\n');
}

export type DiffPatch = {
  path: string;
  oldString: string;
  newString: string;
};

export type EditThenDiffResult = {
  evidence: ExternalWorkerEvidence;
  patches: DiffPatch[];
  diffRaw: string;
  filesChanged: string[];
};

export type ReadOnlyEvidenceResult = {
  evidence: ExternalWorkerEvidence;
  clean: boolean;
  skipped: boolean;
  reason?: string;
  statusBefore: string;
  statusAfter: string;
  content: string;
};

function gitStatusPorcelain(cwd: string): string {
  try {
    return execSync('git status --porcelain', { cwd, encoding: 'utf8', timeout: 5000 }).trim();
  } catch {
    return 'git_status_unavailable';
  }
}

export function buildReadOnlyEvidencePrompt(task: string, context = ''): string {
  return [
    'Read-only evidence gathering only. Do not edit, create, delete, move, stage, commit, or mutate files.',
    'Allowed actions: read files, search text, inspect git status/log/diff, run safe read-only listing/search commands.',
    'Return concise evidence with file paths and line refs when possible. Do not propose patches.',
    '',
    '## Task',
    task.trim(),
    context.trim() ? `\n## Existing context\n${context.trim()}` : '',
  ].filter(Boolean).join('\n');
}

function parseGitDiffToPatches(diffOutput: string, allowedFiles: string[]): DiffPatch[] {
  const patches: DiffPatch[] = [];
  const allowedSet = new Set(allowedFiles.map(f => f.replace(/\\/g, '/')));
  const fileSections = diffOutput.split(/^diff --git /m).filter(Boolean);

  for (const section of fileSections) {
    const headerMatch = section.match(/^a\/(.+?) b\/(.+?)$/m);
    if (!headerMatch) continue;
    const filePath = headerMatch[2].replace(/\\/g, '/');
    if (allowedSet.size > 0 && !allowedSet.has(filePath)) continue;

    const hunks = section.split(/^@@/m).slice(1);
    for (const hunk of hunks) {
      const lines = hunk.split('\n');
      const oldLines: string[] = [];
      const newLines: string[] = [];
      for (const line of lines.slice(1)) {
        if (line.startsWith('-') && !line.startsWith('---')) {
          oldLines.push(line.slice(1));
        } else if (line.startsWith('+') && !line.startsWith('+++')) {
          newLines.push(line.slice(1));
        } else if (!line.startsWith('\\')) {
          oldLines.push(line.slice(1) || line);
          newLines.push(line.slice(1) || line);
        }
      }
      if (oldLines.length || newLines.length) {
        patches.push({
          path: filePath,
          oldString: oldLines.join('\n'),
          newString: newLines.join('\n'),
        });
      }
    }
  }
  return patches;
}

export function buildEditTaskPrompt(task: string, allowedFiles: string[]): string {
  return [
    task.trim(),
    '',
    '## Allowed files',
    allowedFiles.map(f => `- ${f}`).join('\n'),
    '',
    '## Instructions',
    'Edit the files directly to complete the task. Only modify files in the allowed list.',
    'Do NOT output JSON. Just make the edits.',
  ].join('\n');
}

export async function runEditThenDiff(input: {
  batch: ExternalWorkerBatch;
  task: string;
  allowedFiles: string[];
  cwd: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}): Promise<EditThenDiffResult> {
  const started = Date.now();
  const prompt = buildEditTaskPrompt(input.task, input.allowedFiles);
  const baseEnv = { ...(input.env || process.env), OPENCODE_CWD: input.cwd };
  const env = workerRunEnv({ ...input, runId: `edit_${Date.now()}` }, baseEnv);
  const built = buildExternalWorkerCommand(input.batch, prompt, env);
  const result = await spawnAsync(built.command, built.args, workerSpawnOptions(input, built.env));
  const evidence = evidenceFromResult(input, built.command, built.args, started, result);

  let diffRaw = '';
  let filesChanged: string[] = [];
  let patches: DiffPatch[] = [];

  try {
    diffRaw = execSync('git diff --no-color', { cwd: input.cwd, encoding: 'utf8', timeout: 10000 });
    const statusOut = execSync('git diff --name-only', { cwd: input.cwd, encoding: 'utf8', timeout: 5000 });
    const allowedSet = new Set(input.allowedFiles.map((f) => f.replace(/\\/g, '/')));
    filesChanged = statusOut
      .split('\n')
      .map(s => s.trim())
      .filter(Boolean)
      .filter((file) => allowedSet.has(file.replace(/\\/g, '/')));
    patches = parseGitDiffToPatches(diffRaw, input.allowedFiles);
  } catch {
    // git not available or no changes
  }

  return { evidence, patches, diffRaw, filesChanged };
}

export async function runReadOnlyEvidenceWorker(input: {
  batch: ExternalWorkerBatch;
  task: string;
  context?: string;
  cwd: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  runId?: string;
  runner?: ExternalWorkerAsyncRunner;
}): Promise<ReadOnlyEvidenceResult> {
  const statusBefore = gitStatusPorcelain(input.cwd);
  if (statusBefore) {
    const emptyEvidence = evidenceFromResult(input, 'none', [], Date.now(), { status: 0, stdout: '', stderr: '' });
    return { evidence: emptyEvidence, clean: false, skipped: true, reason: 'working_tree_not_clean', statusBefore, statusAfter: statusBefore, content: '' };
  }
  const started = Date.now();
  const prompt = buildReadOnlyEvidencePrompt(input.task, input.context || '');
  const baseEnv = { ...(input.env || process.env), OPENCODE_CWD: input.cwd };
  const env = workerRunEnv({ ...input, runId: input.runId || `readonly_${Date.now()}` }, baseEnv);
  const built = buildExternalWorkerCommand(input.batch, prompt, env);
  const runner = input.runner || spawnAsync;
  const result = await runner(built.command, built.args, workerSpawnOptions(input, built.env));
  const evidence = evidenceFromResult(input, built.command, built.args, started, result);
  const statusAfter = gitStatusPorcelain(input.cwd);
  const clean = !statusAfter;
  return {
    evidence,
    clean,
    skipped: false,
    reason: clean ? undefined : 'worker_modified_working_tree',
    statusBefore,
    statusAfter,
    content: tail(result.stdout, 6000),
  };
}
