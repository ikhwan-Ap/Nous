import 'dotenv/config';
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import pg from 'pg';
import { DEFAULTS } from '../lib/core/runtime-config.js';

const { Client } = pg;
const sqlPath = join(process.cwd(), 'architecture', 'db', 'nous_v2_assistant.sql');
const reportPath = join(process.cwd(), 'projects', DEFAULTS.PROJECT_SLUG, 'nous_v2_assistant_migration_report.json');

if (!process.env.NOUS_DATABASE_URL) throw new Error('Missing NOUS_DATABASE_URL');

const client = new Client({ connectionString: process.env.NOUS_DATABASE_URL });
await client.connect();

try {
  const sql = readFileSync(sqlPath, 'utf8');
  await client.query('BEGIN');
  await client.query(sql);
  await client.query('COMMIT');
  const tables = await client.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('assistant_knowledge', 'assistant_feedback') ORDER BY table_name`,
  );
  const report = {
    status: tables.rows.length === 2 ? 'NOUS_V2_ASSISTANT_MIGRATION_PASS' : 'NOUS_V2_ASSISTANT_MIGRATION_FAIL',
    generatedAt: new Date().toISOString(),
    tables: tables.rows.map((row) => row.table_name),
  };
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(report, null, 2));
} catch (err) {
  await client.query('ROLLBACK').catch(() => undefined);
  throw err;
} finally {
  await client.end();
}
