import assert from 'node:assert/strict';
import test from 'node:test';
import {
  INGESTION_CLASSES,
  MAX_DURABLE_BODY_BYTES,
  MAX_METADATA_FIELDS,
  SANITIZER_DERIVATION_CONTRACT,
  admitIngestion,
  deriveSanitizerReceipt,
  type IngestionBody,
  type IngestionCandidate,
  type InspectedPath,
  type SanitizerDerivation,
} from '../ingestion-admission.js';
import { findForbiddenPayloadKey } from '../../lifecycle/contracts.js';

const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);

/** A path the caller inspected and proved contained, with no reparse point. */
const inspected = (path: string, overrides: Partial<InspectedPath> = {}): InspectedPath => ({
  path,
  containmentVerified: true,
  symlinkOrReparse: false,
  ...overrides,
});

const EVIDENCE_PATH = 'projects/proj-1/runtime/evidence/report.json';
const STAGING_PATH = 'projects/proj-1/runtime/staging/input.bin';

const base = (overrides: Partial<IngestionCandidate> = {}): IngestionCandidate => ({
  projectId: 'proj-1',
  ingestionId: 'ing-1',
  declaredClass: 'metadata_only',
  metadata: { exitCode: 0, outcome: 'verified' },
  ...overrides,
});

const durable = (overrides: Partial<IngestionCandidate> = {}): IngestionCandidate =>
  base({
    declaredClass: 'durable_bounded',
    metadata: undefined,
    body: { digest: DIGEST_A, sizeBytes: 1024, path: inspected(EVIDENCE_PATH) },
    ...overrides,
  });

const ephemeral = (overrides: Partial<IngestionCandidate> = {}): IngestionCandidate =>
  base({
    declaredClass: 'ephemeral_input',
    metadata: undefined,
    staging: inspected(STAGING_PATH),
    ...overrides,
  });

const derivation = (overrides: Partial<SanitizerDerivation> = {}): SanitizerDerivation => ({
  projectId: 'proj-1',
  ingestionId: 'ing-1',
  sanitizerId: 'transcript-redactor',
  sanitizerVersion: '1',
  inputDigest: DIGEST_A,
  inputSizeBytes: 4096,
  outputDigest: DIGEST_B,
  outputSizeBytes: 512,
  ...overrides,
});

// --- vocabulary ----------------------------------------------------------------

test('the four closed ingestion behaviors are the admission vocabulary', () => {
  assert.deepEqual([...INGESTION_CLASSES], [
    'metadata_only', 'durable_bounded', 'ephemeral_input', 'prohibited',
  ]);
});

// --- metadata_only -------------------------------------------------------------

test('metadata_only admits a bounded receipt and never a body or a destruction', () => {
  const admitted = admitIngestion(base());
  assert.equal(admitted.ok, true);
  assert.equal(admitted.ok && admitted.ingestionClass, 'metadata_only');
  assert.equal(admitted.ok && admitted.admitsBody, false);
  assert.equal(admitted.ok && admitted.destruction.requestable, false);
});

test('metadata_only rejects a candidate carrying a body', () => {
  const withBody = base({ body: { digest: DIGEST_A, sizeBytes: 10, path: inspected(EVIDENCE_PATH) } });
  assert.deepEqual(admitIngestion(withBody), {
    ok: false, ingestionClass: 'metadata_only', error: 'metadata_only:body_present',
  });
});

test('metadata_only requires the bounded receipt it claims to be', () => {
  assert.deepEqual(admitIngestion(base({ metadata: undefined })), {
    ok: false, ingestionClass: 'metadata_only', error: 'metadata_only:metadata_required',
  });
});

test('raw payload keys in metadata are prohibited, not admitted', () => {
  for (const key of ['stdout', 'transcript', 'promptText', 'tool_output', 'sourceCode', 'diff']) {
    const admitted = admitIngestion(base({ metadata: { [key]: 'x' } }));
    assert.equal(admitted.ok, false, `${key} must not be admitted`);
    assert.equal(admitted.ok === false && admitted.ingestionClass, 'prohibited');
  }
});

test('metadata is bounded in field count, value size, and scalar shape', () => {
  const wide = Object.fromEntries(
    Array.from({ length: MAX_METADATA_FIELDS + 1 }, (_u, index) => [`field${index}`, index]),
  );
  assert.deepEqual(admitIngestion(base({ metadata: wide })), {
    ok: false, ingestionClass: 'metadata_only', error: `metadata:too_many_fields:${MAX_METADATA_FIELDS}`,
  });
  assert.equal(admitIngestion(base({ metadata: { note: 'x'.repeat(4096) } })).ok, false);
  // A nested object is an unbounded body in disguise.
  assert.equal(admitIngestion(base({ metadata: { nested: { a: 1 } } })).ok, false);
});

