/**
 * Live E2E smoke for memory hybrid + auto-hook on this machine.
 * Usage: npx tsx scripts/memory-e2e-smoke.ts
 * Requires: HERMES_DATABASE_URL (via .env), tables memory_records/memory_outbox.
 */
import 'dotenv/config';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getPool } from '../architecture/src/lib/persistence/executor-persistence-internal.js';
import {
  memoryRetain,
  memoryCheckpoint,
  memoryRecall,
  memoryStatus,
  type MemoryHybridDeps,
} from '../architecture/src/lib/persistence/memory-hybrid.js';
import {
  handleMemoryPostTool,
  MEMORY_AUTO_HOOK_ENV,
} from '../architecture/src/lib/commands/memory-hook.js';

type Step = { name: string; pass: boolean; detail: string };

const hermesRoot = resolve(process.env.HERMES_ROOT || process.cwd());
const projectSlug = 'hermes';
const sessionId = `e2e_smoke_${Date.now()}`;
const evidenceRel =
  'projects/hermes/runtime/evidence/smoke/fixtures/L_MEMORY_E2E_FAKE.json';
const evidenceAbs = join(hermesRoot, evidenceRel.replace(/\//g, '\\'));

const steps: Step[] = [];
function record(name: string, pass: boolean, detail: string) {
  steps.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}: ${detail}`);
}

async function main() {
  if (!process.env.HERMES_DATABASE_URL) {
    record('env', false, 'HERMES_DATABASE_URL missing');
    process.exitCode = 1;
    return;
  }
  record('env', true, 'HERMES_DATABASE_URL set');

  const pool = await getPool();
  if (!pool) {
    record('pool', false, 'getPool() returned null');
    process.exitCode = 1;
    return;
  }
  record('pool', true, 'connected');

  const client = await (pool as { connect: () => Promise<any> }).connect();
  try {
    const tables = await client.query(
      `SELECT tablename FROM pg_tables
       WHERE schemaname='public' AND tablename LIKE 'memory_%'
       ORDER BY 1`,
    );
    const names = tables.rows.map((r: { tablename: string }) => r.tablename);
    const ok =
      names.includes('memory_records') && names.includes('memory_outbox');
    record('tables', ok, names.join(', ') || '(none)');
    if (!ok) {
      process.exitCode = 1;
      return;
    }
  } finally {
    client.release();
  }

  mkdirSync(join(hermesRoot, 'projects/hermes/runtime/evidence/smoke/fixtures'), {
    recursive: true,
  });
  const fixture = {
    ok: true,
    kind: 'fake_evidence',
    purpose: 'L_MEMORY_E2E_SMOKE checkpoint pointer',
    createdAt: new Date().toISOString(),
    mayTreatAsPassProof: false,
  };
  writeFileSync(evidenceAbs, JSON.stringify(fixture, null, 2), 'utf8');
  record('fixture', existsSync(evidenceAbs), evidenceRel);

  const deps: MemoryHybridDeps = {
    hermesRoot,
    defaultProjectSlug: projectSlug,
  };

  const retain = await memoryRetain(
    {
      content:
        'E2E smoke briefing: status handoff â€” memory hybrid live retain for L_MEMORY_E2E_SMOKE. Continuity only.',
      projectSlug,
      sessionId,
      recordClass: 'briefing',
      title: 'L_MEMORY_E2E_SMOKE briefing',
      metadata: { smoke: true, source: 'memory-e2e-smoke' },
    },
    deps,
  );
  record(
    'retain',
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
        'L_MEMORY_E2E_SMOKE checkpoint with resolving evidence pointer. Continuity only â€” not live PASS.',
      projectSlug,
      sessionId,
      path: evidenceRel.replace(/\\/g, '/'),
      recordClass: 'continuity',
      title: 'L_MEMORY_E2E_SMOKE checkpoint',
      metadata: { smoke: true, source: 'memory-e2e-smoke' },
    },
    deps,
  );
  record(
    'checkpoint',
    checkpoint.ok === true &&
      (checkpoint as any).record?.kind === 'checkpoint' &&
      (checkpoint as any).record?.evidenceRef?.path &&
      (checkpoint as any).mayTreatAsPassProof === false,
    checkpoint.ok
      ? `id=${(checkpoint as any).record.id} freshness=${(checkpoint as any).evidenceInspect?.freshness}`
      : `${(checkpoint as any).error || 'fail'} reason=${(checkpoint as any).reason || ''}`,
  );

  const recall = await memoryRecall(
    {
      query: 'L_MEMORY_E2E_SMOKE',
      projectSlug,
      sessionId,
      limit: 10,
    },
    deps,
  );
  const hitCount = recall.ok ? (recall as any).hitCount : 0;
  const kinds = recall.ok ? new Set((recall as any).hits.map((h: any) => h.kind)) : new Set();
  record(
    'recall',
    recall.ok === true &&
      hitCount >= 2 &&
      kinds.has('turn') &&
      kinds.has('checkpoint') &&
      (recall as any).mayTreatAsPassProof === false,
    recall.ok
      ? `hitCount=${hitCount} kinds=${[...kinds].join(',')} classes=${(recall as any).hits.map((h: any) => h.recordClass).join(',')}`
      : (recall as any).error || 'fail',
  );

  const status = await memoryStatus({ projectSlug, lastN: 5 }, deps);
  const briefings = status.ok ? (status as any).lastBriefings || [] : [];
  const decisions = status.ok ? (status as any).lastDecisions || [] : [];
  const hasSmokeBriefing = briefings.some(
    (h: any) =>
      String(h.summary || '').includes('L_MEMORY_E2E_SMOKE') ||
      String(h.title || '').includes('L_MEMORY_E2E_SMOKE'),
  );
  record(
    'status',
    status.ok === true &&
      Array.isArray(briefings) &&
      Array.isArray(decisions) &&
      hasSmokeBriefing &&
      (status as any).mayTreatAsPassProof === false,
    status.ok
      ? `turns=${(status as any).counts.turns} checkpoints=${(status as any).counts.checkpoints} lastBriefings=${briefings.length} lastDecisions=${decisions.length} smokeBriefing=${hasSmokeBriefing}`
      : (status as any).error || 'fail',
  );

  // Soft-fail: no DB URL should not throw
  const prevUrl = process.env.HERMES_DATABASE_URL;
  // Force soft-fail by injecting deps.getPool that returns null
  const soft = await memoryRetain(
    { content: 'soft-fail probe', projectSlug },
    { ...deps, getPool: async () => null },
  );
  record(
    'soft_fail',
    soft.ok === false && (soft as any).db?.status === 'skipped',
    soft.ok ? 'unexpected ok' : `db.status=${(soft as any).db?.status}`,
  );
  process.env.HERMES_DATABASE_URL = prevUrl;

  // Auto-hook: promote_to_evidence success with real pointer
  const hookLogs: string[] = [];
  const hook = await handleMemoryPostTool(
    {
      toolName: 'promote_to_evidence',
      result: {
        promoted: true,
        ok: true,
        caseId: 'R_E2E_MEMORY',
        evidencePath: evidenceRel.replace(/\\/g, '/'),
      },
      hermesRoot,
      projectSlug,
      sessionId: `${sessionId}_hook`,
    },
    {
      hermesRoot,
      defaultProjectSlug: projectSlug,
      env: { [MEMORY_AUTO_HOOK_ENV]: 'true' },
      log: (m) => hookLogs.push(m),
    },
  );
  const hookOk =
    hook.ran === true &&
    hook.outcome === 'checkpoint_ok' &&
    hook.plan.action === 'checkpoint';
  record(
    'hook_promote',
    hookOk,
    `ran=${hook.ran} outcome=${hook.outcome} plan=${hook.plan.action} logs=${hookLogs.slice(-2).join(' | ')}`,
  );

  // Hook disabled stays fail-closed
  const hookOff = await handleMemoryPostTool(
    {
      toolName: 'promote_to_evidence',
      result: { promoted: true, caseId: 'R_OFF', evidencePath: evidenceRel.replace(/\\/g, '/') },
      hermesRoot,
      projectSlug,
    },
    {
      hermesRoot,
      defaultProjectSlug: projectSlug,
      env: {},
      log: () => undefined,
    },
  );
  record(
    'hook_fail_closed',
    hookOff.ran === false &&
      hookOff.plan.action === 'skip' &&
      (hookOff.plan as any).reason === 'env_disabled',
    `ran=${hookOff.ran} reason=${(hookOff.plan as any).reason}`,
  );

  const failed = steps.filter((s) => !s.pass);
  console.log('');
  console.log(JSON.stringify({ sessionId, evidenceRel, failed: failed.map((f) => f.name), steps }, null, 2));
  if (failed.length) process.exitCode = 1;

  // Release pg pool so the process can exit (smoke is a one-shot CLI).
  try {
    const p = await getPool();
    if (p && typeof (p as { end?: () => Promise<void> }).end === 'function') {
      await (p as { end: () => Promise<void> }).end();
    }
  } catch {
    /* ignore */
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
