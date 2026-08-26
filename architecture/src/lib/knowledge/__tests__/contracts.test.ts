import test from 'node:test';
import assert from 'node:assert/strict';
import { containsBareSecret } from '../../security/redaction.js';
import type { OrchestrationResult } from '../../lifecycle/contracts.js';
import {
  DISCOVERY_DELTA_CLASSES,
  DOMAIN_KINDS,
  ELIGIBLE_SOURCE_CLASSES,
  KNOWLEDGE_KINDS,
  KNOWLEDGE_SCHEMA_VERSION,
  SOURCE_CLASSES,
  constructAcceptedCheckpointReceipt,
  deriveKnowledgeJobIdentity,
  validateDiscoveryCheckpoint,
  validateKnowledgeCandidateOutput,
  type AcceptanceDispositions,
  type DiscoveryCheckpoint,
  type KnowledgeCandidateBinding,
  type KnowledgeCandidateOutput,
  type KnowledgeJobIdentityInput,
  type ValidatedDiscoveryCheckpoint,
} from '../contracts.js';

const digest = 'a'.repeat(64);

function checkpoint(overrides: Partial<DiscoveryCheckpoint> = {}): DiscoveryCheckpoint {
  return {
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    checkpointId: 'checkpoint-1',
    projectId: 'project-1',
    projectSlug: 'greenfield-demo',
    deltas: [{
      deltaId: 'delta-1',
      sourcePointer: 'nous://discovery/checkpoint-1',
      sourceDigest: digest,
      sourceClass: 'greenfield_discovery',
      producer: 'host',

      recordId: 'record-1',
      deltaClass: 'stated',
      domainKind: 'constraint',
      statement: 'The project supports bounded offline work.',
      evidenceId: 'evidence-1',
      evidenceDigest: digest,
      dependencies: ['project-1'],
      governingDecisionIds: [],
      state: 'candidate',
    }],
    ...overrides,
  };
}

function accepted(overrides: Partial<AcceptanceDispositions> = {}): AcceptanceDispositions {
  return {
    classDispositions: { stated: 'accept' },
    itemDispositions: {},
    ...overrides,
  };
}

const BARE_SECRETS = {
  github: 'ghp_AbCdEf0123456789AbCdEf0123456789AbCd',
  aws: 'AKIAIOSFODNN7EXAMPLE',
  jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefghijklmnop',
  postgres: 'postgres://user:s3cretpass@localhost/db',
  mysql: 'mysql://user:s3cretpass@localhost/db',
  mongodb: 'mongodb://user:s3cretpass@localhost/db',
  redis: 'redis://user:s3cretpass@localhost/db',
  slack: 'https://hooks.slack.com/services/T00000000/B00000000/SyntheticNotARealToken00',
} as const;

function assertRejectedWithoutEcho(result: { ok: true } | { ok: false; errors: Array<{ code: string; field?: string; message: string }> }, secret: string): void {
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(result.errors.some((error) => error.code === 'KNO_FORBIDDEN_CONTENT'));
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(secret), false);
  for (const error of result.errors) {
    assert.equal(error.message.includes(secret), false);
    assert.equal((error.field ?? '').includes(secret), false);
  }
}

test('validates v1 discovery deltas and maps stated facts', () => {
  const result = validateDiscoveryCheckpoint(checkpoint());
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.deltas[0].assertionClass, 'explicit_fact');
    assert.equal(result.value.deltas[0].statement, 'The project supports bounded offline work.');
  }
});

test('maps proposed decisions to unknown with decision_required', () => {
  const result = validateDiscoveryCheckpoint(checkpoint({
    deltas: [{
      ...checkpoint().deltas[0],
      deltaClass: 'proposed_decision',
      domainKind: 'open_decision',
    }],
  }));
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.deltas[0].assertionClass, 'unknown');
    assert.equal(result.value.deltas[0].unknownDisposition, 'decision_required');
  }
});

test('rejects invalid identities, unknown kinds, and project identity coercion', () => {
  const result = validateDiscoveryCheckpoint(checkpoint({
    projectId: 'Project-1',
    projectSlug: 'Project-1',
    deltas: [{
      ...checkpoint().deltas[0],
      domainKind: 'not-a-kind' as typeof DOMAIN_KINDS[number],
    }],
  }));
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.errors.some((error) => error.code === 'KNO_PROJECT_ID_INVALID'));
    assert.ok(result.errors.some((error) => error.code === 'KNO_PROJECT_SLUG_INVALID'));
    assert.ok(result.errors.some((error) => error.code === 'KNO_DOMAIN_KIND_UNKNOWN'));
  }
});

test('enforces delta, dependency, statement, and whole-checkpoint bounds', () => {
  const tooMany = Array.from({ length: 65 }, (_, index) => ({
    ...checkpoint().deltas[0],
    deltaId: `delta-${index}`,
    recordId: `record-${index}`,
  }));
  const result = validateDiscoveryCheckpoint(checkpoint({ deltas: tooMany }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.errors.some((error) => error.code === 'KNO_DELTA_COUNT_EXCEEDED'));

  const longStatement = validateDiscoveryCheckpoint(checkpoint({
    deltas: [{ ...checkpoint().deltas[0], statement: 'é'.repeat(501) }],
  }));
  assert.equal(longStatement.ok, false);
  if (!longStatement.ok) assert.ok(longStatement.errors.some((error) => error.code === 'KNO_STATEMENT_TOO_LARGE'));

  const tooManyDependencies = validateDiscoveryCheckpoint(checkpoint({
    deltas: [{ ...checkpoint().deltas[0], dependencies: Array.from({ length: 33 }, (_, index) => `dependency-${index}`) }],
  }));
  assert.equal(tooManyDependencies.ok, false);
  if (!tooManyDependencies.ok) assert.ok(tooManyDependencies.errors.some((error) => error.code === 'KNO_DEPENDENCY_COUNT_EXCEEDED'));
});

test('rejects v1 non-plain ID arrays without consuming their finite-huge iterators', () => {
  const sentinel = new Error('malicious iterator was consumed');
  class FiniteHugeIds extends Array<string> {
    nextCalls = 0;

    *[Symbol.iterator](): ArrayIterator<string> {
      for (let index = 0; index < 1_000_000; index += 1) {
        this.nextCalls += 1;
        if (this.nextCalls > 2) throw sentinel;
        yield `dependency-${index}`;
      }
    }
  }
  const dependencies = new FiniteHugeIds('dependency-0');
  let result: ReturnType<typeof validateDiscoveryCheckpoint> | undefined;
  assert.doesNotThrow(() => {
    result = validateDiscoveryCheckpoint(checkpoint({
      deltas: [{ ...checkpoint().deltas[0], dependencies }],
    }));
  });

  assert.ok(result);
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.errors.some((error) => error.code === 'KNO_ARRAY_NOT_PLAIN'));
  assert.equal(dependencies.nextCalls, 0);
});

