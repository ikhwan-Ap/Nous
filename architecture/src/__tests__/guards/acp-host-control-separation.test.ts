import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize, relative, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  createHostControlService,
  UNAVAILABLE_HOST_CONTROL_CAPABILITIES,
} from '../../lib/integrations/host-control-adapter.js';
import { CLAUDE_HOST_CONTROL_CONTROLS } from '../../lib/integrations/claude/host-control-adapter.js';

/**
 * WP-03 separation guard:
 *
 * Ensures Explicit Separation Over Shared Identity between:
 *  - `HostControlAdapter` / `createHostControlService` (unbound `connected: false` in web/dev), and
 *  - Rust `AcpRuntime` (`src-tauri/src/acp/session_lifecycle.rs`), which mints identity via
 *    `LocalAdmissionAuthority::start_session` and never exposes an inbound webhook server.
 */
const REPO_ROOT = normalize(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..'));

function sliceBetween(source: string, startMarker: string, endMarker: string, label: string): string {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `${label}: start marker not found`);
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, `${label}: end marker not found after start marker`);
  return source.slice(start, end);
}

test('ADR NOUS_ACP_DESK_VS_HOST_CONTROL.md exists and codifies explicit separation over shared identity', () => {
  const adrPath = join(REPO_ROOT, 'docs', 'plans', 'contracts', 'NOUS_ACP_DESK_VS_HOST_CONTROL.md');
  assert.equal(existsSync(adrPath), true, 'ADR must exist at docs/plans/contracts/NOUS_ACP_DESK_VS_HOST_CONTROL.md');

  const adr = readFileSync(adrPath, 'utf8');
  for (const required of [
    'Explicit Separation Over Shared Identity',
    'orchestration_executions',
    'HostControlAdapter',
    'AcpRuntime',
    '/api/host-control/session/start',
    '/api/host-control/start-context',
    '/api/host-control/acp-activity',
  ]) {
    assert.ok(adr.includes(required), `ADR missing required contract anchor: ${required}`);
  }
});

test('server.ts keeps createHostControlService unbound (connected: false) while sharing canonical execution and K5 task composer', () => {
  const server = [
    readFileSync(join(REPO_ROOT, 'architecture', 'src', 'server.ts'), 'utf8'),
    readFileSync(join(REPO_ROOT, 'architecture', 'src', 'lib', 'server', 'http-app.ts'), 'utf8'),
    readFileSync(join(REPO_ROOT, 'architecture', 'src', 'lib', 'server', 'route-handlers.ts'), 'utf8'),
  ].join('\n');
  const hostDispatch = readFileSync(
    join(REPO_ROOT, 'architecture', 'src', 'routes', 'host-control-dispatch.ts'),
    'utf8',
  );
  assert.match(
    server,
    /import \{ routeHostControlDispatch \} from '\.\.\/\.\.\/routes\/host-control-dispatch\.js';/,
    'server.ts wiring must import routeHostControlDispatch',
  );
  const dispatchIdx = server.indexOf('routeHostControlDispatch(req, res, {');
  assert.ok(dispatchIdx >= 0, 'server.ts must register routeHostControlDispatch');
  assert.doesNotMatch(server, /\badapter\s*:/, 'server.ts must not bind an outbound HostControlAdapter');

  const hostStart = hostDispatch.indexOf("if (!(req.url || '').startsWith('/api/host-control'))");
  const hostEnd = hostDispatch.lastIndexOf('return false;');
  assert.ok(hostStart >= 0 && hostEnd > hostStart, 'host-control-dispatch.ts /api/host-control block not found');
  const hostBlock = hostDispatch.slice(hostStart, hostEnd);

  assert.match(
    hostBlock,
    /createHostControlService\(\{\s*resolveCanonicalExecution,\s*composeTaskContext\s*\}\)/,
    'web/dev server must keep createHostControlService unbound with no adapter property',
  );
  assert.doesNotMatch(hostBlock, /\badapter\s*:/, 'host-control-dispatch.ts must not bind an outbound HostControlAdapter');

  const orderMarkers = [
    'routeDesktopSessionStart(',
    'routeNativeAdmission(',
    'routeNativeStartReadiness(',
    'routeNativeStartContext(',
    'routeAcpActivity(',
    'routeHostControl(',
  ];
  let prevIdx = -1;
  for (const marker of orderMarkers) {
    const idx = hostBlock.indexOf(marker);
    assert.ok(idx > prevIdx, `expected fan-in order before '${marker}' in host-control-dispatch.ts`);
    prevIdx = idx;
  }

  const unboundService = createHostControlService({
    resolveCanonicalExecution: async () => ({ found: false as const, reason: 'unknown_execution' as const }),
  });
  assert.deepEqual(unboundService.capabilities(), {
    connected: false,
    controls: { start: false, stop: false, liveInput: false, nativeResume: false },
    reason: 'host_unavailable',
  });
  assert.deepEqual(unboundService.capabilities(), UNAVAILABLE_HOST_CONTROL_CAPABILITIES);

  assert.equal(Object.isFrozen(CLAUDE_HOST_CONTROL_CONTROLS), true);
  assert.deepEqual(CLAUDE_HOST_CONTROL_CONTROLS, {
    start: true,
    stop: false,
    liveInput: false,
    nativeResume: false,
  });

  const hostAdapter = readFileSync(
    join(REPO_ROOT, 'architecture', 'src', 'lib', 'integrations', 'host-control-adapter.ts'),
    'utf8',
  );
  const claudeAdapter = readFileSync(
    join(REPO_ROOT, 'architecture', 'src', 'lib', 'integrations', 'claude', 'host-control-adapter.ts'),
    'utf8',
  );
  for (const src of [hostAdapter, claudeAdapter]) {
    assert.doesNotMatch(src, /acp-activity|AcpRuntime/);
  }
});

function walkAcpProdRustFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name === 'tests') continue;
      walkAcpProdRustFiles(join(dir, entry.name), out);
    } else if (entry.isFile() && entry.name.endsWith('.rs') && entry.name !== 'tests.rs') {
      out.push(join(dir, entry.name));
    }
  }
  return out.sort();
}

function skipRustCommentOrLiteral(source: string, i: number): number {
  const ch = source[i];
  const next = source[i + 1];
  if (ch === '/' && next === '/') {
    const nl = source.indexOf('\n', i + 2);
    return nl >= 0 ? nl + 1 : source.length;
  }
  if (ch === '/' && next === '*') {
    let depth = 1;
    let j = i + 2;
    while (j < source.length && depth > 0) {
      if (source[j] === '/' && source[j + 1] === '*') {
        depth += 1;
        j += 2;
      } else if (source[j] === '*' && source[j + 1] === '/') {
        depth -= 1;
        j += 2;
      } else {
        j += 1;
      }
    }
    return j;
  }
  const notAfterIdent = i === 0 || !/[A-Za-z0-9_]/.test(source[i - 1]!);
  const rawStart =
    ch === 'r' && notAfterIdent
      ? i + 1
      : (ch === 'b' || ch === 'c') && next === 'r' && notAfterIdent
        ? i + 2
        : -1;
  if (rawStart >= 0) {
    let hashes = 0;
    let j = rawStart;
    while (j < source.length && source[j] === '#') {
      hashes += 1;
      j += 1;
    }
    if (source[j] === '"') {
      const close = `"${'#'.repeat(hashes)}`;
      const end = source.indexOf(close, j + 1);
      return end >= 0 ? end + close.length : source.length;
    }
  }
  if (ch === '"' || ((ch === 'b' || ch === 'c') && next === '"' && notAfterIdent)) {
    let j = ch === '"' ? i + 1 : i + 2;
    while (j < source.length) {
      if (source[j] === '\\') {
        j += 2;
        continue;
      }
      if (source[j] === '"') return j + 1;
      j += 1;
    }
    return source.length;
  }
  if (ch === '\'' || (ch === 'b' && next === '\'' && notAfterIdent)) {
    const q = ch === 'b' ? i + 1 : i;
    if (source[q + 1] === '\\') {
      let j = q + 3;
      while (j < source.length && source[j] !== '\n' && source[j] !== '\'') {
        j += 1;
      }
      if (source[j] === '\'') return j + 1;
    } else if (q + 2 < source.length && source[q + 1] !== '\n' && source[q + 2] === '\'') {
      return q + 3;
    }
  }
  return i;
}

function skipRustTrivia(source: string, i: number): number {
  let j = i;
  while (j < source.length) {
    if (/\s/.test(source[j]!)) {
      j += 1;
      continue;
    }
    if (source[j] === '/' && (source[j + 1] === '/' || source[j + 1] === '*')) {
      j = skipRustCommentOrLiteral(source, j);
      continue;
    }
    break;
  }
  return j;
}

function skipRustBalanced(source: string, i: number, open: string, close: string): number {
  if (source[i] !== open) return -1;
  let depth = 1;
  let j = i + 1;
  while (j < source.length && depth > 0) {
    const skipped = skipRustCommentOrLiteral(source, j);
    if (skipped > j) {
      j = skipped;
      continue;
    }
    if (source[j] === open) depth += 1;
    else if (source[j] === close) depth -= 1;
    j += 1;
  }
  return depth === 0 ? j : -1;
}

