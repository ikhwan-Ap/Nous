import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();

test('legacy runtime skill selector and validator are gone', () => {
  for (const path of [
    'architecture/src/lib/commands/skill-loader.ts',
    'architecture/src/lib/validation/skill-pr-validation.ts',
    'architecture/src/lib/__tests__/skill-loader.test.ts',
    'architecture/src/lib/__tests__/skill-pr-validation.test.ts',
  ]) {
    assert.equal(existsSync(join(ROOT, path)), false, `${path} must not exist`);
  }
});

test('context and hook runtime do not inject or validate projected skills', () => {
  const contextPack = readFileSync(
    join(ROOT, 'architecture/src/lib/context/context-pack.ts'),
    'utf8',
  );
  const hookBuiltins = readFileSync(
    join(ROOT, 'architecture/src/lib/commands/hook-builtins.ts'),
    'utf8',
  );
  for (const token of [
    'loadAllSkills',
    'selectSkillsForTask',
    'UNIVERSAL_FINDINGS_SCHEMA',
    '# ACTIVE SKILLS',
    'skills: {',
  ]) {
    assert.equal(contextPack.includes(token), false, `context pack must not contain ${token}`);
  }
  assert.equal(hookBuiltins.includes('validateChangedFilesAgainstSkills'), false);
  assert.equal(hookBuiltins.includes("hooks.register('pre_merge'"), false);
});

test('exactly the three Nous procedures remain', () => {
  const retained = [
    'skills/governance/nous-lifecycle/SKILL.md',
    'skills/governance/nous-memory/SKILL.md',
    'skills/governance/nous-workspace/SKILL.md',
  ];
  for (const path of retained) {
    assert.equal(existsSync(join(ROOT, path)), true, `${path} must remain`);
  }
  for (const path of [
    'skills/coding',
    'skills/code-review',
    'skills/devops',
    'skills/executor',
    'skills/ui-ux',
    'skills/governance/code-quality-audit',
    'skills/governance/devsecops-appsec',
    'skills/README.md',
  ]) {
    assert.equal(existsSync(join(ROOT, path)), false, `${path} must not exist`);
  }
});
