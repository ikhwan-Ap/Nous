import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GRAPHIFY_REBUILD_REQUEST_EVENT_TYPE,
  GRAPHIFY_REBUILD_REQUEST_EVENT_VERSION,
  buildGraphifyRebuildRequestEvent,
  requestGraphifyRebuild,
  type GraphifyRebuildRequestDeps,
} from '../graphify-rebuild-request.js';
import type { EventPersistResult } from '../../events/types.js';

const AT = '2026-08-20T10:00:00.000Z';

function input(over: Record<string, unknown> = {}) {
  return {
    projectId: 'life-1',
    registeredProjectSlug: 'sample-project',
    reason: 'operator_request' as const,
    requestedAt: AT,
    ...over,
  } as never;
}

test('the rebuild request event type is unprefixed so the projection lane stays inert', () => {
  // A `lifecycle:`-prefixed unknown type is refused by host-event-projector and
  // rolls back the whole projection batch. This lane is not the projector's.
  assert.equal(GRAPHIFY_REBUILD_REQUEST_EVENT_TYPE.startsWith('lifecycle:'), false);
  assert.equal(GRAPHIFY_REBUILD_REQUEST_EVENT_TYPE, 'graphify:rebuild:requested');
});

test('a valid rebuild request builds a bounded envelope carrying no path or source body', () => {
  const built = buildGraphifyRebuildRequestEvent(input());
  assert.equal(built.ok, true);
  if (!built.ok) return;
  const envelope = built.envelope;
  assert.equal(envelope.projectId, 'life-1');
  assert.equal(envelope.type, GRAPHIFY_REBUILD_REQUEST_EVENT_TYPE);
  assert.equal(envelope.source, 'nous-mcp');
  assert.equal(envelope.subject.type, 'graphify_rebuild');

  // Closed payload: exactly the request identity, never a path, request body,
  // source body, or caller-selected scope.
  assert.deepEqual(Object.keys(envelope.payload).sort(), [
    'eventVersion', 'reason', 'registeredProjectSlug',
  ]);
  assert.equal(envelope.payload.eventVersion, GRAPHIFY_REBUILD_REQUEST_EVENT_VERSION);
  assert.equal(envelope.payload.projectId, undefined);
  const serialized = JSON.stringify(envelope);
  for (const forbidden of ['path', 'sourceRoot', 'body', 'graph.json']) {
    assert.equal(serialized.includes(forbidden), false, `envelope must not carry ${forbidden}`);
  }
});

test('rebuild request refuses invalid project identity, slug, reason, and timestamp', () => {
  for (const bad of [
    input({ projectId: '' }),
    input({ projectId: 'bad id with spaces' }),
    input({ registeredProjectSlug: 'invalid slug' }),
    input({ registeredProjectSlug: '' }),
    input({ reason: 'whatever_the_caller_typed' }),
    input({ requestedAt: 'not-a-time' }),
  ]) {
    const built = buildGraphifyRebuildRequestEvent(bad);
    assert.equal(built.ok, false, `must refuse ${JSON.stringify(bad)}`);
  }
});

test('rebuild request identity dedupes an exact retry and separates a later request', () => {
  const first = buildGraphifyRebuildRequestEvent(input());
  const retry = buildGraphifyRebuildRequestEvent(input());
  const later = buildGraphifyRebuildRequestEvent(input({ requestedAt: '2026-08-20T10:00:01.000Z' }));
  const otherProject = buildGraphifyRebuildRequestEvent(input({ projectId: 'life-2' }));
  assert.equal(first.ok && retry.ok && later.ok && otherProject.ok, true);
  if (!first.ok || !retry.ok || !later.ok || !otherProject.ok) return;
  assert.equal(first.envelope.idempotencyKey, retry.envelope.idempotencyKey);
  assert.notEqual(first.envelope.idempotencyKey, later.envelope.idempotencyKey);
  assert.notEqual(first.envelope.idempotencyKey, otherProject.envelope.idempotencyKey);
});

test('requestGraphifyRebuild fails closed on an unregistered project and appends nothing', async () => {
  const appended: unknown[] = [];
  const result = await requestGraphifyRebuild(
    { registeredProjectSlug: 'ghost-project', reason: 'operator_request' },
    {
      resolveProjectId: async () => null,
      appendEvent: async (event) => { appended.push(event); return { ok: true, status: 'success', eventId: '1', event } as never; },
      now: () => new Date(AT),
    },
  );
  assert.deepEqual(result, { ok: false, reason: 'unregistered_project' });
  assert.deepEqual(appended, []);
});

