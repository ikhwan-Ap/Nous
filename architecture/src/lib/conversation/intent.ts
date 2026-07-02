import Fuse from 'fuse.js';
import { isSmallTalk } from './small-talk.js';

export type IntentKey =
  | 'status'
  | 'next'
  | 'readiness'
  | 'dry_run'
  | 'stock'
  | 'stock_context'
  | 'safe_files'
  | 'source_truth'
  | 'tasks'
  | 'decisions'
  | 'audit'
  | 'risk'
  | 'brief'
  | 'help'
  | 'composer';

const intents: Array<{ key: IntentKey; examples: string[] }> = [
  { key: 'status', examples: ['cek status', 'status hermes', 'hermes sekarang gimana', 'ringkasan proyek'] },
  { key: 'next', examples: ['apa yang harus dilakukan sekarang', 'next action', 'lanjut apa', 'prioritas sekarang'] },
  { key: 'readiness', examples: ['cek readiness', 'berapa nilainya', 'rate hermes', 'skor readiness'] },
  { key: 'dry_run', examples: ['cek dry run', 'hasil dry run', 'dry-run terbaru', 'uji coba dry run'] },
  { key: 'stock', examples: ['cek masalah stok jangan ubah', 'audit stok', 'stock migration', 'masalah inventory'] },
  { key: 'stock_context', examples: ['ambil konteks audit stok', 'sumber audit stok', 'stock source of truth', 'dokumen stok apa'] },
  { key: 'safe_files', examples: ['file mana yang aman dibaca default', 'default retrieval', 'boleh baca file apa', 'safe default docs'] },
  { key: 'source_truth', examples: ['tunjukkan source of truth', 'sumber kebenaran', 'authority order', 'acuan hermes'] },
  { key: 'tasks', examples: ['tampilkan task aktif', 'list task', 'cek task', 'daftar pekerjaan'] },
  { key: 'decisions', examples: ['cek decision queue', 'keputusan pending', 'pm decision', 'antrian keputusan'] },
  { key: 'audit', examples: ['cek audit terakhir', 'command audit', 'log terakhir', 'audit telegram'] },
  { key: 'risk', examples: ['cek risk', 'risiko utama', 'risk register', 'apa risikonya'] },
  { key: 'brief', examples: ['brief saya', 'buat brief', 'scope hermes', 'batasan hermes'] },
  { key: 'help', examples: ['bantuan', 'help', 'apa yang bisa kamu lakukan', 'asisten hermes'] },
  { key: 'composer', examples: ['pake composer', 'pakai composer', 'gunakan composer', 'composer', 'deep reasoning', 'full pipeline', 'arsitektur lengkap', 'review lengkap'] },
];

const FUSE_SCORE_THRESHOLD = 0.42;

const fuse = new Fuse(
  intents.flatMap((intent) => intent.examples.map((example) => ({ key: intent.key, example }))),
  { keys: ['example'], threshold: FUSE_SCORE_THRESHOLD, ignoreLocation: true, includeScore: true },
);

export type IntentResponseDeps = {
  defaultModel: string;
  ragModel: string;
  auditModel: string;
  plannerModel: string;
  projectSlug: string;
  readMemory: (relativePath: string) => string;
  firstCodeBlock: (value: string) => string;
  tableRows: (value: string) => string[][];
  taskRowsFrom: (heading: string, maxRows: number) => string[];
  activeTasks: (maxRows: number) => string[];
  activeRisks: (maxRows: number) => string[];
};

