import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEventFrame } from '@/hooks/useEventStream';

/**
 * Boundary tests for the SSE frame decoder used by `useEventStream`.
 *
 * The authority for this contract is the server writer `formatSseEvent` in
 * `architecture/src/routes/events-routes.ts`, which emits exactly:
 *   { eventType, source, subjectType, subjectId, payload, createdAt }
 * and substitutes `{ error: 'payload_exceeds_cap' }` for `payload` when the
 * redacted payload exceeds NOUS_EVENT_PAYLOAD_MAX_BYTES (10 KiB).
 */

function frame(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    eventType: 'executor:complete',
    source: 'executor-pool',
    subjectType: 'executor_job',
    subjectId: 'job-1',
    payload: { jobId: 'job-1', status: 'succeeded' },
    createdAt: '2026-08-25T00:00:00.000Z',
    ...overrides,
  });
}

/** No decoder output may ever leak validation-library internals to the UI. */
function assertNoValidatorLeak(result: ReturnType<typeof parseEventFrame>) {
  const rendered = JSON.stringify(result);
  for (const leak of ['ZodError', 'invalid_type', 'invalid_union', 'unrecognized_keys', 'received', 'path']) {
    assert.equal(rendered.includes(leak), false, `decoder leaked validator detail: ${leak}`);
  }
}

test('malformed JSON is reported as malformed, never thrown', () => {
  for (const raw of ['{', 'not json', '', '[[[', '{"eventType":']) {
    const result = parseEventFrame(raw);
    assert.equal(result.status, 'malformed', `expected malformed for ${JSON.stringify(raw)}`);
    assertNoValidatorLeak(result);
  }
});

test('valid frames that are not notification-worthy are ignored silently', () => {
  for (const eventType of ['executor:queued', 'executor:started', 'agent:activity']) {
    const result = parseEventFrame(frame({ eventType }));
    assert.equal(result.status, 'ignored', `expected ignored for ${eventType}`);
  }
});

test('executor:failed notifies as an error with job, status and verdict', () => {
  const result = parseEventFrame(frame({
    eventType: 'executor:failed',
    subjectId: 'job-9',
    payload: { jobId: 'job-9', status: 'failed', judgeVerdict: 'rejected' },
  }));

  assert.equal(result.status, 'notify');
  if (result.status !== 'notify') return;
  assert.equal(result.level, 'error');
  assert.equal(result.title, 'Executor failed');
  assert.equal(result.description, 'job-9 · failed · rejected');
});

test('executor:complete notifies as success and omits an absent verdict', () => {
  const result = parseEventFrame(frame({
    payload: { jobId: 'job-2', status: 'succeeded' },
  }));

  assert.equal(result.status, 'notify');
  if (result.status !== 'notify') return;
  assert.equal(result.level, 'success');
  assert.equal(result.title, 'Executor finished');
  assert.equal(result.description, 'job-2 · succeeded');
});

test('missing or null payload falls back to subjectId without crashing', () => {
  for (const payload of [undefined, null]) {
    const raw = payload === undefined
      ? JSON.stringify({ eventType: 'executor:complete', source: 'executor-pool', subjectId: 'job-3' })
      : frame({ payload: null, subjectId: 'job-3' });

    const result = parseEventFrame(raw);
    assert.equal(result.status, 'notify', `expected notify for payload=${String(payload)}`);
    if (result.status !== 'notify') continue;
    assert.equal(result.description, 'job-3 · done');
  }
});

test('missing payload and missing subjectId degrades to an unknown-job label', () => {
  const result = parseEventFrame(JSON.stringify({
    eventType: 'executor:failed',
    source: 'executor-pool',
    subjectId: null,
  }));

  assert.equal(result.status, 'notify');
  if (result.status !== 'notify') return;
  assert.equal(result.description, 'unknown job · done');
});

test('a legitimate payload_exceeds_cap frame still notifies and is not malformed', () => {
  const result = parseEventFrame(frame({
    eventType: 'executor:failed',
    subjectId: 'job-7',
    payload: { error: 'payload_exceeds_cap' },
  }));

  assert.equal(result.status, 'notify', 'capped frames are legitimate server output, not malformed');
  if (result.status !== 'notify') return;
  assert.equal(result.level, 'error');
  assert.equal(result.title, 'Executor failed');
  // subjectId survives capping because it lives outside the capped payload.
  assert.equal(result.description.includes('job-7'), true);
  assert.equal(result.description.includes('payload_exceeds_cap'), false, 'raw error code must not be surfaced verbatim');
  assert.match(result.description, /cap/i);
  // A capped frame must be distinguishable from a normal frame.
  assert.notEqual(result.description, 'job-7 · done');
});

test('a payload that merely mentions the cap error among real fields is treated normally', () => {
  const result = parseEventFrame(frame({
    subjectId: 'job-8',
    payload: { jobId: 'job-8', status: 'succeeded', error: 'payload_exceeds_cap' },
  }));

  assert.equal(result.status, 'notify');
  if (result.status !== 'notify') return;
  assert.equal(result.description, 'job-8 · succeeded');
});

test('wrong field types are rejected as malformed without leaking validator detail', () => {
  const cases: Array<Record<string, unknown>> = [
    { eventType: 42 },
    { eventType: null },
    { eventType: '' },
    { eventType: { nested: true } },
    { subjectId: 123 },
    { payload: 'a string payload' },
    { payload: 7 },
    { payload: ['an', 'array'] },
  ];

  for (const override of cases) {
    const result = parseEventFrame(frame(override));
    assert.equal(result.status, 'malformed', `expected malformed for ${JSON.stringify(override)}`);
    assertNoValidatorLeak(result);
  }
});

test('non-object JSON frames are malformed', () => {
  for (const raw of ['null', '"a string"', '12', 'true', '[1,2,3]']) {
    const result = parseEventFrame(raw);
    assert.equal(result.status, 'malformed', `expected malformed for ${raw}`);
  }
});

test('an oversized frame is rejected without parsing it', () => {
  const huge = JSON.stringify({
    eventType: 'executor:failed',
    source: 'executor-pool',
    subjectId: 'job-4',
    payload: { jobId: 'job-4', status: 'x'.repeat(200_000) },
  });

  const result = parseEventFrame(huge);
  assert.equal(result.status, 'malformed');
  assertNoValidatorLeak(result);
});

test('rendered fields are length-bounded so one frame cannot flood the toast surface', () => {
  const result = parseEventFrame(frame({
    subjectId: 'job-5',
    payload: { jobId: 'j'.repeat(4000), status: 'succeeded' },
  }));

  assert.equal(result.status, 'notify');
  if (result.status !== 'notify') return;
  assert.equal(result.description.length <= 1024, true, `description was ${result.description.length} chars`);
});

test('unknown additive server fields do not break the notification lane', () => {
  const result = parseEventFrame(frame({
    subjectId: 'job-6',
    payload: { jobId: 'job-6', status: 'succeeded' },
    traceId: 'trace-abc',
    schemaVersion: 2,
  }));

  assert.equal(result.status, 'notify');
  if (result.status !== 'notify') return;
  assert.equal(result.description, 'job-6 · succeeded');
});

test('decoding is pure and repeatable for the same frame', () => {
  const raw = frame({ eventType: 'executor:failed', payload: { jobId: 'job-a', status: 'failed' } });
  assert.deepEqual(parseEventFrame(raw), parseEventFrame(raw));
});
