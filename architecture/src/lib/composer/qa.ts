import { type TaskChecklist } from '../tools/task-router.js';

export type SmokeTestResult = {
  id: number;
  step: string;
  status: 'PASS' | 'FAIL' | 'PENDING' | 'BLOCKED';
  detail: string;
  owner: string;
  timestamp: string;
};

export type SmokeTestSuite = {
  taskId: string;
  results: SmokeTestResult[];
  overall: 'PASS' | 'FAIL' | 'PENDING';
  passedCount: number;
  failedCount: number;
  pendingCount: number;
  blockedCount: number;
};

export function runSmokeTests(checklist: TaskChecklist[], taskId: string): SmokeTestSuite {
  const results: SmokeTestResult[] = [];
  let passedCount = 0;
  let failedCount = 0;
  let pendingCount = 0;
  let blockedCount = 0;

  for (const item of checklist) {
    let result: SmokeTestResult;

    if (item.status === 'completed') {
      result = {
        id: item.id,
        step: item.step,
        status: 'PASS',
        detail: `${item.step} completed successfully`,
        owner: item.owner,
        timestamp: new Date().toISOString(),
      };
      passedCount++;
    } else if (item.status === 'failed') {
      result = {
        id: item.id,
        step: item.step,
        status: 'FAIL',
        detail: `${item.step} failed`,
        owner: item.owner,
        timestamp: new Date().toISOString(),
      };
      failedCount++;
    } else if (item.owner === 'executor') {
      result = {
        id: item.id,
        step: item.step,
        status: 'BLOCKED',
        detail: 'P-003: Executor role is blocked',
        owner: item.owner,
        timestamp: new Date().toISOString(),
      };
      blockedCount++;
    } else {
      result = {
        id: item.id,
        step: item.step,
        status: 'PENDING',
        detail: `${item.step} is pending`,
        owner: item.owner,
        timestamp: new Date().toISOString(),
      };
      pendingCount++;
    }

    results.push(result);
  }

  // Determine overall status
  let overall: SmokeTestSuite['overall'];
  if (failedCount > 0) {
    overall = 'FAIL';
  } else if (pendingCount > 0 || blockedCount > 0) {
    overall = 'PENDING';
  } else {
    overall = 'PASS';
  }

  return {
    taskId,
    results,
    overall,
    passedCount,
    failedCount,
    pendingCount,
    blockedCount,
  };
}

export function formatSmokeTestResults(suite: SmokeTestSuite): string {
  const lines: string[] = [
    `=== SMOKE TEST RESULTS ===`,
    `Task: ${suite.taskId}`,
    `Overall: ${suite.overall}`,
    '',
    `Summary: ${suite.passedCount} passed, ${suite.failedCount} failed, ${suite.pendingCount} pending, ${suite.blockedCount} blocked`,
    '',
    `Results:`,
  ];

  for (const result of suite.results) {
    const statusEmoji = result.status === 'PASS' ? '✓' : result.status === 'FAIL' ? '✗' : result.status === 'BLOCKED' ? '⛔' : '⏳';
    lines.push(`${statusEmoji} [${result.status}] ${result.step} (${result.owner})`);
    if (result.detail) {
      lines.push(`  ${result.detail}`);
    }
  }

  return lines.join('\n');
}
