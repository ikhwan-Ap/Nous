/**
 * Health subsystem cards (product-workspace mockup).
 *
 * The mockup shows eight cards: Service, Lifecycle DB, Evidence, Host adapter,
 * Browser, Project binding, Graphify, Milestone worker.
 *
 * /api/health (architecture/src/routes/governance-routes.ts) projects only:
 *   status, runtime, mode, autonomousExecution, writeAccess, activeProject,
 *   assistantLayers, note
 * plus /api/governance/gates for the gate counts.
 *
 * So DB cursor, evidence watermark, host-adapter link, CDP target, Graphify
 * digest, and worker probes are NOT projected. This suite pins the rule that
 * those cards are either absent or explicitly unavailable — and, critically,
 * that host connectivity/write access is never inferred from
 * autonomousExecution, which is a policy switch, not a connection fact.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import type { HealthResponse, GatesResponse } from '../../types';
import { buildHealthModel, type HealthModelInput } from './health-model';
import { MATERIAL_SYMBOLS } from '../../components/shared/MaterialSymbol';

const health = (over: Partial<HealthResponse> = {}): HealthResponse => ({
  status: 'ok',
  runtime: 'ENABLED',
  mode: 'local',
  autonomousExecution: true,
  assistantLayers: ['lifecycle'],
  ...over,
});

const gates = (over: Partial<GatesResponse> = {}): GatesResponse => ({
  global: [{ name: 'Autonomous execution', status: 'BLOCKED', level: 'r' }],
  projectSlug: 'hermes',
  project: [{ name: 'typecheck', status: 'pass', level: 'a' }],
  ...over,
});

const input = (over: Partial<HealthModelInput> = {}): HealthModelInput => ({
  activeProject: 'hermes',
  health: { data: health() },
  gates: { data: gates() },
  ...over,
});

const sub = (model: ReturnType<typeof buildHealthModel>, id: string) =>
  model.subsystems.find((s) => s.id === id);

// ---------------------------------------------------------------------------
// Card vocabulary
// ---------------------------------------------------------------------------

test('every subsystem card uses a distinct vendored icon', () => {
  const model = buildHealthModel(input());
  const names = Object.keys(MATERIAL_SYMBOLS);
  const icons = model.subsystems.map((s) => s.icon);
  for (const icon of icons) assert.ok(names.includes(icon), `icon "${icon}" is not vendored`);
  assert.equal(new Set(icons).size, icons.length, 'cards must be visually separable');
});

// ---------------------------------------------------------------------------
// Project binding — a real /api/health field
// ---------------------------------------------------------------------------

test('project binding is operational only when the server confirms the same project', () => {
  // /api/health carries activeProject, so a confirmed binding is a live fact.
  const confirmed = sub(
    buildHealthModel(input({ health: { data: { ...health(), activeProject: 'hermes' } } })),
    'binding',
  );
  assert.ok(confirmed, 'the mockup Project binding card is backed by a live field');
  assert.equal(confirmed.facts.find((f) => f.label === 'Project')?.value, 'hermes');
  assert.equal(confirmed.state, 'operational');

  // Without server confirmation the selection is unverified, never a green bind.
  const unconfirmed = sub(buildHealthModel(input()), 'binding');
  assert.notEqual(unconfirmed?.state, 'operational');

  const unbound = sub(buildHealthModel(input({ activeProject: null })), 'binding');
  assert.equal(unbound?.state, 'unavailable');
});

// ---------------------------------------------------------------------------
// The critical honesty rule
// ---------------------------------------------------------------------------

test('no card infers host connection or write access from autonomousExecution', () => {
  const on = buildHealthModel(input({ health: { data: health({ autonomousExecution: true }) } }));
  const off = buildHealthModel(input({ health: { data: health({ autonomousExecution: false }) } }));

  // A host-adapter card may exist, but it must NOT change state because a
  // policy switch flipped: autonomy says nothing about whether a host is
  // connected. Any such card must be unavailable in both cases.
  for (const model of [on, off]) {
    const host = sub(model, 'host');
    if (host) {
      assert.equal(host.state, 'unavailable',
        'no host-connection fact is projected, so the card cannot be operational');
    }
  }

  // Nothing outside the autonomous card may differ between the two feeds.
  const differing = on.subsystems
    .filter((s) => s.id !== 'autonomous')
    .filter((s, i) => JSON.stringify(s) !== JSON.stringify(off.subsystems.filter((x) => x.id !== 'autonomous')[i]));
  assert.deepEqual(differing.map((s) => s.id), [],
    'only the autonomous card may react to the autonomousExecution flag');
});

test('unprojected mockup cards are either absent or explicitly unavailable', () => {
  const model = buildHealthModel(input());
  // DB cursor, evidence watermark, CDP target, Graphify digest and worker
  // probes have no field in /api/health.
  for (const id of ['database', 'evidence', 'browser', 'graphify', 'worker', 'host']) {
    const card = sub(model, id);
    if (!card) continue;
    assert.equal(card.state, 'unavailable', `${id} has no live source and must read unavailable`);
    assert.ok(card.meaning.trim().length > 20, `${id} must explain why it is unavailable`);
    for (const fact of card.facts) {
      assert.doesNotMatch(fact.value, /^\d+ ms$|cursor \d+|^sha256|^0ad1/i,
        `${id} must not render an invented measurement (${fact.label}=${fact.value})`);
    }
  }
});

test('no card renders a mockup sample value', () => {
  const model = buildHealthModel(input());
  const rendered = JSON.stringify(model);
  for (const sample of ['cursor 1842', '18 ms', '1842', '0ad1', '7f31', 'session-trusted', 'Claude Code']) {
    assert.equal(rendered.includes(sample), false, `mockup sample "${sample}" must never ship`);
  }
});

// ---------------------------------------------------------------------------
// Live facts still work
// ---------------------------------------------------------------------------

test('the service card still reports live runtime facts', () => {
  const service = sub(buildHealthModel(input()), 'runtime');
  assert.equal(service?.state, 'operational');
  assert.equal(service?.facts.find((f) => f.label === 'Status')?.value, 'ok');
});

test('an unreadable feed leaves every card unclaimed rather than guessed', () => {
  // No exemptions: the binding is confirmed by /api/health too, so a dead feed
  // leaves it unconfirmed exactly like every other card.
  const model = buildHealthModel(input({ health: { error: 'boom' }, gates: { error: 'boom' } }));
  for (const card of model.subsystems) {
    assert.notEqual(card.state, 'operational', `${card.id} must not claim health from a failed feed`);
  }
});

test('a dead health feed leaves the binding unconfirmed but still names the selection', () => {
  // With the feed dead nothing can confirm the binding, so it must not read as
  // operational — but the operator's own selection is still shown, because
  // hiding it would be its own kind of dishonesty.
  const deadFeeds = buildHealthModel(input({ health: { error: 'x' }, gates: { error: 'x' } }));
  const card = sub(deadFeeds, 'binding');
  assert.notEqual(card?.state, 'operational');
  assert.equal(card?.facts.find((f) => f.label === 'Project')?.value, 'hermes');
  assert.equal(card?.facts.find((f) => f.label === 'Server binding')?.value, '—');

  const noProject = buildHealthModel(input({ activeProject: null }));
  assert.equal(sub(noProject, 'binding')?.state, 'unavailable');
});
