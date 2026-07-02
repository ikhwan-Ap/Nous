import pg from 'pg';
import { TOPIC_CONFLICTS } from '../core/constants.js';

const { Client } = pg;

export type MetadataSourceResult = {
  source: string;
  topic: string;
  selectedPaths?: string[];
  bootAllowlist?: string[];
  conflictIds: string[];
  blocked: string[];
};

export type FlowBriefConfig = Record<string, { label: string }>;

export type SourceDeps = {
  databaseUrl: string;
  projectSlug: string;
  readMemory: (relativePath: string) => string;
  flowBriefs: FlowBriefConfig;
};

export const topicSources: Record<string, { authority: string[]; conflicts: string[]; next: string }> = {
  rbac: {
    authority: ['TENANT_CONCEPT.md', 'final_agent/project/state/PERMISSION_MATRIX.md', 'final_decision/STRICT_MODULE_CONTEXT_PERMISSION_UI_BOUNDARY.md'],
    conflicts: ['C-014 serviceOrder permission OPEN'],
    next: 'Audit permission matrix read-only sebelum ubah role/permission.',
  },
  multi_tenant: {
    authority: ['TENANT_CONCEPT.md', 'PONDASI_UTAMA.md', 'hermes-mapping/mapping/AUTHORITY_ORDER.md'],
    conflicts: ['C-012 session scope DOC_STALE'],
    next: 'Gunakan tenant/branch isolation locked; perubahan butuh PM.',
  },
  stock: {
    authority: ['STOCK_SOURCE_OF_TRUTH_REVIEW.md', 'docs/INVENTORY.md', 'hermes-mapping/mapping/CONFLICT_MATRIX.md'],
    conflicts: ['C-013 inventory source INTENTIONAL/OPEN'],
    next: 'Buat divergence report read-only sebelum cutover.',
  },
  payment: {
    authority: ['final_decision/FINANCIAL_FLOW_CONTRACT.md', 'hermes-mapping/mapping/DECISION_LOG_ADR.md', 'hermes-mapping/mapping/BUG_STATUS_UPDATE.md'],
    conflicts: ['C-001..C-008 DOC_STALE', 'C-009 auth TTL RESOLVED'],
    next: 'Plan/audit saja; implementation payment/tax/gateway tetap PM-gated.',
  },
  pos: {
    authority: ['Final.MD', 'PONDASI_UTAMA.md', 'projects/my-monorepo/business_flow_briefs/pos-cashier-session.md'],
    conflicts: ['Stock display depends on C-013'],
    next: 'Audit session/payment/stock behavior read-only sebelum change.',
  },
  restaurant: {
    authority: ['PONDASI_UTAMA.md', 'Final.MD', 'projects/my-monorepo/business_flow_briefs/restaurant-flow.md'],
    conflicts: ['Recipe/component stock deduction must be verified task-specific'],
    next: 'Keep KDS/order/payment changes planning-only unless PM approves.',
  },
  laundry: {
    authority: ['PONDASI_UTAMA.md', 'hermes-mapping/mapping/CONFLICT_MATRIX.md', 'hermes-mapping/mapping/BUG_STATUS_UPDATE.md'],
    conflicts: ['C-010 laundry flow DOC_STALE'],
    next: 'Update stale docs; do not change code automatically.',
  },
  sidebar: {
    authority: ['agent/architect/output/BASELINE_LOCKED_SIDEBAR.md', 'final_decision/PLATFORM_MODULE_BOUNDARY_CONTRACT.md', 'final_decision/STRICT_MODULE_CONTEXT_PERMISSION_UI_BOUNDARY.md'],
    conflicts: ['Permission/data-scope mismatch requires audit'],
    next: 'Treat sidebar as UX only; backend guard remains authority.',
  },
  owner_package: {
    authority: ['final_decision/OWNER_COMMERCIAL_PACKAGE_CONTRACT.md', 'final_decision/TENANT_PLAN_VERTICAL_BOUNDARY_CONTRACT.md', 'hermes-mapping/mapping/AUTHORITY_ORDER.md'],
    conflicts: ['Cross-tenant entitlement is blocked by default'],
    next: 'Keep entitlement tenant-scoped unless PM approves package flow.',
  },
  notification: {
    authority: ['final_decision/notification_architecture_review/PM_DECISION_LOCK.md', 'final_decision/notification_architecture_review/NOTIFICATION_MATRIX_SPREAD.md', 'hermes-mapping/mapping/RETRIEVAL_ALLOWLIST.md'],
    conflicts: ['Telegram assistant is PM cockpit, not production runtime'],
    next: 'Use read-only matrix/audit; runtime send behavior is PM-gated.',
  },
};