test('rejects K2 non-plain ID arrays without consuming their finite-huge iterators', () => {
  const sentinel = new Error('malicious iterator was consumed');
  class FiniteHugeIds extends Array<string> {
    nextCalls = 0;

    *[Symbol.iterator](): ArrayIterator<string> {
      for (let index = 0; index < 1_000_000; index += 1) {
        this.nextCalls += 1;
        if (this.nextCalls > 2) throw sentinel;
        yield `dependency-${index}`;
      }
    }
  }
  const dependencies = new FiniteHugeIds('dependency-0');
  let result: ReturnType<typeof validateKnowledgeCandidateOutput> | undefined;
  assert.doesNotThrow(() => {
    result = validateKnowledgeCandidateOutput(candidateOutput({
      candidates: [{ ...candidateOutput().candidates[0], dependencies }],
    }), defaultBinding);
  });

  assert.ok(result);
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.errors.some((error) => error.code === 'KNO_ARRAY_NOT_PLAIN'));
  assert.equal(dependencies.nextCalls, 0);
});

test('rejects v1 non-plain deltas array without reading any element', () => {
  // Two attack vectors on top-level deltas arrays:
  // (1) Array subclass with custom Symbol.iterator -> caught by isPlainArray check
  // (2) Proxy spoofing .length via get trap -> caught by DELTA_MAX_COUNT early-return
  // Use an Array subclass with custom iterator to verify isPlainArray catches vector (1).
  class HugeLengthSubclass extends Array {
    override [Symbol.iterator](): ArrayIterator<unknown> {
      throw new Error('malicious iterator consumed');
    }
  }
  const deltas = new HugeLengthSubclass();
  assert.equal(Array.isArray(deltas), true);

  let result: ReturnType<typeof validateDiscoveryCheckpoint> | undefined;
  assert.doesNotThrow(() => {
    result = validateDiscoveryCheckpoint(checkpoint({ deltas: deltas as unknown as DiscoveryCheckpoint['deltas'] }));
  });

  assert.ok(result);
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.errors.some((error) => error.code === 'KNO_ARRAY_NOT_PLAIN'));
});

