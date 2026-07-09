import type { SearchHit } from '../search/search.js';
import { getCodeIndex, type CodeIndex } from '../search/code-index.js';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

/**
 * Stage 3 — MD <-> Code reconciliation for HIGH-RISK domains.
 *
 * Extracts simple claim tokens (role slugs, ScopeRole values, permission strings)
 * from the top retrieved MD evidence and cross-checks them against the live code
 * index. Produces a per-claim verdict so chat/dashboard can surface a status
 * badge instead of letting users trust MD blindly.
 *
 * Read-only. Best-effort. No source mutation.
 */

export type ReconcileVerdict = 'CONFIRMED_BY_CODE' | 'MD_ONLY_UNVERIFIED' | 'CONFLICT_MD_VS_CODE' | 'STALE' | 'NEEDS_EVIDENCE';

export type ReconcileClaim = {
  kind: 'role_slug' | 'permission' | 'scope_role' | 'schema_model';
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
  rbac: /\b(rbac|role|permission|scope|moduleaccess|cashier|owner|admin|kitchen|viewer|staff|superadmin)\b/i,
  tenant: /\b(tenant|branch|x-tenant-id|x-branch-id|isolation)\b/i,
  stock: /\b(stock|inventory|product\.stock|stockbalance|stockmovement)\b/i,
  payment: /\b(payment|refund|billing|invoice|gateway|paymentmethod)\b/i,
};

function loadHighRiskDomains(hermesRoot: string, projectSlug: string): Record<string, RegExp> {
  const profilePath = join(hermesRoot, 'projects', projectSlug, 'runtime', 'profile.json');
  if (!existsSync(profilePath)) return DEFAULT_HIGH_RISK_HINTS;
  try {
    const profile = JSON.parse(readFileSync(profilePath, 'utf8'));
    if (!profile.highRiskDomains || typeof profile.highRiskDomains !== 'object') return DEFAULT_HIGH_RISK_HINTS;
    const result: Record<string, RegExp> = {};
    for (const [domain, pattern] of Object.entries(profile.highRiskDomains)) {
      try { result[domain] = new RegExp(String(pattern), 'i'); } catch { /* skip invalid */ }
    }
    return Object.keys(result).length ? result : DEFAULT_HIGH_RISK_HINTS;
  } catch { return DEFAULT_HIGH_RISK_HINTS; }
}

export function classifyHighRisk(question: string, hermesRoot?: string, projectSlug?: string): HighRiskDomain | null {
  const hints = (hermesRoot && projectSlug) ? loadHighRiskDomains(hermesRoot, projectSlug) : DEFAULT_HIGH_RISK_HINTS;
  for (const dom of Object.keys(hints)) {
    if (hints[dom].test(question)) return dom;
  }
  return null;
}

const ROLE_SLUG_RE = /\b(superadmin|owner|admin|cashier|kitchen|staff|viewer|tenant_assistant)\b/gi;
const SCOPE_ROLE_RE = /\b(OWNER|ADMIN_BRANCH|CASHIER|KDS|SPV)\b/g;
const PERMISSION_RE = /\b([a-z][a-z0-9]+(?:_[a-z0-9]+)*\.(read|create|update|delete|manage|void|refund|export|approve|view|assign|process|cancel|close|open|print))\b/gi;

function extractClaims(hits: SearchHit[]): { roles: Map<string, Set<string>>; scopes: Map<string, Set<string>>; perms: Map<string, Set<string>> } {
  const roles = new Map<string, Set<string>>();
  const scopes = new Map<string, Set<string>>();
  const perms = new Map<string, Set<string>>();
  for (const hit of hits) {
    const text = hit.snippet || '';
    if (!text) continue;
    let m: RegExpExecArray | null;
    ROLE_SLUG_RE.lastIndex = 0;
    while ((m = ROLE_SLUG_RE.exec(text))) addClaim(roles, m[1].toLowerCase(), hit.path);
    SCOPE_ROLE_RE.lastIndex = 0;
    while ((m = SCOPE_ROLE_RE.exec(text))) addClaim(scopes, m[1], hit.path);
    PERMISSION_RE.lastIndex = 0;
    while ((m = PERMISSION_RE.exec(text))) addClaim(perms, m[1].toLowerCase(), hit.path);
  }
  return { roles, scopes, perms };
}

function addClaim(map: Map<string, Set<string>>, key: string, source: string) {
  if (!map.has(key)) map.set(key, new Set());
  map.get(key)!.add(source);
}

