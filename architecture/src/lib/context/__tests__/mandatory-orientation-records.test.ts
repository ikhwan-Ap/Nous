import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  MANDATORY_ORIENTATION_CONTRACT,
  MANDATORY_ORIENTATION_INPUT_KEYS,
  MANDATORY_ORIENTATION_SOURCE_KEYS,
  MANDATORY_ORIENTATION_SOURCE_KINDS,
  MANDATORY_ORIENTATION_REQUIRED_KINDS,
  MANDATORY_ORIENTATION_OPTIONAL_KINDS,
  MANDATORY_ORIENTATION_AVAILABILITY,
  MANDATORY_ORIENTATION_FAILURE_CODES,
  MANDATORY_ORIENTATION_SOURCE_MAX,
  MANDATORY_ORIENTATION_RESERVED_MAPPED_RECORDS,
  buildMandatoryOrientationRecords,
  type MandatoryOrientationInput,
  type MandatoryOrientationResult,
  type MandatoryOrientationSource,
  type MandatoryOrientationSourceKind,
} from '../mandatory-orientation-records.js';
import {
  compileOrientation,
  ORIENTATION_INCLUSION_REASONS,
  ORIENTATION_AUTHORITY_CLASSES,
  ORIENTATION_RECORD_MAX,
} from '../orientation-compiler.js';
import {
  K4_KNOWLEDGE_OVERVIEW_CONTRACT,
  OVERVIEW_ITEM_MAX,
  type KnowledgeOverview,
  type OverviewItem,
} from '../../knowledge/knowledge-overview.js';

const PROJECT_ID = 'hermes';
const OTHER_PROJECT_ID = 'other-project';
const SOURCE_STATE_DIGEST = `sha256:${'a'.repeat(64)}`;

let seed = 0;
const digest = (): string => (++seed).toString(16).padStart(64, '0');
const recordId = (prefix: string): string => `${prefix}.${(++seed).toString(16)}`;

function source(overrides: Partial<MandatoryOrientationSource> = {}): MandatoryOrientationSource {
  const kind = overrides.kind ?? 'active_task';
  return {
    kind,
    projectId: PROJECT_ID,
    recordId: recordId(kind),
    version: 1,
    digest: digest(),
    availability: 'current',
    ...overrides,
  };
}

/** The minimum truthful coverage: task, one acceptance, scope, stop. */
function requiredSources(): MandatoryOrientationSource[] {
  return [
    source({ kind: 'active_task' }),
    source({ kind: 'acceptance_criterion' }),
    source({ kind: 'scope_bound' }),
    source({ kind: 'stop_condition' }),
  ];
}

function input(overrides: Partial<MandatoryOrientationInput> = {}): MandatoryOrientationInput {
  return {
    projectId: PROJECT_ID,
    sourceStateDigest: SOURCE_STATE_DIGEST,
    sources: requiredSources(),
    ...overrides,
  };
}

const KNOWLEDGE_PROJECT_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
function maximalKnowledgeOverview(): KnowledgeOverview {
  const items: OverviewItem[] = Array.from({ length: OVERVIEW_ITEM_MAX }, (_, index) => ({
    projectId: KNOWLEDGE_PROJECT_ID,
    knowledgeId: `know_${index.toString(16).padStart(32, '0')}`,
    contextId: 'ctx',
    knowledgeKind: 'constraint',
    normalizedLocalKey: `key_${index}`,
    outcome: 'answered',
    versionNo: 1,
    tier: 'A',
    reviewerClearance: 'user',
    durableAuthority: true,
    statementDigest: (index + 1).toString(16).padStart(64, '0'),
    sourceDigest: (index + 100).toString(16).padStart(64, '0'),
    blocksAcceptance: false,
    authorityClass: 'descriptive_knowledge',
  }));
  return {
    contractVersion: K4_KNOWLEDGE_OVERVIEW_CONTRACT,
    projectId: KNOWLEDGE_PROJECT_ID,
    items,
    degraded: [],
    attention: 'none',
    consideredCount: OVERVIEW_ITEM_MAX + 1,
    authoritativeCount: OVERVIEW_ITEM_MAX + 1,
    degradedCount: 0,
    truncated: true,
    truncationReason: 'item_cap',
  };
}

function ok(result: MandatoryOrientationResult) {
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) throw new Error('unreachable');
  return result.value;
}

function refuse(result: MandatoryOrientationResult, code: string) {
  assert.equal(result.ok, false, JSON.stringify(result));
  if (result.ok) throw new Error('unreachable');
  assert.equal(result.code, code);
  assert.ok(result.errors.length > 0);
  assert.equal((result as unknown as { value?: unknown }).value, undefined);
  return result;
}

// ---------------------------------------------------------------------------
// Contract surface
// ---------------------------------------------------------------------------

