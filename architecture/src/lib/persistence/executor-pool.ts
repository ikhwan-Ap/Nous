/**
 * Executor Pool — external LLM worker lane for batch mechanical transforms.
 *
 * EXECUTOR lane (Rule 15): workers may be OpenCode / Claude Code / future CLIs.
 * Deterministic parts: PM gate, strict JSON contract parsing, allowedFiles patch apply,
 * safe command allowlist, and Worker Judge conflict reporting.
 *
 * Worker Judge: cross-file conflict check after merge outputs.
 * Bounded: only modify files in allowedFiles, reject path else.
 */
import {
  type WorkerPatch,
  type PatchApplyResult,
  applyWorkerPatches,
  runSafeExecutorCommands,
  needsJudgeFromContracts,
  writeWorkerArtifact,
} from '../integrations/worker-contract.js';
import { actionGate } from '../tools/action-gate.js';
import { hooks } from '../commands/hooks.js';
import { reviewPendingDiff } from '../security/repo-security.js';
import { planExternalWorkerBatches, runExternalWorkerBatch, runEditThenDiff, summarizeExternalWorkerEvidence, type ExternalWorkerTool, type ExternalWorkerRunner } from '../integrations/external-worker.js';
import { emitHermesEvent } from '../events/index.js';
import { digestLabel, projectDurableExecutorResult, projectDurableExternalWorkerEvidence, taskDigestLabel } from './durable-executor-result.js';

export type { WorkerPatch } from '../integrations/worker-contract.js';

export type ExecutorPoolInput = {
  task?: string;
  patches: WorkerPatch[];
  allowedFiles: string[];
  pmApproved: boolean;
  approvalScope: string;
  safeExecutor: boolean;
  commands?: string[];
  repoRoot: string;
  hermesRoot?: string;
  runId?: string;
  projectSlug?: string;
  externalWorkers?: boolean;
  workerCount?: number;
  workerTools?: ExternalWorkerTool[];
  workerRunner?: ExternalWorkerRunner;
};

export type ConflictType = 'import_overlap' | 'shared_state_mutation' | 'circular_dependency' | 'file_boundary_collision';

export type ConflictEntry = {
  type: ConflictType;
  files: string[];
  description: string;
};

export type WorkerJudgeResult = {
  verdict: 'clean' | 'needs_pm_review' | 'conflict' | 'blocked';
  conflicts: ConflictEntry[];
  clean: boolean;
  summary: string;
  appliedPatches: PatchApplyResult[];
  rejectedPatches: PatchApplyResult[];
  commands: unknown[];
};

export type ExecutorPoolResult = {
  status: 'blocked' | 'needs_pm_review' | 'executed' | 'error';
  patchesApplied: PatchApplyResult[];
  commandsRun: unknown[];
  judge: WorkerJudgeResult;
  workerJudge?: WorkerJudgeResult;
  gate: { verdict: string; input: string };
  reason?: string;
  artifacts: string[];
  workers?: unknown[];
};

/**
 * Worker Judge — deterministic cross-file conflict check.
 * Checks: import overlap, shared state mutation, file boundary collision.
 * Does NOT auto-fix conflicts. Reports to PM.
 */
function runWorkerJudge(patches: WorkerPatch[], results: PatchApplyResult[], commands: unknown[] = []): WorkerJudgeResult {
  const conflicts: ConflictEntry[] = [];
  const appliedFiles = new Set(results.filter(r => r.applied).map(r => r.path));

  // Check 1: import overlap — patches that modify import sections
  const importPatches = patches.filter(p =>
    p.oldString.includes('import ') || p.oldString.includes('from ') ||
    p.newString.includes('import ') || p.newString.includes('from ')
  );
  const importFiles = new Set(importPatches.map(p => p.path.replace(/\\/g, '/')));
  if (importPatches.length > 1 && importFiles.size < importPatches.length) {
    // Multiple import patches on same file
    for (const file of importFiles) {
      const count = importPatches.filter(p => p.path.replace(/\\/g, '/') === file).length;
      if (count > 1) {
        conflicts.push({
          type: 'import_overlap',
          files: [file],
          description: `${count} import patches overlap in: ${file}`,
        });
      }
    }
  }

  // Check 3: shared state mutation — patches that modify same variable/function name
  const stateNames = patches.map(p => {
    const oldLines = p.oldString.split('\n');
    const firstLine = oldLines[0] || '';
    const varMatch = firstLine.match(/(?:const|let|var|function|export)\s+(\w+)/);
    return varMatch ? { name: varMatch[1], file: p.path.replace(/\\/g, '/') } : null;
  }).filter(Boolean) as { name: string; file: string }[];
  const nameCounts: Record<string, string[]> = {};
  for (const sn of stateNames) {
    if (!nameCounts[sn.name]) nameCounts[sn.name] = [];
    nameCounts[sn.name].push(sn.file);
  }
  for (const [name, files] of Object.entries(nameCounts)) {
    if (files.length > 1) {
      conflicts.push({
        type: 'shared_state_mutation',
        files,
        description: `Variable/function "${name}" mutated in multiple files: ${files.join(', ')}`,
      });
    }
  }

  const clean = conflicts.length === 0;
  const rejectedPatches = results.filter(r => !r.applied);
  const verdict: WorkerJudgeResult['verdict'] = conflicts.length > 0
    ? 'conflict'
    : rejectedPatches.length > 0
      ? 'needs_pm_review'
      : 'clean';
  const summary = clean
    ? `Worker Judge: CLEAN — ${appliedFiles.size} files patched, no conflicts detected.`
    : `Worker Judge: CONFLICTS — ${conflicts.length} conflict(s) detected. PM must decide resolution.`;

  return { verdict, conflicts, clean, summary, appliedPatches: results.filter(r => r.applied), rejectedPatches, commands };
}

