import test from 'node:test';
import assert from 'node:assert/strict';
import { containsBareSecret } from '../../security/redaction.js';
import {
  DISCOVERY_DELTA_CLASSES,
  DOMAIN_KINDS,
  KNOWLEDGE_SCHEMA_VERSION,
  constructAcceptedCheckpointReceipt,
  validateDiscoveryCheckpoint,
  type AcceptanceDispositions,
  type DiscoveryCheckpoint,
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

function assertRejectedWithoutEcho(result: ReturnType<typeof validateDiscoveryCheckpoint> | ReturnType<typeof constructAcceptedCheckpointReceipt>, secret: string): void {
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