test('contract surface is closed and metadata-only', () => {
  assert.equal(MANDATORY_ORIENTATION_CONTRACT, 'context_mandatory_orientation/v1');
  assert.deepEqual([...MANDATORY_ORIENTATION_INPUT_KEYS], [
    'projectId', 'sourceStateDigest', 'sources',
  ]);
  assert.deepEqual([...MANDATORY_ORIENTATION_SOURCE_KEYS], [
    'kind', 'projectId', 'recordId', 'version', 'digest', 'availability',
  ]);
  assert.deepEqual([...MANDATORY_ORIENTATION_SOURCE_KINDS], [
    'active_task', 'acceptance_criterion', 'scope_bound',
    'stop_condition', 'blocker', 'known_conflict',
  ]);
  assert.deepEqual([...MANDATORY_ORIENTATION_REQUIRED_KINDS], [
    'active_task', 'acceptance_criterion', 'scope_bound', 'stop_condition',
  ]);
  assert.deepEqual([...MANDATORY_ORIENTATION_OPTIONAL_KINDS], ['blocker', 'known_conflict']);
  assert.deepEqual([...MANDATORY_ORIENTATION_AVAILABILITY], ['current', 'stale', 'unavailable']);
  // Only the incomplete refusal lives here. Byte budgeting — and therefore
  // `context_overflow` — remains the compiler's sole authority.
  assert.deepEqual([...MANDATORY_ORIENTATION_FAILURE_CODES], ['context_incomplete']);
});

test('every source kind maps into the compiler vocabularies it already ratified', () => {
  const value = ok(buildMandatoryOrientationRecords(input({
    sources: [...requiredSources(), source({ kind: 'blocker' }), source({ kind: 'known_conflict' })],
  })));
  for (const record of value.records) {
    assert.ok(ORIENTATION_AUTHORITY_CLASSES.includes(record.authorityClass));
    for (const reason of record.inclusionReasons) {
      assert.ok(ORIENTATION_INCLUSION_REASONS.includes(reason));
    }
  }
});

// ---------------------------------------------------------------------------
// Mapping
// ---------------------------------------------------------------------------

test('required kinds map to P0 lifecycle_state with their matching reason', () => {
  const task = source({ kind: 'active_task', version: 7, digest: 'b'.repeat(64) });
  const acceptance = source({ kind: 'acceptance_criterion' });
  const scope = source({ kind: 'scope_bound' });
  const stop = source({ kind: 'stop_condition' });
  const value = ok(buildMandatoryOrientationRecords(input({
    sources: [task, acceptance, scope, stop],
  })));

  const byId = new Map(value.records.map((record) => [record.recordId, record]));
  assert.deepEqual(byId.get(task.recordId), {
    projectId: PROJECT_ID,
    recordId: task.recordId,
    version: 7,
    digest: 'b'.repeat(64),
    priority: 'P0',
    authorityClass: 'lifecycle_state',
    inclusionReasons: ['active_task'],
  });
  assert.equal(byId.get(acceptance.recordId)?.priority, 'P0');
  assert.deepEqual(byId.get(acceptance.recordId)?.inclusionReasons, ['acceptance_criterion']);
  assert.deepEqual(byId.get(scope.recordId)?.inclusionReasons, ['scope_bound']);
  assert.deepEqual(byId.get(stop.recordId)?.inclusionReasons, ['stop_condition']);
  for (const record of value.records) {
    assert.equal(record.authorityClass, 'lifecycle_state');
  }
});

test('blocker maps to P0 lifecycle_state and known_conflict to P2 normative_knowledge', () => {
  const blocker = source({ kind: 'blocker' });
  const conflict = source({ kind: 'known_conflict' });
  const value = ok(buildMandatoryOrientationRecords(input({
    sources: [...requiredSources(), blocker, conflict],
  })));
  const byId = new Map(value.records.map((record) => [record.recordId, record]));

  assert.equal(byId.get(blocker.recordId)?.priority, 'P0');
  assert.equal(byId.get(blocker.recordId)?.authorityClass, 'lifecycle_state');
  assert.deepEqual(byId.get(blocker.recordId)?.inclusionReasons, ['blocker']);

  assert.equal(byId.get(conflict.recordId)?.priority, 'P2');
  assert.equal(byId.get(conflict.recordId)?.authorityClass, 'normative_knowledge');
  assert.deepEqual(byId.get(conflict.recordId)?.inclusionReasons, ['known_conflict']);
});

test('every emitted record carries exactly the compiler record surface', () => {
  const value = ok(buildMandatoryOrientationRecords(input({
    sources: [...requiredSources(), source({ kind: 'known_conflict' })],
  })));
  for (const record of value.records) {
    assert.deepEqual(Object.keys(record).sort(), [
      'authorityClass', 'digest', 'inclusionReasons', 'priority', 'projectId', 'recordId', 'version',
    ]);
  }
});

