/**
 * Work-canvas contract (orchestration workspace).
 *
 * The canvas projects ONLY what the live read contracts carry:
 *   GET /api/browser-tasks                    → the session list
 *   GET /api/browser-tasks/:id/activity       → the step timeline
 *   GET /api/browser-tasks/:id/evidence       → the evidence tab
 *
 * Two rules bind everything here:
 *   1. No backend vocabulary reaches the surface. Statuses, event types and
 *      failure codes become human sentences; a value the contract did not
 *      carry is dropped rather than guessed.
 *   2. Nothing implies an action the backend refuses. Creating, continuing,
 *      cancelling and per-agent tracing are all unavailable, so the canvas
 *      states the boundary instead of rendering a control for it.
 */

import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import {
  ACTIVITY_MAX_STEPS,
  HOST_NOT_CONNECTED,
  LOG_PIN_THRESHOLD_PX,
  SESSION_GROUP_MAX,
  describeLogAnchor,
  isNearBottom,
  describeActivityStep,
  describeComposer,
  describeSessionProgress,
  describeTaskStatus,
  groupSessions,
  orderActivityForLog,
  selectWorkActivity,
  type LifecycleWorkEntry,
  type SessionTask,
} from './work-canvas';

const NOW = new Date('2026-08-23T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

function task(over: Partial<SessionTask> = {}): SessionTask {
  return {
    id: 't-1',
    instruction: 'Audit the auth flow',
    status: 'in_progress',
    priority: 'normal',
    currentStep: null,
    stepIndex: null,
    stepTotal: null,
    assignedAgentName: null,
    updatedAt: ago(60_000),
    ...over,
  };
}

/** Every string the operator can read, from one projection. */
function spokenText(...values: (string | null | undefined)[]): string {
  return values.filter((v): v is string => typeof v === 'string').join(' | ');
}

describe('status reads as a sentence, never as a backend enum', () => {
  test('each live status maps to human copy with a distinct tone', () => {
    const cases: [SessionTask['status'], string][] = [
      ['pending', 'Waiting to start'],
      ['in_progress', 'Working'],
      ['blocked', 'Waiting for you'],
      ['problem', 'Needs attention'],
      ['done', 'Done'],
      ['cancelled', 'Stopped'],
    ];
    for (const [status, line] of cases) {
      const described = describeTaskStatus(task({ status }));
      assert.equal(described.line, line, `${status} must read as "${line}"`);
    }
  });

  test('no raw status token survives into the spoken copy', () => {
    // RED: rendering `task.status` directly leaked `in_progress` to the screen.
    for (const status of ['pending', 'in_progress', 'blocked', 'problem', 'done', 'cancelled'] as const) {
      const described = describeTaskStatus(task({ status }));
      assert.doesNotMatch(spokenText(described.line), /_|in_progress|cancelled\b(?!.)/,
        `${status} must not surface an underscored backend token`);
    }
  });

  test('degraded and waiting states stay distinguishable from plain failure', () => {
    // A green/red binary would misreport the middle state.
    const tones = new Set(
      (['pending', 'in_progress', 'blocked', 'problem', 'done', 'cancelled'] as const)
        .map((status) => describeTaskStatus(task({ status })).tone),
    );
    assert.ok(tones.has('waiting'), 'a waiting state needs its own tone');
    assert.ok(tones.has('attention'), 'a problem state needs its own tone');
    assert.ok(tones.has('active') && tones.has('done'), 'running and finished stay distinct');
  });

  test('an unrecognised status fails closed to neutral copy rather than echoing it', () => {
    const described = describeTaskStatus(task({ status: 'quantum_flux' as SessionTask['status'] }));
    assert.doesNotMatch(described.line, /quantum_flux/, 'never echo an unknown backend token');
    assert.match(described.line, /\S/);
    assert.equal(described.tone, 'neutral');
  });

  test('the running step is spoken when the contract carried one', () => {
    const described = describeTaskStatus(task({ status: 'in_progress', currentStep: 'Reading auth/session.ts' }));
    assert.match(described.line, /Reading auth\/session\.ts/, 'a real step replaces the generic sentence');
  });
});

describe('progress is a sentence, never a percentage', () => {
  test('a complete step count reads as a phrase', () => {
    const progress = describeSessionProgress(task({ stepIndex: 2, stepTotal: 5 }));
    assert.equal(progress, 'Step 2 of 5');
  });

  test('step zero of five is real progress, not an absent count', () => {
    assert.equal(describeSessionProgress(task({ stepIndex: 0, stepTotal: 5 })), 'Step 0 of 5');
  });

  test('half a count is no count at all', () => {
    // RED: "2 of —" reads as a known total the service never sent.
    assert.equal(describeSessionProgress(task({ stepIndex: 2, stepTotal: null })), null);
    assert.equal(describeSessionProgress(task({ stepIndex: null, stepTotal: 5 })), null);
  });

  test('a non-finite count is the absence of a measurement wearing a number type', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.equal(describeSessionProgress(task({ stepIndex: bad, stepTotal: 5 })), null);
      assert.equal(describeSessionProgress(task({ stepIndex: 1, stepTotal: bad })), null);
    }
  });

  test('progress never renders as a percentage', () => {
    const progress = describeSessionProgress(task({ stepIndex: 1, stepTotal: 4 }));
    assert.doesNotMatch(progress ?? '', /%/, 'progress is a sentence, not a percentage');
  });
});

