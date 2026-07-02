import { existsSync, readFileSync } from 'fs';
import { extname, relative } from 'path';
import { loadAllSkills, selectSkillsForTask } from '../commands/skill-loader.js';

export type SkillPrValidation = {
  ok: boolean;
  changedFiles: string[];
  selectedSkills: string[];
  findings: Array<{ file: string; skill: string; issue: string; severity: 'low' | 'medium' }>;
};

const TEXT_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.svelte', '.css', '.html', '.md', '.json']);

export function validateChangedFilesAgainstSkills(input: {
  hermesRoot: string;
  repoRoot: string;
  changedFiles: string[];
  question?: string;
}): SkillPrValidation {
  const changedFiles = input.changedFiles.map((f) => f.replace(/\\/g, '/')).filter(Boolean).slice(0, 50);
  const taskText = [input.question || '', ...changedFiles].join(' ');
  const selected = selectSkillsForTask(loadAllSkills(input.hermesRoot), taskText, 'hermes');
  const findings: SkillPrValidation['findings'] = [];

  for (const file of changedFiles) {
    if (!TEXT_EXTS.has(extname(file))) continue;
    const full = `${input.repoRoot}/${file}`;
    if (!existsSync(full)) continue;
    const content = readFileSync(full, 'utf8').slice(0, 80_000);
    for (const skill of selected) {
      if (skill.name === 'anti-hallucination' && /TODO|placeholder|lorem ipsum/i.test(content)) {
        findings.push({ file, skill: skill.name, issue: 'placeholder/TODO content present in changed file', severity: 'medium' });
      }
      if (skill.path.replace(/\\/g, '/').includes('/ui-ux/') && /<button(?:(?!aria-label|aria-labelledby)[\s\S])*?>\s*<svg/i.test(content)) {
        findings.push({ file, skill: skill.name, issue: 'icon-only button lacks accessible label', severity: 'medium' });
      }
    }
  }

  return {
    ok: findings.length === 0,
    changedFiles,
    selectedSkills: selected.map((s) => relative(input.hermesRoot, s.path).replace(/\\/g, '/')),
    findings,
  };
}