test('rejects v1 deltas array with spoofed huge length without iterating', () => {
  // A Proxy can report a huge `.length` while element access stays bounded and countable, so
  // the index loop would run ~length times pushing KNO_DELTA_INVALID. This trap throws a
  // sentinel after a few reads, proving the count-exceeded guard stops iteration immediately.
  const sentinel = new Error('malicious element read consumed');
  let indexReads = 0;
  const deltas = new Proxy([], {
    get(target, prop, receiver) {
      if (prop === 'length') return Number.MAX_SAFE_INTEGER;
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        indexReads += 1;
        if (indexReads > 2) throw sentinel;
        return undefined;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  assert.equal(Array.isArray(deltas), true);
  assert.equal((deltas as { length: number }).length, Number.MAX_SAFE_INTEGER);

  let result: ReturnType<typeof validateDiscoveryCheckpoint> | undefined;
  assert.doesNotThrow(() => {
    result = validateDiscoveryCheckpoint(checkpoint({ deltas: deltas as unknown as DiscoveryCheckpoint['deltas'] }));
  });

  assert.ok(result);
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.errors.some((error) => error.code === 'KNO_DELTA_COUNT_EXCEEDED'));
  assert.equal(indexReads, 0);
});

test('rejects K2 candidates array with spoofed huge length without iterating', () => {
  // Same Proxy length-spoofing attack vector on top-level candidates arrays (K2).
  const sentinel = new Error('malicious element read consumed');
  let indexReads = 0;
  const candidates = new Proxy([] as never[], {
    get(target, prop, receiver) {
      if (prop === 'length') return Number.MAX_SAFE_INTEGER;
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        indexReads += 1;
        if (indexReads > 2) throw sentinel;
        return undefined;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  assert.equal(Array.isArray(candidates), true);
  assert.equal((candidates as { length: number }).length, Number.MAX_SAFE_INTEGER);

  let result: ReturnType<typeof validateKnowledgeCandidateOutput> | undefined;
  assert.doesNotThrow(() => {
    result = validateKnowledgeCandidateOutput(
      { ...candidateOutput(), candidates },
      defaultBinding,
    );
  });

  assert.ok(result);
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.errors.some((error) => error.code === 'KNO_CANDIDATE_COUNT_EXCEEDED'));
  assert.equal(indexReads, 0);
});

test('rejects forbidden raw fields and values anywhere in the checkpoint', () => {
  const result = validateDiscoveryCheckpoint({
    ...checkpoint(),
    // Deliberately untyped host input: the validator is a trust boundary.
    deltas: [{ ...checkpoint().deltas[0], sourceBody: 'raw source text' }],
  } as unknown as DiscoveryCheckpoint);
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.errors.some((error) => error.code === 'KNO_FORBIDDEN_CONTENT'));

  const passClaim = validateDiscoveryCheckpoint({
    ...checkpoint(),
    deltas: [{ ...checkpoint().deltas[0], statement: 'Current PASS: implementation is complete.' }],
  });
  assert.equal(passClaim.ok, false);
  if (!passClaim.ok) assert.ok(passClaim.errors.some((error) => error.code === 'KNO_FORBIDDEN_CONTENT'));
});

test('requires correction lineage to be explicit and internally consistent', () => {
  const missingReason = validateDiscoveryCheckpoint(checkpoint({
    deltas: [{ ...checkpoint().deltas[0], predecessorId: 'old-delta' }],
  }));
  assert.equal(missingReason.ok, false);
  if (!missingReason.ok) assert.ok(missingReason.errors.some((error) => error.code === 'KNO_CORRECTION_LINEAGE_INVALID'));

  const corrected = validateDiscoveryCheckpoint(checkpoint({
    deltas: [{
      ...checkpoint().deltas[0],
      deltaId: 'new-delta',
      predecessorId: 'old-delta',
      correctionReason: 'Clarified the acceptance boundary.',
    }],
  }));
  assert.equal(corrected.ok, true);
});

test('constructs an acceptance receipt with metadata only and item overrides', () => {
  const input = checkpoint({
    deltas: [
      checkpoint().deltas[0],
      { ...checkpoint().deltas[0], deltaId: 'delta-2', recordId: 'record-2', deltaClass: 'assumed' },
    ],
  });
  const validated = validateDiscoveryCheckpoint(input);
  assert.equal(validated.ok, true);
  if (!validated.ok) return;

  const result = constructAcceptedCheckpointReceipt(validated.value, accepted({
    classDispositions: { stated: 'accept', assumed: 'defer' },
    itemDispositions: { 'delta-2': { disposition: 'accept' } },
  }));
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.schemaVersion, 1);
    assert.deepEqual(result.value.acceptedDeltaIds, ['delta-1', 'delta-2']);
    assert.equal(result.value.itemDispositions[0].disposition, 'accept');
    assert.equal('statement' in result.value, false);
    assert.equal(JSON.stringify(result.value).includes('bounded offline'), false);
  }
});

test('requires every represented class disposition and rejects unknown item overrides', () => {
  const validated = validateDiscoveryCheckpoint(checkpoint({
    deltas: [
      checkpoint().deltas[0],
      { ...checkpoint().deltas[0], deltaId: 'delta-2', recordId: 'record-2', deltaClass: 'assumed' },
    ],
  }));
  assert.equal(validated.ok, true);
  if (!validated.ok) return;

  const missingClass = constructAcceptedCheckpointReceipt(validated.value, accepted());
  assert.equal(missingClass.ok, false);
  if (!missingClass.ok) assert.ok(missingClass.errors.some((error) => error.code === 'KNO_CLASS_DISPOSITION_REQUIRED'));

  const unknownItem = constructAcceptedCheckpointReceipt(validated.value, accepted({
    classDispositions: { stated: 'accept', assumed: 'defer' },
    itemDispositions: { 'not-a-delta': { disposition: 'accept' } },
  }));
  assert.equal(unknownItem.ok, false);
  if (!unknownItem.ok) assert.ok(unknownItem.errors.some((error) => error.code === 'KNO_ITEM_DISPOSITION_UNKNOWN' && error.field === 'itemDispositions.<key>'));
});

test('rejects unknown class disposition keys instead of copying them into the receipt', () => {
  const validated = validateDiscoveryCheckpoint(checkpoint());
  assert.equal(validated.ok, true);
  if (!validated.ok) return;

  const result = constructAcceptedCheckpointReceipt(validated.value, accepted({
    classDispositions: {
      stated: 'accept',
      unexpected: 'accept',
    } as unknown as AcceptanceDispositions['classDispositions'],
  }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.errors.some((error) => error.code === 'KNO_CLASS_DISPOSITION_UNKNOWN' && error.field === 'classDispositions.<key>'));
});

test('rejects disposition values for every provided frozen class key', () => {
  const validated = validateDiscoveryCheckpoint(checkpoint());
  assert.equal(validated.ok, true);
  if (!validated.ok) return;

  const result = constructAcceptedCheckpointReceipt(validated.value, accepted({
    classDispositions: {
      stated: 'accept',
      inferred: 'bogus',
    } as unknown as AcceptanceDispositions['classDispositions'],
  }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.errors.some((error) => error.code === 'KNO_CLASS_DISPOSITION_INVALID'));
});

test('rejects normalized path text in delta and item correction reasons', () => {
  const deltaPath = validateDiscoveryCheckpoint(checkpoint({
    deltas: [{
      ...checkpoint().deltas[0],
      predecessorId: 'delta-old',
      correctionReason: '  C:\\Users\\me\\secret.txt  ',
    }],
  }));
  assert.equal(deltaPath.ok, false);
  if (deltaPath.ok) assert.fail('expected delta path to be rejected');
  else assert.ok(deltaPath.errors.some((error) => error.code === 'KNO_FORBIDDEN_CONTENT'));

  const input = checkpoint({
    deltas: [{
      ...checkpoint().deltas[0],
      deltaId: 'delta-new',
      predecessorId: 'delta-old',
      correctionReason: 'The first statement was too broad.',
    }],
  });
  const validated = validateDiscoveryCheckpoint(input);
  assert.equal(validated.ok, true);
  if (!validated.ok) return;

  const itemPath = constructAcceptedCheckpointReceipt(validated.value, accepted({
    classDispositions: { stated: 'defer' },
    itemDispositions: {
      'delta-new': {
        disposition: 'correct',
        correction: { predecessorDeltaId: 'delta-old', reason: '  /Users/me/secret  ' },
      },
    },
  }));
  assert.equal(itemPath.ok, false);
  if (itemPath.ok) assert.fail('expected item path to be rejected');
  else assert.ok(itemPath.errors.some((error) => error.code === 'KNO_FORBIDDEN_CONTENT'));
});

test('rejects normalized path text in statements', () => {
  for (const statement of ['  C:\\Users\\me\\secret.txt  ', '  /Users/me/secret  ']) {
    const result = validateDiscoveryCheckpoint(checkpoint({
      deltas: [{ ...checkpoint().deltas[0], statement }],
    }));
    assert.equal(result.ok, false);
    if (!result.ok) assert.ok(result.errors.some((error) => error.code === 'KNO_FORBIDDEN_CONTENT'));
  }
});

test('normalizes and rejects unsafe item correction reasons', () => {
  const input = checkpoint({
    deltas: [{
      ...checkpoint().deltas[0],
      deltaId: 'delta-new',
      predecessorId: 'delta-old',
      correctionReason: 'The first statement was too broad.',
    }],
  });
  const validated = validateDiscoveryCheckpoint(input);
  assert.equal(validated.ok, true);
  if (!validated.ok) return;

  const normalized = constructAcceptedCheckpointReceipt(validated.value, accepted({
    classDispositions: { stated: 'defer' },
    itemDispositions: {
      'delta-new': {
        disposition: 'correct',
        correction: {
          predecessorDeltaId: 'delta-old',
          reason: `  Caf${String.fromCodePoint(0x65, 0x301)}   rule  `,
        },
      },
    },
  }));
  assert.equal(normalized.ok, true);
  if (normalized.ok) {
    assert.equal(normalized.value.itemDispositions[0].correction?.reason, 'Café rule');
    assert.equal(normalized.value.correctionLineage[0].reason, 'Café rule');
  }

  const overlong = constructAcceptedCheckpointReceipt(validated.value, accepted({
    classDispositions: { stated: 'defer' },
    itemDispositions: {
      'delta-new': {
        disposition: 'correct',
        correction: { predecessorDeltaId: 'delta-old', reason: 'é'.repeat(501) },
      },
    },
  }));
  assert.equal(overlong.ok, false);
  if (!overlong.ok) assert.ok(overlong.errors.some((error) => error.code === 'KNO_CORRECTION_REASON_TOO_LARGE'));

  const empty = constructAcceptedCheckpointReceipt(validated.value, accepted({
    classDispositions: { stated: 'defer' },
    itemDispositions: {
      'delta-new': {
        disposition: 'correct',
        correction: { predecessorDeltaId: 'delta-old', reason: '   ' },
      },
    },
  }));
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.ok(empty.errors.some((error) => error.code === 'KNO_CORRECTION_REASON_INVALID'));

  const forbidden = constructAcceptedCheckpointReceipt(validated.value, accepted({
    classDispositions: { stated: 'defer' },
    itemDispositions: {
      'delta-new': {
        disposition: 'correct',
        correction: { predecessorDeltaId: 'delta-old', reason: 'raw transcript text' },
      },
    },
  }));
  assert.equal(forbidden.ok, false);
  if (!forbidden.ok) assert.ok(forbidden.errors.some((error) => error.code === 'KNO_FORBIDDEN_CONTENT'));
});

test('requires correction metadata for correct dispositions and preserves lineage in receipt', () => {
  const input = checkpoint({
    deltas: [{
      ...checkpoint().deltas[0],
      deltaId: 'delta-new',
      predecessorId: 'delta-old',
      correctionReason: 'The first statement was too broad.',
    }],
  });
  const validated = validateDiscoveryCheckpoint(input);
  assert.equal(validated.ok, true);
  if (!validated.ok) return;

  const missingCorrection = constructAcceptedCheckpointReceipt(validated.value, accepted({
    classDispositions: { stated: 'defer' },
    itemDispositions: { 'delta-new': { disposition: 'correct' } },
  }));
  assert.equal(missingCorrection.ok, false);
  if (!missingCorrection.ok) assert.ok(missingCorrection.errors.some((error) => error.code === 'KNO_CORRECTION_REQUIRED'));

  const result = constructAcceptedCheckpointReceipt(validated.value, accepted({
    classDispositions: { stated: 'defer' },
    itemDispositions: {
      'delta-new': {
        disposition: 'correct',
        correction: { predecessorDeltaId: 'delta-old', reason: 'The first statement was too broad.' },
      },
    },
  }));
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.value.correctionLineage, [{
      deltaId: 'delta-new',
      predecessorDeltaId: 'delta-old',
      reason: 'The first statement was too broad.',
    }]);
  }
});

test('exposes the frozen vocabulary', () => {
  assert.deepEqual([...DISCOVERY_DELTA_CLASSES], ['stated', 'assumed', 'inferred', 'unknown', 'proposed_decision']);
  assert.ok(DOMAIN_KINDS.includes('acceptance_obligation'));
});

test('keeps frozen v1 domain kinds unchanged and adds the canonical kinds as a separate vocabulary', () => {
  // v1 stays byte-for-byte frozen: existing callers keep validating against exactly these values.
  assert.deepEqual([...DOMAIN_KINDS], [
    'glossary', 'entity', 'relationship', 'workflow', 'capability', 'data_ownership', 'constraint',
    'architecture_driver', 'risk', 'open_decision', 'acceptance_obligation',
  ]);
  // The canonical spec's closed universal kinds live beside v1, never replacing it.
  assert.deepEqual([...KNOWLEDGE_KINDS], [
    'glossary_term', 'entity', 'relation', 'workflow', 'workflow_rule', 'capability', 'constraint',
    'requirement', 'acceptance_obligation', 'architecture_driver', 'risk', 'open_question', 'assumption',
  ]);
});

test('keeps the two kind vocabularies separate with no translation authority', () => {
  // `data_ownership` has no canonical peer, so any total v1 -> canonical map must invent an
  // authority decision about it. Until that is ratified, no translation ships.
  assert.equal(KNOWLEDGE_KINDS.length, 13);
  assert.equal((KNOWLEDGE_KINDS as readonly string[]).includes('data_ownership'), false);
});

test('closes the eligible source-class vocabulary over the canonical master-plan classes', () => {
  assert.deepEqual([...ELIGIBLE_SOURCE_CLASSES], [
    'accepted_discovery_checkpoint', 'prd_requirement', 'architecture', 'schema_api_contract', 'ratified_decision',
  ]);
  // Frozen v1 discovery source classes are a separate vocabulary and must not gain eligibility members.
  assert.deepEqual([...SOURCE_CLASSES], ['greenfield_discovery', 'discovery_checkpoint']);
  for (const eligible of ELIGIBLE_SOURCE_CLASSES) {
    assert.equal((SOURCE_CLASSES as readonly string[]).includes(eligible), false);
  }
});

const jobInput: KnowledgeJobIdentityInput = {
  projectId: 'project-1',
  evidenceId: 'evidence-1',
  contentDigest: 'b'.repeat(64),
  sizeBytes: 2048,
  sourceClass: 'architecture',
  schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
};

test('derives a deterministic K1 job identity from length-prefixed canonical segments', () => {
  const first = deriveKnowledgeJobIdentity(jobInput);
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.match(first.value.jobId, /^job_[0-9a-f]{32}$/);

  // Exact replay is inert: the same declared source yields the same job identity.
  const replay = deriveKnowledgeJobIdentity({ ...jobInput });
  assert.equal(replay.ok, true);
  if (replay.ok) assert.equal(replay.value.jobId, first.value.jobId);
  assert.deepEqual(replay.ok ? replay.value : null, first.value);
});

test('separates K1 job identities whenever any canonical segment changes', () => {
  const identity = (overrides: Partial<typeof jobInput>): string => {
    const result = deriveKnowledgeJobIdentity({ ...jobInput, ...overrides });
    assert.equal(result.ok, true);
    return result.ok ? result.value.jobId : '';
  };
  const identities = new Set([
    identity({}),
    identity({ projectId: 'project-2' }),
    identity({ evidenceId: 'evidence-2' }),
    identity({ contentDigest: 'c'.repeat(64) }),
    identity({ sizeBytes: 2049 }),
    identity({ sourceClass: 'ratified_decision' }),
  ]);
  assert.equal(identities.size, 6);
});

test('keeps K1 job identity segments unambiguous under adjacent-field collision attempts', () => {
  // Without length prefixes, ('ab','c') and ('a','bc') would collide on a plain join.
  const left = deriveKnowledgeJobIdentity({ ...jobInput, projectId: 'ab', evidenceId: 'c-evidence' });
  const right = deriveKnowledgeJobIdentity({ ...jobInput, projectId: 'a', evidenceId: 'bc-evidence' });
  assert.equal(left.ok && right.ok, true);
  if (left.ok && right.ok) assert.notEqual(left.value.jobId, right.value.jobId);
});

test('rejects K1 job identity inputs that are not bounded declared source metadata', () => {
  const cases: Array<[Partial<Record<keyof typeof jobInput, unknown>>, string]> = [
    [{ projectId: 'not a valid id!' }, 'KNO_PROJECT_ID_INVALID'],
    [{ evidenceId: '' }, 'KNO_EVIDENCE_ID_INVALID'],
    [{ contentDigest: 'zz' }, 'KNO_SOURCE_DIGEST_INVALID'],
    [{ sizeBytes: -1 }, 'KNO_SIZE_BYTES_INVALID'],
    [{ sizeBytes: 1.5 }, 'KNO_SIZE_BYTES_INVALID'],
    [{ sourceClass: 'discovery_checkpoint' }, 'KNO_SOURCE_CLASS_INELIGIBLE'],
    [{ schemaVersion: 2 }, 'KNO_SCHEMA_VERSION_UNSUPPORTED'],
  ];
  for (const [overrides, code] of cases) {
    const result = deriveKnowledgeJobIdentity({ ...jobInput, ...overrides } as never);
    assert.equal(result.ok, false, code);
    if (!result.ok) assert.ok(result.errors.some((error) => error.code === code), code);
  }
});

function candidateOutput(overrides: Partial<KnowledgeCandidateOutput> = {}): KnowledgeCandidateOutput {
  return {
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    jobId: 'job_' + 'a'.repeat(32),
    projectId: 'project-1',
    evidenceId: 'evidence-1',
    sourceDigest: digest,
    sourceClass: 'architecture',
    candidates: [{
      candidateId: 'candidate-1',
      knowledgeKind: 'constraint',
      deltaClass: 'stated',
      statement: 'Publication remains referentially atomic.',
      sourcePointer: 'nous://evidence/evidence-1',
      dependencies: [],
      governingDecisionIds: [],
      producer: 'model',
      modelId: 'claude-code',
      promptVersion: 'prompt-1',
    }],
    ...overrides,
  };
}

/** The K1 facts the `candidateOutput()` fixture declares, in the exact shape K1 derivation returns. */
const defaultBinding: KnowledgeCandidateBinding = {
  jobId: 'job_' + 'a'.repeat(32),
  projectId: 'project-1',
  evidenceId: 'evidence-1',
  contentDigest: digest,
  sourceClass: 'architecture',
};

test('refuses to validate K2 candidate output without a derived job binding', () => {
  // There are no production callers yet; an optional binding would let the first one validate
  // an unbound payload silently. Absent or malformed bindings must fail closed instead.
  for (const binding of [undefined, null, 'job_binding', {}] as never[]) {
    const result = validateKnowledgeCandidateOutput(candidateOutput(), binding);
    assert.equal(result.ok, false, JSON.stringify(binding ?? null));
    if (!result.ok) assert.ok(result.errors.some((error) => error.code === 'KNO_BINDING_REQUIRED'));
  }
});

test('validates a bounded K2 candidate output carried inside an orchestration result output', () => {
  // The candidate payload travels in the existing OrchestrationResult.output slot; no new runner exists.
  const orchestrationResult: Pick<OrchestrationResult, 'results'> = {
    results: [{
      taskId: 'task-1',
      capsuleId: 'capsule-task-1',
      capsuleDigest: 'a'.repeat(64),
      capsuleGeneration: 1,
      dependencyDigest: 'b'.repeat(64),
      status: 'succeeded',
      output: candidateOutput() as unknown as Record<string, unknown>,
      evidence: [],
    }],
  };
  const result = validateKnowledgeCandidateOutput(orchestrationResult.results[0].output, defaultBinding);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.candidates[0].knowledgeKind, 'constraint');
    assert.equal(result.value.candidates[0].assertionClass, 'explicit_fact');
    assert.equal(result.value.projectId, 'project-1');
  }
});

