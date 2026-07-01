const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');

const sqlPath = path.join(__dirname, '..', 'db', 'migrations', '2026-06-25_advisor_job_persistence.sql');
const sql = fs.readFileSync(sqlPath, 'utf8');

const pool = new Pool({
  connectionString: process.env.HERMES_DATABASE_URL || 'postgresql://postgres:password@localhost:5432/hermes_dev',
  max: 1,
});

(async () => {
  try {
    await pool.query(sql);
    console.log('Migration OK');
    // Verify tables exist
    const tables = await pool.query("SELECT tablename FROM pg_tables WHERE tablename IN ('advisor_jobs', 'advisor_stages')");
    console.log('Tables created:', tables.rows.map(r => r.tablename).join(', '));
    // Verify stage_index column
    const cols = await pool.query("SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'advisor_stages' AND column_name = 'stage_index'");
    console.log('stage_index column:', cols.rows[0] || 'NOT FOUND');
    // Verify status column on advisor_jobs
    const jobCols = await pool.query("SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'advisor_jobs' AND column_name = 'status'");
    console.log('advisor_jobs.status column:', jobCols.rows[0] || 'NOT FOUND');
  } catch (e) {
    console.error('Migration FAIL:', e.message);
  } finally {
    await pool.end();
  }
})();