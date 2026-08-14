/**
 * FINAL real-case smoke: folders + graphify + memory directed + hook + skill.
 * Usage: npx tsx scripts/realcase-smoke-graphify-memory-hook.ts
 * Writes evidence under:
 *   projects/hermes/runtime/evidence/smoke/N_REALCASE_SMOKE_GRAPHIFY_MEMORY_HOOK/
 */
import 'dotenv/config';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { ensureProject } from '../architecture/src/lib/persistence/project-ensure.js';
import {
  mcpGraphifyQuery,
  mcpGraphifyStatus,
} from '../architecture/src/lib/integrations/graphify.js';
import {
  memoryCheckpoint,
  memoryRecall,
  memoryRetain,
  memoryStatus,
  type MemoryHybridDeps,
} from '../architecture/src/lib/persistence/memory-hybrid.js';
import {
  handleMemoryPostTool,
  MEMORY_AUTO_HOOK_ENV,
} from '../architecture/src/lib/commands/memory-hook.js';

type Section = 'A' | 'B' | 'C' | 'D' | 'E';
type Step = { section: Section; name: string; pass: boolean; detail: string };

const hermesRoot = resolve(process.env.HERMES_ROOT || process.cwd());
const projectSlug = 'hermes';
const sessionId = `realcase_smoke_${Date.now()}`;
const evidenceDir = join(
  hermesRoot,
  'projects/hermes/runtime/evidence/smoke/N_REALCASE_SMOKE_GRAPHIFY_MEMORY_HOOK',
);
const graphifyDir = join(hermesRoot, 'projects/hermes/runtime/graphify');
const graphPath = join(graphifyDir, 'graph.json');
const skillPath = join(hermesRoot, 'skills/governance/hermes-memory/SKILL.md');
const workspaceSkillPath = join(hermesRoot, 'skills/governance/hermes-workspace/SKILL.md');

const steps: Step[] = [];
const artifacts: Record<string, unknown> = {};