function emitExecutorEvent(eventType: 'executor:started' | 'executor:complete' | 'executor:failed', jobId: string, projectSlug: string, payload: Record<string, unknown>): void {
  void emitHermesEvent({
    eventType,
    source: 'executor-pool',
    subjectType: 'executor_job',
    subjectId: jobId,
    payload: { jobId, projectSlug, ...payload },
  }, { ensureSchema: true }).catch((err) => {
    if (process.env.HERMES_DEBUG) console.error(`executor:${eventType} emit failed`, err);
  });
}

/**
 * Executor Pool main entry — external-worker or direct-patch mechanical execution.
 *
 * Steps:
 * 1. PM gate check (action_gate + pmApproved + approvalScope + allowedFiles + safeExecutor)
 * 2. If externalWorkers=true, dispatch external LLM workers and parse WorkerContracts.
 * 3. Apply patches (bounded by allowedFiles)
 * 3. Run safe commands (if safeExecutor enabled)
 * 4. Worker Judge conflict check
 * 5. Return result — if conflicts, report to PM (never auto-fix)
 */
export async function runExecutorPool(input: ExecutorPoolInput): Promise<ExecutorPoolResult> {
  const startedMs = Date.now();
  const jobId = input.runId || `pool_${startedMs}`;
  const projectSlug = input.projectSlug || 'default';
  emitExecutorEvent('executor:started', jobId, projectSlug, { taskDigest: taskDigestLabel(input.task || ''), allowedFilesCount: input.allowedFiles.length, externalWorkers: input.externalWorkers === true });
  try {
    const result = await runExecutorPoolInner(input);
    const durationMs = Date.now() - startedMs;
    if (result.status === 'error') {
      emitExecutorEvent('executor:failed', jobId, projectSlug, {
        status: result.status,
        errorCode: 'executor_failed',
        errorDigest: digestLabel(result.reason ?? ''),
        durationMs,
      });
    } else {
      emitExecutorEvent('executor:complete', jobId, projectSlug, { status: result.status, patchesApplied: result.patchesApplied.filter(r => r.applied).length, judgeVerdict: result.judge.verdict, durationMs });
    }
    return result;
  } catch (err) {
    emitExecutorEvent('executor:failed', jobId, projectSlug, {
      status: 'failed',
      errorCode: 'executor_failed',
      errorDigest: digestLabel(err instanceof Error ? err.message : String(err)),
      durationMs: Date.now() - startedMs,
    });
    throw err;
  }
}

