import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  DEPENDENCY_AGGREGATE_DIGEST_FIELDS,
  DEPENDENCY_AGGREGATE_EDGE_MAX,
  DEPENDENCY_AGGREGATE_VALIDITY_EDGE_TYPES,
  deriveDependencyAggregateDigest,
  type DependencyAggregateDigestInput,
  type DependencyAggregateEdge,
} from '../dependency-aggregate-digest.js';

const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);
const DIGEST_C = 'c'.repeat(64);

function edge(
  overrides: Partial<DependencyAggregateEdge> = {},
): DependencyAggregateEdge {
  return {
    dependencyId: 'artifact-1',
    dependencyVersion: 1,
    dependencyDigest: DIGEST_A,
    edgeType: 'derived_from',
    ...overrides,
  };
}

function input(
  overrides: Partial<DependencyAggregateDigestInput> = {},
): DependencyAggregateDigestInput {
  return {
    dependencies: [edge()],
    parserVersion: 'parser/v1',
    selectorVersion: 'selector/v1',
    runnerVersion: 'runner/v1',
    inspectorVersion: 'inspector/v1',
    sanitizerVersion: 'sanitizer/v1',
    contractVersion: 'evidence/v1',
    ...overrides,
  };
}

function digestOf(
  overrides: Partial<DependencyAggregateDigestInput> = {},
): string {
  const result = deriveDependencyAggregateDigest(input(overrides));
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.ok ? result.value.digest : '';
}

test('derives lowercase sha256 from one explicit canonical pre-image', () => {
  const result = deriveDependencyAggregateDigest(input());
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;

  assert.match(result.value.digest, /^[0-9a-f]{64}$/);
  assert.equal(
    result.value.digest,
    createHash('sha256').update(result.value.canonical, 'utf8').digest('hex'),
  );
  const parsed = JSON.parse(result.value.canonical) as unknown[];
  assert.equal(parsed.length, DEPENDENCY_AGGREGATE_DIGEST_FIELDS.length);
});

test('freezes the closed validity vocabulary and excludes inverse navigation', () => {
  assert.ok(Object.isFrozen(DEPENDENCY_AGGREGATE_DIGEST_FIELDS));
  assert.ok(Object.isFrozen(DEPENDENCY_AGGREGATE_VALIDITY_EDGE_TYPES));
  assert.deepEqual([...DEPENDENCY_AGGREGATE_VALIDITY_EDGE_TYPES], [
    'derived_from',
    'supports',
    'governed_by',
    'verified_by',
    'depends_on',
    'supersedes',
    'corrects',
    'invalidates',
  ]);

  assert.equal(
    deriveDependencyAggregateDigest(input({
      dependencies: [edge({ edgeType: 'referenced_by' as DependencyAggregateEdge['edgeType'] })],
    })).ok,
    false,
  );
});

test('is order independent only after sorting complete dependency identity', () => {
  const first = edge();
  const second = edge({
    dependencyId: 'claim-2',
    dependencyVersion: 4,
    dependencyDigest: DIGEST_B,
    edgeType: 'supports',
  });
  assert.equal(
    digestOf({ dependencies: [first, second] }),
    digestOf({ dependencies: [second, first] }),
  );
});

test('every dependency identity and tool-contract version changes the digest', () => {
  const base = digestOf();
  const changed: Array<[string, Partial<DependencyAggregateDigestInput>]> = [
    ['dependency identity', { dependencies: [edge({ dependencyId: 'artifact-2' })] }],
    ['dependency version', { dependencies: [edge({ dependencyVersion: 2 })] }],
    ['dependency digest', { dependencies: [edge({ dependencyDigest: DIGEST_C })] }],
    ['edge type', { dependencies: [edge({ edgeType: 'depends_on' })] }],
    ['parser version', { parserVersion: 'parser/v2' }],
    ['selector version', { selectorVersion: 'selector/v2' }],
    ['runner version', { runnerVersion: 'runner/v2' }],
    ['inspector version', { inspectorVersion: 'inspector/v2' }],
    ['sanitizer version', { sanitizerVersion: 'sanitizer/v2' }],
    ['contract version', { contractVersion: 'evidence/v2' }],
  ];

  for (const [label, override] of changed) {
    assert.notEqual(digestOf(override), base, label);
  }
});

test('rejects empty, duplicate, malformed, sparse, and unbounded edge sets', () => {
  const sparse = new Array<DependencyAggregateEdge>(2);
  sparse[0] = edge();
  const cases: Array<[string, DependencyAggregateDigestInput]> = [
    ['empty', input({ dependencies: [] })],
    ['duplicate', input({ dependencies: [edge(), edge()] })],
    ['bad id', input({ dependencies: [edge({ dependencyId: '../other' })] })],
    ['bad version', input({ dependencies: [edge({ dependencyVersion: 1.5 })] })],
    ['bad digest', input({ dependencies: [edge({ dependencyDigest: 'A'.repeat(64) })] })],
    ['sparse', input({ dependencies: sparse })],
    [
      'unbounded',
      input({
        dependencies: Array.from(
          { length: DEPENDENCY_AGGREGATE_EDGE_MAX + 1 },
          (_, index) => edge({ dependencyId: `artifact-${index}` }),
        ),
      }),
    ],
  ];

  for (const [label, candidate] of cases) {
    assert.equal(deriveDependencyAggregateDigest(candidate).ok, false, label);
  }
});

test('rejects malformed version labels and ignores arbitrary untrusted extras', () => {
  for (const field of [
    'parserVersion',
    'selectorVersion',
    'runnerVersion',
    'inspectorVersion',
    'sanitizerVersion',
    'contractVersion',
  ] as const) {
    assert.equal(
      deriveDependencyAggregateDigest(input({ [field]: 'bad version' })).ok,
      false,
      field,
    );
  }

  const withExtras = deriveDependencyAggregateDigest({
    ...input(),
    prompt: 'secret prompt',
    transcript: 'raw transcript',
    model: 'claude-opus',
  } as DependencyAggregateDigestInput);
  assert.equal(withExtras.ok, true, JSON.stringify(withExtras));
  if (!withExtras.ok) return;
  assert.equal(withExtras.value.digest, digestOf());
  assert.doesNotMatch(withExtras.value.canonical, /secret|transcript|claude/i);
});

test('snapshots caller-owned input once, fails closed on proxies, and never mutates', () => {
  let dependencyReads = 0;
  const dependencies = [
    edge({ dependencyId: 'z' }),
    edge({ dependencyId: 'a' }),
  ];
  const candidate = {
    ...input(),
    get dependencies() {
      dependencyReads += 1;
      return dependencyReads === 1 ? dependencies : [edge({ dependencyId: 'swapped' })];
    },
  } as DependencyAggregateDigestInput;
  const before = JSON.stringify(dependencies);

  assert.equal(deriveDependencyAggregateDigest(candidate).ok, true);
  assert.equal(dependencyReads, 1);
  assert.equal(JSON.stringify(dependencies), before);

  assert.equal(
    deriveDependencyAggregateDigest(input({
      dependencies: new Proxy([edge()], {}),
    })).ok,
    false,
  );
});