describe('the session list projects real work only', () => {
  test('open work groups under Now and finished work under Earlier', () => {
    const groups = groupSessions(
      [
        task({ id: 'a', status: 'in_progress' }),
        task({ id: 'b', status: 'pending' }),
        task({ id: 'c', status: 'done', updatedAt: ago(3_600_000) }),
      ],
      NOW,
    );
    assert.deepEqual(groups.now.map((t) => t.id), ['a', 'b']);
    assert.deepEqual(groups.earlier.map((t) => t.id), ['c']);
    assert.equal(groups.now.length + groups.earlier.length, 3);
  });

  test('blocked and problem work stays in Now because it still needs a person', () => {
    const groups = groupSessions([task({ id: 'x', status: 'blocked' }), task({ id: 'y', status: 'problem' })], NOW);
    assert.deepEqual(groups.now.map((t) => t.id), ['x', 'y']);
    assert.deepEqual(groups.earlier, []);
  });

  test('finished work older than a day drops out instead of growing without bound', () => {
    const groups = groupSessions(
      [task({ id: 'stale', status: 'done', updatedAt: ago(48 * 3_600_000) })],
      NOW,
    );
    assert.deepEqual(groups.earlier, [], 'yesterday is not "earlier today"');
    assert.deepEqual(groups.now, []);
  });

  test('open work never ages out, however long it has been waiting', () => {
    // RED: an age filter applied to every task hid a week-old blocked task,
    // which is exactly the work most in need of a person.
    const groups = groupSessions(
      [task({ id: 'old', status: 'blocked', updatedAt: ago(30 * 24 * 3_600_000) })],
      NOW,
    );
    assert.deepEqual(groups.now.map((t) => t.id), ['old']);
  });

  test('each group is bounded so the panel cannot become a scroll dump', () => {
    const many = Array.from({ length: SESSION_GROUP_MAX + 12 }, (_, i) =>
      task({ id: `t-${i}`, status: 'pending' }));
    const groups = groupSessions(many, NOW);
    assert.equal(groups.now.length, SESSION_GROUP_MAX);
    assert.equal(groups.truncated, true, 'the panel must admit it capped the list');
  });

  test('newest work sorts first within a group', () => {
    const groups = groupSessions(
      [
        task({ id: 'older', status: 'pending', updatedAt: ago(600_000) }),
        task({ id: 'newer', status: 'pending', updatedAt: ago(1_000) }),
      ],
      NOW,
    );
    assert.deepEqual(groups.now.map((t) => t.id), ['newer', 'older']);
  });

  test('an unparseable timestamp is ordered last rather than crashing the panel', () => {
    const groups = groupSessions(
      [task({ id: 'bad', status: 'pending', updatedAt: 'not-a-date' }), task({ id: 'good', status: 'pending' })],
      NOW,
    );
    assert.deepEqual(groups.now.map((t) => t.id), ['good', 'bad']);
  });

  test('an empty queue is an empty projection, never a fabricated session', () => {
    const groups = groupSessions([], NOW);
    assert.deepEqual(groups.now, []);
    assert.deepEqual(groups.earlier, []);
    assert.equal(groups.truncated, false);
  });
});