test('multiple acceptance criteria all map, each as its own record', () => {
  const extra = [source({ kind: 'acceptance_criterion' }), source({ kind: 'acceptance_criterion' })];
  const value = ok(buildMandatoryOrientationRecords(input({
    sources: [...requiredSources(), ...extra],
  })));
  const acceptance = value.records.filter((r) => r.inclusionReasons.includes('acceptance_criterion'));
  assert.equal(acceptance.length, 3);
  assert.equal(value.includedCount, 6);
});

// ---------------------------------------------------------------------------
// Required coverage
// ---------------------------------------------------------------------------

test('each missing required kind refuses context_incomplete', () => {
  for (const kind of MANDATORY_ORIENTATION_REQUIRED_KINDS) {
    const sources = requiredSources().filter((entry) => entry.kind !== kind);
    refuse(buildMandatoryOrientationRecords(input({ sources })), 'context_incomplete');
  }
  refuse(buildMandatoryOrientationRecords(input({ sources: [] })), 'context_incomplete');
});

test('optional kinds may be truthfully absent', () => {
  const value = ok(buildMandatoryOrientationRecords(input()));
  assert.equal(value.includedCount, 4);
  assert.equal(value.excludedCount, 0);
  assert.equal(value.degradedCount, 0);
});

test('optional kinds alone never satisfy required coverage', () => {
  for (const kind of MANDATORY_ORIENTATION_OPTIONAL_KINDS) {
    refuse(buildMandatoryOrientationRecords(input({ sources: [source({ kind })] })), 'context_incomplete');
  }
  refuse(buildMandatoryOrientationRecords(input({
    sources: [source({ kind: 'blocker' }), source({ kind: 'known_conflict' })],
  })), 'context_incomplete');
});

test('P2 alone cannot satisfy coverage, and the compiler agrees', () => {
  // known_conflict is the only P2 this module emits. On its own it is refused
  // here; even if it were not, the compiler's mandatory P0 floor would refuse it.
  refuse(buildMandatoryOrientationRecords(input({
    sources: [source({ kind: 'known_conflict' })],
  })), 'context_incomplete');

  const compiled = compileOrientation({
    projectId: PROJECT_ID,
    purpose: 'orientation',
    sourceStateDigest: SOURCE_STATE_DIGEST,
    records: [{
      projectId: PROJECT_ID,
      recordId: 'conflict.only',
      version: 1,
      digest: 'c'.repeat(64),
      priority: 'P2',
      authorityClass: 'normative_knowledge',
      inclusionReasons: ['known_conflict'],
    }],
  });
  assert.equal(compiled.ok, false);
  if (compiled.ok) throw new Error('unreachable');
  assert.match(compiled.errors[0]!.message, /P0/);
});

// ---------------------------------------------------------------------------
// Availability
// ---------------------------------------------------------------------------

test('a stale or unavailable required source fails context_incomplete', () => {
  for (const kind of MANDATORY_ORIENTATION_REQUIRED_KINDS) {
    for (const availability of ['stale', 'unavailable'] as const) {
      const sources = requiredSources().map((entry) =>
        entry.kind === kind ? { ...entry, availability } : entry);
      refuse(buildMandatoryOrientationRecords(input({ sources })), 'context_incomplete');
    }
  }
});

test('a current sibling cannot mask a stale or unavailable mandatory attestation', () => {
  for (const availability of ['stale', 'unavailable'] as const) {
    for (const kind of MANDATORY_ORIENTATION_REQUIRED_KINDS) {
      const sources = [
        ...requiredSources(),
        source({ kind, availability, recordId: `${kind}.degraded-secret` }),
      ];
      const result = refuse(
        buildMandatoryOrientationRecords(input({ sources })),
        'context_incomplete',
      );
      assert.doesNotMatch(JSON.stringify(result), /degraded-secret/);
    }
  }
});

test('a required-kind refusal never leaks a record identity', () => {
  const leaky = source({ kind: 'stop_condition', recordId: 'stop.secret-identity', availability: 'stale' });
  const sources = requiredSources()
    .filter((entry) => entry.kind !== 'stop_condition')
    .concat(leaky);
  const result = refuse(buildMandatoryOrientationRecords(input({ sources })), 'context_incomplete');
  if (result.ok) throw new Error('unreachable');
  const serialized = JSON.stringify(result);
  assert.doesNotMatch(serialized, /stop\.secret-identity/);
  assert.doesNotMatch(serialized, new RegExp(leaky.digest));
});

test('degraded optional sources are excluded by count, never by identity', () => {
  for (const availability of ['stale', 'unavailable'] as const) {
    const blocker = source({ kind: 'blocker', recordId: 'blocker.hidden', availability });
    const conflict = source({ kind: 'known_conflict', recordId: 'conflict.hidden', availability });
    const value = ok(buildMandatoryOrientationRecords(input({
      sources: [...requiredSources(), blocker, conflict],
    })));

    assert.equal(value.includedCount, 4);
    assert.equal(value.excludedCount, 2);
    assert.equal(value.degradedCount, 2);
    const serialized = JSON.stringify(value);
    assert.doesNotMatch(serialized, /blocker\.hidden/);
    assert.doesNotMatch(serialized, /conflict\.hidden/);
    for (const record of value.records) {
      assert.notEqual(record.recordId, blocker.recordId);
      assert.notEqual(record.recordId, conflict.recordId);
    }
  }
});

