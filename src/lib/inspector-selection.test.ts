/**
 * Canvas → inspector selection producer tests (Task #369).
 *
 * The shared contract (InspectorSelection, describeInspector) is shell-design's
 * and is already tested there. What is untested is the other half: what each
 * canvas actually projects when an operator picks an item. These tests pin the
 * three producers — Graphify node taps, Artifacts view/detail, and the browser
 * Task queue — against the same rules the shell enforces at render time:
 *
 *   - every selection carries its exact route AND the authoritative project,
 *     so the shell's render-time guard can prove it belongs on screen;
 *   - an unresolved project produces no selection at all (fail closed);
 *   - rows come only from fields the bounded DTO actually carries — absent
 *     stays absent, and no status, URL, lineage edge, agent/session claim or
 *     evidence authority is invented;
 *   - rows stay compact and within INSPECTOR_MAX_ROWS even when every optional
 *     field is present, so nothing is silently clipped;
 *   - values are stringified safely: a malformed field is dropped, never
 *     rendered as "[object Object]".
 *
 * Pure-model style (see graphify-page.test.ts) plus source guards for the page
 * call sites (see tasks-page.test.ts), which are .tsx and not importable here.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { INSPECTOR_MAX_ROWS, describeInspector } from './shell-design';
import {
  artifactSelection,
  graphifyNodeSelection,
  taskSelection,
  type ArtifactSelectable,
  type TaskSelectable,
} from './inspector-selection';

const srcDir = join(process.cwd(), 'src');
const readSrc = (...parts: string[]) => readFileSync(join(srcDir, ...parts), 'utf8');

const PROJECT = 'warehouse';
const UNRESOLVED: (string | null)[] = [null, ''];

/**
 * Every producer answers the same shape from (item, project), so the shared
 * rules — identity, bounds, fail-closed, stringification — are asserted once.
 */
const PRODUCERS: [name: string, route: string, build: (project: string | null) => ReturnType<typeof graphifyNodeSelection>][] = [
  ['graphify', '/structure', (project) =>
    graphifyNodeSelection({ id: 'src/lib/api.ts', label: 'api.ts', kind: 'module', path: 'src/lib/api.ts' }, project)],
  ['artifacts', '/evidence', (project) => artifactSelection(fullArtifact(), project)],
  ['tasks', '/', (project) => taskSelection(fullTask(), project)],
];

/**
 * An artifact with every optional field the live detail endpoint can send.
 * The fixture is deliberately wider than ArtifactSelectable: the real payload
 * carries projectSlug and timestamps too, and the producer must ignore them
 * rather than pad the panel with rows the operator did not ask for.
 */
function fullArtifact(
  over: Partial<ArtifactSelectable> = {},
): ArtifactSelectable & { projectSlug: string; createdAt: string; updatedAt: string } {
  return {
    id: 'artifact-1',
    projectSlug: PROJECT,
    jobId: 'job-9',
    jobType: 'graphify_publication',
    artifactType: 'worker_evidence',
    lifecycleState: 'promoted',
    path: 'runtime/evidence/a.json',
    digest: 'sha256:abc',
    sizeBytes: 2048,
    retentionUntil: '2026-09-01T00:00:00.000Z',
    createdAt: '2026-08-20T00:00:00.000Z',
    updatedAt: '2026-08-21T00:00:00.000Z',
    digestAlgorithm: 'sha256',
    digestAlgorithmVersion: '1',
    sourceBranch: 'main',
    sourceCommit: 'f911f48',
    generatedBy: 'lifecycle-worker',
    ...over,
  };
}

/**
 * A task with every optional field the queue DTO can carry, plus the
 * provenance fields the real row has and the producer must leave out.
 */
function fullTask(
  over: Partial<TaskSelectable> = {},
): TaskSelectable & { createdBy: string; createdAt: string; updatedAt: string } {
  return {
    id: 'task-1',
    instruction: 'Collect the pricing table',
    status: 'in_progress',
    priority: 'high',
    assignedAgentName: 'agent-a',
    lockStatus: 'claimed',
    lockExpiresAt: '2026-08-21T01:00:00.000Z',
    aggregatorCaseId: 'case-3',
    executorJobId: 'job-4',
    selectionId: 'sel-2',
    currentStep: 'navigate',
    stepIndex: 2,
    stepTotal: 5,
    createdBy: 'operator',
    createdAt: '2026-08-20T00:00:00.000Z',
    updatedAt: '2026-08-21T00:00:00.000Z',
    ...over,
  };
}