test('binds K2 candidate output to its declared project, evidence, and derived job identity', () => {
  const derived = deriveKnowledgeJobIdentity(jobInput);
  assert.equal(derived.ok, true);
  if (!derived.ok) return;

  const bound = validateKnowledgeCandidateOutput(candidateOutput({
    jobId: derived.value.jobId,
    projectId: jobInput.projectId,
    evidenceId: jobInput.evidenceId,
    sourceDigest: jobInput.contentDigest,
    sourceClass: jobInput.sourceClass,
  }), derived.value);
  assert.equal(bound.ok, true);

  for (const [overrides, code] of [
    [{ projectId: 'project-2' }, 'KNO_PROJECT_BINDING_MISMATCH'],
    [{ evidenceId: 'evidence-2' }, 'KNO_EVIDENCE_BINDING_MISMATCH'],
    [{ jobId: 'job_' + 'f'.repeat(32) }, 'KNO_JOB_BINDING_MISMATCH'],
  ] as const) {
    const mismatch = validateKnowledgeCandidateOutput(candidateOutput({
      jobId: derived.value.jobId,
      projectId: jobInput.projectId,
      evidenceId: jobInput.evidenceId,
      sourceDigest: jobInput.contentDigest,
      sourceClass: jobInput.sourceClass,
      ...overrides,
    }), derived.value);
    assert.equal(mismatch.ok, false, code);
    if (!mismatch.ok) assert.ok(mismatch.errors.some((error) => error.code === code), code);
  }
});