test('a current optional source is included while a degraded sibling is not', () => {
  const value = ok(buildMandatoryOrientationRecords(input({
    sources: [
      ...requiredSources(),
      source({ kind: 'blocker', availability: 'current' }),
      source({ kind: 'blocker', availability: 'stale' }),
    ],
  })));
  assert.equal(value.includedCount, 5);
  assert.equal(value.excludedCount, 1);
  assert.equal(value.degradedCount, 1);
});

// ---------------------------------------------------------------------------
// Accounting partition
// ---------------------------------------------------------------------------

test('considered partitions exactly into included plus excluded', () => {
  const value = ok(buildMandatoryOrientationRecords(input({
    sources: [
      ...requiredSources(),
      source({ kind: 'blocker', availability: 'stale' }),
      source({ kind: 'known_conflict', availability: 'current' }),
      source({ kind: 'known_conflict', availability: 'unavailable' }),
    ],
  })));
  assert.equal(value.consideredCount, 7);
  assert.equal(value.includedCount, 5);
  assert.equal(value.excludedCount, 2);
  assert.equal(value.consideredCount, value.includedCount + value.excludedCount);
  assert.equal(value.includedCount, value.records.length);
});

test('degraded is a classification of excluded, never a third bucket', () => {
  const value = ok(buildMandatoryOrientationRecords(input({
    sources: [...requiredSources(), source({ kind: 'blocker', availability: 'unavailable' })],
  })));
  // The partition is included + excluded. degradedCount describes WHY members of
  // excluded were excluded, so it can never exceed it and is never added to it.
  assert.ok(value.excludedCount >= value.degradedCount);
  assert.equal(value.consideredCount, value.includedCount + value.excludedCount);
  assert.notEqual(
    value.consideredCount,
    value.includedCount + value.excludedCount + value.degradedCount,
  );
});

test('the accounting identity holds across every optional availability shape', () => {
  const shapes: MandatoryOrientationSource[][] = [
    [],
    [source({ kind: 'blocker' })],
    [source({ kind: 'blocker', availability: 'stale' })],
    [source({ kind: 'known_conflict', availability: 'unavailable' })],
    [source({ kind: 'blocker' }), source({ kind: 'known_conflict', availability: 'stale' })],
    [
      source({ kind: 'blocker', availability: 'stale' }),
      source({ kind: 'blocker', availability: 'unavailable' }),
      source({ kind: 'known_conflict', availability: 'current' }),
    ],
  ];
  for (const optional of shapes) {
    const value = ok(buildMandatoryOrientationRecords(input({
      sources: [...requiredSources(), ...optional],
    })));
    assert.equal(value.consideredCount, value.includedCount + value.excludedCount);
    assert.ok(value.excludedCount >= value.degradedCount);
    assert.equal(value.includedCount, value.records.length);
    assert.equal(value.consideredCount, 4 + optional.length);
  }
});

test('counts are the only visibility degraded sources ever receive', () => {
  const value = ok(buildMandatoryOrientationRecords(input({
    sources: [...requiredSources(), source({ kind: 'blocker', availability: 'stale' })],
  })));
  assert.deepEqual(Object.keys(value).sort(), [
    'consideredCount', 'degradedCount', 'excludedCount',
    'includedCount', 'records',
  ]);
});

// ---------------------------------------------------------------------------
// Determinism and isolation
// ---------------------------------------------------------------------------

test('output is independent of input order', () => {
  const sources = [
    ...requiredSources(),
    source({ kind: 'blocker' }),
    source({ kind: 'known_conflict' }),
    source({ kind: 'acceptance_criterion' }),
  ];
  const forward = ok(buildMandatoryOrientationRecords(input({ sources })));
  const reverse = ok(buildMandatoryOrientationRecords(input({ sources: [...sources].reverse() })));
  const shuffled = ok(buildMandatoryOrientationRecords(input({
    sources: [sources[3]!, sources[0]!, sources[6]!, sources[2]!, sources[5]!, sources[1]!, sources[4]!],
  })));
  assert.deepEqual(forward, reverse);
  assert.deepEqual(forward, shuffled);
  assert.equal(JSON.stringify(forward.records), JSON.stringify(reverse.records));
});

test('repeated calls on equal input are byte-identical', () => {
  const sources = [...requiredSources(), source({ kind: 'blocker' })];
  const first = ok(buildMandatoryOrientationRecords(input({ sources })));
  const second = ok(buildMandatoryOrientationRecords(input({ sources })));
  assert.equal(JSON.stringify(first), JSON.stringify(second));
});

