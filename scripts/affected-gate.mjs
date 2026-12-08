// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
const ROOT = process.cwd(), WIRE = ['src/lib/acp-desk.test.ts', 'src/lib/settings-logic.test.ts', 'src/pages/WorkPage.acp.test.ts'];
const CARGO = ['cargo', 'test', '--manifest-path', 'src-tauri/Cargo.toml'], CLIPPY = ['cargo', 'clippy', '--manifest-path', 'src-tauri/Cargo.toml', '--all-targets', '--', '-D', 'warnings'];
const SKIP = new Set(['node_modules', '.git', 'dist', 'target', '.review-scratch']), TEST_RE = /\.test\.(?:ts|tsx|mjs)$/, CODE_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/, HAS_RT = /#\[(?:[\w:]+::)?test\b/;
const IMP_RE = /(?:(?:^|[\n;])\s*(?:import|export)\s+(?:[^'"`]*?\s+from\s+)?|import\s*\(\s*)['"]([^'"]+)['"]/g;
const PK_GLOBAL = /^(?:package(?:-lock)?\.json|\.nvmrc|\.github\/.+|src-tauri\/(?:Cargo\.(?:toml|lock)|build\.rs|tauri\.conf\.json|capabilities\/.+|src\/(?:lib|brand|contract|ipc)\.rs|src\/bin\/nous-host\.rs)|src\/lib\/brand-identity\.ts|architecture\/src\/lib\/brand\/brand-identity\.ts)$/;
const PK_NODE = /^(?:tsconfig[^/]*\.json|vite\.config\.ts|postcss\.config\.js|index\.html|src\/(?:index\.css|main\.tsx|App\.tsx|types\.ts|config\.ts|stores\/authStore\.ts|lib\/(?:build-freshness|browser-executable|utils|acp-types|settings-types|acp-desk(?:-(?:types|options|actions))?|api|desktop-api-transport|shell-design)\.ts)|scripts\/(?:desktop\/.+\.ts|__tests__\/run-test-tier\.mjs|stamp-build\.ts|acceptance\/(?:guard|run-acceptance|applied-schema|local-pg)\.ts)|architecture\/(?:db\/.+|src\/(?:server|mcp-server)\.ts|src\/lib\/(?:security\/redaction|events\/(?:index|types|redact|store|bus)|lifecycle\/(?:contracts|invalidation|decision-authority|ledger-watermark)|knowledge\/(?:contracts[^/]*|canonical-identity[^/]*|resolution[^/]*|freshness|truth-resolution|knowledge-overview|eligibility)|persistence\/(?:executor-persistence-internal|project-slug|project-ensure|artifact-content-identity|orchestration-[^/]*|coordinator-leases)|context\/(?:orientation-[^/]*|mandatory-context-[^/]*|submission-mandatory-attestations)|orchestration\/(?:task-started-emit|host-dispatch-receipt|submit-result)|core\/runtime-(?:state|config)|server\/(?:http-app|route-handlers))\.ts))$/;
const PK_RUST = /^src-tauri\/src\/(?:acp\/(?:(?:mod|child_transport|session_lifecycle|catalog_and_options|permission_broker|update_stream|types|protocol|permissions|resume|continue_thread|turn_watchdog|turn_settlement|session_recovery|context_bridge|fallback|provider_env|thread_index)\.rs|(?:integrations|commands)\/mod\.rs|tests\/(?:mod|fixtures)\.rs)|(?:settings_store(?:\.rs|\/.+\.rs)|(?:bridge|endpoint|api_read|keychain)\.rs))$/;
const DOCS_RE = /^(?:.*\.(?:md|mdx)|NOTICE|LICENSE)$/;
const RUST_EXTRA = { 'acp/handoff_capsule': [['acp::tests::handoff_capsule'], ['acp_us05b']], 'acp/integrations/claude/mod': [['acp::integrations::claude::tests'], ['acp_claude_us25']],
  'acp/integrations/grok/mod': [['acp::integrations::grok::tests'], []], 'acp/integrations/grok/xai_ext': [['acp::integrations::grok::tests'], []], 'acp/integrations/antigravity/mod': [[], ['acp_us05b']],
  'acp/commands/settings': [['acp::tests::settings_and_secrets'], []], 'acp/commands/options': [['acp::tests::options_and_context'], []], 'acp/commands/permissions': [['acp::tests::permissions'], []] };
let baseRef = null, filesCsv = null, dryRun = false;
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i], next = process.argv[i + 1];
  if (a === '--dry-run') dryRun = true;
  else if (a === '--base' && next?.trim() && !next.trim().startsWith('-')) baseRef = process.argv[++i].trim();
  else if (a === '--files' && next !== undefined && !next.startsWith('-')) filesCsv = process.argv[++i];
  else { console.error(`Unknown or incomplete flag: ${a}`); process.exit(2); }
}
const norm = (p) => p.trim().replace(/^"|"$/g, '').replaceAll('\\', '/').replace(/^\.\//, ''), keep = (p) => Boolean(p) && p !== '.review-scratch' && !p.startsWith('.review-scratch/');
const git = (a, fail = 1) => {
  const r = spawnSync('git', ['-c', 'core.quotepath=false', ...a], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.status === 0 && !r.error) return r.stdout; if (!fail) return '';
  console.error(r.error?.message || r.stderr.trim() || `git ${a[0]} failed`); process.exit(fail);
};
const changed = filesCsv !== null ? [...new Set(filesCsv.split(',').map(norm).filter(keep))].sort() : (() => {
  const base = baseRef ? (git(['rev-parse', '--git-dir']), git(['rev-parse', '--verify', `${baseRef}^{commit}`], 2), git(['merge-base', 'HEAD', baseRef], 0).trim() || baseRef)
    : git(['merge-base', 'HEAD', 'origin/main'], 0).trim() || git(['merge-base', 'HEAD', 'main'], 0).trim() || 'HEAD';
  return [...new Set([...git(['diff', '--name-only', '--no-renames', base]).split(/\r?\n/), ...git(['status', '--porcelain', '-uall']).split(/\r?\n/).filter(Boolean).flatMap((l) => l.slice(3).split(' -> '))].map(norm).filter(keep))].sort();
})();
if (!changed.length) { console.log('[gate] mode=None files=0'); process.exit(0); }
const walk = (d, o = []) => { if (existsSync(join(ROOT, d))) for (const e of readdirSync(join(ROOT, d), { withFileTypes: true })) if (!SKIP.has(e.name)) e.isDirectory() ? walk(`${d}/${e.name}`, o) : e.isFile() && CODE_RE.test(e.name) && o.push(`${d}/${e.name}`); return o; };
function affectedTests(seeds) {
  const files = [...walk('src'), ...walk('architecture/src'), ...walk('scripts')], fset = new Set(files), rev = new Map(), tests = new Set();
  for (const f of files) for (const [, s] of readFileSync(join(ROOT, f), 'utf8').matchAll(IMP_RE)) {
    if (!s.startsWith('@/') && !s.startsWith('.')) continue;
    const b = s.startsWith('@/') ? join(ROOT, 'src', s.slice(2)) : resolve(dirname(join(ROOT, f)), s), st = b.replace(/\.(?:js|jsx|mjs|cjs)$/, '');
    const hit = [b, `${st}.ts`, `${st}.tsx`, `${st}.js`, `${st}.jsx`, `${st}.mjs`, join(b, 'index.ts'), join(b, 'index.tsx'), join(b, 'index.js'), join(b, 'index.mjs')]
      .map((c) => relative(ROOT, c).split(sep).join('/')).find((r) => fset.has(r));
    if (hit) (rev.get(hit) ?? rev.set(hit, new Set()).get(hit)).add(f);
  }
  for (const seed of seeds) {
    const seen = new Set([seed]), q = [seed], found = new Set();
    while (q.length) { const cur = q.shift(); if (TEST_RE.test(cur)) found.add(cur); for (const n of rev.get(cur) ?? []) if (!seen.has(n)) { seen.add(n); q.push(n); } }
    for (const s of seen) {
      if (CODE_RE.test(s) && /^src\/(?:components\/(?:workspace\/Agent|settings\/)|integrations\/|pages\/WorkPage\.tsx$)/.test(s)) found.add('src/lib/acp-desk.browser.test.ts');
      if (s.startsWith('src/components/layout/')) found.add('src/lib/shell-runtime.browser.test.ts');
    }
    if (!found.size) {
      const d = dirname(seed);
      for (const f of files) if (TEST_RE.test(f) && (dirname(f) === d || dirname(f) === `${d}/__tests__`)) found.add(f);
      if (!found.size && /^src\/(?:pages|components)\//.test(seed)) found.add('src/lib/shell-runtime.browser.test.ts');
      if (!found.size && seed.startsWith('scripts/')) for (const f of files) if (/^scripts\/(?:__tests__\/)?[^/]+\.test\.(?:ts|mjs)$/.test(f)) found.add(f);
    }
    const valid = [...found].filter((t) => fset.has(t) && (process.env.NOUS_ACCEPTANCE_DATABASE_URL || /\.acceptance\.(?:test|fixtures)\.ts$/.test(seed) || !t.endsWith('.acceptance.test.ts')));
    if (!valid.length) return null; valid.forEach((t) => tests.add(t));
  }
  return [...tests].sort();
}
let pkGlobal = changed.some((f) => PK_GLOBAL.test(f)), pkNode = changed.some((f) => PK_NODE.test(f)), pkRust = changed.some((f) => PK_RUST.test(f));
const fkNode = [], rLibs = new Set(), rBins = new Set(), cmds = [];
for (const f of changed) if (!PK_GLOBAL.test(f) && !PK_NODE.test(f) && !PK_RUST.test(f) && !DOCS_RE.test(f)) {
  const p = join(ROOT, f), miss = !existsSync(p);
  if (f.startsWith('src-tauri/')) {
    const m = f.match(/^src-tauri\/src\/(?!bin\/)(.+)\.rs$/), t = f.match(/^src-tauri\/tests\/([^/]+)\.rs$/);
    if (m && !miss && (!m[1].endsWith('/mod') || m[1].startsWith('acp/integrations/')) && (RUST_EXTRA[m[1]] || HAS_RT.test(readFileSync(p, 'utf8')))) {
      rLibs.add(m[1].replace(/\/mod$/, '').replaceAll('/', '::')); (RUST_EXTRA[m[1]]?.[0] ?? []).forEach((l) => rLibs.add(l)); (RUST_EXTRA[m[1]]?.[1] ?? []).forEach((b) => rBins.add(b));
    } else if (t && !miss && HAS_RT.test(readFileSync(p, 'utf8'))) rBins.add(t[1]);
    else f.endsWith('.rs') ? (pkRust = true) : (pkGlobal = true);
  } else if (/^(?:src|architecture|scripts)\//.test(f)) miss ? (pkNode = true) : fkNode.push(f);
  else pkGlobal = true;
}
const rawTests = !pkGlobal && !pkNode && fkNode.length ? affectedTests(fkNode) : [];
if (fkNode.length && (!rawTests || rawTests.length > 25)) pkNode = true;
const wire = !pkGlobal && !pkNode && (pkRust || changed.some((f) => /^src-tauri\/src\/acp\/commands\/[^/]+\.rs$/.test(f)));
const nodeTests = [...new Set([...(pkGlobal || pkNode ? [] : rawTests ?? []), ...(wire ? WIRE : [])])].filter((t) => process.env.NOUS_ACCEPTANCE_DATABASE_URL || !t.endsWith('.acceptance.test.ts')).sort();
if (pkGlobal || pkNode) cmds.push(['npm', 'run', 'typecheck'], ['npm', 'run', 'build'], ['npm', 'test']);
else if (fkNode.length) {
  cmds.push(['npm', 'run', 'typecheck']);
  if (nodeTests.some((t) => t.endsWith('.browser.test.ts') || t === 'src/lib/startup-bundle-guard.test.ts')) cmds.push(['npm', 'run', 'build']);
  if (nodeTests.length) cmds.push(['node', '--import', 'tsx', '--test', ...nodeTests]);
}
if (pkGlobal || pkRust) cmds.push(CLIPPY, CARGO);
else if (rLibs.size || rBins.size) {
  const la = [...rLibs].sort(); cmds.push(CLIPPY);
  if (la.length) cmds.push([...CARGO, '--lib', ...(la.length > 1 ? ['--', ...la] : la)]);
  for (const b of [...rBins].sort()) cmds.push([...CARGO, '--test', b]);
}
if (wire && !fkNode.length) cmds.push(['node', '--import', 'tsx', '--test', ...nodeTests]);
if (changed.some((f) => /^package(?:-lock)?\.json$/.test(f))) cmds.push(['npm', 'audit']);
if (changed.some((f) => /^src-tauri\/Cargo\.(?:toml|lock)$/.test(f))) cmds.push(['cargo', 'audit', '-f', 'src-tauri/Cargo.lock']);
cmds.push(['npm', 'run', 'test:guards'], ['npm', 'run', 'security:audit'], ['git', 'diff', '--check']);
console.log(`[gate] mode=${pkGlobal || (pkNode && pkRust) ? 'PK-Global' : pkNode ? 'PK-Node' : pkRust ? 'PK-Rust' : fkNode.length || rLibs.size || rBins.size ? 'FK' : 'Docs'} files=${changed.length}`); cmds.forEach((c) => console.log(c.join(' ')));
if (!dryRun) { const env = { ...process.env, TAURI_CONFIG: process.env.TAURI_CONFIG ?? '{"build":{"frontendDist":"icons"}}' }; for (const [bin, ...args] of cmds) { const w = process.platform === 'win32' && bin === 'npm', r = spawnSync(w ? (process.env.ComSpec || 'cmd.exe') : bin === 'node' ? process.execPath : bin, w ? ['/d', '/s', '/c', ['npm', ...args].join(' ')] : args, { cwd: ROOT, stdio: 'inherit', env }); if (r.error) console.error(r.error.message); if (r.status !== 0) process.exit(1); } }
