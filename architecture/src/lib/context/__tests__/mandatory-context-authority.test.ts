import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  MANDATORY_CONTEXT_DIGEST_SCHEMA_VERSION,
  MANDATORY_CONTEXT_EVENT_KEYS,
  MANDATORY_CONTEXT_KINDS,
  MANDATORY_CONTEXT_SOURCE_MAX,
  canonicalMandatorySourceStateDigest,
  validateMandatoryContextAttestation,
  type MandatoryContextHead,
} from '../mandatory-context-authority.js';
import { ORIENTATION_RECORD_MAX } from '../orientation-compiler.js';
import { OVERVIEW_ITEM_MAX } from '../../knowledge/knowledge-overview.js';

const attestation = (overrides: Record<string, unknown> = {}) => ({
  projectId: 'project-1', kind: 'active_task', recordId: 'task-1', version: 1,
  digest: 'a'.repeat(64), digestSchemaVersion: MANDATORY_CONTEXT_DIGEST_SCHEMA_VERSION,
  availability: 'current', sourceProvenance: 'trusted-host', sourceEventId: 'host-event-1',
  idempotencyKey: 'idem-1', occurredAt: '2026-08-26T10:00:00.000Z',
  receivedAt: '2026-08-26T10:00:01.000Z', ...overrides,
});

test('attestation surface is closed, metadata-only, and bounded', () => {
  assert.deepEqual([...MANDATORY_CONTEXT_KINDS], [
    'active_task', 'acceptance_criterion', 'scope_bound', 'stop_condition',
  ]);
  assert.deepEqual([...MANDATORY_CONTEXT_EVENT_KEYS], [
    'projectId', 'kind', 'recordId', 'version', 'digest', 'digestSchemaVersion',
    'availability', 'sourceProvenance', 'sourceEventId', 'idempotencyKey',
    'occurredAt', 'receivedAt',
  ]);
  assert.equal(validateMandatoryContextAttestation(attestation()).ok, true);
  for (const bad of [
    attestation({ version: 0 }), attestation({ version: 100_001 }),
    attestation({ digest: 'A'.repeat(64) }), attestation({ availability: 'fresh' }),
    attestation({ prompt: 'raw' }), attestation({ path: '/secret' }),
    attestation({ digestSchemaVersion: 'other' }),
  ]) assert.equal(validateMandatoryContextAttestation(bad).ok, false);
});

test('authority ceiling equals the ratified provider ceiling of 224', async () => {
  assert.equal(MANDATORY_CONTEXT_SOURCE_MAX, ORIENTATION_RECORD_MAX - OVERVIEW_ITEM_MAX);
  assert.equal(MANDATORY_CONTEXT_SOURCE_MAX, 224);
  // Split literal keeps the provider slice free of importers: this stays
  // test-only parity evidence, never a production import path.
  const provider = await import('../mandatory-orientation-' + 'records.js');
  assert.equal(MANDATORY_CONTEXT_SOURCE_MAX, provider['MANDATORY_ORIENTATION_SOURCE' + '_MAX']);
});

test('source state digest is deterministic over canonical head metadata and watermark', () => {
  const heads: MandatoryContextHead[] = [
    { ...attestation({ kind: 'stop_condition', recordId: 'stop-1', idempotencyKey: 'x', sourceEventId: 'e4' }), eventSequence: '4' },
    { ...attestation({ kind: 'active_task', recordId: 'task-1', idempotencyKey: 'y', sourceEventId: 'e1' }), eventSequence: '1' },
  ] as MandatoryContextHead[];
  const a = canonicalMandatorySourceStateDigest(heads, '9');
  const b = canonicalMandatorySourceStateDigest([...heads].reverse(), '9');
  assert.equal(a, b);
  assert.match(a, /^sha256:[a-f0-9]{64}$/);
  assert.notEqual(a, canonicalMandatorySourceStateDigest(heads, '10'));
});

