import { realpathSync } from 'node:fs';
import { isAbsolute, normalize, resolve } from 'node:path';
import { mcpGraphifyQuery, mcpGraphifyStatus } from '../../lib/integrations/graphify.js';
import { recallDecisionAuthority } from '../../lib/lifecycle/decision-authority-recall.js';
import { resolveLifecycleProjectId } from '../../lib/lifecycle/overview.js';
import { getArtifactDetail } from '../../lib/persistence/artifact-query.js';
import { inspectEvidence } from '../../lib/persistence/evidence-inspect.js';
import {
  memoryCheckpoint,
  memoryRecall,
  memoryStatus,
} from '../../lib/persistence/memory-hybrid.js';
import { ensureProject } from '../../lib/persistence/project-ensure.js';
import { getCodeIndex } from '../../lib/search/code-index.js';
import {
  aggregateConfidence,
  buildContext,
  searchSources,
  searchSourcesForTopic,
} from '../../lib/search/search.js';
import { looksLikeSecretPath } from '../../lib/security/redaction.js';
import {
  repoDiffFiles,
  repoDiffHunks,
  repoDiffStat,
  repoReadFileGuarded,
  repoRecentCommits,
  repoSearch,
  repoShowCommit,
  repoStatus,
} from '../../lib/security/repo-tools.js';
import {
  buildProjectBrief,
  formatProjectBrief,
  getTaskIndex,
  summarizeTaskIndex,
} from '../../lib/tools/task-source.js';
import type {
  McpHandlerContext,
  McpToolArgs,
  McpToolHandler,
} from '../handler-context.js';

export const READ_FACADE_ROUTES = {
  workspace: {
    summary: 'project_brief',
    tasks: 'task_index',
    ensure: 'project_ensure',
  },
  authority: {
    search: 'governance_memory_search',
    decision: 'quiet_decision_lookup',
  },
  repo: {
    status: 'repo_status',
    diff_stat: 'repo_diff_stat',
    diff_files: 'repo_diff_files',
    diff_hunks: 'repo_diff_hunks',
    show_commit: 'repo_show_commit',
    recent_commits: 'repo_recent_commits',
    read_file: 'repo_read_file',
    search: 'repo_search',
  },
  graph: {
    status: 'graphify_status',
    query: 'graphify_query',
    summary: 'code_index_summary',
  },
  evidence: {
    inspect: 'evidence_inspect',
    promote: 'promote_to_evidence',
  },
  memory: {
    recall: 'memory_recall',
    status: 'memory_status',
    checkpoint: 'memory_checkpoint',
  },
} as const;

type FacadeName = keyof typeof READ_FACADE_ROUTES;

/**
 * Mutation modes routed through a read facade but never advertised in its
 * schema enum. They remain callable only when the neutral policy layer
 * authorizes the protected operation (trusted startup grant), so the
 * published default_agent contract stays read-oriented.
 */
const HIDDEN_MODES: Readonly<Record<FacadeName, readonly string[]>> = {
  workspace: ['ensure'],
  authority: [],
  repo: [],
  graph: [],
  evidence: [],
  memory: [],
};

function advertisedModes(name: FacadeName): string[] {
  const hidden = HIDDEN_MODES[name];
  return Object.keys(READ_FACADE_ROUTES[name]).filter(
    (mode) => !hidden.includes(mode),
  );
}

function schema(
  name: FacadeName,
  description: string,
  properties: Record<string, unknown>,
) {
  return {
    name,
    description,
    inputSchema: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: advertisedModes(name),
        },
        ...properties,
      },
      required: ['mode'],
    },
  } as const;
}

export const WORKSPACE_TOOL = schema('workspace',
  'Read workspace state. Bootstrap scaffold (ensure) is not part of the advertised read contract; it requires explicit trusted-startup authorization.', {
    slug: { type: 'string' }, displayName: { type: 'string' },
    sourceRoot: { type: 'string' }, manualOverride: { type: 'string' },
    taskMode: { type: 'string', enum: ['summary', 'active', 'full'] },
    status: { type: 'string' }, layer: { type: 'string' },
    q: { type: 'string' }, limit: { type: 'number' },
  });