export function sourceTopicList(flowBriefs: FlowBriefConfig): string {
  return [
    'Source topics tersedia',
    '',
    ...Object.entries(flowBriefs).map(([key, config]) => `- ${key}: ${config.label}`),
    '',
    'Format:',
    '/source stock',
    '/source payment',
    '/hermes source rbac',
  ].join('\n');
}

export async function metadataDbQuery(flow: string, databaseUrl: string, projectSlug: string): Promise<MetadataSourceResult | null> {
  if (!databaseUrl) return null;
  const conflictIds = TOPIC_CONFLICTS;
  if (!conflictIds[flow]) return null;
  const client = new Client({ connectionString: databaseUrl });
  try {
    await client.connect();
    const boot = await client.query<{ path: string }>(
      `SELECT ra.path
       FROM retrieval_allowlist ra
       JOIN projects p ON p.id = ra.project_id
       WHERE p.slug = $1 AND ra.policy = 'allow_default'
       ORDER BY ra.path`,
      [projectSlug],
    );
    const conflicts = await client.query<{ conflict_id: string }>(
      `SELECT cr.conflict_id
       FROM conflict_refs cr
       JOIN projects p ON p.id = cr.project_id
       WHERE p.slug = $1 AND cr.conflict_id = ANY($2::text[])
       ORDER BY cr.conflict_id`,
      [projectSlug, conflictIds[flow]],
    );
    return {
      source: 'postgres',
      topic: flow,
      bootAllowlist: boot.rows.map((row) => row.path),
      conflictIds: conflicts.rows.map((row) => row.conflict_id),
      blocked: ['raw_content', 'archived_default', 'unverified_default', 'autonomous_action'],
    };
  } catch {
    return null;
  } finally {
    await client.end().catch(() => undefined);
  }
}

export function metadataFileQuery(flow: string, readMemory: (relativePath: string) => string, projectSlug: string): MetadataSourceResult | null {
  const raw = readMemory(`projects/${projectSlug}/metadata_scaffold_report.json`);
  if (raw.endsWith('not found')) return null;
  let report: { retrievalSimulations?: Array<{ topic: string; selectedPaths: string[]; conflictIds: string[]; blocked: string[] }> };
  try { report = JSON.parse(raw); } catch { return null; }
  const simulation = report.retrievalSimulations?.find((item) => item.topic === flow);
  if (!simulation) return null;
  return { source: 'metadata_scaffold_report.json', topic: flow, selectedPaths: simulation.selectedPaths, conflictIds: simulation.conflictIds, blocked: simulation.blocked };
}

export async function metadataSourceResult(flow: string, deps: SourceDeps): Promise<MetadataSourceResult | null> {
  if (!Object.keys(deps.flowBriefs).includes(flow)) return null;
  return await metadataDbQuery(flow, deps.databaseUrl, deps.projectSlug) || metadataFileQuery(flow, deps.readMemory, deps.projectSlug);
}

