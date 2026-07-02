import 'dotenv/config';
import { readFileSync } from 'fs';
import { join } from 'path';
import { z } from 'zod';
import { storeMetadataKnowledge, type MemoryDeps } from '../lib/conversation/memory.js';
import { topicSources } from '../lib/search/metadata-source.js';
import { DEFAULTS } from '../lib/core/runtime-config.js';

const env = z.object({
  HERMES_ROOT: z.string().min(1).default(process.cwd()),
  HERMES_DATABASE_URL: z.string().min(1),
  HERMES_PROJECT_SLUG: z.string().min(1).default(DEFAULTS.PROJECT_SLUG),
}).parse(process.env);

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
  rawContentIngested: boolean;
};

type ConflictRef = {
  conflictId: string;
  conflictType: string;
  sourcePath: string;
  status: string;
  authority: string;
  mitigation: string;
};

type ScaffoldReport = {
  status: string;
  rawContentIngested: boolean;
  counts: { documentMetadata: number; authorityEdges: number; conflictRefs: number; retrievalAllowlist: number };
  tables: {
    documentMetadata: DocumentMetadata[];
    conflictRefs: ConflictRef[];
    retrievalAllowlist: Array<{ path: string; reason: string; policy: string; topic: string }>;
  };
  blocked: string[];
};

function topicFromCategory(category: string): string {
  const map: Record<string, string> = {
    authority: 'authority',
    active_control: 'governance',
    metadata_control: 'governance',
    retrieval_control: 'governance',
    action_control: 'governance',
    conflict: 'conflict',
    historical_context: 'history',
  };
  return map[category] || 'governance';
}

function authorityToConfidence(doc: DocumentMetadata): number {
  let base: number;
  if (doc.authorityTier <= 1) base = 95;
  else if (doc.authorityTier <= 3) base = 85;
  else if (doc.authorityTier <= 5) base = 72;
  else base = 62;
  const trustAdj: Record<string, number> = { canonical: 8, high: 5, medium: 0, contextual: -4 };
  base += trustAdj[doc.trustLevel] ?? 0;
  if (doc.freshness === 'historical_valid' || doc.status === 'archived') base -= 8;
  if (doc.status === 'open_gap') base -= 6;
  return Math.max(45, Math.min(95, base));
}

function conflictConfidence(c: ConflictRef): number {
  const status = c.status.toUpperCase();
  if (status.includes('OPEN')) return 88;
  if (status.includes('RESOLVED')) return 82;
  return 75;
}

function formatDocAnswer(doc: DocumentMetadata): string {
  return [
    `${doc.title}`,
    `Path: ${doc.path}`,
    `Category: ${doc.category} | Authority tier: ${doc.authorityTier} | Trust: ${doc.trustLevel}`,
    `Status: ${doc.status} | Freshness: ${doc.freshness} | Sensitivity: ${doc.sensitivity}`,
    `Retrieval policy: ${doc.retrievalPolicy}`,
    'Sumber: metadata index (rawContentIngested=false). Konten penuh tetap PM-gated.',
  ].join('\n');
}

function formatConflictAnswer(c: ConflictRef): string {
  return [
    `${c.conflictId} — ${c.conflictType}`,
    `Status: ${c.status}`,
    `Authority: ${c.authority}`,
    `Mitigation: ${c.mitigation}`,
    `Sumber: hermes-mapping conflict matrix (metadata).`,
  ].join('\n');
}

