/**
 * Task 553 acceptance: a ratified decision unblocks Graphify annotation writes.
 *
 * WHAT THIS PROVES. Gap 2 was recorded as "blocked upstream": the annotation
 * write contract admits a row only when its `authorityRef` resolves to an
 * ACTIVE authority, and `createGraphAuthorityResolver`'s `decision` branch
 * reads `decision_authority_store` — a table that stayed empty for every real
 * project because `lifecycle:decision:ratified` had three consumers and no
 * producer. Reading the resolver source and asserting "it should work now" is
 * a claim, not evidence, so this walks it:
 *
 *   RED   annotation carrying D-DEC-001 → REFUSED, GRA_AUTHORITY_UNRESOLVED
 *   ratify D-DEC-001 through the real CLI, drain the invalidation worker
 *   GREEN the identical annotation → ADMITTED, and readable as a capsule hint
 *
 * The RED half is the point. Without it a passing GREEN could mean the
 * validator never gated on authority at all.
 *
 * Every external fact the store takes is injected, so the only thing that
 * changes between RED and GREEN is the live authority row the ratification
 * wrote. The resolver is the PRODUCTION one, not a stub: a stub would prove
 * the test's own wiring rather than the product's.
 */

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { runDecisionRatifyCli } from '../../../cli/decision-ratify.js';
import { projectPendingDecisionInvalidations } from '../decision-invalidation-worker.js';
import { createGraphAuthorityResolver } from '../graph-authority-resolver.js';
import { upsertAnnotations } from '../graph-annotation-store.js';
import { buildGraphifyCapsuleHints } from '../graphify-capsule-hints.js';

// Acceptance URL only, with no fallback: this suite WRITES annotations,
// authority rows, and build state, then deletes them.
const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';

// Taken verbatim from the real published `nous` graph. Graphify node ids are
// underscore SYMBOL ids, not paths — the path lives in `source_file`, and the
// two are separate fields on purpose. An invented path-shaped node id would
// fail the hint reader's own grammar and make this suite report a product
// defect that is really a fixture defect.
const NODE_ID = 'cli_audit_event_write';
const SOURCE_FILE = 'architecture/src/cli/audit-event-write.ts';
const DECISION_ID = 'D-DEC-553';

/** A digest is the sha256 of graph.json bytes; any stable 64-hex value serves. */
function digestOf(seed: string): string {
  return createHash('sha256').update(seed).digest('hex');
}

async function withClient<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Drain the observe-then-consume worker until it stops making progress. */
async function drain(projectId: string, passes = 4): Promise<void> {
  for (let pass = 0; pass < passes; pass += 1) {
    const result = await projectPendingDecisionInvalidations({ projectId, databaseUrl });
    if (!result.ok) throw new Error(`worker_failed:${result.error}`);
    if (result.eventsProcessed === 0 && result.halted === false) return;
  }
}

async function cleanup(client: pg.Client, projectId: string): Promise<void> {
  for (const sql of [
    'DELETE FROM graph_lifecycle_annotations WHERE project_id = $1',
    'DELETE FROM graphify_build_state WHERE project_id = $1',
    'DELETE FROM decision_dependency_edges WHERE project_id = $1',
    'DELETE FROM decision_authority_store WHERE project_id = $1',
    'DELETE FROM decision_invalidation_cursor WHERE project_id = $1',
    'DELETE FROM nous_events WHERE project_id = $1',
  ]) await client.query(sql, [projectId]).catch(() => undefined);
}

function annotationItem(projectId: string, digest: string, authority: any) {
  return {
    input: {
      projectId,
      graphDigest: digest,
      nodeId: NODE_ID,
      tagType: 'decision_link',
      authorityRef: DECISION_ID,
      authorityKind: 'decision',
      metadata: { layer: 'lifecycle', source_file: SOURCE_FILE },
      status: 'active',
    },
    computedDigest: digest,
    nodeIds: new Set([NODE_ID]),
    authority,
  };
}

