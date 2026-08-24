/**
 * Server wiring: no route context may be handed a process-global mutable
 * active project.
 *
 * The defect was structural — `let activeProjectSlug` at module scope, mutated
 * by POST /api/project and read by every downstream route context. These guards
 * assert the structure that made cross-session interference possible is gone,
 * so a future edit cannot quietly reintroduce a shared mutable slug.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const serverSource = readFileSync(join(import.meta.dirname, '..', '..', 'server.ts'), 'utf8');
const governanceSource = readFileSync(join(import.meta.dirname, '..', 'governance-routes.ts'), 'utf8');

test('wiring: the server declares no reassignable module-scope active project', () => {
  assert.doesNotMatch(
    serverSource,
    /^let activeProjectSlug/m,
    'a mutable module-scope slug is what let two sessions interfere',
  );
});

test('wiring: no handler assigns to a shared active-project variable', () => {
  assert.doesNotMatch(
    serverSource,
    /activeProjectSlug\s*=\s*[^=]/,
    'the active project must never be reassigned at process scope',
  );
  assert.doesNotMatch(
    governanceSource,
    /setActiveProjectSlug/,
    'the governance route must not carry a process-global setter',
  );
});

test('wiring: route contexts receive a per-request scope, not a captured global', () => {
  // Every `activeProjectSlug:` passed into a route context must be fed by the
  // per-request resolution, never a bare captured identifier.
  const contextFields = [...serverSource.matchAll(/activeProjectSlug:\s*([^,\n]+)/g)].map((m) => m[1].trim());
  assert.ok(contextFields.length > 0, 'route contexts still take an active project');
  for (const field of contextFields) {
    assert.notEqual(field, 'activeProjectSlug', 'a captured module-scope slug must not be forwarded to a route');
  }
});

test('wiring: the browser route scope is per-request too', () => {
  const projectSlugFields = [...serverSource.matchAll(/projectSlug:\s*([^,\n}]+)/g)].map((m) => m[1].trim());
  for (const field of projectSlugFields) {
    assert.notEqual(field, 'activeProjectSlug', 'browser routes must not be scoped by a shared mutable slug');
  }
});

test('wiring: the server resolves a session scope before dispatching routes', () => {
  assert.match(
    serverSource,
    /resolveSessionProjectSlug|sessionBindings/,
    'the server must resolve a session-bound project for each request',
  );
});

test('wiring: startup cleanup uses the immutable configured project, not a mutable one', () => {
  // Startup has no request and therefore no session: it must use the configured
  // default explicitly rather than whatever a later switch happened to leave behind.
  const cleanupCall = serverSource.match(/cleanupOldSelections\([^)]*\)/)?.[0] ?? '';
  assert.ok(cleanupCall, 'startup selection cleanup still runs');
  assert.doesNotMatch(cleanupCall, /\|\| 'nous'/, 'startup must not invent a project identity');
});
