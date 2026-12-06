import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize, relative, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * G5 + Item 11b — Host-only permission policy and no-login child spawn guard.
 *
 * TypeScript lifecycle services never decide ACP permission requests or carry
 * host permission-decision logic. Rust permission decisions live in one module
 * (transitioning `acp/protocol.rs` -> `acp/permissions.rs`). Child spawn
 * invocation arguments in Rust and TypeScript never invoke `"login"` or `"--login"`.
 */
const REPO_ROOT = normalize(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..'));
const ARCH_SRC = join(REPO_ROOT, 'architecture', 'src');
const FRONTEND_SRC = join(REPO_ROOT, 'src');
const TAURI_SRC = join(REPO_ROOT, 'src-tauri', 'src');

const TS_PERMISSION_POLICY_RE =
  /\bworkspace_safe\b|auto[-_]?allow|\ballowedOutcome\b|\bselectedOption\b|\boptionId\b|\bpermission_result\b|\bpath_in_workspace\b/;
const ACP_REQUEST_PERMISSION_RE = /session\/request_permission/;
const ALLOWED_K2_CANCEL_ONLY = new Set([
  'lib/knowledge/k2-grok-stand-in.ts',
  'lib/knowledge/k2-acp-adapter.ts',
]);

const RUST_PERMISSION_FN_RE = /\bfn\s+(?:permission_result|path_in_workspace|evaluate_permission)\b/;
const ALLOWED_RUST_POLICY_FILES = new Set(['acp/permissions.rs', 'acp/protocol.rs']);

function walkNonTest(dir: string, exts: readonly string[], out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '__tests__' || entry.name === 'target') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkNonTest(full, exts, out);
    } else if (entry.isFile() && exts.some((ext) => entry.name.endsWith(ext)) && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

function stripRustCfgTest(source: string): string {
  const marker = source.search(/#\[cfg\(test\)\]/);
  return marker >= 0 ? source.slice(0, marker) : source;
}

function extractBalancedFromBrace(source: string, openBraceIndex: number): string {
  let depth = 0;
  for (let i = openBraceIndex; i < source.length; i++) {
    const ch = source[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return source.slice(openBraceIndex, i + 1);
    }
  }
  return source.slice(openBraceIndex);
}

function extractQuotedStrings(snippet: string): string[] {
  const out: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(snippet)) !== null) {
    out.push(m[1] ?? m[2] ?? '');
  }
  return out;
}

function isLoginSpawnToken(token: string): boolean {
  const trimmed = token.trim();
  return /^(?:--?login|login)$/i.test(trimmed) || /\s--?login\b/i.test(trimmed);
}

export function findLoginSpawnViolations(source: string, kind: 'rust' | 'ts'): string[] {
  const violations: string[] = [];

  if (kind === 'rust') {
    const body = stripRustCfgTest(source);
    const spawnArgsRe = /\bfn\s+spawn_args\b/g;
    let m: RegExpExecArray | null;
    while ((m = spawnArgsRe.exec(body)) !== null) {
      const braceIdx = body.indexOf('{', m.index);
      if (braceIdx < 0) continue;
      const fnBlock = extractBalancedFromBrace(body, braceIdx);
      for (const lit of extractQuotedStrings(fnBlock)) {
        if (isLoginSpawnToken(lit)) violations.push(`rust spawn_args literal '${lit}'`);
      }
    }

    const commandRe = /Command::new\s*\(/g;
    while ((m = commandRe.exec(body)) !== null) {
      const semi = body.indexOf(';', m.index);
      const stmt = semi >= 0 ? body.slice(m.index, semi + 1) : body.slice(m.index);
      for (const lit of extractQuotedStrings(stmt)) {
        if (isLoginSpawnToken(lit)) violations.push(`rust Command literal '${lit}'`);
      }
    }
    return violations;
  }

  const tsSpawnRe = /\b(?:spawn|spawnSync|execFile|execFileSync)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = tsSpawnRe.exec(source)) !== null) {
    const openBracket = source.indexOf('[', m.index);
    const semi = source.indexOf(';', m.index);
    if (openBracket < 0 || (semi >= 0 && openBracket > semi)) continue;
    let depth = 0;
    let closeBracket = source.length - 1;
    for (let i = openBracket; i < source.length; i++) {
      if (source[i] === '[') depth++;
      else if (source[i] === ']') {
        depth--;
        if (depth === 0) {
          closeBracket = i;
          break;
        }
      }
    }
    const argvSlice = source.slice(openBracket, closeBracket + 1);
    for (const lit of extractQuotedStrings(argvSlice)) {
      if (isLoginSpawnToken(lit)) violations.push(`ts spawn literal '${lit}'`);
    }
  }
  return violations;
}

const ARCH_TS_FILES = walkNonTest(ARCH_SRC, ['.ts']).sort();
const FRONTEND_TS_FILES = walkNonTest(FRONTEND_SRC, ['.ts', '.tsx']).sort();
const RUST_FILES = walkNonTest(TAURI_SRC, ['.rs']).sort();