test('refuses to derive an explicit fact from an inherently uncertain knowledge kind', () => {
  // KNOWLEDGE_AND_DECISIONS_SPEC S3: "Uncertain discussion cannot be flattened into a current fact."
  // `stated` is the only delta class deriving `explicit_fact`, so it cannot carry these kinds.
  for (const knowledgeKind of ['assumption', 'open_question'] as const) {
    const result = validateKnowledgeCandidateOutput(candidateOutput({
      candidates: [{ ...candidateOutput().candidates[0], knowledgeKind, deltaClass: 'stated' }],
    }), defaultBinding);
    assert.equal(result.ok, false, knowledgeKind);
    if (!result.ok) assert.ok(result.errors.some((error) => error.code === 'KNO_ASSERTION_INCOHERENT'), knowledgeKind);
  }

  // The same kinds stay valid on every class that preserves uncertainty.
  for (const knowledgeKind of ['assumption', 'open_question'] as const) {
    for (const deltaClass of ['assumed', 'inferred', 'unknown', 'proposed_decision'] as const) {
      const result = validateKnowledgeCandidateOutput(candidateOutput({
        candidates: [{ ...candidateOutput().candidates[0], knowledgeKind, deltaClass }],
      }), defaultBinding);
      assert.equal(result.ok, true, `${knowledgeKind}/${deltaClass}`);
      if (result.ok) assert.notEqual(result.value.candidates[0].assertionClass, 'explicit_fact');
    }
  }

  // Certain kinds keep deriving explicit_fact from a stated delta.
  const stated = validateKnowledgeCandidateOutput(candidateOutput(), defaultBinding);
  assert.equal(stated.ok, true);
  if (stated.ok) assert.equal(stated.value.candidates[0].assertionClass, 'explicit_fact');
});

test('rejects K2 candidate output that redeclares the authoritative source digest or class', () => {
  const derived = deriveKnowledgeJobIdentity(jobInput);
  assert.equal(derived.ok, true);
  if (!derived.ok) return;

  // K1 already authenticated the source it dispatched; a candidate cannot substitute another one
  // while keeping the same job identity, or the digest/class on the receipt would be a fiction.
  for (const [overrides, code] of [
    [{ sourceDigest: 'd'.repeat(64) }, 'KNO_SOURCE_DIGEST_BINDING_MISMATCH'],
    [{ sourceClass: 'ratified_decision' as const }, 'KNO_SOURCE_CLASS_BINDING_MISMATCH'],
  ] as const) {
    const mismatch = validateKnowledgeCandidateOutput(candidateOutput({
      jobId: derived.value.jobId,
      projectId: jobInput.projectId,
      evidenceId: jobInput.evidenceId,
      sourceDigest: jobInput.contentDigest,
      sourceClass: jobInput.sourceClass,
      ...overrides,
    }), derived.value);
    assert.equal(mismatch.ok, false, code);
    if (!mismatch.ok) assert.ok(mismatch.errors.some((error) => error.code === code), code);
  }
});

