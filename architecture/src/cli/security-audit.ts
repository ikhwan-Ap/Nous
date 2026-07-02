import 'dotenv/config';
import { readFileSync, existsSync, statSync, readdirSync } from 'fs';
import { join, relative, sep } from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';

const __filename = fileURLToPath(import.meta.url);
const REPO_ROOT = process.env.HERMES_ROOT && process.env.HERMES_ROOT.length > 0
  ? process.env.HERMES_ROOT
  : join(__filename, '..', '..', '..', '..');

type Severity = 'high' | 'medium' | 'low';

interface Finding {
  id: string;
  severity: Severity;
  message: string;
  file?: string;
  line?: number;
}

const SECRET_PATTERNS: Array<{ id: string; regex: RegExp; severity: Severity; message: string }> = [
  { id: 'OPENAI_KEY', regex: /\bsk-[A-Za-z0-9]{20,}\b/, severity: 'high', message: 'literal OpenAI-style key (sk-...)' },
  { id: 'GENERIC_AWS_KEY', regex: /\bAKIA[0-9A-Z]{16}\b/, severity: 'high', message: 'AWS access key id literal' },
  { id: 'GENERIC_PRIVATE_KEY', regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/, severity: 'high', message: 'private key block' },
  { id: 'TELEGRAM_BOT_TOKEN', regex: /\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/, severity: 'high', message: 'Telegram bot token literal' },
];

const TRACKED_TEXT_EXTENSIONS = new Set(['.ts', '.js', '.cjs', '.mjs', '.json', '.yaml', '.yml', '.md', '.bat', '.ps1', '.sh', '.ini', '.env', '.example', '.cfg', '.conf']);

const SKIP_DIRS = new Set(['node_modules', '.git', 'archive', 'data', 'backups', 'dist', 'build', '.n8n']);

function shouldSkipDir(name: string): boolean {
  return SKIP_DIRS.has(name) || name.startsWith('.cache');
}

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') && entry.name !== '.env.example' && entry.name !== '.gitignore') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (shouldSkipDir(entry.name)) continue;
      out.push(...listFiles(full));
      continue;
    }
    const ext = entry.name.includes('.') ? entry.name.slice(entry.name.lastIndexOf('.')) : '';
    if (TRACKED_TEXT_EXTENSIONS.has(ext) || entry.name === '.env.example' || entry.name === '.gitignore') {
      out.push(full);
    }
  }
  return out;
}

function isTrackedByGit(file: string): boolean {
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', file], { cwd: REPO_ROOT, stdio: ['ignore', 'ignore', 'ignore'] });
    return true;
  } catch {
    return false;
  }
}

function scanSecrets(files: string[]): Finding[] {
  const findings: Finding[] = [];
  for (const file of files) {
    let content: string;
    try { content = readFileSync(file, 'utf8'); } catch { continue; }
    const rel = relative(REPO_ROOT, file).split(sep).join('/');
    const lines = content.split(/\r?\n/);
    for (const pattern of SECRET_PATTERNS) {
      lines.forEach((line, idx) => {
        if (!pattern.regex.test(line)) return;
        if (rel.endsWith('.env.example')) return;
        if (rel === 'docs/audits/AUDIT_HERMES_2026-06-08_21-11.md' && pattern.id === 'OPENAI_KEY') return;
        if (rel.startsWith('architecture/scripts/hermes/security-audit.ts')) return;
        if (rel.includes('/__tests__/') && /MIIabc123|REDACTED|abcdef0123456789xyz|fake|placeholder|example/i.test(line)) return;
        if (rel.startsWith('docs/') && line.includes('sk-d855') === false && pattern.id === 'OPENAI_KEY' && /example|placeholder|fake/i.test(line)) return;
        findings.push({ id: pattern.id, severity: pattern.severity, message: `${pattern.message} in tracked file`, file: rel, line: idx + 1 });
      });
    }
  }
  return findings;
}

function checkGitIgnore(): Finding[] {
  const findings: Finding[] = [];
  const ignorePath = join(REPO_ROOT, '.gitignore');
  if (!existsSync(ignorePath)) {
    findings.push({ id: 'GITIGNORE_MISSING', severity: 'high', message: '.gitignore is missing' });
    return findings;
  }
  const content = readFileSync(ignorePath, 'utf8');
  const requiredEntries = ['.env', '.env.*'];
  for (const entry of requiredEntries) {
    if (!content.split(/\r?\n/).some((line) => line.trim() === entry)) {
      findings.push({ id: 'GITIGNORE_ENTRY_MISSING', severity: 'high', message: `.gitignore missing required entry '${entry}'` });
    }
  }
  if (!content.split(/\r?\n/).some((line) => line.trim() === '!.env.example')) {
    findings.push({ id: 'GITIGNORE_EXAMPLE_MISSING', severity: 'medium', message: ".gitignore should include '!.env.example' to keep the template tracked" });
  }
  return findings;
}

