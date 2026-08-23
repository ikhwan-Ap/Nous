/**
 * Work-canvas contract (v14 orchestration workspace).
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
  SESSION_GROUP_MAX,
  describeActivityStep,
  describeComposer,
  describeSessionProgress,
  describeTaskStatus,
  groupSessions,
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
    // v14 decision 10: a green/red binary would misreport the middle state.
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
    assert.doesNotMatch(progress ?? '', /%/, 'v14 decision 7: progress is a sentence');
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

describe('unavailable authority is stated, never rendered as a control', () => {
  test('the composer stays disabled with one concise human hint', () => {
    const composer = describeComposer();
    assert.equal(composer.enabled, false);
    assert.equal(composer.hint, HOST_NOT_CONNECTED);
    assert.match(HOST_NOT_CONNECTED, /not connected/i);
    // Concise and human: no enum, no endpoint, no code.
    assert.ok(HOST_NOT_CONNECTED.length <= 80, 'the hint is a sentence, not a paragraph');
    assert.doesNotMatch(HOST_NOT_CONNECTED, /\/api\/|MUTATION_|403|dispatch/i,
      'the hint must not name endpoints, codes, or internal vocabulary');
  });

  test('no create, cancel, retry or stop-agent affordance is modelled', () => {
    // #374 (run controls) is blocked on the trusted host seam #372 and #375
    // (per-agent traces) does not exist. Neither may be invented in the UI.
    const composer = describeComposer() as Record<string, unknown>;
    for (const forbidden of ['onSubmit', 'submit', 'create', 'cancel', 'stop', 'retry', 'dispatch']) {
      assert.equal(forbidden in composer, false, `the composer must expose no ${forbidden} affordance`);
    }
  });
});
