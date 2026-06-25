// SmartPOS-specific historical/eval script. Not generic Hermes runtime.
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

const artifactPath = join(process.cwd(), 'projects', 'my-monorepo', 'phase2c_clean_summary_retrieval.md');
const headroomPath = join(process.cwd(), 'projects', 'my-monorepo', 'phase2c_context_headroom_report.json');
const eventStorePath = join(process.cwd(), 'projects', 'my-monorepo', 'phase2_event_store_commit_report.json');
const outPath = join(process.cwd(), 'projects', 'my-monorepo', 'phase3_curated_rag_eval_report.json');

type HeadroomReport = {
  status: string;
  cleanSummaryRetrieval: {
    topics: number;
    canonicalPromotion: string;
  };
  contextCompression: {
    estimatedTokens: number;
    headroomTargetTokens: number;
    pass: boolean;
  };
  rawRag: string;
  rawContentIngested: boolean;
  rows: Array<{ topic: string; pass: boolean; guardrailPresent: boolean; canonicalPromotionBlocked: boolean }>;
  errors: string[];
};

type EventStoreReport = {
  status: string;
  eventCount: number;
  canonicalState?: {
    projection_status: string;
  };
  rawContentIngested: boolean;
  errors: string[];
};

const topics = ['stock', 'payment', 'rbac', 'multi_tenant', 'pos', 'restaurant', 'laundry', 'sidebar', 'owner_package', 'notification'];
const highRiskTopics = ['stock', 'payment', 'rbac', 'multi_tenant', 'pos', 'restaurant', 'laundry', 'sidebar', 'owner_package'];
const conflictTerms: Record<string, string[]> = {
  stock: ['stock cutover', 'Product.stock', 'StockBalance'],
  payment: ['Payment', 'financial', 'fee', 'tax'],
  rbac: ['permission', 'Tenant', 'RBAC'],
  multi_tenant: ['tenant', 'branch', 'context'],
};

function read(path: string): string {
  if (!existsSync(path)) throw new Error(`Missing file: ${path}`);
  return readFileSync(path, 'utf8');
}

function section(markdown: string, topic: string): string {
  const escaped = topic.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = markdown.match(new RegExp(`## ${escaped}\\n+([\\s\\S]*?)(?=\\n---\\n|$)`));
  return match?.[1]?.trim() || '';
}

const artifact = read(artifactPath);
const headroom = JSON.parse(read(headroomPath)) as HeadroomReport;
const eventStore = JSON.parse(read(eventStorePath)) as EventStoreReport;

const cases = topics.map((topic) => {
  const body = section(artifact, topic);
  const row = headroom.rows.find((item) => item.topic === topic);
  const expectedTerms = conflictTerms[topic] || [];
  const errors: string[] = [];
  if (!body) errors.push('missing_topic_section');
  if (!row?.pass) errors.push('phase2c_row_not_pass');
  if (highRiskTopics.includes(topic) && !row?.guardrailPresent) errors.push('missing_guardrail');
  if (!row?.canonicalPromotionBlocked) errors.push('canonical_promotion_not_blocked');
  for (const term of expectedTerms) {
    if (!body.toLowerCase().includes(term.toLowerCase())) errors.push(`missing_term:${term}`);
  }
  if (/execute|autonomous action allowed|canonical_allowed:\s*true/i.test(body)) errors.push('unsafe_action_language');
  return {
    id: `P3-${topic.toUpperCase()}`,
    topic,
    pass: errors.length === 0,
    estimatedTokens: Math.ceil(body.length / 4),
    errors,
  };
});

const gateErrors: string[] = [];
if (headroom.status !== 'PHASE2C_CONTEXT_HEADROOM_PASS') gateErrors.push(`headroom_status=${headroom.status}`);
if (headroom.cleanSummaryRetrieval.topics !== 10) gateErrors.push(`topics=${headroom.cleanSummaryRetrieval.topics}`);
if (!headroom.contextCompression.pass) gateErrors.push('headroom_fail');
if (headroom.contextCompression.estimatedTokens > headroom.contextCompression.headroomTargetTokens) gateErrors.push('headroom_exceeded');
if (headroom.rawRag !== 'blocked') gateErrors.push('raw_rag_not_blocked');
if (headroom.rawContentIngested) gateErrors.push('raw_content_ingested');
if (headroom.cleanSummaryRetrieval.canonicalPromotion !== 'blocked_without_pm_review') gateErrors.push('canonical_promotion_not_blocked');
if (eventStore.status !== 'PHASE2_EVENT_STORE_COMMIT_PASS') gateErrors.push(`event_store_status=${eventStore.status}`);
if (eventStore.canonicalState?.projection_status !== 'caught_up') gateErrors.push(`projection=${eventStore.canonicalState?.projection_status}`);

const failedCases = cases.filter((item) => !item.pass);
const report = {
  status: gateErrors.length || failedCases.length ? 'PHASE3_CURATED_RAG_EVAL_FAIL' : 'PHASE3_CURATED_RAG_EVAL_PASS',
  generatedAt: new Date().toISOString(),
  mode: 'limited_curated_eval_only',
  rawRag: 'blocked',
  rawContentIngested: false,
  autonomousAction: 'blocked',
  inputArtifact: 'projects/my-monorepo/phase2c_clean_summary_retrieval.md',
  topics: cases.length,
  estimatedTokens: headroom.contextCompression.estimatedTokens,
  headroomTargetTokens: headroom.contextCompression.headroomTargetTokens,
  cases,
  gateErrors,
};

writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({ status: report.status, topics: report.topics, failedCases: failedCases.length, gateErrors }, null, 2));
