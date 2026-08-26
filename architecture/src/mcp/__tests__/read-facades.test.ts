import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  AUTHORITY_TOOL,
  EVIDENCE_TOOL,
  GRAPH_TOOL,
  MEMORY_TOOL,
  READ_FACADE_ROUTES,
  REPO_TOOL,
  WORKSPACE_TOOL,
  createAuthorityHandler,
  createEvidenceHandler,
  createGraphHandler,
  createMemoryHandler,
  createRepoHandler,
  createWorkspaceHandler,
} from '../facades/read-facades.js';
import type { McpHandlerContext } from '../handler-context.js';
import { createToolRegistry } from '../tool-registry.js';

function fakeContext() {
  return {
    nousRoot: '.',
    monorepoRoot: '.',
    projectSlug: 'nous',
    artifactRegistry: {
      getCase: () => null,
    } as unknown as McpHandlerContext['artifactRegistry'],
  };
}

const CASES = [
  {
    name: 'workspace',
    schema: WORKSPACE_TOOL,
    create: createWorkspaceHandler,
    routes: READ_FACADE_ROUTES.workspace,
    samples: {
      summary: {},
      tasks: { taskMode: 'summary' },
    },
  },
  {
    name: 'authority',
    schema: AUTHORITY_TOOL,
    create: createAuthorityHandler,
    routes: READ_FACADE_ROUTES.authority,
    samples: {
      decision: { question: 'unknown authority' },
    },
  },
  {
    name: 'repo',
    schema: REPO_TOOL,
    create: createRepoHandler,
    routes: READ_FACADE_ROUTES.repo,
    samples: {
      status: {},
      recent_commits: { limit: 1 },
    },
  },
  {
    name: 'graph',
    schema: GRAPH_TOOL,
    create: createGraphHandler,
    routes: READ_FACADE_ROUTES.graph,
    samples: {
      status: {},
      query: { keyword: 'missing' },
    },
  },
  {
    name: 'evidence',
    schema: EVIDENCE_TOOL,
    create: createEvidenceHandler,
    routes: READ_FACADE_ROUTES.evidence,
    samples: {
      inspect: {},
    },
  },
  {
    name: 'memory',
    schema: MEMORY_TOOL,
    create: createMemoryHandler,
    routes: READ_FACADE_ROUTES.memory,
    samples: {
      status: {},
    },
  },
] as const;

test('read facade sample modes execute directly', async () => {
  const ctx = fakeContext();
  for (const entry of CASES) {
    const facade = entry.create(ctx);
    for (const [mode, args] of Object.entries(entry.samples)) {
      const result = await facade({ mode, ...args });
      assert.notEqual(result, undefined, `${entry.name}.${mode}`);
    }
  }
});

test('graph facade binds status and query to trusted context project', () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'graph-facade-project-binding-'));
  for (const [slug, nodeId] of [
    ['trusted-project', 'trusted-node'],
    ['other-project', 'other-project-secret'],
  ] as const) {
    const dir = join(nousRoot, 'projects', slug, 'runtime', 'graphify');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'graph.json'), JSON.stringify({
      nodes: [{ id: nodeId, label: nodeId, source_file: `src/${nodeId}.ts` }],
      links: [],
    }));
  }
  const ctx = {
    ...fakeContext(),
    nousRoot,
    projectSlug: 'trusted-project',
  } as McpHandlerContext;
  const graph = createGraphHandler(ctx);

  const status = graph({ mode: 'status', projectSlug: 'other-project' }) as {
    projectSlug: string;
    nodes: number | null;
  };
  assert.equal(status.projectSlug, 'trusted-project');
  assert.equal(status.nodes, 1);

  const query = graph({
    mode: 'query',
    projectSlug: 'other-project',
    keyword: 'other-project-secret',
  }) as {
    projectSlug: string;
    matched: number;
    nodes: unknown[];
  };
  assert.equal(query.projectSlug, 'trusted-project');
  assert.equal(query.matched, 0);
  assert.deepEqual(query.nodes, []);
});

