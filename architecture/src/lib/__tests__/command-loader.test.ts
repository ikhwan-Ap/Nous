import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCommands, matchCommand } from '../commands/command-loader.js';

function fakeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'hermes-command-loader-'));
  mkdirSync(join(root, 'config', 'commands'), { recursive: true });
  writeFileSync(join(root, 'config', 'commands', 'low.md'), `---
name: Low Check
description: Low risk check
triggers: [scan]
risk: low
---
# Low
`);
  writeFileSync(join(root, 'config', 'commands', 'high.md'), `---
name: High Audit
description: High risk audit
triggers: [audit, scan]
risk: high
---
# High
`);
  writeFileSync(join(root, 'config', 'commands', 'README.md'), '# ignored\n');
  return root;
}

test('command loader: loads markdown commands and ignores README', () => {
  const root = fakeRoot();
  try {
    const commands = loadCommands(root);
    assert.deepEqual(commands.map((c) => c.name).sort(), ['High Audit', 'Low Check']);
    assert.equal(commands.find((c) => c.name === 'High Audit')?.risk, 'high');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('command loader: matches trigger and highest risk wins', () => {
  const root = fakeRoot();
  try {
    const matched = matchCommand('please scan this project', loadCommands(root));
    assert.equal(matched?.name, 'High Audit');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('command loader: missing command dir returns empty list', () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-command-loader-empty-'));
  try {
    assert.deepEqual(loadCommands(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