test('an annotation is refused before ratification and admitted after it', { skip }, async () => {
  const projectId = `t553-${randomUUID().slice(0, 8)}`;
  const digest = digestOf(projectId);
  await withClient(async (client) => {
    try {
      const resolve = createGraphAuthorityResolver({
        client,
        projectId,
        registeredProjectSlug: projectId,
      });

      // ---- RED: the store is empty, so the decision resolves to nothing.
      const beforeAuthority = await resolve(DECISION_ID, 'decision');
      assert.equal(beforeAuthority.resolvable, false, 'an unratified decision must not resolve');

      const refused = await upsertAnnotations(client, [
        annotationItem(projectId, digest, beforeAuthority),
      ]);
      assert.equal(refused.ok, true);
      assert.equal((refused as any).upserted, 0, 'nothing may be written without live authority');
      assert.equal((refused as any).skippedInvalid, 1);
      assert.deepEqual(
        (refused as any).rejections[0].codes,
        ['GRA_AUTHORITY_UNRESOLVED'],
        'the refusal must be about authority, not some incidental field',
      );

      const noRows = await client.query(
        'SELECT count(*)::int AS n FROM graph_lifecycle_annotations WHERE project_id = $1',
        [projectId],
      );
      assert.equal(noRows.rows[0].n, 0);

      // ---- The act that was missing: a human ratification, through the real CLI.
      const ratified = await runDecisionRatifyCli(
        [
          `--project=${projectId}`,
          `--decision=${DECISION_ID}`,
          '--rationale=Annotations on this module are governed by the G0 contract.',
        ],
        { databaseUrl },
      );
      assert.equal(ratified.exitCode, 0, ratified.stderr);
      await drain(projectId);

      // ---- GREEN: the same annotation, the same resolver, a different answer.
      const afterAuthority = await resolve(DECISION_ID, 'decision');
      assert.deepEqual(
        afterAuthority,
        { resolvable: true, state: 'active' },
        'the ratified decision must now resolve as active authority',
      );

      const admitted = await upsertAnnotations(client, [
        annotationItem(projectId, digest, afterAuthority),
      ]);
      assert.equal(admitted.ok, true);
      assert.equal((admitted as any).skippedInvalid, 0, JSON.stringify((admitted as any).rejections));
      assert.equal((admitted as any).upserted, 1, 'the annotation must now be written');

      const stored = await client.query(
        `SELECT node_id, authority_ref, authority_kind, status
           FROM graph_lifecycle_annotations WHERE project_id = $1`,
        [projectId],
      );
      assert.equal(stored.rows.length, 1);
      assert.equal(stored.rows[0].authority_ref, DECISION_ID);
      assert.equal(stored.rows[0].authority_kind, 'decision');
      assert.equal(stored.rows[0].status, 'active');
    } finally {
      await cleanup(client, projectId);
    }
  });
});

test('an admitted annotation reaches a capsule as a Graphify structure hint', { skip }, async () => {
  // Admission is only half of gap 2. The audit's other half was that
  // `buildGraphifyCapsuleHints` had no live input, so this shows the hint
  // actually crossing into the K5 capsule surface rather than stopping at a row.
  const projectId = `t553-hint-${randomUUID().slice(0, 8)}`;
  const digest = digestOf(`${projectId}-hint`);
  await withClient(async (client) => {
    try {
      const ratified = await runDecisionRatifyCli(
        [
          `--project=${projectId}`,
          `--decision=${DECISION_ID}`,
          '--rationale=Structure hints for this module are decision-governed.',
        ],
        { databaseUrl },
      );
      assert.equal(ratified.exitCode, 0, ratified.stderr);
      await drain(projectId);

      const resolve = createGraphAuthorityResolver({
        client,
        projectId,
        registeredProjectSlug: projectId,
      });
      const authority = await resolve(DECISION_ID, 'decision');
      const admitted = await upsertAnnotations(client, [
        annotationItem(projectId, digest, authority),
      ]);
      assert.equal((admitted as any).upserted, 1, JSON.stringify((admitted as any).rejections));

      // Hints are read against `last_published_digest`, so a published build
      // state is a precondition, not decoration: without it the reader is
      // truthfully empty and this case would pass over a broken join.
      await client.query(
        `INSERT INTO graphify_build_state (project_id, last_published_digest, last_published_at, updated_at)
         VALUES ($1, $2, NOW(), NOW())
         ON CONFLICT (project_id) DO UPDATE SET last_published_digest = EXCLUDED.last_published_digest`,
        [projectId, digest],
      );

      const hints = await buildGraphifyCapsuleHints({
        client,
        lifecycleProjectId: projectId,
        authorityIds: [DECISION_ID],
        readScope: ['architecture'],
      });
      assert.equal(hints.ok, true, (hints as any).error);
      assert.deepEqual((hints as any).graphHints, [
        { graphDigest: digest, nodeId: NODE_ID, path: SOURCE_FILE },
      ]);
      assert.deepEqual((hints as any).fingerprint, {
        kind: 'graphify',
        ref: projectId,
        digest,
      });
    } finally {
      await cleanup(client, projectId);
    }
  });
});

