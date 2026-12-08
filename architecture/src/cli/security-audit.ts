import 'dotenv/config';
import { readFileSync, existsSync, statSync, readdirSync } from 'fs';
import { join, relative, sep } from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import { BARE_SECRET_DEFINITIONS } from '../lib/security/redaction.js';

const __filename = fileURLToPath(import.meta.url);
const DEFAULT_REPO_ROOT = join(__filename, '..', '..', '..', '..');

function resolveRepoRoot(rootOverride?: string): string {
  if (rootOverride && rootOverride.length > 0) return rootOverride;
  if (process.env.NOUS_ROOT && process.env.NOUS_ROOT.length > 0) return process.env.NOUS_ROOT;
  return DEFAULT_REPO_ROOT;
}

type Severity = 'high' | 'medium' | 'low';

export interface Finding {
  id: string;
  severity: Severity;
  message: string;
  file?: string;
  line?: number;
}

export interface SecretPattern {
  readonly id: string;
  readonly regex: RegExp;
  readonly severity: Severity;
  readonly message: string;
}

export const SECRET_PATTERNS: ReadonlyArray<Readonly<SecretPattern>> = Object.freeze(
  BARE_SECRET_DEFINITIONS.map((def) =>
    Object.freeze({
      id: def.id,
      regex: def.regex,
      severity: 'high' as const,
      message: def.message,
    }),
  ),
);

const SCAN_SECRET_PATTERNS = SECRET_PATTERNS.map((pattern) => ({
  ...pattern,
  globalRegex: new RegExp(
    pattern.regex.source,
    pattern.regex.flags.includes('g') ? pattern.regex.flags : `${pattern.regex.flags}g`,
  ),
}));

export const TRACKED_TEXT_EXTENSIONS = new Set([
  '.ts', '.js', '.cjs', '.mjs', '.json', '.yaml', '.yml', '.md',
  '.bat', '.ps1', '.sh', '.ini', '.env', '.example', '.cfg', '.conf',
  '.rs', '.toml',
]);

export const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'archive',
  'data',
  'backups',
  'dist',
  'build',
  '.n8n',
  '.nous',
  '.plan',
  '.review-scratch',
  '.vite',
  '.graphify',
  '.ruff_cache',
  '.mypy_cache',
  '.pytest_cache',
]);

const SKIP_RELATIVE_DIRS = new Set([
  'src-tauri/target',
  '.claude/worktrees',
]);

const TEST_PLACEHOLDER_RE =
  /MIIabc123|REDACTED|abcdef0123456789|abcdefghijklmnop|1234567890abcdef|1234567890123456|abc123def456|synthetic|testonly|sentinel|should-(?:not-appear|never-surface|strip|be-stripped)|never-surface|not-for-durable-storage|fake|placeholder|example/i;

const TEST_DB_URL_DUMMY_PASSWORD_RE =
  /^(?:p|pw|y|pass|password|<password>|secret|s3cretpass|supersecretpw|tok3n|hunter2|nous_acceptance_password|\$\{[^}]+\})$/i;

const DOC_DB_URL_PLACEHOLDER_RE =
  /^(?:password|<password>|\$\{[^}]+\})$/i;

const ACCEPTANCE_LOOPBACK_DB_URL =
  'postgresql://nous_acceptance:nous_acceptance_password@127.0.0.1:55433/nous_acceptance';

function shouldSkipDir(name: string): boolean {
  return SKIP_DIRS.has(name) || name.startsWith('.cache');
}

function listFiles(dir: string, repoRoot: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (shouldSkipDir(entry.name)) continue;
      const relDir = relative(repoRoot, full).split(sep).join('/');
      if (SKIP_RELATIVE_DIRS.has(relDir)) continue;
      out.push(...listFiles(full, repoRoot));
      continue;
    }
    if (!entry.isFile()) continue;
    if (entry.name === '.git' || entry.name.startsWith('.cache')) continue;
    if (
      (entry.name === '.env' || entry.name.startsWith('.env.'))
      && entry.name !== '.env.example'
      && !isTrackedByGit(full, repoRoot)
    ) {
      continue;
    }
    const ext = entry.name.includes('.') ? entry.name.slice(entry.name.lastIndexOf('.')) : '';
    if (TRACKED_TEXT_EXTENSIONS.has(ext) || entry.name === '.env.example' || entry.name === '.gitignore') {
      out.push(full);
    }
  }
  return out;
}

