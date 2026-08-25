/**
 * Project binding honesty.
 *
 * VERIFIED against architecture/src/routes/governance-routes.ts: the
 * /api/health body already carries `activeProject`, resolved server-side from
 * the session binding. The frontend `HealthResponse` in src/types.ts does not
 * declare that field, so the health model reads it defensively through a local
 * extension rather than editing the shared type.
 *
 * The rule this suite pins: a green "Bound", and any sentence claiming the
 * SERVER owns the binding, may only appear when the server actually confirmed
 * it. A project slug that exists only in the client store is an unverified
 * client-side selection and must render neutrally.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GatesResponse } from '../../types';
import { buildHealthModel, type HealthModelInput } from './health-model';

const gates = (): GatesResponse => ({
  global: [],
  projectSlug: 'hermes',
  project: [],
});

// The live body carries more than src/types.ts declares; the model reads it
// defensively, so the test feeds the real shape.
const health = (over: Record<string, unknown> = {}) =>
  ({
    status: 'ok',
    runtime: 'ENABLED',
    mode: 'local',
    autonomousExecution: false,
    assistantLayers: ['lifecycle'],
    ...over,
  }) as HealthModelInput['health']['data'];

const input = (over: Partial<HealthModelInput> = {}): HealthModelInput => ({
  activeProject: 'hermes',
  health: { data: health({ activeProject: 'hermes' }) },
  gates: { data: gates() },
  ...over,
});

const binding = (over: Partial<HealthModelInput> = {}) => {
  const card = buildHealthModel(input(over)).subsystems.find((s) => s.id === 'binding');
  assert.ok(card, 'the binding card must exist');
  return card;
};

// ---------------------------------------------------------------------------
// Server-confirmed binding
// ---------------------------------------------------------------------------

test('a server-confirmed binding is operational and names the project', () => {
  const card = binding();
  assert.equal(card.state, 'operational');
  assert.equal(card.facts.find((f) => f.label === 'Project')?.value, 'hermes');
  assert.match(card.statusLabel, /bound/i);
});

test('a confirmed binding attributes the agreement to the service report', () => {
  // Narrowed from an earlier "the server owns the scope" claim: /api/health
  // proves only that the service REPORTS this session bound to this project.
  // It proves nothing about how an individual request resolves its project.
  const confirmed = binding();
  assert.match(confirmed.meaning, /the service reports/i,
    'a confirmed binding states what the service reports');
  assert.match(confirmed.meaning, /same project|matches/i,
    'and that it agrees with the selection shown here');
});

// ---------------------------------------------------------------------------
// Unverified client-only selection
// ---------------------------------------------------------------------------

test('a client-only selection is NOT operational and NOT labelled bound', () => {
  // The store says "hermes" but the health feed returned no activeProject, so
  // nothing has confirmed that the server agrees.
  const card = binding({ health: { data: health() } });
  assert.notEqual(card.state, 'operational',
    'an unconfirmed client selection must not render as a healthy green binding');
  assert.doesNotMatch(card.statusLabel, /^bound$/i,
    'only a server-confirmed binding may read "Bound"');
});

test('a client-only selection never claims server authority in its meaning', () => {
  const card = binding({ health: { data: health() } });
  assert.doesNotMatch(card.meaning, /the server owns|server-owned|cannot select another project/i,
    'no server-authority sentence may appear when the server never confirmed the binding');
  assert.match(card.meaning, /not confirmed|unverified|could not|selected in this browser/i,
    'the card must say the binding is unconfirmed');
});

test('a client-only selection still shows which project was selected', () => {
  // Hiding it would be its own dishonesty — the operator did pick something.
  const card = binding({ health: { data: health() } });
  assert.equal(card.facts.find((f) => f.label === 'Project')?.value, 'hermes');
});

test('a stale client selection that disagrees with the server is flagged', () => {
  // The store still holds a previous project while the server reports another.
  const card = binding({
    activeProject: 'stale-project',
    health: { data: health({ activeProject: 'hermes' }) },
  });
  assert.notEqual(card.state, 'operational', 'a disagreement is never a healthy binding');
  assert.match(
    card.facts.map((f) => f.value).join(' ') + card.meaning,
    /hermes/,
    'the server-reported project must be visible when it differs',
  );
});

test('an unreadable health feed leaves the binding unconfirmed rather than bound', () => {
  const card = binding({ health: { error: 'boom' } });
  assert.notEqual(card.state, 'operational');
  assert.doesNotMatch(card.meaning, /the server owns/i);
});

test('with no project selected at all the binding is unavailable', () => {
  const card = binding({ activeProject: null, health: { data: health() } });
  assert.equal(card.state, 'unavailable');
});

// ---------------------------------------------------------------------------
// Server reports a binding while the client holds no selection
//
// This is a real startup/reset state, not a conflict: the session is bound
// server-side but this browser has not (yet) chosen a project. Calling it a
// "Mismatch" invents a disagreement, and comparing against an empty client
// value renders empty quotes into operator-facing copy.
// ---------------------------------------------------------------------------

const CLIENT_EMPTY: readonly (string | null)[] = [null, '', '   '];

for (const empty of CLIENT_EMPTY) {
  const shown = empty === null ? 'null' : JSON.stringify(empty);

  test(`client selection ${shown} with a server binding is not a mismatch`, () => {
    const card = binding({
      activeProject: empty as string | null,
      health: { data: health({ activeProject: 'hermes' }) },
    });
    assert.notEqual(card.state, 'degraded',
      'no client selection means there is nothing to disagree with');
    assert.doesNotMatch(card.statusLabel, /mismatch/i,
      'a mismatch requires two non-empty values that differ');
  });

  test(`client selection ${shown} never renders empty quotes`, () => {
    const card = binding({
      activeProject: empty as string | null,
      health: { data: health({ activeProject: 'hermes' }) },
    });
    const copy = card.meaning + card.facts.map((f) => f.value).join(' ') + card.statusLabel;
    assert.doesNotMatch(copy, /""|''|“”|‘’/,
      'an absent client value must never be interpolated into quoted copy');
  });

  test(`client selection ${shown} still reports the server binding truthfully`, () => {
    const card = binding({
      activeProject: empty as string | null,
      health: { data: health({ activeProject: 'hermes' }) },
    });
    assert.equal(card.facts.find((f) => f.label === 'Server binding')?.value, 'hermes',
      'the server-reported project is a live fact and must be shown');
    assert.match(card.meaning, /no project (is )?selected|not selected|no selection/i,
      'the card must state that no client selection is active');
    assert.match(card.meaning, /hermes/,
      'the card must state which project the service reports');
    assert.notEqual(card.state, 'unavailable',
      'a server-reported binding is a present fact, not an absent one');
    assert.notEqual(card.state, 'operational',
      'without a client selection to agree with, this is not a confirmed green binding');
  });
}

test('a mismatch still requires both values present and unequal', () => {
  const real = binding({
    activeProject: 'stale-project',
    health: { data: health({ activeProject: 'hermes' }) },
  });
  assert.equal(real.state, 'degraded');
  assert.match(real.statusLabel, /mismatch/i);

  // Server silent, client selected — unconfirmed, not mismatched.
  const clientOnly = binding({ health: { data: health() } });
  assert.doesNotMatch(clientOnly.statusLabel, /mismatch/i);
});

// ---------------------------------------------------------------------------
// Sentence scope: say only what /api/health proves
//
// dashboard-routes.ts resolves a project as
// `body.projectSlug || ctx.activeProjectSlug || ctx.defaultProjectSlug`, so an
// explicit projectSlug on a dashboard/smoke request DOES override the session
// binding. Any copy claiming requests cannot select another project is false.
// ---------------------------------------------------------------------------

test('the confirmed binding never claims requests cannot select another project', () => {
  const card = binding();
  assert.doesNotMatch(
    card.meaning,
    /cannot select another project|can(no|')t select|no request can|every project feed is scoped|always scoped/i,
    'request scoping is not proven by the health response and is contradicted by projectSlug overrides',
  );
});

test('the confirmed binding states only the agreement the health response proves', () => {
  const card = binding();
  assert.match(card.meaning, /report/i,
    'the confirmed sentence should be framed as what the service reports');
});

test('no binding copy asserts request-level scoping authority', () => {
  const cards = [
    binding(),
    binding({ health: { data: health() } }),
    binding({ activeProject: 'stale-project', health: { data: health({ activeProject: 'hermes' }) } }),
    binding({ activeProject: null, health: { data: health({ activeProject: 'hermes' }) } }),
  ];
  for (const card of cards) {
    assert.doesNotMatch(card.meaning, /scopes every project feed|cannot select another project/i,
      `"${card.statusLabel}" overstates what /api/health proves`);
  }
});

// ---------------------------------------------------------------------------
// The shared contract stays untouched
// ---------------------------------------------------------------------------

test('the health model reads activeProject without editing the shared type', () => {
  const model = readFileSync(join(process.cwd(), 'src', 'pages', 'health', 'health-model.ts'), 'utf8');
  assert.match(model, /activeProject/, 'the model must read the live field');
  const types = readFileSync(join(process.cwd(), 'src', 'types.ts'), 'utf8');
  const healthBlock = types.match(/export interface HealthResponse \{[\s\S]*?\}/)?.[0] ?? '';
  assert.doesNotMatch(healthBlock, /activeProject/,
    'src/types.ts is shared and must not be edited by this lane');
});