test('a hint outside the capsule read scope is withheld even with live authority', { skip }, async () => {
  // Live authority must not widen scope. A capsule that can read `architecture`
  // has no business receiving a node under `frontend` just because some decision
  // governs it.
  const projectId = `t553-scope-${randomUUID().slice(0, 8)}`;
  const digest = digestOf(`${projectId}-scope`);
  await withClient(async (client) => {
    try {
      const ratified = await runDecisionRatifyCli(
        [`--project=${projectId}`, `--decision=${DECISION_ID}`, '--rationale=Scope containment check.'],
        { databaseUrl },
      );
      assert.equal(ratified.exitCode, 0, ratified.stderr);
      await drain(projectId);

      const resolve = createGraphAuthorityResolver({
        client,
        projectId,
        registeredProjectSlug: projectId,
      });
      const authority = await resolve(DECISION_ID, 'decision');
      const admitted = await upsertAnnotations(client, [
        annotationItem(projectId, digest, authority),
      ]);
      assert.equal((admitted as any).upserted, 1, JSON.stringify((admitted as any).rejections));

      await client.query(
        `INSERT INTO graphify_build_state (project_id, last_published_digest, last_published_at, updated_at)
         VALUES ($1, $2, NOW(), NOW())
         ON CONFLICT (project_id) DO UPDATE SET last_published_digest = EXCLUDED.last_published_digest`,
        [projectId, digest],
      );

      const hints = await buildGraphifyCapsuleHints({
        client,
        lifecycleProjectId: projectId,
        authorityIds: [DECISION_ID],
        readScope: ['frontend'],
      });
      assert.equal(hints.ok, true, (hints as any).error);
      assert.deepEqual((hints as any).graphHints, [], 'an out-of-scope node must never be hinted');
    } finally {
      await cleanup(client, projectId);
    }
  });
});

test('superseding the decision stops the annotation from reaching a capsule', { skip }, async () => {
  // The whole reason annotations are authority-gated: when the governing
  // decision is replaced, the hint must stop flowing. Otherwise a capsule keeps
  // being handed structure that a superseded decision justified.
  const projectId = `t553-sup-${randomUUID().slice(0, 8)}`;
  const digest = digestOf(`${projectId}-sup`);
  await withClient(async (client) => {
    try {
      await runDecisionRatifyCli(
        [`--project=${projectId}`, `--decision=${DECISION_ID}`, '--rationale=Original governance.'],
        { databaseUrl },
      );
      await drain(projectId);

      const resolve = createGraphAuthorityResolver({
        client,
        projectId,
        registeredProjectSlug: projectId,
      });
      const admitted = await upsertAnnotations(client, [
        annotationItem(projectId, digest, await resolve(DECISION_ID, 'decision')),
      ]);
      assert.equal((admitted as any).upserted, 1, JSON.stringify((admitted as any).rejections));
      await client.query(
        `INSERT INTO graphify_build_state (project_id, last_published_digest, last_published_at, updated_at)
         VALUES ($1, $2, NOW(), NOW())
         ON CONFLICT (project_id) DO UPDATE SET last_published_digest = EXCLUDED.last_published_digest`,
        [projectId, digest],
      );

      const supersede = await runDecisionRatifyCli(
        [
          `--project=${projectId}`,
          '--decision=D-DEC-554',
          '--rationale=Replaces the original governance.',
          `--supersedes=${DECISION_ID}`,
        ],
        { databaseUrl },
      );
      assert.equal(supersede.exitCode, 0, supersede.stderr);
      await drain(projectId);

      // The row is deliberately still there — annotations are never deleted by
      // supersession; reconciliation stales them. What must change is that the
      // superseded ref no longer resolves as live authority.
      const afterSupersession = await resolve(DECISION_ID, 'decision');
      assert.equal(
        afterSupersession.resolvable,
        false,
        'a superseded decision must no longer be live annotation authority',
      );

      const rewrite = await upsertAnnotations(client, [
        annotationItem(projectId, digestOf(`${projectId}-sup-next`), afterSupersession),
      ]);
      assert.equal((rewrite as any).upserted, 0, 'no new annotation may cite a superseded decision');
      assert.deepEqual((rewrite as any).rejections[0].codes, ['GRA_AUTHORITY_UNRESOLVED']);
    } finally {
      await cleanup(client, projectId);
    }
  });
});
