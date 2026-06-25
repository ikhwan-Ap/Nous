// SmartPOS-specific historical/eval script. Not generic Hermes runtime.
import 'dotenv/config';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { z } from 'zod';
import { storeMetadataKnowledge, classifyDomain, type MemoryDeps } from '../lib/memory.js';

const env = z.object({
  HERMES_ROOT: z.string().min(1).default(process.cwd()),
  HERMES_DATABASE_URL: z.string().min(1),
  HERMES_PROJECT_SLUG: z.string().min(1).default('my-monorepo'),
}).parse(process.env);

type Batch1Entry = { path: string; tier: number; sensitivity: string; lifecycle?: string; content?: string };
type Batch1Report = { embedded: Batch1Entry[]; blocked?: string[] };

const argDomain = (process.argv.find((a) => a.startsWith('--domain=')) || '--domain=stock').split('=')[1];
const limit = Number((process.argv.find((a) => a.startsWith('--limit=')) || '--limit=5').split('=')[1]) || 5;
const write = process.argv.includes('--commit');
const SNIPPET_CHARS = 600;

// Guard: refuse to ingest content that looks like it carries secrets.
const SECRET_RE = /(api[_-]?key|secret|password|passwd|token\s*[:=]|private[_-]?key|BEGIN (RSA|OPENSSH|PRIVATE))/i;

function snippet(content: string): string {
  return content.replace(/```[\s\S]*?```/g, ' ').replace(/\s+/g, ' ').trim().slice(0, SNIPPET_CHARS);
}

async function main(): Promise<void> {
  const reportPath = join(env.HERMES_ROOT, 'projects', env.HERMES_PROJECT_SLUG, 'rag_batch_1', 'batch_1_pipeline_report.json');
  if (!existsSync(reportPath)) { console.error('batch_1 report not found'); process.exit(2); }
  const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Batch1Report;

  const deps: MemoryDeps = { databaseUrl: env.HERMES_DATABASE_URL, projectSlug: env.HERMES_PROJECT_SLUG, topic: 'project', allowUnknownFallback: true };

  const candidates = report.embedded.filter((e) => {
    if (!e.content) return false;
    if (SECRET_RE.test(e.content)) return false;            // guard: skip secret-bearing
    if (e.tier > 5) return false;                            // tier 6 excluded
    const dom = classifyDomain((e.path + ' ' + e.content).slice(0, 2000));
    return dom === argDomain;
  });

  const selected = candidates.slice(0, limit);
  let inserted = 0;
  const skippedSecret = report.embedded.filter((e) => e.content && SECRET_RE.test(e.content)).length;

  for (const entry of selected) {
    const text = snippet(entry.content || '');
    if (!text) continue;
    const answer = [
      `Sample konten (${argDomain}) dari ${entry.path}`,
      `Tier: T${entry.tier} | Sensitivity: ${entry.sensitivity}`,
      '',
      text,
      '',
      'Sumber: raw sample (authority-filtered, snippet terbatas). Bukan canonical; PM gate tetap berlaku.',
    ].join('\n');
    if (write) {
      await storeMetadataKnowledge(deps, {
        question: `sample konten ${argDomain}: ${entry.path}`,
        answer,
        topic: argDomain,
        domain: argDomain,
        confidence: 58,
        trustLabel: 'raw_sample',
        conversationTopic: 'project',
      });
      inserted += 1;
    }
  }

  console.log(JSON.stringify({
    status: write ? 'RAW_SAMPLE_INGESTED' : 'RAW_SAMPLE_DRY_RUN',
    note: write ? 'stored to assistant_knowledge as raw_sample (tier below curated/metadata)' : 'dry-run: no DB write. add --commit to store.',
    domain: argDomain,
    limit,
    candidates: candidates.length,
    selected: selected.length,
    inserted,
    skippedSecretBearing: skippedSecret,
    rawFullRagBlocked: true,
  }, null, 2));
  process.exit(0);
}

await main();
