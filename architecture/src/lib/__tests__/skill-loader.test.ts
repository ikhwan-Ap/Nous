import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { loadAllSkills, selectSkillsForTask } from '../commands/skill-loader.js';

function skill(root: string, dir: string, body: string): void {
  const full = join(root, 'skills', dir);
  mkdirSync(full, { recursive: true });
  writeFileSync(join(full, 'SKILL.md'), body);
}

test('skill loader always selects anti-hallucination and matching UI skill', () => {
  const root = mkdtempSync(join(tmpdir(), 'skill-loader-'));
  try {
    skill(root, 'coding/anti-hallucination', '---\nname: anti-hallucination\ndescription: Accuracy rules\napplyTo: []\nrisk: low\npriority: always\n---\nBody');
    skill(root, 'ui-ux/design-system', '---\nname: design-system\ndescription: Design system frontend layout\napplyTo: [frontend]\nrisk: low\npriority: normal\n---\nBody');

    const skills = loadAllSkills(root);
    const selected = selectSkillsForTask(skills, 'fix frontend layout button spacing', 'demo');

    assert.deepEqual(selected.map((s) => s.name), ['anti-hallucination', 'design-system']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('skill loader forces high-risk safety skills and caps output', () => {
  const root = mkdtempSync(join(tmpdir(), 'skill-loader-risk-'));
  try {
    skill(root, 'coding/anti-hallucination', '---\nname: anti-hallucination\ndescription: Accuracy rules\napplyTo: []\nrisk: low\npriority: always\n---\nBody');
    skill(root, 'governance/devsecops-appsec', '---\nname: devsecops-appsec\ndescription: Security appsec rules\napplyTo: []\nrisk: high\npriority: normal\n---\nBody');
    skill(root, 'executor/security-execution', '---\nname: security-execution\ndescription: Secure execution rules\napplyTo: []\nrisk: high\npriority: normal\n---\nBody');
    for (let i = 0; i < 8; i += 1) {
      skill(root, `extra/skill-${i}`, `---\nname: skill-${i}\ndescription: payment schema tenant rbac stock review\napplyTo: [payment]\nrisk: medium\npriority: normal\n---\nBody`);
    }

    const selected = selectSkillsForTask(loadAllSkills(root), 'review tenant rbac payment schema', 'demo');

    assert.ok(selected.some((s) => s.name === 'anti-hallucination'));
    assert.ok(selected.some((s) => s.name === 'devsecops-appsec'));
    assert.ok(selected.some((s) => s.name === 'security-execution'));
    assert.ok(selected.length <= 5);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('skill loader selects role-aware skills', () => {
  const root = mkdtempSync(join(tmpdir(), 'skill-loader-role-'));
  try {
    skill(root, 'coding/anti-hallucination', '---\nname: anti-hallucination\ndescription: Accuracy rules\napplyTo: []\nrisk: low\npriority: always\n---\nBody');
    skill(root, 'review/code-review', '---\nname: code-review\ndescription: Role specific review rules\napplyTo: []\nroles: [reviewer]\nrisk: low\npriority: normal\n---\nBody');

    const selected = selectSkillsForTask(loadAllSkills(root), 'check this change', 'demo', 'reviewer');

    assert.ok(selected.some((s) => s.name === 'code-review'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
