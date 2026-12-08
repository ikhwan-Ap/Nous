import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * H0 host-control wiring guard.
 *
 * The control seam is only reachable in web/dev if the server actually
 * registers it, and it is only *safe* if the server keeps owning scope.
 * These assertions are about the wiring contract, not about route behaviour,
 * which host-control-routes.test.ts covers directly.
 */
const ROOT = process.cwd();
const SERVER = [
  readFileSync(join(ROOT, 'architecture/src/server.ts'), 'utf8'),
  readFileSync(join(ROOT, 'architecture/src/lib/server/http-app.ts'), 'utf8'),
  readFileSync(join(ROOT, 'architecture/src/lib/server/route-handlers.ts'), 'utf8'),
].join('\n');
const HOST_DISPATCH = readFileSync(join(ROOT, 'architecture/src/routes/host-control-dispatch.ts'), 'utf8');

test('server registers the host-control route in the fan-in chain', () => {
  assert.match(SERVER, /import \{ routeHostControlDispatch \} from '\.\.\/\.\.\/routes\/host-control-dispatch\.js';/);
  assert.match(SERVER, /routeHostControlDispatch\(req, res, \{/);
  assert.match(HOST_DISPATCH, /import \{ routeHostControl \} from '\.\/host-control-routes\.js';/);
  assert.match(HOST_DISPATCH, /await routeHostControl\(req, res, \{/);
});

test('server supplies host-control scope it owns, never caller-supplied scope', () => {
  const start = HOST_DISPATCH.indexOf("if (!(req.url || '').startsWith('/api/host-control'))");
  const end = HOST_DISPATCH.lastIndexOf('return false;');
  assert.ok(start >= 0 && end > start, 'host-control dispatch block must be locatable');
  const block = HOST_DISPATCH.slice(start, end);

  // Scope comes from server state, not from the request.
  assert.match(block, /activeProjectId\b/);
  assert.match(block, /activeSessionId\b/);
  assert.match(block, /allowedOrigins: ALLOWED_ORIGINS/);
  assert.match(block, /maxBodyBytes: MAX_BODY_BYTES/);

  // Both scope values must be derived from server-owned state: the active slug's
  // registered lifecycle identity (not env-pair-only startup) and the session
  // header token (never caller JSON). The resolver is injected to both control
  // service and event ingest so they can never disagree.
  assert.match(HOST_DISPATCH, /activeProjectId\s*=\s*sessionToken\s*&&\s*env\.NOUS_DATABASE_URL/, 'identity is resolved only for a bound session');
  assert.match(HOST_DISPATCH, /resolveRegisteredLifecycleProjectId/, 'uses durable registry resolver');
  assert.match(HOST_DISPATCH, /resolveCanonicalExecution\s*=\s*createCanonicalExecutionResolver/, 'resolver injected once for both surface and ingest');
  assert.match(HOST_DISPATCH, /composeMandatoryTaskProjection/, 'dispatch injects the default-off task-context composer');
  assert.ok(/const composeTaskContext:[^\n]+ = \(execution\) => composeMandatoryTaskProjection\(/.test(block),
    'one server-owned composer is shared by native admission and controls');
  assert.ok(/createHostControlService\(\{ resolveCanonicalExecution, composeTaskContext \}\)/.test(block));
  assert.match(HOST_DISPATCH, /resolveKnowledgeOverview:\s*\(input\)\s*=>\s*resolveOrientationKnowledgeOverview\(input,\s*\{\s*env:\s*process\.env\s*\}\)/s,
    'task composer receives the existing flag-gated K4 resolver lazily');
  assert.match(HOST_DISPATCH, /registeredProjectSlug:\s*requestProject/,
    'knowledge scope comes from the server-resolved registered project');
  assert.match(HOST_DISPATCH, /capsuleId:\s*execution\.taskContextIdentity\?\.capsuleId\s*\?\?\s*''/, 'missing legacy capsule identity is never fabricated');
  assert.match(HOST_DISPATCH, /databaseUrl:\s*env\.NOUS_DATABASE_URL/, 'composer uses the same server-owned lifecycle database');
  // Deliberately amended (approved 2026-09-08 K5 correction): the production
  // cache is now wired — ONE server-lifetime PostgreSQL-backed cache passed
  // into the composer. The guard flips from "stays unwired" to pinning the
  // exact wiring shape so a second cache instance or a caller-supplied cache
  // cannot appear silently.
  assert.match(SERVER, /createPostgresCompiledContextCache\(\{\s*databaseUrl:\s*env\.NOUS_DATABASE_URL\s*\}\)/,
    'one server-owned postgres cache built from the lifecycle database');
  assert.match(SERVER, /taskContextCache,/);
  assert.match(HOST_DISPATCH, /cache:\s*taskContextCache/, 'the composer receives the single server-lifetime cache');
  assert.equal((SERVER.match(/createPostgresCompiledContextCache\(/g) ?? []).length, 1,
    'exactly one cache instance per server lifetime');
  assert.equal((HOST_DISPATCH.match(/createPostgresCompiledContextCache\(/g) ?? []).length, 0,
    'host-control-dispatch must never instantiate a second cache');

  // Session scope is the ALREADY-RESOLVED bound session, never a second raw
  // header read. A re-extract would resurrect a token that resolution rejected
  // as stale and pair it with the server default project.
  assert.match(HOST_DISPATCH, /const sessionToken\s*=\s*requestSession\.boundSessionToken/, 'host control reuses the trusted bound session');
  assert.doesNotMatch(block, /extractSessionToken/, 'the seam must not re-read the raw session header');
  assert.doesNotMatch(block, /resolveSession\(/, 'the seam must not run a second session lookup');

  // Neither a full resolveSession lookup nor any caller-passed scope crosses.
  assert.doesNotMatch(SERVER, /const resolved = await resolveSession\(req, null, \{ autoInit: false \}\);/);
  assert.doesNotMatch(HOST_DISPATCH, /const resolved = await resolveSession\(req, null, \{ autoInit: false \}\);/);

  // The host owns provider/model/worktree/command/executable/cwd/credentials.
  // None of them may be configured from the Nous side of this seam.
  for (const forbidden of [
    /\bmodel\b/i,
    /\bcommand\b/i,
    /\bexecutable\b/i,
    /\bcwd\b/i,
    /\bworktree\b/i,
    /\bapiKey\b/i,
    /\bcredential/i,
    /\bwsUrl\b/i,
    /\bwebsocket\b/i,
    /\bport\b/i,
    /\bapproval/i,
  ]) {
    assert.doesNotMatch(block, forbidden, `host-control wiring must not carry ${forbidden}`);
  }
});

test('host-control is auth-protected and rate-limited like every other control surface', () => {
  // Starting and stopping admitted work is the most privileged thing this
  // server exposes. It must sit behind the default-deny /api bearer-token and
  // rate-limit gate, not below it, with GET /api/health as the sole exemption.
  assert.doesNotMatch(SERVER, /\bPROTECTED_PREFIXES\b/, 'default-open prefix list must stay removed');
  const fnBlock = declarationBlock(SERVER, 'function requiresProtection(', '\n}');
  assert.match(fnBlock, /method === 'GET' && url === '\/api\/health'/);
  assert.match(fnBlock, /replace\(\/\\\/\+\/g,\s*'\/'\)/);
  assert.ok(
    fnBlock.indexOf("url === '/api/health'") < fnBlock.indexOf("replace(/\\/+"),
    'raw GET /api/health exemption must run before slash collapsing so //api/health stays protected',
  );
  assert.match(fnBlock, /pathname === '\/api' \|\| pathname\.startsWith\('\/api\/'\)/);
  assert.match(fnBlock, /split\('\/'\)\.filter\(Boolean\)\[0\] === 'api'/);
  assert.equal((fnBlock.match(/return false;/g) ?? []).length, 1, 'GET /api/health must be the only exemption');
  assert.doesNotMatch(fnBlock, /host-control/, 'host-control must never be exempted from protection');

  // The gate runs before the fan-in, so registration must come after it.
  const gateIdx = SERVER.indexOf('if (requiresProtection(req.method, req.url))');
  assert.ok(gateIdx >= 0, 'protection gate must exist in server.ts');
  assert.ok(
    gateIdx < SERVER.indexOf('routeHostControlDispatch(req, res, {'),
    'host-control must be registered after the protection gate',
  );
});

test('the native credential authorizes admission exclusively, and reads only alongside the API token', () => {
  // Two boundaries meet at this gate and neither may absorb the other.
  //
  // Admission stays reachable ONLY by the native credential: the top-level API
  // token must not become a second way to start work. Desktop reads are the
  // opposite — the website preview reaches them with the API token through the
  // Vite proxy, so the native credential is an ADDITIONAL path, not a
  // replacement, or the browser UI loses its own data.
  const gateStart = SERVER.indexOf('if (requiresProtection(req.method, req.url))');
  assert.ok(gateStart >= 0, 'the protection gate marker must exist');
  const gate = SERVER.slice(
    gateStart,
    SERVER.indexOf('const requestSession = await requestSessionScope(req)'),
  );
  assert.ok(gate.length > 0, 'the protection gate must be locatable');
  // Comments are allowed to sit between the condition and its branches, so the
  // branch is matched on its own line rather than adjacent to the condition.
  assert.match(gate, /isNativeAdmissionPath\(req\.url\)/,
    'admission must be distinguished from ordinary protected paths');
  assert.match(gate, /^\s*\?\s*nativeAuthorized\s*$/m,
    'admission must resolve to the native credential alone');
  assert.match(gate, /authorized\(req\)\s*\|\|\s*nativeAuthorized/,
    'every other protected path keeps API-token auth and gains the native credential');

  // The renderer must never be able to spend this credential itself. A fetch
  // from the webview always carries an Origin; the Rust host's loopback request
  // does not, so an absent Origin is what separates them.
  assert.match(gate, /req\.headers\.origin === undefined\s*&&\s*nativeEndpoint\.authorized\(/s,
    'a native-credential request must carry no Origin');
  assert.match(gate, /nativeEndpoint\.authorized\(req\.url, req\.headers\.authorization, req\.method\)/,
    'the method must reach the allow-list so a read path cannot be written');
});

test('host-control seam never imports a host-specific execution controller', () => {
  const adapter = readFileSync(
    join(ROOT, 'architecture/src/lib/integrations/host-control-adapter.ts'),
    'utf8',
  );
  const routes = readFileSync(
    join(ROOT, 'architecture/src/routes/host-control-routes.ts'),
    'utf8',
  );
  for (const source of [adapter, routes]) {
    assert.doesNotMatch(source, /claude-code-adapter\.js/);
    assert.doesNotMatch(source, /@anthropic-ai\//);
    assert.doesNotMatch(source, /child_process/);
  }
});

test('the execution ledger keeps TEXT project identity, so slug resolution stays correct', () => {
  // Pins the premise the host-control resolver depends on. If someone migrates
  // orchestration project identity to a projects(id) UUID, this fails and the
  // resolver plus its tests must be updated in the SAME change rather than the
  // resolver being "fixed" to a UUID against a TEXT column.
  const executions = readFileSync(
    join(ROOT, 'architecture/db/migrations/2026-08-29_orchestration_execution_identity.sql'),
    'utf8',
  );
  const submissions = readFileSync(
    join(ROOT, 'architecture/db/migrations/2026-08-15_orchestration_submissions.sql'),
    'utf8',
  );

  assert.match(executions, /project_id\s+TEXT\s+NOT\s+NULL/i,
    'orchestration_executions.project_id must stay TEXT for slug identity to be correct');
  assert.match(submissions, /project_id\s+TEXT\s+NOT\s+NULL/i,
    'orchestration_submissions.project_id must stay TEXT');
  // No UUID foreign key into projects: that is what would make a UUID resolver right.
  assert.doesNotMatch(executions, /project_id\s+UUID/i);
  assert.doesNotMatch(executions, /REFERENCES\s+projects\s*\(/i);
});

test('host-control persistence resolver adds no schema or migration of its own', () => {
  const resolver = readFileSync(
    join(ROOT, 'architecture/src/lib/persistence/host-control-executions.ts'),
    'utf8',
  );
  assert.doesNotMatch(resolver, /CREATE TABLE/i);
  assert.doesNotMatch(resolver, /ALTER TABLE/i);
  assert.doesNotMatch(resolver, /INSERT INTO/i);
  assert.doesNotMatch(resolver, /UPDATE /i);
  assert.doesNotMatch(resolver, /DELETE /i);
});

/**
 * Claude reference adapter honesty.
 *
 * The whole value of the capability flags is that a false one means "the host
 * genuinely cannot do this". A future edit that flips stop/liveInput/
 * nativeResume to true without a real host API would turn the seam into a
 * confident lie, so the honest shape is pinned here rather than left to review.
 */
const CLAUDE_ADAPTER = readFileSync(
  join(ROOT, 'architecture/src/lib/integrations/claude/host-control-adapter.ts'),
  'utf8',
);

/**
 * Slices the declaration a guard is about, failing loudly when its marker is
 * absent.
 *
 * Without the index assertion this is a silent-vacuity trap: `indexOf` returns
 * -1 on a rename, `slice(-1)` yields the file's LAST CHARACTER, and every
 * `doesNotMatch` below then passes against a one-character string. The guard
 * would report green while checking nothing at all — so a rename plus a newly
 * added `prompt` field would sail through. Asserting the marker exists is what
 * makes these forbidden-field tests non-vacuous, and the non-empty block check
 * catches a present marker whose terminator moved.
 */
function declarationBlock(source: string, marker: string, terminator: string): string {
  const index = source.indexOf(marker);
  assert.ok(
    index >= 0,
    `guard marker ${JSON.stringify(marker)} not found; a rename must update this guard rather than silently voiding it`,
  );
  const [block] = source.slice(index).split(terminator);
  assert.ok(
    block.length > marker.length,
    `guard marker ${JSON.stringify(marker)} produced an empty block; check its ${JSON.stringify(terminator)} terminator`,
  );
  return block;
}

test('the Claude reference adapter advertises only genuinely supported controls', () => {
  const block = declarationBlock(CLAUDE_ADAPTER, 'export const CLAUDE_HOST_CONTROL_CONTROLS', '});');
  assert.match(block, /start:\s*true/);
  assert.match(block, /stop:\s*false/);
  assert.match(block, /liveInput:\s*false/);
  assert.match(block, /nativeResume:\s*false/);
});

test('the Claude reference adapter never chooses host-owned execution parameters', () => {
  // The start intent is the only thing Nous hands the host. Its shape is the
  // enforcement point: no field may exist for a prompt, a model, or any other
  // host-owned decision.
  const intent = declarationBlock(CLAUDE_ADAPTER, 'export type ClaudeStartIntent', '};');
  for (const forbidden of [
    /\bprompt\b/i,
    /\btranscript\b/i,
    /\bmodel\b/i,
    /\bprovider\b/i,
    /\bcommand\b/i,
    /\bexecutable\b/i,
    /\bcwd\b/i,
    /\bworktree\b/i,
    /\bapiKey\b/i,
    /\bcredential/i,
    /\bpermission/i,
  ]) {
    assert.doesNotMatch(intent, forbidden, `start intent must not carry ${forbidden}`);
  }
  // Nous does not spawn the host: delivery is injected, never executed here.
  assert.doesNotMatch(CLAUDE_ADAPTER, /child_process|spawn\(|exec\(/);
  assert.doesNotMatch(CLAUDE_ADAPTER, /@anthropic-ai\//);
});

test('a renamed declaration fails these guards instead of voiding them', () => {
  // The regression this pins: with a bare `indexOf`/`slice`, renaming either
  // declaration made `slice(-1)` return one character, and every forbidden-field
  // assertion passed against it. Here the rename must FAIL loudly.
  const renamed = CLAUDE_ADAPTER
    .replace(/ClaudeStartIntent/g, 'ClaudeLaunchIntent')
    .replace(/CLAUDE_HOST_CONTROL_CONTROLS/g, 'CLAUDE_CONTROLS_V2');

  for (const [marker, terminator] of [
    ['export type ClaudeStartIntent', '};'],
    ['export const CLAUDE_HOST_CONTROL_CONTROLS', '});'],
  ] as const) {
    assert.throws(
      () => declarationBlock(renamed, marker, terminator),
      /not found/,
      `${marker} must fail closed when renamed`,
    );
  }

  // And a present marker whose terminator moved must not yield an empty block.
  assert.throws(
    () => declarationBlock(CLAUDE_ADAPTER, 'export type ClaudeStartIntent', 'export type ClaudeStartIntent'),
    /empty block/,
  );
});

test('fake-host adapter tests are never labelled native proof', () => {
  // The unit suite drives the adapter with in-process fakes. It must say so,
  // and it must not spawn a host — otherwise a reader could cite it as
  // evidence that a real Claude Code process was involved.
  const unit = readFileSync(
    join(ROOT, 'architecture/src/lib/integrations/claude/__tests__/host-control-adapter.test.ts'),
    'utf8',
  );
  assert.match(unit, /NOT NATIVE PROOF/);
  assert.doesNotMatch(unit, /child_process|spawnSync/);

  // The genuine gate must stay opt-in: CLI presence alone must never start a
  // real billable process during an ordinary test run.
  const native = readFileSync(
    join(ROOT, 'architecture/src/lib/integrations/claude/__tests__/host-control-native.acceptance.test.ts'),
    'utf8',
  );
  assert.match(native, /NOUS_GENUINE_HOST_ACCEPTANCE/);
  assert.match(native, /skip: gate\.run \? false : gate\.reason/);
  assert.match(native, /spawnSync/);
});
