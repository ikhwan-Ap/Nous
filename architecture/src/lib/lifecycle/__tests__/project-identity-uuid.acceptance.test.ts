/**
 * Task 557 acceptance: durable slug → lifecycle UUID resolution, on disposable
 * PostgreSQL.
 *
 * WHY THIS NEEDS A REAL DATABASE. The defect is a PostgreSQL type error, not a
 * logic error, so a fake client cannot reproduce it: `projects.id` is UUID and
 * `projects.slug` is TEXT, and 46 public tables key `project_id` as UUID while
 * 21 key it as TEXT. Handing a slug to a UUID-keyed table raises
 *
 *   22P02  invalid input syntax for type uuid: "nous"
 *
 * which is measured, not hypothetical — `nous` is registered as
 * `890050af-…` and its 392 ledger events are all stamped with the SLUG form,
 * while `nous_events` as a whole carries both forms (408 slug, 300 UUID).
 *
 * The damage is not the error itself but what callers do with it. A lane whose
 * list step must return a bare array flattens the rejection into `[]` and then
 * reports a clean, drained, zero-work pass over a real backlog. That false-idle
 * has already been fixed twice, locally, in two different modules — and
 * seventeen call sites across the tree still re-issue `SELECT id FROM projects
 * WHERE slug = $1` with their own private failure handling. This suite pins the
 * shared resolver those sites should converge on, so the next lane that crosses
 * into a UUID-keyed table cannot repeat the same silent bug a third time.
 *
 * `resolveProjectUuid` must therefore be: exact (no fuzzy matching), read-only
 * (a publication lane may never bring a project into existence as a side
 * effect of publishing into it), and fail-closed (an unregistered slug is
 * `null`, never a fabricated or defaulted id).
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { resolveProjectUuid } from '../project-identity.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';

async function withClient<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

test('resolveProjectUuid: a registered slug resolves to its projects.id UUID', {
  skip,
}, async () => {
  await withClient(async (client) => {
    const slug = `t557-${randomUUID().slice(0, 8)}`;
    const { rows } = await client.query(
      `INSERT INTO projects (id, slug, name, type, lifecycle_stage)
       VALUES (gen_random_uuid(), $1, $1, 'agent_bootstrap', 'local')
       RETURNING id::text AS id`,
      [slug],
    );
    const expected = String(rows[0].id);
    try {
      const resolved = await resolveProjectUuid(slug, client as never);
      assert.equal(
        resolved,
        expected,
        'a registered slug must resolve to the UUID the projects row actually holds',
      );

      // The resolved value must be usable against a UUID-keyed table. This is
      // the whole point: the unresolved slug raises 22P02 here.
      const usable = await client.query(
        'SELECT count(*)::int AS n FROM evidence_publication_reservations WHERE project_id = $1',
        [resolved],
      );
      assert.equal(typeof usable.rows[0].n, 'number');

      await assert.rejects(
        client.query(
          'SELECT count(*)::int AS n FROM evidence_publication_reservations WHERE project_id = $1',
          [slug],
        ),
        /invalid input syntax for type uuid/,
        'the raw slug must still be rejected by PostgreSQL — that is the bug being resolved away',
      );
    } finally {
      await client.query('DELETE FROM projects WHERE slug = $1', [slug]).catch(() => undefined);
    }
  });
});

test('resolveProjectUuid: a UUID passes through without a second lookup', {
  skip,
}, async () => {
  await withClient(async (client) => {
    const slug = `t557-uuid-${randomUUID().slice(0, 8)}`;
    const { rows } = await client.query(
      `INSERT INTO projects (id, slug, name, type, lifecycle_stage)
       VALUES (gen_random_uuid(), $1, $1, 'agent_bootstrap', 'local')
       RETURNING id::text AS id`,
      [slug],
    );
    const uuid = String(rows[0].id);
    try {
      // Callers on the direct API already hold the UUID. Passing it through
      // unchanged is what lets one resolver serve both that path and the CLI
      // lane that only knows the slug.
      assert.equal(await resolveProjectUuid(uuid, client as never), uuid);
    } finally {
      await client.query('DELETE FROM projects WHERE slug = $1', [slug]).catch(() => undefined);
    }
  });
});

test('resolveProjectUuid: an unregistered slug fails closed and creates nothing', {
  skip,
}, async () => {
  await withClient(async (client) => {
    const slug = `t557-absent-${randomUUID().slice(0, 8)}`;
    const before = await client.query('SELECT count(*)::int AS n FROM projects');

    assert.equal(
      await resolveProjectUuid(slug, client as never),
      null,
      'an unregistered slug must resolve to null rather than a fabricated id',
    );

    // Read-only is a security property, not an optimization: a lane must not be
    // able to bring a project into existence as a side effect of resolving it.
    const after = await client.query('SELECT count(*)::int AS n FROM projects');
    assert.equal(after.rows[0].n, before.rows[0].n, 'resolution must never register a project');
    const created = await client.query('SELECT 1 FROM projects WHERE slug = $1', [slug]);
    assert.equal(created.rows.length, 0);
  });
});

test('resolveProjectUuid: malformed identity never reaches the database', {
  skip,
}, async () => {
  await withClient(async (client) => {
    // Shape-check before query. A value that is neither a UUID nor a valid slug
    // is caller-supplied text, and sending it to PostgreSQL is how injection
    // surface and 22P02 noise both get in.
    let queries = 0;
    const counting = {
      query: (sql: string, params?: unknown[]) => {
        queries += 1;
        return client.query(sql, params);
      },
    };

    for (const malformed of [
      '',
      '   ',
      "nous'; DROP TABLE projects; --",
      'a'.repeat(200),
      'has space',
      '-leading-dash',
    ]) {
      assert.equal(
        await resolveProjectUuid(malformed, counting as never),
        null,
        `malformed identity ${JSON.stringify(malformed)} must resolve to null`,
      );
    }
    assert.equal(queries, 0, 'malformed identity must be refused before any query is issued');
  });
});