const valueOf = (rows: readonly { label: string; value: string }[], label: string) =>
  rows.find((row) => row.label === label)?.value;

// --- Rules every producer obeys -------------------------------------------

for (const [name, route, produce] of PRODUCERS) {
  const build = () => produce(PROJECT);

  test(`${name} selection carries its exact route and the authoritative project`, () => {
    // The shell's guard compares both halves at render time; a selection
    // missing either can never be proven to belong to what is on screen.
    const selection = build();
    assert.ok(selection, 'a resolved project must yield a selection');
    assert.equal(selection.route, route);
    assert.equal(selection.project, PROJECT);
    assert.ok(selection.id, 'the item must be identified');
    assert.ok(selection.kind, 'the panel titles the item by kind');
  });

  test(`${name} selection renders at item scope through the shared contract`, () => {
    // End-to-end: the producer's output must survive describeInspector's own
    // route+project guard, otherwise the panel silently falls back to canvas.
    const selection = build();
    const inspector = describeInspector(route, selection, PROJECT);
    assert.equal(inspector.scope, 'item', 'the shell must accept the projected selection');
    assert.equal(inspector.truncated, false, 'a compact selection must not be clipped');
    assert.equal(inspector.readOnly, true);
    assert.equal(inspector.chat.enabled, false, 'selection is a read path and unlocks nothing');
  });

  test(`${name} rows stay within the panel bound with every field present`, () => {
    const selection = build();
    assert.ok(selection!.rows.length > 0, 'a selection with no rows says nothing');
    assert.ok(
      selection!.rows.length <= INSPECTOR_MAX_ROWS,
      `${name} projected ${selection!.rows.length} rows, over the ${INSPECTOR_MAX_ROWS} bound`,
    );
  });

  test(`${name} produces nothing while the project identity is unresolved`, () => {
    // Before bootstrap resolves there is no identity to bind the item to, so a
    // selection would be unprovable. Fail closed at the producer as well.
    for (const project of UNRESOLVED) {
      assert.equal(produce(project), null,
        `project ${JSON.stringify(project)} must yield no selection`);
    }
  });

  test(`${name} rows are strings and never leak a raw object`, () => {
    for (const row of build()!.rows) {
      assert.equal(typeof row.label, 'string');
      assert.equal(typeof row.value, 'string');
      assert.doesNotMatch(row.value, /\[object Object\]|undefined|NaN/,
        `${name} row ${row.label} must be safely stringified`);
    }
  });
}

// --- Graphify -------------------------------------------------------------

test('a tapped graph node projects only the bounded node payload', () => {
  const selection = graphifyNodeSelection(
    { id: 'src/lib/api.ts', label: 'api.ts', kind: 'module', path: 'src/lib/api.ts' },
    PROJECT,
  )!;
  assert.equal(selection.kind, 'Node');
  assert.equal(selection.id, 'src/lib/api.ts');
  assert.equal(valueOf(selection.rows, 'Label'), 'api.ts');
  assert.equal(valueOf(selection.rows, 'Kind'), 'module');
  assert.equal(valueOf(selection.rows, 'Path'), 'src/lib/api.ts');
});

test('a node without a path projects no path row rather than an empty one', () => {
  const selection = graphifyNodeSelection({ id: 'b', label: 'B', kind: 'test' }, PROJECT)!;
  assert.equal(valueOf(selection.rows, 'Path'), undefined, 'absent must stay absent');
});

test('a node selection stays structural and claims no acceptance', () => {
  // AGENTS.md rule 9: Graphify is structure only and never proves acceptance.
  // The panel must carry that boundary with the item, not drop it.
  const selection = graphifyNodeSelection({ id: 'a', label: 'A', kind: 'module' }, PROJECT)!;
  const authority = valueOf(selection.rows, 'Authority');
  assert.ok(authority, 'a structural hint must say it is not authority');
  assert.match(authority!, /structural/i);
  for (const row of selection.rows) {
    assert.doesNotMatch(row.value, /\bPASS\b|\bproves\b|\bverified\b|acceptance proof/i,
      `no graphify row may claim acceptance (${row.label})`);
  }
});