function isTrackedByGit(file: string, repoRoot: string): boolean {
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', file], { cwd: repoRoot, stdio: ['ignore', 'ignore', 'ignore'] });
    return true;
  } catch {
    return false;
  }
}

interface RustLexState {
  blockCommentDepth: number;
  rawStringHashes: number | null;
}

function countRustBraces(line: string, state: RustLexState): { opens: number; closes: number } {
  let opens = 0;
  let closes = 0;
  for (let i = 0; i < line.length; i += 1) {
    if (state.rawStringHashes !== null) {
      const closing = `"${'#'.repeat(state.rawStringHashes)}`;
      const endIdx = line.indexOf(closing, i);
      if (endIdx < 0) break;
      state.rawStringHashes = null;
      i = endIdx + closing.length - 1;
      continue;
    }
    const ch = line[i];
    const next = line[i + 1];
    if (state.blockCommentDepth > 0) {
      if (ch === '/' && next === '*') {
        state.blockCommentDepth += 1;
        i += 1;
      } else if (ch === '*' && next === '/') {
        state.blockCommentDepth -= 1;
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '/') break;
    if (ch === '/' && next === '*') {
      state.blockCommentDepth += 1;
      i += 1;
      continue;
    }
    const rawPrefixAllowed =
      i === 0
      || !/[A-Za-z0-9_]/.test(line[i - 1]!)
      || (line[i - 1] === 'b' && (i === 1 || !/[A-Za-z0-9_]/.test(line[i - 2]!)));
    if (ch === 'r' && rawPrefixAllowed) {
      let hashes = 0;
      let j = i + 1;
      while (j < line.length && line[j] === '#') {
        hashes += 1;
        j += 1;
      }
      if (j < line.length && line[j] === '"') {
        const closing = `"${'#'.repeat(hashes)}`;
        const endIdx = line.indexOf(closing, j + 1);
        if (endIdx >= 0) {
          i = endIdx + closing.length - 1;
          continue;
        }
        state.rawStringHashes = hashes;
        break;
      }
    }
    if (ch === '"') {
      i += 1;
      while (i < line.length) {
        if (line[i] === '\\') {
          i += 2;
          continue;
        }
        if (line[i] === '"') break;
        i += 1;
      }
      continue;
    }
    if (ch === "'") {
      if (next === '\\' && line[i + 3] === "'") {
        i += 3;
        continue;
      }
      if (line[i + 2] === "'") {
        i += 2;
        continue;
      }
    }
    if (ch === '{') opens += 1;
    else if (ch === '}') closes += 1;
  }
  return { opens, closes };
}

function computeRustCfgTestLines(lines: string[]): boolean[] {
  const result = new Array<boolean>(lines.length).fill(false);
  const lexState: RustLexState = { blockCommentDepth: 0, rawStringHashes: null };
  let pendingCfgTest = false;
  let cfgTestDepth = 0;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx]!;
    const braces = countRustBraces(line, lexState);
    if (cfgTestDepth > 0) {
      result[idx] = true;
      cfgTestDepth = Math.max(0, cfgTestDepth + braces.opens - braces.closes);
      continue;
    }
    if (/^\s*#\[cfg\(test\)\]\s*$/.test(line)) {
      pendingCfgTest = true;
      continue;
    }
    if (pendingCfgTest) {
      if (/^\s*(?:\/\/.*)?$/.test(line) || /^\s*#\[/.test(line)) {
        continue;
      }
      if (/^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+[A-Za-z_][A-Za-z0-9_]*\s*\{/.test(line)) {
        pendingCfgTest = false;
        result[idx] = true;
        cfgTestDepth = Math.max(0, braces.opens - braces.closes);
        continue;
      }
      pendingCfgTest = false;
    }
  }
  return result;
}