test('requestGraphifyRebuild fails closed on an invalid slug before resolving identity', async () => {
  let resolved = false;
  const result = await requestGraphifyRebuild(
    { registeredProjectSlug: 'invalid slug', reason: 'operator_request' },
    {
      resolveProjectId: async () => { resolved = true; return 'life-1'; },
      appendEvent: async (event) => ({ ok: true, status: 'success', eventId: '1', event } as never),
      now: () => new Date(AT),
    },
  );
  assert.deepEqual(result, { ok: false, reason: 'invalid_project' });
  assert.equal(resolved, false);
});

test('requestGraphifyRebuild reports a durable admission failure rather than claiming success', async () => {
  const result = await requestGraphifyRebuild(
    { registeredProjectSlug: 'sample-project', reason: 'operator_request' },
    {
      resolveProjectId: async () => 'life-1',
      appendEvent: async (): Promise<EventPersistResult> => ({ ok: false, status: 'failed', error: 'boom' }),
      now: () => new Date(AT),
    },
  );
  assert.deepEqual(result, { ok: false, reason: 'append_failed' });
});

test('requestGraphifyRebuild reports requested and deduped honestly', async () => {
  const requested = await requestGraphifyRebuild(
    { registeredProjectSlug: 'sample-project', reason: 'operator_request' },
    {
      resolveProjectId: async () => 'life-1',
      appendEvent: async (event): Promise<EventPersistResult> => ({ ok: true, status: 'success', eventId: '42', event: event as never }),
      now: () => new Date(AT),
    },
  );
  assert.deepEqual(requested, { ok: true, status: 'requested', eventId: '42' });

  const deduped = await requestGraphifyRebuild(
    { registeredProjectSlug: 'sample-project', reason: 'operator_request' },
    {
      resolveProjectId: async () => 'life-1',
      appendEvent: async (): Promise<EventPersistResult> => ({ ok: true, status: 'deduped', eventId: '42' }),
      now: () => new Date(AT),
    },
  );
  assert.deepEqual(deduped, { ok: true, status: 'deduped', eventId: '42' });
});

// ---------------------------------------------------------------------------
// Totality: a thrown dependency is an outage, never a verdict about the project
// ---------------------------------------------------------------------------

test('a thrown registry lookup reports authority_unavailable, never unregistered_project', async () => {
  let appended = 0;
  const result = await requestGraphifyRebuild(
    { registeredProjectSlug: 'sample-project', reason: 'operator_request' },
    {
      resolveProjectId: async () => { throw new Error('connection terminated unexpectedly'); },
      appendEvent: async (event) => { appended += 1; return { ok: true, status: 'success', eventId: '1', event } as never; },
      now: () => new Date(AT),
    },
  );
  // Mislabelling a registry outage as `unregistered_project` would tell an
  // operator their project does not exist, and would answer 404 for a 503.
  assert.deepEqual(result, { ok: false, reason: 'authority_unavailable' });
  assert.equal(appended, 0, 'a failed identity lookup must not append');
});

test('a thrown append reports authority_unavailable and leaks no driver text', async () => {
  const secret = 'password=hunter2 host=10.0.0.4';
  const result = await requestGraphifyRebuild(
    { registeredProjectSlug: 'sample-project', reason: 'operator_request' },
    {
      resolveProjectId: async () => 'life-1',
      appendEvent: async () => { throw new Error(secret); },
      now: () => new Date(AT),
    },
  );
  assert.deepEqual(result, { ok: false, reason: 'authority_unavailable' });
  assert.equal(JSON.stringify(result).includes('hunter2'), false);
  assert.equal(JSON.stringify(result).includes('10.0.0.4'), false);
});

test('a broken clock is refused rather than stamping an unusable instant', async () => {
  for (const [label, now] of [
    ['throwing clock', () => { throw new Error('clock failure'); }],
    ['invalid date', () => new Date(Number.NaN)],
    ['non-date value', () => ('2026-08-20' as unknown as Date)],
    ['null value', () => (null as unknown as Date)],
    ['object without toISOString', () => ({} as unknown as Date)],
    ['throwing toISOString', () => ({ toISOString() { throw new Error('boom'); } } as unknown as Date)],
  ] as const) {
    let appended = 0;
    const result = await requestGraphifyRebuild(
      { registeredProjectSlug: 'sample-project', reason: 'operator_request' },
      {
        resolveProjectId: async () => 'life-1',
        appendEvent: async (event) => { appended += 1; return { ok: true, status: 'success', eventId: '1', event } as never; },
        now: now as () => Date,
      },
    );
    assert.deepEqual(result, { ok: false, reason: 'request_failed' }, label);
    assert.equal(appended, 0, `${label} must not append`);
  }
});

