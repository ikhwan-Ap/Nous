import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { validateEventEnvelope } from '../../lifecycle/contracts.js';
import {
  KNOWLEDGE_ELIGIBLE_EVENT_TYPE,
  KNOWLEDGE_ELIGIBLE_EVENT_VERSION,
  buildKnowledgeEligibleEvent,
  readKnowledgeEligibleEvent,
} from '../eligible-event.js';

const PROJECT = '3f1c2b8e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
const BINDING = 'eb_9f2c4d6a8b0e1f3a5c7d9e1f2a3b4c5d';
const DIGEST = 'a'.repeat(64);

const base = {
  projectId: PROJECT,
  evidenceBindingId: BINDING,
  contentDigest: DIGEST,
  sizeBytes: 2048,
  sourceClass: 'architecture' as const,
  occurredAt: '2026-08-24T10:00:00.000Z',
};

describe('K1 eligible event envelope', () => {
  it('builds an envelope the lifecycle contract accepts', () => {
    const built = buildKnowledgeEligibleEvent(base);
    assert.equal(built.ok, true);
    if (!built.ok) return;
    assert.equal(built.envelope.type, KNOWLEDGE_ELIGIBLE_EVENT_TYPE);
    assert.equal(validateEventEnvelope(built.envelope).ok, true);
  });

  it('is NOT lifecycle:-prefixed, so the host projector cannot stall on it', () => {
    // A `lifecycle:` type unknown to WORKER_OWNED_LIFECYCLE_EVENTS makes the
    // projector return `unsupported_lifecycle_event`, which rolls back and
    // permanently stalls the projection lane.
    assert.equal(KNOWLEDGE_ELIGIBLE_EVENT_TYPE.startsWith('lifecycle:'), false);
  });

  it('carries only bounded identity: no path, prompt, body, or source', () => {
    const built = buildKnowledgeEligibleEvent(base);
    assert.equal(built.ok, true);
    if (!built.ok) return;
    assert.deepEqual(Object.keys(built.envelope.payload).sort(), [
      'contentDigest', 'eventVersion', 'evidenceBindingId',
      'schemaVersion', 'sizeBytes', 'sourceClass',
    ]);
    assert.equal(built.envelope.payload.eventVersion, KNOWLEDGE_ELIGIBLE_EVENT_VERSION);
    // projectId is envelope-level trusted scope, never a payload selector.
    assert.equal(built.envelope.projectId, PROJECT);
  });

  it('derives a deterministic identity: an exact retry is the same event', () => {
    const first = buildKnowledgeEligibleEvent(base);
    const again = buildKnowledgeEligibleEvent({ ...base, occurredAt: '2026-09-01T00:00:00.000Z' });
    assert.equal(first.ok && again.ok, true);
    if (!first.ok || !again.ok) return;
    // Same source identity at a different wall clock is still ONE event.
    assert.equal(first.envelope.idempotencyKey, again.envelope.idempotencyKey);
  });

  it('emits a DISTINCT event for a correction / new §7 binding version', () => {
    const first = buildKnowledgeEligibleEvent(base);
    const corrected = buildKnowledgeEligibleEvent({
      ...base,
      evidenceBindingId: 'eb_1111111111111111111111111111111f',
    });
    assert.equal(first.ok && corrected.ok, true);
    if (!first.ok || !corrected.ok) return;
    assert.notEqual(first.envelope.idempotencyKey, corrected.envelope.idempotencyKey);
  });

  it('emits a DISTINCT event when the content digest or size changes', () => {
    const first = buildKnowledgeEligibleEvent(base);
    const rebuilt = buildKnowledgeEligibleEvent({ ...base, contentDigest: 'b'.repeat(64) });
    const resized = buildKnowledgeEligibleEvent({ ...base, sizeBytes: 4096 });
    assert.equal(first.ok && rebuilt.ok && resized.ok, true);
    if (!first.ok || !rebuilt.ok || !resized.ok) return;
    assert.notEqual(first.envelope.idempotencyKey, rebuilt.envelope.idempotencyKey);
    assert.notEqual(first.envelope.idempotencyKey, resized.envelope.idempotencyKey);
  });

  it('refuses ineligible evidence classes: no event is built at all', () => {
    for (const sourceClass of ['greenfield_discovery', 'discovery_checkpoint', 'scratch', '']) {
      const built = buildKnowledgeEligibleEvent({ ...base, sourceClass: sourceClass as never });
      assert.equal(built.ok, false, `expected ${sourceClass} to be refused`);
    }
  });

  it('refuses malformed identity, oversize bodies, and non-canonical digests', () => {
    const cases = [
      { ...base, projectId: '' },
      { ...base, evidenceBindingId: 'has spaces' },
      { ...base, contentDigest: 'A'.repeat(64) },
      { ...base, contentDigest: 'abc' },
      { ...base, sizeBytes: -1 },
      { ...base, sizeBytes: 256 * 1024 + 1 },
      { ...base, sizeBytes: 1.5 },
    ];
    for (const input of cases) {
      assert.equal(buildKnowledgeEligibleEvent(input as never).ok, false, JSON.stringify(input));
    }
  });

  it('round-trips back into the exact metadata the K1 gate consumes', () => {
    const built = buildKnowledgeEligibleEvent(base);
    assert.equal(built.ok, true);
    if (!built.ok) return;
    const read = readKnowledgeEligibleEvent({
      projectId: PROJECT,
      eventType: KNOWLEDGE_ELIGIBLE_EVENT_TYPE,
      payload: built.envelope.payload,
    });
    assert.deepEqual(read, {
      projectId: PROJECT,
      evidenceId: BINDING,
      contentDigest: DIGEST,
      sizeBytes: 2048,
      sourceClass: 'architecture',
      schemaVersion: 1,
    });
  });

  it('fails closed on a poison payload rather than throwing', () => {
    const built = buildKnowledgeEligibleEvent(base);
    assert.equal(built.ok, true);
    if (!built.ok) return;
    const poison: unknown[] = [
      null,
      { projectId: PROJECT, eventType: KNOWLEDGE_ELIGIBLE_EVENT_TYPE, payload: null },
      { projectId: PROJECT, eventType: KNOWLEDGE_ELIGIBLE_EVENT_TYPE, payload: {} },
      { projectId: PROJECT, eventType: 'knowledge:other', payload: built.envelope.payload },
      { projectId: '', eventType: KNOWLEDGE_ELIGIBLE_EVENT_TYPE, payload: built.envelope.payload },
      {
        projectId: PROJECT,
        eventType: KNOWLEDGE_ELIGIBLE_EVENT_TYPE,
        payload: { ...built.envelope.payload, eventVersion: 'k1_eligible_event/v2' },
      },
      {
        projectId: PROJECT,
        eventType: KNOWLEDGE_ELIGIBLE_EVENT_TYPE,
        payload: { ...built.envelope.payload, sourceClass: 'greenfield_discovery' },
      },
      {
        // An extra key is a possible raw sink and must be refused wholesale.
        projectId: PROJECT,
        eventType: KNOWLEDGE_ELIGIBLE_EVENT_TYPE,
        payload: { ...built.envelope.payload, sourcePath: '/etc/passwd' },
      },
    ];
    for (const input of poison) {
      assert.equal(readKnowledgeEligibleEvent(input as never), null, JSON.stringify(input));
    }
  });

  it('reads projectId from the trusted envelope, never from the payload', () => {
    const built = buildKnowledgeEligibleEvent(base);
    assert.equal(built.ok, true);
    if (!built.ok) return;
    const read = readKnowledgeEligibleEvent({
      projectId: 'ffffffff-1a2b-4c3d-8e9f-0a1b2c3d4e5f',
      eventType: KNOWLEDGE_ELIGIBLE_EVENT_TYPE,
      payload: { ...built.envelope.payload, projectId: PROJECT },
    });
    // The smuggled payload projectId is refused as an unexpected key.
    assert.equal(read, null);
  });
});