describe('the timeline speaks twice: a sentence and small machine detail', () => {
  const event = (over: Record<string, unknown> = {}) => ({
    id: 'e-1',
    eventType: 'agent:activity',
    source: 'worker',
    payload: {},
    createdAt: ago(30_000),
    ...over,
  });

  test('each known event type becomes a human sentence', () => {
    const cases: [string, RegExp][] = [
      ['browser:task:created', /created/i],
      ['browser:selection:created', /captured/i],
      ['agent:task:claimed', /picked up/i],
      ['executor:queued', /queued/i],
      ['executor:started', /started/i],
      ['executor:complete', /finished/i],
      ['executor:failed', /did not finish/i],
    ];
    for (const [eventType, matcher] of cases) {
      const step = describeActivityStep(event({ eventType }), NOW);
      assert.match(step.line, matcher, `${eventType} must read as a sentence`);
      assert.doesNotMatch(step.line, /:|_/, `${eventType} must not leak its raw token`);
    }
  });

  test('an unknown event type is reported generically, never echoed raw', () => {
    // RED: falling back to `event.eventType` printed `lifecycle:future:event`
    // straight onto the canvas.
    const step = describeActivityStep(event({ eventType: 'lifecycle:future:event' }), NOW);
    assert.doesNotMatch(step.line, /lifecycle|future/, 'an unknown token must not reach the screen');
    assert.match(step.line, /\S/);
  });

  test('a real payload message is preferred over the generic sentence', () => {
    const step = describeActivityStep(event({ payload: { message: 'Checked the refresh endpoint' } }), NOW);
    assert.equal(step.line, 'Checked the refresh endpoint');
  });

  test('a non-string payload message is dropped rather than stringified', () => {
    // The payload is remote: a field typed as a string may arrive as an object.
    for (const bad of [{ nested: true }, 42, null, '   ']) {
      const step = describeActivityStep(event({ payload: { message: bad } }), NOW);
      assert.doesNotMatch(step.line, /object Object|^42$/, 'never render a raw non-string payload');
      assert.match(step.line, /\S/);
    }
  });

  test('an overlong message is bounded instead of flooding the canvas', () => {
    const step = describeActivityStep(event({ payload: { message: 'x'.repeat(4000) } }), NOW);
    assert.ok(step.line.length <= 200, `timeline line must stay bounded, got ${step.line.length}`);
  });

  test('the machine detail carries the tool and elapsed time when both are real', () => {
    const step = describeActivityStep(
      event({ payload: { toolName: 'browser.read' }, createdAt: ago(90_000) }),
      NOW,
    );
    assert.match(step.detail, /browser\.read/, 'a real tool name is legitimate machine detail');
    assert.match(step.detail, /1m ago/);
  });

  test('detail degrades to the timestamp alone when no tool was recorded', () => {
    const step = describeActivityStep(event({ createdAt: ago(5_000) }), NOW);
    assert.equal(step.detail, 'just now');
  });

  test('an unusable timestamp yields no invented time', () => {
    const step = describeActivityStep(event({ createdAt: 'not-a-date' }), NOW);
    assert.doesNotMatch(step.detail, /NaN|Invalid/, 'never render a broken date');
  });

  test('the timeline is capped so one task cannot render five hundred rows', () => {
    assert.ok(ACTIVITY_MAX_STEPS > 0 && ACTIVITY_MAX_STEPS <= 100,
      'the backend caps activity at 500; the canvas must cap far lower');
  });
});