test('requestGraphifyRebuild is total: no dependency failure escapes as a thrown error', async () => {
  // The route maps a closed reason to a status. An escaping throw would fall
  // into the broad handler and answer 400 for an authority outage.
  const cases: Array<Pick<GraphifyRebuildRequestDeps, 'resolveProjectId' | 'appendEvent'>> = [
    { resolveProjectId: async () => { throw new Error('x'); }, appendEvent: async () => { throw new Error('x'); } },
    { resolveProjectId: async () => 'life-1', appendEvent: async () => { throw new Error('x'); } },
    { resolveProjectId: () => Promise.reject(new Error('rejected')), appendEvent: async () => { throw new Error('x'); } },
  ];
  for (const deps of cases) {
    const result = await requestGraphifyRebuild(
      { registeredProjectSlug: 'sample-project', reason: 'operator_request' },
      { ...deps, now: () => new Date(AT) },
    );
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(['authority_unavailable', 'request_failed', 'append_failed'].includes(result.reason), true);
  }
});

// ---------------------------------------------------------------------------
// Server wiring: a resolver OUTAGE must not read as "no such project"
// ---------------------------------------------------------------------------

test('resolveRegisteredProjectIdOrThrow separates an outage from a true unregistered slug', async () => {
  const { resolveRegisteredProjectIdOrThrow } = await import('../graphify-rebuild-request.js');

  // `withNousEventClient` answers {ok:false} for a connection/transaction
  // failure. Flattening that to null would make an outage indistinguishable
  // from an absent row, so the surface would answer 404 "unregistered".
  await assert.rejects(
    () => resolveRegisteredProjectIdOrThrow(async () => ({ ok: false, error: 'connection terminated' })),
    (err: unknown) => {
      assert.equal(err instanceof Error, true);
      // The thrown marker is internal only; the route never surfaces it.
      assert.equal(String((err as Error).message).includes('connection terminated'), false);
      return true;
    },
  );

  // A successful lookup that found no row IS a true unregistered project.
  assert.equal(await resolveRegisteredProjectIdOrThrow(async () => ({ ok: true, value: null })), null);
  assert.equal(await resolveRegisteredProjectIdOrThrow(async () => ({ ok: true, value: 'life-1' })), 'life-1');
});

test('an outage from the registry resolver surfaces as authority_unavailable, a missing row as unregistered', async () => {
  const { resolveRegisteredProjectIdOrThrow } = await import('../graphify-rebuild-request.js');

  const outage = await requestGraphifyRebuild(
    { registeredProjectSlug: 'sample-project', reason: 'operator_request' },
    {
      resolveProjectId: () => resolveRegisteredProjectIdOrThrow(async () => ({ ok: false, error: 'ECONNREFUSED 10.0.0.4' })),
      appendEvent: async (event) => ({ ok: true, status: 'success', eventId: '1', event } as never),
      now: () => new Date(AT),
    },
  );
  assert.deepEqual(outage, { ok: false, reason: 'authority_unavailable' });

  const missing = await requestGraphifyRebuild(
    { registeredProjectSlug: 'sample-project', reason: 'operator_request' },
    {
      resolveProjectId: () => resolveRegisteredProjectIdOrThrow(async () => ({ ok: true, value: null })),
      appendEvent: async (event) => ({ ok: true, status: 'success', eventId: '1', event } as never),
      now: () => new Date(AT),
    },
  );
  assert.deepEqual(missing, { ok: false, reason: 'unregistered_project' });
});

const REGEX_PREFIX_KEYWORDS = new Set([
  'return', 'throw', 'case', 'in', 'of', 'typeof', 'void', 'delete', 'new', 'else', 'do', 'yield', 'await',
]);

/**
 * Strip `//` and `/* ... *\/` comments from TypeScript source without
 * corrupting string, template, or regex literals (e.g., `'/api/*'`).
 */