function extractDbUrlPassword(matchText: string): string | null {
  const schemeEnd = matchText.indexOf('://');
  if (schemeEnd < 0 || !matchText.endsWith('@')) return null;
  const userPass = matchText.slice(schemeEnd + 3, -1);
  const colonIdx = userPass.indexOf(':');
  if (colonIdx < 0) return null;
  return userPass.slice(colonIdx + 1);
}

function scanSecrets(files: string[], repoRoot: string): Finding[] {
  const findings: Finding[] = [];
  for (const file of files) {
    const rel = relative(repoRoot, file).split(sep).join('/');
    if (rel.endsWith('.env.example')) continue;
    if (rel === 'architecture/src/cli/security-audit.ts') continue;

    let content: string;
    try { content = readFileSync(file, 'utf8'); } catch { continue; }
    const lines = content.split(/\r?\n/);
    const isRustFile = rel.endsWith('.rs');
    const isRustIntegrationTest = isRustFile && (rel.includes('/tests/') || rel.startsWith('tests/'));
    const rustCfgTestLines = isRustFile && !isRustIntegrationTest ? computeRustCfgTestLines(lines) : null;
    const isTsTestFile = rel.includes('/__tests__/') || rel.startsWith('__tests__/');

    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx]!;
      const isTestContext = isTsTestFile || isRustIntegrationTest || Boolean(rustCfgTestLines?.[idx]);
      const reportedSpans: Array<{ start: number; end: number }> = [];

      for (const pattern of SCAN_SECRET_PATTERNS) {
        for (const match of line.matchAll(pattern.globalRegex)) {
          const matched = match[0];
          const start = match.index ?? 0;
          const end = start + matched.length;

          if (
            rel === 'docs/audits/AUDIT_NOUS_2026-06-08_21-11.md'
            && (pattern.id === 'OPENAI_KEY' || pattern.id === 'OPENAI_ANTHROPIC_KEY')
          ) {
            continue;
          }
          if (
            rel.startsWith('docs/')
            && !line.includes('sk-d855')
            && (pattern.id === 'OPENAI_KEY' || pattern.id === 'OPENAI_ANTHROPIC_KEY')
            && /example|placeholder|fake/i.test(line)
          ) {
            continue;
          }
          if (pattern.id === 'CREDENTIAL_DB_URL') {
            if (
              (rel === 'README.md' || rel.startsWith('docs/') || rel.startsWith('scripts/acceptance/'))
              && line.slice(start).startsWith(ACCEPTANCE_LOOPBACK_DB_URL)
            ) {
              continue;
            }
            if (rel === 'README.md' || rel.startsWith('docs/')) {
              const docPw = extractDbUrlPassword(matched);
              if (docPw !== null && DOC_DB_URL_PLACEHOLDER_RE.test(docPw)) continue;
            }
          }
          if (isTestContext) {
            if (pattern.id === 'GENERIC_PRIVATE_KEY') {
              if (TEST_PLACEHOLDER_RE.test(line)) continue;
            } else if (pattern.id === 'CREDENTIAL_DB_URL') {
              const testPw = extractDbUrlPassword(matched);
              if (
                TEST_PLACEHOLDER_RE.test(matched)
                || (testPw !== null && TEST_DB_URL_DUMMY_PASSWORD_RE.test(testPw))
              ) {
                continue;
              }
            } else if (TEST_PLACEHOLDER_RE.test(matched)) {
              continue;
            }
          }

          if (reportedSpans.some((span) => span.start <= start && end <= span.end)) {
            continue;
          }
          reportedSpans.push({ start, end });
          findings.push({
            id: pattern.id,
            severity: pattern.severity,
            message: `${pattern.message} in tracked file`,
            file: rel,
            line: idx + 1,
          });
        }
      }
    }
  }
  return findings;
}