export function classify(text: string): IntentKey | null {
  const normalized = text.toLowerCase().trim();
  if (!normalized) return null;
  if (/^\s*(help|bantuan|menu)\s*$/i.test(normalized)) return 'help';
  if (isSmallTalk(normalized)) return null;
  if (/apa yang harus|next action|lanjut apa|harus dilakukan|prioritas/.test(normalized)) return 'next';
  if (/readiness|rate|nilai|skor|score/.test(normalized)) return 'readiness';
  if (/decision queue|keputusan pending|pending decision|pm decision|antrian keputusan/.test(normalized)) return 'decisions';
  if (/task aktif|list task|daftar task|tampilkan task|cek task/.test(normalized)) return 'tasks';
  if (/audit terakhir|command audit|cek audit|log terakhir/.test(normalized)) return 'audit';
  if (/dry\s*-?run|dry run|cek dry/.test(normalized)) return 'dry_run';
  if (/stok|stock|inventory/.test(normalized) && /konteks|sumber|source|acuan|audit/.test(normalized)) return 'stock_context';
  if (/stok|stock|inventory/.test(normalized)) return 'stock';
  if (/source of truth|sumber kebenaran|sumbernya|authority|acuan/.test(normalized)) return 'source_truth';
  if (/aman.*baca|default|file.*aman|boleh.*baca/.test(normalized)) return 'safe_files';
  if (/status|cek status/.test(normalized)) return 'status';
  if (/risk|risiko/.test(normalized)) return 'risk';
  if (/brief|scope|batasan/.test(normalized)) return 'brief';
  if (/\b(pake|pakai|gunakan)\s+composer\b|\bcomposer\b|\bdeep reasoning\b|\bfull pipeline\b|\barsitektur lengkap\b|\breview lengkap\b/.test(normalized)) return 'composer';
  const match = fuse.search(normalized)[0];
  if (match && (match.score ?? 1) <= FUSE_SCORE_THRESHOLD) return match.item.key;
  return null;
}

