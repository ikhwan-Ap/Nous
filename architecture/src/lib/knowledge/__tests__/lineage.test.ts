import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLineagePlan } from '../lineage.js';

const DIGEST = 'a'.repeat(64);

function correctionInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    projectId: 'project-1',
    reasonCode: 'evidence_corrected',
    operations: [{
      kind: 'correction',
      predecessorId: 'record-1',
      successorId: 'record-2',
      sourcePointer: 'git://repo-1/commit/abcdef1',
      sourceDigest: DIGEST,
    }],
    ...overrides,
  };
}

test('builds one non-ratified correction intent with a deterministic identity', () => {
  const result = buildLineagePlan(correctionInput());

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.ratified, false);
  assert.equal(result.value.operations[0]?.kind, 'correction');
  assert.match(result.value.planId, /^k3lp_[0-9a-f]{32}$/);
  assert.match(result.value.planDigest, /^[0-9a-f]{64}$/);
});

test('rejects URI-wrapped POSIX paths in a git pointer', () => {
  const result = buildLineagePlan(correctionInput({
    operations: [{
      kind: 'correction',
      predecessorId: 'record-1',
      successorId: 'record-2',
      sourcePointer: 'git:///home/runner/work/repo',
      sourceDigest: DIGEST,
    }],
  }));

  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.errors[0]?.code, 'K3_POINTER_INVALID');
});

test('rejects URI-wrapped Windows paths in a git pointer', () => {
  const result = buildLineagePlan(correctionInput({
    operations: [{
      kind: 'correction',
      predecessorId: 'record-1',
      successorId: 'record-2',
      sourcePointer: 'git://C:/Users/runner/repo',
      sourceDigest: DIGEST,
    }],
  }));

  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.errors[0]?.code, 'K3_POINTER_INVALID');
});

test('rejects an array that defines its own iterator before snapshotting entries', () => {
  const operations = [{
    kind: 'correction',
    predecessorId: 'record-1',
    successorId: 'record-2',
    sourcePointer: 'git://repo-1/commit/abcdef1',
    sourceDigest: DIGEST,
  }];
  Object.defineProperty(operations, Symbol.iterator, {
    value: function* () { while (true) yield this[0]; },
    enumerable: false,
  });

  const result = buildLineagePlan(correctionInput({ operations }));

  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.errors[0]?.code, 'K3_ARRAY_UNSAFE');
});

test('rejects a custom iterator inherited from an array subclass', () => {
  class IteratingArray extends Array<Record<string, unknown>> {}
  Object.defineProperty(IteratingArray.prototype, Symbol.iterator, {
    value: function* (this: IteratingArray) {
      while (true) yield this[0]!;
    },
  });
  const operations = new IteratingArray({
    kind: 'correction',
    predecessorId: 'record-1',
    successorId: 'record-2',
    sourcePointer: 'git://repo-1/commit/abcdef1',
    sourceDigest: DIGEST,
  });

  const result = buildLineagePlan(correctionInput({ operations }));

  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.errors[0]?.code, 'K3_ARRAY_UNSAFE');
});

test('rejects a getter-backed operation kind without reading it', () => {
  let kindReads = 0;
  const operation = {
    get kind() {
      kindReads += 1;
      return 'correction';
    },
    predecessorId: 'record-1',
    successorId: 'record-2',
    sourcePointer: 'git://repo-1/commit/abcdef1',
    sourceDigest: DIGEST,
  };

  const result = buildLineagePlan(correctionInput({ operations: [operation] }));

  assert.equal(result.ok, false);
  assert.equal(kindReads, 0);
  if (!result.ok) assert.equal(result.errors[0]?.code, 'K3_FIELD_UNREADABLE');
});

test('does not expose caller-owned nested arrays in an accepted plan', () => {
  const predecessorIds = ['record-a', 'record-b'];
  const result = buildLineagePlan({
    projectId: 'project-1',
    reasonCode: 'records_consolidated',
    operations: [{
      kind: 'merge',
      predecessorIds,
      successorId: 'record-c',
      sourcePointer: 'nous://project-1/checkpoint-1',
      sourceDigest: DIGEST,
    }],
  });

  assert.equal(result.ok, true);
  predecessorIds[0] = 'record-z';
  if (result.ok && result.value.operations[0]?.kind === 'merge') {
    assert.deepEqual(result.value.operations[0].predecessorIds, ['record-a', 'record-b']);
  }
});

test('bounds an array before an indexed snapshot', () => {
  const operations = Array.from({ length: 65 }, () => ({
    kind: 'revocation',
    recordId: 'record-1',
    sourcePointer: 'artifact://artifact-1/version-1',
    sourceDigest: DIGEST,
  }));

  const result = buildLineagePlan(correctionInput({ operations }));

  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.errors[0]?.code, 'K3_OPERATION_COUNT_EXCEEDED');
});

