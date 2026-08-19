import assert from 'node:assert/strict';
import test from 'node:test';
import { computeResumeDigest } from '../../context/context-lock.js';
import { redactPayload } from '../../events/redact.js';
import {
  buildMainResumePublication,
  computeMainResumePublicationIdentity,
  publishMainResume,
} from '../main-resume-publication.js';
import { validateEventEnvelope } from '../contracts.js';

const now = '2026-08-17T10:00:00.000Z';

test('main resume publisher renders production input and binds project, source, digest, and renderer identity', () => {
  const sourceDigest = computeResumeDigest('projected-source');
  const result = buildMainResumePublication({
    projectId: 'nous',
    sourceDigest,
    resumeInput: {
      activePlan: { id: 'plan-1', title: 'Lifecycle MVP' },
      nextSafeAction: 'run focused tests',
    },
    now: () => now,
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  const { publication } = result;
  assert.equal(publication.envelope.type, 'lifecycle:main_resume:published');
  assert.equal(publication.envelope.sessionId, 'nous-main-resume');
  assert.equal(publication.envelope.payload.summary, publication.summary);
  assert.equal(publication.envelope.payload.digest, computeResumeDigest(publication.summary));
  assert.equal(publication.envelope.payload.sourceDigest, sourceDigest);
  assert.equal(publication.envelope.idempotencyKey, computeMainResumePublicationIdentity({
    projectId: 'nous',
    digest: publication.digest,
    sourceDigest,
    rendererVersion: publication.rendererVersion,
  }));
  assert.deepEqual(validateEventEnvelope(publication.envelope), { ok: true });
});

test('event persistence redaction preserves main resume sourceDigest', () => {
  const sourceDigest = computeResumeDigest('projected-source');
  const result = buildMainResumePublication({
    projectId: 'nous',
    sourceDigest,
    resumeInput: { nextSafeAction: 'run focused tests' },
    now: () => now,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const persisted = JSON.parse(JSON.stringify(redactPayload(result.publication.envelope.payload)));
  assert.equal(persisted.sourceDigest, sourceDigest);
  assert.equal(typeof persisted.summaryUnits, 'number');
  assert.equal('tokens' in persisted, false);
});

test('main resume publication identity is project-scoped and never host-session-scoped', () => {
  const common = {
    digest: computeResumeDigest('summary'),
    sourceDigest: computeResumeDigest('source'),
    rendererVersion: '8',
  };
  const first = computeMainResumePublicationIdentity({ projectId: 'nous', ...common });
  const replay = computeMainResumePublicationIdentity({ projectId: 'nous', ...common });
  const otherProject = computeMainResumePublicationIdentity({ projectId: 'other', ...common });
  assert.equal(first, replay);
  assert.notEqual(first, otherProject);
});

test('main resume publisher fails closed for invalid source digests and reports append dedupe honestly', async () => {
  const invalid = buildMainResumePublication({
    projectId: 'nous',
    sourceDigest: 'not-a-digest',
    resumeInput: {},
  });
  assert.deepEqual(invalid, { ok: false, error: 'invalid_source_digest' });

  const built = buildMainResumePublication({
    projectId: 'nous',
    sourceDigest: computeResumeDigest('source'),
    resumeInput: { nextSafeAction: 'continue safely' },
  });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  const deduped = await publishMainResume(built.publication, {
    append: async () => ({ ok: true, status: 'deduped', eventId: '42' }),
  });
  assert.deepEqual(deduped, { ok: true, status: 'deduped', eventId: '42' });
});
