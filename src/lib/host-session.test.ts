/**
 * Host session contract.
 *
 * These assert the distinctions the Rust host is careful to make, because the
 * UI is the last place they can be lost: a request is not an outcome, a lost
 * chunk is not a clean transcript, and a control that would only ever be
 * refused is not offered.
 */

import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import {
  applyEvent,
  applyOutput,
  describeControls,
  describeSession,
  emptySession,
  HOST_CONTRACT_VERSION,
  MAX_RETAINED_CHUNKS,
  NOT_ADMITTED,
  NO_HOST,
  phaseFromResponse,
  type HostEventEnvelope,
  type HostIdentity,
  type HostSession,
  type HostOutputFrame,
} from './host-session';

const ID: HostIdentity = { projectId: 'nous', sessionId: 's1', executionId: 'e1' };
const EPOCH = '11111111-1111-4111-8111-111111111111';
const INCARNATION = '22222222-2222-4222-8222-222222222222';

function frame(sequence: number, text: string, over: Partial<HostOutputFrame> = {}): HostOutputFrame {
  return { hostEpoch: EPOCH, identity: ID, incarnation: INCARNATION, sequence, text, ...over };
}

function event(name: HostEventEnvelope['event'], over: Partial<HostEventEnvelope> = {}): HostEventEnvelope {
  return {
    contractVersion: HOST_CONTRACT_VERSION,
    hostEpoch: EPOCH,
    identity: ID,
    incarnation: INCARNATION,
    event: name,
    ...over,
  };
}

describe('output', () => {
  test('chunks are kept in order', () => {
    let session = emptySession(ID, EPOCH);
    session = applyOutput(session, frame(0, 'first'));
    session = applyOutput(session, frame(1, 'second'));
    assert.deepEqual(session.chunks, [
      { sequence: 0, text: 'first' },
      { sequence: 1, text: 'second' },
    ]);
  });

  test('a sequence gap is recorded rather than hidden', () => {
    let session = emptySession(ID, EPOCH);
    session = applyOutput(session, frame(0, 'before'));
    session = applyOutput(session, frame(4, 'after'));

    assert.deepEqual(session.chunks, [
      { sequence: 0, text: 'before' },
      { sequence: 1, lost: true },
      { sequence: 4, text: 'after' },
    ], 'joining the surrounding text would render a terminal that never existed');
  });

  test('a frame from a superseded incarnation is ignored', () => {
    let session = emptySession(ID, EPOCH);
    session = applyOutput(session, frame(0, 'mine'));
    const stale = applyOutput(session, frame(1, 'theirs', { incarnation: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }));
    assert.equal(stale, session, 'a late frame from the previous process is not this one');
  });

  test('a frame for another execution is ignored', () => {
    const session = emptySession(ID, EPOCH);
    const other = applyOutput(session, frame(0, 'x', {
      identity: { ...ID, executionId: 'e2' },
    }));
    assert.equal(other, session);
  });

  test('retained output is bounded', () => {
    let session = emptySession(ID, EPOCH);
    for (let i = 0; i < MAX_RETAINED_CHUNKS + 50; i += 1) {
      session = applyOutput(session, frame(i, `line ${i}`));
    }
    assert.equal(session.chunks.length, MAX_RETAINED_CHUNKS);
    assert.deepEqual(session.chunks.at(-1), { sequence: MAX_RETAINED_CHUNKS + 49, text: `line ${MAX_RETAINED_CHUNKS + 49}` });
  });

  test('output alone never promotes a starting session to running', () => {
    let session: HostSession = { ...emptySession(ID, EPOCH), phase: 'launch_requested' };
    session = applyOutput(session, frame(0, 'banner text'));
    assert.equal(session.phase, 'launch_requested',
      'bytes on the terminal are not the CLI reporting it is ready');
  });
});

