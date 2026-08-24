/**
 * The promoter-side emit hook: an eligible event is announced transactionally
 * with the binding admission that made it eligible, or not at all.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { validateEventEnvelope } from '../../lifecycle/contracts.js';
import { KNOWLEDGE_ELIGIBLE_EVENT_TYPE, readKnowledgeEligibleEvent } from '../eligible-event.js';
import { emitKnowledgeEligibleEvent } from '../eligible-emit.js';

const PROJECT = '3f1c2b8e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
const BINDING = 'eb_9f2c4d6a8b0e1f3a5c7d9e1f2a3b4c5d';
const DIGEST = 'a'.repeat(64);

const admission = {
  projectId: PROJECT,
  evidenceBindingId: BINDING,
  contentDigest: DIGEST,
  sizeBytes: 2048,
  artifactClass: 'architecture',
  occurredAt: '2026-08-24T10:00:00.000Z',
};

function recordingAppend(result: 'success' | 'deduped' | 'fail' = 'success') {
  const appended: any[] = [];
  return {
    appended,
    append: async (envelope: any) => {
      appended.push(envelope);
      if (result === 'fail') return { ok: false, status: 'failed', error: 'append_failed' };
      return { ok: true, status: result, eventId: '99', event: envelope };
    },
  };
}

describe('K1 eligible event emit hook', () => {
  it('emits exactly one bounded event for an eligible admission', async () => {
    const rec = recordingAppend();
    const result = await emitKnowledgeEligibleEvent(admission, { append: rec.append as never });
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.status, 'emitted');
    assert.equal(rec.appended.length, 1);
    assert.equal(rec.appended[0].type, KNOWLEDGE_ELIGIBLE_EVENT_TYPE);
    assert.equal(validateEventEnvelope(rec.appended[0]).ok, true);
  });

  it('emits NOTHING for an ineligible artifact class', async () => {
    for (const artifactClass of ['greenfield_discovery', 'discovery_checkpoint', 'scratch_note', '']) {
      const rec = recordingAppend();
      const result = await emitKnowledgeEligibleEvent(
        { ...admission, artifactClass },
        { append: rec.append as never },
      );
      // Not an error: most promotions are simply not K1 sources.
      assert.equal(result.ok, true, artifactClass);
      assert.equal(result.ok && result.status, 'skipped', artifactClass);
      assert.equal(rec.appended.length, 0, artifactClass);
    }
  });

  it('emits nothing when the binding is absent (no admission happened)', async () => {
    const rec = recordingAppend();
    const result = await emitKnowledgeEligibleEvent(
      { ...admission, evidenceBindingId: '' },
      { append: rec.append as never },
    );
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.status, 'skipped');
    assert.equal(rec.appended.length, 0);
  });

  it('emits nothing for an oversize or malformed source', async () => {
    for (const override of [
      { sizeBytes: 256 * 1024 + 1 },
      { sizeBytes: -1 },
      { contentDigest: 'A'.repeat(64) },
      { projectId: 'not a uuid or id!' },
    ]) {
      const rec = recordingAppend();
      const result = await emitKnowledgeEligibleEvent(
        { ...admission, ...override },
        { append: rec.append as never },
      );
      assert.equal(result.ok, true, JSON.stringify(override));
      assert.equal(result.ok && result.status, 'skipped', JSON.stringify(override));
      assert.equal(rec.appended.length, 0);
    }
  });

  it('carries only bounded identity — no path, pointer, prompt, or body', async () => {
    const rec = recordingAppend();
    await emitKnowledgeEligibleEvent(
      { ...admission, pointer: 'nous://project/demo/runtime/evidence/x.json' } as never,
      { append: rec.append as never },
    );
    const payload = rec.appended[0].payload;
    assert.deepEqual(Object.keys(payload).sort(), [
      'contentDigest', 'eventVersion', 'evidenceBindingId',
      'schemaVersion', 'sizeBytes', 'sourceClass',
    ]);
    const serialized = JSON.stringify(rec.appended[0]);
    assert.ok(!serialized.includes('nous://'));
    assert.ok(!/pointer|prompt|path/i.test(JSON.stringify(payload)));
  });

  it('round-trips into the metadata the consumer will enqueue', async () => {
    const rec = recordingAppend();
    await emitKnowledgeEligibleEvent(admission, { append: rec.append as never });
    const read = readKnowledgeEligibleEvent({
      projectId: PROJECT,
      eventType: KNOWLEDGE_ELIGIBLE_EVENT_TYPE,
      payload: rec.appended[0].payload,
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

  it('treats a deduped append as success: an exact retry is inert', async () => {
    const rec = recordingAppend('deduped');
    const result = await emitKnowledgeEligibleEvent(admission, { append: rec.append as never });
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.status, 'deduped');
  });

  it('surfaces an append failure so the caller can roll back the admission', async () => {
    const rec = recordingAppend('fail');
    const result = await emitKnowledgeEligibleEvent(admission, { append: rec.append as never });
    // The event must be atomic with the binding: a silently dropped event would
    // leave eligible evidence that no consumer ever hears about.
    assert.equal(result.ok, false);
  });

  it('emits a DISTINCT event for a correction / new binding version', async () => {
    const first = recordingAppend();
    const corrected = recordingAppend();
    await emitKnowledgeEligibleEvent(admission, { append: first.append as never });
    await emitKnowledgeEligibleEvent(
      { ...admission, evidenceBindingId: 'eb_1111111111111111111111111111111f' },
      { append: corrected.append as never },
    );
    assert.notEqual(
      first.appended[0].idempotencyKey,
      corrected.appended[0].idempotencyKey,
    );
  });

  it('derives the same identity for an exact retry at a different clock', async () => {
    const first = recordingAppend();
    const retry = recordingAppend();
    await emitKnowledgeEligibleEvent(admission, { append: first.append as never });
    await emitKnowledgeEligibleEvent(
      { ...admission, occurredAt: '2027-01-01T00:00:00.000Z' },
      { append: retry.append as never },
    );
    assert.equal(first.appended[0].idempotencyKey, retry.appended[0].idempotencyKey);
  });
});
