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

test('hook runtime does not inject or validate projected skills', () => {
  const hookBuiltins = readFileSync(
    join(ROOT, 'architecture/src/lib/commands/hook-builtins.ts'),
    'utf8',
  );
  assert.equal(hookBuiltins.includes('validateChangedFilesAgainstSkills'), false);
  assert.equal(hookBuiltins.includes("hooks.register('pre_merge'"), false);
});

test('generic Nous procedures do not retain removed Composer or local token-store guidance', () => {
  for (const path of [
    'skills/governance/nous-lifecycle/references/composer-analysis-patterns.md',
    'skills/governance/nous-lifecycle/references/token-usage-retrieval.md',
  ]) {
    assert.equal(existsSync(join(ROOT, path)), false, `${path} must not exist`);
  }
  const lifecycle = readFileSync(
    join(ROOT, 'skills/governance/nous-lifecycle/SKILL.md'),
    'utf8',
  );
  assert.doesNotMatch(lifecycle, /composer-analysis-patterns|compose_context|synthesize_with_role/);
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