describe('frame validation and lifetime', () => {
  test('stale epochs, malformed payloads and replayed sequences are ignored', () => {
    const original = applyOutput(emptySession(ID, EPOCH), frame(0, 'first'));
    for (const value of [null, {}, frame(0, 'duplicate'), frame(-1, 'bad'),
      frame(1, 'foreign', { hostEpoch: INCARNATION }), frame(1.5, 'fraction')]) {
      assert.equal(applyOutput(original, value), original);
    }
  });
  test('the first nonzero sequence reveals a lost prefix', () => {
    const session = applyOutput(emptySession(ID, EPOCH), frame(8, 'tail'));
    assert.deepEqual(session.chunks[0], { sequence: 0, lost: true });
  });
  test('retention is bounded in UTF-8 bytes and reports discarded prefix', () => {
    let session = emptySession(ID, EPOCH);
    for (let i = 0; i < 100; i++) session = applyOutput(session, frame(i, 'x'.repeat(16384)));
    const bytes = session.chunks.reduce((sum, chunk) => sum + ('text' in chunk ? Buffer.byteLength(chunk.text) : 0), 0);
    assert.ok(bytes <= 1048576);
    assert.equal('lost' in session.chunks[0], true);
    assert.equal(applyOutput(session, frame(101, 'x'.repeat(16385))), session);
  });
  test('late startup cannot revive a reaped session', () => {
    const ended = applyEvent(emptySession(ID, EPOCH), event('exited', { detail: 'process_exit' }));
    assert.equal(applyEvent(ended, event('startup_ready')), ended);
    assert.equal(applyEvent(ended, event('exited', { hostEpoch: INCARNATION })), ended);
  });
  test('an unconfirmed interrupt remains visible', () => {
    const session = applyEvent({ ...emptySession(ID, EPOCH), phase: 'interrupt_requested' },
      event('interrupt_unconfirmed', { detail: 'deadline_expired' }));
    assert.match(describeSession(session), /not confirmed|unconfirmed/i);
  });
});