export async function metadataSource(flow: string, deps: SourceDeps): Promise<string | null> {
  const result = await metadataSourceResult(flow, deps);
  if (!result) return null;
  const paths = result.selectedPaths || result.bootAllowlist || [];
  const label = deps.flowBriefs[flow]?.label || flow;
  const next = topicSources[flow]?.next || 'Read-only review only.';
  return [
    `Source ${label}`,
    '',
    'Metadata graph:',
    `- boot allowlist: 7`,
    `- raw content: blocked`,
    `- source: ${result.source}`,
    '',
    result.selectedPaths ? 'Selected paths:' : 'Boot allowlist:',
    ...paths.map((item) => `- ${item}`),
    '',
    'Conflict IDs:',
    ...(result.conflictIds.length ? result.conflictIds.map((item) => `- ${item}`) : ['- none']),
    '',
    'Blocked:',
    ...result.blocked.map((item) => `- ${item}`),
    '',
    `Next safe action: ${next}`,
  ].join('\n').slice(0, 3900);
}

export async function validateSourceGraph(deps: SourceDeps): Promise<string> {
  if (deps.databaseUrl) {
    const client = new Client({ connectionString: deps.databaseUrl });
    try {
      await client.connect();
      const boot = await client.query<{ count: string }>(`SELECT count(*) FROM retrieval_allowlist ra JOIN projects p ON p.id = ra.project_id WHERE p.slug = $1 AND ra.policy = 'allow_default'`, [deps.projectSlug]);
      const raw = await client.query<{ count: string }>(`SELECT count(*) FROM document_metadata dm JOIN projects p ON p.id = dm.project_id WHERE p.slug = $1 AND dm.raw_content_ingested = true`, [deps.projectSlug]);
      const nullTargets = await client.query<{ count: string }>(`SELECT count(*) FROM authority_edges ae JOIN projects p ON p.id = ae.project_id WHERE p.slug = $1 AND ae.target_path IS NULL`, [deps.projectSlug]);
      const conflicts = await client.query<{ conflict_id: string }>(`SELECT conflict_id FROM conflict_refs cr JOIN projects p ON p.id = cr.project_id WHERE p.slug = $1 AND conflict_id IN ('C-013','C-001','C-002','C-009','C-014','C-010','C-007','C-012') ORDER BY conflict_id`, [deps.projectSlug]);
      const bootCount = Number(boot.rows[0]?.count || 0);
      const rawCount = Number(raw.rows[0]?.count || 0);
      const nullTargetCount = Number(nullTargets.rows[0]?.count || 0);
      const pass = bootCount === 7 && rawCount === 0 && nullTargetCount === 0;
      return [
        'Validate source graph',
        '',
        `Source: postgres`,
        `Verdict: ${pass ? 'PASS' : 'FAIL'}`,
        '',
        `boot allowlist: ${bootCount}/7`,
        `raw content ingested: ${rawCount}/0`,
        `null target edges: ${nullTargetCount}/0`,
        `tracked conflicts: ${conflicts.rows.map((row) => row.conflict_id).join(', ') || 'none'}`,
      ].join('\n');
    } catch {
    } finally {
      await client.end().catch(() => undefined);
    }
  }
  const raw = deps.readMemory(`projects/${deps.projectSlug}/metadata_scaffold_report.json`);
  if (raw.endsWith('not found')) return 'Validate source graph\n\nVerdict: FAIL\nReason: metadata scaffold report not found';
  let report: { validation?: { status: string; errors: string[] }; counts?: { retrievalAllowlist: number }; rawContentIngested?: boolean; retrievalSimulations?: Array<{ topic: string; conflictIds: string[] }> };
  try { report = JSON.parse(raw); } catch { return 'Validate source graph\n\nVerdict: FAIL\nReason: malformed JSON'; }
  const bootCount = report.counts?.retrievalAllowlist || 0;
  const rawBlocked = report.rawContentIngested === false;
  const pass = report.validation?.status === 'PASS' && bootCount === 7 && rawBlocked;
  return [
    'Validate source graph',
    '',
    'Source: metadata_scaffold_report.json',
    `Verdict: ${pass ? 'PASS' : 'FAIL'}`,
    '',
    `boot allowlist: ${bootCount}/7`,
    `raw content ingested: ${rawBlocked ? '0/0' : 'unknown'}`,
    `validation errors: ${report.validation?.errors?.join(', ') || 'none'}`,
    `simulated topics: ${report.retrievalSimulations?.map((item) => item.topic).join(', ') || 'none'}`,
  ].join('\n');
}
