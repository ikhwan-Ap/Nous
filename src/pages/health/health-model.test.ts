import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DASH,
  badgeVariant,
  buildHealthModel,
  type HealthModelInput,
} from './health-model';
import type { HealthResponse, GatesResponse } from '../../types';

const srcDir = join(process.cwd(), 'src');
const readPage = () =>
  readFileSync(join(srcDir, 'pages', 'health', 'index.tsx'), 'utf8');

const health = (over: Partial<HealthResponse> = {}): HealthResponse => ({
  status: 'ok',
  runtime: 'node',
  mode: 'local',
  autonomousExecution: true,
  assistantLayers: ['lifecycle', 'graphify'],
  ...over,
});

const gates = (over: Partial<GatesResponse> = {}): GatesResponse => ({
  global: [{ name: 'secrets', status: 'pass', level: 'blocking' }],
  projectSlug: 'hermes',
  project: [{ name: 'typecheck', status: 'pass', level: 'blocking' }],
  ...over,
});

const input = (over: Partial<HealthModelInput> = {}): HealthModelInput => ({
  activeProject: 'hermes',
  health: { data: health() },
  gates: { data: gates() },
  ...over,
});

const sub = (model: ReturnType<typeof buildHealthModel>, id: string) => {
  const found = model.subsystems.find((s) => s.id === id);
  assert.ok(found, `expected a subsystem with id ${id}`);
  return found;
};

test('every subsystem uses a vendored MaterialSymbol icon name', () => {
  // The eight names the shared component actually ships. The page must not
  // reference an icon that does not exist, which would throw at render.
  const allowed = new Set([
    'check_circle',
    'cancel',
    'schedule',
    'hub',
    'database',
    'notifications',
    'checklist',
    'inventory_2',
  ]);
  for (const s of buildHealthModel(input()).subsystems) {
    assert.ok(allowed.has(s.icon), `${s.id} uses unknown icon ${s.icon}`);
  }
});

test('subsystem icons are distinct so cards are visually separable', () => {
  const icons = buildHealthModel(input()).subsystems.map((s) => s.icon);
  assert.equal(new Set(icons).size, icons.length, 'icons must not repeat');
});

test('each card carries two to three real facts, never more', () => {
  for (const s of buildHealthModel(input()).subsystems) {
    assert.ok(s.facts.length >= 2 && s.facts.length <= 3, `${s.id} has ${s.facts.length} facts`);
  }
});

test('the runtime subsystem reports live status when the feed is present', () => {
  const s = sub(buildHealthModel(input()), 'runtime');
  assert.equal(s.state, 'operational');
  assert.equal(s.facts.find((f) => f.label === 'Status')?.value, 'ok');
  assert.equal(s.facts.find((f) => f.label === 'Runtime')?.value, 'node');
});

test('an unreadable health feed is explicitly unavailable, not a fabricated status', () => {
  const s = sub(buildHealthModel(input({ health: { error: 'boom' } })), 'runtime');
  assert.equal(s.state, 'unavailable');
  assert.equal(s.facts.find((f) => f.label === 'Status')?.value, DASH);
  assert.match(s.meaning, /could not read/i);
});

test('a missing status string is a dash rather than an empty operational claim', () => {
  const s = sub(
    buildHealthModel(input({ health: { data: health({ status: '' }) } })),
    'runtime',
  );
  assert.equal(s.state, 'unavailable');
  assert.equal(s.facts.find((f) => f.label === 'Status')?.value, DASH);
});

test('autonomous off is a deliberate restraint, distinct from unavailable', () => {
  const off = sub(
    buildHealthModel(input({ health: { data: health({ autonomousExecution: false }) } })),
    'autonomous',
  );
  assert.equal(off.state, 'limited');
  assert.equal(off.facts.find((f) => f.label === 'Execution')?.value, 'Disabled');
  assert.match(off.meaning, /disabled|restraint/i);

  const unknown = sub(buildHealthModel(input({ health: { error: 'x' } })), 'autonomous');
  assert.equal(unknown.state, 'unavailable');
  assert.equal(unknown.facts.find((f) => f.label === 'Execution')?.value, DASH);
});