test('a graph node selection invents no status, url, or evidence row', () => {
  const selection = graphifyNodeSelection({ id: 'a', label: 'A', kind: 'module' }, PROJECT)!;
  for (const label of ['Status', 'State', 'URL', 'Evidence', 'Digest', 'Freshness']) {
    assert.equal(valueOf(selection.rows, label), undefined,
      `the node payload carries no ${label}; it must not be invented`);
  }
});

// --- Artifacts ------------------------------------------------------------

test('an artifact selection projects the fields the registry actually returned', () => {
  const selection = artifactSelection(fullArtifact(), PROJECT)!;
  assert.equal(selection.kind, 'Artifact');
  assert.equal(selection.id, 'artifact-1');
  assert.equal(valueOf(selection.rows, 'Type'), 'worker_evidence');
  assert.equal(valueOf(selection.rows, 'State'), 'promoted');
  assert.equal(valueOf(selection.rows, 'Digest'), 'sha256:abc');
  assert.match(valueOf(selection.rows, 'Size') ?? '', /2048/);
  assert.equal(valueOf(selection.rows, 'Source commit'), 'f911f48');
  assert.equal(valueOf(selection.rows, 'Generated by'), 'lifecycle-worker');
});

test('a list-only artifact projects no detail-only rows before the detail arrives', () => {
  // The View click has only the list item. Detail-only fields must appear when
  // the detail endpoint answers, never be guessed from the row.
  const list = fullArtifact({
    sourceBranch: undefined,
    sourceCommit: undefined,
    generatedBy: undefined,
    digestAlgorithm: undefined,
    digestAlgorithmVersion: undefined,
  });
  const selection = artifactSelection(list, PROJECT)!;
  for (const label of ['Source branch', 'Source commit', 'Generated by', 'Digest algorithm']) {
    assert.equal(valueOf(selection.rows, label), undefined, `${label} is not in the list payload`);
  }
  assert.equal(valueOf(selection.rows, 'Type'), 'worker_evidence', 'list fields still project');
});

test('an artifact selection invents no url, promotion date, or lineage edge', () => {
  // artifact-query.ts returns url:null and promotedAt:null (no such columns),
  // and the detail SQL never selects the version-lineage edge.
  const selection = artifactSelection(fullArtifact(), PROJECT)!;
  for (const label of ['URL', 'Url', 'Promoted at', 'Supersedes', 'Superseded by', 'Lineage']) {
    assert.equal(valueOf(selection.rows, label), undefined, `${label} is not exposed by the endpoint`);
  }
});

test('an asymmetric job identity never renders a literal "null"', () => {
  // RED: Job composed `${jobId} (${jobType})` before normalizing either half,
  // so a row whose id was null but whose type was present rendered the string
  // "null (graphify_publication)" — a value no field ever carried.
  const noId = artifactSelection(fullArtifact({ jobId: null }), PROJECT)!;
  assert.equal(valueOf(noId.rows, 'Job'), undefined,
    'with no job id there is no job to name, whatever the type says');

  const noType = artifactSelection(fullArtifact({ jobType: null }), PROJECT)!;
  assert.equal(valueOf(noType.rows, 'Job'), 'job-9', 'a known id stands alone without its type');
});

test('a malformed job field is normalized away rather than composed into the row', () => {
  // The payload is remote: a field typed as a string may still arrive as an
  // object, and it must not reach the panel through a template literal.
  const badType = artifactSelection(
    fullArtifact({ jobType: { nested: true } as unknown as string }),
    PROJECT,
  )!;
  assert.equal(valueOf(badType.rows, 'Job'), 'job-9', 'a valid id survives a malformed type');

  const badId = artifactSelection(
    fullArtifact({ jobId: { nested: true } as unknown as string }),
    PROJECT,
  )!;
  assert.equal(valueOf(badId.rows, 'Job'), undefined, 'a malformed id names no job');
});