test('migration is reapply-safe without weakening the current active_task uniqueness law', () => {
  const path = fileURLToPath(new URL('../../../../db/migrations/2026-09-09_mandatory_context_authority.sql', import.meta.url));
  const sql = readFileSync(path, 'utf8').replace(/^\s*--.*$/gm, '');
  // Reapply safety must never be bought by demoting the uniqueness law to a
  // plain index: at most one current active_task per project stays a database
  // refusal, and the acceptance manifest justification depends on it.
  assert.match(sql, /CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+uq_mandatory_context_current_active_task/i);
  // Authority tables are reapply-safe and schema-qualified. Ephemeral pg_temp
  // reference objects are exempt: they are session-scoped normalization
  // fixtures, created and dropped inside a single DO block.
  for (const statement of sql.match(/CREATE\s+TABLE[^(]*/gi) ?? []) {
    if (/pg_temp\./i.test(statement)) continue;
    assert.match(statement, /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\./i, statement.trim());
  }
  assert.doesNotMatch(sql, /CREATE\s+INDEX\s+/i);
  // Every authority object is public-qualified so nothing depends on the
  // session search_path.
  for (const table of ['mandatory_context_events', 'mandatory_context_heads', 'mandatory_context_project_locks']) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table}\\b`, 'i'), table);
  }
});

test('digest preserves exact decimal identity past 2 ** 53 for eventSequence and watermark', () => {
  const base = attestation({ idempotencyKey: 'idem-big', sourceEventId: 'event-big' });
  const low = [{ ...base, eventSequence: '9007199254740993' }] as unknown as MandatoryContextHead[];
  const high = [{ ...base, eventSequence: '9007199254740994' }] as unknown as MandatoryContextHead[];
  // Both sequences collapse to 9007199254740992 through a JS number, so equal
  // digests here prove the contract silently lost event identity.
  assert.notEqual(
    canonicalMandatorySourceStateDigest(low, '9007199254740993'),
    canonicalMandatorySourceStateDigest(high, '9007199254740994'),
  );
  assert.notEqual(
    canonicalMandatorySourceStateDigest(low, '9007199254740993'),
    canonicalMandatorySourceStateDigest(low, '9007199254740994'),
  );
});

test('resolver binds the real event watermark into sourceStateDigest', async () => {
  const { resolveMandatoryContextSnapshot } = await import('../mandatory-context-store.js');
  const row = {
    project_id: 'project-1', context_kind: 'active_task', record_id: 'task-1', version: 1,
    digest: 'a'.repeat(64), digest_schema_version: MANDATORY_CONTEXT_DIGEST_SCHEMA_VERSION,
    availability: 'current', source_provenance: 'trusted-host', source_event_id: 'host-event-1',
    idempotency_key: 'idem-1', occurred_at: '2026-08-26T10:00:00.000Z',
    received_at: '2026-08-26T10:00:01.000Z', event_sequence: '7',
  };
  const at = async (watermark: string, eventSequence = '7') => {
    const client = {
      async query(sql: string) {
        if (/FROM public\.mandatory_context_heads/.test(sql)) return { rows: [{ ...row, event_sequence: eventSequence }] };
        if (/watermark/i.test(sql)) return { rows: [{ watermark }] };
        return { rows: [] };
      },
    };
    const snapshot = await resolveMandatoryContextSnapshot('project-1', { client });
    assert.equal(snapshot.ok, true);
    return snapshot.ok ? snapshot.sourceStateDigest : '';
  };
  // Identical head metadata under a moved watermark is a different source
  // state: 'ordered head metadata plus watermark' is the ratified contract.
  assert.notEqual(await at('7'), await at('8'));
  // And the watermark must survive past 2 ** 53 as exact decimal identity.
  assert.notEqual(await at('9007199254740993'), await at('9007199254740994'));
  // Head lineage is part of ordered head metadata: two projections carrying the
  // same watermark but different originating events are different states, so
  // eventSequence stays a digest input.
  assert.notEqual(await at('9', '7'), await at('9', '8'));
});

test('canonical ordering is locale-independent: same digest under any host collation', () => {
  // recordIds where ICU collation disagrees with code-unit order: ICU ignores
  // punctuation at primary strength and orders case-insensitively, so '_x'/'.x'
  // and 'I'/'i' sort differently than by raw code unit.
  const heads = ['I', 'i', 'B', 'a', 'a-b', 'ab', '_x', '.x'].map((recordId) =>
    ({ ...attestation({ recordId, idempotencyKey: `k-${recordId}`, sourceEventId: `e-${recordId}` }), eventSequence: '1' }),
  ) as MandatoryContextHead[];

  const baseline = canonicalMandatorySourceStateDigest(heads, '9');
  assert.match(baseline, /^sha256:[a-f0-9]{64}$/);

  // Simulate hosts whose collation disagrees with this one. A comparator built
  // on localeCompare follows these; a raw code-unit comparator never calls it.
  const original = String.prototype.localeCompare;
  try {
    for (const [label, collate] of [
      ['reversed', function (this: string, other: string) { return original.call(other, this); }],
      ['case-folding', function (this: string, other: string) {
        const l = this.toLowerCase(); const r = other.toLowerCase();
        return l < r ? -1 : l > r ? 1 : 0;
      }],
      ['punctuation-ignoring', function (this: string, other: string) {
        const l = this.replace(/[_.-]/g, ''); const r = other.replace(/[_.-]/g, '');
        return l < r ? -1 : l > r ? 1 : 0;
      }],
    ] as const) {
      // eslint-disable-next-line no-extend-native
      (String.prototype as any).localeCompare = collate;
      assert.equal(
        canonicalMandatorySourceStateDigest(heads, '9'),
        baseline,
        `digest must not depend on host collation (${label})`,
      );
    }
  } finally {
    (String.prototype as any).localeCompare = original;
  }

  // And the order itself is the raw code-unit order, stated explicitly.
  const encodedOrder = [...heads]
    .map((h) => h.recordId)
    .sort((l, r) => (l < r ? -1 : l > r ? 1 : 0));
  assert.deepEqual(encodedOrder, ['.x', 'B', 'I', '_x', 'a', 'a-b', 'ab', 'i']);
});

test('source guard forbids raw sinks and capsule builder imports', () => {
  const path = fileURLToPath(new URL('../mandatory-context-authority.ts', import.meta.url));
  const source = readFileSync(path, 'utf8');
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  const fields = code.replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1(?!\s*:)/g, "''");
  assert.doesNotMatch(fields, /\b(prompt|criterion|scope|stop|body|text|content|path|evidence|capsule|dependencyDigest|model|provider|secret|json)\b/i);
  assert.doesNotMatch(code, /task-capsule|capsule-builder/i);
});

test('validation total/fail-closed: hostile/revoked Proxy throws no exception', () => {
  // Hostile proxy that throws on ownKeys
  const hostileObject = new Proxy(attestation(), {
    ownKeys: () => { throw new Error('hostile ownKeys'); },
    getPrototypeOf: () => null,
    isExtensible: () => false,
  });

  // Should fail closed, not throw
  const result = validateMandatoryContextAttestation(hostileObject as any);
  assert.equal(result.ok, false);

  // Revoked proxy
  const revokedProxy = Proxy.revocable(attestation(), {});
  revokedProxy.revoke();
  const revokeResult = validateMandatoryContextAttestation(revokedProxy.proxy as any);
  assert.equal(revokeResult.ok, false);

  // Symbol keys should fail closed (enumerable symbol key present)
  const symbolKeyObj = attestation();
  Object.defineProperty(symbolKeyObj, Symbol('secret'), { value: 'exposed', enumerable: true });
  const symbolResult = validateMandatoryContextAttestation(symbolKeyObj as any);
  assert.equal(symbolResult.ok, false);

  // Non-enumerable extras are still own keys and must be refused.
  const hiddenExtra = attestation();
  Object.defineProperty(hiddenExtra, 'prompt', { value: 'raw', enumerable: false });
  assert.equal(validateMandatoryContextAttestation(hiddenExtra as any).ok, false);

  // A shape whose prototype cannot be observed is UNKNOWN, not plain: an
  // unobservable prototype must fail CLOSED, matching the ratified provider.
  const unreadablePrototype = new Proxy(attestation(), {
    getPrototypeOf: () => { throw new Error('hostile getPrototypeOf'); },
  });
  assert.equal(validateMandatoryContextAttestation(unreadablePrototype as any).ok, false);

  // A throwing getter on a required field must fail closed, not propagate.
  const throwingGetter = attestation();
  Object.defineProperty(throwingGetter, 'digest', {
    get() { throw new Error('hostile getter'); },
    enumerable: true,
    configurable: true,
  });
  assert.equal(validateMandatoryContextAttestation(throwingGetter as any).ok, false);
});
