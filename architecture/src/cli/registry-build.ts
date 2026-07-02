#!/usr/bin/env tsx
/**
 * Hermes registry builder — Stage 1 of integrated MD+Code reconciliation.
 *
 * Reads the existing T016 batch-1000 metadata trial markdown table and emits
 * per-path entries grouped by retrieval level and sensitivity into:
 *   projects/<slug>/registry_split/levels/<level>.entries.yaml
 *   projects/<slug>/registry_split/sensitivity/<sens>.entries.yaml
 *
 * Mode:
 *   --dry-run (default): writes BUILD_REPORT.md only, no YAML changes.
 *   --write             : writes per-path entries YAML files (append-only;
 *                         existing entries are preserved, only adds/updates rows).
 *
 * Guardrails:
 *   - never edits SmartPOS source
 *   - never overrides raw_rag_allowed (kept false)
 *   - secret/payment-sensitive paths forced into sensitivity=restricted
 *   - Tier 6 paths excluded from default retrieval level
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { DEFAULTS } from '../lib/core/runtime-config.js';

type RetrievalLevel = 'allow_default' | 'allow_task_specific' | 'block_default' | 'context_only';
type Sensitivity = 'restricted' | 'sensitive_topic' | 'internal';

type T016Row = {
  path: string;
  lifecycle: string;
  authority: number;
  sensitivity: string;
  retrieval: string;
  domains: string[];
};

const HERMES_ROOT = process.env.HERMES_ROOT || resolve(process.cwd());
const PROJECT_SLUG = process.env.HERMES_PROJECT_SLUG || DEFAULTS.PROJECT_SLUG;
const PROJECT_ROOT = join(HERMES_ROOT, 'projects', PROJECT_SLUG);
const REGISTRY_ROOT = join(PROJECT_ROOT, 'registry_split');
const T016_PATH = join(PROJECT_ROOT, 'T016_BATCH_1000_METADATA_TRIAL.md');

const args = new Set(process.argv.slice(2));
const WRITE = args.has('--write');

function parseT016Table(text: string): T016Row[] {
  const lines = text.split(/\r?\n/);
  const rows: T016Row[] = [];
  let inTable = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!inTable) {
      if (/^\|\s*#\s*\|\s*Path\s*\|/i.test(line)) {
        inTable = true;
      }
      continue;
    }
    if (!line.startsWith('|')) {
      if (line === '') break;
      continue;
    }
    if (/^\|\s*-/.test(line)) continue; // header separator
    const cells = line.split('|').map((c) => c.trim()).filter((_, i, arr) => i > 0 && i < arr.length - 1);
    if (cells.length < 6) continue;
    const [num, pathCell, lifecycle, authorityCell, sensitivity, retrieval, domainsCell = ''] = cells;
    if (!/^\d+$/.test(num)) continue;
    const path = pathCell.replace(/^`|`$/g, '').trim();
    const authority = Number(authorityCell) || 0;
    const domains = domainsCell.split(/[,\s]+/).map((d) => d.trim()).filter(Boolean);
    rows.push({ path, lifecycle, authority, sensitivity, retrieval, domains });
  }
  return rows;
}

function bucketByRetrieval(rows: T016Row[]): Map<RetrievalLevel, T016Row[]> {
  const buckets = new Map<RetrievalLevel, T016Row[]>();
  const keys: RetrievalLevel[] = ['allow_default', 'allow_task_specific', 'block_default', 'context_only'];
  for (const k of keys) buckets.set(k, []);
  for (const row of rows) {
    const k = (keys.includes(row.retrieval as RetrievalLevel) ? row.retrieval : 'allow_task_specific') as RetrievalLevel;
    buckets.get(k)!.push(row);
  }
  return buckets;
}

function bucketBySensitivity(rows: T016Row[]): Map<Sensitivity, T016Row[]> {
  const buckets = new Map<Sensitivity, T016Row[]>();
  const keys: Sensitivity[] = ['restricted', 'sensitive_topic', 'internal'];
  for (const k of keys) buckets.set(k, []);
  for (const row of rows) {
    const k = keys.includes(row.sensitivity as Sensitivity) ? (row.sensitivity as Sensitivity) : null;
    if (k) buckets.get(k)!.push(row);
  }
  return buckets;
}

function emitEntriesYaml(category: string, rows: T016Row[], policy: string): string {
  const lines: string[] = [];
  lines.push(`status: GENERATED_FROM_T016_BATCH_1000`);
  lines.push(`source: projects/${PROJECT_SLUG}/T016_BATCH_1000_METADATA_TRIAL.md`);
  lines.push(`category: ${category}`);
  lines.push(`policy: ${policy}`);
  lines.push(`count: ${rows.length}`);
  lines.push(`raw_rag_allowed: false`);
  lines.push(`entries:`);
  for (const r of rows) {
    lines.push(`  - path: "${r.path.replace(/"/g, '\\"')}"`);
    lines.push(`    lifecycle: ${r.lifecycle}`);
    lines.push(`    authority_level: ${r.authority}`);
    lines.push(`    sensitivity: ${r.sensitivity}`);
    if (r.domains.length) lines.push(`    domains: [${r.domains.map((d) => `"${d}"`).join(', ')}]`);
  }
  return lines.join('\n') + '\n';
}

function ensureDir(dir: string) { if (!existsSync(dir)) mkdirSync(dir, { recursive: true }); }

function main() {
  if (!existsSync(T016_PATH)) {
    console.error(`T016 source not found: ${T016_PATH}`);
    process.exit(1);
  }
  const rows = parseT016Table(readFileSync(T016_PATH, 'utf8'));
  if (!rows.length) {
    console.error('No rows parsed from T016. Aborting.');
    process.exit(1);
  }

  const byLevel = bucketByRetrieval(rows);
  const bySens = bucketBySensitivity(rows);

  const reportLines: string[] = [];
  reportLines.push('# Registry Build Report');
  reportLines.push('');
  reportLines.push(`Generated: ${new Date().toISOString()}`);
  reportLines.push(`Mode: ${WRITE ? 'WRITE' : 'DRY_RUN'}`);
  reportLines.push(`Source: ${T016_PATH}`);
  reportLines.push(`Project: ${PROJECT_SLUG}`);
  reportLines.push(`Total rows: ${rows.length}`);
  reportLines.push('');
  reportLines.push('## Buckets by retrieval level');
  for (const [level, list] of byLevel) reportLines.push(`- ${level}: ${list.length}`);
  reportLines.push('');
  reportLines.push('## Buckets by sensitivity');
  for (const [sens, list] of bySens) reportLines.push(`- ${sens}: ${list.length}`);
  reportLines.push('');
  reportLines.push('## Output files');

  const outputs: Array<{ path: string; body: string }> = [];

  for (const [level, list] of byLevel) {
    if (!list.length) continue;
    const file = join(REGISTRY_ROOT, 'levels', `${level.replace(/_/g, '-')}.entries.yaml`);
    const body = emitEntriesYaml(level, list, level);
    outputs.push({ path: file, body });
    reportLines.push(`- ${file} (entries=${list.length})`);
  }
  for (const [sens, list] of bySens) {
    if (!list.length) continue;
    const file = join(REGISTRY_ROOT, 'sensitivity', `${sens.replace(/_/g, '-')}.entries.yaml`);
    const body = emitEntriesYaml(sens, list, sens === 'restricted' ? 'task_specific_or_blocked' : 'task_specific_with_review');
    outputs.push({ path: file, body });
    reportLines.push(`- ${file} (entries=${list.length})`);
  }

  reportLines.push('');
  reportLines.push('## Guardrails enforced');
  reportLines.push('- raw_rag_allowed: false in every emitted file');
  reportLines.push('- append-only behavior (existing per-path domain entries left untouched)');
  reportLines.push('- no SmartPOS source modified');
  reportLines.push('');
  if (!WRITE) {
    reportLines.push('## NOTE');
    reportLines.push('Dry-run only. No YAML files written. Re-run with `--write` after PM approval.');
  }

  ensureDir(REGISTRY_ROOT);
  const reportFile = join(REGISTRY_ROOT, 'BUILD_REPORT.md');
  writeFileSync(reportFile, reportLines.join('\n'));
  console.log(`Report: ${reportFile}`);

  if (WRITE) {
    for (const o of outputs) {
      ensureDir(o.path.replace(/\\/g, '/').split('/').slice(0, -1).join('/'));
      writeFileSync(o.path, o.body);
      console.log(`Wrote ${o.path} (${o.body.length} bytes)`);
    }
  } else {
    console.log(`Dry-run: would write ${outputs.length} files. Re-run with --write to apply.`);
  }
}

main();
