import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { buildPolicyGlossary, formatShortRagAnswer } from './rag-format.js';
import { recallMemory, type MemoryDeps } from '../conversation/memory.js';

export type RawRagTopic = { key: string; label: string };

export type RawRagOptions = {
  root: string;
  modelName: string;
  chat: (query: string, context: string, role?: string) => Promise<string | null>;
  memoryDeps?: MemoryDeps;
};

type Batch1Entry = { path: string; tier: number; sensitivity: string; lifecycle: string; content?: string };

type Batch1Report = {
  embedded: Batch1Entry[];
  companion: Array<{ path: string; tier: number; lifecycle: string; content?: string }>;
  eligible: number;
  restrictedBlocked: number;
  tier6Excluded: number;
  totalScanned: number;
  cleanSummaries: string[];
};

export function rawRagTopicList(topics: RawRagTopic[]): string {
  return [
    'Limited RAG topics tersedia',
    '',
    ...topics.map((topic) => `- ${topic.key}: ${topic.label}`),
    '',
    'Format:',
    '/rag stock',
    '/rag payment',
    '/hermes rag rbac',
  ].join('\n');
}

export async function rawRagBatch1Search(text: string, options: RawRagOptions): Promise<string | null> {
  const batch1Path = join(options.root, 'projects', 'my-monorepo', 'rag_batch_1', 'batch_1_pipeline_report.json');
  if (!existsSync(batch1Path)) return null;

  const lower = text.toLowerCase();
  const domainTerms: Record<string, string> = {
    stock: 'stock,inventory,gudang,stok,barang,produk,StockBalance,Product.stock,divergence',
    payment: 'payment,bayar,pembayaran,fee,refund,tax,pajak,DP,billing,subscription',
    rbac: 'rbac,role,permission,izin,scope,tenant,branch,cashier,owner,admin,superadmin,auth',
    notification: 'notifikasi,WA,whatsapp,telegram,notification',
    operations: 'pos,kasir,shift,session,table,restaurant,laundry,menu,recipe',
    docs: 'audit,review,PM,checkpoint,report,laporan,hasil,sprint,bug,backfill',
  };

  const rewriteMap: Record<string, string> = {
    stock: 'Explain stock/inventory current truth, StockBalance vs Product.stock divergence, blocked actions, and next safe action.',
    payment: 'Explain payment/financial contract, fee/refund policy, blocked actions, and next safe action.',
    rbac: 'Explain RBAC/permission architecture, scope assignment rules, blocked actions, and next safe action.',
    notification: 'Explain notification architecture, PM decision lock status, blocked actions, and next safe action.',
    operations: 'Explain POS/restaurant/laundry operational flow, blocked actions, and next safe action.',
  };

  const matched: string[] = [];
  for (const [domain, terms] of Object.entries(domainTerms)) {
    if (terms.split(',').some((term) => lower.includes(term))) matched.push(domain);
  }

  const isStockQuery = matched.includes('stock');
  const normalizedQuery = text.trim().replace(/^\/?(?:hermes\s+)?(?:rag|retrieval)(?:@\w+)?\s+/i, '').trim();
  const isSourcesMode = /\b(sources?|sumber|evidence|citations?)\b/i.test(normalizedQuery);
  const isDetailMode = /\b(detail|detailed|rinci|lengkap|full)\b/i.test(normalizedQuery);
  const isShortTopic = /^\/?(?:rag|retrieval)(?:@\w+)?\s+(stock|payment|rbac|notification|operations|pos|laundry|restaurant)\s*$/i.test(text.trim())
    || (matched.length === 1 && normalizedQuery.length <= 25);
  const isSummaryMode = isShortTopic && !isDetailMode && !isSourcesMode;

  if (matched.length === 0) {
    return [
      'Raw RAG Batch 1 (P-002 DEC-006)',
      '',
      '14 embedded files (Tier 3-5, authority filtered)',
      '69 companion context (Tier 1-2)',
      '7 clean summaries',
      '',
      'Top domains:',
      '- resume_pm/* (10 files: sprint results, audit, backfill)',
      '- docs/* (3 files: PM review, risk register, restaurant)',
      '- agent-audit/* (1 file: permission route audit)',
      '- md_mapping/* (1 file: INDEX)',
      '',
      'Coba: /rag stock, /rag role, /rag audit',
    ].join('\n');
  }

  const domainAnchors: Record<string, string[]> = {
    stock: [
      'projects/my-monorepo/md_validation/clean_summaries/stock-clean-summary.md',
      'projects/my-monorepo/md_validation/clean_summaries/inventory-clean-summary.md',
      'projects/my-monorepo/business_flow_briefs/stock-inventory.md',
      'drafts/C-013-analysis.md',
      'FINAL_MISSION_PACKAGE_C013.md',
      'projects/my-monorepo/STOCK_DIVERGENCE_REPORT_PLAN.md',
    ],
    rbac: [
      'projects/my-monorepo/md_validation/clean_summaries/rbac-security-clean-summary.md',
      'projects/my-monorepo/md_validation/clean_summaries/auth-clean-summary.md',
      'projects/my-monorepo/business_flow_briefs/rbac-permission.md',
      'projects/my-monorepo/business_flow_briefs/multi-tenant-context-card.md',
    ],
    payment: [
      'projects/my-monorepo/md_validation/clean_summaries/payment-financial-clean-summary.md',
      'projects/my-monorepo/business_flow_briefs/payment-financial-billing.md',
    ],
    notification: [
      'projects/my-monorepo/md_validation/clean_summaries/notification-clean-summary.md',
      'projects/my-monorepo/business_flow_briefs/notification.md',
    ],
    operations: [
      'projects/my-monorepo/md_validation/clean_summaries/operations-clean-summary.md',
      'projects/my-monorepo/business_flow_briefs/pos-cashier-session.md',
      'projects/my-monorepo/business_flow_briefs/restaurant-flow.md',
      'projects/my-monorepo/business_flow_briefs/laundry-flow.md',
      'projects/my-monorepo/business_flow_briefs/sidebar-module-boundary.md',
      'projects/my-monorepo/business_flow_briefs/owner-package-entitlement.md',
    ],
  };

  const specificBriefMap: Array<{ pattern: RegExp; path: string }> = [
    { pattern: /laundry|kiloan/i, path: 'projects/my-monorepo/business_flow_briefs/laundry-flow.md' },
    { pattern: /restaurant|resto|kds|\btable\b|meja/i, path: 'projects/my-monorepo/business_flow_briefs/restaurant-flow.md' },
    { pattern: /\bpos\b|kasir|cashier|shift/i, path: 'projects/my-monorepo/business_flow_briefs/pos-cashier-session.md' },
    { pattern: /sidebar|module gate|menu/i, path: 'projects/my-monorepo/business_flow_briefs/sidebar-module-boundary.md' },
    { pattern: /owner package|entitlement|addon|add-on/i, path: 'projects/my-monorepo/business_flow_briefs/owner-package-entitlement.md' },
    { pattern: /multi.?tenant|tenant.*branch|branch.*tenant/i, path: 'projects/my-monorepo/business_flow_briefs/multi-tenant-context-card.md' },
  ];

  const anchorCandidates: string[] = [];
  for (const cand of specificBriefMap) if (cand.pattern.test(lower)) anchorCandidates.push(cand.path);
  for (const domain of matched) if (domainAnchors[domain]) anchorCandidates.push(...domainAnchors[domain]);
  const uniqueAnchors = [...new Set(anchorCandidates)].slice(0, 4);

  let anchorContext = '';
  const loadedAnchors: string[] = [];
  for (const anchor of uniqueAnchors) {
    const fullPath = join(options.root, anchor);
    if (existsSync(fullPath)) {
      anchorContext += `### ${anchor} (curated)\n${readFileSync(fullPath, 'utf8').slice(0, 2500)}\n\n`;
      loadedAnchors.push(anchor);
    }
  }

  let raw: Batch1Report;
  try { raw = JSON.parse(readFileSync(batch1Path, 'utf8')) as Batch1Report; } catch { return 'Error reading batch1 data'; }

  const hits = raw.embedded.filter((file) =>
    matched.some((domain) => file.path.toLowerCase().includes(domain) || (file.content ?? '').toLowerCase().includes(domain))
  );

  if (isStockQuery && hits.length === 1 && hits[0].path.toLowerCase().includes('index')) {
    return [
      'Verdict: retrieval_insufficient_anchor',
      'Reason: Only INDEX.md matched for stock query. No stock-specific content in embedded.',
      '',
      'Available stock anchors (loaded):',
      '- C-013-analysis.md (divergence analysis, PASS_WITH_FOLLOW_UPS)',
      '- FINAL_MISSION_PACKAGE_C013.md',
      '- STOCK_DIVERGENCE_REPORT_PLAN.md',
      '',
      'Stock truth summary:',
      '- StockBalance = operational source of truth',
      '- Product.stock = legacy/display compatibility until cutover',
      '- Stock cutover = BLOCKED by P-009',
      '- Next: PM review divergence analysis (G-001)',
      '',
      'Try: /curated stock for curated answer.',
    ].join('\n');
  }

  if (hits.length === 0) hits.push(...raw.embedded.slice(0, 3));

  let companionContext = '';
  const companionHits = raw.companion.filter((companion) =>
    matched.some((domain) => companion.path.toLowerCase().includes(domain))
  );
  for (const companion of companionHits.slice(0, 3)) {
    try {
      const companionPath = join(options.root, '..', 'my-monorepo', companion.path);
      if (existsSync(companionPath)) companionContext += `### ${companion.path} (companion T${companion.tier})\n${readFileSync(companionPath, 'utf8').slice(0, 2000)}\n\n`;
    } catch { }
  }

  const context = anchorContext + companionContext + hits.map((file) => `### ${file.path} (T${file.tier}, ${file.sensitivity})\n${(file.content ?? '').slice(0, 4000)}`).join('\n\n');

  if (isSourcesMode) {
    const tierForSources = hits.length > 0 ? 'T' + Math.min(...hits.map((file) => file.tier)) : 'N/A';
    return [
      `RAG SOURCES ${matched.join(', ').toUpperCase()}`,
      '----------------------------',
      `Status   : read-only allowed (authority tier ${tierForSources})`,
      `Mode     : sources (no LLM, evidence only)`,
      '',
      `Embedded docs (${hits.length}):`,
      ...hits.slice(0, 12).map((file) => `- ${file.path} (T${file.tier}, ${file.sensitivity})`),
      '',
      loadedAnchors.length ? `Curated anchors (${loadedAnchors.length}):` : 'Curated anchors: none',
      ...loadedAnchors.map((anchor) => `- ${anchor}`),
      '',
      companionHits.length ? `Companion docs (${companionHits.length}):` : 'Companion docs: none',
      ...companionHits.slice(0, 8).map((companion) => `- ${companion.path} (companion T${companion.tier})`),
    ].filter((line) => line !== '').join('\n').slice(0, 3900);
  }

  const query = isSummaryMode ? (rewriteMap[matched[0]] || text) : (isDetailMode ? (rewriteMap[matched[0]] || text) + ' Sertakan detail teknis dan langkah konkret bila ada di context.' : text);
  const groundedQuery = loadedAnchors.length
    ? `${query} Utamakan dokumen bertanda (curated) sebagai sumber kebenaran; gunakan dokumen lain hanya sebagai pelengkap. Jika context tidak memuat jawaban, katakan tidak cukup informasi.`
    : query;
  const llmAnswer = await options.chat(groundedQuery, context, 'rag');
  const tierLabel = hits.length > 0 ? ['T' + Math.min(...hits.map((file) => file.tier))] : ['N/A'];
  const knowledgeLabel = loadedAnchors.length ? 'curated + raw' : 'raw tracking notes';

  let memoryLabel = '';
  if (options.memoryDeps?.databaseUrl) {
    const mem = await recallMemory(options.memoryDeps, normalizedQuery || matched.join(' ')).catch(() => null);
    if (mem) memoryLabel = `Memory  : ${mem.trustLabel} conf=${mem.confidence}% reuse=${mem.reusedCount}x topic=${mem.topic}`;
  }

  const header = (isSummaryMode ? [
    `RAG ${matched.join(', ').toUpperCase()}`,
    '----------------------------',
    `Status    : read-only allowed (authority tier ${tierLabel.join(', ')})`,
    `Knowledge : ${knowledgeLabel}`,
    `Evidence  : ${hits.length} docs${loadedAnchors.length ? ` + ${loadedAnchors.length} curated anchors` : ''}`,
    memoryLabel,
    `Model     : ${options.modelName}`,
  ] : [
    `Raw RAG Batch 1: ${matched.join(', ')}${loadedAnchors.length ? ' [+curated anchors]' : ''}`,
    `LLM Model: ${options.modelName}`,
    '',
    `Verdict: allowed_read_only (DEC-006, authority tier ${tierLabel})`,
    `Knowledge: ${knowledgeLabel}`,
    memoryLabel,
    `Source: batch_1_pipeline_report.json (local/test)`,
    `Total: ${raw.totalScanned} scanned, ${raw.eligible} embedded, ${raw.restrictedBlocked} restricted blocked, ${raw.tier6Excluded} Tier 6 excluded`,
    '',
    loadedAnchors.length ? `Curated anchors (${loadedAnchors.length}):` : 'Curated anchors: none',
    ...loadedAnchors.map((anchor) => `- ${anchor}`),
    '',
    `Matching docs (${hits.length}):`,
    ...hits.slice(0, 10).map((file) => `- ${file.path} (T${file.tier}, ${file.sensitivity})`),
  ]).filter((line) => line !== '').join('\n');

  if (llmAnswer) {
    let cleaned = llmAnswer.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/\n{3,}/g, '\n\n').trim();
    const metaMarkers = [
      /\*\*Yang kurang jika yang dimaksud[\s\S]*$/i,
      /\bRAG \(Retrieval-Augmented Generation\)[\s\S]*$/i,
      /\bApakah yang dimaksud "RAG[\s\S]*$/i,
      /\bUntuk memahami \*\*RAG [a-z]+\*\*[\s\S]*$/i,
    ];
    for (const re of metaMarkers) cleaned = cleaned.replace(re, '').trim();
    if (!cleaned) cleaned = 'Tidak cukup informasi grounded di context untuk topik ini.';
    if (isSummaryMode) {
      cleaned = formatShortRagAnswer(cleaned, matched[0]);
      const glossary = buildPolicyGlossary(cleaned);
      return (header + '\n\n' + cleaned + (glossary ? '\n\n' + glossary : '')).slice(0, 3900);
    }
    return (header + '\n\n' + cleaned).slice(0, 3900);
  }

  return (header + [
    '',
    '',
    'Blocked:',
    '- restricted files',
    '- Tier 6 agent output',
    '- archived/stale content',
    '',
    'Next: LLM not available. Gunakan clean summary sebagai anchor, raw content sebagai supporting context.',
  ].join('\n')).slice(0, 3900);
}