test('a size row appears only for a finite byte count the registry actually sent', () => {
  // RED: the `== null` guard let NaN, Infinity, and objects through, so the
  // panel rendered "NaN bytes" / "[object Object] bytes" as if measured.
  for (const sizeBytes of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const selection = artifactSelection(fullArtifact({ sizeBytes }), PROJECT)!;
    assert.equal(valueOf(selection.rows, 'Size'), undefined,
      `${String(sizeBytes)} is not a byte count`);
  }
  for (const sizeBytes of [{} as unknown as number, '2048' as unknown as number]) {
    const selection = artifactSelection(fullArtifact({ sizeBytes }), PROJECT)!;
    assert.equal(valueOf(selection.rows, 'Size'), undefined,
      'only a number the registry sent may be reported as a size');
  }
  // A real count still renders, including the legitimate zero-byte artifact.
  assert.equal(valueOf(artifactSelection(fullArtifact({ sizeBytes: 0 }), PROJECT)!.rows, 'Size'),
    '0 bytes', 'an empty artifact has a known size of zero');
});

test('artifact null fields drop their rows instead of rendering a placeholder', () => {
  const sparse = artifactSelection(
    fullArtifact({ jobId: null, jobType: null, sizeBytes: null, digest: null, retentionUntil: null }),
    PROJECT,
  )!;
  for (const label of ['Job', 'Size', 'Digest', 'Retention until']) {
    assert.equal(valueOf(sparse.rows, label), undefined, `${label} must be absent, not em-dashed`);
  }
});

// --- Browser tasks --------------------------------------------------------

test('a task selection projects the queue fields already rendered, in human copy', () => {
  const selection = taskSelection(fullTask(), PROJECT)!;
  assert.equal(selection.kind, 'Task');
  assert.equal(selection.id, 'task-1');
  // RED: the panel rendered `in_progress` and `claimed` verbatim — backend
  // enums leaking into user-visible copy.
  assert.equal(valueOf(selection.rows, 'Status'), 'Working');
  assert.equal(valueOf(selection.rows, 'Priority'), 'High');
  assert.equal(valueOf(selection.rows, 'Step'), 'navigate');
  assert.equal(valueOf(selection.rows, 'Progress'), 'Step 2 of 5');
  assert.equal(valueOf(selection.rows, 'Instruction'), 'Collect the pricing table');
});

test('no backend enum, cursor id, or lock bookkeeping reaches the panel', () => {
  // RED: Lock/Lock expires/Aggregator case/Executor job/Selection projected
  // internal bookkeeping and opaque ids that mean nothing to a person.
  const selection = taskSelection(fullTask(), PROJECT)!;
  for (const label of ['Lock', 'Lock expires', 'Aggregator case', 'Executor job', 'Selection']) {
    assert.equal(valueOf(selection.rows, label), undefined,
      `${label} is internal bookkeeping and must not be projected`);
  }
  for (const row of selection.rows) {
    assert.doesNotMatch(row.value, /_/, `row ${row.label} leaks an underscored backend token`);
  }
});

test('an unrecognised status or priority is dropped rather than echoed raw', () => {
  const odd = taskSelection(fullTask({ status: 'quantum_flux', priority: 'urgent-ish' }), PROJECT)!;
  assert.equal(valueOf(odd.rows, 'Status'), undefined, 'never echo an unknown status token');
  assert.equal(valueOf(odd.rows, 'Priority'), undefined, 'never echo an unknown priority token');
});

test('a partial step count projects no progress row', () => {
  // "2 / —" would read as a known total. A half-known count is not a count.
  const partial = taskSelection(fullTask({ stepTotal: null }), PROJECT)!;
  assert.equal(valueOf(partial.rows, 'Progress'), undefined);
  const none = taskSelection(fullTask({ stepIndex: null, stepTotal: null }), PROJECT)!;
  assert.equal(valueOf(none.rows, 'Progress'), undefined);
});

test('progress reports only step counts the service actually measured', () => {
  // Same trust boundary as the artifact size: a step count promised as a
  // number must be one, so a numeric string or a non-finite value reports no
  // progress rather than an authoritative-looking "2 / 5".
  for (const bad of ['2' as unknown as number, Number.NaN, {} as unknown as number]) {
    assert.equal(valueOf(taskSelection(fullTask({ stepIndex: bad }), PROJECT)!.rows, 'Progress'),
      undefined, 'a malformed step index measures nothing');
    assert.equal(valueOf(taskSelection(fullTask({ stepTotal: bad }), PROJECT)!.rows, 'Progress'),
      undefined, 'a malformed step total measures nothing');
  }
  // Step zero of five is real progress, not an absent count.
  assert.equal(valueOf(taskSelection(fullTask({ stepIndex: 0 }), PROJECT)!.rows, 'Progress'),
    'Step 0 of 5', 'a zero index must not be mistaken for no value');
});

