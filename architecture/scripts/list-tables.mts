import pg from 'pg';
const dbUrl = process.env.HERMES_DATABASE_URL;
if (!dbUrl) { console.log('NO_DB_URL'); process.exit(0); }
const pool = new pg.Pool({ connectionString: dbUrl, max: 1 });
const client = await pool.connect();
try {
  const proj = await client.query(`SELECT id, slug, name FROM projects WHERE slug = 'my-monorepo'`);
  if (proj.rows.length === 0) { console.log('my-monorepo not found in projects table'); process.exit(0); }
  console.log('Project:', JSON.stringify(proj.rows[0]));
  const topics = await client.query(`SELECT topic, label, authority, boot_allowlist FROM project_topic_sources WHERE project_id = $1 ORDER BY topic`, [proj.rows[0].id]);
  console.log(`\nTopics (${topics.rows.length}):`);
  for (const t of topics.rows) {
    console.log(`  ${t.topic}: ${t.label} | authority: ${JSON.stringify(t.authority)} | allowlist: ${JSON.stringify(t.boot_allowlist)}`);
  }
} finally {
  client.release();
  await pool.end();
}
