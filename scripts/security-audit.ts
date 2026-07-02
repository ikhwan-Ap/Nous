import { runSecurityAudit } from '../architecture/scripts/hermes/cli/security-audit.js';

const result = runSecurityAudit();
console.log(JSON.stringify(result, null, 2));
if (!result.ok) process.exit(1);