function checkGitIgnore(repoRoot: string): Finding[] {
  const findings: Finding[] = [];
  const ignorePath = join(repoRoot, '.gitignore');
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

function checkEnvFiles(repoRoot: string): Finding[] {
  const findings: Finding[] = [];
  const envPath = join(repoRoot, '.env');
  if (!existsSync(envPath)) {
    findings.push({ id: 'ENV_MISSING', severity: 'medium', message: '.env not found at repo root; copy .env.example then fill values' });
    return findings;
  }
  if (isTrackedByGit(envPath, repoRoot)) {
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
  const configPath = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'nous', 'config.yaml') : '';
  if (!configPath || !existsSync(configPath)) return findings;
  const content = readFileSync(configPath, 'utf8');
  const lines = content.split(/\r?\n/);
  lines.forEach((line, idx) => {
    if (/api_key:\s*sk-[A-Za-z0-9]{10,}/.test(line)) {
      findings.push({ id: 'NOUS_HARDCODED_KEY', severity: 'high', message: 'Nous config.yaml has hardcoded api_key; move to env reference per SECRET_ROTATION_POLICY', file: configPath, line: idx + 1 });
    }
  });
  if (/tirith_fail_open:\s*true/.test(content)) {
    findings.push({ id: 'NOUS_TIRITH_FAIL_OPEN', severity: 'medium', message: 'tirith_fail_open=true in Nous config; set it to false before activation' });
  }
  if (/allow_lazy_installs:\s*true/.test(content)) {
    findings.push({ id: 'NOUS_LAZY_INSTALLS', severity: 'medium', message: 'allow_lazy_installs=true in Nous config; set it to false before activation' });
  }
  if (/pre_update_backup:\s*false/.test(content)) {
    findings.push({ id: 'NOUS_PRE_UPDATE_BACKUP', severity: 'medium', message: 'pre_update_backup=false; flip to true so Nous snapshots before updates' });
  }
  if (/checkpoints:\s*\n\s+enabled:\s*false/.test(content)) {
    findings.push({ id: 'NOUS_CHECKPOINTS_DISABLED', severity: 'medium', message: 'checkpoints.enabled=false; flip to true with retention controls' });
  }
  return findings;
}

function checkBackupFreshness(repoRoot: string): Finding[] {
  const findings: Finding[] = [];
  const dir = join(repoRoot, 'backups', 'postgresql');
  if (!existsSync(dir)) {
    findings.push({ id: 'BACKUP_DIR_MISSING', severity: 'low', message: 'backups/postgresql/ not created yet; create a PostgreSQL backup with pg_dump' });
    return findings;
  }
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql') || f.endsWith('.sql.gz'));
  if (files.length === 0) {
    findings.push({ id: 'BACKUP_EMPTY', severity: 'low', message: 'backups/postgresql/ is empty; create a PostgreSQL backup with pg_dump' });
    return findings;
  }
  let newest = 0;
  for (const file of files) {
    const stat = statSync(join(dir, file));
    if (stat.mtimeMs > newest) newest = stat.mtimeMs;
  }
  const ageHours = (Date.now() - newest) / 3600000;
  if (ageHours > 36) {
    findings.push({ id: 'BACKUP_STALE', severity: 'medium', message: `latest backup is ${ageHours.toFixed(1)}h old (>36h); refresh PostgreSQL backups with pg_dump` });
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

export function runSecurityAudit(rootOverride?: string): SecurityAuditResult {
  const repoRoot = resolveRepoRoot(rootOverride);
  const files = listFiles(repoRoot, repoRoot);
  const findings: Finding[] = [];
  findings.push(...scanSecrets(files, repoRoot));
  findings.push(...checkGitIgnore(repoRoot));
  findings.push(...checkEnvFiles(repoRoot));
  findings.push(...checkNousConfig());
  findings.push(...checkBackupFreshness(repoRoot));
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
      console.log('Nous security audit: clean.');
    } else {
      console.log(`Nous security audit: ${result.findings.length} finding(s)`);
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