async function main(): Promise<void> {
  const reportPath = join(env.HERMES_ROOT, 'projects', env.HERMES_PROJECT_SLUG, 'metadata_scaffold_report.json');
  const raw = readFileSync(reportPath, 'utf8');
  const report = JSON.parse(raw) as ScaffoldReport;
  if (report.rawContentIngested) {
    console.error('refusing: rawContentIngested=true detected; raw 1k RAG remains blocked.');
    process.exit(2);
  }
  if (report.blocked && report.blocked.includes('raw_1k_md_rag') === false) {
    console.error('refusing: report does not list raw_1k_md_rag as blocked.');
    process.exit(2);
  }
  const deps: MemoryDeps = { databaseUrl: env.HERMES_DATABASE_URL, projectSlug: env.HERMES_PROJECT_SLUG, topic: 'unknown', allowUnknownFallback: true };
  let docCount = 0;
  for (const doc of report.tables.documentMetadata) {
    if (doc.retrievalPolicy === 'block_default') continue;
    const topic = topicFromCategory(doc.category);
    const question = `apa isi ${doc.title}`;
    const answer = formatDocAnswer(doc);
    await storeMetadataKnowledge(deps, {
      question,
      answer,
      topic,
      domain: doc.category,
      confidence: authorityToConfidence(doc),
      trustLabel: 'metadata_index',
      conversationTopic: 'hermes_meta',
    });
    docCount += 1;
  }
  let conflictCount = 0;
  for (const c of report.tables.conflictRefs) {
    const question = `kondisi konflik ${c.conflictId}`;
    const answer = formatConflictAnswer(c);
    await storeMetadataKnowledge(deps, {
      question,
      answer,
      topic: 'conflict',
      domain: 'conflict',
      confidence: conflictConfidence(c),
      trustLabel: 'metadata_index',
      conversationTopic: 'hermes_meta',
    });
    conflictCount += 1;
  }
  let allowlistCount = 0;
  for (const entry of report.tables.retrievalAllowlist) {
    const question = `apakah ${entry.path} boleh dipakai default boot`;
    const answer = [
      `${entry.path}`,
      `Policy: ${entry.policy} | Topic: ${entry.topic}`,
      `Alasan: ${entry.reason}`,
      'Sumber: RETRIEVAL_ALLOWLIST metadata.',
    ].join('\n');
    await storeMetadataKnowledge(deps, {
      question,
      answer,
      topic: 'allowlist',
      domain: 'retrieval_control',
      confidence: 90,
      trustLabel: 'metadata_index',
      conversationTopic: 'hermes_meta',
    });
    allowlistCount += 1;
  }
  let domainCount = 0;
  const domainKeywords: Record<string, string> = {
    rbac: 'rbac role permission cashier scope tenant owner admin guard sidebar moduleaccess',
    stock: 'stock stok inventory gudang barang produk stockbalance divergence cutover opname',
    payment: 'payment bayar pembayaran fee refund tax pajak billing subscription gateway dp',
    pos: 'pos kasir cashier session shift retail transaksi struk',
    restaurant: 'restaurant resto kds kitchen meja table order menu recipe',
    laundry: 'laundry kiloan cucian serviceorder paket addon pickup',
    sidebar: 'sidebar menu navigasi boundary ui registry',
    multi_tenant: 'tenant branch isolation multi tenant scope cabang',
    owner_package: 'owner package paket entitlement commercial plan vertical',
    notification: 'notification notifikasi whatsapp telegram wa channel template',
  };
  for (const [topic, entry] of Object.entries(topicSources)) {
    const kw = domainKeywords[topic] || topic;
    const baseQ = `acuan blocker dan kondisi domain ${topic}: ${kw}`;
    const conflictsBlock = entry.conflicts.length ? entry.conflicts.map((c) => `- ${c}`).join('\n') : '- (belum tercatat konflik aktif)';
    const answer = [
      `Domain: ${topic}`,
      'Authority sources:',
      ...entry.authority.map((path) => `- ${path}`),
      '',
      'Conflicts / blockers:',
      conflictsBlock,
      '',
      `Next safe action: ${entry.next}`,
      '',
      'Sumber: hermes-mapping topicSources (metadata curated).',
    ].join('\n');
    await storeMetadataKnowledge(deps, {
      question: baseQ,
      answer,
      topic,
      domain: topic,
      confidence: 80,
      trustLabel: 'curated',
      conversationTopic: 'project',
    });
    domainCount += 1;
  }
  console.log(JSON.stringify({
    status: 'METADATA_LOAD_DONE',
    rawContentIngested: false,
    blocked: report.blocked,
    inserted: { documents: docCount, conflicts: conflictCount, allowlist: allowlistCount, domain: domainCount, total: docCount + conflictCount + allowlistCount + domainCount },
  }, null, 2));
}

await main();
