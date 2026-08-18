import 'dotenv/config';
import { z } from 'zod';
import { memoryStats, formatMemoryStats, pruneMemory } from '../lib/conversation/memory.js';
import { DEFAULTS } from '../lib/core/runtime-config.js';

const env = z.object({
  NOUS_DATABASE_URL: z.string().optional().default(''),
  NOUS_PROJECT_SLUG: z.string().min(1).default(DEFAULTS.PROJECT_SLUG),
}).parse(process.env);

const args = process.argv.slice(2);
const jsonMode = args.includes('--json');
const pruneMode = args.includes('--prune');
const topicFilter = args.find((arg) => !arg.startsWith('-'));
const limitArg = args.find((arg) => arg.startsWith('--limit='));
const limit = limitArg ? Number(limitArg.split('=')[1]) : 8;
const deps = { databaseUrl: env.NOUS_DATABASE_URL, projectSlug: env.NOUS_PROJECT_SLUG };

if (pruneMode) {
  const result = await pruneMemory(deps, {});
  console.log(JSON.stringify({ status: 'NOUS_V2_MEMORY_PRUNED', result }, null, 2));
} else {
  const stats = await memoryStats(deps, { limit, topicFilter });
  if (jsonMode) {
    console.log(JSON.stringify(stats, null, 2));
  } else {
    console.log(formatMemoryStats(stats, env.NOUS_PROJECT_SLUG));
  }
}
