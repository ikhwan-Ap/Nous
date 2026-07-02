import { existsSync, readFileSync, statSync, writeFileSync } from 'fs';
import { projectProfile, resolveProjectFile } from '../core/domain.js';
import { DEFAULTS } from '../core/runtime-config.js';

export type SmokeChecklistItem = { label: string; checked: boolean };

export type SmokeSectionGroup = { label: string; items: SmokeChecklistItem[] };

export type SmokeSection = {
  id: string;
  title: string;
  goal?: string;
  groups: SmokeSectionGroup[];
  notes?: { result?: string; screenshot?: string };
  signoff?: Record<string, string>;
};

export type SmokeChecklistV2 = {
  path: string | null;
  exists: boolean;
  mtime: string | null;
  totalItems: number;
  checkedItems: number;
  sections: SmokeSection[];
};

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function smokeChecklistSummary(slug: string = DEFAULTS.PROJECT_SLUG) {
  const profile = projectProfile(slug);
  const rel = profile?.smokeChecklist ?? null;
  const path = resolveProjectFile(slug, rel);
  if (!path || !existsSync(path)) return { path: path || null, exists: false, total: 0, checked: 0, pending: 0, items: [] as SmokeChecklistItem[], mtime: null as string | null };
  const stat = statSync(path);
  const lines = readFileSync(path, 'utf8').split(/\r?\n/);
  const items = lines
    .map((line) => line.match(/^\s*- \[([ xX])]\s+(.+)$/))
    .filter((match): match is RegExpMatchArray => Boolean(match))
    .map((match) => ({ checked: match[1].toLowerCase() === 'x', label: match[2].trim() }));
  const checked = items.filter((item) => item.checked).length;
  return { path, exists: true, total: items.length, checked, pending: items.length - checked, items, mtime: stat.mtime.toISOString() };
}

