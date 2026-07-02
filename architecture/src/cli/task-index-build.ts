#!/usr/bin/env tsx
/**
 * Generate SMARTPOS_TASK_INDEX.md snapshot from the task-source resolver.
 * Read-only. No SmartPOS source mutation.
 *
 * Usage: tsx architecture/scripts/hermes/task-index-build.ts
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
  lines.push('# SmartPOS Task Index (generated)');
  lines.push('');
  lines.push(`Generated: ${new Date().toISOString()}`);
  lines.push(`Hermes tasks: ${idx.hermes.length} | SmartPOS tasks: ${idx.smartpos.length} | ID collisions: ${idx.duplicates.length}`);
  lines.push('');
  lines.push('## Status summary');
  lines.push('');
  lines.push('| Layer | completed | in_progress | planned | cancelled | unknown |');
  lines.push('|---|---:|---:|---:|---:|---:|');
  lines.push(`| Hermes | ${s.hermes.completed} | ${s.hermes.in_progress} | ${s.hermes.planned} | ${s.hermes.cancelled} | ${s.hermes.unknown} |`);
  lines.push(`| SmartPOS | ${s.smartpos.completed} | ${s.smartpos.in_progress} | ${s.smartpos.planned} | ${s.smartpos.cancelled} | ${s.smartpos.unknown} |`);
  lines.push('');
  lines.push('## SmartPOS active (in_progress + planned)');
  lines.push('');
  if (s.smartposActive.length) {
    lines.push('| ID | Status | Recommend | Source |');
    lines.push('|---|---|---|---|');
    for (const r of s.smartposActive) lines.push(`| ${r.id} | ${r.status} | ${r.recommended} | ${r.source} |`);
  } else {
    lines.push('_None._');
  }
  lines.push('');
  lines.push('## SmartPOS dangling (no status.txt/spec)');
  lines.push('');
  if (s.smartposDangling.length) {
    for (const r of s.smartposDangling) lines.push(`- ${r.id} (${r.source}) → recommend: ${r.recommended}`);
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
  lines.push('Sumber kebenaran status: `final_agent/tasks/<dir>/status.txt`. TASK_LEDGER = task framework Hermes.');

  const out = join(HERMES_ROOT, 'projects', PROJECT_SLUG, 'SMARTPOS_TASK_INDEX.md');
  writeFileSync(out, lines.join('\n') + '\n');
  console.log(`Wrote ${out}`);
  console.log(`Hermes=${idx.hermes.length} SmartPOS=${idx.smartpos.length} active=${s.smartposActive.length} dangling=${s.smartposDangling.length} dup=${idx.duplicates.length}`);
}

main();
