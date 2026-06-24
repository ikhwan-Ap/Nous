import { runSecurityAudit } from '../architecture/scripts/hermes/security-audit.js';

const result = runSecurityAudit();
console.log(JSON.stringify(result, null, 2));
if (!result.ok) process.exit(1);