export const AUTHORITY_TOOL = schema('authority',
  'Search governance sources or resolve ratified decision authority.', {
    question: { type: 'string' }, query: { type: 'string' },
    limit: { type: 'number' }, includeMemoryTurns: { type: 'boolean' },
  });
export const REPO_TOOL = schema('repo',
  'Read live repository status, history, files, and search results.', {
    projectSlug: { type: 'string' }, base: { type: 'string' },
    files: { type: 'array', items: { type: 'string' } },
    maxLines: { type: 'number' }, hash: { type: 'string' },
    limit: { type: 'number' }, path: { type: 'string' },
    maxChars: { type: 'number' }, query: { type: 'string' },
  });
export const GRAPH_TOOL = schema('graph',
  'Read structure-only data; never treat it as PASS proof.', {
    projectSlug: { type: 'string' }, path: { type: 'string' },
    prefix: { type: 'string' }, folder: { type: 'string' },
    keyword: { type: 'string' }, limit: { type: 'number' },
  });
export const EVIDENCE_TOOL = schema('evidence',
  'Inspect evidence freshness or promote a completed case.', {
    caseId: { type: 'string' }, path: { type: 'string' },
    artifactId: { type: 'string' }, projectSlug: { type: 'string' },
    claimClass: { type: 'string', enum: ['current_state', 'historical', 'planning'] },
  });
export const MEMORY_TOOL = schema('memory',
  'Recall continuity, inspect status, or write a pointer-backed checkpoint.', {
    query: { type: 'string' }, projectSlug: { type: 'string' },
    sessionId: { type: 'string' },
    kind: { type: 'string', enum: ['turn', 'checkpoint', 'any'] },
    limit: { type: 'number' }, lastN: { type: 'number' },
    content: { type: 'string' }, path: { type: 'string' },
    evidencePath: { type: 'string' }, caseId: { type: 'string' },
    artifactId: { type: 'string' }, recordClass: { type: 'string' },
    title: { type: 'string' }, metadata: { type: 'object' },
    includeSupersededDecisionAuthority: {
      type: 'boolean',
      description:
        'Explicit historical recall: return superseded decision hits with bounded supersession annotation (isActive=false, supersededByDecisionId, active authority id/rationale, predecessor chain). Unknown decision IDs stay excluded. Default false.',
    },
  });

function invalidMode(name: FacadeName): never {
  throw new Error(
    `mode must be one of ${Object.keys(READ_FACADE_ROUTES[name]).join(', ')}`,
  );
}

function assertScopedProjectSlug(ctx: McpHandlerContext, args: McpToolArgs): string {
  const raw = args.projectSlug;
  if (raw === undefined) return ctx.projectSlug;
  if (typeof raw !== 'string') {
    throw new Error('project_scope_mismatch');
  }
  const requested = raw.trim();
  if (!requested) return ctx.projectSlug;
  if (requested !== ctx.projectSlug) {
    throw new Error('project_scope_mismatch');
  }
  return ctx.projectSlug;
}

