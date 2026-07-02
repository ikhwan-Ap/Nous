import 'dotenv/config';
import pg from 'pg';

const { Client } = pg;
const sql = process.argv.slice(2).join(' ').trim();
if (!sql) {
  console.error('Usage: npm run hermes:v2:sql -- "SELECT * FROM assistant_knowledge LIMIT 5"');
  process.exit(2);
}

if (!process.env.HERMES_DATABASE_URL) {
  console.error('HERMES_DATABASE_URL not set');
  process.exit(2);
}

const allowWrite = process.env.HERMES_V2_SQL_ALLOW_WRITE === 'true';

const withoutTrailingSemicolon = sql.replace(/;\s*$/, '');
if (/;/.test(withoutTrailingSemicolon)) {
  console.error('Multi-statement SQL is blocked. Run a single statement only.');
  process.exit(3);
}

const READ_ONLY_PREFIX = /^\s*(select|with|explain|show|table|values)\b/i;
const isReadOnly = READ_ONLY_PREFIX.test(sql);

if (!isReadOnly && !allowWrite) {
  console.error('Only read-only queries (SELECT/WITH/EXPLAIN/SHOW/TABLE/VALUES) are allowed. Set HERMES_V2_SQL_ALLOW_WRITE=true to run a single mutation.');
  process.exit(3);
}

const client = new Client({ connectionString: process.env.HERMES_DATABASE_URL });
await client.connect();
try {
  if (isReadOnly && !allowWrite) {
    await client.query('BEGIN TRANSACTION READ ONLY');
  }
  const result = await client.query(sql);
  if (isReadOnly && !allowWrite) {
    await client.query('COMMIT');
  }
  if (result.rows.length === 0) {
    console.log('(0 rows)');
  } else {
    console.table(result.rows);
  }
  console.log(`(${result.rows.length} row${result.rows.length === 1 ? '' : 's'})`);
} catch (err) {
  if (isReadOnly && !allowWrite) {
    await client.query('ROLLBACK').catch(() => undefined);
  }
  console.error('SQL error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
} finally {
  await client.end();
}