// --- forbidden keys anywhere in the candidate -----------------------------------

test('a forbidden key is prohibited wherever it rides in the candidate', () => {
  const SECRET = 'super-secret-value';
  const locations: Array<[string, IngestionCandidate]> = [
    ['top_level', { ...base(), stdout: SECRET } as IngestionCandidate],
    ['body', durable({ body: { digest: DIGEST_A, sizeBytes: 8, path: inspected(EVIDENCE_PATH), transcript: SECRET } as IngestionBody })],
    ['body.path', durable({
      body: { digest: DIGEST_A, sizeBytes: 8, path: { ...inspected(EVIDENCE_PATH), promptText: SECRET } as InspectedPath },
    })],
    ['staging', ephemeral({ staging: { ...inspected(STAGING_PATH), toolOutput: SECRET } as InspectedPath })],
  ];
  for (const [where, candidate] of locations) {
    const admitted = admitIngestion(candidate);
    assert.equal(admitted.ok, false, `${where} must not be admitted`);
    assert.equal(admitted.ok === false && admitted.ingestionClass, 'prohibited', where);
    // The denial carries a closed code only: never the detected value, and
    // never a path that a rejected candidate could have smuggled out.
    assert.equal(admitted.ok === false && admitted.error, 'prohibited:raw_payload_key', where);
    assert.equal(JSON.stringify(admitted).includes(SECRET), false, `${where} must not echo the value`);
    assert.equal('destruction' in admitted, false, where);
  }
});

test('a cyclic or over-deep candidate fails closed rather than throwing', () => {
  const cyclic = ephemeral() as IngestionCandidate & { self?: unknown };
  cyclic.self = cyclic;
  const admitted = admitIngestion(cyclic);
  assert.equal(admitted.ok, false);
  assert.equal(admitted.ok === false && admitted.ingestionClass, 'prohibited');
});

// --- metadata bounds apply to every non-prohibited class ------------------------

test('metadata stays optional but is bounded for every admitting class', () => {
  // Present and bounded: admitted, and the class-specific verdict is unchanged.
  const durableWith = admitIngestion(durable({ metadata: { exitCode: 0 } }));
  assert.equal(durableWith.ok, true);
  assert.equal(durableWith.ok && durableWith.admitsBody, true);

  const ephemeralWith = admitIngestion(ephemeral({ metadata: { outcome: 'derived' } }));
  assert.equal(ephemeralWith.ok, true);
  assert.equal(ephemeralWith.ok && ephemeralWith.destruction.requestable, true);

  // Absent: still admitted, since only metadata_only requires a receipt.
  assert.equal(admitIngestion(durable()).ok, true);
  assert.equal(admitIngestion(ephemeral()).ok, true);
});

test('unbounded metadata is refused for durable_bounded and ephemeral_input too', () => {
  const wide = Object.fromEntries(
    Array.from({ length: MAX_METADATA_FIELDS + 1 }, (_u, index) => [`field${index}`, index]),
  );
  // Class-neutral codes: the same bound is being enforced for every class.
  assert.deepEqual(admitIngestion(durable({ metadata: wide })), {
    ok: false, ingestionClass: 'durable_bounded', error: `metadata:too_many_fields:${MAX_METADATA_FIELDS}`,
  });
  assert.deepEqual(admitIngestion(ephemeral({ metadata: { nested: { a: 1 } } })), {
    ok: false, ingestionClass: 'ephemeral_input', error: 'metadata:non_scalar_field',
  });
  assert.equal(admitIngestion(durable({ metadata: { note: 'x'.repeat(4096) } })).ok, false);
  assert.equal(admitIngestion(ephemeral({ metadata: { note: 'x'.repeat(4096) } })).ok, false);
  // An oversize-metadata refusal must not hand back a deletable path.
  const refused = admitIngestion(ephemeral({ metadata: wide }));
  assert.equal('destruction' in refused, false);
});

// --- durable_bounded -----------------------------------------------------------

