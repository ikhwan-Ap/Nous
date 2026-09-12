/**
 * Lifecycle work canvas contract (primary Work surface).
 *
 * The primary Work page must project the trusted, project-scoped lifecycle
 * recent-work projection:
 *
 *   GET /api/lifecycle/recent-work?projectSlug=<slug>&limit=<n>
 *
 * That route is the lifecycle authority for "what work happened here". The
 * browser adapter queue (`/api/browser-tasks`) is an optional trusted adapter
 * (AGENTS.md rule 11), NOT lifecycle authority, so it may never be rendered as
 * eligible lifecycle work on the primary surface.
 *
 * Four rules bind everything here:
 *   1. Only fields the recent-work DTO actually carries reach the screen. The
 *      route sanitises hard — no payload, message, command, prompt, transcript,
 *      stdout/stderr or diff exists to render, and nothing is guessed.
 *   2. A terminal state is never counted as open work. `failed` is finished,
 *      not something still running, and reporting it as open would overstate
 *      what is live.
 *   3. Empty, unavailable and truncated are three distinct, truthful states.
 *      An unavailable projection is never rendered as "no work".
 *   4. Evidence pointers are shown as pointers, never as verified proof.
 *      Candidate/ephemeral trust classes cannot close acceptance (AGENTS.md
 *      rule 3), so nothing here may claim they do.
 *
 * Pure-projection assertions plus source guards in the established convention
 * (node:test + readFileSync), because the repo runner has no DOM library.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { describe } from 'node:test';
import {
  LIFECYCLE_EVIDENCE_MAX,
  LIFECYCLE_WORK_MAX_ENTRIES,
  LIFECYCLE_WORK_GROUP_MAX,
  describeEvidencePointer,
  describeLifecycleWorkDetail,
  describeLifecycleWorkStatus,
  describeLifecycleWorkStep,
  describeWorkDuration,
  groupLifecycleWork,
  isOpenLifecycleWork,
  isHostChatter,
  orderLifecycleWorkForLog,
  readLifecycleWork,
  type LifecycleEvidencePointer,
  type LifecycleWorkEntry,
} from './work-canvas';

const root = process.cwd();
const readSrc = (...parts: string[]) => readFileSync(join(root, 'src', ...parts), 'utf8');
/**
 * The Work surface as it is actually composed.
 *
 * The work column became shell chrome in the mockup re-slice, so the lifecycle
 * read moved out of the page and into the one hook the column and the canvas
 * share. Both files are read together here: every rule below still binds the
 * surface as a whole, and reading both keeps each `doesNotMatch` covering MORE
 * source than before rather than less.
 */
const workCanvas = () => `${readSrc('pages', 'WorkPage.tsx')}\n${readSrc('lib', 'use-lifecycle-work.ts')}`;