describe('a tool call reads as an icon, an action, a safe target and a state', () => {
  const toolEvent = (payload: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
    id: 'e-tool',
    eventType: 'agent:activity',
    source: 'agent',
    payload: { type: 'tool_call', message: 'Read the session module', ...payload },
    createdAt: ago(30_000),
    ...over,
  });

  test('a recorded tool call is projected as a tool row, not a bare sentence', () => {
    // RED: the canvas rendered every event identically, so a tool call was
    // indistinguishable from a status line and its target was invisible.
    const step = describeActivityStep(toolEvent({ toolName: 'read', toolInputSummary: 'auth/session.ts' }), NOW);
    assert.ok(step.tool, 'a tool_call event must carry a tool row');
    assert.equal(step.tool?.name, 'read');
    assert.equal(step.tool?.target, 'auth/session.ts');
  });

  test('every tool row names an icon the surface can actually draw', () => {
    for (const [name, icon] of [
      ['read', 'read'],
      ['grep', 'search'],
      ['glob', 'list'],
      ['write', 'write'],
      ['edit', 'write'],
      ['bash', 'run'],
    ] as const) {
      const step = describeActivityStep(toolEvent({ toolName: name }), NOW);
      assert.equal(step.tool?.icon, icon, `${name} must map to the ${icon} glyph`);
    }
  });

  test('an unrecognised tool still draws, with the neutral glyph', () => {
    const step = describeActivityStep(toolEvent({ toolName: 'some.future.tool' }), NOW);
    assert.equal(step.tool?.icon, 'tool', 'an unknown tool falls back rather than vanishing');
  });

  test('a non-tool event carries no tool row', () => {
    const step = describeActivityStep(toolEvent({ toolName: 'read' }, { payload: { type: 'status', message: 'Working' } }), NOW);
    assert.equal(step.tool, null, 'only a tool call renders a tool row');
  });

  test('the target is bounded and never a raw stdout or source body', () => {
    // The payload summaries are remote and may carry an entire file.
    const step = describeActivityStep(
      toolEvent({ toolName: 'bash', toolInputSummary: 'x'.repeat(900) }),
      NOW,
    );
    assert.ok((step.tool?.target?.length ?? 0) <= 80, 'a target is a label, not a payload dump');
  });

  test('a non-string target is dropped rather than stringified', () => {
    const step = describeActivityStep(toolEvent({ toolName: 'read', toolInputSummary: { path: 'a.ts' } }), NOW);
    assert.equal(step.tool?.target, null, 'never render [object Object] as a target');
  });

  test('the tool name is not repeated in the detail line beside its own row', () => {
    // RED: rendering showed "read · 8m ago" immediately above a tool row that
    // also said "read", so the same word appeared twice per step.
    const step = describeActivityStep(toolEvent({ toolName: 'read', toolInputSummary: 'auth/session.ts' }), NOW);
    assert.equal(step.tool?.name, 'read', 'the row still owns the tool name');
    assert.doesNotMatch(step.detail, /read/, 'the detail line must not echo the tool row');
    assert.match(step.detail, /ago|just now/, 'the detail keeps the elapsed time');
  });

  test('a non-tool event still carries its tool name as machine detail', () => {
    // Only a tool_call renders a row, so a status event with a recorded tool
    // would otherwise lose that detail entirely.
    const step = describeActivityStep(
      toolEvent({}, { payload: { type: 'status', message: 'Working', toolName: 'browser.read' } }),
      NOW,
    );
    assert.equal(step.tool, null);
    assert.match(step.detail, /browser\.read/, 'with no row to carry it, the detail keeps the tool');
  });

  test('tool output is never projected as a target', () => {
    // Output summaries are transcript-shaped: they belong to no visible field.
    const step = describeActivityStep(
      toolEvent({ toolName: 'read', toolOutputSummary: 'export const secret = 1' }),
      NOW,
    );
    assert.equal(step.tool?.target, null);
    assert.doesNotMatch(JSON.stringify(step), /export const secret/,
      'no projected field may carry tool output');
  });
});

