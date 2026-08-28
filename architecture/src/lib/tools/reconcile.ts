import type { SearchHit } from '../search/search.js';
import { getCodeIndex } from '../search/code-index.js';

export type ReconcileVerdict = 'CONFIRMED_BY_CODE' | 'MD_ONLY_UNVERIFIED' | 'CONFLICT_MD_VS_CODE';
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

/**
 * Fixed high-risk vocabulary. These patterns are authored literals, never built
 * from project or caller data. Frozen because the table is module-level shared
 * state: a mutable object would let any importer add, drop, or repoint a domain
 * and silently re-classify every later question in the process. Iteration order
 * is the declaration order above, which is what makes `classifyHighRisk`
 * deterministic for a question matching more than one domain.
 */
type FixedMatcher = Readonly<{ test(value: string): boolean }>;

const DEFAULT_HIGH_RISK_HINTS: Readonly<Record<string, FixedMatcher>> = Object.freeze(Object.fromEntries(Object.entries({
  authorization: /\b(auth|authorization|permission|role|scope|guard)\b/i,
  isolation: /\b(isolation|boundary|cross[- ]context|multi[- ]tenant)\b/i,
  data: /\b(schema|migration|cutover)\b/i,
  notification: /\b(notification|webhook|pii|secret)\b/i,
}).map(([domain, pattern]) => [domain, Object.freeze({ test: (value: string) => pattern.test(value) })])));

export function classifyHighRisk(question: string): HighRiskDomain | null {
  for (const [domain, pattern] of Object.entries(DEFAULT_HIGH_RISK_HINTS)) {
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
}): ReconcileSummary {
  const domain = classifyHighRisk(input.question);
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
