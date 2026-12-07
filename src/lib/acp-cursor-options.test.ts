import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  cursorModeIdOk,
  cursorModelIdOk,
  parseCursorSessionOptions,
  selectCursorMode,
  selectCursorModel,
} from './acp-cursor-options';

const FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  '__fixtures__',
  'acp-wire',
  'cursor-init-new.jsonl',
);

function sessionResult(): unknown {
  const raw = readFileSync(FIXTURE, 'utf8');
  const line = raw
    .split(/\r?\n/)
    .find((entry) => entry.includes('"availableModes"') && entry.includes('"configOptions"'));
  assert.ok(line, 'cursor-init-new.jsonl must include the session/new result');
  const message = JSON.parse(line) as { result?: unknown };
  return message.result;
}

test('cursor wire fixture modes and bracketed model slugs validate', () => {
  const advertised = parseCursorSessionOptions(sessionResult());
  assert.deepEqual(
    advertised.modes.map((mode) => mode.id),
    ['agent', 'plan', 'ask'],
  );
  assert.equal(advertised.currentModeId, 'agent');
  for (const id of [
    'default[]',
    'grok-4.7[context=256k,reasoning_effort=high,fast=true]',
    'composer-2.5[fast=true]',
    'gemini-4-hydrogen[context=300k,reasoning_effort=high]',
  ]) {
    assert.equal(cursorModelIdOk(id), true, id);
    assert.ok(
      advertised.models.some((model) => model.id === id),
      id,
    );
  }
  assert.equal(advertised.currentModelId, 'default[]');
  assert.equal(advertised.configOptions.length, 2);
  const model = advertised.configOptions.find((option) => option.id === 'model');
  assert.equal(model?.currentValue, 'default[]');
  assert.equal(cursorModeIdOk('agent'), true);
  assert.equal(cursorModeIdOk('debug'), true);
  assert.equal(cursorModeIdOk('--debug'), false);
  assert.equal(cursorModeIdOk('has space'), false);
  assert.equal(cursorModelIdOk('has space'), false);
  assert.equal(cursorModelIdOk('composer-2.5[fast = true]'), false);
  assert.equal(cursorModelIdOk('--dangerously-skip-permissions'), false);
  assert.equal(cursorModelIdOk('composer-2.5[fast=true] --flag'), false);
  assert.equal(cursorModelIdOk('model--flag'), false);
  assert.equal(cursorModelIdOk('line\nbreak'), false);
  assert.equal(cursorModelIdOk('a'.repeat(121)), false);
});

test('advertised cursor mode and model selections build the ACP requests', () => {
  const advertised = parseCursorSessionOptions(sessionResult());
  assert.deepEqual(selectCursorMode('sess-1', 'plan', advertised), {
    method: 'session/set_mode',
    params: { sessionId: 'sess-1', modeId: 'plan' },
  });
  assert.deepEqual(selectCursorModel('sess-1', 'composer-2.5[fast=true]', advertised), {
    method: 'session/set_config_option',
    params: { sessionId: 'sess-1', configId: 'model', value: 'composer-2.5[fast=true]' },
  });
  assert.equal(selectCursorMode('sess-1', 'ask', advertised)?.params.modeId, 'ask');
  assert.equal(selectCursorMode('sess--1', 'plan', advertised)?.params.sessionId, 'sess--1');
  assert.equal(selectCursorMode('sess-1', 'debug', advertised), null);
  assert.equal(selectCursorMode('sess 1', 'agent', advertised), null);
  assert.equal(selectCursorMode('--not-a-session', 'agent', advertised)?.params.modeId, 'agent');
  assert.equal(selectCursorModel('sess-1', 'has space', advertised), null);
  assert.equal(selectCursorModel('sess-1', '--flag', advertised), null);
  assert.equal(selectCursorModel('sess-1', 'not-advertised[]', advertised), null);
  assert.equal(selectCursorModel('', 'default[]', advertised), null);

  const withExtra = parseCursorSessionOptions({
    configOptions: [
      {
        id: 'thinking',
        name: 'Thinking',
        category: 'thought_level',
        type: 'select',
        currentValue: 'high',
        options: [
          { value: 'high', name: 'High' },
          { value: '--nope', name: 'Bad' },
        ],
      },
    ],
  });
  const thinking = withExtra.configOptions.find((option) => option.id === 'thinking');
  assert.deepEqual(thinking?.options.map((choice) => choice.id), ['high']);
  assert.equal(thinking?.currentValue, 'high');
});
