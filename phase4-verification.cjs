const fs = require('fs');
const c = fs.readFileSync('PHASE_4_RISK_POLICY_MATRIX_DRAFT.md','utf8');
const notifLine = c.split('\n').find(l => l.includes('P-008'));
const tests = [
  {id:'pm_pending',ok:c.includes('PM_PENDING')},
  {id:'phase4_not_enabled',ok:c.includes('NOT_ENABLED')},
  {id:'auto_fix_blocked',ok:c.includes('AUTO_FIX: BLOCKED')},
  {id:'raw_rag_blocked_head',ok:c.includes('RAW_RAG: BLOCKED')},
  {id:'postgres_blocked',ok:c.includes('POSTGRES_RAW_CANONICAL: BLOCKED')},
  {id:'no_auto_execute',ok:c.includes('TANPA auto-execute')},
  {id:'no_production_db',ok:c.includes('NO production DB')},
  {id:'no_production_seed',ok:c.includes('NO production seed')},
  {id:'no_write_app_state',ok:c.includes('NO write to app state')},
  {id:'test_db_only',ok:c.includes('test database only')},
  {id:'notif_high',ok:notifLine && notifLine.includes('high')},
  {id:'policies_13',ok:(c.match(/\| P-\d+ \|/g)||[]).length>=13},
  {id:'read_only_risk_brain',ok:c.includes('Read-only Risk Brain')},
  {id:'p013_sandbox',ok:c.includes('P-013')}
];
const passed = tests.filter(t=>t.ok);
console.log(JSON.stringify({total:tests.length,passed:passed.length,failed:tests.length-passed.length,checks:tests},null,2));