function judge(value: string, found: boolean, fromMd: string[], domain: HighRiskDomain, isPlanned: boolean): { verdict: ReconcileVerdict; reason: string } {
  if (value === 'tenant_assistant' && isPlanned) return { verdict: 'MD_ONLY_UNVERIFIED', reason: `${domain}: '${value}' is planned/spec — not yet in code (deferred or backlog).` };
  if (found) return { verdict: 'CONFIRMED_BY_CODE', reason: `${domain}: '${value}' present in code index` };
  if (isPlanned) return { verdict: 'MD_ONLY_UNVERIFIED', reason: `${domain}: '${value}' is planned/spec — not yet in code (deferred or backlog).` };
  return { verdict: 'CONFLICT_MD_VS_CODE', reason: `${domain}: '${value}' referenced in MD but missing from current code index.` };
}

const PLANNED_MARKERS = /\b(planned|backlog|deferred|spec|spesifikasi|design|desain|tenant_assistant|c-?\d{3})\b/i;

export function reconcileHighRisk(input: {
  question: string;
  hits: SearchHit[];
  monorepoRoot: string;
  hermesRoot?: string;
  projectSlug?: string;
}): ReconcileSummary {
  const domain = classifyHighRisk(input.question, input.hermesRoot, input.projectSlug);
  if (!domain) return { domain: 'general', applies: false, claims: [], status: 'no_claims', oneLine: '' };
  const code: CodeIndex = getCodeIndex(input.monorepoRoot);
  if (!code.symbols.length) return { domain, applies: true, claims: [], status: 'no_claims', oneLine: 'Status: kode index belum tersedia — verifikasi tertunda.' };
  const { roles, scopes, perms } = extractClaims(input.hits);
  const claims: ReconcileClaim[] = [];
  const isPlanned = (value: string, sources: Set<string>) => value === 'tenant_assistant' || [...sources].some((s) => PLANNED_MARKERS.test(s)) || PLANNED_MARKERS.test(input.question);
  for (const [value, sources] of roles) {
    const found = (code.byKind.get('role_slug') ?? new Set<string>()).has(value);
    const planned = isPlanned(value, sources);
    const j = judge(value, found, [...sources], domain, planned);
    claims.push({ kind: 'role_slug', value, fromMd: [...sources], ...j });
  }
  for (const [value, sources] of scopes) {
    const found = (code.byKind.get('scope_role') ?? new Set<string>()).has(value);
    const planned = isPlanned(value, sources);
    const j = judge(value, found, [...sources], domain, planned);
    claims.push({ kind: 'scope_role', value, fromMd: [...sources], ...j });
  }
  for (const [value, sources] of perms) {
    const found = (code.byKind.get('permission') ?? new Set<string>()).has(value);
    const planned = isPlanned(value, sources);
    const j = judge(value, found, [...sources], domain, planned);
    claims.push({ kind: 'permission', value, fromMd: [...sources], ...j });
  }
  if (!claims.length) return { domain, applies: true, claims, status: 'no_claims', oneLine: '' };
  let conf = 0; let unv = 0; let conflict = 0;
  for (const c of claims) {
    if (c.verdict === 'CONFIRMED_BY_CODE') conf += 1;
    else if (c.verdict === 'CONFLICT_MD_VS_CODE') conflict += 1;
    else unv += 1;
  }
  let status: ReconcileSummary['status'];
  if (conflict > 0) status = 'has_conflict';
  else if (conf > 0 && unv === 0) status = 'all_confirmed';
  else if (conf === 0 && unv > 0) status = 'unverified';
  else status = 'mixed';
  const oneLine = formatOneLine(domain, conf, unv, conflict);
  return { domain, applies: true, claims, status, oneLine };
}

function formatOneLine(domain: HighRiskDomain, conf: number, unv: number, conflict: number): string {
  if (conflict > 0) return `Status: ✗ konflik MD vs kode (${domain}, ${conflict} klaim) — perlu PM review`;
  if (conf > 0 && unv === 0) return `Status: ✓ dikonfirmasi kode (${domain}, ${conf} klaim cocok)`;
  if (conf > 0 && unv > 0) return `Status: ⚠ campuran (${domain}, ${conf} cocok, ${unv} belum diverifikasi)`;
  if (conf === 0 && unv > 0) return `Status: ⚠ klaim MD belum diverifikasi (${domain}, ${unv} klaim)`;
  return '';
}

export function formatReconcileDetail(summary: ReconcileSummary, limit = 8): string {
  if (!summary.applies || !summary.claims.length) return '';
  const lines: string[] = ['Verifikasi MD vs kode (high-risk domain ' + summary.domain + '):'];
  for (const c of summary.claims.slice(0, limit)) {
    const sym = c.verdict === 'CONFIRMED_BY_CODE' ? '✓' : c.verdict === 'CONFLICT_MD_VS_CODE' ? '✗' : '⚠';
    lines.push(`- ${sym} ${c.kind}=${c.value} → ${c.verdict} (${c.fromMd[0] ?? ''})`);
  }
  if (summary.claims.length > limit) lines.push(`- ... ${summary.claims.length - limit} klaim lain disembunyikan`);
  return lines.join('\n');
}