export function response(intent: IntentKey, deps: IntentResponseDeps): string {
  const mode = deps.firstCodeBlock(deps.readMemory('HERMES_DASHBOARD.md'));
  const responses: Record<IntentKey, string> = {
    status: [
      'Ringkasan Hermes',
      '',
      'Hermes sudah cukup aman untuk development trial, tapi belum production-grade.',
      '',
      `Mode: ${mode}`,
      `LLM: default=${deps.defaultModel}, rag=${deps.ragModel}, audit=${deps.auditModel}, planner=${deps.plannerModel}`,
      'RAG: P-002 approved (B1=14 + B2=58 companion, 72 searchable files)',
      'Telegram: runtime trial aktif',
      'Stock: staged migration berjalan, final cutover belum',
      '',
      'Task aktif terbaru:',
      ...deps.activeTasks(5).map((task) => `- ${task}`),
    ].join('\n'),
    next: [
      'Next action paling masuk akal',
      '',
      '1. Rapikan penggunaan Telegram sampai nyaman untuk daily PM assistant.',
      '2. Follow-up C-009: TTL auth production 7 hari, dev/prod split jelas.',
      '3. Follow-up C-011: update docs yang masih Decimal(12,3).',
      '4. Rancang divergence report stock sebelum final cutover.',
      '5. Setelah itu baru pertimbangkan retrieval/RAG trial lebih serius.',
    ].join('\n'),
    readiness: [
      'Readiness Hermes',
      '',
      'Nilai realistis: 7.5/10',
      '',
      'Sudah kuat untuk development trial dan PM assistant ringan.',
      'Belum 9/10 karena follow-up docs/config, stock divergence report, dan test harness belum selesai.',
    ].join('\n'),
    dry_run: [
      'Dry-run terbaru',
      '',
      'Phase 0: PASS',
      'Phase 1 Telegram: conditional pass / trial aktif',
      'Registry: 57 entries, 0 missing path',
      'C-009/C-011: resolved as PM decisions',
      'RAG raw/Postgre raw: still blocked',
      '',
      `Sumber: projects/${deps.projectSlug}/PHASE_0_6_RECHECK_AFTER_PM_DECISIONS.md`,
    ].join('\n'),
    stock: [
      'Audit stok tanpa ubah apa pun',
      '',
      'StockBalance adalah source of truth operasional.',
      'Product.stock masih legacy/display compatibility dan dual-write sementara.',
      '',
      'Jangan final cutover dulu sebelum divergence report.',
      '',
      'Next aman: buat report read-only pembanding Product.stock vs StockBalance.',
    ].join('\n'),
    stock_context: [
      'Konteks audit stok yang aman',
      '',
      'Saya pakai:',
      '1. STOCK_SOURCE_OF_TRUTH_REVIEW.md',
      `2. projects/${deps.projectSlug}/DRY_RUN_STOCK_AUDIT.md`,
      '3. agent-audit/module-flow-audit/STOCK_REPORT_ACCOUNTING_IMPACT.md',
      '4. hermes-mapping/mapping/CONFLICT_MATRIX.md',
      '5. hermes-mapping/mapping/PHASE_0_VERIFICATION.md',
      '',
      'Bisa jadi acuan untuk reasoning/planning, bukan final cutover otomatis.',
    ].join('\n'),
    safe_files: [
      'File aman dibaca default',
      '',
      '- hermes-mapping/mapping/AUTHORITY_ORDER.md',
      '- hermes-mapping/mapping/CONFLICT_MATRIX.md',
      '- hermes-mapping/mapping/HERMES_CONTEXT.md',
      '- hermes-mapping/mapping/INDEX.md',
      '- hermes-mapping/mapping/RETRIEVAL_ALLOWLIST.md',
      '- hermes-mapping/mapping/RETRIEVAL_GOVERNANCE.md',
      '- hermes-mapping/mapping/VERIFICATION.md',
      '',
      'Jangan default: archived, legacy snapshots, production/payment/security docs tanpa task relevan, dan raw 1089 MD sekaligus.',
    ].join('\n'),
    source_truth: [
      'Source of truth Hermes',
      '',
      '1. PM/Admin decision terbaru',
      '2. FINAL_DECISIONS.md / ADR accepted',
      '3. Locked final_decision contracts',
      '4. Verified code reality/live state',
      '5. Active verified docs',
      '',
      'Keputusan penting: TTL production 7 hari, Decimal(18,4), StockBalance source of truth, development-mode trial allowed.',
    ].join('\n'),
    tasks: [
      'Task aktif',
      '',
      'Telegram assistant:',
      ...deps.taskRowsFrom('## Telegram Assistant Tasks', 8).map((task) => `- ${task}`),
      '',
      `Project ${deps.projectSlug}:`,
      ...deps.taskRowsFrom(`## Project Tasks — ${deps.projectSlug}`, 8).map((task) => `- ${task}`),
      '',
      'Hermes internal:',
      ...deps.taskRowsFrom('## Hermes Internal Tasks', 5).map((task) => `- ${task}`),
    ].join('\n'),
    decisions: [
      'Decision queue',
      '',
      ...deps.tableRows(deps.readMemory('PM_DECISION_QUEUE.md')).slice(-8).map((cells) => `- ${cells[2]}: ${cells[4]} (${cells[5]})`),
    ].join('\n'),
    audit: [
      'Audit command terakhir',
      '',
      ...deps.tableRows(deps.readMemory('HERMES_COMMAND_AUDIT.md')).slice(-8).map((cells) => `- ${cells[0]}: ${cells[2]} ${cells[4]} (${cells[5]})`),
    ].join('\n'),
    risk: ['Risk utama', '', ...deps.activeRisks(8).map((risk) => `- ${risk}`)].join('\n'),
    brief: [
      'Brief Hermes',
      '',
      'Saya berfungsi sebagai PM assistant development-mode.',
      'Saya boleh merangkum, menunjukkan task/risk/source of truth, dan mencatat task/decision.',
      'Saya tidak boleh auto-execute high-risk change, raw RAG semua MD, Postgre raw import, atau stock cutover tanpa approval.',
    ].join('\n'),
    help: [
      'Saya bisa bantu sebagai asisten Hermes.',
      '',
      'Coba:',
      '/hermes apa yang harus saya lakukan sekarang',
      '/hermes cek readiness',
      '/hermes tampilkan task aktif',
      '/hermes cek decision queue',
      '/hermes cek audit terakhir',
      '/hermes cek stok tapi jangan ubah apa pun',
      '/brief all',
      '/hermes brief rbac',
      '/hermes brief payment',
      '/source stock',
      '/rag stock',
      '/curated stock',
      '/validate curated',
      '/readiness',
      '/validate all',
      '/validate rag',
      '/validate source',
      '/validate brief',
      '/validate projection',
      '/source all',
      '/policy <rencana aksi>',
      '/policy sources <rencana aksi>',
      '/policy plan <rencana aksi>',
      '/policy export <rencana aksi>',
      '/coverage',
      '/memory',
      '/memory <topic>',
      '/ask <pertanyaan natural>',
      '/ask ringkas <pertanyaan>',
      '/ask detail <pertanyaan>',
      '/hermes apakah cashier boleh delete role?',
      '/task low cek ulang dashboard Hermes',
    ].join('\n'),
    composer: 'Composer diaktifkan — full pipeline: architect → planner → executor → reviewer → audit. Kirim pertanyaanmu sekarang.',
  };
  return responses[intent].slice(0, 3900);
}