test('rejects K2 candidate output with unknown kinds, missing provenance, or ineligible source class', () => {
  const cases: Array<[Partial<KnowledgeCandidateOutput>, string]> = [
    [{ candidates: [{ ...candidateOutput().candidates[0], knowledgeKind: 'glossary' as never }] }, 'KNO_KNOWLEDGE_KIND_UNKNOWN'],
    [{ candidates: [{ ...candidateOutput().candidates[0], modelId: undefined }] }, 'KNO_MODEL_ID_REQUIRED'],
    [{ candidates: [{ ...candidateOutput().candidates[0], promptVersion: undefined }] }, 'KNO_PROMPT_VERSION_REQUIRED'],
    [{ candidates: [{ ...candidateOutput().candidates[0], sourcePointer: 'file:///etc/passwd' }] }, 'KNO_SOURCE_POINTER_INVALID'],
    [{ sourceClass: 'greenfield_discovery' as never }, 'KNO_SOURCE_CLASS_INELIGIBLE'],
    [{ schemaVersion: 2 as never }, 'KNO_SCHEMA_VERSION_UNSUPPORTED'],
    [{ candidates: [] }, 'KNO_CANDIDATES_EMPTY'],
  ];
  for (const [overrides, code] of cases) {
    const result = validateKnowledgeCandidateOutput(candidateOutput(overrides), defaultBinding);
    assert.equal(result.ok, false, code);
    if (!result.ok) assert.ok(result.errors.some((error) => error.code === code), code);
  }
});

test('bounds K2 candidate count, statement size, and dependency count', () => {
  const tooMany = validateKnowledgeCandidateOutput(candidateOutput({
    candidates: Array.from({ length: 65 }, (_, index) => ({
      ...candidateOutput().candidates[0],
      candidateId: `candidate-${index}`,
    })),
  }), defaultBinding);
  assert.equal(tooMany.ok, false);
  if (!tooMany.ok) assert.ok(tooMany.errors.some((error) => error.code === 'KNO_CANDIDATE_COUNT_EXCEEDED'));

  const overlong = validateKnowledgeCandidateOutput(candidateOutput({
    candidates: [{ ...candidateOutput().candidates[0], statement: 'é'.repeat(501) }],
  }), defaultBinding);
  assert.equal(overlong.ok, false);
  if (!overlong.ok) assert.ok(overlong.errors.some((error) => error.code === 'KNO_STATEMENT_TOO_LARGE'));

  const deps = validateKnowledgeCandidateOutput(candidateOutput({
    candidates: [{
      ...candidateOutput().candidates[0],
      dependencies: Array.from({ length: 33 }, (_, index) => `dependency-${index}`),
    }],
  }), defaultBinding);
  assert.equal(deps.ok, false);
  if (!deps.ok) assert.ok(deps.errors.some((error) => error.code === 'KNO_DEPENDENCY_COUNT_EXCEEDED'));

  const duplicate = validateKnowledgeCandidateOutput(candidateOutput({
    candidates: [candidateOutput().candidates[0], candidateOutput().candidates[0]],
  }), defaultBinding);
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) assert.ok(duplicate.errors.some((error) => error.code === 'KNO_DUPLICATE_CANDIDATE_ID'));
});

test('rejects K2 candidate statements carrying raw sinks, the current-pass marker, or bare secrets', () => {
  const rawSink = validateKnowledgeCandidateOutput({
    ...candidateOutput(),
    candidates: [{ ...candidateOutput().candidates[0], modelResponse: 'raw model response' }],
  } as unknown as KnowledgeCandidateOutput, defaultBinding);
  assert.equal(rawSink.ok, false);
  if (!rawSink.ok) assert.ok(rawSink.errors.some((error) => error.code === 'KNO_FORBIDDEN_CONTENT'));

  // Exactly the literal raw-data markers the pattern encodes -- the `current pass` bigram and a
  // `pass:`/`pass=` assignment -- not a judgement about what the sentence means.
  for (const statement of ['Current PASS: the capability is accepted.', 'pass=accepted']) {
    const marker = validateKnowledgeCandidateOutput(candidateOutput({
      candidates: [{ ...candidateOutput().candidates[0], statement }],
    }), defaultBinding);
    assert.equal(marker.ok, false, statement);
    if (!marker.ok) assert.ok(marker.errors.some((error) => error.code === 'KNO_FORBIDDEN_CONTENT'), statement);
  }

  for (const secret of Object.values(BARE_SECRETS)) {
    const tainted = validateKnowledgeCandidateOutput(candidateOutput({
      candidates: [{ ...candidateOutput().candidates[0], statement: `Rotate ${secret} before launch.` }],
    }), defaultBinding);
    assertRejectedWithoutEcho(tainted, secret);
  }
});

test('rejects K2 candidate arrays whose iteration is not their own bounded length', () => {
  // `Array.isArray` is true for a subclass, and count bounds read `.length`, but reconstruction
  // iterates. A custom iterator therefore declares a small length and yields far more, so the
  // validated output would exceed the very bound that was just checked.
  class UnboundedArray extends Array {
    *[Symbol.iterator](): ArrayIterator<string> {
      for (let index = 0; index < 40; index += 1) yield `dependency-${index}`;
    }
  }
  const smuggled = UnboundedArray.from(['dependency-0']) as unknown as string[];
  assert.equal(Array.isArray(smuggled), true);
  assert.equal(smuggled.length, 1, 'declared length passes the 32-dependency bound');
  assert.equal([...smuggled].length, 40, 'iteration yields far more than the declared length');

  const result = validateKnowledgeCandidateOutput(candidateOutput({
    candidates: [{ ...candidateOutput().candidates[0], dependencies: smuggled }],
  }), defaultBinding);
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.errors.some((error) => error.code === 'KNO_ARRAY_NOT_PLAIN'));

  // The same escape hatch must not exist for the candidate list itself.
  class UnboundedCandidates extends Array {
    *[Symbol.iterator](): ArrayIterator<unknown> {
      for (let index = 0; index < 100; index += 1) yield { ...candidateOutput().candidates[0], candidateId: `c-${index}` };
    }
  }
  const candidates = UnboundedCandidates.from([candidateOutput().candidates[0]]) as unknown as KnowledgeCandidateOutput['candidates'];
  const many = validateKnowledgeCandidateOutput(candidateOutput({ candidates }), defaultBinding);
  assert.equal(many.ok, false);
  if (!many.ok) assert.ok(many.errors.some((error) => error.code === 'KNO_ARRAY_NOT_PLAIN'));

  // A plain array of the same content still validates, and the reconstruction stays bounded.
  const plain = validateKnowledgeCandidateOutput(candidateOutput({
    candidates: [{ ...candidateOutput().candidates[0], dependencies: ['dependency-0'] }],
  }), defaultBinding);
  assert.equal(plain.ok, true);
  if (plain.ok) {
    assert.deepEqual(plain.value.candidates[0].dependencies, ['dependency-0']);
    assert.equal(plain.value.candidates.length, 1);
  }
});

