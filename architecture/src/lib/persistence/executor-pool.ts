/**
 * Executor pool execution is quarantined.
 * Types remain so HTTP route modules typecheck until Capsule C lands.
 */
import type { PatchApplyResult } from '../integrations/worker-contract.js';

export type { WorkerPatch } from '../integrations/worker-contract.js';

export type ExecutorPoolResult = {
  status: 'blocked' | 'needs_pm_review' | 'executed' | 'error';
  patchesApplied: PatchApplyResult[];
  commandsRun: unknown[];
  judge: {
    verdict: 'clean' | 'needs_pm_review' | 'conflict' | 'blocked';
    conflicts: Array<{ type: string; files: string[]; description: string }>;
    clean: boolean;
    summary: string;
    appliedPatches: PatchApplyResult[];
    rejectedPatches: PatchApplyResult[];
    commands: unknown[];
  };
  workerJudge?: ExecutorPoolResult['judge'];
  gate: { verdict: string; input: string };
  reason?: string;
  artifacts: string[];
  workers?: unknown[];
};