test('durable_bounded admits contained immutable evidence body metadata', () => {
  const admitted = admitIngestion(durable());
  assert.equal(admitted.ok, true);
  assert.equal(admitted.ok && admitted.ingestionClass, 'durable_bounded');
  assert.equal(admitted.ok && admitted.admitsBody, true);
  // Durable evidence is immutable: it is never a destruction target.
  assert.equal(admitted.ok && admitted.destruction.requestable, false);
});

test('durable_bounded separates UUID authority scope from filesystem project slug', () => {
  const admitted = admitIngestion(durable({
    projectId: 'b4c8da69-2532-4bb1-83d6-47fc48626e5d',
    projectSlug: 'proj-1',
  }));
  assert.equal(admitted.ok, true);

  const liedAboutPath = admitIngestion(durable({
    projectId: 'b4c8da69-2532-4bb1-83d6-47fc48626e5d',
    projectSlug: 'proj-1',
    body: {
      digest: DIGEST_A,
      sizeBytes: 1024,
      path: inspected('projects/b4c8da69-2532-4bb1-83d6-47fc48626e5d/runtime/evidence/report.json'),
    },
  }));
  assert.deepEqual(liedAboutPath, {
    ok: false,
    ingestionClass: 'durable_bounded',
    error: 'durable_bounded:path_not_contained',
  });
});

test('durable_bounded requires the body it promises', () => {
  assert.deepEqual(admitIngestion(durable({ body: undefined })), {
    ok: false, ingestionClass: 'durable_bounded', error: 'durable_bounded:body_required',
  });
});

test('a durable body outside the contained project evidence area is refused', () => {
  const uncontained = [
    'projects/proj-2/runtime/evidence/report.json', // foreign project
    'projects/proj-1/runtime/staging/report.json', // not the evidence area
    'src/lib/evidence/report.json', // repo source
    '/etc/passwd', // host
    'C:/Windows/System32/config',
    '../../escape.json',
  ];
  for (const path of uncontained) {
    const admitted = admitIngestion(durable({ body: { digest: DIGEST_A, sizeBytes: 8, path: inspected(path) } }));
    assert.equal(admitted.ok, false, `${path} must not be admitted`);
  }
});

test('an unverified or reparse-point body path fails closed', () => {
  const unverified = inspected(EVIDENCE_PATH, { containmentVerified: false });
  assert.equal(admitIngestion(durable({ body: { digest: DIGEST_A, sizeBytes: 8, path: unverified } })).ok, false);
  const reparse = inspected(EVIDENCE_PATH, { symlinkOrReparse: true });
  assert.equal(admitIngestion(durable({ body: { digest: DIGEST_A, sizeBytes: 8, path: reparse } })).ok, false);
});

test('body digest and byte count are validated', () => {
  const bad = (digest: string, sizeBytes: number) =>
    admitIngestion(durable({ body: { digest, sizeBytes, path: inspected(EVIDENCE_PATH) } })).ok;
  assert.equal(bad('not-a-digest', 8), false);
  assert.equal(bad(DIGEST_A.toUpperCase(), 8), false);
  assert.equal(bad(DIGEST_A, -1), false);
  assert.equal(bad(DIGEST_A, 1.5), false);
  assert.equal(bad(DIGEST_A, MAX_DURABLE_BODY_BYTES + 1), false);
  assert.equal(bad(DIGEST_A, 0), true);
});

// --- ephemeral_input -----------------------------------------------------------

test('ephemeral_input is transient and may request destruction of a Nous-owned staging path', () => {
  const admitted = admitIngestion(ephemeral());
  assert.equal(admitted.ok, true);
  assert.equal(admitted.ok && admitted.ingestionClass, 'ephemeral_input');
  // Raw input never becomes canonical evidence.
  assert.equal(admitted.ok && admitted.admitsBody, false);
  assert.equal(admitted.ok && admitted.destruction.requestable, true);
  assert.equal(
    admitted.ok && admitted.destruction.requestable && admitted.destruction.ownedPath,
    STAGING_PATH,
  );
});

test('ephemeral input with no staging path admits but requests no destruction', () => {
  const admitted = admitIngestion(ephemeral({ staging: undefined }));
  assert.equal(admitted.ok, true);
  assert.equal(admitted.ok && admitted.destruction.requestable, false);
});