test('does not pretend to detect free-text approval claims in candidate statements', () => {
  // This is a structural validator, not a semantic censor. Prose asserting approval passes the
  // schema, and that is correct: authority comes from the deterministic gate, never from a
  // sentence. Guarding this with regexes would fake semantic detection and still be trivial to
  // evade. The structural defence -- rejecting authority-shaped fields -- is asserted separately.
  for (const statement of [
    'The reviewer approved this capability.',
    'This criterion has PASSED review.',
    'Acceptance is complete and the work is shippable.',
  ]) {
    const result = validateKnowledgeCandidateOutput(candidateOutput({
      candidates: [{ ...candidateOutput().candidates[0], statement }],
    }), defaultBinding);
    assert.equal(result.ok, true, statement);
    // A schema-valid candidate stays a proposal: nothing in the value carries approval state.
    if (result.ok) assert.deepEqual(Object.keys(result.value).sort(), [
      'candidates', 'evidenceId', 'jobId', 'projectId', 'schemaVersion', 'sourceClass', 'sourceDigest',
    ]);
  }
});

test('rejects K2 candidate output whose required fields or raw sinks are only inherited', () => {
  // Object.keys/entries are own-property-only: a prototype could otherwise satisfy the schema
  // and smuggle raw sinks past the forbidden-key scan.
  const inheritedShape = validateKnowledgeCandidateOutput(Object.create(candidateOutput()) as object, defaultBinding);
  assert.equal(inheritedShape.ok, false);
  if (!inheritedShape.ok) assert.ok(inheritedShape.errors.some((error) => error.code === 'KNO_INHERITED_FIELDS_FORBIDDEN'));

  const inheritedSink = validateKnowledgeCandidateOutput(Object.create({
    ...candidateOutput(),
    modelResponse: 'raw model response dump',
  }) as object, defaultBinding);
  assert.equal(inheritedSink.ok, false);
  if (!inheritedSink.ok) assert.ok(inheritedSink.errors.some((error) => error.code === 'KNO_INHERITED_FIELDS_FORBIDDEN'));

  const inheritedCandidate = validateKnowledgeCandidateOutput(candidateOutput({
    candidates: [Object.create({
      ...candidateOutput().candidates[0],
      stdout: 'C:/Users/victim/secret.env',
    }) as KnowledgeCandidateOutput['candidates'][number]],
  }), defaultBinding);
  assert.equal(inheritedCandidate.ok, false);
  if (!inheritedCandidate.ok) assert.ok(inheritedCandidate.errors.some((error) => error.code === 'KNO_INHERITED_FIELDS_FORBIDDEN'));

  // Plain and null-prototype objects stay acceptable: ordinary JSON round-trips must keep working.
  const roundTripped = validateKnowledgeCandidateOutput(JSON.parse(JSON.stringify(candidateOutput())), defaultBinding);
  assert.equal(roundTripped.ok, true);
  const nullPrototype = validateKnowledgeCandidateOutput(Object.assign(Object.create(null), candidateOutput()), defaultBinding);
  assert.equal(nullPrototype.ok, true);
});

test('rejects authority-shaped review, approval, or publication fields as unknown schema fields', () => {
  // Structural, not semantic: the closed schema has no slot for authority state, so such a field
  // is rejected as unknown regardless of its value.
  for (const forbidden of [{ reviewState: 'approved' }, { published: true }, { lifecycleStatus: 'current' }]) {
    const result = validateKnowledgeCandidateOutput({
      ...candidateOutput(),
      ...forbidden,
    } as unknown as KnowledgeCandidateOutput, defaultBinding);
    assert.equal(result.ok, false, JSON.stringify(forbidden));
    if (!result.ok) assert.ok(result.errors.some((error) => error.code === 'KNO_FIELD_UNKNOWN' || error.code === 'KNO_FORBIDDEN_CONTENT'));
  }
});

test('rejects central bare-secret formats in otherwise-valid discovery statements', () => {
  for (const secret of Object.values(BARE_SECRETS)) {
    assert.equal(containsBareSecret(secret), true, secret);
    const result = validateDiscoveryCheckpoint(checkpoint({
      deltas: [{ ...checkpoint().deltas[0], statement: `The project uses ${secret} for bounded work.` }],
    }));
    assertRejectedWithoutEcho(result, secret);
  }
});

test('rejects central bare secrets hidden in nested candidate and checkpoint fields', () => {
  const nested = [
    {
      secret: BARE_SECRETS.github,
      input: {
        ...checkpoint(),
        note: `rotate ${BARE_SECRETS.github} before launch`,
      },
    },
    {
      secret: BARE_SECRETS.jwt,
      input: {
        ...checkpoint(),
        deltas: [{
          ...checkpoint().deltas[0],
          predecessorId: 'old-delta',
          correctionReason: `Replace the expired ${BARE_SECRETS.jwt} claim.`,
        }],
      },
    },
    {
      secret: BARE_SECRETS.slack,
      input: {
        ...checkpoint(),
        deltas: [{
          ...checkpoint().deltas[0],
          extra: { nested: { hint: `notify via ${BARE_SECRETS.slack}` } },
        }],
      },
    },
    {
      secret: BARE_SECRETS.postgres,
      input: {
        ...checkpoint(),
        extras: [{ nested: { uri: BARE_SECRETS.postgres } }],
      },
    },
  ] as const;

  for (const { secret, input } of nested) {
    assert.equal(containsBareSecret(secret), true, secret);
    assertRejectedWithoutEcho(validateDiscoveryCheckpoint(input), secret);
  }
});

test('does not construct a receipt when the checkpoint still carries a bare secret', () => {
  const secret = BARE_SECRETS.aws;
  const tainted = {
    ...checkpoint(),
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    deltas: [{
      ...checkpoint().deltas[0],
      statement: `Keep ${secret} out of durable knowledge.`,
      assertionClass: 'explicit_fact',
    }],
  } as unknown as ValidatedDiscoveryCheckpoint;

  const result = constructAcceptedCheckpointReceipt(tainted, accepted());
  assertRejectedWithoutEcho(result, secret);
});