const NOW = new Date('2026-08-25T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

function entry(over: Partial<LifecycleWorkEntry> = {}): LifecycleWorkEntry {
  return {
    id: 'e-1',
    time: ago(60_000),
    label: 'tool:Read',
    runId: null,
    taskId: null,
    sessionId: null,
    ...over,
  };
}

function pointer(over: Partial<LifecycleEvidencePointer> = {}): LifecycleEvidencePointer {
  return {
    uri: 'artifact://run-1/report.json',
    trust: 'artifact',
    freshness: 'current',
    durable: true,
    maySupportCurrentState: true,
    ...over,
  };
}

/** Every string an operator can read out of one projection. */
const spoken = (...values: (string | null | undefined)[]) =>
  values.filter((v): v is string => typeof v === 'string').join(' | ');

// --- The lifecycle projection is the authority, not the browser adapter ----

describe('the primary Work surface reads lifecycle work, never the browser queue', () => {
  test('the canvas issues no lifecycle read against the browser adapter queue', () => {
    // RED: the primary Work page fetched `/api/browser-tasks?limit=100` and
    // treated that adapter queue as the lifecycle work list. The browser
    // adapter is an optional trusted adapter, not lifecycle authority.
    const source = workCanvas();
    assert.equal(source.includes('/api/browser-tasks'), false,
      'the browser adapter queue is not lifecycle authority and must not back the primary Work surface');
  });

  test('it reads the project-scoped lifecycle recent-work projection', () => {
    const source = workCanvas();
    assert.match(source, /\/api\/lifecycle\/recent-work/,
      'the trusted lifecycle projection is the work list');
  });

  test('the lifecycle read carries the project slug the route requires', () => {
    // Unlike browser-tasks (server-owned scope), lifecycle-routes.ts reads
    // `projectSlug` off the query string, so the caller must send it.
    const source = workCanvas();
    assert.match(source, /withProjectSlug\([^)]*recent-work[^)]*\)/,
      'recent-work resolves its project from the query string');
  });

  test('the read goes through the session-bound transport, not a bare fetch', () => {
    // fetchWithAuth attaches X-Nous-Session; a raw fetch would leave the
    // request anonymous and collapse onto the default project.
    const source = workCanvas();
    assert.match(source, /fetchWithAuth</, 'the session header comes from the shared transport');
    assert.doesNotMatch(source, /(?<!fetchWith)(?<!\.)\bfetch\(/,
      'no unbound fetch may bypass the session-bound transport');
  });

  test('project identity gates the read instead of rendering an empty list', () => {
    assert.match(workCanvas(), /enabled:\s*Boolean\(activeProject\)/,
      'an ungated query would assert an empty list it was never allowed to ask about');
  });

  test('the cache key is scoped to the lifecycle read and its project', () => {
    assert.match(workCanvas(), /queryKey:\s*\[['"]lifecycle-work['"],\s*activeProject\]/,
      'a project switch must not reuse another project’s work');
  });

  test('the request asks for no more than the bound it renders', () => {
    assert.match(workCanvas(), /limit=\$\{LIFECYCLE_WORK_MAX_ENTRIES\}/,
      'the requested window and the rendered window must be the same bound');
  });

  test('the lifecycle surface stays read-only while Browser owns one bounded read', () => {
    const source = workCanvas();
    // Browser mode deliberately POSTs to the accepted digest-only read contract.
    // Keep this exact so a second mutation cannot hide behind that exception.
    const verbs = source.match(/method:\s*['"](?:POST|PUT|PATCH|DELETE)['"]/gi) ?? [];
    assert.ok(verbs.length <= 1, 'at most one mutation-shaped request belongs to this canvas');
    assert.equal(verbs.every((verb) => /post/i.test(verb)), true,
      'the sole allowed method is the accepted Browser read');
    assert.match(source, /withProjectSlug\(['"]\/api\/browser\/read['"],\s*projectSlug\)/,
      'the one POST is the project-scoped bounded Browser read');
    assert.equal(source.includes('/api/host-control'), false,
      'the lifecycle canvas still owns no host control');
  });
});

// --- Terminal is not open --------------------------------------------------

describe('a terminal state is never counted as open work', () => {
  test('failed is finished work, not work still running', () => {
    // RED: `failed` was grouped with live work, so a run that had already
    // stopped was reported as still needing a person.
    assert.equal(isOpenLifecycleWork(entry({ status: 'failed' })), false,
      'failed work has terminated; it is not open');
  });

  test('every terminal status is excluded from open work', () => {
    for (const status of ['completed', 'finished', 'done', 'failed', 'cancelled']) {
      assert.equal(isOpenLifecycleWork(entry({ status })), false, `${status} is terminal`);
    }
  });

  test('work that genuinely still needs a person stays open', () => {
    for (const status of ['pending', 'queued', 'started', 'running', 'active', 'blocked']) {
      assert.equal(isOpenLifecycleWork(entry({ status })), true, `${status} is still live`);
    }
  });

  test('every live host result outcome closes an entry and keeps truthful copy', () => {
    // HostControlEvent result emits exactly succeeded | failed | blocked |
    // cancelled. The lifecycle route preserves those words, so the canvas must
    // understand all four instead of silently degrading new outcomes.
    for (const outcome of ['succeeded', 'failed', 'blocked', 'cancelled']) {
      assert.equal(isOpenLifecycleWork(entry({ outcome })), false,
        `host outcome ${outcome} reports terminated work`);
      const described = describeLifecycleWorkStatus(entry({ outcome }));
      assert.notEqual(described.line, 'Status unavailable',
        `host outcome ${outcome} must have bounded human copy`);
    }
  });

  test('every adjacent terminal outcome closes an entry that carried no status', () => {
    // The route also retains older bounded outcome vocabulary.
    for (const outcome of ['success', 'completed', 'finished', 'error', 'timeout', 'skipped']) {
      assert.equal(isOpenLifecycleWork(entry({ outcome })), false,
        `outcome ${outcome} reports terminated work`);
    }
  });

  test('an unknown or absent status is not claimed as open work', () => {
    // Fail closed: an unreadable state is not evidence that work is live, and
    // counting it open would overstate what is actually running.
    assert.equal(isOpenLifecycleWork(entry({})), false, 'absence is not proof of live work');
    assert.equal(isOpenLifecycleWork(entry({ status: 'quantum_flux' })), false,
      'an unrecognised token proves nothing');
  });

  test('failed reads as attention, and never as success or as still working', () => {
    const failed = describeLifecycleWorkStatus(entry({ status: 'failed' }));
    assert.equal(failed.tone, 'attention');
    assert.doesNotMatch(failed.line, /working|running|success|done/i);
  });

  test('a terminal outcome outranks a stale open-looking status in spoken copy', () => {
    const stopped = describeLifecycleWorkStatus(entry({ status: 'running', outcome: 'failed' }));
    assert.equal(stopped.tone, 'attention');
    assert.doesNotMatch(stopped.line, /working|running/i,
      'grouping and spoken status must agree that the work has stopped');
  });

  test('a contradictory success outcome cannot rewrite a terminal failure as complete', () => {
    const conflicted = describeLifecycleWorkStatus(entry({ status: 'failed', outcome: 'succeeded' }));
    assert.equal(conflicted.tone, 'attention');
    assert.doesNotMatch(conflicted.line, /complete|success|done/i,
      'conflicting terminal facts must fail toward the more restrictive result');
  });

  test('a failed outcome tightens an earlier completed status', () => {
    const conflicted = describeLifecycleWorkStatus(entry({ status: 'completed', outcome: 'failed' }));
    assert.equal(conflicted.tone, 'attention');
    assert.doesNotMatch(conflicted.line, /complete|success|done/i);
  });

  test('no raw backend token survives into the spoken copy', () => {
    for (const status of ['pending', 'queued', 'started', 'running', 'active', 'blocked', 'completed', 'finished', 'done', 'failed', 'cancelled']) {
      const described = describeLifecycleWorkStatus(entry({ status }));
      assert.doesNotMatch(described.line, /_/, `${status} leaked an underscored token`);
      assert.notEqual(described.line.toLowerCase(), status, `${status} was echoed verbatim`);
    }
  });

  test('an unrecognised status fails closed to neutral copy rather than echoing it', () => {
    const odd = describeLifecycleWorkStatus(entry({ status: 'quantum_flux' }));
    assert.doesNotMatch(spoken(odd.line), /quantum_flux/, 'never echo an unknown token');
    assert.equal(odd.tone, 'neutral');
  });
});

// --- Grouping and truthful bounds -----------------------------------------

describe('the work list is grouped, bounded and truthful about what it dropped', () => {
  test('open work groups under Now and terminated work under Earlier', () => {
    const groups = groupLifecycleWork([
      entry({ id: 'open', status: 'running' }),
      entry({ id: 'shut', status: 'completed' }),
    ], NOW);
    assert.deepEqual(groups.now.map((e) => e.id), ['open']);
    assert.deepEqual(groups.earlier.map((e) => e.id), ['shut']);
  });

  test('failed work is reported as finished, not as live work needing a person', () => {
    const groups = groupLifecycleWork([entry({ id: 'boom', status: 'failed' })], NOW);
    assert.deepEqual(groups.now.map((e) => e.id), [], 'a failed run is not open work');
    assert.deepEqual(groups.earlier.map((e) => e.id), ['boom']);
  });

  test('open work never ages out, however long it has waited', () => {
    const groups = groupLifecycleWork([
      entry({ id: 'stuck', status: 'blocked', time: ago(30 * 24 * 3_600_000) }),
    ], NOW);
    assert.deepEqual(groups.now.map((e) => e.id), ['stuck'],
      'a month-old blocked entry is exactly the work most in need of a person');
  });

  test('each group is bounded so the panel cannot become a scroll dump', () => {
    const many = Array.from({ length: LIFECYCLE_WORK_GROUP_MAX + 6 }, (_, i) =>
      entry({ id: `open-${i}`, status: 'running' }));
    const groups = groupLifecycleWork(many, NOW);
    assert.equal(groups.now.length, LIFECYCLE_WORK_GROUP_MAX);
    assert.equal(groups.truncated, true, 'a capped group must admit it was capped');
  });

  test('an uncapped list never claims truncation', () => {
    const groups = groupLifecycleWork([entry({ status: 'running' })], NOW);
    assert.equal(groups.truncated, false, 'nothing was dropped, so nothing may be claimed');
  });

  test('newest work sorts first within a group', () => {
    const groups = groupLifecycleWork([
      entry({ id: 'old', status: 'running', time: ago(9_000_000) }),
      entry({ id: 'new', status: 'running', time: ago(1_000) }),
    ], NOW);
    assert.deepEqual(groups.now.map((e) => e.id), ['new', 'old']);
  });

  test('an unreadable timestamp is ordered last rather than crashing the panel', () => {
    const groups = groupLifecycleWork([
      entry({ id: 'broken', status: 'running', time: 'not-a-date' }),
      entry({ id: 'fine', status: 'running', time: ago(5_000) }),
      entry({ id: 'absent', status: 'running', time: null }),
    ], NOW);
    assert.equal(groups.now[0].id, 'fine', 'a readable time sorts ahead of an unreadable one');
    assert.equal(groups.now.length, 3, 'an unreadable time drops the row from neither group');
  });

  test('an empty projection is an empty list, never a fabricated entry', () => {
    const groups = groupLifecycleWork([], NOW);
    assert.deepEqual(groups.now, []);
    assert.deepEqual(groups.earlier, []);
    assert.equal(groups.truncated, false);
  });
});

// --- Empty, unavailable and truncated stay three distinct states ----------

describe('empty, unavailable and truncated are told apart truthfully', () => {
  test('execution identity stays exact and malformed values fail closed', () => {
    for (const executionId of ['exec-1', 'e'.repeat(160), null, undefined]) {
      const read = readLifecycleWork({ state: 'ready', entries: [{ ...entry(), executionId }] });
      assert.equal(read.state, 'ready');
      assert.equal(read.entries[0].executionId, executionId);
    }
    for (const executionId of ['', ' exec-1', 'exec 1', 'e'.repeat(161), 42, {}]) {
      const read = readLifecycleWork({ state: 'ready', entries: [{ ...entry(), executionId }] });
      assert.equal(read.state, 'unavailable');
    }
  });

  test('a ready projection reports its entries and claims no failure', () => {
    const read = readLifecycleWork({
      state: 'ready',
      projectSlug: 'nous',
      projectId: 'nous-nous',
      entries: [entry()],
      count: 1,
    });
    assert.equal(read.state, 'ready');
    assert.equal(read.entries.length, 1);
    assert.equal(read.unavailableReason, null);
  });

  test('an unavailable projection is never rendered as "no work"', () => {
    // RED: an unavailable lifecycle read fell through to the empty branch and
    // asserted there was no work, which is a claim it had no right to make.
    const read = readLifecycleWork({ state: 'unavailable', reason: 'project_identity_unmapped', entries: [] });
    assert.equal(read.state, 'unavailable');
    assert.equal(read.unavailableReason, 'project_identity_unmapped');
    assert.deepEqual(read.entries, [], 'an unavailable read carries no entries to render');
  });

  test('every stable unavailable reason the route can send is carried through', () => {
    for (const reason of [
      'project_identity_unmapped',
      'database_unavailable',
      'unknown_project',
      'invalid_project_slug',
      'recent_work_unconfigured',
      'recent_work_read_failed',
      'active_project_mismatch',
    ]) {
      const read = readLifecycleWork({ state: 'unavailable', reason, entries: [] });
      assert.equal(read.unavailableReason, reason, `${reason} must reach the surface intact`);
    }
  });

  test('a malformed response fails closed to unavailable rather than to empty', () => {
    for (const malformed of [null, undefined, {}, { state: 'ready' }, { state: 'bogus' }, []]) {
      const read = readLifecycleWork(malformed as never);
      assert.equal(read.state, 'unavailable', `${JSON.stringify(malformed)} is not a readable projection`);
      assert.deepEqual(read.entries, []);
    }
  });

  test('a ready projection with a non-array entries field carries no invented rows', () => {
    const read = readLifecycleWork({ state: 'ready', entries: 'lots' } as never);
    assert.equal(read.state, 'unavailable');
    assert.deepEqual(read.entries, []);
  });

  test('a malformed entry fails the whole read closed instead of crashing later', () => {
    for (const malformed of [null, {}, { id: { nested: true }, label: 'x' }]) {
      const read = readLifecycleWork({ state: 'ready', entries: [malformed], count: 1 } as never);
      assert.equal(read.state, 'unavailable', `${JSON.stringify(malformed)} is not a lifecycle row`);
      assert.deepEqual(read.entries, []);
    }
  });

  test('the rendered window is bounded to the same cap the request asked for', () => {
    const over = Array.from({ length: LIFECYCLE_WORK_MAX_ENTRIES + 12 }, (_, i) => entry({ id: `e-${i}` }));
    const read = readLifecycleWork({ state: 'ready', entries: over, count: over.length } as never);
    assert.equal(read.entries.length, LIFECYCLE_WORK_MAX_ENTRIES,
      'the projection bound is the render bound');
    assert.equal(read.truncated, true, 'a capped window must admit it was capped');
  });

  test('a window inside the bound never claims truncation', () => {
    const read = readLifecycleWork({ state: 'ready', entries: [entry()], count: 1 } as never);
    assert.equal(read.truncated, false);
  });

  test('a count larger than the carried entries discloses the mismatch', () => {
    // The route bounds server-side; a count above what arrived means more
    // exists than is shown, and saying nothing would misreport the list as whole.
    const read = readLifecycleWork({ state: 'ready', entries: [entry()], count: 40 } as never);
    assert.equal(read.truncated, true, 'more exists than was carried; the surface must say so');
  });
});

// --- Bounded detail from real DTO fields only ------------------------------

describe('detail rows come only from fields the DTO actually carried', () => {
  test('the projected rows are the real recent-work fields, in human copy', () => {
    const detail = describeLifecycleWorkDetail(entry({
      label: 'tool:Read',
      status: 'running',
      taskId: 'task-9',
      runId: 'run-4',
    }), NOW);
    assert.equal(detail.title, 'tool:Read');
    const labels = detail.rows.map((r) => r.label);
    assert.ok(labels.includes('Status'), 'a carried status is projected');
    assert.ok(labels.includes('Task'), 'the lifecycle task identity is projected');
    assert.ok(labels.includes('Run'), 'the lifecycle run identity is projected');
  });

  test('an absent field drops its row rather than rendering a placeholder', () => {
    const detail = describeLifecycleWorkDetail(entry({ status: undefined, taskId: null, runId: null }), NOW);
    for (const label of ['Status', 'Task', 'Run', 'Outcome', 'Duration']) {
      assert.equal(detail.rows.find((r) => r.label === label), undefined,
        `${label} must be absent, not em-dashed or guessed`);
    }
  });

  test('no field the recent-work contract does not carry is invented', () => {
    const detail = describeLifecycleWorkDetail(entry({ status: 'running' }), NOW);
    for (const invented of ['Instruction', 'Prompt', 'Agent', 'Progress', 'Step', 'Priority', 'Message', 'Command', 'Diff']) {
      assert.equal(detail.rows.find((r) => r.label === invented), undefined,
        `${invented} is not in the recent-work DTO and must not be projected`);
    }
  });

  test('internal binding ids are not projected as operator-facing rows', () => {
    // sessionId and workerId are internal bookkeeping: they name nothing a
    // person acts on, matching the established inspector-selection precedent.
    const detail = describeLifecycleWorkDetail(entry({
      status: 'running',
      sessionId: 'sess-1',
      workerId: 'worker-7',
    }), NOW);
    for (const label of ['Session', 'Worker', 'Project id']) {
      assert.equal(detail.rows.find((r) => r.label === label), undefined,
        `${label} is internal bookkeeping and must not be projected`);
    }
  });

  test('a malformed field is dropped rather than stringified into the panel', () => {
    const detail = describeLifecycleWorkDetail(entry({
      label: { nested: true } as unknown as string,
      taskId: { nested: true } as unknown as string,
      status: 'running',
    }), NOW);
    assert.doesNotMatch(spoken(detail.title, ...detail.rows.map((r) => r.value)), /\[object Object\]/);
    for (const row of detail.rows) assert.equal(typeof row.value, 'string');
  });

  test('an overlong label is bounded instead of flooding the surface', () => {
    const detail = describeLifecycleWorkDetail(entry({ label: 'x'.repeat(4000) }), NOW);
    assert.ok(detail.title.length < 400, `a title must stay compact, got ${detail.title.length}`);
    assert.match(detail.title, /…$/, 'a clipped value must admit it was clipped');
  });

  test('an entry with no readable label still names itself without inventing one', () => {
    const detail = describeLifecycleWorkDetail(entry({ label: '' }), NOW);
    assert.match(detail.title, /\S/, 'every row needs a spoken name');
    assert.doesNotMatch(detail.title, /undefined|null|\[object/i);
  });

  test('an outcome row is omitted when effective status already says the same thing', () => {
    const detail = describeLifecycleWorkDetail(entry({ status: 'running', outcome: 'failed' }), NOW);
    assert.equal(detail.rows.find((row) => row.label === 'Status')?.value, 'Did not finish');
    assert.equal(detail.rows.find((row) => row.label === 'Outcome'), undefined,
      'the inspector must not repeat the effective status under a second label');
  });

  test('the row list stays bounded even with every optional field present', () => {
    const detail = describeLifecycleWorkDetail(entry({
      status: 'running', outcome: 'success', duration: 5_000,
      taskId: 't', runId: 'r', sessionId: 's', workerId: 'w',
    }), NOW);
    assert.ok(detail.rows.length <= 8, `rows must stay compact, got ${detail.rows.length}`);
  });
});

// --- Duration is measured, never invented ---------------------------------

describe('duration is reported only when the service actually measured it', () => {
  test('a real duration reads as a phrase, never as a raw millisecond count', () => {
    assert.match(describeWorkDuration(5_000)!, /5s/);
    assert.doesNotMatch(describeWorkDuration(5_000)!, /5000/);
  });

  test('a non-finite or negative duration measures nothing', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1, '5000' as unknown as number, {} as unknown as number]) {
      assert.equal(describeWorkDuration(bad), null, `${String(bad)} is not a measurement`);
    }
  });

  test('a duration beyond the contract bound is refused rather than displayed', () => {
    // The route caps at 7 days; anything above it did not come from this contract.
    assert.equal(describeWorkDuration(8 * 24 * 3_600_000), null);
  });

  test('a zero duration is a real measurement, not an absent one', () => {
    assert.notEqual(describeWorkDuration(0), null, 'zero is a measured value');
  });
});

// --- Evidence pointers are pointers, never proof ---------------------------

describe('evidence is projected as bounded pointers and never as verified proof', () => {
  test('a durable artifact pointer is projected with its own trust and freshness', () => {
    const described = describeEvidencePointer(pointer())!;
    assert.equal(described.uri, 'artifact://run-1/report.json');
    assert.equal(described.trust, 'artifact');
    assert.equal(described.freshness, 'current');
  });

  test('no pointer is ever labelled verified, passing or accepted', () => {
    // AGENTS.md rule 3: evidence existence does not close acceptance, and the
    // recent-work DTO carries no verification field at all.
    const described = describeEvidencePointer(pointer())!;
    assert.equal('verified' in described, false, 'the DTO carries no verification');
    assert.doesNotMatch(spoken(described.uri, described.trust, described.freshness, described.note),
      /verified|passed|accepted|proven/i);
  });

  test('a pointer that cannot support current state says so rather than staying silent', () => {
    const stale = describeEvidencePointer(pointer({
      trust: 'continuity', freshness: 'stale', durable: false, maySupportCurrentState: false,
    }))!;
    assert.equal(stale.supportsCurrentState, false);
    assert.match(stale.note, /\S/, 'a pointer that proves nothing current must state that boundary');
  });

  test('a non-durable pointer is never presented as durable evidence', () => {
    const ephemeral = describeEvidencePointer(pointer({
      uri: 'git://run-1', trust: 'ephemeral', durable: false, maySupportCurrentState: false,
    }))!;
    assert.equal(ephemeral.durable, false);
    assert.equal(ephemeral.supportsCurrentState, false);
  });

  test('a malformed pointer is dropped rather than rendered', () => {
    for (const bad of [null, undefined, {}, { uri: '' }, { uri: 42 }, 'artifact://x']) {
      assert.equal(describeEvidencePointer(bad as never), null,
        `${JSON.stringify(bad)} is not a projectable pointer`);
    }
  });

  test('an overlong pointer uri is bounded rather than flooding the surface', () => {
    const long = describeEvidencePointer(pointer({ uri: `artifact://${'x'.repeat(4000)}` }))!;
    assert.ok(long.uri.length < 400, `a uri must stay compact, got ${long.uri.length}`);
  });

  test('the evidence list per entry is bounded to the contract cap', () => {
    const many = Array.from({ length: LIFECYCLE_EVIDENCE_MAX + 5 }, (_, i) =>
      pointer({ uri: `artifact://run-1/item-${i}.json` }));
    const detail = describeLifecycleWorkDetail(entry({ evidence: many }), NOW);
    assert.equal(detail.evidence.length, LIFECYCLE_EVIDENCE_MAX,
      'the panel renders at most the contract bound');
    assert.equal(detail.evidenceTruncated, true, 'a capped evidence list must admit it was capped');
  });

  test('an entry with no evidence claims none rather than implying it exists', () => {
    const detail = describeLifecycleWorkDetail(entry({}), NOW);
    assert.deepEqual(detail.evidence, []);
    assert.equal(detail.evidenceTruncated, false);
  });

  test('a non-array evidence field yields no rows rather than throwing', () => {
    const detail = describeLifecycleWorkDetail(entry({ evidence: 'lots' as never }), NOW);
    assert.deepEqual(detail.evidence, []);
  });
});

// --- The retained window is the newest, and it reads oldest to newest -----

describe('the work log keeps the newest window and reads oldest to newest', () => {
  test('a list longer than the bound keeps the NEWEST entries, not the oldest', () => {
    // The route is `ORDER BY id DESC LIMIT n`, so entries arrive newest-first.
    // Bounding must happen BEFORE reversing, or the window silently retains
    // ancient history and drops everything that just happened.
    const arriving = Array.from({ length: LIFECYCLE_WORK_MAX_ENTRIES + 10 }, (_, i) =>
      entry({ id: `e-${i}` }));
    const ordered = orderLifecycleWorkForLog(arriving);
    assert.equal(ordered.length, LIFECYCLE_WORK_MAX_ENTRIES);
    assert.equal(ordered.at(-1)!.id, 'e-0', 'the newest entry must end the log');
    assert.equal(ordered[0].id, `e-${LIFECYCLE_WORK_MAX_ENTRIES - 1}`,
      'the retained window is the newest one');
  });

  test('the retained window is reversed so a log appends at the end', () => {
    const ordered = orderLifecycleWorkForLog([
      entry({ id: 'newest' }), entry({ id: 'middle' }), entry({ id: 'oldest' }),
    ]);
    assert.deepEqual(ordered.map((e) => e.id), ['oldest', 'middle', 'newest']);
  });

  test('a short list is ordered without being padded or truncated', () => {
    assert.equal(orderLifecycleWorkForLog([entry({ id: 'only' })]).length, 1);
    assert.deepEqual(orderLifecycleWorkForLog([]), []);
  });

  test('ordering does not mutate the caller’s array', () => {
    const source = [entry({ id: 'a' }), entry({ id: 'b' })];
    orderLifecycleWorkForLog(source);
    assert.deepEqual(source.map((e) => e.id), ['a', 'b'], 'the caller’s array is untouched');
  });
});

// --- One log line per entry, from carried fields only ---------------------

describe('a log line states what happened and when, and invents neither', () => {
  test('the line is the bounded label and the detail carries status and time', () => {
    const step = describeLifecycleWorkStep(entry({ label: 'tool:Read', status: 'running' }), NOW);
    assert.equal(step.line, 'tool:Read');
    assert.match(step.detail, /Working/, 'a carried status is spoken in human copy');
    assert.match(step.detail, /1m ago|just now/, 'a readable time is spoken as elapsed');
  });

  test('an unreadable or absent time yields no invented time', () => {
    for (const time of ['not-a-date', null]) {
      const step = describeLifecycleWorkStep(entry({ status: 'running', time }), NOW);
      assert.doesNotMatch(step.detail, /ago|just now|NaN|Invalid/,
        'an unreadable timestamp must produce no time phrase at all');
    }
  });

  test('an entry with no status carries no invented status copy', () => {
    const step = describeLifecycleWorkStep(entry({ status: undefined, outcome: undefined }), NOW);
    assert.doesNotMatch(step.detail, /working|waiting|finished|stopped|attention/i,
      'an absent status must not be guessed');
  });

  test('no raw backend token reaches a log line', () => {
    const step = describeLifecycleWorkStep(entry({ status: 'in_progress_weird' }), NOW);
    assert.doesNotMatch(spoken(step.line, step.detail), /in_progress_weird/,
      'never echo an unrecognised token');
  });

  test('an overlong label is bounded instead of flooding the log', () => {
    const step = describeLifecycleWorkStep(entry({ label: 'y'.repeat(4000) }), NOW);
    assert.ok(step.line.length < 400, `a log line must stay bounded, got ${step.line.length}`);
    assert.match(step.line, /…$/, 'a clipped line must admit it was clipped');
  });
});

// --- Nothing raw, nothing the host cannot do ------------------------------

describe('the surface stays bounded, read-only and honest about the host', () => {
  test('no raw payload field is projected onto the canvas', () => {
    const source = workCanvas();
    for (const raw of [
      'payload', 'stdout', 'stderr', 'transcript', 'prompt', 'command',
      'textContent', 'outerHtml', 'dangerouslySetInnerHTML',
    ]) {
      assert.equal(source.includes(raw), false, `${raw} must never be projected onto the canvas`);
    }
  });

  test('the composer stays disabled and states the boundary it cannot cross', () => {
    const source = workCanvas();
    assert.match(source, /disabled/, 'the host seam is not wired, so the control is disabled');
    assert.match(source, /composer\.hint/, 'the copy comes from the tested model, not a literal');
    assert.match(source, /aria-describedby="work-composer-hint"/,
      'the reason must be reachable by a screen reader');
  });

  test('the composer carries the approved mockup structure and copy', () => {
    // docs/design/mockups/nous-product-workspace.html renders the composer as
    // `<form class="composer" aria-label="Work composer">` wrapping an inner
    // element, a screen-reader label reading "Continue this work", and a send
    // affordance. The canvas had a bare div, the copy "Say something", and no
    // send affordance at all — a different surface, not a styling difference.
    //
    // The send affordance used to be a decorative `composer-send` span next to
    // a disabled field. It is now a real submit control with an accessible
    // name, which is what the PM asked for: one action, reached by this
    // control or by Enter.
    const source = workCanvas();
    assert.match(source, /aria-label="Work composer"/, 'the composer names itself as the mockup does');
    assert.match(source, /<form/, 'the mockup composer is a form, not a bare div');
    assert.match(source, /Continue this work/, 'the mockup label copy');
    assert.equal(source.includes('Say something'), false, 'the invented copy is gone');
    assert.match(source, /type="submit"/, 'the mockup shows a send affordance');
    assert.match(source, /composer\.sendLabel/, 'and the send affordance carries an accessible name');
  });

  test('the composer states its reason once, not stacked under itself', () => {
    // Measured live from the packaged desktop: "Nous is not connected to a host
    // right now." appeared inside the field AND again as a line beneath it —
    // the same sentence twice, one under the other. The approved mockup's
    // composer carries the boundary on the field alone
    // (`<input id="work-composer" disabled placeholder="…">`) with no line
    // below; the visible-reason pattern there belongs to its capture actions,
    // which have no placeholder of their own to say it.
    //
    // The reason still has to be announced, so it stays in the DOM as the
    // screen-reader description the field points at — reachable, not repeated.
    const source = workCanvas();
    const hint = /id="work-composer-hint"[^>]*className="([^"]*)"/.exec(source);
    assert.ok(hint, 'the described-by target must still exist for assistive tech');
    assert.match(hint[1], /\bsr-only\b/,
      'the reason is announced, not painted a second time under the field');
    assert.equal((source.match(/composer\.hint/g) ?? []).length, 2,
      'the copy reaches the placeholder and the description, and nowhere else');
  });

  test('no host slab sits above the canvas', () => {
    // The pane was mounted as its own bordered strip between the stage header
    // and the work, so CLI banners, startup chatter, and control buttons took
    // the top of the surface before any work was visible. The canvas shows the
    // work; the host boundary belongs with the composer at the bottom.
    const source = workCanvas();
    const paneAt = source.indexOf('<HostSessionPane');
    assert.notEqual(paneAt, -1, 'the host boundary is still reachable');
    const composerAt = source.indexOf('aria-label="Work composer"');
    assert.notEqual(composerAt, -1);
    assert.ok(paneAt > composerAt,
      'the host boundary renders with the composer, not above the work');
    assert.equal(source.includes('flex-none border-b border-border px-8 py-3'), false,
      'the bordered slab above the canvas is gone');
  });

  test('the harness getting itself run is not the work the canvas shows', () => {
    // Measured live from the packaged desktop: the canvas was an unbroken wall
    // of "tool:Write Complete · 156ms · 27m ago" and "host:file:changed", one
    // row per tool call. That is the harness operating itself — the same class
    // of noise as the CLI's startup banner, and the operator asked for the
    // finished work, not the machinery that produced it.
    for (const label of [
      'tool:Write', 'tool:Read', 'tool:PowerShell', 'tool:Bash', 'tool:Edit',
      'host:file:changed', 'host:prompt:submitted',
    ]) {
      assert.equal(isHostChatter(entry({ label })), true, `${label} is machinery`);
    }
  });

  test('real work is never filtered away as chatter', () => {
    // The filter must not become a way to hide what actually happened: a
    // silent canvas that dropped genuine work would be a worse failure than
    // the noise it was added to remove.
    for (const label of [
      'Audit the auth flow', 'lifecycle:task:updated', 'plan accepted',
      'token-handling', 'toolkit migration', 'hosting review',
    ]) {
      assert.equal(isHostChatter(entry({ label })), false, `${label} is real work`);
    }
  });

  test('the canvas log applies the filter rather than rendering every event', () => {
    const source = workCanvas();
    assert.match(source, /isHostChatter/,
      'the canvas must drop harness chatter before it reaches the log');
  });

  test('the stage header carries the approved identity row', () => {
    // The approved mockup's `<header class="stage-head">` opens with an
    // identity group: a project crumb, the work's own title, and a monospace
    // detail line. The canvas rendered a bare mode word ("Work"/"Browser"),
    // which names the surface rather than the work — the operator could not
    // tell which project or which piece of work they were looking at.
    const source = workCanvas();
    assert.match(source, /aria-label="Work identity"/, 'the identity group names itself');
    assert.match(source, /id="stage-crumb"/, 'the project crumb the mockup shows');
    assert.match(source, /id="stage-identity"/, 'the work title in the header');
    assert.match(source, /id="stage-detail"/, 'the monospace detail line');
  });

  test('the stage header offers the mockup icon actions, not a lone toggle', () => {
    // The mockup's `.stage-actions` holds three icon buttons: Browser, Details
    // and Focus. Each is an icon carrying its accessible name — the header must
    // not regress to text buttons, which the mockup contains none of.
    const source = workCanvas();
    const headerAt = source.indexOf('aria-label="Stage actions"');
    assert.notEqual(headerAt, -1, 'the action group names itself as the mockup does');
    const actions = source.slice(headerAt, headerAt + 4000);
    assert.match(actions, /aria-label="Browser"/, 'Browser is offered');
    // Details and Focus name the action they will perform, which is why each
    // carries two names rather than one fixed label. The mockup does the same:
    // its own toggles swap between "Open Details"/"Close Details" and
    // "Focus canvas"/"Exit focus".
    assert.match(actions, /'Close Details' : 'Open Details'/, 'Details names its next action');
    assert.match(actions, /'Exit focus' : 'Focus canvas'/, 'Focus names its next action');
    assert.doesNotMatch(actions, />Details</, 'Details must not render as button text');
  });

  test('a stage action is wired to shell state rather than explaining itself', () => {
    // This previously required a standing `#stage-action-reason` paragraph,
    // because Details and Focus were disabled and had to say why. The PM
    // rejected that surface: routine explanatory prose does not belong on the
    // main canvas. The honest fix was to WIRE the controls, so the rule now is
    // that each one carries a real handler and the paragraph is gone.
    const source = workCanvas();
    assert.equal(source.includes('id="stage-action-reason"'), false,
      'the standing reason paragraph is removed, not relocated');
    assert.match(source, /onClick=\{onToggleDetails\}/, 'Details is bound to shell state');
    assert.match(source, /onClick=\{onToggleFocus\}/, 'Focus is bound to shell state');
    // A control still refuses honestly when the shell offers it nothing.
    assert.match(source, /disabled=\{!onToggleDetails \|\| !details\?\.available\}/,
      'Details refuses when the shell hands the canvas no way to open it');
  });

  test('no host control is offered that the backend would refuse', () => {
    const source = workCanvas();
    for (const invented of [
      '/api/browser-tasks', '/api/runs', '/api/agents', '/api/orchestration',
      '/api/executor-pool/run', '/api/browser/screenshot', '/api/browser/evidence',
    ]) {
      assert.equal(source.includes(invented), false,
        `${invented} is unavailable or not lifecycle authority; the canvas must not call it`);
    }
  });

  test('the disabled copy promises no future unlock', () => {
    const source = workCanvas().toLowerCase();
    for (const promise of ['will unlock', 'unlocks', 'once connected', 'coming soon', 'not yet available', 'for now']) {
      assert.equal(source.includes(promise), false,
        `"${promise}" promises a future the contract does not guarantee`);
    }
  });
});