export async function rawRagBatch2Companion(text: string, options: RawRagOptions): Promise<string | null> {
  const companionPath = join(options.root, 'projects', 'my-monorepo', 'rag_batch_2_companion', 'companion_context_94.json');
  if (!existsSync(companionPath)) return null;

  const lower = text.toLowerCase();
  const domainTerms: Record<string, string> = {
    stock: 'stock,inventory,gudang,stok,barang,produk,StockBalance',
    payment: 'payment,bayar,pembayaran,fee,refund,billing,invoice,financial',
    rbac: 'rbac,role,permission,izin,scope,tenant,branch,cashier,owner,admin,superadmin,auth,security,guard',
    notification: 'notifikasi,WA,whatsapp,telegram,notification,notif',
    operations: 'pos,kasir,shift,session,table,restaurant,laundry,menu,recipe,kds',
    docs: 'audit,review,PM,checkpoint,report,laporan,hasil,sprint,bug,backfill,resume',
  };

  const matched: string[] = [];
  for (const [domain, terms] of Object.entries(domainTerms)) {
    if (terms.split(',').some((term) => lower.includes(term))) matched.push(domain);
  }

  if (matched.length === 0) return null;

  let raw: { entries: Array<{ path: string; tier: number; anchor: string; domains: string[] }>; total: number };
  try { raw = JSON.parse(readFileSync(companionPath, 'utf8')); } catch { return null; }

  const hits = raw.entries.filter((file) =>
    matched.some((domain) => file.path.toLowerCase().includes(domain) || file.domains.some((fileDomain) => matched.includes(fileDomain)))
  );

  if (hits.length === 0) return null;

  const anchorCounts: Record<string, number> = {};
  for (const hit of hits) anchorCounts[hit.anchor] = (anchorCounts[hit.anchor] || 0) + 1;

  return [
    `Batch 2 Companion (58 clean summary files): ${matched.join(', ')}`,
    `LLM Model: ${options.modelName}`,
    '',
    `Verdict: companion_context_only (DEC-006, PM approved Batch 2 partial)`,
    `Source: rag_batch_2_companion/companion_context_94.json`,
    `Total companion files: ${raw.total} (58 from Batch 2 + 14 from Batch 1 = 72 searchable)`,
    '',
    `Matching (${hits.length}):`,
    ...hits.slice(0, 8).map((file) => `- ${file.path} (T${file.tier}, anchor: ${file.anchor})`),
    '',
    'Anchored to clean summaries:',
    ...Object.entries(anchorCounts).map(([anchor, count]) => `- ${anchor}: ${count} files`),
    '',
    'Blocked:',
    '| hard_block | 19 files (secrets/payment/prod) |',
    '| deferred redaction | 22 files |',
    '| deferred PM review | 15 files |',
    '',
    'Next: /rag untuk query spesifik domain.',
  ].join('\n').slice(0, 3900);
}
