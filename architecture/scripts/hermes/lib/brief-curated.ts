export type BriefFlowConfig = Record<string, { label: string; file: string }>;

export type BriefCuratedDeps = {
  readMemory: (relativePath: string) => string;
  flowBriefs: BriefFlowConfig;
  flowFromText: (text: string) => string | null;
  metadataSource: (flow: string) => Promise<string | null>;
};

export function blockFromBrief(brief: string, heading: string): string {
  const match = brief.match(new RegExp(`${heading}\\n\\n` + '```txt\\n([\\s\\S]*?)\\n```'));
  return match?.[1]?.trim() || '';
}

export function briefTopicList(flowBriefs: BriefFlowConfig): string {
  return [
    'Brief topics tersedia',
    '',
    ...Object.entries(flowBriefs).map(([key, config]) => `- ${key}: ${config.label}`),
    '',
    'Format:',
    '/brief rbac',
    '/brief payment',
    '/hermes brief stock',
  ].join('\n');
}

export async function compactBrief(flow: string, deps: BriefCuratedDeps): Promise<string> {
  const config = deps.flowBriefs[flow];
  const brief = deps.readMemory(config.file);
  const verdict = blockFromBrief(brief, '## Verdict Rules');
  const understanding = blockFromBrief(brief, '## Current Understanding');
  const blocks = blockFromBrief(brief, '## Hard Blocks');
  const metadata = await deps.metadataSource(flow);
  return [
    `Brief ${config.label}`,
    '',
    understanding || 'Belum ada ringkasan.',
    '',
    'Verdict rules:',
    verdict || 'read-only only',
    '',
    'Hard blocks:',
    blocks || 'high-risk action tetap PM-gated',
    '',
    metadata ? metadata.split('\n').slice(2, -2).join('\n') : '',
    metadata ? '' : '',
    `Source: ${config.file}`,
  ].filter((line) => line !== '').join('\n').slice(0, 3900);
}

export function curatedTopicList(flowBriefs: BriefFlowConfig): string {
  return [
    'Curated topics tersedia',
    '',
    ...Object.entries(flowBriefs).map(([key, config]) => `- ${key}: ${config.label}`),
    '',
    'Format:',
    '/curated stock',
    '/curated payment',
    '/curated all',
  ].join('\n');
}

function curatedSection(flow: string, readMemory: (relativePath: string) => string): string | null {
  const samples = readMemory('projects/my-monorepo/phase3_curated_answer_samples.md');
  if (samples.endsWith('not found')) return null;
  const escaped = flow.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = samples.match(new RegExp(`# Curated Answer . ${escaped}\\n+([\\s\\S]*?)(?=\\n---\\n|$)`, 'i'));
  return match ? `# Curated Answer — ${flow}\n\n${match[1].trim()}` : null;
}

export function curatedAnswer(text: string, deps: BriefCuratedDeps): string | null {
  if (/validate\s+curated|curated\s+validate|cek\s+curated|cek\s+kurasi/i.test(text)) return null;
  if (!/curated|kurasi|curated rag/i.test(text)) return null;
  if (/^\s*(\/curated(?:@\w+)?|curated|kurasi)?\s*(all|list|daftar|topics?)?\s*$/i.test(text)) return curatedTopicList(deps.flowBriefs);
  const flow = deps.flowFromText(text);
  if (!flow) return curatedTopicList(deps.flowBriefs);
  const answer = curatedSection(flow, deps.readMemory);
  if (!answer) return 'Curated answer unavailable. Run npm run phase3:curated:answer -- all first.';
  return answer.slice(0, 3900);
}

export function validateCurated(readMemory: (relativePath: string) => string): string {
  const raw = readMemory('projects/my-monorepo/phase3_curated_answer_eval_report.json');
  if (raw.endsWith('not found')) return 'Validate curated\n\nVerdict: FAIL\nReason: phase3_curated_answer_eval_report.json not found';
  let report: { status?: string; topics?: number; errors?: string[]; rawRag?: string; autonomousAction?: string; canonicalPromotion?: string };
  try { report = JSON.parse(raw); } catch { return 'Validate curated\n\nVerdict: FAIL\nReason: malformed JSON in eval report'; }
  const pass = report.status === 'PHASE3_CURATED_ANSWER_EVAL_PASS' && report.topics === 10 && !report.errors?.length;
  return [
    'Validate curated',
    '',
    `Verdict: ${pass ? 'PASS' : 'FAIL'}`,
    `topics: ${report.topics || 0}/10`,
    `raw RAG: ${report.rawRag || 'blocked'}`,
    `autonomous action: ${report.autonomousAction || 'blocked'}`,
    `canonical promotion: ${report.canonicalPromotion || 'blocked_without_pm_review'}`,
    `errors: ${report.errors?.join(', ') || 'none'}`,
  ].join('\n');
}
