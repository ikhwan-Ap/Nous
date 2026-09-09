import assert from 'node:assert/strict';
import test from 'node:test';
import { connectHostBridge, type HostRuntime } from './host-bridge';

const epoch = '11111111-1111-4111-8111-111111111111';
const otherEpoch = '33333333-3333-4333-8333-333333333333';
const identity = { projectId: 'nous', sessionId: 's1', executionId: 'e1' };

function runtime() {
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  let currentEpoch: unknown = epoch;
  let alter: (response: Record<string, unknown>) => unknown = (value) => value;
  let fail = false;
  const native: HostRuntime = {
    present: () => true,
    async invoke(command, args) {
      calls.push({ command, args });
      if (fail) throw new Error('private transport information');
      if (command === 'host_epoch') return currentEpoch;
      const request = args!.request as Record<string, unknown>;
      return alter({ ...request, operation: undefined, body: undefined,
        status: 'accepted', phase: 'input_written' });
    },
    async listen(_event, _handler) { return () => {}; },
  };
  return { native, calls,
    setEpoch(value: unknown) { currentEpoch = value; },
    setResponse(fn: typeof alter) { alter = fn; },
    setFail() { fail = true; },
  };
}

test('a browser never invokes native IPC', async () => {
  const r = runtime();
  r.native.present = () => false;
  assert.equal(await connectHostBridge(r.native), null);
  assert.equal(r.calls.length, 0);
});

test('null, malformed, and failed epoch discovery stay disconnected', async () => {
  for (const value of [null, '', 'not-an-epoch', {}, 1]) {
    const r = runtime(); r.setEpoch(value);
    assert.equal(await connectHostBridge(r.native), null);
  }
  const r = runtime(); r.setFail();
  assert.equal(await connectHostBridge(r.native), null);
});

test('requests keep the connected epoch rather than adopting a restarted host', async () => {
  const r = runtime();
  const bridge = (await connectHostBridge(r.native))!;
  assert.equal(bridge.epoch, epoch);
  r.setEpoch(otherEpoch);
  const response = await bridge.send('input', identity, { text: 'no added newline' });
  assert.equal(response.status, 'accepted');
  const request = r.calls[1].args!.request as Record<string, unknown>;
  assert.equal(request.hostEpoch, epoch);
  assert.deepEqual(request.body, { text: 'no added newline' });
  assert.equal(r.calls.filter((call) => call.command === 'host_epoch').length, 1);
});

test('replay can retain an explicit request ID', async () => {
  const r = runtime();
  const bridge = (await connectHostBridge(r.native))!;
  const id = '44444444-4444-4444-8444-444444444444';
  await bridge.send('input', identity, { text: 'x' }, id);
  await bridge.send('input', identity, { text: 'x' }, id);
  assert.equal((r.calls[1].args!.request as Record<string, unknown>).requestId, id);
  assert.deepEqual(r.calls[1], r.calls[2]);
});

test('foreign, mismatched, and malformed replies never become success', async () => {
  for (const change of [
    () => null,
    (r: Record<string, unknown>) => ({ ...r, contractVersion: 'future' }),
    (r: Record<string, unknown>) => ({ ...r, hostEpoch: otherEpoch }),
    (r: Record<string, unknown>) => ({ ...r, requestId: otherEpoch }),
    (r: Record<string, unknown>) => ({ ...r, identity: { ...identity, executionId: 'other' } }),
    (r: Record<string, unknown>) => ({ ...r, status: 'invented' }),
    (r: Record<string, unknown>) => ({ ...r, phase: 'launch_requested' }),
  ]) {
    const r = runtime(); r.setResponse(change);
    const bridge = (await connectHostBridge(r.native))!;
    assert.equal((await bridge.send('input', identity, { text: 'x' })).reason, 'transport_failed');
  }
});

test('transport exceptions return bounded refusal without private detail', async () => {
  const r = runtime();
  const bridge = (await connectHostBridge(r.native))!;
  r.setFail();
  const response = await bridge.send('input', identity, { text: 'x' });
  assert.equal(response.reason, 'transport_failed');
  assert.doesNotMatch(JSON.stringify(response), /private transport/);
});

test('official listener unsubscription is idempotent and epoch filtered', async () => {
  const r = runtime();
  let emit!: (value: unknown) => void;
  let stopped = 0;
  r.native.listen = async (_event, handler) => {
    emit = handler;
    return () => { stopped++; };
  };
  const bridge = (await connectHostBridge(r.native))!;
  const values: unknown[] = [];
  const stop = await bridge.onOutput((value) => values.push(value));
  emit({ hostEpoch: otherEpoch, text: 'stale' });
  emit(null);
  emit({ hostEpoch: epoch, text: 'current' });
  assert.equal(values.length, 1);
  stop(); stop();
  emit({ hostEpoch: epoch, text: 'late' });
  assert.equal(values.length, 1);
  assert.equal(stopped, 1);
});