function canonicalizeRootPath(rootPath: string): string {
  const abs = resolve(rootPath);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

function repoPath(value: unknown): string {
  const path = String(value ?? '').trim().replace(/\\/g, '/');
  if (!path) throw new Error('path is required');
  if (isAbsolute(path)) throw new Error('absolute paths are not allowed');
  const normalized = normalize(path).replace(/\\/g, '/');
  if (normalized === '..' || normalized.startsWith('../') || normalized.includes('/../')) {
    throw new Error('path traversal is not allowed');
  }
  return normalized.replace(/^\.\//, '');
}

export function createWorkspaceHandler(ctx: McpHandlerContext): McpToolHandler {
  return (args) => {
    if (args.mode === 'summary') {
      const index = getTaskIndex({ nousRoot: ctx.nousRoot, monorepoRoot: ctx.monorepoRoot });
      const brief = buildProjectBrief(index, Math.max(1, Math.min(10, Number(args.limit) || 5)));
      return {
        mode: 'project_brief',
        summary: brief.summary,
        formatted: formatProjectBrief(brief),
        stats: {
          activeCount: brief.activeCount,
          waitingPmCount: brief.waitingPmCount,
          actionableCount: brief.actionableCount,
          blockedCount: brief.blockedCount,
          uncategorizedCount: brief.uncategorizedCount,
        },
        topTasks: brief.topTasks,
        note: 'Nous pre-processed task summary. Nous tinggal presentasi dengan bahasa natural. Jauh lebih hemat dari task_index(mode=full).',
      };
    }
    if (args.mode === 'tasks') {
      const index = getTaskIndex({ nousRoot: ctx.nousRoot, monorepoRoot: ctx.monorepoRoot });
      const summary = summarizeTaskIndex(index);
      const mode = (typeof args.taskMode === 'string' ? args.taskMode : 'active').toLowerCase();
      const layer = (typeof args.layer === 'string' ? args.layer : 'all').toLowerCase();
      const status = typeof args.status === 'string' ? args.status : '';
      const q = typeof args.q === 'string' ? args.q.trim().toLowerCase() : '';
      const limit = Math.max(1, Math.min(100, Number(args.limit) || 20));
      const summaryBlock = {
        nous: summary.nous,
        project: summary.project,
        projectActiveCount: summary.projectActive.length,
        projectDanglingCount: summary.projectDangling.length,
        nousActiveCount: index.nous.filter((row) => row.status === 'in_progress' || row.status === 'planned').length,
        duplicatesCount: index.duplicates.length,
      };
      if (mode === 'summary') {
        return { mode, summary: summaryBlock, hint: 'Pakai mode=active untuk lihat task aktif, mode=full untuk semua. Tambah q="kata" untuk filter.' };
      }
      const passQ = (row: { id: string; title: string; rawStatus: string }) =>
        !q || row.id.toLowerCase().includes(q) || row.title.toLowerCase().includes(q) || row.rawStatus.toLowerCase().includes(q);
      const passStatus = (row: { status: string }) => !status || row.status === status;
      const slim = (row: typeof index.nous[number]) => ({
        id: row.id, title: row.title, status: row.status, rawStatus: row.rawStatus,
        owner: row.owner, layer: row.layer, recommended: row.recommended,
      });
      const perLayerLimit = Math.max(1, Math.floor(limit / 2));
      if (mode === 'full') {
        const nous = (layer === 'project' ? [] : index.nous).filter(passStatus).filter(passQ).slice(0, perLayerLimit).map(slim);
        const project = (layer === 'nous' ? [] : index.project).filter(passStatus).filter(passQ).slice(0, perLayerLimit).map(slim);
        return {
          mode, summary: summaryBlock, nous, project, duplicates: index.duplicates,
          filters: { status: status || null, layer, q: q || null, limit },
          truncated: { nous: index.nous.length > nous.length, project: index.project.length > project.length },
        };
      }
      const nousActive = (layer === 'project' ? [] : index.nous)
        .filter((row) => row.status === 'in_progress' || row.status === 'planned')
        .filter(passQ).slice(0, perLayerLimit).map(slim);
      const projectActive = (layer === 'nous' ? [] : summary.projectActive)
        .filter(passQ).slice(0, perLayerLimit).map(slim);
      return {
        mode: 'active', summary: summaryBlock, nousActive, projectActive,
        hint: q ? null : 'Hasil disaring ke task aktif (in_progress + planned). Pakai mode=full untuk semua, atau q="kata" untuk filter.',
      };
    }
    if (args.mode === 'ensure') {
      if (args.slug !== undefined) {
        if (typeof args.slug !== 'string') {
          throw new Error('project_scope_mismatch');
        }
        const requestedSlug = args.slug.trim();
        if (requestedSlug && requestedSlug !== ctx.projectSlug) {
          throw new Error('project_scope_mismatch');
        }
      }
      let scopedSourceRoot: string | undefined;
      if (args.sourceRoot !== undefined) {
        if (typeof args.sourceRoot !== 'string') {
          throw new Error('project_scope_mismatch');
        }
        const requestedSourceRoot = args.sourceRoot.trim();
        if (requestedSourceRoot) {
          const expectedRoot = canonicalizeRootPath(ctx.monorepoRoot);
          const actualRoot = canonicalizeRootPath(requestedSourceRoot);
          if (actualRoot !== expectedRoot) {
            throw new Error('project_scope_mismatch');
          }
          scopedSourceRoot = expectedRoot;
        }
      }
      return ensureProject({
        slug: ctx.projectSlug,
        displayName: typeof args.displayName === 'string' ? args.displayName : undefined,
        sourceRoot: scopedSourceRoot,
        manualOverride: typeof args.manualOverride === 'string' ? args.manualOverride : undefined,
      }, { nousRoot: ctx.nousRoot });
    }
    return invalidMode('workspace');
  };
}

export function createAuthorityHandler(ctx: McpHandlerContext): McpToolHandler {
  return (args) => {
    if (args.mode === 'search') {
      return (async () => {
        const query = String(args.query ?? '').trim();
        if (!query) throw new Error('query is required');
        const limit = Math.max(1, Math.min(20, Number(args.limit ?? 8)));
        const includeMemoryTurns = args.includeMemoryTurns === true;
        const sources = searchSourcesForTopic({
          nousRoot: ctx.nousRoot,
          monorepoRoot: ctx.monorepoRoot,
          projectSlug: ctx.projectSlug,
        }, 'project');
        const authoritative = searchSources(query, sources, limit * 2)
          .filter((hit) => hit.trust !== 'unverified').slice(0, limit);
        let memoryHits: Array<{ path: string; trust: string; score: number; snippet: string; source: 'memory_turn' }> = [];
        if (includeMemoryTurns) {
          try {
            const recalled = await memoryRecall(
              { query, projectSlug: ctx.projectSlug, kind: 'turn', limit: Math.min(limit, 8) },
              { nousRoot: ctx.nousRoot, defaultProjectSlug: ctx.projectSlug, artifactRegistry: ctx.artifactRegistry },
            );
            if (recalled.ok) {
              memoryHits = recalled.hits.map((hit) => ({
                path: `memory_turn:${hit.id}`,
                trust: 'continuity',
                score: hit.score,
                snippet: `[continuity only — not PASS] ${hit.contentPreview}`,
                source: 'memory_turn',
              }));
            }
          } catch { /* Continuity lookup never blocks live evidence search. */ }
        }
        const hits = [
          ...authoritative.map((hit) => ({ ...hit, source: 'file' as const })),
          ...memoryHits,
        ].slice(0, limit);
        return {
          query,
          confidence: aggregateConfidence(authoritative),
          hits: hits.map((hit) => ({
            path: hit.path, trust: hit.trust, score: hit.score,
            snippet: hit.snippet.slice(0, 600), source: hit.source,
          })),
          previewContext: buildContext(authoritative, 4000, { meta: false }),
          includeMemoryTurns,
          memoryTurnHitCount: memoryHits.length,
          notes: includeMemoryTurns
            ? ['includeMemoryTurns=true: memory turns are continuity only — not live PASS / current-state proof.']
            : ['includeMemoryTurns=false (default): memory hybrid turns excluded from search.'],
        };
      })();
    }
    if (args.mode === 'decision') {
      return (async () => {
        const question = String(args.question ?? '').trim();
        if (!question) throw new Error('question is required');
        const decisionId = question.match(/\bDEC-\d{3}\b/i)?.[0]?.toUpperCase();
        if (!decisionId) return { match: null };
        const lifecycleProjectId = (ctx.resolveLifecycleProjectId ?? resolveLifecycleProjectId)(ctx.projectSlug);
        if (!lifecycleProjectId) {
          return { match: null, error: 'unmapped_lifecycle_project', currentAuthorityVerified: false };
        }
        const authority = await (ctx.recallDecisionAuthority ?? recallDecisionAuthority)({
          projectId: lifecycleProjectId,
          decisionId,
        });
        if (!authority.ok) return { match: null, error: authority.error, currentAuthorityVerified: false };
        const current = authority.activeAuthority;
        return {
          match: {
            id: current.decisionId,
            requestedId: authority.requested.decisionId,
            source: 'decision_authority_store',
            status: current.state,
            isActive: authority.isActive,
            rationale: current.rationale,
            text: authority.isActive
              ? `${current.decisionId} — active. ${current.rationale}`
              : `${authority.requested.decisionId} was superseded by ${current.decisionId}. Current rationale: ${current.rationale}`,
            predecessorChain: authority.predecessorChain,
            supersedingDecision: authority.supersedingDecision,
          },
        };
      })();
    }
    return invalidMode('authority');
  };
}

export function createRepoHandler(ctx: McpHandlerContext): McpToolHandler {
  return (args) => {
    const slug = assertScopedProjectSlug(ctx, args);
    const cwd = ctx.monorepoRoot;
    if (args.mode === 'status') return { projectSlug: slug, cwd, status: repoStatus(cwd) ?? null };
    if (args.mode === 'diff_stat') {
      const base = typeof args.base === 'string' ? args.base.trim() : undefined;
      return { projectSlug: slug, base: base || 'HEAD', stat: repoDiffStat(cwd, base) ?? null };
    }
    if (args.mode === 'diff_files') {
      const base = typeof args.base === 'string' ? args.base.trim() : undefined;
      return { projectSlug: slug, base: base || 'HEAD', files: repoDiffFiles(cwd, base) ?? [] };
    }
    if (args.mode === 'diff_hunks') {
      const files = Array.isArray(args.files) ? args.files.map(repoPath).slice(0, 50) : [];
      const maxLines = Math.max(1, Math.min(1000, Number(args.maxLines) || 200));
      return { projectSlug: slug, files, maxLines, hunks: repoDiffHunks(cwd, files.length ? files : undefined, maxLines) ?? [] };
    }
    if (args.mode === 'show_commit') {
      const hash = String(args.hash ?? '').trim();
      if (!hash) throw new Error('hash is required');
      return { projectSlug: slug, hash, commit: repoShowCommit(cwd, hash) ?? null };
    }
    if (args.mode === 'recent_commits') {
      const parsedLimit = Number(args.limit);
      const limit = Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.max(1, Math.min(50, Math.trunc(parsedLimit)))
        : 10;
      return { projectSlug: slug, limit, commits: repoRecentCommits(cwd, limit) ?? [] };
    }
    if (args.mode === 'read_file') {
      const path = repoPath(args.path);
      if (looksLikeSecretPath(path)) {
        return { projectSlug: slug, path, blocked: true, reason: 'blocked_secret_path', content: null };
      }
      const maxChars = Math.max(1, Math.min(100000, Number(args.maxChars) || 60000));
      const read = repoReadFileGuarded(cwd, path);
      if (!read.ok) {
        if (read.reason === 'blocked_secret_path') {
          return { projectSlug: slug, path, blocked: true, reason: 'blocked_secret_path', content: null };
        }
        return { projectSlug: slug, path, truncated: false, content: null };
      }
      const content = read.content;
      return content.length > maxChars
        ? { projectSlug: slug, path, truncated: true, maxChars, totalChars: content.length, content: `${content.slice(0, maxChars)}\n\n[... truncated ...]` }
        : { projectSlug: slug, path, truncated: false, content };
    }
    if (args.mode === 'search') {
      const query = String(args.query ?? '').trim();
      if (!query) throw new Error('query is required');
      const limit = Math.max(1, Math.min(200, Number(args.limit) || 50));
      const results = repoSearch(cwd, query) ?? [];
      return { projectSlug: slug, query, limit, hits: results.slice(0, limit), total: results.length };
    }
    return invalidMode('repo');
  };
}

export function createGraphHandler(ctx: McpHandlerContext): McpToolHandler {
  return (args) => {
    if (args.mode === 'status') return mcpGraphifyStatus(ctx.nousRoot, ctx.projectSlug);
    if (args.mode === 'query') {
      return mcpGraphifyQuery(ctx.nousRoot, {
        projectSlug: ctx.projectSlug,
        path: typeof args.path === 'string' ? args.path : undefined,
        prefix: typeof args.prefix === 'string' ? args.prefix : undefined,
        folder: typeof args.folder === 'string' ? args.folder : undefined,
        keyword: typeof args.keyword === 'string' ? args.keyword : undefined,
        limit: typeof args.limit === 'number' ? args.limit : undefined,
      });
    }
    if (args.mode === 'summary') {
      const code = getCodeIndex(ctx.monorepoRoot);
      const byKind: Record<string, number> = {};
      for (const [kind, symbols] of code.byKind) byKind[kind] = symbols.size;
      return { fileCount: code.fileCount, symbolCount: code.symbols.length, byKind };
    }
    return invalidMode('graph');
  };
}

export function createEvidenceHandler(ctx: McpHandlerContext): McpToolHandler {
  return (args) => {
    const slug = assertScopedProjectSlug(ctx, args);
    if (args.mode === 'promote') {
      return (async () => {
        const caseId = String(args.caseId ?? '').trim();
        if (!caseId) throw new Error('caseId is required');
        const result = await ctx.artifactRegistry.promoteToEvidence(caseId);
        if (!result) throw new Error('Promotion failed. Case must be complete.');
        return {
          caseId,
          evidencePath: result.evidencePath,
          promoted: true,
          manifest: {
            status: result.manifest.status,
            promotedAt: result.manifest.promotedAt,
            artifactCount: result.manifest.artifacts.length,
          },
          note: 'Evidence copied to the project evidence registry. Memory continuity is managed separately.',
        };
      })();
    }
    if (args.mode === 'inspect') {
      const claimClass = args.claimClass === 'historical' || args.claimClass === 'planning'
        ? args.claimClass
        : 'current_state';
      return inspectEvidence({
        caseId: typeof args.caseId === 'string' ? args.caseId.trim() : undefined,
        path: typeof args.path === 'string' ? args.path.trim() : undefined,
        artifactId: typeof args.artifactId === 'string' ? args.artifactId.trim() : undefined,
        projectSlug: slug,
        claimClass,
      }, {
        nousRoot: ctx.nousRoot,
        artifactRegistry: ctx.artifactRegistry,
        lookupArtifact: async (id) => {
          // Trusted context slug, not args.projectSlug: callers cannot select scope.
          try { return await getArtifactDetail(id, ctx.projectSlug); } catch { return null; }
        },
      });
    }
    return invalidMode('evidence');
  };
}

export function createMemoryHandler(ctx: McpHandlerContext): McpToolHandler {
  const dependencies = {
    nousRoot: ctx.nousRoot,
    defaultProjectSlug: ctx.projectSlug,
    artifactRegistry: ctx.artifactRegistry,
  };
  return (args) => {
    const slug = assertScopedProjectSlug(ctx, args);
    if (args.mode === 'recall') {
      return memoryRecall({
        query: typeof args.query === 'string' ? args.query : undefined,
        projectSlug: slug,
        sessionId: typeof args.sessionId === 'string' ? args.sessionId : undefined,
        kind: args.kind === 'turn' || args.kind === 'checkpoint' || args.kind === 'any' ? args.kind : undefined,
        limit: typeof args.limit === 'number' ? args.limit : undefined,
        includeForgotten: args.includeForgotten === true,
        includeSupersededDecisionAuthority: args.includeSupersededDecisionAuthority === true,
      }, dependencies);
    }
    if (args.mode === 'status') {
      return memoryStatus({
        projectSlug: slug,
        lastN: typeof args.lastN === 'number' ? args.lastN : undefined,
      }, dependencies);
    }
    if (args.mode === 'checkpoint') {
      const recordClass = args.recordClass === 'briefing' || args.recordClass === 'decision'
        || args.recordClass === 'continuity' || args.recordClass === 'unknown'
        ? args.recordClass
        : undefined;
      const metadata = args.metadata && typeof args.metadata === 'object' && !Array.isArray(args.metadata)
        ? args.metadata as Record<string, unknown>
        : undefined;
      return memoryCheckpoint({
        content: typeof args.content === 'string' ? args.content : '',
        projectSlug: slug,
        sessionId: typeof args.sessionId === 'string' ? args.sessionId : undefined,
        path: typeof args.path === 'string' ? args.path : undefined,
        evidencePath: typeof args.evidencePath === 'string' ? args.evidencePath : undefined,
        caseId: typeof args.caseId === 'string' ? args.caseId : undefined,
        artifactId: typeof args.artifactId === 'string' ? args.artifactId : undefined,
        recordClass,
        title: typeof args.title === 'string' ? args.title : undefined,
        metadata,
      }, {
        ...dependencies,
        lookupArtifact: async (id) => {
          // Trusted context slug, not args.projectSlug: callers cannot select scope.
          try { return await getArtifactDetail(id, ctx.projectSlug); } catch { return null; }
        },
      });
    }
    return invalidMode('memory');
  };
}
