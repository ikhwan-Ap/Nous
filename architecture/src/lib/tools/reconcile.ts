import type { SearchHit } from '../search/search.js';
import { getCodeIndex } from '../search/code-index.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type ReconcileVerdict = 'CONFIRMED_BY_CODE' | 'MD_ONLY_UNVERIFIED' | 'CONFLICT_MD_VS_CODE' | 'STALE' | 'NEEDS_EVIDENCE';
export type ReconcileClaim = {
  kind: 'permission';
  value: string;
  fromMd: string[];
  verdict: ReconcileVerdict;
  reason: string;
};
export type ReconcileSummary = {
  domain: string;
  applies: boolean;
  claims: ReconcileClaim[];
  status: 'all_confirmed' | 'mixed' | 'unverified' | 'has_conflict' | 'no_claims';
  oneLine: string;
};
export type HighRiskDomain = string;

const DEFAULT_HIGH_RISK_HINTS: Record<string, RegExp> = {
  authorization: /\b(auth|authorization|permission|role|scope|guard)\b/i,
  isolation: /\b(isolation|boundary|cross[- ]context|multi[- ]tenant)\b/i,
  data: /\b(schema|migration|cutover)\b/i,
  notification: /\b(notification|webhook|pii|secret)\b/i,
};

function highRiskDomains(nousRoot?: string, projectSlug?: string): Record<string, RegExp> {
  if (!nousRoot || !projectSlug) return DEFAULT_HIGH_RISK_HINTS;
  const profilePath = join(nousRoot, 'projects', projectSlug, 'runtime', 'profile.json');
  if (!existsSync(profilePath)) return DEFAULT_HIGH_RISK_HINTS;
  try {
    const configured = JSON.parse(readFileSync(profilePath, 'utf8')).highRiskDomains;
    if (!configured || typeof configured !== 'object') return DEFAULT_HIGH_RISK_HINTS;
    const result: Record<string, RegExp> = {};
    for (const [domain, pattern] of Object.entries(configured)) {
      try { result[domain] = new RegExp(String(pattern), 'i'); } catch { /* invalid project rule */ }
    }
    return Object.keys(result).length ? result : DEFAULT_HIGH_RISK_HINTS;
  } catch {
    return DEFAULT_HIGH_RISK_HINTS;
  }
}

export function classifyHighRisk(question: string, nousRoot?: string, projectSlug?: string): HighRiskDomain | null {
  for (const [domain, pattern] of Object.entries(highRiskDomains(nousRoot, projectSlug))) {
    if (pattern.test(question)) return domain;
  }
  return null;
}

const PERMISSION_RE = /\b([a-z][a-z0-9]+(?:_[a-z0-9]+)*\.(?:read|create|update|delete|manage|export|approve|view|assign|process|cancel|close|open|print))\b/gi;
const PLANNED_RE = /\b(planned|backlog|deferred|spec|design|rencana)\b/i;

export function reconcileHighRisk(input: {
  question: string;
  hits: SearchHit[];
  monorepoRoot: string;
  nousRoot?: string;
  projectSlug?: string;
}): ReconcileSummary {
  const domain = classifyHighRisk(input.question, input.nousRoot, input.projectSlug);
  if (!domain) return { domain: 'general', applies: false, claims: [], status: 'no_claims', oneLine: '' };

  const code = getCodeIndex(input.monorepoRoot);
  if (!code.symbols.length) return { domain, applies: true, claims: [], status: 'no_claims', oneLine: 'Status: code index unavailable.' };

  const foundPermissions = code.byKind.get('permission') ?? new Set<string>();
  const sources = new Map<string, Set<string>>();
  for (const hit of input.hits) {
    let match: RegExpExecArray | null;
    PERMISSION_RE.lastIndex = 0;
    while ((match = PERMISSION_RE.exec(hit.snippet || ''))) {
      const value = match[1].toLowerCase();
      if (!sources.has(value)) sources.set(value, new Set());
      sources.get(value)!.add(hit.path);
    }
  }

  const claims: ReconcileClaim[] = [...sources].map(([value, paths]) => {
    const fromMd = [...paths];
    if (foundPermissions.has(value)) return { kind: 'permission', value, fromMd, verdict: 'CONFIRMED_BY_CODE', reason: `${value} exists in the current code index.` };
    if (PLANNED_RE.test(input.question) || fromMd.some((source) => PLANNED_RE.test(source))) {
      return { kind: 'permission', value, fromMd, verdict: 'MD_ONLY_UNVERIFIED', reason: `${value} is described as planned.` };
    }
    return { kind: 'permission', value, fromMd, verdict: 'CONFLICT_MD_VS_CODE', reason: `${value} is absent from the current code index.` };
  });

  if (!claims.length) return { domain, applies: true, claims, status: 'no_claims', oneLine: '' };
  const confirmed = claims.filter((claim) => claim.verdict === 'CONFIRMED_BY_CODE').length;
  const conflicts = claims.filter((claim) => claim.verdict === 'CONFLICT_MD_VS_CODE').length;
  const unverified = claims.length - confirmed - conflicts;
  const status: ReconcileSummary['status'] = conflicts
    ? 'has_conflict'
    : confirmed === claims.length
      ? 'all_confirmed'
      : confirmed
        ? 'mixed'
        : 'unverified';
  const oneLine = conflicts
    ? `Status: ${conflicts} documentation claim(s) conflict with current code.`
    : `Status: ${confirmed} confirmed, ${unverified} unverified.`;
  return { domain, applies: true, claims, status, oneLine };
}

export function formatReconcileDetail(summary: ReconcileSummary, limit = 8): string {
  if (!summary.applies || !summary.claims.length) return '';
  const lines = [`Documentation vs code (${summary.domain}):`];
  for (const claim of summary.claims.slice(0, limit)) lines.push(`- ${claim.kind}=${claim.value} → ${claim.verdict}`);
  if (summary.claims.length > limit) lines.push(`- ... ${summary.claims.length - limit} more`);
  return lines.join('\n');
}