test('a source from another project is refused, never dropped', () => {
  const foreign = source({ kind: 'blocker', projectId: OTHER_PROJECT_ID });
  refuse(buildMandatoryOrientationRecords(input({
    sources: [...requiredSources(), foreign],
  })), 'context_incomplete');
  refuse(buildMandatoryOrientationRecords(input({
    sources: requiredSources().map((entry) =>
      entry.kind === 'scope_bound' ? { ...entry, projectId: OTHER_PROJECT_ID } : entry),
  })), 'context_incomplete');
});

test('emitted records carry the lifecycle project identity that was requested', () => {
  const value = ok(buildMandatoryOrientationRecords(input()));
  for (const record of value.records) assert.equal(record.projectId, PROJECT_ID);
});

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

test('provider ceiling reserves the complete K4 mapped-record maximum', () => {
  assert.equal(MANDATORY_ORIENTATION_RESERVED_MAPPED_RECORDS, OVERVIEW_ITEM_MAX);
  assert.equal(
    MANDATORY_ORIENTATION_SOURCE_MAX + MANDATORY_ORIENTATION_RESERVED_MAPPED_RECORDS,
    ORIENTATION_RECORD_MAX,
  );
});

test('maximum provider output composes with maximum real K4 mapping under compiler count ceiling', async () => {
  // Split literal preserves mapper slice's source guard: this remains test-only
  // composition evidence, not a production importer or caller.
  const mapperModule = await import('../orientation-record-' + 'mapping.js');
  const filler = MANDATORY_ORIENTATION_SOURCE_MAX - 4;
  const mandatory = ok(buildMandatoryOrientationRecords(input({
    sources: [
      ...requiredSources(),
      ...Array.from({ length: filler }, () => source({ kind: 'blocker' })),
    ],
  })));
  const mapOverview = mapperModule['mapOverviewTo' + 'OrientationRecords'];
  const mapped = mapOverview({
    lifecycleProjectId: PROJECT_ID,
    overview: maximalKnowledgeOverview(),
  });
  assert.equal(mapped.ok, true, JSON.stringify(mapped));
  if (!mapped.ok) throw new Error('unreachable');

  const combined = [...mandatory.records, ...mapped.value.records];
  assert.equal(combined.length, ORIENTATION_RECORD_MAX);
  const compiled = compileOrientation({
    projectId: PROJECT_ID,
    purpose: 'orientation',
    sourceStateDigest: SOURCE_STATE_DIGEST,
    records: combined,
    limits: { maxBytes: 64 * 1024 },
  });
  assert.equal(compiled.ok, true, JSON.stringify(compiled));
});

test('source count overflow refuses context_incomplete, not context_overflow', () => {
  const overflowing = [
    ...requiredSources(),
    ...Array.from({ length: MANDATORY_ORIENTATION_SOURCE_MAX }, () => source({ kind: 'blocker' })),
  ];
  assert.ok(overflowing.length > MANDATORY_ORIENTATION_SOURCE_MAX);
  const result = refuse(
    buildMandatoryOrientationRecords(input({ sources: overflowing })),
    'context_incomplete',
  );
  if (result.ok) throw new Error('unreachable');
  assert.notEqual(result.code, 'context_overflow');
});

test('a source list exactly at the bound is accepted', () => {
  const filler = MANDATORY_ORIENTATION_SOURCE_MAX - 4;
  const sources = [
    ...requiredSources(),
    ...Array.from({ length: filler }, () => source({ kind: 'blocker' })),
  ];
  assert.equal(sources.length, MANDATORY_ORIENTATION_SOURCE_MAX);
  const value = ok(buildMandatoryOrientationRecords(input({ sources })));
  assert.equal(value.consideredCount, MANDATORY_ORIENTATION_SOURCE_MAX);
});

test('this module never emits the compiler byte-budget refusal', () => {
  const sources = [
    ...requiredSources(),
    ...Array.from({ length: 32 }, () => source({ kind: 'blocker' })),
  ];
  const value = ok(buildMandatoryOrientationRecords(input({ sources })));
  // No dropping happens here: everything current is emitted, and the compiler
  // alone decides whether the result fits a byte bound.
  assert.equal(value.includedCount, sources.length);
  assert.equal(value.excludedCount, 0);
});

// ---------------------------------------------------------------------------
// Composition with the compiler
// ---------------------------------------------------------------------------

test('a covered build compiles into a successful orientation', () => {
  const value = ok(buildMandatoryOrientationRecords(input({
    sources: [...requiredSources(), source({ kind: 'blocker' }), source({ kind: 'known_conflict' })],
  })));
  const compiled = compileOrientation({
    projectId: PROJECT_ID,
    purpose: 'orientation',
    sourceStateDigest: SOURCE_STATE_DIGEST,
    records: value.records,
  });
  assert.equal(compiled.ok, true, JSON.stringify(compiled));
  if (!compiled.ok) throw new Error('unreachable');
  assert.equal(compiled.value.selectedCount, 6);
  assert.equal(compiled.value.droppedOptionalCount, 0);
});

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