test('zero assistant layers is an explicit empty answer, not missing data', () => {
  const s = sub(
    buildHealthModel(input({ health: { data: health({ assistantLayers: [] }) } })),
    'assistant',
  );
  assert.equal(s.state, 'limited');
  assert.equal(s.facts.find((f) => f.label === 'Active layers')?.value, '0');
  assert.match(s.statusLabel, /none/i);

  const unknown = sub(buildHealthModel(input({ health: { error: 'x' } })), 'assistant');
  assert.equal(unknown.state, 'unavailable');
  assert.equal(unknown.facts.find((f) => f.label === 'Active layers')?.value, DASH);
});

test('governance gates count global, project, and blocked from the live feed', () => {
  const s = sub(buildHealthModel(input()), 'gates');
  assert.equal(s.state, 'operational');
  assert.equal(s.facts.find((f) => f.label === 'Global gates')?.value, '1');
  assert.equal(s.facts.find((f) => f.label === 'Project gates')?.value, '1');
  assert.equal(s.facts.find((f) => f.label === 'Blocked')?.value, '0');
});

test('a blocked gate degrades the gates subsystem and is stated plainly', () => {
  const s = sub(
    buildHealthModel(
      input({
        gates: {
          data: gates({ project: [{ name: 'review', status: 'blocked', level: 'blocking' }] }),
        },
      }),
    ),
    'gates',
  );
  assert.equal(s.state, 'degraded');
  assert.equal(s.facts.find((f) => f.label === 'Blocked')?.value, '1');
  assert.match(s.meaning, /blocked/i);
});

test('with no active project the gates feed is unavailable, never a zero', () => {
  const s = sub(buildHealthModel(input({ activeProject: null, gates: {} })), 'gates');
  assert.equal(s.state, 'unavailable');
  for (const f of s.facts) assert.equal(f.value, DASH);
  assert.match(s.meaning, /no project/i);
});

test('a failing gates feed stays local and does not poison the runtime subsystem', () => {
  const model = buildHealthModel(input({ gates: { error: 'gates endpoint failed' } }));
  assert.equal(sub(model, 'gates').state, 'unavailable');
  assert.equal(sub(model, 'runtime').state, 'operational');
});

test('the summary sentence reflects live facts and reports unavailability honestly', () => {
  assert.match(buildHealthModel(input()).summary, /ok · node · local/);
  assert.match(
    buildHealthModel(input({ health: { error: 'x' } })).summary,
    /unavailable/i,
  );
});

test('badge variants map each state to a distinct solid colour', () => {
  assert.equal(badgeVariant('operational'), 'success');
  assert.equal(badgeVariant('degraded'), 'warning');
  assert.equal(badgeVariant('limited'), 'info');
  assert.equal(badgeVariant('unavailable'), 'neutral');
});

test('the health page does not repeat the heading the shell renders', () => {
  // The shell's stage header names this section, so a page <h1> saying
  // "Runtime health" put the identity on screen twice. One heading per route
  // still holds — it is now the shell's, and the rendered check for that lives
  // in `shell-mockup-parity.browser.test.ts`.
  assert.equal((readPage().match(/<h1[\s>]/g) ?? []).length, 0);
});

test('the page renders the model, an accessible dialog, and honest unavailable copy', () => {
  const source = readPage();
  assert.match(source, /buildHealthModel/, 'the page must consume the model');
  assert.match(source, /MaterialSymbol/, 'cards use the vendored icon component');
  assert.match(source, /SolidBadge/, 'status uses the solid badge');
  // Accessible detail modal via the shared Dialog primitive.
  assert.match(source, /DialogContent/);
  assert.match(source, /DialogTitle/);
  // Unavailable states must remain explicit in the rendered copy path.
  assert.match(source, /Unavailable|unavailable/);
  // No fabricated error placeholder like the old "Err" KPI.
  assert.doesNotMatch(source, /'Err'|"Err"/);
});