test('a task selection invents no evidence authority, chat, or session claim', () => {
  // Evidence and activity are separately fetched, project-scoped feeds; the
  // selection carries none of their authority.
  const selection = taskSelection(fullTask(), PROJECT)!;
  for (const label of ['Evidence', 'Activity', 'Chat', 'Session', 'Owner session', 'URL']) {
    assert.equal(valueOf(selection.rows, label), undefined, `${label} must not be projected`);
  }
});

test('an unassigned task projects no agent row', () => {
  const selection = taskSelection(fullTask({ assignedAgentName: null }), PROJECT)!;
  assert.equal(valueOf(selection.rows, 'Agent'), undefined, 'an absent agent must not be named');
});

test('a long instruction is clipped so one row cannot flood the panel', () => {
  const selection = taskSelection(fullTask({ instruction: 'x'.repeat(4000) }), PROJECT)!;
  const instruction = valueOf(selection.rows, 'Instruction') ?? '';
  assert.ok(instruction.length < 400, `a row value must stay compact, got ${instruction.length}`);
  assert.match(instruction, /…$/, 'a clipped value must admit it was clipped');
});

test('a malformed field is dropped rather than stringified into the panel', () => {
  // The DTO is typed, but the payload is remote. An object where a string was
  // promised must not reach the panel as "[object Object]".
  const selection = taskSelection(
    fullTask({ currentStep: { nested: true } as unknown as string }),
    PROJECT,
  )!;
  assert.equal(valueOf(selection.rows, 'Step'), undefined);
  for (const row of selection.rows) assert.equal(typeof row.value, 'string');
});

// --- Page call sites (source guards; .tsx is not importable here) ----------

test('the graphify page hands GraphView a selection handler bound to the live project', () => {
  const page = readSrc('pages', 'graphify', 'index.tsx');
  assert.match(page, /<GraphView[\s\S]*?onSelectNode=/, 'the pane must wire the node tap');
  assert.match(page, /graphifyNodeSelection\(/, 'selection must be built by the tested producer');
  assert.match(page, /setSelection/, 'the tap must reach the shell');
  assert.match(page, /useAuthStore\(\(s\) => s\.activeProject\)/,
    'the selection must bind the authoritative project identity');
});

test('the artifacts page selects on view and clears when the detail closes', () => {
  const page = readSrc('pages', 'artifacts', 'index.tsx');
  assert.match(page, /artifactSelection\(/, 'selection must be built by the tested producer');
  const close = page.match(
    /const (?:close|collapse)Detail = (?:useCallback\()?\(\) => \{[\s\S]*?\n  \}/,
  )?.[0];
  assert.ok(close, 'the artifacts page must expose a single detail-dismiss handler');
  assert.match(close, /setSelection\(null\)/, 'closing the detail must drop the selection');
});

test('the work canvas builds its selection with the tested producer', () => {
  // The work column became shell chrome, so selecting a row moved with it into
  // the shared read. The rule did not move: whichever module turns a row into a
  // selection must use the tested producer and bind the authoritative project.
  const source = readSrc('lib', 'use-lifecycle-work.ts');
  assert.match(source, /lifecycleWorkSelection\(/, 'selection must be built by the tested producer');
  assert.match(source, /useAuthStore\(\(s\) => s\.activeProject\)/,
    'the selection must bind the authoritative project identity');
});

test('no producer page mutates lifecycle state to project a selection', () => {
  // Selection is a read path: no page may gain a write to publish one.
  for (const parts of [['pages', 'graphify', 'index.tsx'], ['pages', 'artifacts', 'index.tsx'],
    ['pages', 'WorkPage.tsx'],
    // The shell's shared read projects the work selection now, so it is held
    // to the same rule as the pages that project their own.
    ['lib', 'use-lifecycle-work.ts']]) {
    const page = readSrc(...parts);
    const selectionCalls = page.match(/setSelection\([\s\S]{0,200}?\)/g) ?? [];
    for (const call of selectionCalls) {
      assert.doesNotMatch(call, /fetch|method:\s*'POST'|mutate\(/,
        `${parts.join('/')} must project selection without a mutation`);
    }
  }
});