describe('the retained window is the newest, and it reads oldest to newest', () => {
  // The activity route is ORDER BY created_at DESC, id DESC with a LIMIT, so
  // the server hands back newest-first.
  const descending = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      id: `e-${i}`,
      eventType: 'agent:activity',
      source: 'agent',
      payload: { message: `step ${i}` },
      createdAt: ago(i * 60_000),
    }));

  test('a payload longer than the bound keeps the NEWEST steps, not the oldest', () => {
    // RED: reversing before bounding would have retained the oldest 40 of 50
    // and silently dropped everything that just happened.
    const ordered = orderActivityForLog(descending(50));
    assert.equal(ordered.length, ACTIVITY_MAX_STEPS);
    assert.equal(ordered.at(-1)?.id, 'e-0', 'the newest event must survive');
    assert.equal(ordered[0]?.id, `e-${ACTIVITY_MAX_STEPS - 1}`, 'the window ends at the bound');
    assert.equal(ordered.some((e) => e.id === 'e-49'), false, 'the oldest beyond the bound is dropped');
  });

  test('the retained window is reversed so a log appends at the end', () => {
    // RED: rendering the DESC payload as-is put the newest step at the TOP of
    // an aria-live log, so every update announced above what was already read.
    const ordered = orderActivityForLog(descending(3));
    assert.deepEqual(ordered.map((e) => e.id), ['e-2', 'e-1', 'e-0']);
    const times = ordered.map((e) => Date.parse(e.createdAt));
    assert.deepEqual([...times].sort((a, b) => a - b), times, 'oldest first, newest last');
  });

  test('a short payload is ordered without being padded or truncated', () => {
    assert.equal(orderActivityForLog(descending(3)).length, 3);
    assert.deepEqual(orderActivityForLog([]), []);
  });

  test('ordering does not mutate the caller’s array', () => {
    const input = descending(4);
    const before = input.map((e) => e.id);
    orderActivityForLog(input);
    assert.deepEqual(input.map((e) => e.id), before, 'the query cache must not be reordered in place');
  });
});