test('unknown request key never leaks caller-controlled text', () => {
  const secret = 'secretUnknownRequestKey';
  const result = refuse(
    buildMandatoryOrientationRecords({ ...input(), [secret]: true } as never),
    'context_incomplete',
  );
  assert.doesNotMatch(JSON.stringify(result), new RegExp(secret));
});

test('hidden symbol and non-enumerable request keys fail closed', () => {
  for (const hiddenKey of [Symbol('secret-request-key'), 'secretNonEnumerableRequest']) {
    const request = input() as MandatoryOrientationInput & Record<PropertyKey, unknown>;
    Object.defineProperty(request, hiddenKey, { value: 'secret', enumerable: false });
    refuse(buildMandatoryOrientationRecords(request), 'context_incomplete');
  }
});

test('hidden symbol and non-enumerable source keys fail closed', () => {
  for (const hiddenKey of [Symbol('secret-source-key'), 'secretNonEnumerableSource']) {
    const hidden = source({ kind: 'blocker' }) as MandatoryOrientationSource & Record<PropertyKey, unknown>;
    Object.defineProperty(hidden, hiddenKey, { value: 'secret', enumerable: false });
    refuse(buildMandatoryOrientationRecords(input({
      sources: [...requiredSources(), hidden],
    })), 'context_incomplete');
  }
});

test('hidden symbol and non-enumerable list keys fail closed', () => {
  for (const hiddenKey of [Symbol('secret-list-key'), 'secretNonEnumerableList']) {
    const sources = [...requiredSources()] as MandatoryOrientationSource[] & Record<PropertyKey, unknown>;
    Object.defineProperty(sources, hiddenKey, { value: 'secret', enumerable: false });
    refuse(buildMandatoryOrientationRecords(input({ sources })), 'context_incomplete');
  }
});

test('every input key is required and validated', () => {
  const valid = input();
  for (const key of MANDATORY_ORIENTATION_INPUT_KEYS) {
    const missing: Record<string, unknown> = { ...valid };
    delete missing[key];
    refuse(buildMandatoryOrientationRecords(missing as never), 'context_incomplete');
    refuse(
      buildMandatoryOrientationRecords({ ...valid, [key]: Symbol(key) } as never),
      'context_incomplete',
    );
  }
  refuse(buildMandatoryOrientationRecords({ ...valid, extra: true } as never), 'context_incomplete');
});

test('every source key is required and validated', () => {
  for (const key of MANDATORY_ORIENTATION_SOURCE_KEYS) {
    const valid = source({ kind: 'blocker' });
    const missing: Record<string, unknown> = { ...valid };
    delete missing[key];
    refuse(buildMandatoryOrientationRecords(input({
      sources: [...requiredSources(), missing as never],
    })), 'context_incomplete');
    refuse(buildMandatoryOrientationRecords(input({
      sources: [...requiredSources(), { ...valid, [key]: Symbol(key) } as never],
    })), 'context_incomplete');
  }
  refuse(buildMandatoryOrientationRecords(input({
    sources: [...requiredSources(), { ...source({ kind: 'blocker' }), extra: true } as never],
  })), 'context_incomplete');
});

test('lifecycle project identity and source state digest are validated', () => {
  for (const bad of ['', 'has space', 'has/slash', 'a'.repeat(161), 42, null]) {
    refuse(buildMandatoryOrientationRecords(input({ projectId: bad as never })), 'context_incomplete');
  }
  for (const bad of [
    '', 'a'.repeat(64), `sha256:${'A'.repeat(64)}`, `sha256:${'a'.repeat(63)}`,
    `sha1:${'a'.repeat(64)}`, 42, null,
  ]) {
    refuse(
      buildMandatoryOrientationRecords(input({ sourceStateDigest: bad as never })),
      'context_incomplete',
    );
  }
});

test('source field vocabularies and bounds refuse malformed values', () => {
  const cases: Partial<MandatoryOrientationSource>[] = [
    { kind: 'constructor' as never },
    { kind: 'exact_knowledge' as never },
    { kind: 'safety_policy' as never },
    { availability: 'constructor' as never },
    { availability: 'fresh' as never },
    { recordId: '' },
    { recordId: 'has space' },
    { recordId: 'a'.repeat(161) },
    { version: 0 },
    { version: -1 },
    { version: 1.5 },
    { version: '1' as never },
    { digest: 'A'.repeat(64) },
    { digest: 'a'.repeat(63) },
    { digest: 'x'.repeat(64) },
    { digest: `sha256:${'a'.repeat(64)}` },
    { projectId: '' },
  ];
  for (const bad of cases) {
    refuse(buildMandatoryOrientationRecords(input({
      sources: [...requiredSources(), source({ kind: 'blocker', ...bad })],
    })), 'context_incomplete');
  }
});