test('rejects secret-shaped keys without echoing them in error fields', () => {
  const rootSecret = BARE_SECRETS.github;
  assert.equal(containsBareSecret(rootSecret), true);
  const root = validateDiscoveryCheckpoint({
    ...checkpoint(),
    [rootSecret]: 'benign',
  });
  assertRejectedWithoutEcho(root, rootSecret);
  if (root.ok) assert.fail('expected secret-shaped root key to be rejected');
  const rootForbidden = root.errors.filter((error) => error.code === 'KNO_FORBIDDEN_CONTENT' && error.field === 'checkpoint.<key>');
  assert.equal(rootForbidden.length, 1);
  assert.equal(root.errors.some((error) => (error.field ?? '').includes(rootSecret) || error.code === 'KNO_FIELD_UNKNOWN' && error.field?.includes(rootSecret)), false);

  const nestedSecret = BARE_SECRETS.slack;
  assert.equal(containsBareSecret(nestedSecret), true);
  const nested = validateDiscoveryCheckpoint({
    ...checkpoint(),
    deltas: [{
      ...checkpoint().deltas[0],
      [nestedSecret]: 'benign',
    }],
  });
  assertRejectedWithoutEcho(nested, nestedSecret);
  if (nested.ok) assert.fail('expected secret-shaped delta key to be rejected');
  const nestedForbidden = nested.errors.filter((error) => error.code === 'KNO_FORBIDDEN_CONTENT' && error.field === 'checkpoint.deltas.0.<key>');
  assert.equal(nestedForbidden.length, 1);

  const receipt = constructAcceptedCheckpointReceipt({
    ...checkpoint(),
    [rootSecret]: 'benign',
  } as unknown as ValidatedDiscoveryCheckpoint, accepted());
  assertRejectedWithoutEcho(receipt, rootSecret);
  assert.equal('value' in receipt, false);
});

test('rejects secret-shaped disposition keys without echoing them or emitting a receipt', () => {
  const secret = BARE_SECRETS.github;
  assert.equal(containsBareSecret(secret), true);
  const validated = validateDiscoveryCheckpoint(checkpoint());
  assert.equal(validated.ok, true);
  if (!validated.ok) return;

  const classKey = constructAcceptedCheckpointReceipt(validated.value, accepted({
    classDispositions: { stated: 'accept', [secret]: 'accept' } as unknown as AcceptanceDispositions['classDispositions'],
  }));
  assertRejectedWithoutEcho(classKey, secret);
  if (classKey.ok) assert.fail('expected secret-shaped class disposition key to be rejected');
  // Exactly one error for the key: fail-closed, no duplicate unknown-key report.
  assert.equal(classKey.errors.length, 1);
  assert.equal(classKey.errors[0].code, 'KNO_FORBIDDEN_CONTENT');
  assert.equal(classKey.errors[0].field, 'classDispositions.<key>');
  assert.equal('value' in classKey, false);

  const itemKey = constructAcceptedCheckpointReceipt(validated.value, accepted({
    itemDispositions: { [secret]: { disposition: 'accept' } },
  }));
  assertRejectedWithoutEcho(itemKey, secret);
  if (itemKey.ok) assert.fail('expected secret-shaped item disposition key to be rejected');
  assert.equal(itemKey.errors.length, 1);
  assert.equal(itemKey.errors[0].code, 'KNO_FORBIDDEN_CONTENT');
  assert.equal(itemKey.errors[0].field, 'itemDispositions.<key>');
  assert.equal('value' in itemKey, false);
});

test('treats inherited prototype keys as absent dispositions, not caller input', () => {
  // `toString`/`constructor` are valid deltaIds under ID_RE; only own properties may act as dispositions.
  for (const deltaId of ['toString', 'constructor', 'hasOwnProperty', '__proto__', 'valueOf', 'isPrototypeOf']) {
    const validated = validateDiscoveryCheckpoint(checkpoint({
      deltas: [{ ...checkpoint().deltas[0], deltaId, recordId: `record-${deltaId}` }],
    }));
    assert.equal(validated.ok, true, deltaId);
    if (!validated.ok) return;

    // Class-level accept must still apply: no phantom malformed disposition, no silent drop.
    const classFallback = constructAcceptedCheckpointReceipt(validated.value, accepted());
    assert.equal(classFallback.ok, true, deltaId);
    if (!classFallback.ok) return;
    assert.deepEqual(classFallback.value.acceptedDeltaIds, [deltaId]);
    assert.deepEqual(classFallback.value.itemDispositions, []);

    // An explicit own-property override for the same key still works and is typed correctly.
    const override = constructAcceptedCheckpointReceipt(validated.value, accepted({
      classDispositions: { stated: 'defer' },
      itemDispositions: { [deltaId]: { disposition: 'accept' } },
    }));
    assert.equal(override.ok, true, deltaId);
    if (!override.ok) return;
    assert.deepEqual(override.value.acceptedDeltaIds, [deltaId]);
    assert.equal(override.value.itemDispositions.length, 1);
    assert.equal(override.value.itemDispositions[0].deltaId, deltaId);
    assert.equal(override.value.itemDispositions[0].disposition, 'accept');
  }
});

test('keeps valid disposition keys and benign unknown keys out of raw error fields', () => {
  const validated = validateDiscoveryCheckpoint(checkpoint());
  assert.equal(validated.ok, true);
  if (!validated.ok) return;

  // Known-valid keys stay usable and are still named exactly in diagnostics.
  const valid = constructAcceptedCheckpointReceipt(validated.value, accepted({
    classDispositions: { stated: 'bogus' } as unknown as AcceptanceDispositions['classDispositions'],
  }));
  assert.equal(valid.ok, false);
  if (valid.ok) return;
  assert.equal(valid.errors.some((error) => error.code === 'KNO_CLASS_DISPOSITION_INVALID' && error.field === 'classDispositions.stated'), true);

  // Benign unknown keys keep their existing unknown-key codes with a safe placeholder field.
  const benign = constructAcceptedCheckpointReceipt(validated.value, accepted({
    classDispositions: { stated: 'accept', unexpected: 'accept' } as unknown as AcceptanceDispositions['classDispositions'],
    itemDispositions: { 'not-a-delta': { disposition: 'accept' } },
  }));
  assert.equal(benign.ok, false);
  if (benign.ok) return;
  assert.equal(benign.errors.some((error) => error.code === 'KNO_CLASS_DISPOSITION_UNKNOWN' && error.field === 'classDispositions.<key>'), true);
  assert.equal(benign.errors.some((error) => error.code === 'KNO_ITEM_DISPOSITION_UNKNOWN' && error.field === 'itemDispositions.<key>'), true);
  const serialized = JSON.stringify(benign);
  assert.equal(serialized.includes('unexpected'), false);
  assert.equal(serialized.includes('not-a-delta'), false);
});
