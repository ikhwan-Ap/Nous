#!/usr/bin/env npx tsx
/**
 * Graphify lifecycle annotation — the operator surface (gap 2).
 *
 *   npx tsx architecture/src/cli/graph-annotate.ts \
 *     --project=nous --slug=nous \
 *     --node=cli_audit_event_write \
 *     --tag=task_link --kind=task --authority=gap-2-annotation-producer-live
 *
 * This is the missing producer for `graph_lifecycle_annotations`.
 * `upsertAnnotations` had no production caller at all, so the table stayed
 * empty for every real project and `buildGraphifyCapsuleHints` — which reads
 * ONLY that table — returned an empty hint set no matter how much structure
 * Graphify had published. The reconcile lane in the publication worker was
 * likewise reconciling nothing.
 *
 * Two facts are deliberately NOT caller parameters:
 *
 *   - the graph digest, and
 *   - the node-id set the annotation is validated against.
 *
 * Both are READ from the published canonical build: the digest from
 * `graphify_build_state.last_published_digest`, the node set from the canonical
 * `graph.json` whose sha256 must equal that digest. A caller-supplied digest
 * would let an operator annotate a graph that was never published, and a
 * caller-supplied node set would let them assert a node exists — which is the
 * one thing `validateAnnotationWrite`'s `GRA_NODE_ID_ABSENT` check exists to
 * refuse. `source_file` is read from the node itself for the same reason: it is
 * the path a capsule hint resolves to, so it must come from the graph, not from
 * whoever is typing.
 *
 * Argv-driven like `decision-ratify`, not stdin-JSON like
 * `orchestration-dispatch`: this records a human act of binding lifecycle
 * authority onto a structure node, not a machine-produced envelope.
 */
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withNousEventClient, closeNousEventPool } from '../lib/events/store.js';
import {
  GRAPH_AUTHORITY_KINDS,
  GRAPH_DIGEST_RE,
  GRAPH_TAG_TYPES,
} from '../lib/lifecycle/graph-annotations.js';
import { createGraphAuthorityResolver } from '../lib/lifecycle/graph-authority-resolver.js';
import {
  upsertAnnotations,
  type AnnotationQueryClient,
} from '../lib/lifecycle/graph-annotation-store.js';
import { parseGraphNodeIds } from '../lib/lifecycle/graphify-publication-worker.js';
import { normalizeProjectSlug } from '../lib/persistence/project-ensure.js';

type WithClient = <T>(
  fn: (client: AnnotationQueryClient) => Promise<T>,
) => Promise<{ ok: true; value: T } | { ok: false; error: string }>;

export type GraphAnnotateOptions = {
  databaseUrl?: string;
  nousRoot?: string;
  /** Reads the canonical `graph.json` bytes; injected so the parse/digest path is testable. */
  readGraph?: (path: string) => Buffer;
  withClient?: WithClient;
  closePool?: () => Promise<void>;
};

type CliOutput = { exitCode: number; stdout: string; stderr: string };

function failure(error: string): CliOutput {
  return { exitCode: 1, stdout: '', stderr: `graph_annotate_failed:${error}\n` };
}

function arg(argv: readonly string[], name: string): string {
  const prefix = `--${name}=`;
  const found = argv.find((item) => item.startsWith(prefix));
  return found === undefined ? '' : found.slice(prefix.length).trim();
}

/**
 * The published digest is a CLAIM about what canonical holds. It is verified
 * against the bytes rather than trusted, exactly as the publication worker
 * verifies a bundle before adopting it: a row that has run ahead of the
 * filesystem would otherwise let this write annotations keyed to a digest whose
 * node set nobody can reproduce.
 */
function readPublishedGraph(
  bytes: Buffer,
  publishedDigest: string,
): { ok: true; nodeIds: Set<string> } | { ok: false; error: string } {
  if (createHash('sha256').update(bytes).digest('hex') !== publishedDigest) {
    return { ok: false, error: 'canonical_digest_mismatch' };
  }
  const nodeIds = parseGraphNodeIds(bytes);
  if (!nodeIds) return { ok: false, error: 'graph_unreadable' };
  return { ok: true, nodeIds };
}

/** The node's own `source_file`, which is the path a capsule hint resolves to. */
function nodeSourceFile(bytes: Buffer, nodeId: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    return null;
  }
  const nodes = (parsed as { nodes?: unknown })?.nodes;
  if (!Array.isArray(nodes)) return null;
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    if ((node as { id?: unknown }).id !== nodeId) continue;
    const sourceFile = (node as { source_file?: unknown }).source_file;
    return typeof sourceFile === 'string' && sourceFile ? sourceFile : null;
  }
  return null;
}

