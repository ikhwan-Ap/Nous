/**
 * Sibling project-identity parity.
 *
 * Recent Work already proves a registered non-env project through the canonical
 * `projects` registry. Overview and the workspace projection are the same read
 * surface for the same routes, so they must resolve identity the same way:
 * a registered project resolves, an unregistered slug still fails closed, and
 * an injected resolver stays authoritative without touching the database.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readLifecycleOverview } from '../overview.js';
import { readLifecycleWorkspaceProjection } from '../workspace-projection.js';
import { resolveRegisteredLifecycleProjectId } from '../project-identity.js';

/** Env pairs only the startup project, exactly as a real deployment does. */
const ENV = { NOUS_PROJECT_SLUG: 'nous', NOUS_PROJECT_ID: 'lifecycle-proj-nous' };

function projectionState(projectId: string) {
  return {
    schemaVersion: '1' as const,
    projectId,
    lastEventId: '12',
    plans: {
      'plan-a@v1': {
        plan: {
          schemaVersion: '1',
          planId: 'plan-a',
          planVersion: 'v1',
          state: 'active',
          requirements: [{ requirementId: 'req-1', title: 'Sibling identity parity' }],
          acceptanceCriteria: [{
            acceptanceId: 'acc-1',
            requirementId: 'req-1',
            required: true,
            closureClass: 'deterministic',
            status: 'open',
            approvalStatus: 'not_required',
            blockers: [],
            evidence: [],
          }],
        },
        lastEventId: '10',
        lastGeneration: 1,
      },
    },
    tasks: {
      'task-a': { planId: 'plan-a', planVersion: 'v1', status: 'started', lastEventId: '11', lastGeneration: 1 },
    },
    hostSessions: {},
  };
}

/**
 * Registry-backed fake: `projects` holds the registered slugs, and lifecycle
 * state exists per resolved project id. Every SQL call is recorded so a test can
 * prove identity was resolved against the registry rather than assumed.
 */
function registryClient(registered: string[], states: Record<string, unknown>) {
  const calls: string[] = [];
  return {
    calls,
    async query(sql: string, params: unknown[] = []) {
      calls.push(sql.replace(/\s+/g, ' ').trim().slice(0, 48));
      if (/FROM projects/i.test(sql)) {
        const slug = String(params[0]);
        return { rows: registered.includes(slug) ? [{ project_id: slug }] : [] };
      }
      if (/lifecycle_projection_state/i.test(sql)) {
        const state = states[String(params[0])];
        return state
          ? { rows: [{ state, last_event_id: '12', updated_at: '2026-08-23T00:00:00.000Z' }] }
          : { rows: [] };
      }
      return { rows: [] };
    },
  };
}

test('registered non-env project resolves through the canonical projects registry for lifecycle overview', async () => {
  const client = registryClient(['alpha'], { alpha: projectionState('alpha') });
  const result = await readLifecycleOverview({ projectSlug: 'alpha' }, { client, env: ENV });

  assert.equal(result.state, 'ready', `expected ready, got ${JSON.stringify(result)}`);
  if (result.state !== 'ready') return;
  assert.equal(result.overview.projectSlug, 'alpha');
  assert.equal(result.overview.projectId, 'alpha');
  // Identity must be proven against the registry, never assumed from the slug.
  assert.ok(client.calls.some((sql) => /FROM projects/i.test(sql)));
});

test('registered non-env project resolves through the canonical projects registry for workspace projection', async () => {
  const client = registryClient(['alpha'], { alpha: projectionState('alpha') });
  const result = await readLifecycleWorkspaceProjection({ projectSlug: 'alpha' }, { client, env: ENV });

  assert.equal(result.state, 'ready', `expected ready, got ${JSON.stringify(result)}`);
  if (result.state !== 'ready') return;
  assert.deepEqual(result.workspace.project, { slug: 'alpha', id: 'alpha' });
  assert.ok(client.calls.some((sql) => /FROM projects/i.test(sql)));
});

test('overview and workspace projection serve each registered project under its own identity', async () => {
  const states = { alpha: projectionState('alpha'), beta: projectionState('beta') };

  for (const slug of ['alpha', 'beta'] as const) {
    const overview = await readLifecycleOverview({ projectSlug: slug }, {
      client: registryClient(['alpha', 'beta'], states),
      env: ENV,
    });
    assert.equal(overview.state, 'ready');
    if (overview.state !== 'ready') return;
    assert.equal(overview.overview.projectId, slug);

    const workspace = await readLifecycleWorkspaceProjection({ projectSlug: slug }, {
      client: registryClient(['alpha', 'beta'], states),
      env: ENV,
    });
    assert.equal(workspace.state, 'ready');
    if (workspace.state !== 'ready') return;
    assert.equal(workspace.workspace.project.id, slug);
  }
});

test('an unregistered slug still fails closed on both sibling surfaces', async () => {
  const overviewClient = registryClient(['alpha'], { alpha: projectionState('alpha') });
  assert.deepEqual(
    await readLifecycleOverview({ projectSlug: 'not-registered' }, { client: overviewClient, env: ENV }),
    { state: 'unavailable', reason: 'project_identity_unmapped' },
  );
  // The registry was consulted, but no lifecycle state was ever read.
  assert.equal(overviewClient.calls.some((sql) => /lifecycle_projection_state/i.test(sql)), false);

  const workspaceClient = registryClient(['alpha'], { alpha: projectionState('alpha') });
  assert.deepEqual(
    await readLifecycleWorkspaceProjection({ projectSlug: 'not-registered' }, { client: workspaceClient, env: ENV }),
    { state: 'unavailable', reason: 'project_identity_unmapped' },
  );
  assert.equal(workspaceClient.calls.some((sql) => /lifecycle_projection_state/i.test(sql)), false);
});

test('an injected resolver stays authoritative and fails closed without any database call', async () => {
  const overviewClient = registryClient(['alpha'], { alpha: projectionState('alpha') });
  assert.deepEqual(
    await readLifecycleOverview({ projectSlug: 'alpha' }, {
      client: overviewClient,
      env: ENV,
      resolveProjectId: () => null,
    }),
    { state: 'unavailable', reason: 'project_identity_unmapped' },
  );
  assert.deepEqual(overviewClient.calls, []);

  const workspaceClient = registryClient(['alpha'], { alpha: projectionState('alpha') });
  assert.deepEqual(
    await readLifecycleWorkspaceProjection({ projectSlug: 'alpha' }, {
      client: workspaceClient,
      env: ENV,
      resolveProjectId: () => null,
    }),
    { state: 'unavailable', reason: 'project_identity_unmapped' },
  );
  assert.deepEqual(workspaceClient.calls, []);
});

test('the shared resolver keeps env pairing authoritative for the startup project', async () => {
  const client = registryClient(['nous', 'alpha'], {});
  // The env pair may legitimately map a slug to a *different* lifecycle id.
  assert.equal(await resolveRegisteredLifecycleProjectId('nous', client, ENV), 'lifecycle-proj-nous');
  // Env is answered without a registry read at all.
  assert.deepEqual(client.calls, []);

  assert.equal(await resolveRegisteredLifecycleProjectId('alpha', client, ENV), 'alpha');
  assert.equal(await resolveRegisteredLifecycleProjectId('ghost', client, ENV), null);
  // Caller-supplied text that is not a legal slug never reaches the database.
  const before = client.calls.length;
  assert.equal(await resolveRegisteredLifecycleProjectId('bad slug!', client, ENV), null);
  assert.equal(client.calls.length, before);
});