export function parseSmokeChecklistV2(slug: string = DEFAULTS.PROJECT_SLUG): SmokeChecklistV2 {
  const profile = projectProfile(slug);
  const rel = profile?.smokeChecklist ?? null;
  const path = resolveProjectFile(slug, rel);
  if (!path || !existsSync(path)) {
    return { path: path || null, exists: false, mtime: null, totalItems: 0, checkedItems: 0, sections: [] };
  }
  const stat = statSync(path);
  const raw = readFileSync(path, 'utf8');
  const lines = raw.split(/\r?\n/);

  const sections: SmokeSection[] = [];
  let current: SmokeSection | null = null;
  let currentGroupLabel: string | null = null;
  let sectionCounter = 0;

  function makeId(title: string): string {
    const m = title.match(/Smoke\s+(\d+)/i);
    if (m) return `smoke-${m[1]}`;
    if (/environment/i.test(title)) return 'env';
    if (/final/i.test(title)) return 'final';
    return `section-${++sectionCounter}`;
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const h2 = line.match(/^##\s+(.+)$/);
    if (h2) {
      const title = h2[1].trim();
      current = { id: makeId(title), title, groups: [], notes: {} };
      currentGroupLabel = null;
      sections.push(current);
      continue;
    }

    if (current && /^Goal:\s*/i.test(line.trim())) {
      current.goal = line.replace(/^Goal:\s*/i, '').trim();
      continue;
    }

    const groupMatch = line.match(/^(Steps|PASS|Safe manual variant|Optional disruptive variant|Expected status|Observe during[^:]*|Light check|Full check|PM sign-off)\s*:\s*$/i);
    if (groupMatch && current) {
      currentGroupLabel = groupMatch[1].trim();
      if (!current.groups.find(g => g.label.toLowerCase() === currentGroupLabel!.toLowerCase())) {
        current.groups.push({ label: currentGroupLabel!, items: [] });
      }
      continue;
    }

    const checkMatch = line.match(/^\s*- \[([ xX])]\s+(.+)$/);
    if (checkMatch && current) {
      const label = checkMatch[2].trim();
      const checked = checkMatch[1].toLowerCase() === 'x';
      let group = currentGroupLabel
        ? current.groups.find(g => g.label.toLowerCase() === currentGroupLabel!.toLowerCase())
        : current.groups.length > 0 ? current.groups[current.groups.length - 1] : null;
      if (!group) {
        group = { label: 'Items', items: [] };
        current.groups.push(group);
      }
      group.items.push({ label, checked });
      continue;
    }

    if (current) {
      const resultMatch = line.match(/^-\s*Result:\s*(.*)$/);
      if (resultMatch) {
        if (!current.notes) current.notes = {};
        current.notes.result = resultMatch[1].trim() || undefined;
        continue;
      }
      const screenshotMatch = line.match(/^-\s*Screenshot(?:\/log)?:\s*(.*)$/);
      if (screenshotMatch) {
        if (!current.notes) current.notes = {};
        current.notes.screenshot = screenshotMatch[1].trim() || undefined;
        continue;
      }
      if (/^PM sign-off/i.test(line)) {
        currentGroupLabel = 'PM sign-off';
        if (!current.groups.find(g => g.label === 'PM sign-off')) {
          current.groups.push({ label: 'PM sign-off', items: [] });
        }
        continue;
      }
      const signoffField = line.match(/^-\s*(Date|Tester|Verdict):\s*(.*)$/);
      if (signoffField && currentGroupLabel === 'PM sign-off') {
        if (!current.signoff) current.signoff = {};
        current.signoff[signoffField[1].toLowerCase()] = signoffField[2].trim();
        continue;
      }
    }
  }

  let totalItems = 0;
  let checkedItems = 0;
  for (const s of sections) {
    for (const g of s.groups) {
      totalItems += g.items.length;
      checkedItems += g.items.filter(i => i.checked).length;
    }
  }

  return { path, exists: true, mtime: stat.mtime.toISOString(), totalItems, checkedItems, sections };
}

export function rebuildSmokeChecklistMd(sections: SmokeSection[]): string {
  const lines: string[] = [];
  lines.push('# SmartPOS Restaurant Runtime — Manual Smoke Checklist');
  lines.push('');
  lines.push('Last updated: ' + new Date().toISOString().slice(0, 10));
  lines.push('Owner: PM / manual tester');
  lines.push('Branch: `feature/smartpos-redesign`');
  lines.push('Purpose: PM can smoke when ready without blocking agent audit/execution. Tick results one by one.');
  lines.push('');
  lines.push('## Rules');
  lines.push('');
  lines.push('- This checklist is product/UI smoke. `tsc PASS` is not enough.');
  lines.push('- Test as real user, not only static scanner.');
  lines.push('- If fail, record:');
  lines.push('  - route');
  lines.push('  - role');
  lines.push('  - exact click path');
  lines.push('  - expected vs actual');
  lines.push('  - screenshot or console/network note');
  lines.push('- Do not mark PASS if page only compiles but flow feels broken.');

  for (const section of sections) {
    lines.push('');
    lines.push(`## ${section.title}`);
    if (section.goal) {
      lines.push('');
      lines.push(`Goal: ${section.goal}`);
    }
    for (const group of section.groups) {
      if (group.label === 'PM sign-off') {
        lines.push('');
        lines.push('PM sign-off:');
        if (section.signoff) {
          lines.push(`- Date: ${section.signoff.date || ''}`);
          lines.push(`- Tester: ${section.signoff.tester || ''}`);
          lines.push(`- Verdict: ${section.signoff.verdict || ''}`);
        } else {
          lines.push('- Date:');
          lines.push('- Tester:');
          lines.push('- Verdict: PASS / NEEDS_FIX / BLOCKED');
        }
        continue;
      }
      lines.push('');
      lines.push(`${group.label}:`);
      for (const item of group.items) {
        lines.push(`- [${item.checked ? 'x' : ' '}] ${item.label}`);
      }
    }
    if (section.notes && (section.notes.result !== undefined || section.notes.screenshot !== undefined)) {
      lines.push('');
      lines.push('Notes:');
      lines.push(`- Result: ${section.notes.result || ''}`);
      lines.push(`- Screenshot: ${section.notes.screenshot || ''}`);
    }
  }

  return lines.join('\n');
}

export function smokeChecklistV2Payload(slug: string = DEFAULTS.PROJECT_SLUG): SmokeChecklistV2 {
  return parseSmokeChecklistV2(slug);
}

export function toggleSmokeChecklistItem(slug: string, sectionId: string, groupLabel: string, itemIndex: number, checked: boolean): SmokeChecklistV2 {
  const parsed = parseSmokeChecklistV2(slug);
  const section = parsed.sections.find(s => s.id === sectionId);
  if (!section) throw new HttpError(404, `section '${sectionId}' not found`);
  const group = section.groups.find(g => g.label === groupLabel);
  if (!group) throw new HttpError(404, `group '${groupLabel}' not found in section '${sectionId}'`);
  if (itemIndex < 0 || itemIndex >= group.items.length) throw new HttpError(400, `item index ${itemIndex} out of range`);
  group.items[itemIndex].checked = checked;

  const profile = projectProfile(slug);
  const rel = profile?.smokeChecklist ?? null;
  const path = resolveProjectFile(slug, rel);
  if (!path) throw new HttpError(500, 'checklist path not configured');
  const newMd = rebuildSmokeChecklistMd(parsed.sections);
  writeFileSync(path, newMd, 'utf8');
  return parseSmokeChecklistV2(slug);
}

export function updateSmokeChecklistNotes(slug: string, sectionId: string, notes: { result?: string; screenshot?: string }): SmokeChecklistV2 {
  const parsed = parseSmokeChecklistV2(slug);
  const section = parsed.sections.find(s => s.id === sectionId);
  if (!section) throw new HttpError(404, `section '${sectionId}' not found`);
  if (!section.notes) section.notes = {};
  if (notes.result !== undefined) section.notes.result = notes.result;
  if (notes.screenshot !== undefined) section.notes.screenshot = notes.screenshot;

  const profile = projectProfile(slug);
  const rel = profile?.smokeChecklist ?? null;
  const path = resolveProjectFile(slug, rel);
  if (!path) throw new HttpError(500, 'checklist path not configured');
  const newMd = rebuildSmokeChecklistMd(parsed.sections);
  writeFileSync(path, newMd, 'utf8');
  return parseSmokeChecklistV2(slug);
}

export function updateSmokeChecklistSignoff(slug: string, sectionId: string, signoff: Record<string, string>): SmokeChecklistV2 {
  const parsed = parseSmokeChecklistV2(slug);
  const section = parsed.sections.find(s => s.id === sectionId);
  if (!section) throw new HttpError(404, `section '${sectionId}' not found`);
  section.signoff = { ...(section.signoff || {}), ...signoff };

  const profile = projectProfile(slug);
  const rel = profile?.smokeChecklist ?? null;
  const path = resolveProjectFile(slug, rel);
  if (!path) throw new HttpError(500, 'checklist path not configured');
  const newMd = rebuildSmokeChecklistMd(parsed.sections);
  writeFileSync(path, newMd, 'utf8');
  return parseSmokeChecklistV2(slug);
}