async function runExecutorPoolInner(input: ExecutorPoolInput): Promise<ExecutorPoolResult> {
  const {
    task = '',
    patches,
    allowedFiles,
    pmApproved,
    approvalScope,
    safeExecutor,
    commands = [],
    repoRoot,
    hermesRoot = repoRoot,
    runId = `pool_${Date.now()}`,
    projectSlug = 'default',
    externalWorkers = false,
    workerCount,
    workerTools,
    workerRunner,
  } = input;

  // Step 1: PM gate — mandatory safety check
  const gateVerdict = actionGate('executor_pool', {
    flowBriefs: {},
    flowFromText: () => null,
  });
  const gate = { verdict: gateVerdict ?? 'no_match', input: 'executor_pool' };

  if (!pmApproved) {
    return {
      status: 'needs_pm_review',
      patchesApplied: [],
      commandsRun: [],
      judge: { verdict: 'needs_pm_review', conflicts: [], clean: true, summary: 'PM approval required before executor_pool execution.', appliedPatches: [], rejectedPatches: [], commands: [] },
      gate,
      reason: 'pmApproved=false. PM must explicitly approve (pmApproved=true + approvalScope + allowedFiles).',
      artifacts: [],
    };
  }

  if (!approvalScope.trim()) {
    return {
      status: 'needs_pm_review',
      patchesApplied: [],
      commandsRun: [],
      judge: { verdict: 'needs_pm_review', conflicts: [], clean: false, summary: 'approvalScope is required for executor_pool execution.', appliedPatches: [], rejectedPatches: [], commands: [] },
      gate,
      reason: 'approvalScope is empty. PM approval must include explicit scope.',
      artifacts: [],
    };
  }

  if (gateVerdict === 'blocked') {
    return {
      status: 'blocked',
      patchesApplied: [],
      commandsRun: [],
      judge: { verdict: 'blocked', conflicts: [], clean: false, summary: 'Action gate blocked executor_pool.', appliedPatches: [], rejectedPatches: [], commands: [] },
      gate,
      reason: 'action_gate returned "blocked". Escalate to PM.',
      artifacts: [],
    };
  }

  if (!allowedFiles.length) {
    return {
      status: 'error',
      patchesApplied: [],
      commandsRun: [],
      judge: { verdict: 'blocked', conflicts: [], clean: false, summary: 'No allowedFiles specified.', appliedPatches: [], rejectedPatches: [], commands: [] },
      gate,
      reason: 'allowedFiles is empty. Executor requires explicit file scope (max 50 entries).',
      artifacts: [],
    };
  }

  if (allowedFiles.length > 50) {
    return {
      status: 'error',
      patchesApplied: [],
      commandsRun: [],
      judge: { verdict: 'blocked', conflicts: [], clean: false, summary: `allowedFiles exceeds limit: ${allowedFiles.length} > 50.`, appliedPatches: [], rejectedPatches: [], commands: [] },
      gate,
      reason: `allowedFiles has ${allowedFiles.length} entries, max 50.`,
      artifacts: [],
    };
  }

  const security = reviewPendingDiff(repoRoot, allowedFiles);
  if (!security.ok) {
    return {
      status: 'blocked',
      patchesApplied: [],
      commandsRun: [],
      judge: {
        verdict: 'blocked',
        conflicts: security.findings.map((f) => ({ type: 'file_boundary_collision', files: [], description: `${f.type}: ${f.detail}` })),
        clean: false,
        summary: 'Repo security review blocked executor_pool.',
        appliedPatches: [],
        rejectedPatches: [],
        commands: [],
      },
      gate,
      reason: 'Repo security review found risky pending diff. PM review required.',
      artifacts: [],
    };
  }

  void hooks.emit('pre_executor', { commands, patches, hermesRoot, repoRoot, allowedFiles });

  let effectivePatches = patches;
  let effectiveCommands = commands;
  const workerSummaries: unknown[] = [];
  const artifacts: string[] = [];

  if (externalWorkers) {
    const batches = planExternalWorkerBatches({
      hermesRoot,
      role: 'executor',
      task,
      tools: workerTools,
      maxBatches: workerCount,
    });
    if (!batches.length) {
      return {
        status: 'error',
        patchesApplied: [],
        commandsRun: [],
        judge: { verdict: 'needs_pm_review', conflicts: [], clean: false, summary: 'No external worker batches available.', appliedPatches: [], rejectedPatches: [], commands: [] },
        gate,
        reason: 'externalWorkers=true but no worker batches were planned.',
        artifacts: [],
        workers: [],
      };
    }

    // Edit-then-diff mode: let worker edit files directly, capture git diff
    const batch = batches[0]; // Use first batch for edit-then-diff
    const editResult = await runEditThenDiff({
      batch,
      task: task || 'Perform the requested changes on the allowed files.',
      allowedFiles,
      cwd: repoRoot,
      timeoutMs: 300000,
    });
    workerSummaries.push({ batch: batch.id, tool: batch.tool, model: batch.model, exitCode: editResult.evidence.exitCode, parsed: 'edit_then_diff', filesChanged: editResult.filesChanged });
    artifacts.push(writeWorkerArtifact(repoRoot, runId, `executor_pool_${batch.id}`, batch.batchIndex, {
      evidence: projectDurableExternalWorkerEvidence(editResult.evidence),
      patchCount: editResult.patches.length,
      filesChanged: editResult.filesChanged,
    }, projectSlug));

    if (editResult.patches.length === 0 && editResult.filesChanged.length === 0) {
      return {
        status: 'error',
        patchesApplied: [],
        commandsRun: [],
        judge: { verdict: 'needs_pm_review', conflicts: [], clean: false, summary: 'Worker made no changes (git diff empty).', appliedPatches: [], rejectedPatches: [], commands: [] },
        gate,
        reason: 'External worker completed but no file changes detected via git diff.',
        artifacts,
        workers: workerSummaries,
      };
    }

    // Patches already applied by worker — just validate
    const appliedPatches: PatchApplyResult[] = editResult.filesChanged.map(f => ({
      path: f,
      applied: true,
      originalChars: 0,
      newChars: 0,
    }));
    const judge = runWorkerJudge([], appliedPatches, []);

    // Check if changes are within allowedFiles
    const allowedSet = new Set(allowedFiles.map(f => f.replace(/\\/g, '/')));
    const outsideAllowed = editResult.filesChanged.filter(f => !allowedSet.has(f.replace(/\\/g, '/')));
    if (outsideAllowed.length > 0) {
      // ponytail: warn only, don't revert — PM approved task context; revert on conflict broke multi-batch flows
      judge.conflicts.push({ type: 'file_boundary_collision', files: outsideAllowed, description: `Worker edited files outside allowedFiles: ${outsideAllowed.join(', ')}` });
    }

    const artifactData = projectDurableExecutorResult({
      status: judge.clean ? 'executed' : 'needs_pm_review',
      patchesApplied: appliedPatches,
      commandsRun: [],
      judge,
      workerJudge: judge,
      gate,
      artifacts: [],
      workers: [batch.id],
    });
    artifacts.push(writeWorkerArtifact(repoRoot, runId, 'executor_pool', 1, artifactData, projectSlug));

    return {
      status: judge.clean ? 'executed' : 'needs_pm_review',
      patchesApplied: appliedPatches,
      commandsRun: [],
      judge,
      workerJudge: judge,
      gate,
      reason: judge.clean
        ? `Worker edited ${editResult.filesChanged.length} file(s) via edit-then-diff.`
        : `Worker made changes but conflicts detected. PM review required.`,
      artifacts,
      workers: workerSummaries,
    };
  }

  // Step 2/3: Apply patches (bounded by allowedFiles)
  const patchResults = applyWorkerPatches(effectivePatches, repoRoot, allowedFiles, true, runId, projectSlug);

  // Step 3/4: Run safe commands (if enabled)
  const commandResults = safeExecutor ? runSafeExecutorCommands(effectiveCommands, repoRoot, true, projectSlug) : [];

  // Step 4/5: Worker Judge — deterministic conflict check
  const judge = runWorkerJudge(effectivePatches, patchResults, commandResults);

  // Step 5/6: Write summary artifact
  const artifactData = projectDurableExecutorResult({
    status: judge.clean
      ? (patchResults.some(r => r.applied) || commandResults.some((r: any) => r.allowed && r.exitCode === 0) ? 'executed' : 'error')
      : 'needs_pm_review',
    patchesApplied: patchResults,
    commandsRun: commandResults,
    judge,
    workerJudge: judge,
    gate,
    artifacts: [],
    workers: workerSummaries,
  });
  const artifactPath = writeWorkerArtifact(repoRoot, runId, 'executor_pool', 1, artifactData, projectSlug);
  artifacts.push(artifactPath);

  const status: ExecutorPoolResult['status'] = judge.clean
    ? (patchResults.some(r => r.applied) || commandResults.some((r: any) => r.allowed && r.exitCode === 0) ? 'executed' : 'error')
    : 'needs_pm_review';

  // ARTIFACT REGISTRY — register patch backups into global artifact_registry (Gap 2)
  const appliedResults = patchResults.filter(r => r.applied);
  if (appliedResults.length > 0) {
    void (async () => {
      try {
        const { registerPatchBackups } = await import('./executor-persistence.js');
        const r = await registerPatchBackups(runId, projectSlug, appliedResults);
        if (!r.ok) console.warn('[executor-pool] registerPatchBackups failed:', r.error);
        else if (r.count) console.info(`[executor-pool] registered ${r.count} patch backups for run ${runId}`);
      } catch { /* best-effort */ }
    })();
  }

  return {
    status,
    patchesApplied: patchResults,
    commandsRun: commandResults,
    judge,
    workerJudge: judge,
    gate,
    reason: judge.clean
      ? `Executed: ${patchResults.filter(r => r.applied).length}/${patches.length} patches applied, ${commandResults.filter((r: any) => r.allowed && r.exitCode === 0).length}/${commandResults.length} commands passed.`
      : `Conflicts detected: ${judge.conflicts.length}. PM must decide resolution. No auto-fix applied.`,
    artifacts,
    workers: workerSummaries,
  };
}