test('authority decision lookup uses the mapped lifecycle project id', async () => {
  const projectIds: string[] = [];
  const ctx = {
    ...fakeContext(),
    resolveLifecycleProjectId: (slug: string) => slug === 'nous' ? 'lifecycle-project-nous' : null,
    recallDecisionAuthority: async (input: { projectId: string; decisionId: string }) => {
      projectIds.push(input.projectId);
      const authority = {
        decisionId: input.decisionId,
        eventId: 'event-1',
        supersedesDecisionId: null,
        state: 'active' as const,
        supersededByDecisionId: null,
        rationale: 'Current authority',
      };
      return {
        ok: true as const,
        requested: authority,
        isActive: true,
        activeAuthority: authority,
        predecessorChain: [],
        supersedingDecision: null,
      };
    },
  } as McpHandlerContext;

  const result = await createAuthorityHandler(ctx)({
    mode: 'decision',
    question: 'show DEC-001',
  }) as Record<string, unknown>;
  assert.deepEqual(projectIds, ['lifecycle-project-nous']);
  assert.equal((result.match as Record<string, unknown>).id, 'DEC-001');
});

test('authority decision lookup fails closed without lifecycle project mapping', async () => {
  let recalls = 0;
  const ctx = {
    ...fakeContext(),
    resolveLifecycleProjectId: () => null,
    recallDecisionAuthority: async () => {
      recalls += 1;
      throw new Error('must not query');
    },
  } as McpHandlerContext;

  assert.deepEqual(
    await createAuthorityHandler(ctx)({ mode: 'decision', question: 'show DEC-001' }),
    { match: null, error: 'unmapped_lifecycle_project', currentAuthorityVerified: false },
  );
  assert.equal(recalls, 0);
});

test('read facade route maps preserve safety-sensitive membership', () => {
  assert.deepEqual(Object.keys(READ_FACADE_ROUTES.repo), [
    'status', 'diff_stat', 'diff_files', 'diff_hunks',
    'show_commit', 'recent_commits', 'read_file', 'search',
  ]);
  assert.deepEqual(Object.keys(READ_FACADE_ROUTES.memory), [
    'recall', 'status', 'checkpoint',
  ]);
  assert.equal('forget' in READ_FACADE_ROUTES.memory, false);
  assert.equal('retain' in READ_FACADE_ROUTES.memory, false);
  assert.deepEqual(Object.keys(READ_FACADE_ROUTES.evidence), [
    'inspect', 'promote',
  ]);
  assert.deepEqual(Object.keys(READ_FACADE_ROUTES.workspace), [
    'summary', 'tasks', 'ensure',
  ]);
});

test('workspace schema advertises read modes only; ensure routing stays hidden', () => {
  const advertised = (WORKSPACE_TOOL.inputSchema.properties.mode as {
    enum: string[];
  }).enum;
  assert.deepEqual(advertised, ['summary', 'tasks']);
  assert.equal('ensure' in READ_FACADE_ROUTES.workspace, true);
  // Bootstrap stays authorized at policy level, not schema level.
  assert.equal(
    READ_FACADE_ROUTES.workspace.ensure,
    'project_ensure',
  );
});

test('MEMORY_TOOL advertises bounded historical recall', () => {
  const props = MEMORY_TOOL.inputSchema.properties as Record<string, unknown>;
  const flag = props.includeSupersededDecisionAuthority as {
    type: string;
    description: string;
  };
  assert.equal(flag.type, 'boolean');
  assert.match(flag.description, /superseded decision hits/);
  assert.match(flag.description, /Unknown decision IDs stay excluded/);
});

test('read facades reject unknown modes', () => {
  const ctx = fakeContext();
  const handlers = Object.fromEntries(
    CASES.map((entry) => [entry.name, entry.create(ctx)]),
  );
  const registry = createToolRegistry(
    CASES.map((entry) => entry.schema),
    handlers,
  );
  assert.deepEqual(Object.keys(registry), CASES.map((entry) => entry.name));
  for (const entry of CASES) {
    assert.throws(
      () => entry.create(ctx)({ mode: 'unknown' }),
      /mode must be one of/,
    );
  }
});