test('no TypeScript service decides permissions or uses host permission option vocabulary', () => {
  const policyOffenders: string[] = [];
  const reqPermOffenders: string[] = [];

  for (const abs of ARCH_TS_FILES) {
    const rel = relative(ARCH_SRC, abs).split(sep).join('/');
    const text = readFileSync(abs, 'utf8');
    if (rel !== 'lib/integrations/acp-activity.ts' && TS_PERMISSION_POLICY_RE.test(text)) {
      policyOffenders.push(rel);
    }
    if (ACP_REQUEST_PERMISSION_RE.test(text)) {
      if (!ALLOWED_K2_CANCEL_ONLY.has(rel)) {
        reqPermOffenders.push(rel);
      } else if (/\boptionId\b|\bselectedOption\b/.test(text)) {
        reqPermOffenders.push(`${rel} (optionId/selectedOption forbidden)`);
      }
    }
  }

  assert.deepEqual(policyOffenders, [], 'permission-decision vocabulary must stay out of TS services');
  assert.deepEqual(reqPermOffenders, [], 'session/request_permission handling stays host-side (except zero-tool K2 cancel)');
});

test('Rust ACP permission-decision policy lives in one module boundary', () => {
  const matches: string[] = [];
  for (const abs of RUST_FILES) {
    const rel = relative(TAURI_SRC, abs).split(sep).join('/');
    const nonTestRust = stripRustCfgTest(readFileSync(abs, 'utf8'));
    if (RUST_PERMISSION_FN_RE.test(nonTestRust)) {
      matches.push(rel);
    }
  }
  assert.ok(matches.length >= 1, 'expected at least one Rust module owning permission_result/path_in_workspace');
  const outsideAllowed = matches.filter((rel) => !ALLOWED_RUST_POLICY_FILES.has(rel));
  assert.deepEqual(outsideAllowed, [], 'Rust permission policy must live only in acp/permissions.rs or acp/protocol.rs');
});

test('Item 11b: zero child spawn args or Rust Command builders invoke login or --login', () => {
  assert.deepEqual(
    findLoginSpawnViolations(
      'fn spawn_args(&self) -> &[&str] { &["acp", "--login"] }\nfn auth_hint(&self) -> &str { "agy acp --login" }',
      'rust',
    ),
    ["rust spawn_args literal '--login'"],
  );
  assert.deepEqual(
    findLoginSpawnViolations('Command::new("grok").arg("login");', 'rust'),
    ["rust Command literal 'login'"],
  );
  assert.deepEqual(
    findLoginSpawnViolations(
      'fn choose_auth(&self) { AuthChoice::Use("cursor_login"); }\nfn auth_hint(&self) -> &str { "agy acp --login" }\nfn spawn_args(&self) -> &[&str] { &["acp"] }',
      'rust',
    ),
    [],
  );
  assert.deepEqual(findLoginSpawnViolations("spawn('agy', ['acp', '--login']);", 'ts'), ["ts spawn literal '--login'"]);
  assert.deepEqual(findLoginSpawnViolations("spawn('cursor-agent', ['login']);", 'ts'), ["ts spawn literal 'login'"]);
  assert.deepEqual(findLoginSpawnViolations("spawn('grok', ['agent', 'stdio']);", 'ts'), []);

  const offenders: string[] = [];
  for (const abs of RUST_FILES) {
    const rel = `src-tauri/src/${relative(TAURI_SRC, abs).split(sep).join('/')}`;
    for (const v of findLoginSpawnViolations(readFileSync(abs, 'utf8'), 'rust')) {
      offenders.push(`${rel}: ${v}`);
    }
  }
  for (const abs of ARCH_TS_FILES) {
    const rel = `architecture/src/${relative(ARCH_SRC, abs).split(sep).join('/')}`;
    for (const v of findLoginSpawnViolations(readFileSync(abs, 'utf8'), 'ts')) {
      offenders.push(`${rel}: ${v}`);
    }
  }
  for (const abs of FRONTEND_TS_FILES) {
    const rel = `src/${relative(FRONTEND_SRC, abs).split(sep).join('/')}`;
    for (const v of findLoginSpawnViolations(readFileSync(abs, 'utf8'), 'ts')) {
      offenders.push(`${rel}: ${v}`);
    }
  }
  assert.deepEqual(offenders, [], 'never auto-invoke interactive CLI login commands');
});

test('DoD and Tauri Host Adapter V1 specify H0-ACP §7b policy and Grok mock-proven ceiling', () => {
  const dod = readFileSync(join(REPO_ROOT, 'docs', 'product', 'NOUS_DEFINITION_OF_DONE.md'), 'utf8');
  const contract = readFileSync(
    join(REPO_ROOT, 'docs', 'plans', 'contracts', 'NOUS_TAURI_HOST_ADAPTER_V1.md'),
    'utf8',
  );
  assert.match(dod, /^### H0-ACP — ACP desk is done when$/m);
  assert.match(dod, /mock-proven only/);
  assert.match(contract, /^## 7b\. ACP desk permission policy$/m);
  assert.match(contract, /always-approve/);
  assert.match(contract, /permission_policy_changed/);
});