export async function runGraphAnnotateCli(
  argv: readonly string[],
  options: GraphAnnotateOptions = {},
): Promise<CliOutput> {
  const databaseUrl = options.databaseUrl ?? process.env.NOUS_DATABASE_URL ?? '';
  const closePool = options.closePool ?? closeNousEventPool;
  try {
    if (!databaseUrl) return failure('no_database_url');

    // Both identities are required with no environment fallback, for the reason
    // `decision-ratify` states: an env-defaulted project silently binds an
    // authority onto whatever project the shell happens to name. The lifecycle
    // key and the registered slug are separate identities and are never assumed
    // equal, so both are typed.
    const projectId = arg(argv, 'project');
    if (!projectId) return failure('missing_project');
    let slug: string;
    try {
      slug = normalizeProjectSlug(arg(argv, 'slug'));
    } catch {
      return failure('missing_or_invalid_slug');
    }

    const nodeId = arg(argv, 'node');
    if (!nodeId) return failure('missing_node');
    const authorityRef = arg(argv, 'authority');
    if (!authorityRef) return failure('missing_authority');

    const authorityKind = arg(argv, 'kind');
    if (!(GRAPH_AUTHORITY_KINDS as readonly string[]).includes(authorityKind)) {
      return failure('invalid_kind');
    }
    const tagType = arg(argv, 'tag');
    if (!(GRAPH_TAG_TYPES as readonly string[]).includes(tagType)) {
      return failure('invalid_tag');
    }

    const nousRoot = options.nousRoot ?? process.env.NOUS_ROOT ?? process.cwd();
    const readGraph = options.readGraph ?? ((path: string) => readFileSync(path));
    const withClient: WithClient =
      options.withClient
      ?? ((fn) => withNousEventClient(fn as never, databaseUrl) as never);

    const outcome = await withClient(async (client) => {
      const stateRows = await client.query(
        'SELECT last_published_digest FROM graphify_build_state WHERE project_id = $1',
        [projectId],
      );
      const digest = stateRows.rows?.[0]?.last_published_digest
        ? String(stateRows.rows[0].last_published_digest)
        : '';
      // Nothing published means there is no structure to annotate. Writing here
      // would create a row keyed to a digest no consumer will ever match.
      if (!GRAPH_DIGEST_RE.test(digest)) return failure('no_publication');

      let bytes: Buffer;
      try {
        bytes = readGraph(join(nousRoot, 'projects', slug, 'runtime', 'graphify', 'graph.json'));
      } catch {
        return failure('graph_unreadable');
      }
      const graph = readPublishedGraph(bytes, digest);
      if (!graph.ok) return failure(graph.error);

      const sourceFile = nodeSourceFile(bytes, nodeId);
      // An annotation with no path can never become a capsule hint — the hint
      // reader drops any row whose `source_file` fails its path bounds. Refusing
      // is honest; writing a permanently-invisible row is not.
      if (!sourceFile) return failure('node_has_no_source_file');

      const resolveAuthority = createGraphAuthorityResolver({
        client,
        projectId,
        registeredProjectSlug: slug,
      });
      const authority = await resolveAuthority(authorityRef, authorityKind);

      const result = await upsertAnnotations(client, [
        {
          input: {
            projectId,
            graphDigest: digest,
            nodeId,
            tagType,
            authorityRef,
            authorityKind,
            metadata: { source_file: sourceFile },
            status: 'active',
          },
          computedDigest: digest,
          nodeIds: graph.nodeIds,
          authority,
        },
      ]);
      if (!result.ok) return failure('store_failed');
      // A rejected item is reported by the store as a skip, not an error. Exiting
      // 0 on that would tell an operator their annotation landed when the
      // validator refused it — the node absent from the published graph, or the
      // authority not active. The bounded codes are the validator's own.
      if (result.skippedInvalid > 0) {
        return failure(`annotation_rejected:${(result.rejections[0]?.codes ?? []).join(',')}`);
      }

      return {
        exitCode: 0,
        stdout: `${JSON.stringify({
          // Counted from `RETURNING id`, so an identical replay reports
          // UNCHANGED rather than claiming a second annotation was created.
          status: result.upserted === 0 ? 'ANNOTATION_UNCHANGED' : 'ANNOTATION_UPSERTED',
          projectId,
          graphDigest: digest,
          nodeId,
          path: sourceFile,
          tagType,
          authorityRef,
          authorityKind,
        })}\n`,
        stderr: '',
      };
    });

    // The connection error is never echoed: a driver message can carry the
    // connection string, and this writes to an operator's terminal.
    if (!outcome.ok) return failure('client_failed');
    return outcome.value;
  } catch {
    return failure('annotate_failed');
  } finally {
    await closePool().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const output = await runGraphAnnotateCli(process.argv.slice(2));
  if (output.stdout) process.stdout.write(output.stdout);
  if (output.stderr) process.stderr.write(output.stderr);
  process.exitCode = output.exitCode;
}

if (
  process.argv[1]
  && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])
) void main();
