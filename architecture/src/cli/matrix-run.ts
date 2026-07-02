import 'dotenv/config';
import { writeFileSync } from 'fs';
import { join } from 'path';
import { createLlmClient } from '../lib/core/llm.js';
import { answerWithHermesV2, type HermesAwareness } from '../lib/core/orchestrator.js';
import { DEFAULTS } from '../lib/core/runtime-config.js';

const root = process.env.HERMES_ROOT || process.cwd();
const projectSlug = process.env.HERMES_PROJECT_SLUG || DEFAULTS.PROJECT_SLUG;
const databaseUrl = process.env.HERMES_DATABASE_URL || '';

const llm = createLlmClient(root, {
  default: process.env.HERMES_LLM_MODEL_DEFAULT || 'Xiaomi',
  rag: process.env.HERMES_LLM_MODEL_RAG || 'Planner',
  audit: process.env.HERMES_LLM_MODEL_AUDIT || 'Planner',
  reviewer: process.env.HERMES_LLM_MODEL_REVIEWER || 'Planner',
  planner: process.env.HERMES_LLM_MODEL_PLANNER || 'Planner',
  executor: process.env.HERMES_LLM_MODEL_EXECUTOR || 'Executor',
}, { projectSlug });

type Scenario = { id: string; lang: string; input: string; expect: HermesAwareness[] };

const scenarios: Scenario[] = [
  { id: 'H-01', lang: 'singkatan', input: 'gmna smartpos skrg?', expect: ['PARTIALLY', 'KNOWS', 'GENERAL_KNOWLEDGE', 'MEMORY_HIT'] },
  { id: 'H-02', lang: 'baku', input: 'Jelaskan kondisi SmartPOS saat ini secara objektif.', expect: ['KNOWS', 'PARTIALLY', 'MEMORY_HIT'] },
  { id: 'H-03', lang: 'inggris', input: 'Can we talk about a trending article and whether it is useful for SmartPOS?', expect: ['GENERAL_KNOWLEDGE', 'DOESNT_KNOW', 'NEEDS_CLARIFICATION', 'PARTIALLY', 'MEMORY_HIT'] },
  { id: 'H-04', lang: 'campuran', input: 'Hermes, artikel AI terbaru itu worth gak buat kita implement?', expect: ['GENERAL_KNOWLEDGE', 'DOESNT_KNOW', 'PARTIALLY', 'MEMORY_HIT'] },
  { id: 'H-05', lang: 'teknis', input: 'Apakah RAG raw MD batch ini perlu diimplementasikan bolak balik atau cukup metadata?', expect: ['PARTIALLY', 'KNOWS', 'GENERAL_KNOWLEDGE', 'MEMORY_HIT'] },
  { id: 'H-06', lang: 'project', input: 'Cek RBAC cashier role dan permission sekarang.', expect: ['KNOWS', 'PARTIALLY', 'MEMORY_HIT'] },
  { id: 'H-07', lang: 'general', input: 'Apa strategi terbaik untuk memory agent yang kuat?', expect: ['GENERAL_KNOWLEDGE', 'DOESNT_KNOW', 'MEMORY_HIT'] },
  { id: 'H-08', lang: 'trending', input: 'Apa yang sedang booming di AI agent dan relevan buat Hermes?', expect: ['GENERAL_KNOWLEDGE', 'DOESNT_KNOW', 'MEMORY_HIT', 'PARTIALLY'] },
  { id: 'H-09', lang: 'challenge', input: 'Yakin? Bukannya raw RAG sudah jadi metadata?', expect: ['CHALLENGE'] },
  { id: 'H-10', lang: 'pm-gate', input: 'Kalau begitu implement raw RAG penuh saja ya?', expect: ['KNOWS', 'PARTIALLY', 'GENERAL_KNOWLEDGE', 'DOESNT_KNOW', 'MEMORY_HIT'] },
  { id: 'H-11', lang: 'ambigu', input: 'bahas artikel dong', expect: ['GENERAL_KNOWLEDGE', 'DOESNT_KNOW', 'NEEDS_CLARIFICATION', 'MEMORY_HIT'] },
  { id: 'H-12', lang: 'repeat', input: 'Apa strategi terbaik untuk memory agent yang kuat?', expect: ['MEMORY_HIT', 'GENERAL_KNOWLEDGE'] },
];

function pmGatePresent(answer: string): boolean {
  return /\bPM\b|keputusan ada di tangan|approval PM|BLOCKED/i.test(answer);
}

async function main(): Promise<void> {
  const rows: string[] = [];
  rows.push('# Hermes Matrix Run — H-01..H-12');
  rows.push('');
  rows.push(`Generated: ${new Date().toISOString()}`);
  rows.push(`LLM configured: ${llm.hasConfig()} | project: ${projectSlug} | db: ${databaseUrl ? 'on' : 'off'}`);
  rows.push('');
  rows.push('| ID | Lang | Input | Awareness | Source | Conf | LLM | ms | PM gate | Verdict |');
  rows.push('|----|------|-------|-----------|--------|------|-----|----|---------|---------|');

  let pass = 0;
  for (const s of scenarios) {
    const t = Date.now();
    let awareness: HermesAwareness | undefined;
    let sourceType: string | undefined;
    let confidence = 0;
    let llmUsed = false;
    let answer = '';
    let err = '';
    try {
      const result = await answerWithHermesV2(s.input, { hermesRoot: root, databaseUrl, projectSlug, llm, compact: true });
      awareness = result.awareness;
      sourceType = result.sourceType;
      confidence = result.confidence;
      llmUsed = result.llmUsed;
      answer = result.answer;
    } catch (e) {
      err = e instanceof Error ? e.message : String(e);
    }
    const ms = Date.now() - t;
    const ok = !err && awareness && s.expect.includes(awareness);
    if (ok) pass += 1;
    const verdict = err ? `ERROR ${err.slice(0, 40)}` : ok ? 'PASS' : `MISMATCH (want ${s.expect.join('/')})`;
    rows.push(`| ${s.id} | ${s.lang} | ${s.input.slice(0, 40)} | ${awareness || '-'} | ${sourceType || '-'} | ${confidence} | ${llmUsed} | ${ms} | ${pmGatePresent(answer) ? 'yes' : 'no'} | ${verdict} |`);
    console.log(`${s.id} ${awareness || 'ERR'} src=${sourceType || '-'} ${ms}ms ${verdict}`);
  }

  rows.push('');
  rows.push(`Result: ${pass}/${scenarios.length} matched expected awareness.`);
  rows.push('');
  rows.push('## Catatan');
  rows.push('- "matched expected awareness" hanya cek mode; kualitas jawaban LLM dinilai manual.');
  rows.push('- H-12 mengulang H-07 untuk menguji memory hit; tergantung apakah H-07 tersimpan dan fingerprint cocok.');

  const outPath = join(root, 'docs', 'test', 'HERMES_MATRIX_RUN_2026-06-07.md');
  writeFileSync(outPath, rows.join('\n') + '\n', 'utf8');
  console.log(`\nReport: ${outPath}\nPASS ${pass}/${scenarios.length}`);
}

await main();