function stripRustTestModules(source: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const skipped = skipRustCommentOrLiteral(source, i);
    if (skipped > i) {
      out += source.slice(i, skipped);
      i = skipped;
      continue;
    }
    if (source[i] === '#' && source[i + 1] === '[') {
      const attrEnd = skipRustBalanced(source, i + 1, '[', ']');
      if (attrEnd > 0) {
        const attrInner = source.slice(i + 2, attrEnd - 1);
        if (/^\s*cfg\s*\(\s*test\s*\)\s*$/.test(attrInner)) {
          let j = skipRustTrivia(source, attrEnd);
          while (source[j] === '#' && source[j + 1] === '[') {
            const nextAttrEnd = skipRustBalanced(source, j + 1, '[', ']');
            if (nextAttrEnd < 0) break;
            j = skipRustTrivia(source, nextAttrEnd);
          }
          const modMatch = /^(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+[A-Za-z_][A-Za-z0-9_]*\b/.exec(
            source.slice(j),
          );
          if (modMatch) {
            const afterName = skipRustTrivia(source, j + modMatch[0].length);
            if (source[afterName] === ';') {
              out += '\n';
              i = afterName + 1;
              continue;
            }
            if (source[afterName] === '{') {
              const blockEnd = skipRustBalanced(source, afterName, '{', '}');
              if (blockEnd > 0) {
                out += '\n';
                i = blockEnd;
                continue;
              }
            }
          }
        }
      }
    }
    out += source[i];
    i += 1;
  }
  return out;
}

test('stripRustTestModules removes inline and ;-terminated cfg(test) modules while keeping trailing production code', () => {
  const sample = [
    'pub fn before() {}',
    '#[cfg(test)]',
    '#[allow(dead_code)]',
    'pub(crate) mod tests_inline {',
    '    // } unbalanced brace in line comment',
    '    /* /* } nested block comment */ */',
    '    const S: &str = "} TcpListener";',
    '    const R: &str = r#"}"#;',
    "    const C: char = '}';",
    "    const ESC: char = '\\'';",
    '    fn helper() { let _ = TcpListener::bind("127.0.0.1:0"); }',
    '}',
    'pub fn prod_after_inline() { use axum::Router; }',
    '#[cfg(test)]',
    'mod tests_external;',
    'pub fn prod_after_external() { use hyper::Server; }',
  ].join('\n');

  const stripped = stripRustTestModules(sample);
  assert.match(stripped, /\bpub fn before\b/);
  assert.doesNotMatch(stripped, /\bTcpListener\b/);
  assert.doesNotMatch(stripped, /\btests_inline\b/);
  assert.doesNotMatch(stripped, /\btests_external\b/);
  assert.match(stripped, /\bpub fn prod_after_inline\b/);
  assert.match(stripped, /\baxum\b/);
  assert.match(stripped, /\bpub fn prod_after_external\b/);
  assert.match(stripped, /\bhyper\b/);
});

test('AcpRuntime::open delegates session admission exclusively to LocalAdmissionAuthority::start_session without an inbound HTTP server', () => {
  const acpDir = join(REPO_ROOT, 'src-tauri', 'src', 'acp');
  const sessionLifecycle = readFileSync(join(acpDir, 'session_lifecycle.rs'), 'utf8');
  const bridgeRs = readFileSync(join(REPO_ROOT, 'src-tauri', 'src', 'bridge.rs'), 'utf8');

  const openFn = sliceBetween(
    sessionLifecycle,
    'pub fn open(self: &Arc<Self>, session: &str) -> AcpReply',
    'pub fn prompt(',
    'src-tauri/src/acp/session_lifecycle.rs open()',
  );
  assert.match(openFn, /LocalAdmissionAuthority::default\(\)\.start_session\(session\)/);
  assert.match(openFn, /"executionId"/);
  assert.match(openFn, /"session_started"/);

  const acpRustFiles = walkAcpProdRustFiles(acpDir);
  assert.ok(
    acpRustFiles.length >= 20,
    `expected at least 20 production Rust files under src-tauri/src/acp, got ${acpRustFiles.length}`,
  );
  for (const abs of acpRustFiles) {
    const rel = `src-tauri/src/acp/${relative(acpDir, abs).split(sep).join('/')}`;
    const prodSrc = stripRustTestModules(readFileSync(abs, 'utf8'));
    assert.doesNotMatch(
      prodSrc,
      /\bTcpListener\b|\baxum\b|\bhyper\b|\bwarp\b|\bactix\b/,
      `${rel}: AcpRuntime must not run an inbound HTTP listener for Node callbacks`,
    );
  }

  assert.ok(bridgeRs.includes('"/api/host-control/session/start"'));
  assert.ok(bridgeRs.includes('"/api/host-control/acp-activity"'));
});

test('Frontend surface selector module exists and stays decoupled from backend and Tauri IPC', () => {
  const selectorPath = join(REPO_ROOT, 'src', 'lib', 'host-control-surface.ts');
  assert.equal(existsSync(selectorPath), true, 'src/lib/host-control-surface.ts must exist');

  const selector = readFileSync(selectorPath, 'utf8');
  assert.match(selector, /export function resolveWorkSurfaceMode\b/);
  assert.match(selector, /\bacp_desk\b/);
  assert.match(selector, /\bhost_control_preview\b/);
  assert.equal(selector.includes('/api/'), false, 'selector must contain no /api/ path strings');
  assert.doesNotMatch(selector, /@tauri-apps/);
});