describe('events', () => {
  test('an envelope from another contract version is ignored', () => {
    const session = emptySession(ID, EPOCH);
    const out = applyEvent(session, event('exited', { contractVersion: 'nous_local_host/v2' }));
    assert.equal(out, session);
  });

  test('exit is the only thing that marks the process gone', () => {
    let session: HostSession = { ...emptySession(ID, EPOCH), phase: 'running' };
    session = applyEvent(session, event('interrupt_observed'));
    assert.equal(session.exited, false, 'an interrupt stops a turn, not the process');

    session = applyEvent(session, event('exited', { detail: 'process_exit' }));
    assert.equal(session.exited, true);
    assert.equal(session.phase, 'ended');
  });

  test('an unconfirmed interrupt claims nothing', () => {
    let session: HostSession = { ...emptySession(ID, EPOCH), phase: 'interrupt_requested' };
    session = applyEvent(session, event('interrupt_unconfirmed', { detail: 'deadline_expired' }));
    assert.equal(session.exited, false);
    assert.equal(session.failed, false, 'an expired deadline is not a transport failure');
  });

  test('a startup timeout is not an exit and not a transport failure', () => {
    let session: HostSession = { ...emptySession(ID, EPOCH), phase: 'launch_requested' };
    session = applyEvent(session, event('startup_timeout'));
    assert.equal(session.exited, false, 'the process may still be alive');
    assert.equal(session.failed, false, 'missing readiness does not prove the transport broke');
    assert.equal(session.readinessTimedOut, true);
    assert.equal(session.phase, 'launch_requested', 'a timeout is a non-observation, not a phase change');
  });

  test('a resumed session times out without failure and accepts only matching late readiness', () => {
    const pending: HostSession = { ...emptySession(ID, EPOCH, INCARNATION), phase: 'resume_requested' };
    const timedOut = applyEvent(pending, event('startup_timeout', { detail: 'deadline_expired' }));
    assert.equal(timedOut.phase, 'resume_requested');
    assert.equal(timedOut.readinessTimedOut, true);
    assert.equal(timedOut.failed, false);
    assert.equal(timedOut.exited, false);
    const controls = describeControls({ hostPresent: true, admitted: false, session: timedOut });
    assert.equal(controls.input.enabled, false);
    assert.equal(controls.interrupt.enabled, true);
    assert.equal(controls.close.enabled, true);
    assert.equal(applyEvent(timedOut, event('startup_ready', { hostEpoch: INCARNATION })), timedOut);
    assert.equal(applyEvent(timedOut, event('startup_ready', {
      incarnation: '33333333-3333-4333-8333-333333333333',
    })), timedOut);
    const ready = applyEvent(timedOut, event('startup_ready'));
    assert.equal(ready.phase, 'running');
    assert.equal(ready.readinessTimedOut, false);
    assert.equal(ready.failed, false);
    assert.equal(describeControls({ hostPresent: true, admitted: false, session: ready }).input.enabled, true);
  });

  test('a repeated startup timeout is idempotent', () => {
    let session: HostSession = { ...emptySession(ID, EPOCH), phase: 'launch_requested' };
    session = applyEvent(session, event('startup_timeout'));
    const again = applyEvent(session, event('startup_timeout'));
    assert.deepEqual(again, session);
  });

  test('a stale startup timeout after readiness is ignored', () => {
    let session: HostSession = { ...emptySession(ID, EPOCH), phase: 'launch_requested' };
    session = applyEvent(session, event('startup_ready'));
    assert.equal(session.phase, 'running');
    const stale = applyEvent(session, event('startup_timeout'));
    assert.equal(stale, session, 'the host only times out a session that never became ready');
  });

  test('a startup timeout with a foreign detail is ignored', () => {
    const session: HostSession = { ...emptySession(ID, EPOCH), phase: 'launch_requested' };
    assert.equal(applyEvent(session, event('startup_timeout', { detail: 'transport_error' })), session);
    assert.equal(applyEvent(session, event('startup_timeout', { detail: 'process_exit' })), session);
  });

  test('late valid readiness clears only the timeout', () => {
    let session: HostSession = { ...emptySession(ID, EPOCH), phase: 'launch_requested' };
    session = applyEvent(session, event('startup_timeout'));
    session = applyEvent(session, event('startup_ready'));
    assert.equal(session.readinessTimedOut, false, 'readiness observed late is still readiness');
    assert.equal(session.phase, 'running');
  });

  test('readiness never clears a real transport failure', () => {
    let session: HostSession = { ...emptySession(ID, EPOCH), phase: 'launch_requested' };
    session = applyEvent(session, event('transport_failed', { detail: 'transport_error' }));
    const after = applyEvent(session, event('startup_ready'));
    assert.equal(after, session, 'a broken reader is not repaired by a ready report');
    assert.equal(after.failed, true);
  });

  test('readiness never revives a closing session', () => {
    let session: HostSession = { ...emptySession(ID, EPOCH), phase: 'close_requested' };
    session = applyEvent(session, event('startup_timeout'));
    const after = applyEvent(session, event('startup_ready'));
    assert.equal(after, session, 'close was requested; ready changes nothing, not even the timeout flag');
  });

  test('a stray readiness report never promotes an unrequested session', () => {
    const idle = emptySession(ID, EPOCH);
    assert.equal(applyEvent(idle, event('startup_ready')), idle,
      'an idle projection asked for nothing; a stale ready event from a previous incarnation must not open input');
    const running: HostSession = { ...emptySession(ID, EPOCH), phase: 'running' };
    assert.equal(applyEvent(running, event('startup_ready')), running);
  });

  test('a transport failure outranks a readiness timeout in the description', () => {
    let session: HostSession = { ...emptySession(ID, EPOCH), phase: 'launch_requested' };
    session = applyEvent(session, event('startup_timeout'));
    session = applyEvent(session, event('transport_failed', { detail: 'transport_error' }));
    assert.equal(session.failed, true);
    assert.equal(session.readinessTimedOut, true);
    assert.match(describeSession(session), /transport failed/i,
      'a broken reader must not be described as merely slow to report readiness');
  });

  test('overflow records the gap at the sequence the lost bytes would have used', () => {
    let session = emptySession(ID, EPOCH);
    session = applyOutput(session, frame(0, 'kept'));
    session = applyEvent(session, event('output_overflow', { sequence: 1, detail: 'buffer_limit' }));

    assert.deepEqual(session.chunks, [
      { sequence: 0, text: 'kept' },
      { sequence: 1, lost: true },
    ]);
    assert.equal(session.exited, false, 'losing output is not the end of the stream');
  });
});

