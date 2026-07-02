import 'dotenv/config';
import { z } from 'zod';
import { syncDecisionRationale } from '../lib/reporting/decision-rationale.js';

const env = z.object({
  HERMES_ROOT: z.string().min(1).default(process.cwd()),
}).parse(process.env);

const write = process.argv.includes('--commit');
const { result } = syncDecisionRationale(env.HERMES_ROOT, { write });
console.log(JSON.stringify({
  status: write ? 'DECISION_RATIONALE_SYNCED' : 'DECISION_RATIONALE_DRY_RUN',
  written: write,
  ...result,
}, null, 2));