function record(section: Section, name: string, pass: boolean, detail: string) {
  steps.push({ section, name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${section}] ${name}: ${detail}`);
}

function listTree(dir: string, maxDepth = 3, prefix = ''): string[] {
  if (!existsSync(dir)) return [`${prefix}(missing) ${dir}`];
  const lines: string[] = [];
  const walk = (d: string, depth: number, pfx: string) => {
    let entries: string[] = [];
    try {
      entries = readdirSync(d).sort();
    } catch {
      lines.push(`${pfx}(unreadable)`);
      return;
    }
    for (const name of entries) {
      const abs = join(d, name);
      let isDir = false;
      let size = 0;
      try {
        const st = statSync(abs);
        isDir = st.isDirectory();
        size = st.size;
      } catch {
        lines.push(`${pfx}${name} (? )`);
        continue;
      }
      if (isDir) {
        lines.push(`${pfx}${name}/`);
        if (depth < maxDepth) walk(abs, depth + 1, `${pfx}  `);
      } else {
        lines.push(`${pfx}${name} (${size} B)`);
      }
    }
  };
  walk(dir, 0, prefix);
  return lines;
}

function writeMinimalFixtureGraph(): { mode: 'fixture'; nodes: number; edges: number } {
  mkdirSync(graphifyDir, { recursive: true });
  const fixture = {
    _smokeNote:
      'FIXTURE for N_REALCASE_SMOKE â€” not a full Dashboard Graphify build. hermes slug refuses runGraphifyBuild(import Hermes internal). Minimal valid graph.json for mcpGraphifyQuery.',
    nodes: [
      {
        id: 'architecture/src/mcp',
        label: 'mcp',
        path: 'architecture/src/mcp',
        kind: 'folder',
      },
      {
        id: 'architecture/src/mcp/tool-handlers.ts',
        label: 'tool-handlers.ts',
        path: 'architecture/src/mcp/tool-handlers.ts',
        kind: 'module',
      },
      {
        id: 'architecture/src/mcp/tool-schemas.ts',
        label: 'tool-schemas.ts',
        path: 'architecture/src/mcp/tool-schemas.ts',
        kind: 'module',
      },
      {
        id: 'architecture/src/mcp-server.ts',
        label: 'mcp-server.ts',
        path: 'architecture/src/mcp-server.ts',
        kind: 'module',
      },
      {
        id: 'architecture/src/lib/integrations/graphify.ts',
        label: 'graphify.ts',
        path: 'architecture/src/lib/integrations/graphify.ts',
        kind: 'module',
      },
    ],
    links: [
      {
        source: 'architecture/src/mcp/tool-handlers.ts',
        target: 'architecture/src/mcp/tool-schemas.ts',
        label: 'imports',
      },
      {
        source: 'architecture/src/mcp-server.ts',
        target: 'architecture/src/mcp/tool-handlers.ts',
        label: 'imports',
      },
    ],
  };
  writeFileSync(graphPath, JSON.stringify(fixture, null, 2), 'utf8');
  writeFileSync(
    join(graphifyDir, 'SMOKE_FIXTURE_README.md'),
    [
      '# Graphify smoke fixture',
      '',
      'Created by `scripts/realcase-smoke-graphify-memory-hook.ts`.',
      '',
      '- Reason: `runGraphifyBuild` refuses Hermes-internal import paths.',
      '- Purpose: prove `mcpGraphifyStatus` / `mcpGraphifyQuery` return nodes + `mayTreatAsPassProof=false`.',
      '- Replace with Dashboard Build Graphify when a hermes-self scan path is approved.',
      '',
    ].join('\n'),
    'utf8',
  );
  return { mode: 'fixture', nodes: fixture.nodes.length, edges: fixture.links.length };
}

async function sectionA() {
  const ensured = await ensureProject(
    { slug: projectSlug, displayName: 'Hermes', manualOverride: 'hermes' },
    { hermesRoot },
  );
  artifacts.project_ensure = ensured;
  writeFileSync(join(evidenceDir, 'A_project_ensure.json'), JSON.stringify(ensured, null, 2), 'utf8');

  const required = [
    'nous-workspace',
    'runtime/evidence',
    'runtime/graphify',
    'test',
  ];
  const missing = required.filter((rel) => !existsSync(join(hermesRoot, 'projects', projectSlug, ...rel.split('/'))));
  record(
    'A',
    'project_ensure_ok',
    ensured.ok === true && ensured.contract === 'project_ensure/v1',
    `ok=${ensured.ok} created=${ensured.created} db=${ensured.db.status}`,
  );
  record(
    'A',
    'folder_tree',
    missing.length === 0,
    missing.length === 0
      ? `paths=${JSON.stringify(ensured.paths)}`
      : `missing=${missing.join(',')}`,
  );
}

async function sectionB() {
  let graphMode: 'existing' | 'fixture' = 'existing';
  if (!existsSync(graphPath)) {
    const fx = writeMinimalFixtureGraph();
    graphMode = 'fixture';
    artifacts.graphify_build = fx;
  } else {
    artifacts.graphify_build = { mode: 'existing', path: graphPath };
  }

  const status = mcpGraphifyStatus(hermesRoot, projectSlug);
  artifacts.graphify_status = status;
  writeFileSync(join(evidenceDir, 'B_graphify_status.json'), JSON.stringify(status, null, 2), 'utf8');

  record(
    'B',
    'graphify_status',
    status.ok === true &&
      status.exists === true &&
      status.mayTreatAsPassProof === false &&
      (status.freshness === 'fresh' || status.freshness === 'stale_risk') &&
      typeof status.nodes === 'number' &&
      status.nodes > 0,
    `mode=${graphMode} exists=${status.exists} freshness=${status.freshness} nodes=${status.nodes} mayTreatAsPassProof=${status.mayTreatAsPassProof}`,
  );

  const query = mcpGraphifyQuery(hermesRoot, {
    projectSlug,
    folder: 'architecture/src/mcp',
    limit: 20,
  });
  artifacts.graphify_query = query;
  writeFileSync(join(evidenceDir, 'B_graphify_query.json'), JSON.stringify(query, null, 2), 'utf8');

  record(
    'B',
    'graphify_query_folder',
    query.ok === true &&
      query.exists === true &&
      query.mayTreatAsPassProof === false &&
      query.matched >= 1 &&
      query.nodes.length >= 1 &&
      (query.freshness === 'fresh' || query.freshness === 'stale_risk'),
    `matched=${query.matched} nodes=${query.nodes.length} edges=${query.edges.length} freshness=${query.freshness} mayTreatAsPassProof=${query.mayTreatAsPassProof}`,
  );

  const treeLines = listTree(graphifyDir, 2);
  artifacts.graphify_tree = treeLines;
  writeFileSync(join(evidenceDir, 'B_graphify_tree.txt'), treeLines.join('\n') + '\n', 'utf8');
  record('B', 'graphify_dir_listed', treeLines.length > 0 && existsSync(graphPath), `entries=${treeLines.length}`);
}

async function sectionC() {
  if (!process.env.HERMES_DATABASE_URL) {
    record('C', 'db_env', false, 'HERMES_DATABASE_URL missing');
    return;
  }
  record('C', 'db_env', true, 'HERMES_DATABASE_URL set');

  const deps: MemoryHybridDeps = { hermesRoot, defaultProjectSlug: projectSlug };

  // Pointer: prefer real evidence path under triad; else graphify fixture path
  const triadFixtureRel =
    'projects/hermes/runtime/evidence/smoke/fixtures/L_MEMORY_E2E_FAKE.json';
  const triadAbs = join(hermesRoot, ...triadFixtureRel.split('/'));
  mkdirSync(join(hermesRoot, 'projects/hermes/runtime/evidence/smoke/fixtures'), {
    recursive: true,
  });
  if (!existsSync(triadAbs)) {
    writeFileSync(
      triadAbs,
      JSON.stringify(
        {
          ok: true,
          kind: 'fake_evidence',
          purpose: 'N_REALCASE_SMOKE checkpoint pointer',
          createdAt: new Date().toISOString(),
          mayTreatAsPassProof: false,
        },
        null,
        2,
      ),
      'utf8',
    );
  }
  const pointerPath = existsSync(graphPath)
    ? 'projects/hermes/runtime/graphify/graph.json'
    : triadFixtureRel.replace(/\\/g, '/');

  const retain = await memoryRetain(
    {
      content:
        'N_REALCASE_SMOKE briefing: status handoff â€” folders+graphify+memory directed. Continuity only.',
      projectSlug,
      sessionId,
      recordClass: 'briefing',
      title: 'N_REALCASE_SMOKE briefing',
      metadata: { smoke: true, source: 'realcase-smoke', pack: 'N_REALCASE_SMOKE' },
    },
    deps,
  );
  artifacts.memory_retain = retain;
  writeFileSync(join(evidenceDir, 'C_memory_retain.json'), JSON.stringify(retain, null, 2), 'utf8');
  record(
    'C',
    'memory_retain_briefing',
    retain.ok === true &&
      (retain as any).classification?.recordClass === 'briefing' &&
      (retain as any).mayTreatAsPassProof === false,
    retain.ok
      ? `id=${(retain as any).record.id} class=${(retain as any).classification.recordClass}`
      : (retain as any).error || 'fail',
  );

  const checkpoint = await memoryCheckpoint(
    {
      content:
        'N_REALCASE_SMOKE checkpoint pointing at graphify/evidence path. Continuity only â€” not live PASS.',
      projectSlug,
      sessionId,
      path: pointerPath,
      recordClass: 'continuity',
      title: 'N_REALCASE_SMOKE checkpoint',
      metadata: { smoke: true, source: 'realcase-smoke', pack: 'N_REALCASE_SMOKE' },
    },
    deps,
  );
  artifacts.memory_checkpoint = checkpoint;
  writeFileSync(join(evidenceDir, 'C_memory_checkpoint.json'), JSON.stringify(checkpoint, null, 2), 'utf8');
  record(
    'C',
    'memory_checkpoint',
    checkpoint.ok === true &&
      (checkpoint as any).record?.kind === 'checkpoint' &&
      (checkpoint as any).mayTreatAsPassProof === false,
    checkpoint.ok
      ? `id=${(checkpoint as any).record.id} path=${(checkpoint as any).record?.evidenceRef?.path} freshness=${(checkpoint as any).evidenceInspect?.freshness}`
      : `${(checkpoint as any).error || 'fail'} reason=${(checkpoint as any).reason || ''}`,
  );

  const recall = await memoryRecall(
    { query: 'N_REALCASE_SMOKE', projectSlug, sessionId, limit: 10 },
    deps,
  );
  artifacts.memory_recall = recall;
  writeFileSync(join(evidenceDir, 'C_memory_recall.json'), JSON.stringify(recall, null, 2), 'utf8');
  const hitCount = recall.ok ? (recall as any).hitCount : 0;
  const classes = recall.ok
    ? ((recall as any).hits || []).map((h: any) => h.recordClass).join(',')
    : '';
  record(
    'C',
    'memory_recall',
    recall.ok === true && hitCount >= 1 && (recall as any).mayTreatAsPassProof === false,
    recall.ok ? `hitCount=${hitCount} classes=${classes}` : (recall as any).error || 'fail',
  );

  const status = await memoryStatus({ projectSlug, lastN: 5 }, deps);
  artifacts.memory_status = status;
  writeFileSync(join(evidenceDir, 'C_memory_status.json'), JSON.stringify(status, null, 2), 'utf8');
  const briefings = status.ok ? (status as any).lastBriefings || [] : [];
  const decisions = status.ok ? (status as any).lastDecisions || [] : [];
  const hasSmokeBriefing = briefings.some(
    (h: any) =>
      String(h.summary || '').includes('N_REALCASE_SMOKE') ||
      String(h.title || '').includes('N_REALCASE_SMOKE'),
  );
  record(
    'C',
    'memory_status',
    status.ok === true &&
      Array.isArray(briefings) &&
      Array.isArray(decisions) &&
      hasSmokeBriefing &&
      (status as any).mayTreatAsPassProof === false,
    status.ok
      ? `turns=${(status as any).counts?.turns} checkpoints=${(status as any).counts?.checkpoints} lastBriefings=${briefings.length} lastDecisions=${decisions.length} smokeBriefing=${hasSmokeBriefing}`
      : (status as any).error || 'fail',
  );
}

async function sectionD() {
  process.env[MEMORY_AUTO_HOOK_ENV] = 'true';
  const deps = {
    hermesRoot,
    defaultProjectSlug: projectSlug,
    env: { ...process.env, [MEMORY_AUTO_HOOK_ENV]: 'true' },
  };
  const hookLogs: string[] = [];

  const promotePath =
    'projects/hermes/runtime/evidence/smoke/fixtures/L_MEMORY_E2E_FAKE.json';
  const promote = await handleMemoryPostTool(
    {
      toolName: 'promote_to_evidence',
      result: {
        promoted: true,
        ok: true,
        caseId: 'R_N_REALCASE_SMOKE',
        evidencePath: promotePath,
      },
      hermesRoot,
      projectSlug,
      sessionId: `${sessionId}_hook_promote`,
    },
    { ...deps, log: (m) => hookLogs.push(m) },
  );

  const job = await handleMemoryPostTool(
    {
      toolName: 'job_status',
      result: {
        ok: true,
        status: 'succeeded',
        terminal: true,
        jobId: 'job_n_realcase_smoke',
        lane: 'composer',
        evidencePath: promotePath,
        caseId: 'R_N_REALCASE_JOB',
      },
      hermesRoot,
      projectSlug,
      sessionId: `${sessionId}_hook_job`,
    },
    { ...deps, log: (m) => hookLogs.push(m) },
  );

  artifacts.memory_hook = { promote, job, hookLogs };
  writeFileSync(
    join(evidenceDir, 'D_memory_hook.json'),
    JSON.stringify({ promote, job, hookLogs }, null, 2),
    'utf8',
  );

  const promoteOk =
    promote.ran === true &&
    (promote.outcome === 'checkpoint_ok' || promote.outcome === 'retain_fallback_ok' || promote.outcome === 'retain_ok');
  const jobOk =
    job.ran === true &&
    (job.outcome === 'checkpoint_ok' || job.outcome === 'retain_fallback_ok' || job.outcome === 'retain_ok');

  record(
    'D',
    'hook_promote_to_evidence',
    promoteOk,
    `ran=${promote.ran} outcome=${promote.outcome} plan=${promote.plan.action}`,
  );
  record(
    'D',
    'hook_job_status_terminal',
    jobOk,
    `ran=${job.ran} outcome=${job.outcome} plan=${job.plan.action}`,
  );

  // Prove readable via recall for hook session markers
  const recall = await memoryRecall(
    { query: 'R_N_REALCASE', projectSlug, limit: 10 },
    { hermesRoot, defaultProjectSlug: projectSlug },
  );
  writeFileSync(join(evidenceDir, 'D_memory_hook_recall.json'), JSON.stringify(recall, null, 2), 'utf8');
  const hits = recall.ok ? (recall as any).hitCount : 0;
  record(
    'D',
    'hook_memory_readable',
    recall.ok === true && hits >= 1,
    recall.ok ? `hitCount=${hits}` : (recall as any).error || 'fail',
  );
}

function sectionE() {
  const exists = existsSync(skillPath);
  const workspaceExists = existsSync(workspaceSkillPath);
  let body = '';
  if (exists) body = readFileSync(skillPath, 'utf8');
  const requiredNames = [
    'memory_retain',
    'memory_checkpoint',
    'memory_recall',
    'memory_status',
    'evidence_inspect',
    'HERMES_MEMORY_AUTO_HOOK',
    'detect_signal',
  ];
  const missing = requiredNames.filter((n) => !body.includes(n));
  artifacts.skill = {
    path: skillPath,
    exists,
    missing,
    bytes: body.length,
    workspaceSkill: {
      path: workspaceSkillPath,
      exists: workspaceExists,
    },
  };
  writeFileSync(join(evidenceDir, 'E_skill.json'), JSON.stringify(artifacts.skill, null, 2), 'utf8');
  record(
    'E',
    'skill_exists_and_tools',
    exists && missing.length === 0 && workspaceExists,
    exists
      ? `path=${skillPath.replace(/\\/g, '/')} workspace=${workspaceExists} missingRefs=${missing.join(',') || 'none'}`
      : 'SKILL.md missing',
  );

  // Optional Cursor load note (Windows-friendly pointer file in evidence)
  const note = [
    '# Cursor skill load note',
    '',
    '| Skill | Path |',
    '|-------|------|',
    '| Layers (folders + tools) | `skills/governance/hermes-workspace/SKILL.md` |',
    '| Memory continuity | `skills/governance/hermes-memory/SKILL.md` |',
    '',
    'Evidence map: `projects/hermes/nous-workspace/INDEX_EVIDENCE.md`',
    'Folder one-pager: `docs/mcp/MCP_LAYER_FOLDERS.md`',
    '',
    'Load via Cursor Agent Skills / project skills, or `@` reference those paths.',
    'Enable auto-hook separately: `HERMES_MEMORY_AUTO_HOOK=true` + `npm run hermes:memory:hook-on` guidance.',
    '',
  ].join('\n');
  writeFileSync(join(evidenceDir, 'E_CURSOR_SKILL_NOTE.md'), note, 'utf8');
  record('E', 'cursor_skill_note', true, 'E_CURSOR_SKILL_NOTE.md written');
}

function writeReport() {
  const bySection = (s: Section) => steps.filter((x) => x.section === s);
  const sectionVerdict = (s: Section): 'PASS' | 'FAIL' =>
    bySection(s).every((x) => x.pass) ? 'PASS' : 'FAIL';
  const overall =
    (['A', 'B', 'C', 'D', 'E'] as Section[]).every((s) => sectionVerdict(s) === 'PASS')
      ? 'PASS'
      : 'FAIL';

  const hermesRuntimeTree = listTree(join(hermesRoot, 'projects/hermes/runtime'), 3);
  const graphifyTree = listTree(graphifyDir, 2);

  const md = [
    '# N_REALCASE_SMOKE â€” Graphify + Memory + Hook',
    '',
    `**Overall:** ${overall}`,
    '',
    `| Section | Verdict |`,
    `|---------|---------|`,
    `| A Folders (project_ensure) | ${sectionVerdict('A')} |`,
    `| B Graphify status/query | ${sectionVerdict('B')} |`,
    `| C Memory directed | ${sectionVerdict('C')} |`,
    `| D Hook post_tool | ${sectionVerdict('D')} |`,
    `| E Skill | ${sectionVerdict('E')} |`,
    '',
    `sessionId: \`${sessionId}\``,
    `hermesRoot: \`${hermesRoot}\``,
    `ranAt: ${new Date().toISOString()}`,
    '',
    '## Steps',
    '',
    ...steps.map(
      (s) =>
        `- [${s.pass ? 'x' : ' '}] **${s.section}/${s.name}** â€” ${s.detail}`,
    ),
    '',
    '## projects/hermes/runtime tree',
    '',
    '```',
    ...hermesRuntimeTree,
    '```',
    '',
    '## projects/hermes/runtime/graphify',
    '',
    '```',
    ...graphifyTree,
    '```',
    '',
    '## Notes',
    '',
    '- MCP server `hermes-governance` not attached in this agent session; smoke used tsx imports of landed helpers (`ensureProject`, `mcpGraphifyStatus`, `mcpGraphifyQuery`, `memory_*`, `handleMemoryPostTool`).',
    '- Graphify for hermes slug used fixture when missing (Dashboard/self-import blocked by design).',
    '- Memory rows are continuity only; `mayTreatAsPassProof=false` asserted where contracts expose it.',
    '',
  ].join('\n');

  writeFileSync(join(evidenceDir, 'SMOKE_REPORT.md'), md, 'utf8');
  writeFileSync(
    join(evidenceDir, 'SMOKE_STEPS.json'),
    JSON.stringify({ overall, sessionId, steps, artifactsKeys: Object.keys(artifacts) }, null, 2),
    'utf8',
  );
  console.log('');
  console.log(`OVERALL ${overall}`);
  console.log(`Evidence: ${evidenceDir}`);
  if (overall === 'FAIL') process.exitCode = 1;
}

async function main() {
  mkdirSync(evidenceDir, { recursive: true });
  await sectionA();
  await sectionB();
  await sectionC();
  await sectionD();
  sectionE();
  writeReport();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
