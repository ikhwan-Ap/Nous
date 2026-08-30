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
    '.claude/skills/nous-lifecycle/references/composer-analysis-patterns.md',
    '.claude/skills/nous-lifecycle/references/token-usage-retrieval.md',
  ]) {
    assert.equal(existsSync(join(ROOT, path)), false, `${path} must not exist`);
  }
  const lifecycle = readFileSync(
    join(ROOT, '.claude/skills/nous-lifecycle/SKILL.md'),
    'utf8',
  );
  assert.doesNotMatch(lifecycle, /composer-analysis-patterns|compose_context|synthesize_with_role/);
});

test('exactly the three Nous procedures remain', () => {
  const retained = [
    '.claude/skills/nous-lifecycle/SKILL.md',
    '.claude/skills/nous-memory/SKILL.md',
    '.claude/skills/nous-workspace/SKILL.md',
  ];
  for (const path of retained) {
    assert.equal(existsSync(join(ROOT, path)), true, `${path} must remain`);
  }
  // Asserted under BOTH trees. The retained procedures moved to `.claude/skills`
  // so the host discovers them; checking only the retired `skills/` tree would
  // now pass vacuously, since that whole tree is gone — and would not notice a
  // removed skill reappearing at the live path.
  for (const removed of [
    'coding',
    'code-review',
    'devops',
    'executor',
    'ui-ux',
    'governance/code-quality-audit',
    'governance/devsecops-appsec',
    'README.md',
  ]) {
    for (const path of [`skills/${removed}`, `.claude/skills/${removed}`]) {
      assert.equal(existsSync(join(ROOT, path)), false, `${path} must not exist`);
    }
  }
  // The retired top-level tree is gone entirely, not merely emptied.
  assert.equal(existsSync(join(ROOT, 'skills')), false, 'retired skills/ tree must not exist');
});
