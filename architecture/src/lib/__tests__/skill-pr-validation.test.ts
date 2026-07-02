import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'fs';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { validateChangedFilesAgainstSkills } from '../validation/skill-pr-validation.js';

test('skill PR validation selects skills and reports placeholders', () => {
  const root = mkdtempSync(join(tmpdir(), 'skill-pr-'));
  const repo = join(root, 'repo');
  mkdirSync(join(root, 'skills', 'coding', 'anti-hallucination'), { recursive: true });
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(root, 'skills', 'coding', 'anti-hallucination', 'SKILL.md'), '---\nname: anti-hallucination\ndescription: Accuracy rules\napplyTo: []\nrisk: low\npriority: always\n---\nBody');
  writeFileSync(join(repo, 'a.ts'), 'const x = "TODO";\n');
  const result = validateChangedFilesAgainstSkills({ hermesRoot: root, repoRoot: repo, changedFiles: ['a.ts'] });
  assert.equal(result.ok, false);
  assert.ok(result.selectedSkills.some((skill) => skill.includes('anti-hallucination')));
  assert.ok(result.findings.some((finding) => finding.issue.includes('placeholder')));
});