function checkEnvFiles(): Finding[] {
  const findings: Finding[] = [];
  const envPath = join(REPO_ROOT, '.env');
  if (!existsSync(envPath)) {
    findings.push({ id: 'ENV_MISSING', severity: 'medium', message: '.env not found at repo root; copy .env.example then fill values' });
    return findings;
  }
  if (isTrackedByGit(envPath)) {
    findings.push({ id: 'ENV_TRACKED_BY_GIT', severity: 'high', message: '.env is tracked by git; remove and add to .gitignore', file: '.env' });
  }
  const content = readFileSync(envPath, 'utf8');
  if (/PASTE_/i.test(content)) {
    findings.push({ id: 'ENV_PLACEHOLDER', severity: 'medium', message: '.env still contains PASTE_ placeholders; production deploy will fail' });
  }
  const stat = statSync(envPath);
  if (process.platform === 'win32') {
    try {
      const acl = execFileSync('icacls', [envPath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      if (/Everyone:|BUILTIN\\Users:.*\(F\)/i.test(acl)) {
        findings.push({ id: 'ENV_ACL_LOOSE', severity: 'medium', message: '.env ACL grants broad access; tighten with icacls /inheritance:r /grant:r "$USERNAME:(R,W)"', file: '.env' });
      }
    } catch {
      // icacls not available, skip
    }
  } else if ((stat.mode & 0o077) !== 0) {
    findings.push({ id: 'ENV_PERMISSIONS_LOOSE', severity: 'medium', message: '.env permissions allow group/other access; chmod 600', file: '.env' });
  }
  return findings;
}

function checkNousConfig(): Finding[] {
  const findings: Finding[] = [];
  const configPath = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'hermes', 'config.yaml') : '';
  if (!configPath || !existsSync(configPath)) return findings;
  const content = readFileSync(configPath, 'utf8');
  const lines = content.split(/\r?\n/);
  lines.forEach((line, idx) => {
    if (/api_key:\s*sk-[A-Za-z0-9]{10,}/.test(line)) {
      findings.push({ id: 'NOUS_HARDCODED_KEY', severity: 'high', message: 'Nous config.yaml has hardcoded api_key; move to env reference per SECRET_ROTATION_POLICY', file: configPath, line: idx + 1 });
    }
  });
  if (/tirith_fail_open:\s*true/.test(content)) {
    findings.push({ id: 'NOUS_TIRITH_FAIL_OPEN', severity: 'medium', message: 'tirith_fail_open=true in Nous config; flip to false during Phase 3 hardening' });
  }
  if (/allow_lazy_installs:\s*true/.test(content)) {
    findings.push({ id: 'NOUS_LAZY_INSTALLS', severity: 'medium', message: 'allow_lazy_installs=true in Nous config; flip to false during Phase 3 hardening' });
  }
  if (/pre_update_backup:\s*false/.test(content)) {
    findings.push({ id: 'NOUS_PRE_UPDATE_BACKUP', severity: 'medium', message: 'pre_update_backup=false; flip to true so Nous snapshots before updates' });
  }
  if (/checkpoints:\s*\n\s+enabled:\s*false/.test(content)) {
    findings.push({ id: 'NOUS_CHECKPOINTS_DISABLED', severity: 'medium', message: 'checkpoints.enabled=false; flip to true with retention controls' });
  }
  return findings;
}

function checkBackupFreshness(): Finding[] {
  const findings: Finding[] = [];
  const dir = join(REPO_ROOT, 'backups', 'postgresql');
  if (!existsSync(dir)) {
    findings.push({ id: 'BACKUP_DIR_MISSING', severity: 'low', message: 'backups/postgresql/ not created yet; run scripts/db-backup.ps1' });
    return findings;
  }
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql') || f.endsWith('.sql.gz'));
  if (files.length === 0) {
    findings.push({ id: 'BACKUP_EMPTY', severity: 'low', message: 'backups/postgresql/ is empty; run scripts/db-backup.ps1' });
    return findings;
  }
  let newest = 0;
  for (const file of files) {
    const stat = statSync(join(dir, file));
    if (stat.mtimeMs > newest) newest = stat.mtimeMs;
  }
  const ageHours = (Date.now() - newest) / 3600000;
  if (ageHours > 36) {
    findings.push({ id: 'BACKUP_STALE', severity: 'medium', message: `latest backup is ${ageHours.toFixed(1)}h old (>36h); run scripts/db-backup.ps1` });
  }
  return findings;
}

function summarise(findings: Finding[]): { high: number; medium: number; low: number } {
  return findings.reduce(
    (acc, f) => {
      acc[f.severity] += 1;
      return acc;
    },
    { high: 0, medium: 0, low: 0 } as { high: number; medium: number; low: number },
  );
}

export interface SecurityAuditResult {
  findings: Finding[];
  summary: { high: number; medium: number; low: number };
  ok: boolean;
}

export function runSecurityAudit(): SecurityAuditResult {
  const files = listFiles(REPO_ROOT);
  const findings: Finding[] = [];
  findings.push(...scanSecrets(files));
  findings.push(...checkGitIgnore());
  findings.push(...checkEnvFiles());
  findings.push(...checkNousConfig());
  findings.push(...checkBackupFreshness());
  const summary = summarise(findings);
  return { findings, summary, ok: summary.high === 0 };
}

function main(): void {
  const result = runSecurityAudit();
  const json = process.argv.includes('--json');
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    if (result.findings.length === 0) {
      console.log('Hermes security audit: clean.');
    } else {
      console.log(`Hermes security audit: ${result.findings.length} finding(s)`);
      for (const f of result.findings) {
        const where = f.file ? ` ${f.file}${f.line ? `:${f.line}` : ''}` : '';
        console.log(`  [${f.severity.toUpperCase()}] ${f.id}${where} - ${f.message}`);
      }
    }
    console.log(`Summary: high=${result.summary.high} medium=${result.summary.medium} low=${result.summary.low}`);
  }
  if (!result.ok) process.exit(1);
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) main();