describe('controls', () => {
  test('a build with no host offers nothing and says why', () => {
    const controls = describeControls({
      hostPresent: false,
      admitted: true,
      session: { ...emptySession(ID, EPOCH), phase: 'running' },
    });
    for (const [name, control] of Object.entries(controls)) {
      assert.equal(control.enabled, false, `${name} must not be offered without a host`);
      assert.equal(control.hint, NO_HOST);
    }
  });

  test('unadmitted work cannot be started, and says so', () => {
    const controls = describeControls({
      hostPresent: true,
      admitted: false,
      session: emptySession(ID, EPOCH),
    });
    assert.equal(controls.start.enabled, false);
    assert.equal(controls.start.hint, NOT_ADMITTED);
  });

  test('input is refused until the session is actually running', () => {
    const requested = describeControls({
      hostPresent: true,
      admitted: true,
      session: { ...emptySession(ID, EPOCH), phase: 'launch_requested' },
    });
    assert.equal(requested.input.enabled, false,
      'a launch request is not a session ready to read input');

    const running = describeControls({
      hostPresent: true,
      admitted: true,
      session: { ...emptySession(ID, EPOCH), phase: 'running' },
    });
    assert.equal(running.input.enabled, true);
  });

  test('an owned process stays interruptible and closable without authority', () => {
    const controls = describeControls({
      hostPresent: true,
      admitted: false,
      session: { ...emptySession(ID, EPOCH), phase: 'running' },
    });
    assert.equal(controls.interrupt.enabled, true,
      'the operator keeps local control of something already running');
    assert.equal(controls.close.enabled, true);
    assert.equal(controls.start.enabled, false);
  });

  test('a readiness timeout keeps interrupt and close, refuses input', () => {
    const session = applyEvent({ ...emptySession(ID, EPOCH), phase: 'launch_requested' },
      event('startup_timeout'));
    const controls = describeControls({ hostPresent: true, admitted: true, session });
    assert.equal(controls.input.enabled, false, 'input still waits for correlated readiness');
    assert.equal(controls.interrupt.enabled, true, 'a timeout does not prove the process is gone');
    assert.equal(controls.close.enabled, true);
    assert.equal(controls.start.enabled, false, 'the launch is still owned');
  });

  test('a failed reader still permits closing the owned child', () => {
    const controls = describeControls({
      hostPresent: true,
      admitted: true,
      session: { ...emptySession(ID, EPOCH), phase: 'running', failed: true },
    });
    assert.equal(controls.input.enabled, false);
    assert.equal(controls.interrupt.enabled, false);
    assert.equal(controls.close.enabled, true);
    assert.equal(controls.start.enabled, false);
  });
});

describe('copy', () => {
  test('a requested interrupt is never described as stopped', () => {
    const line = describeSession({ ...emptySession(ID, EPOCH), phase: 'interrupt_requested' });
    // The word "stopped" may appear, but only under a qualifier. What must
    // never appear is the flat claim that the turn stopped.
    assert.match(line, /not known yet/i);
    assert.doesNotMatch(line, /\b(turn|it) stopped\.|\bstopped the turn\b/i);
  });

  test('a requested close is never described as exited', () => {
    const line = describeSession({ ...emptySession(ID, EPOCH), phase: 'close_requested' });
    assert.match(line, /still owned/i);
    assert.doesNotMatch(line, /\bexited\b/i);
  });

  test('a readiness timeout is described as missing readiness, not failure', () => {
    const session = applyEvent({ ...emptySession(ID, EPOCH), phase: 'launch_requested' },
      event('startup_timeout'));
    const line = describeSession(session);
    assert.match(line, /did not report|readiness/i);
    assert.doesNotMatch(line, /transport failed|\bfailed\b|\bexited\b/i,
      'a non-observation must not be described as a failure');
  });

  test('an observed exit says so plainly', () => {
    const line = describeSession({ ...emptySession(ID, EPOCH), phase: 'ended', exited: true });
    assert.match(line, /observed exiting/i);
  });
});

describe('responses', () => {
  test('only an accepted response advances the phase', () => {
    assert.equal(phaseFromResponse({
      contractVersion: HOST_CONTRACT_VERSION,
      requestId: 'r1',
      hostEpoch: EPOCH,
      identity: ID,
      status: 'rejected',
      phase: 'none',
      reason: 'authority_unavailable',
    }), null);

    assert.equal(phaseFromResponse({
      contractVersion: HOST_CONTRACT_VERSION,
      requestId: 'r2',
      hostEpoch: EPOCH,
      identity: ID,
      status: 'accepted',
      phase: 'launch_requested',
    }), 'launch_requested');
  });

  test('an accepted interrupt yields a requested phase, not a running one', () => {
    assert.equal(phaseFromResponse({
      contractVersion: HOST_CONTRACT_VERSION,
      requestId: 'r3',
      hostEpoch: EPOCH,
      identity: ID,
      status: 'accepted',
      phase: 'interrupt_requested',
    }), 'interrupt_requested');
  });
});