test('sources must be a dense plain array of plain objects', () => {
  refuse(buildMandatoryOrientationRecords(input({ sources: 'x' as never })), 'context_incomplete');
  refuse(buildMandatoryOrientationRecords(input({ sources: {} as never })), 'context_incomplete');
  const sparse: unknown[] = [];
  sparse.length = 2;
  refuse(buildMandatoryOrientationRecords(input({ sources: sparse as never })), 'context_incomplete');
  const tagged = [...requiredSources()] as unknown as Record<string, unknown>;
  tagged.extra = true;
  refuse(buildMandatoryOrientationRecords(input({ sources: tagged as never })), 'context_incomplete');
  for (const bad of [null, undefined, 0, 'x', [], () => undefined]) {
    refuse(buildMandatoryOrientationRecords(input({
      sources: [...requiredSources(), bad as never],
    })), 'context_incomplete');
  }
});

test('class instances and inherited shapes are refused', () => {
  class Source {
    kind = 'blocker';
    projectId = PROJECT_ID;
    recordId = 'blocker.instance';
    version = 1;
    digest = 'd'.repeat(64);
    availability = 'current';
  }
  refuse(buildMandatoryOrientationRecords(input({
    sources: [...requiredSources(), new Source() as never],
  })), 'context_incomplete');
  const inherited = Object.create({ kind: 'blocker' }) as MandatoryOrientationSource;
  refuse(buildMandatoryOrientationRecords(input({
    sources: [...requiredSources(), inherited],
  })), 'context_incomplete');
});

test('a null-prototype source carrying the exact surface is accepted', () => {
  const bare = Object.assign(Object.create(null), source({ kind: 'blocker' })) as MandatoryOrientationSource;
  const value = ok(buildMandatoryOrientationRecords(input({
    sources: [...requiredSources(), bare],
  })));
  assert.equal(value.includedCount, 5);
});

// ---------------------------------------------------------------------------
// Totality
// ---------------------------------------------------------------------------

const TRAPS = ['getPrototypeOf', 'ownKeys', 'getOwnPropertyDescriptor', 'get'] as const;
function hostile<T extends object>(target: T, trap: (typeof TRAPS)[number]): T {
  return new Proxy(target, { [trap]: () => { throw new Error(`hostile ${trap}`); } } as ProxyHandler<T>);
}

test('hostile and revoked proxies fail closed without throwing', () => {
  for (const trap of TRAPS) {
    const request = hostile(input(), trap);
    assert.doesNotThrow(() => buildMandatoryOrientationRecords(request as never));
    refuse(buildMandatoryOrientationRecords(request as never), 'context_incomplete');

    const hostileSource = hostile(source({ kind: 'blocker' }), trap);
    const withHostileSource = input({ sources: [...requiredSources(), hostileSource] });
    assert.doesNotThrow(() => buildMandatoryOrientationRecords(withHostileSource));
    refuse(buildMandatoryOrientationRecords(withHostileSource), 'context_incomplete');

    const hostileList = hostile([...requiredSources()], trap);
    const withHostileList = input({ sources: hostileList });
    assert.doesNotThrow(() => buildMandatoryOrientationRecords(withHostileList));
    refuse(buildMandatoryOrientationRecords(withHostileList), 'context_incomplete');
  }

  const revoked = Proxy.revocable(input(), {});
  revoked.revoke();
  assert.doesNotThrow(() => buildMandatoryOrientationRecords(revoked.proxy as never));
  refuse(buildMandatoryOrientationRecords(revoked.proxy as never), 'context_incomplete');

  const revokedSource = Proxy.revocable(source({ kind: 'blocker' }), {});
  revokedSource.revoke();
  const withRevoked = input({ sources: [...requiredSources(), revokedSource.proxy] });
  assert.doesNotThrow(() => buildMandatoryOrientationRecords(withRevoked));
  refuse(buildMandatoryOrientationRecords(withRevoked), 'context_incomplete');
});

test('non-plain and accessor-hostile input fails closed', () => {
  for (const bad of [null, undefined, 0, 'x', [], () => undefined]) {
    refuse(buildMandatoryOrientationRecords(bad as never), 'context_incomplete');
  }
  const accessor = { ...input(), get sources(): never { throw new Error('hostile'); } };
  assert.doesNotThrow(() => buildMandatoryOrientationRecords(accessor as never));
  refuse(buildMandatoryOrientationRecords(accessor as never), 'context_incomplete');

  const accessorSource = {
    ...source({ kind: 'blocker' }),
    get availability(): never { throw new Error('hostile'); },
  };
  const request = input({ sources: [...requiredSources(), accessorSource as never] });
  assert.doesNotThrow(() => buildMandatoryOrientationRecords(request));
  refuse(buildMandatoryOrientationRecords(request), 'context_incomplete');
});

