import assert from 'node:assert/strict';
import {
  ORIENTATION_INCLUSION_REASONS,
  compileOrientation,
  type CompiledOrientation,
  type OrientationCompileInput,
  type OrientationCompileResult,
  type OrientationInclusionReason,
  type OrientationPriority,
  type OrientationRecordInput,
} from '../orientation-compiler.js';

export const PROJECT_ID = 'project-lifecycle-id';
export const OTHER_PROJECT_ID = 'other-project-id';
export const SOURCE_STATE = 'sha256:' + 'a'.repeat(64);

export let digestSeed = 0;
/** Distinct lowercase sha256-shaped record digests, stable per call sequence. */
export function nextDigest(): string {
  digestSeed += 1;
  return digestSeed.toString(16).padStart(64, '0');
}

export function rec(
  overrides: Partial<OrientationRecordInput> & { recordId: string; priority: OrientationPriority },
  projectId?: string,
): OrientationRecordInput {
  return {
    projectId: projectId ?? PROJECT_ID,
    version: 1,
    digest: nextDigest(),
    authorityClass: 'lifecycle_state',
    inclusionReasons: ['active_task'],
    ...overrides,
  };
}

export function input(overrides: Partial<OrientationCompileInput> = {}): OrientationCompileInput {
  return {
    projectId: PROJECT_ID,
    purpose: 'orientation',
    sourceStateDigest: SOURCE_STATE,
    records: [rec({ recordId: 'plan_active', priority: 'P0' })],
    ...overrides,
  };
}

export function ok(result: OrientationCompileResult): CompiledOrientation {
  assert.equal(result.ok, true, `expected a compiled orientation, got ${JSON.stringify(result)}`);
  assert.ok(result.ok);
  return result.value;
}

export function failure(result: OrientationCompileResult): { code: string; errors: readonly unknown[] } {
  assert.equal(result.ok, false, `expected a refusal, got ${JSON.stringify(result)}`);
  assert.ok(!result.ok);
  // No partial success: a refusal never carries a compiled body.
  assert.equal(Object.hasOwn(result, 'value'), false, 'a refusal must not carry a value');
  return result;
}

export function incomplete(result: OrientationCompileResult): void {
  assert.equal(failure(result).code, 'context_incomplete');
}

/** The canonical order is the vocabulary's own declaration order. */
export function canonicalReasons(
  reasons: readonly OrientationInclusionReason[],
): OrientationInclusionReason[] {
  const unique = new Set(reasons);
  return ORIENTATION_INCLUSION_REASONS.filter((reason) => unique.has(reason));
}

export function compileWithReasons(reasons: readonly OrientationInclusionReason[]): CompiledOrientation {
  return ok(compileOrientation(input({
    records: [rec({ recordId: 'plan_active', priority: 'P0', digest: '1a'.repeat(32), inclusionReasons: reasons })],
  })));
}