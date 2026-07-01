import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { parseFrontmatter } from './utils.js';

export interface SkillDef {
  name: string;
  description: string;
  applyTo: string[];
  risk: string;
  priority: string;
  body: string;
  path: string;
}

function walkDir(dir: string, fileList: string[] = []): string[] {
  try {
    const files = readdirSync(dir);
    for (const file of files) {
      const filePath = join(dir, file);
      if (statSync(filePath).isDirectory()) {
        walkDir(filePath, fileList);
      } else if (file === 'SKILL.md') {
        fileList.push(filePath);
      }
    }
  } catch {
    // ignore
  }
  return fileList;
}

export function loadAllSkills(root: string): SkillDef[] {
  const skillsDir = join(root, 'skills');
  const files = walkDir(skillsDir);
  const skills: SkillDef[] = [];
  
  for (const file of files) {
    try {
      const raw = readFileSync(file, 'utf-8');
      const parsed = parseFrontmatter(raw);
      if (!parsed) continue;
      const fm = parsed.frontmatter;
      skills.push({
        name: (fm.name as string) || 'unknown',
        description: (fm.description as string) || '',
        applyTo: (fm.applyTo as string[]) || [],
        risk: (fm.risk as string) || 'low',
        priority: (fm.priority as string) || 'normal',
        body: parsed.body,
        path: file,
      });
    } catch {
      // ignore unreadable
    }
  }
  return skills;
}

export function selectSkillsForTask(skills: SkillDef[], input: string, projectSlug: string): SkillDef[] {
  const normalized = input.toLowerCase();
  const selected: SkillDef[] = [];
  
  // Always include anti-hallucination
  const antiHallucination = skills.find(s => s.name === 'anti-hallucination');
  if (antiHallucination) selected.push(antiHallucination);
  
  // Check UI/UX triggers
  const isUiTask = /\b(ui|ux|frontend|component|css|html|react|svelte|tailwind|design|layout|button|modal)\b/.test(normalized);
  
  for (const skill of skills) {
    if (skill.name === 'anti-hallucination') continue; // already added
    
    let matchScore = 0;
    
    // 1. Explicit applyTo match (strong signal)
    if (skill.applyTo.includes(projectSlug)) matchScore += 2;
    if (skill.applyTo.some(tag => normalized.includes(tag.toLowerCase()))) matchScore += 2;
    
    // 2. UI tasks → ui-ux folder skills
    if (isUiTask && skill.path.includes('ui-ux')) matchScore += 2;
    
    // 3. Description keyword match (require 2+ keywords to count, avoid false positives)
    // ponytail: single keyword match removed — too many false positives with generic words like "review"
    const descWords = skill.description.toLowerCase().split(/\s+/).filter(w => w.length > 5);
    const matchedKeywords = descWords.filter(w => normalized.includes(w));
    if (matchedKeywords.length >= 2) matchScore += 1;
    
    // Only select if strong signal (score >= 2)
    if (matchScore >= 2) {
      selected.push(skill);
    }
  }
  
  // Sort: 'always' priority first
  selected.sort((a, b) => {
    if (a.priority === 'always' && b.priority !== 'always') return -1;
    if (b.priority === 'always' && a.priority !== 'always') return 1;
    return 0;
  });
  
  return selected;
}

export const UNIVERSAL_FINDINGS_SCHEMA = `
## Structured Output Format (Required for Reviews)
When outputting review findings, use this JSON structure:
\`\`\`json
{
  "findings": [
    {
      "file": "path/to/file.ts",
      "line": 123,
      "severity": "critical|high|medium|low",
      "confidence": "100%|80%|50%",
      "issue": "Short description",
      "recommendation": "How to fix"
    }
  ]
}
\`\`\`
`;
