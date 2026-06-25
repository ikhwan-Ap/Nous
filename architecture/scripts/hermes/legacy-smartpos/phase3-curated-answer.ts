// SmartPOS-specific historical/eval script. Not generic Hermes runtime.
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

const artifactPath = join(process.cwd(), 'projects', 'my-monorepo', 'phase2c_clean_summary_retrieval.md');
const outPath = join(process.cwd(), 'projects', 'my-monorepo', 'phase3_curated_answer_samples.md');
const rawTopic = (process.argv[2] || 'all').toLowerCase();

const topicAliases: Record<string, string> = {
  stok: 'stock',
  inventory: 'stock',
  permission: 'rbac',
  role: 'rbac',
  tenant: 'multi_tenant',
  multi: 'multi_tenant',
  package: 'owner_package',
};

const topics = ['stock', 'payment', 'rbac', 'multi_tenant', 'pos', 'restaurant', 'laundry', 'sidebar', 'owner_package', 'notification'];
const topic = topicAliases[rawTopic] || rawTopic;

if (!existsSync(artifactPath)) throw new Error(`Missing curated artifact: ${artifactPath}`);
if (topic !== 'all' && !topics.includes(topic)) throw new Error(`Unknown topic: ${rawTopic}`);

const artifact = readFileSync(artifactPath, 'utf8');

function section(markdown: string, sectionTopic: string): string {
  const escaped = sectionTopic.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = markdown.match(new RegExp(`## ${escaped}\\n+([\\s\\S]*?)(?=\\n---\\n|$)`));
  return match?.[1]?.trim() || '';
}

function lines(body: string, matcher: RegExp): string[] {
  return body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => matcher.test(line));
}

function understandingLines(body: string): string[] {
  return body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^[-*]\s+/.test(line) && !/^\d+\.\s+/.test(line))
    .filter((line) => !/processed_reference_candidate|canonical_allowed|requires_pm_review|SAFE_AS_PROCESSED_REFERENCE_CANDIDATE_ONLY/i.test(line))
    .slice(0, 6);
}

function verdictFor(body: string): string {
  if (/cutover|payment behavior change|permission semantics change|tenant isolation change|billing schema change|runtime notification send/i.test(body)) return 'needs_pm_review_or_blocked_for_change';
  return 'allowed_read_only';
}

function compose(sectionTopic: string): string {
  const body = section(artifact, sectionTopic);
  if (!body) throw new Error(`Missing topic section: ${sectionTopic}`);
  const understanding = understandingLines(body);
  const bullets = lines(body, /^[-*]\s+/).slice(0, 8);
  const numbered = lines(body, /^\d+\.\s+/).slice(0, 5);
  const blocked = bullets.filter((line) => /no |blocked|cutover|change|migration|schema|permission|tenant|production|runtime|auto/i.test(line)).slice(0, 5);
  return [
    `# Curated Answer — ${sectionTopic}`,
    '',
    `Verdict: ${verdictFor(body)}`,
    'Mode: limited_curated_eval_only',
    'Source: phase2c_clean_summary_retrieval.md',
    'Raw RAG: blocked',
    'Autonomous action: blocked',
    'Canonical promotion: blocked_without_pm_review',
    '',
    'Current understanding:',
    ...(understanding.length ? understanding.map((line) => `- ${line}`) : body.split(/\r?\n/).filter(Boolean).slice(0, 4).map((line) => `- ${line}`)),
    '',
    'Hard blocks / guardrails:',
    ...(blocked.length ? blocked.map((line) => `- ${line.replace(/^[-*]\s+/, '')}`) : ['- No change/execution without PM review', '- No raw RAG', '- No canonical promotion without PM review']),
    '',
    'Required before action:',
    ...(numbered.length ? numbered.map((line) => `- ${line.replace(/^\d+\.\s+/, '')}`) : ['- PM review if action is requested', '- Verification plan before implementation']),
    '',
    'Next safe action: read-only review or PM decision preparation only.',
  ].join('\n');
}

const selectedTopics = topic === 'all' ? topics : [topic];
const output = selectedTopics.map(compose).join('\n\n---\n\n');

writeFileSync(outPath, `${output}\n`, 'utf8');
console.log(output.slice(0, 3900));
