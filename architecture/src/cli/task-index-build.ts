#!/usr/bin/env tsx
/**
 * Generate PROJECT_TASK_INDEX.md snapshot from the task-source resolver.
 * Read-only. No source mutation.
 *
 * Usage: tsx architecture/src/cli/task-index-build.ts
 */
import { writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { getTaskIndex, summarizeTaskIndex } from '../lib/tools/task-source.js';
import { DEFAULTS } from '../lib/core/runtime-config.js';

const HERMES_ROOT = process.env.HERMES_ROOT || resolve(process.cwd());
const PROJECT_SLUG = process.env.HERMES_PROJECT_SLUG || DEFAULTS.PROJECT_SLUG;
const MONOREPO_ROOT = join(HERMES_ROOT, '..', PROJECT_SLUG);

function main() {
  const idx = getTaskIndex({ hermesRoot: HERMES_ROOT, monorepoRoot: MONOREPO_ROOT });
  const s = summarizeTaskIndex(idx);
  const lines: string[] = [];
  lines.push('# Project Task Index (generated)');
  lines.push('');
  lines.push(`Generated: ${new Date().toISOString()}`);
  lines.push(`Hermes tasks: ${idx.hermes.length} | Project tasks: ${idx.project.length} | ID collisions: ${idx.duplicates.length}`);
  lines.push('');
  lines.push('## Status summary');
  lines.push('');
  lines.push('| Layer | completed | in_progress | planned | cancelled | unknown |');
  lines.push('|---|---:|---:|---:|---:|---:|');
  lines.push(`| Hermes | ${s.hermes.completed} | ${s.hermes.in_progress} | ${s.hermes.planned} | ${s.hermes.cancelled} | ${s.hermes.unknown} |`);
  lines.push(`| Project | ${s.project.completed} | ${s.project.in_progress} | ${s.project.planned} | ${s.project.cancelled} | ${s.project.unknown} |`);
  lines.push('');
  lines.push('## Project active (in_progress + planned)');
  lines.push('');
  if (s.projectActive.length) {
    lines.push('| ID | Status | Recommend | Source |');
    lines.push('|---|---|---|---|');
    for (const r of s.projectActive) lines.push(`| ${r.id} | ${r.status} | ${r.recommended} | ${r.source} |`);
  } else {
    lines.push('_None._');
  }
  lines.push('');
  lines.push('## Project dangling (no status.txt/spec)');
  lines.push('');
  if (s.projectDangling.length) {
    for (const r of s.projectDangling) lines.push(`- ${r.id} (${r.source}) → recommend: ${r.recommended}`);
  } else {
    lines.push('_None._');
  }
  lines.push('');
  if (idx.duplicates.length) {
    lines.push('## ID collisions (disambiguate before action)');
    lines.push('');
    for (const d of idx.duplicates) lines.push(`- ${d.id}: ${d.layers.join(' vs ')}`);
    lines.push('');
  }
  lines.push('## Posture');
  lines.push('');
  lines.push('Hermes = asisten. Mapping/analisis read-only. Tidak ada eksekusi tanpa persetujuan PM.');

  const out = join(HERMES_ROOT, 'projects', PROJECT_SLUG, 'PROJECT_TASK_INDEX.md');
  writeFileSync(out, lines.join('\n') + '\n');
  console.log(`Wrote ${out}`);
  console.log(`Hermes=${idx.hermes.length} Project=${idx.project.length} active=${s.projectActive.length} dangling=${s.projectDangling.length} dup=${idx.duplicates.length}`);
}

main();
