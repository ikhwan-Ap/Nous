import { type CriticReport } from '../composer/critic.js';

export type StructuredOutput = {
  verdict: 'PASS' | 'FAIL' | 'BLOCKED' | 'NEEDS_PM_REVIEW';
  blockers: string[];
  non_blockers: string[];
  next_action: string;
  confidence: number;
  evidence: string[];
  critic_verdict?: string;
  task_id?: string;
  timestamp?: string;
};

export function validateStructuredOutput(output: unknown): { valid: boolean; errors: string[]; data?: StructuredOutput } {
  const errors: string[] = [];

  if (!output || typeof output !== 'object') {
    return { valid: false, errors: ['Output must be an object'] };
  }

  const data = output as Record<string, unknown>;

  // Check verdict
  if (!data.verdict || !['PASS', 'FAIL', 'BLOCKED', 'NEEDS_PM_REVIEW'].includes(data.verdict as string)) {
    errors.push('verdict must be one of: PASS, FAIL, BLOCKED, NEEDS_PM_REVIEW');
  }

  // Check blockers
  if (!Array.isArray(data.blockers)) {
    errors.push('blockers must be an array');
  }

  // Check non_blockers
  if (!Array.isArray(data.non_blockers)) {
    errors.push('non_blockers must be an array');
  }

  // Check next_action
  if (!data.next_action || typeof data.next_action !== 'string') {
    errors.push('next_action must be a non-empty string');
  }

  // Check confidence
  if (typeof data.confidence !== 'number' || data.confidence < 0 || data.confidence > 100) {
    errors.push('confidence must be a number between 0 and 100');
  }

  // Check evidence
  if (!Array.isArray(data.evidence)) {
    errors.push('evidence must be an array');
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    data: data as unknown as StructuredOutput,
  };
}

export function createStructuredOutput(
  verdict: StructuredOutput['verdict'],
  blockers: string[],
  non_blockers: string[],
  next_action: string,
  confidence: number,
  evidence: string[],
  criticReport?: CriticReport,
  task_id?: string
): StructuredOutput {
  return {
    verdict,
    blockers,
    non_blockers,
    next_action,
    confidence,
    evidence,
    critic_verdict: criticReport?.verdict,
    task_id,
    timestamp: new Date().toISOString(),
  };
}

export function formatStructuredOutput(output: StructuredOutput): string {
  const lines: string[] = [
    `=== STRUCTURED OUTPUT ===`,
    `Verdict: ${output.verdict}`,
    `Confidence: ${output.confidence}%`,
    `Task ID: ${output.task_id || 'N/A'}`,
    `Timestamp: ${output.timestamp || 'N/A'}`,
    '',
    `Blockers:`,
    ...(output.blockers.length > 0 ? output.blockers.map(b => `- ${b}`) : ['- None']),
    '',
    `Non-Blockers:`,
    ...(output.non_blockers.length > 0 ? output.non_blockers.map(n => `- ${n}`) : ['- None']),
    '',
    `Evidence:`,
    ...(output.evidence.length > 0 ? output.evidence.map(e => `- ${e}`) : ['- None']),
    '',
    `Next Action: ${output.next_action}`,
  ];

  if (output.critic_verdict) {
    lines.push('', `Critic Verdict: ${output.critic_verdict}`);
  }

  return lines.join('\n');
}

export function mergeStructuredOutputs(outputs: StructuredOutput[]): StructuredOutput {
  const blockers = new Set<string>();
  const nonBlockers = new Set<string>();
  const evidence = new Set<string>();
  let totalConfidence = 0;
  let passCount = 0;
  let failCount = 0;
  let blockedCount = 0;
  let needsReviewCount = 0;

  for (const output of outputs) {
    output.blockers.forEach(b => blockers.add(b));
    output.non_blockers.forEach(n => nonBlockers.add(n));
    output.evidence.forEach(e => evidence.add(e));
    totalConfidence += output.confidence;

    switch (output.verdict) {
      case 'PASS': passCount++; break;
      case 'FAIL': failCount++; break;
      case 'BLOCKED': blockedCount++; break;
      case 'NEEDS_PM_REVIEW': needsReviewCount++; break;
    }
  }

  // Determine merged verdict
  let verdict: StructuredOutput['verdict'];
  if (failCount > 0 || blockedCount > 0) {
    verdict = 'BLOCKED';
  } else if (needsReviewCount > 0) {
    verdict = 'NEEDS_PM_REVIEW';
  } else {
    verdict = 'PASS';
  }

  return {
    verdict,
    blockers: Array.from(blockers),
    non_blockers: Array.from(nonBlockers),
    next_action: outputs[0]?.next_action || 'PM review required',
    confidence: outputs.length > 0 ? Math.round(totalConfidence / outputs.length) : 0,
    evidence: Array.from(evidence),
    timestamp: new Date().toISOString(),
  };
}