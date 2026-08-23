import assert from 'node:assert/strict';
import test from 'node:test';
import {
  WATERMARK_CURSOR_SELECT_SQL,
  planWatermarkConsumption,
  watermarkDrained,
} from '../ledger-watermark.js';

test('an unobserved watermark is drained, so the first run may observe one', () => {
  assert.equal(watermarkDrained('0', '0', false), true);
  // Never observed, yet a cursor already exists (pre-watermark deployment).
  assert.equal(watermarkDrained('42', '0', false), true);
});

test('an observed watermark is drained only once the cursor has reached it', () => {
  assert.equal(watermarkDrained('4', '5', true), false);
  assert.equal(watermarkDrained('5', '5', true), true);
  assert.equal(watermarkDrained('6', '5', true), true);
});

test('an unsettled watermark makes nothing safe to consume', () => {
  const plan = planWatermarkConsumption({
    cursor: '0', storedWatermark: '5', settled: false, probedMax: null,
  });
  assert.equal(plan.consumeTo, '0', 'consuming an unsettled range can skip an in-flight lower id');
  assert.equal(plan.persist, false);
  assert.equal(plan.pendingAbove, true, 'an undrained watermark is itself proof events await consumption');
});

test('a settled watermark is consumable up to exactly its recorded id', () => {
  const plan = planWatermarkConsumption({
    cursor: '0', storedWatermark: '5', settled: true, probedMax: null,
  });
  assert.equal(plan.consumeTo, '5');
});

test('a fresh probe persists only when it advances the watermark', () => {
  const forward = planWatermarkConsumption({
    cursor: '5', storedWatermark: '5', settled: true, probedMax: '9',
  });
  assert.equal(forward.persist, true);
  assert.equal(forward.pendingAbove, true);

  // A watermark must never move backwards: a range already proven safe stays
  // consumable even if a probe races a cleanup that removed the top event.
  const backward = planWatermarkConsumption({
    cursor: '5', storedWatermark: '9', settled: true, probedMax: '7',
  });
  assert.equal(backward.persist, false, 'a watermark must never regress');

  const same = planWatermarkConsumption({
    cursor: '9', storedWatermark: '9', settled: true, probedMax: '9',
  });
  assert.equal(same.persist, false);
  assert.equal(same.pendingAbove, false, 'nothing above the cursor means genuinely idle');
});

test('the shared cursor select fragment computes settled from xmin reaching xmax', () => {
  // The barrier is only sound if `settled` is derived from the snapshot, never
  // from wall clock or run count.
  assert.match(WATERMARK_CURSOR_SELECT_SQL, /watermark_event_id::text AS watermark_event_id/);
  assert.match(WATERMARK_CURSOR_SELECT_SQL, /pg_snapshot_xmin\(pg_current_snapshot\(\)\) >= watermark_snapshot_xmax/);
  assert.match(WATERMARK_CURSOR_SELECT_SQL, /watermark_snapshot_xmax IS NOT NULL/);
});
