import assert from 'node:assert/strict';
import test from 'node:test';

import type { Alert } from '@/types';
import {
  deriveKpis,
  filterAlerts,
  severityRank,
  severityVariant,
  statusVariant,
} from './alertVisuals';

function alert(over: Partial<Alert> = {}): Alert {
  return {
    id: over.id ?? 'a1',
    severity: over.severity ?? 'medium',
    status: over.status ?? 'open',
    source: over.source ?? 'source-svc',
    event_type: over.event_type,
    summary: over.summary ?? 'Something happened',
    detail: over.detail,
    created_at: over.created_at ?? '2026-08-20T10:00:00Z',
    acknowledged_by: over.acknowledged_by,
  };
}

test('severityVariant maps each severity to a solid, high-contrast variant', () => {
  assert.equal(severityVariant('critical'), 'danger');
  assert.equal(severityVariant('high'), 'warning');
  assert.equal(severityVariant('medium'), 'info');
  assert.equal(severityVariant('low'), 'neutral');
});

test('statusVariant maps lifecycle status truthfully', () => {
  assert.equal(statusVariant('open'), 'danger');
  assert.equal(statusVariant('acknowledged'), 'info');
  assert.equal(statusVariant('resolved'), 'success');
  assert.equal(statusVariant('dismissed'), 'neutral');
});

test('severityRank orders critical before high before medium before low', () => {
  assert.ok(severityRank('critical') < severityRank('high'));
  assert.ok(severityRank('high') < severityRank('medium'));
  assert.ok(severityRank('medium') < severityRank('low'));
});

test('filterAlerts returns input unchanged for empty or whitespace query', () => {
  const list = [alert(), alert({ id: 'a2' })];
  assert.equal(filterAlerts(list, ''), list);
  assert.equal(filterAlerts(list, '   '), list);
});

test('filterAlerts matches summary, source, and event_type case-insensitively', () => {
  const list = [
    alert({ id: 's', summary: 'Disk PRESSURE high' }),
    alert({ id: 'src', source: 'Postgres-Primary', summary: 'x' }),
    alert({ id: 'evt', event_type: 'OOMKilled', summary: 'y', source: 'z' }),
    alert({ id: 'none', summary: 'unrelated', source: 'unrelated' }),
  ];
  assert.deepEqual(filterAlerts(list, 'pressure').map((a) => a.id), ['s']);
  assert.deepEqual(filterAlerts(list, 'postgres').map((a) => a.id), ['src']);
  assert.deepEqual(filterAlerts(list, 'oomkilled').map((a) => a.id), ['evt']);
  assert.equal(filterAlerts(list, 'zzz').length, 0);
});

test('deriveKpis counts strictly from the loaded page', () => {
  const list = [
    alert({ id: '1', status: 'open', severity: 'critical' }),
    alert({ id: '2', status: 'open', severity: 'high' }),
    alert({ id: '3', status: 'acknowledged', severity: 'medium' }),
    alert({ id: '4', status: 'resolved', severity: 'low' }),
  ];
  assert.deepEqual(deriveKpis(list), {
    open: 2,
    acknowledged: 1,
    critical: 1,
    high: 1,
    total: 4,
  });
});

test('deriveKpis on empty input is all zero', () => {
  assert.deepEqual(deriveKpis([]), {
    open: 0,
    acknowledged: 0,
    critical: 0,
    high: 0,
    total: 0,
  });
});