describe('the log opens at the latest activity and follows only when asked', () => {
  const metrics = (over: Partial<{ scrollTop: number; clientHeight: number; scrollHeight: number }> = {}) => ({
    scrollTop: 900,
    clientHeight: 400,
    scrollHeight: 1300,
    ...over,
  });

  test('a log scrolled to the end is near the bottom', () => {
    assert.equal(isNearBottom(metrics()), true);
  });

  test('a few pixels of drift still counts as reading the newest', () => {
    // Sub-pixel layout and rounding leave a small gap that is not intent.
    assert.equal(isNearBottom(metrics({ scrollTop: 900 - LOG_PIN_THRESHOLD_PX })), true);
  });

  test('deliberate upward reading is not near the bottom', () => {
    assert.equal(isNearBottom(metrics({ scrollTop: 200 })), false);
  });

  test('content shorter than the viewport is always near the bottom', () => {
    // Nothing to scroll: the newest event is already on screen.
    assert.equal(isNearBottom(metrics({ scrollTop: 0, scrollHeight: 120, clientHeight: 400 })), true);
  });

  test('unreadable metrics fail toward showing the newest activity', () => {
    for (const broken of [Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.equal(isNearBottom(metrics({ scrollTop: broken })), true,
        'when the position cannot be read, do not silently hide live activity');
    }
  });

  test('switching task jumps to that task’s latest event', () => {
    // RED: the log opened at the OLDEST event, so an operator selecting work
    // landed on ancient history and had to scroll to find what is happening.
    assert.equal(
      describeLogAnchor({ taskChanged: true, pinned: false, appended: false }),
      'jump-to-latest',
      'a new task always opens at its latest event, whatever the previous pin was',
    );
  });

  test('a task change wins even when the previous log was scrolled up', () => {
    assert.equal(
      describeLogAnchor({ taskChanged: true, pinned: false, appended: true }),
      'jump-to-latest',
    );
  });

  test('new activity follows the end while the operator is reading the end', () => {
    assert.equal(
      describeLogAnchor({ taskChanged: false, pinned: true, appended: true }),
      'follow-latest',
    );
  });

  test('new activity never yanks an operator who scrolled up', () => {
    // RED: appending while the operator read older steps would jump the
    // viewport to the bottom mid-sentence.
    assert.equal(
      describeLogAnchor({ taskChanged: false, pinned: false, appended: true }),
      'hold-position',
    );
  });

  test('a refetch that appends nothing never moves the viewport', () => {
    for (const pinned of [true, false]) {
      assert.equal(
        describeLogAnchor({ taskChanged: false, pinned, appended: false }),
        'hold-position',
        'polling must not re-scroll a stationary log',
      );
    }
  });
});

describe('no synthetic duration is invented for a tool call', () => {
  const toolCall = (payload: Record<string, unknown>) =>
    describeActivityStep(
      {
        id: 'e-d',
        eventType: 'agent:activity',
        source: 'agent',
        payload: { type: 'tool_call', message: 'Read a file', toolName: 'read', ...payload },
        createdAt: ago(30_000),
      },
      NOW,
    );

  test('the projected row models no duration at all', () => {
    // RED: the row carried a `state` field fed by `payload.durationMs`, a field
    // ActivityEventInput does not declare and appendActivityEvent never writes.
    // A field the producer cannot emit must not shape the contract.
    const row = toolCall({}).tool as unknown as Record<string, unknown>;
    assert.ok(row, 'a tool call still projects a row');
    for (const invented of ['state', 'duration', 'durationMs', 'elapsed', 'took']) {
      assert.equal(invented in row, false, `the row must model no ${invented}`);
    }
  });

  test('a durationMs a caller invents is ignored rather than displayed', () => {
    const row = toolCall({ durationMs: 1_140 });
    assert.doesNotMatch(JSON.stringify(row), /1140|1\.1s/, 'an undeclared field must not reach the surface');
  });

  test('the row still carries only what the DTO declares', () => {
    const row = toolCall({ toolInputSummary: 'auth/session.ts' }).tool!;
    assert.deepEqual(Object.keys(row).sort(), ['icon', 'name', 'target']);
  });
});

describe('the icon table cannot be reached through the prototype chain', () => {
  const iconFor = (toolName: string) =>
    describeActivityStep(
      {
        id: 'e-p',
        eventType: 'agent:activity',
        source: 'agent',
        payload: { type: 'tool_call', message: 'x', toolName },
        createdAt: ago(1_000),
      },
      NOW,
    ).tool?.icon;

  test('a prototype key resolves to the neutral glyph, never an inherited value', () => {
    // RED: `TOOL_ICONS[key] ?? 'tool'` answered for 'constructor', 'toString'
    // and '__proto__' with inherited members, so a remote toolName could put a
    // function — or Object.prototype — where an icon key belongs.
    for (const hostile of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
      assert.equal(iconFor(hostile), 'tool', `${hostile} must fall back to the neutral glyph`);
    }
  });

  test('a real tool still resolves through the table', () => {
    assert.equal(iconFor('grep'), 'search');
  });
});

describe('unavailable authority is stated, never rendered as a control', () => {
  test('the composer accepts a draft but refuses to deliver it, in one concise human sentence', () => {
    // This used to assert `enabled: false` — a field the operator could not
    // even type in. The PM rejected that: drafting belongs to the operator and
    // the host boundary belongs to the send action. The refusal vocabulary is
    // unchanged; only where it is stated has moved.
    const composer = describeComposer({ draft: 'a bounded draft' });
    assert.equal(composer.editable, true, 'the operator may always write');
    assert.equal(composer.canSend, false, 'with no host seam, nothing can carry it');
    assert.equal(composer.refusal, HOST_NOT_CONNECTED, 'exactly one reason, never a stack');
    assert.equal(composer.hint, HOST_NOT_CONNECTED);
    assert.match(HOST_NOT_CONNECTED, /not connected/i);
    // Concise and human: no enum, no endpoint, no code.
    assert.ok(HOST_NOT_CONNECTED.length <= 80, 'the hint is a sentence, not a paragraph');
    assert.doesNotMatch(HOST_NOT_CONNECTED, /\/api\/|MUTATION_|403|dispatch/i,
      'the hint must not name endpoints, codes, or internal vocabulary');
  });

  test('no create, cancel, retry or stop-agent affordance is modelled', () => {
    // The composer now carries ONE action — send — and that action refuses
    // when no host seam can take the draft. Run controls are a different
    // thing: creating, cancelling, retrying and stopping a run still require
    // the trusted host seam, and drawing an icon does not make them real.
    // Through `unknown`: the point is to inspect the object's own keys, not to
    // claim the description is an index signature it deliberately is not.
    const composer = describeComposer() as unknown as Record<string, unknown>;
    for (const forbidden of ['onSubmit', 'submit', 'create', 'cancel', 'stop', 'retry', 'dispatch']) {
      assert.equal(forbidden in composer, false, `the composer must expose no ${forbidden} affordance`);
    }
  });
});

describe('one work log shows one work', () => {
  const entry = (over: Partial<LifecycleWorkEntry>): LifecycleWorkEntry => ({
    id: 'ev', time: null, label: 'event',
    runId: null, taskId: null, sessionId: null, ...over,
  });

  test('an entry sharing no explicit identity is not adopted', () => {
    // The bug this replaces: every entry the project read returned was handed
    // to the timeline for every selection, so opening other work re-rendered
    // the same project-wide log under a different title.
    const alpha = entry({ id: 'a1', taskId: 'task-alpha' });
    const beta = entry({ id: 'b1', taskId: 'task-beta' });
    const shown = selectWorkActivity([alpha, beta], alpha);
    assert.deepEqual(shown.map((item) => item.id), ['a1']);
  });

  test('a null identity is not an identity two entries can share', () => {
    // Both of these lack a task. That is an absence, not a thing in common —
    // grouping on it would invent a relationship the projection never carried.
    const orphanA = entry({ id: 'o1' });
    const orphanB = entry({ id: 'o2' });
    assert.deepEqual(
      selectWorkActivity([orphanA, orphanB], orphanA).map((item) => item.id),
      ['o1'],
    );
  });

  test('any explicitly shared binding is enough, and the selection is always present', () => {
    const anchor = entry({ id: 'a1', taskId: 'task-alpha', runId: 'run-1' });
    const sameRun = entry({ id: 'a2', taskId: null, runId: 'run-1' });
    const sameSession = entry({ id: 'a3', sessionId: 's-9' });
    const shown = selectWorkActivity([anchor, sameRun, sameSession], anchor);
    assert.deepEqual(shown.map((item) => item.id), ['a1', 'a2']);
  });

  test('membership is not transitive, so a chain cannot merge two works', () => {
    // A shares a run with B, and B shares a task with C. Including C under A
    // would assert that A and C are the same work, which nothing stated.
    const a = entry({ id: 'a', runId: 'run-1' });
    const bridge = entry({ id: 'b', runId: 'run-1', taskId: 'task-c' });
    const c = entry({ id: 'c', taskId: 'task-c' });
    assert.deepEqual(
      selectWorkActivity([a, bridge, c], a).map((item) => item.id),
      ['a', 'b'],
    );
  });

  test('no selection shows no activity rather than the whole project', () => {
    assert.deepEqual(selectWorkActivity([entry({ id: 'x', taskId: 't' })], null), []);
  });
});
