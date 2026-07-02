import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'os';
import { join } from 'path';
import { existsSync, rmSync, writeFileSync } from 'fs';
import { createHermesGate, defaultGatePersistPath } from '../tools/gate.js';

test('gate starts in developmentTrial state', () => {
  const gate = createHermesGate();
  assert.equal(gate.getSnapshot().value, 'developmentTrial');
  gate.stop();
});

test('READ_CONTEXT keeps gate in developmentTrial', () => {
  const gate = createHermesGate();
  gate.send({ type: 'READ_CONTEXT' });
  assert.equal(gate.getSnapshot().value, 'developmentTrial');
  gate.stop();
});

test('WRITE_TASK keeps gate in developmentTrial', () => {
  const gate = createHermesGate();
  gate.send({ type: 'WRITE_TASK' });
  assert.equal(gate.getSnapshot().value, 'developmentTrial');
  gate.stop();
});

test('WRITE_DECISION moves gate to reviewRequired', () => {
  const gate = createHermesGate();
  gate.send({ type: 'WRITE_DECISION' });
  assert.equal(gate.getSnapshot().value, 'reviewRequired');
  gate.stop();
});

test('HIGH_RISK moves gate to blocked', () => {
  const gate = createHermesGate();
  gate.send({ type: 'HIGH_RISK' });
  assert.equal(gate.getSnapshot().value, 'blocked');
  gate.stop();
});

test('REVIEWED returns from reviewRequired to developmentTrial', () => {
  const gate = createHermesGate();
  gate.send({ type: 'WRITE_DECISION' });
  assert.equal(gate.getSnapshot().value, 'reviewRequired');
  gate.send({ type: 'REVIEWED' });
  assert.equal(gate.getSnapshot().value, 'developmentTrial');
  gate.stop();
});

test('blocked state only recovers via RESET_TO_TRIAL', () => {
  const gate = createHermesGate();
  gate.send({ type: 'HIGH_RISK' });
  assert.equal(gate.getSnapshot().value, 'blocked');
  gate.send({ type: 'READ_CONTEXT' });
  assert.equal(gate.getSnapshot().value, 'blocked', 'should stay blocked on non-reset events');
  gate.send({ type: 'RESET_TO_TRIAL' });
  assert.equal(gate.getSnapshot().value, 'developmentTrial');
  gate.stop();
});

test('reviewRequired can escalate to blocked on HIGH_RISK', () => {
  const gate = createHermesGate();
  gate.send({ type: 'WRITE_DECISION' });
  gate.send({ type: 'HIGH_RISK' });
  assert.equal(gate.getSnapshot().value, 'blocked');
  gate.stop();
});

test('gate persists snapshot to disk and restores it', () => {
  const persistPath = join(tmpdir(), `hermes_gate_test_${Date.now()}.json`);
  try {
    const gate = createHermesGate({ persistPath });
    gate.send({ type: 'WRITE_DECISION' });
    assert.equal(gate.getSnapshot().value, 'reviewRequired');
    gate.stop();
    assert.ok(existsSync(persistPath), 'persist file should be written');

    const restored = createHermesGate({ persistPath });
    assert.equal(restored.getSnapshot().value, 'reviewRequired', 'state should restore from disk');
    restored.stop();
  } finally {
    if (existsSync(persistPath)) rmSync(persistPath);
  }
});

test('corrupt persist file falls back to fresh state', () => {
  const persistPath = join(tmpdir(), `hermes_gate_corrupt_${Date.now()}.json`);
  try {
    writeFileSync(persistPath, 'not valid json {{{', 'utf8');
    const gate = createHermesGate({ persistPath });
    assert.equal(gate.getSnapshot().value, 'developmentTrial');
    gate.stop();
  } finally {
    if (existsSync(persistPath)) rmSync(persistPath);
  }
});

test('defaultGatePersistPath points to data/hermes_gate_state.json', () => {
  const path = defaultGatePersistPath('/root');
  assert.match(path.replace(/\\/g, '/'), /\/root\/data\/hermes_gate_state\.json$/);
});