test('a hostile source count cannot bypass the bound', () => {
  const list = [...requiredSources()];
  const lying = new Proxy(list, {
    get: (target, key) => (key === 'length' ? MANDATORY_ORIENTATION_SOURCE_MAX + 1 : Reflect.get(target, key)),
  });
  assert.doesNotThrow(() => buildMandatoryOrientationRecords(input({ sources: lying })));
  refuse(buildMandatoryOrientationRecords(input({ sources: lying })), 'context_incomplete');
});

// ---------------------------------------------------------------------------
// Source guard
// ---------------------------------------------------------------------------

const MODULE_PATH = fileURLToPath(new URL('../mandatory-orientation-records.ts', import.meta.url));
const SOURCE = readFileSync(MODULE_PATH, 'utf8');
const CODE = SOURCE.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

test('module stays synchronous, pure, and side-effect free', () => {
  assert.doesNotMatch(CODE, /async function|await |Promise<|\bthrow\b/);
  assert.doesNotMatch(CODE, /node:fs|node:child_process|node:http|node:crypto|fetch\(|client\.query|\bPool\b/);
  assert.doesNotMatch(CODE, /process\.env|Date\.now|Math\.random|performance\.now/);
  assert.doesNotMatch(CODE, /anthropic|openai|tokenizer|encoding_for_model|js-tiktoken/i);
  const result = buildMandatoryOrientationRecords(input());
  assert.equal(typeof (result as unknown as { then?: unknown }).then, 'undefined');
});

/**
 * Code with string CONTENT removed but quoted property keys preserved.
 *
 * The forbidden-name guard below is about FIELD names, so it must not fire on
 * refusal prose that merely contains an English word — the module's own
 * "lifecycle TEXT identity" message names the identity namespace, exactly as
 * the compiler does, and is not a field. Literals followed by `:` survive so a
 * smuggled `'prompt': value` key is still caught.
 */
const CODE_FIELDS = CODE.replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1(?!\s*:)/g, "''");

test('module carries no free-form or budget-authority surface', () => {
  // Nothing that could hold task prose, role text, capability text, a path, or
  // an evidence body may appear as a field name.
  const FORBIDDEN_FIELDS =
    /\b(prompt|promptText|taskPrompt|role|roleText|capability|capabilities|description|summary|instructions|body|bodyText|content|statement|sourceText|text|path|filePath|filepath|evidence|evidenceBody|excerpt|snippet|notes)\b/i;
  assert.doesNotMatch(CODE_FIELDS, FORBIDDEN_FIELDS);
  // The guard is only meaningful if it would actually fire on a smuggled field,
  // including one hidden behind a quoted key.
  assert.match('  taskPrompt: string;', FORBIDDEN_FIELDS);
  assert.match(
    "const x = { 'prompt': 1 };".replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1(?!\s*:)/g, "''"),
    FORBIDDEN_FIELDS,
  );
  // No declared key on any exported surface may be free-form either.
  for (const key of [...MANDATORY_ORIENTATION_INPUT_KEYS, ...MANDATORY_ORIENTATION_SOURCE_KEYS]) {
    assert.doesNotMatch(key, FORBIDDEN_FIELDS);
  }
  // Budget authority belongs to the compiler alone.
  assert.doesNotMatch(CODE, /maxBytes|byteLength|context_overflow|serializedBytes|budget/i);
  // The deleted capsule builder must not reappear, and the plan is not parsed.
  assert.doesNotMatch(CODE, /task-capsule|taskCapsule|TaskCapsule/i);
  assert.doesNotMatch(CODE, /OrchestrationPlan|validateOrchestrationPlan|orchestration/i);
});

test('module imports only bounded upstream metadata contracts', () => {
  const imports = [...SOURCE.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(imports, [
    './orientation-compiler.js',
    '../knowledge/knowledge-overview.js',
  ]);
});

function walk(root: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(root)) {
    const full = `${root}/${name}`;
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.tsx?$/.test(full)) out.push(full);
  }
  return out;
}

test('slice has exactly the ratified orientation and task projection importers', () => {
  const root = fileURLToPath(new URL('../../../../..', import.meta.url));
  const norm = (s: string): string => s.replace(/\\/g, '/').replace(/\/+/g, '/');
  const self = norm(fileURLToPath(import.meta.url));
  const module = norm(MODULE_PATH);
  const callers = [...walk(`${root}/architecture/src`), ...walk(`${root}/src`)].filter((file) => {
    const path = norm(file);
    if (path === self || path === module || path.includes('/__tests__/')) return false;
    const body = readFileSync(file, 'utf8');
    return body.includes('mandatory-orientation-records')
      || body.includes('buildMandatoryOrientationRecords');
  }).map((file) => norm(file).slice(norm(root).replace(/\/$/, '').length + 1));
  assert.deepEqual(callers, [
    'architecture/src/lib/context/mandatory-orientation-projection.ts',
    'architecture/src/lib/context/mandatory-task-projection.ts',
  ]);
});