test('a path Nous does not own is never marked deletable', () => {
  const foreign = [
    'projects/proj-2/runtime/staging/input.bin', // another project
    '/etc/passwd', // host
    '/var/log/syslog',
    'C:/Users/Someone/Documents/notes.txt',
    '\\\\server\\share\\file.bin', // UNC
    'src/lib/evidence/claim-anchor.ts', // repo source
    'package.json',
    'projects/proj-1/runtime/../../../escape.bin', // traversal
    'projects/proj-1/runtime', // the root itself, not a contained child
    '',
  ];
  for (const path of foreign) {
    const admitted = admitIngestion(ephemeral({ staging: inspected(path) }));
    assert.equal(
      admitted.ok && admitted.destruction.requestable,
      false,
      `${path} must never be deletable`,
    );
  }
});

test('a secret-bearing path is never marked deletable', () => {
  for (const path of [
    'projects/proj-1/runtime/staging/.env',
    'projects/proj-1/runtime/staging/.env.local',
    'projects/proj-1/runtime/staging/id_rsa.pem',
    'projects/proj-1/runtime/staging/service.key',
    'projects/proj-1/runtime/staging/credentials.json',
  ]) {
    const admitted = admitIngestion(ephemeral({ staging: inspected(path) }));
    assert.equal(admitted.ok && admitted.destruction.requestable, false, `${path} must never be deletable`);
  }
});

test('the deletable path is the validated normalized path, not the raw input', () => {
  // Backslash input normalizes to the canonical owned path that was actually
  // validated. Returning the raw spelling would hand a deleter a string the
  // containment check never graded.
  const backslash = 'projects\\proj-1\\runtime\\staging\\input.bin';
  const admitted = admitIngestion(ephemeral({ staging: inspected(backslash) }));
  assert.equal(admitted.ok, true);
  assert.equal(admitted.ok && admitted.destruction.requestable, true);
  assert.equal(
    admitted.ok && admitted.destruction.requestable && admitted.destruction.ownedPath,
    STAGING_PATH,
  );
});

test('the validated path is read exactly once, so a getter cannot swap it', () => {
  // A re-read is the whole vulnerability: validate a benign path, then serve a
  // hostile one. A counting getter proves the value is consumed a single time.
  let reads = 0;
  const staging = {
    get path() {
      reads += 1;
      return reads === 1 ? STAGING_PATH : '/etc/passwd';
    },
    containmentVerified: true,
    symlinkOrReparse: false,
  } as InspectedPath;

  const admitted = admitIngestion(ephemeral({ staging }));
  assert.equal(admitted.ok, true);
  assert.equal(admitted.ok && admitted.destruction.requestable, true);
  assert.equal(reads, 1, 'staging.path must be read exactly once');
  assert.equal(
    admitted.ok && admitted.destruction.requestable && admitted.destruction.ownedPath,
    STAGING_PATH,
  );
});

test('an unverified or reparse-point staging path is never marked deletable', () => {
  const unverified = admitIngestion(ephemeral({ staging: inspected(STAGING_PATH, { containmentVerified: false }) }));
  assert.equal(unverified.ok && unverified.destruction.requestable, false);
  const reparse = admitIngestion(ephemeral({ staging: inspected(STAGING_PATH, { symlinkOrReparse: true }) }));
  assert.equal(reparse.ok && reparse.destruction.requestable, false);
});

test('canonical evidence is never an ephemeral destruction target', () => {
  const admitted = admitIngestion(ephemeral({ staging: inspected(EVIDENCE_PATH) }));
  assert.equal(admitted.ok && admitted.destruction.requestable, false);
});

// --- prohibited ----------------------------------------------------------------

test('prohibited always rejects and never admits', () => {
  const declared = admitIngestion(base({ declaredClass: 'prohibited' }));
  assert.deepEqual(declared, { ok: false, ingestionClass: 'prohibited', error: 'prohibited:rejected' });
  // Even a candidate that is otherwise perfectly formed cannot be admitted.
  const wellFormed = admitIngestion(durable({ declaredClass: 'prohibited' }));
  assert.equal(wellFormed.ok, false);
});

test('prohibited never yields a deletable path', () => {
  const admitted = admitIngestion(ephemeral({ declaredClass: 'prohibited' }));
  assert.equal(admitted.ok, false);
  assert.equal('destruction' in admitted, false);
});

// --- fail-closed identity ------------------------------------------------------

test('an unknown or absent class fails closed', () => {
  for (const declaredClass of ['durable', 'public', '', undefined, null, 7]) {
    const admitted = admitIngestion(base({ declaredClass: declaredClass as never }));
    assert.deepEqual(admitted, { ok: false, ingestionClass: null, error: 'unknown_ingestion_class' });
  }
});