test('detaches reasonCode and caller values exactly once before plan construction', () => {
  let reasonReads = 0;
  let predecessorReads = 0;
  const input: Record<string, unknown> = {
    projectId: 'project-1',
    get reasonCode() {
      reasonReads += 1;
      return reasonReads === 1 ? 'evidence_corrected' : 'revived_after_validation';
    },
    operations: [{
      kind: 'correction',
      get predecessorId() {
        predecessorReads += 1;
        return predecessorReads === 1 ? 'record-1' : 'record-2';
      },
      successorId: 'record-2',
      sourcePointer: 'git://repo-1/commit/abcdef1',
      sourceDigest: DIGEST,
    }],
  };

  const result = buildLineagePlan(input);

  assert.equal(result.ok, true);
  assert.equal(reasonReads, 1);
  assert.equal(predecessorReads, 1);
  if (result.ok) {
    assert.equal(result.value.reasonCode, 'evidence_corrected');
    const operation = result.value.operations[0];
    assert.ok(operation && (operation.kind === 'correction' || operation.kind === 'supersession'));
    assert.equal(operation.predecessorId, 'record-1');
  }
});

test('is order-independent for logically equivalent merge sources', () => {
  const one = buildLineagePlan({
    projectId: 'project-1',
    reasonCode: 'records_consolidated',
    operations: [{
      kind: 'merge',
      predecessorIds: ['record-b', 'record-a'],
      successorId: 'record-c',
      sourcePointer: 'nous://project-1/checkpoint-1',
      sourceDigest: DIGEST,
    }],
  });
  const two = buildLineagePlan({
    projectId: 'project-1',
    reasonCode: 'records_consolidated',
    operations: [{
      kind: 'merge',
      predecessorIds: ['record-a', 'record-b'],
      successorId: 'record-c',
      sourcePointer: 'nous://project-1/checkpoint-1',
      sourceDigest: DIGEST,
    }],
  });

  assert.equal(one.ok, true);
  assert.equal(two.ok, true);
  if (one.ok && two.ok) {
    assert.equal(one.value.planId, two.value.planId);
    assert.equal(one.value.planDigest, two.value.planDigest);
  }
});

test('preserves all predecessor history and rejects revival plus a lineage cycle', () => {
  const result = buildLineagePlan({
    projectId: 'project-1',
    reasonCode: 'records_consolidated',
    operations: [
      {
        kind: 'supersession',
        predecessorId: 'record-a',
        successorId: 'record-b',
        sourcePointer: 'nous://project-1/checkpoint-1',
        sourceDigest: DIGEST,
      },
      {
        kind: 'supersession',
        predecessorId: 'record-b',
        successorId: 'record-a',
        sourcePointer: 'nous://project-1/checkpoint-1',
        sourceDigest: DIGEST,
      },
    ],
  });

  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.errors[0]?.code, 'K3_LINEAGE_CYCLE');
});

test('rejects a successor that is already historical as a predecessor', () => {
  const result = buildLineagePlan({
    projectId: 'project-1',
    reasonCode: 'evidence_corrected',
    operations: [
      {
        kind: 'supersession',
        predecessorId: 'record-a',
        successorId: 'record-b',
        sourcePointer: 'nous://project-1/checkpoint-1',
        sourceDigest: DIGEST,
      },
      {
        kind: 'correction',
        predecessorId: 'record-c',
        successorId: 'record-a',
        sourcePointer: 'nous://project-1/checkpoint-1',
        sourceDigest: DIGEST,
      },
    ],
  });

  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.errors[0]?.code, 'K3_REVIVAL_FORBIDDEN');
});

test('supports split and revocation as intent only with history retained', () => {
  const result = buildLineagePlan({
    projectId: 'project-1',
    reasonCode: 'scope_decomposed',
    operations: [
      {
        kind: 'split',
        predecessorId: 'record-a',
        successorIds: ['record-b', 'record-c'],
        sourcePointer: 'artifact://artifact-1/version-1',
        sourceDigest: DIGEST,
      },
      {
        kind: 'revocation',
        recordId: 'record-d',
        sourcePointer: 'artifact://artifact-1/version-1',
        sourceDigest: DIGEST,
      },
    ],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.ratified, false);
  assert.deepEqual(result.value.operations.map((operation) => operation.kind), ['revocation', 'split']);
  assert.deepEqual(result.value.history, ['record-a', 'record-b', 'record-c', 'record-d']);
});