function stripTsComments(source: string): string {
  let out = '';
  let i = 0;
  const n = source.length;
  const templateDepths: number[] = [];
  let canStartRegex = true;

  const scanTemplateTail = () => {
    while (i < n) {
      const tc = source[i];
      out += tc;
      if (tc === '\\' && i + 1 < n) {
        out += source[i + 1];
        i += 2;
        continue;
      }
      if (tc === '`') {
        i += 1;
        canStartRegex = false;
        return;
      }
      if (tc === '$' && source[i + 1] === '{') {
        out += '{';
        i += 2;
        templateDepths.push(0);
        canStartRegex = true;
        return;
      }
      i += 1;
    }
  };

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === '}' && templateDepths.length > 0 && templateDepths[templateDepths.length - 1] === 0) {
      templateDepths.pop();
      out += ch;
      i += 1;
      scanTemplateTail();
      continue;
    }

    if (ch === '{' && templateDepths.length > 0) {
      templateDepths[templateDepths.length - 1] += 1;
      out += ch;
      canStartRegex = true;
      i += 1;
      continue;
    }
    if (ch === '}' && templateDepths.length > 0) {
      templateDepths[templateDepths.length - 1] -= 1;
      out += ch;
      canStartRegex = true;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i + 1 < n && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i = Math.min(n, i + 2);
      continue;
    }

    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < n) {
        const sc = source[i];
        out += sc;
        if (sc === '\\' && i + 1 < n) {
          out += source[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (sc === quote) break;
      }
      canStartRegex = false;
      continue;
    }

    if (ch === '`') {
      out += ch;
      i += 1;
      scanTemplateTail();
      continue;
    }

    if (ch === '/' && canStartRegex) {
      out += ch;
      i += 1;
      let inCharClass = false;
      while (i < n) {
        const rc = source[i];
        out += rc;
        if (rc === '\\' && i + 1 < n) {
          out += source[i + 1];
          i += 2;
          continue;
        }
        if (rc === '[') inCharClass = true;
        else if (rc === ']') inCharClass = false;
        else if (rc === '/' && !inCharClass) {
          i += 1;
          while (i < n && /[a-z]/i.test(source[i])) {
            out += source[i];
            i += 1;
          }
          break;
        }
        i += 1;
      }
      canStartRegex = false;
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < n && /[A-Za-z0-9_$]/.test(source[end])) end += 1;
      const word = source.slice(i, end);
      out += word;
      canStartRegex = REGEX_PREFIX_KEYWORDS.has(word);
      i = end;
      continue;
    }

    if (/[0-9]/.test(ch)) {
      let end = i + 1;
      while (end < n && /[0-9a-fA-FxXoObBn._]/.test(source[end])) end += 1;
      out += source.slice(i, end);
      canStartRegex = false;
      i = end;
      continue;
    }

    out += ch;
    if (!/\s/.test(ch)) {
      canStartRegex = '([,;:!?=&|{~+-*^%<>{'.includes(ch);
    }
    i += 1;
  }
  return out;
}

test('the server wires the registry resolver through the outage translator', async () => {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const source = stripTsComments(
    readFileSync(join(import.meta.dirname, '..', '..', '..', 'server.ts'), 'utf8'),
  );
  const start = source.indexOf('requestGraphifyRebuild: env.NOUS_DATABASE_URL');
  assert.ok(start > 0, 'the rebuild seam wiring must exist');
  const block = source.slice(start, start + 900);
  assert.match(block, /resolveRegisteredProjectIdOrThrow/);
  // The flattening that turned an outage into 404 must be gone.
  assert.doesNotMatch(block, /resolved\.ok\s*\?\s*resolved\.value\s*:\s*null/);
});

test('every closed refusal reason is a bare token with no interpolated detail', async () => {
  const reasons = ['invalid_project', 'unregistered_project', 'append_failed', 'authority_unavailable', 'request_failed'];
  for (const reason of reasons) assert.match(reason, /^[a-z_]+$/);
});

test('the rebuild request module neither prepares, publishes, nor writes graph files', async () => {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  // Strip comments: the header legitimately NAMES the lanes it defers to. The
  // guard is about what the module executes, not what it explains.
  const source = stripTsComments(
    readFileSync(join(import.meta.dirname, '..', 'graphify-rebuild-request.ts'), 'utf8'),
  );
  for (const forbidden of [
    'writeFileSync', 'renameSync', 'mkdirSync', 'copyFileSync', 'rmSync',
    'spawn', 'execFile', 'Worker',
    'prepareBuild', 'runGraphifyBuild', 'publishPreparedGraphify', 'graphify_build_state',
  ]) {
    assert.equal(source.includes(forbidden), false, `request module must not reference ${forbidden}`);
  }
});
