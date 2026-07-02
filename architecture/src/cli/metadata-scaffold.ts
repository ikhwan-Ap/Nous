import { existsSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { basename, join } from 'path';
import { createHash } from 'crypto';
import { TOPIC_CONFLICTS, TOPIC_PATTERNS } from '../lib/core/constants.js';
import { DEFAULTS } from '../lib/core/runtime-config.js';

type DocumentMetadata = {
  path: string;
  title: string;
  category: string;
  freshness: string;
  trustLevel: string;
  authorityTier: number;
  retrievalPolicy: string;
  sensitivity: string;
  status: string;
  sourceLayer: string;
  contentHash: string;
  summaryPointer: string | null;
  rawContentIngested: false;
  metadata: Record<string, unknown>;
};

type AuthorityEdge = {
  sourcePath: string;
  targetPath: string | null;
  authorityTier: number;
  relation: string;
  reason: string;
};

type ConflictRef = {
  conflictId: string;
  sourcePath: string;
  conflictType: string;
  status: string;
  authority: string;
  mitigation: string;
};

type RetrievalAllow = {
  path: string;
  policy: string;
  reason: string;
  topic: string;
};

type VerificationRef = {
  path: string;
  status: string;
  notes: string;
};

type RetrievalSimulation = {
  topic: string;
  filters: Record<string, unknown>;
  selectedPaths: string[];
  conflictIds: string[];
  blocked: string[];
};

const root = process.env.HERMES_WORKSPACE_ROOT || join(process.cwd(), '..');
const mappingRoot = join(root, 'hermes-mapping', 'mapping');
const outPath = join(process.cwd(), 'projects', DEFAULTS.PROJECT_SLUG, 'metadata_scaffold_report.json');

const authorityTiers: Record<string, number> = {
  AUTHORITY_ORDER: 1,
  DECISION_LOG_ADR: 1,
  ACTIVE: 4,
  VERIFICATION: 4,
  PHASE_0_VERIFICATION: 3,
  CONFLICT_MATRIX: 3,
  RETRIEVAL_ALLOWLIST: 3,
  RETRIEVAL_GOVERNANCE: 3,
  ACTION_ITEM_CLASSIFICATION: 4,
  ACTION_ITEMS: 5,
  SUMMARY: 4,
  INDEX: 6,
  RUNBOOK: 6,
  HERMES_CONTEXT: 4,
  ARCHIVED: 7,
  TIMELINE: 7,
  WHY: 7,
};

const bootContextPolicies: Record<string, string> = {
  AUTHORITY_ORDER: 'allow_default',
  CONFLICT_MATRIX: 'allow_default',
  HERMES_CONTEXT: 'allow_default',
  INDEX: 'allow_default',
  RETRIEVAL_ALLOWLIST: 'allow_default',
  RETRIEVAL_GOVERNANCE: 'allow_default',
  VERIFICATION: 'allow_default',
};

const taskSpecificPolicies: Record<string, string> = {
  PHASE_0_VERIFICATION: 'allow_default_summary_only',
  ACTION_ITEMS: 'allow_task_specific',
  ACTION_ITEM_CLASSIFICATION: 'allow_task_specific',
  BUG_STATUS_UPDATE: 'allow_task_specific',
  REMINDER: 'allow_task_specific',
  UNDOCUMENTED_MODULES: 'allow_task_specific',
  ARCHIVED: 'block_default',
  UNMAPPED: 'block_default',
};

function slug(path: string): string {
  return basename(path, '.md').toUpperCase();
}

function titleFrom(content: string, fallback: string): string {
  const match = content.match(/^#\s+(.+)$/m);
  return match?.[1]?.trim() || fallback;
}

function hashMetadata(content: string): string {
  const metadataOnly = content
    .split('\n')
    .filter((line) => /^#|^>|^\|.*\||^```txt|^[A-Z0-9_]+=|^\s*-\s/.test(line))
    .slice(0, 120)
    .join('\n');
  return createHash('sha256').update(metadataOnly).digest('hex');
}

function categoryFor(name: string): string {
  if (/AUTHORITY|DECISION|FINAL/.test(name)) return 'authority';
  if (/CONFLICT|BUG|RISK/.test(name)) return 'conflict';
  if (/RETRIEVAL|ALLOWLIST|GOVERNANCE/.test(name)) return 'retrieval_control';
  if (/ACTION|TASK/.test(name)) return 'action_control';
  if (/ACTIVE|CONTEXT|VERIFICATION|SUMMARY|INDEX/.test(name)) return 'active_control';
  if (/ARCHIVED|TIMELINE|WHY/.test(name)) return 'historical_context';
  return 'metadata_control';
}

function freshnessFor(name: string): string {
  if (/ARCHIVED/.test(name)) return 'historical_valid';
  if (/UNMAPPED/.test(name)) return 'unknown';
  if (/TIMELINE|WHY/.test(name)) return 'historical_valid';
  return 'likely_current';
}

function trustFor(tier: number): string {
  if (tier <= 1) return 'canonical';
  if (tier <= 3) return 'high';
  if (tier <= 5) return 'medium';
  if (tier <= 7) return 'contextual';
  return 'unverified';
}

function statusFor(name: string): string {
  if (/ARCHIVED/.test(name)) return 'archived';
  if (/UNMAPPED/.test(name)) return 'open_gap';
  return 'active';
}

function parseAllowlist(content: string): RetrievalAllow[] {
  const bootStart = content.indexOf('## Default Boot Context');
  const bootRest = bootStart >= 0 ? content.slice(bootStart) : content;
  const nextSection = bootRest.indexOf('\n## ', 1);
  const bootSection = nextSection >= 0 ? bootRest.slice(0, nextSection) : bootRest;
  const rows = [...bootSection.matchAll(/^\|\s*`?([^`|]+?)`?\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|/gm)];
  const bootPaths = new Set(Object.keys(bootContextPolicies).map((name) => `hermes-mapping/mapping/${name}.md`));
  return rows
    .map((row) => ({
      path: row[1].trim().replace(/^md_mapping\//, 'hermes-mapping/mapping/'),
      reason: row[2].trim(),
      policy: row[3].trim(),
      topic: 'boot_context',
    }))
    .filter((row) => bootPaths.has(row.path) && row.policy === 'allow_default');
}

function parseConflicts(content: string): ConflictRef[] {
  return [...content.matchAll(/^\|\s*(C-\d+)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|/gm)]
    .map((row) => ({
      conflictId: row[1].trim(),
      conflictType: row[2].trim(),
      sourcePath: 'hermes-mapping/mapping/CONFLICT_MATRIX.md',
      status: row[6].trim(),
      authority: row[5].trim(),
      mitigation: row[7].trim(),
    }));
}

function parseVerificationRefs(content: string): VerificationRef[] {
  return [...content.matchAll(/^\|\s*`?([^`|]+?\.md)`?\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|/gm)]
    .map((row) => ({
      path: normalizePath(row[1].trim()),
      status: row[2].trim(),
      notes: row[4].trim(),
    }))
    .filter((row) => !row.path.includes('File'));
}

function normalizePath(value: string): string {
  const clean = value.replace(/^`|`$/g, '').trim();
  if (clean.startsWith('md_mapping/')) return clean.replace(/^md_mapping\//, 'hermes-mapping/mapping/');
  if (clean.startsWith('hermes-mapping/')) return clean;
  if (/^[A-Z_]+\.md$/i.test(clean)) return `hermes-mapping/mapping/${clean}`;
  return clean;
}

function targetFromConflict(authority: string): string {
  if (/PHASE_0_VERIFICATION/i.test(authority)) return 'hermes-mapping/mapping/PHASE_0_VERIFICATION.md';
  if (/BUG_STATUS_UPDATE/i.test(authority)) return 'hermes-mapping/mapping/BUG_STATUS_UPDATE.md';
  if (/CONFLICT_MATRIX|mapping conflict/i.test(authority)) return 'hermes-mapping/mapping/CONFLICT_MATRIX.md';
  if (/PM decision/i.test(authority)) return 'decision://pm/latest';
  if (/code|schema\.prisma/i.test(authority)) return 'code://verified-reality';
  const md = authority.match(/([A-Z0-9_./-]+\.md)/i)?.[1];
  return md ? normalizePath(md) : 'authority://unmapped';
}

function pushUniqueEdge(edges: AuthorityEdge[], edge: AuthorityEdge): void {
  const key = `${edge.sourcePath}|${edge.targetPath || ''}|${edge.relation}|${edge.reason}`;
  if (!edges.some((candidate) => `${candidate.sourcePath}|${candidate.targetPath || ''}|${candidate.relation}|${candidate.reason}` === key)) {
    edges.push(edge);
  }
}

function validateScaffold(params: {
  documents: DocumentMetadata[];
  authorityEdges: AuthorityEdge[];
  conflictRefs: ConflictRef[];
  retrievalAllowlist: RetrievalAllow[];
}): string[] {
  const errors: string[] = [];
  const expectedBootPaths = Object.keys(bootContextPolicies).map((name) => `hermes-mapping/mapping/${name}.md`).sort();
  const actualBootPaths = params.retrievalAllowlist.map((row) => row.path).sort();
  if (actualBootPaths.length !== expectedBootPaths.length) errors.push(`boot_allowlist_count=${actualBootPaths.length}, expected=${expectedBootPaths.length}`);
  if (JSON.stringify(actualBootPaths) !== JSON.stringify(expectedBootPaths)) errors.push(`boot_allowlist_paths=${actualBootPaths.join(',')}`);
  if (params.documents.some((document) => document.rawContentIngested)) errors.push('raw_content_ingested=true');
  if (params.authorityEdges.some((edge) => !edge.targetPath)) errors.push('authority_edge_targetPath_null');
  if (params.conflictRefs.length < 1) errors.push('conflict_refs_empty');
  if (!params.authorityEdges.some((edge) => edge.relation === 'allows_default')) errors.push('allows_default_edges_missing');
  if (!params.authorityEdges.some((edge) => edge.relation === 'conflicts_with')) errors.push('conflicts_with_edges_missing');
  return errors;
}

function simulateRetrieval(topic: string, params: {
  documents: DocumentMetadata[];
  conflictRefs: ConflictRef[];
  retrievalAllowlist: RetrievalAllow[];
}): RetrievalSimulation {
  const pattern = TOPIC_PATTERNS[topic] || new RegExp(topic, 'i');
  const boot = new Set(params.retrievalAllowlist.map((row) => row.path));
  const selectedPaths = params.documents
    .filter((document) => {
      const allowed = boot.has(document.path) || document.retrievalPolicy === 'allow_default_summary_only' || document.retrievalPolicy === 'allow_task_specific';
      const trusted = document.authorityTier <= 4 || ['canonical', 'high', 'medium'].includes(document.trustLevel);
      return allowed && trusted && pattern.test(`${document.path} ${document.title} ${document.category}`);
    })
    .map((document) => document.path)
    .slice(0, 12);
  const allowedConflictIds = new Set(TOPIC_CONFLICTS[topic] || []);
  const conflictIds = params.conflictRefs
    .filter((conflict) => allowedConflictIds.has(conflict.conflictId))
    .map((conflict) => conflict.conflictId);
  return {
    topic,
    filters: {
      rawContentIngested: false,
      bootAllowlistCount: params.retrievalAllowlist.length,
      authorityTierMaxPreferred: 4,
    },
    selectedPaths,
    conflictIds,
    blocked: ['raw_content', 'archived_default', 'unverified_default', 'autonomous_action'],
  };
}

if (!existsSync(mappingRoot)) throw new Error(`Mapping root not found: ${mappingRoot}`);

const files = readdirSync(mappingRoot)
  .filter((file) => file.endsWith('.md'))
  .sort();

const documents: DocumentMetadata[] = files.map((file) => {
  const fullPath = join(mappingRoot, file);
  const content = readFileSync(fullPath, 'utf8');
  const name = slug(file);
  const tier = authorityTiers[name] ?? 6;
  return {
    path: `hermes-mapping/mapping/${file}`,
    title: titleFrom(content, name),
    category: categoryFor(name),
    freshness: freshnessFor(name),
    trustLevel: trustFor(tier),
    authorityTier: tier,
    retrievalPolicy: bootContextPolicies[name] ?? taskSpecificPolicies[name] ?? 'allow_task_specific',
    sensitivity: /SECURITY|PAYMENT|AUTH|RISK|CONFLICT|PERMISSION/.test(content) ? 'restricted' : 'internal',
    status: statusFor(name),
    sourceLayer: 'hermes_mapping_control_layer',
    contentHash: hashMetadata(content),
    summaryPointer: null,
    rawContentIngested: false,
    metadata: {
      extension: '.md',
      loader: 'metadata-only',
      rawContentStored: false,
    },
  };
});

const allowlistFile = join(mappingRoot, 'RETRIEVAL_ALLOWLIST.md');
const conflictFile = join(mappingRoot, 'CONFLICT_MATRIX.md');
const verificationFile = join(mappingRoot, 'VERIFICATION.md');
const retrievalAllowlist = existsSync(allowlistFile) ? parseAllowlist(readFileSync(allowlistFile, 'utf8')) : [];
const conflictRefs = existsSync(conflictFile) ? parseConflicts(readFileSync(conflictFile, 'utf8')) : [];
const verificationRefs = existsSync(verificationFile) ? parseVerificationRefs(readFileSync(verificationFile, 'utf8')) : [];

const authorityEdges: AuthorityEdge[] = [];

for (const document of documents) {
  pushUniqueEdge(authorityEdges, {
    sourcePath: 'hermes-mapping/mapping/AUTHORITY_ORDER.md',
    targetPath: document.path,
    authorityTier: document.authorityTier,
    relation: 'assigns_authority_tier',
    reason: `${document.category}/${document.trustLevel}`,
  });
}

for (const row of retrievalAllowlist) {
  pushUniqueEdge(authorityEdges, {
    sourcePath: 'hermes-mapping/mapping/RETRIEVAL_ALLOWLIST.md',
    targetPath: row.path,
    authorityTier: 3,
    relation: 'allows_default',
    reason: row.reason,
  });
}

for (const conflict of conflictRefs) {
  pushUniqueEdge(authorityEdges, {
    sourcePath: 'hermes-mapping/mapping/CONFLICT_MATRIX.md',
    targetPath: targetFromConflict(conflict.authority),
    authorityTier: 3,
    relation: 'conflicts_with',
    reason: `${conflict.conflictId}: ${conflict.status}`,
  });
}

for (const verification of verificationRefs) {
  pushUniqueEdge(authorityEdges, {
    sourcePath: 'hermes-mapping/mapping/VERIFICATION.md',
    targetPath: verification.path,
    authorityTier: 4,
    relation: verification.status.includes('LOCKED') ? 'locks' : 'verifies',
    reason: `${verification.status} ${verification.notes}`.trim(),
  });
}

const validationErrors = validateScaffold({ documents, authorityEdges, conflictRefs, retrievalAllowlist });
if (validationErrors.length) throw new Error(`Metadata scaffold validation failed: ${validationErrors.join('; ')}`);

const retrievalSimulations = ['stock', 'payment', 'rbac', 'pos', 'laundry', 'restaurant', 'multi_tenant', 'sidebar', 'owner_package', 'notification'].map((topic) => simulateRetrieval(topic, {
  documents,
  conflictRefs,
  retrievalAllowlist,
}));

const report = {
  status: 'METADATA_SCAFFOLD_DRY_RUN_PASS',
  generatedAt: new Date().toISOString(),
  mappingRoot,
  rawContentIngested: false,
  counts: {
    documentMetadata: documents.length,
    authorityEdges: authorityEdges.length,
    conflictRefs: conflictRefs.length,
    retrievalAllowlist: retrievalAllowlist.length,
  },
  validation: {
    status: 'PASS',
    errors: validationErrors,
  },
  retrievalSimulations,
  tables: {
    documentMetadata: documents,
    authorityEdges,
    conflictRefs,
    retrievalAllowlist,
  },
  blocked: ['raw_1k_md_rag', 'postgres_raw_md_canonical_import', 'autonomous_action_brain'],
};

writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(`Metadata scaffold dry-run pass: ${outPath}`);
console.log(JSON.stringify(report.counts, null, 2));