test('malformed candidate identity fails closed', () => {
  assert.equal(admitIngestion(base({ projectId: '' })).ok, false);
  assert.equal(admitIngestion(base({ projectId: 'x'.repeat(200) })).ok, false);
  assert.equal(admitIngestion(base({ ingestionId: 'bad id' })).ok, false);
  assert.equal(admitIngestion(null as never).ok, false);
});

// --- sanitizer derivation receipt ----------------------------------------------

test('a derivation receipt is deterministic and carries only bounded scalars', () => {
  const first = deriveSanitizerReceipt(derivation());
  const second = deriveSanitizerReceipt(derivation());
  assert.equal(first.ok, true);
  assert.deepEqual(first, second);

  assert.ok(first.ok);
  assert.deepEqual(Object.keys(first.receipt).sort(), [
    'contract', 'derivationDigest', 'ingestionId', 'inputDigest', 'inputSizeBytes',
    'outputDigest', 'outputSizeBytes', 'projectId', 'receiptId', 'sanitizerId', 'sanitizerVersion',
  ]);
  assert.equal(first.receipt.contract, SANITIZER_DERIVATION_CONTRACT);
  assert.match(first.receipt.derivationDigest, /^[0-9a-f]{64}$/);

  // No raw body/prompt/stdout/stderr/tool-payload field, per the repo's own
  // forbidden-key definition. A regex over the serialized receipt would be the
  // wrong test: `sanitizerId: 'transcript-redactor'` is a legitimate sanitizer
  // *name*, and matching it would assert a falsehood about the payload.
  assert.equal(findForbiddenPayloadKey(first.receipt), null);
  // Every field is a bounded scalar, which is what makes the above sufficient:
  // no nested container can hide a body the key scan would have to find.
  for (const value of Object.values(first.receipt)) {
    assert.notEqual(typeof value, 'object', 'receipt fields must be bounded scalars');
    if (typeof value === 'string') assert.ok(value.length <= 128);
  }
});

test('a sanitizer version change derives a new identity rather than rewriting one', () => {
  const first = deriveSanitizerReceipt(derivation());
  const bumped = deriveSanitizerReceipt(derivation({ sanitizerVersion: '2' }));
  assert.ok(first.ok && bumped.ok);
  assert.notEqual(first.receipt.derivationDigest, bumped.receipt.derivationDigest);
  assert.notEqual(first.receipt.receiptId, bumped.receipt.receiptId);
});

test('distinct field sequences cannot collide in the derivation digest', () => {
  const left = deriveSanitizerReceipt(derivation({ sanitizerId: 'ab', sanitizerVersion: '1' }));
  const right = deriveSanitizerReceipt(derivation({ sanitizerId: 'a', sanitizerVersion: 'b1' }));
  assert.ok(left.ok && right.ok);
  assert.notEqual(left.receipt.derivationDigest, right.receipt.derivationDigest);
});

test('derivation identities, digests, and byte counts are validated', () => {
  assert.deepEqual(deriveSanitizerReceipt(derivation({ projectId: '' })), {
    ok: false, error: 'invalid_project_id',
  });
  assert.equal(deriveSanitizerReceipt(derivation({ ingestionId: 'bad id' })).ok, false);
  assert.equal(deriveSanitizerReceipt(derivation({ sanitizerId: '' })).ok, false);
  assert.equal(deriveSanitizerReceipt(derivation({ sanitizerVersion: 'v 1' })).ok, false);
  assert.equal(deriveSanitizerReceipt(derivation({ inputDigest: 'short' })).ok, false);
  assert.equal(deriveSanitizerReceipt(derivation({ outputDigest: DIGEST_B.toUpperCase() })).ok, false);
  assert.equal(deriveSanitizerReceipt(derivation({ inputSizeBytes: -1 })).ok, false);
  assert.equal(deriveSanitizerReceipt(derivation({ outputSizeBytes: 2.5 })).ok, false);
  assert.equal(deriveSanitizerReceipt(derivation({ outputSizeBytes: Number.MAX_SAFE_INTEGER })).ok, false);
  assert.equal(deriveSanitizerReceipt(null as never).ok, false);
});

test('a derivation carrying an unexpected field is refused rather than truncated', () => {
  // An extra key is how a raw body would ride along into a "bounded" receipt.
  const smuggled = { ...derivation(), stdout: 'secret output' } as SanitizerDerivation;
  assert.deepEqual(deriveSanitizerReceipt(smuggled), { ok: false, error: 'unexpected_field' });
});
