// Tier 2.9: generic scanner-report surface for the Hermes v2 dashboard.
//
// Reads pre-existing scan artifacts from <projectRoot>/scripts/reports/*.json
// and normalises them to a single shape so the dashboard can list runs and
// surface findings without per-project parsing logic. Read-only — does NOT
// run scanners; that stays in each project's own toolchain.
//
// Supported input shapes (auto-detected):
//   1. { scanner, counts, severity, findings: [{ file, line, severity, ... }] }
//      e.g. rbac-event-gate, rbac-fetch-necessity
//   2. { results: [{ route, violations: [{ severity, issue, ... }] }],
//        critical, low, pages_with_violations }
//      e.g. role-contract, role-access-matrix, superadmin-menu-boundary
//   3. anything else → exposed as raw with a warning, not crashed.

import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { basename, join } from 'path';
import { projectRoot } from '../core/domain.js';

export interface ScannerSummary {
  id: string;             // file basename without .json
  name: string;           // human label derived from id
  reportPath: string;     // absolute path
  builtAt: string;        // ISO mtime of the report file
  ageHours: number;       // hours since mtime
  shape: 'flat-findings' | 'route-violations' | 'unknown';
  totals: {
    findings: number;
    critical: number;
    high: number;
    medium: number;
    low: number;
    info: number;
  };
}

export interface ScannerFinding {
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info' | 'unknown';
  category?: string;      // scanner kind / issue type
  file?: string;
  line?: number;
  route?: string;
  message?: string;
  raw: Record<string, unknown>;
}

export interface ScannerDetail {
  summary: ScannerSummary;
  findings: ScannerFinding[];
  truncated: boolean;     // true when capped by limit
}

const SCANNER_ID_HINTS = [
  /-scanner-report\.json$/i,
  /-scanner\.report\.json$/i,
  /^role-/, /^rbac-/, /^page-runtime-/, /^superadmin-/,
  /-boundary-report\.json$/i,
  /-matrix-(report|aggregate)\.json$/i,
  /-audit\.json$/i, // app-split-module-audit, cross-role-gap-audit
  /-boundary-graph\.json$/i,
];

const SCANNER_ID_BLOCKS = [
  /^advisor-/, /^option-[ab]-/, /^owner-audit-.*\.advisor\.json$/i,
  /-advisor\.json$/i, /-payload(-\d+)?\.json$/i, /-submit\.json$/i,
];

function looksLikeScanner(name: string): boolean {
  if (SCANNER_ID_BLOCKS.some((re) => re.test(name))) return false;
  return SCANNER_ID_HINTS.some((re) => re.test(name));
}

function reportsDir(slug: string): string | null {
  const root = projectRoot(slug);
  if (!root) return null;
  const dir = join(root, 'scripts', 'reports');
  return existsSync(dir) ? dir : null;
}

function normaliseSeverity(raw: unknown): ScannerFinding['severity'] {
  if (typeof raw !== 'string') return 'unknown';
  const s = raw.trim().toUpperCase();
  if (s === 'CRITICAL') return 'critical';
  if (s === 'HIGH' || s === 'ERROR') return 'high';
  if (s === 'MEDIUM' || s === 'WARN' || s === 'WARNING') return 'medium';
  if (s === 'LOW') return 'low';
  if (s === 'OK' || s === 'INFO' || s === 'NOTICE') return 'info';
  return 'unknown';
}

function safeRead(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function toScanners(shape: string, parsed: Record<string, unknown>): ScannerFinding[] {
  if (shape === 'flat-findings') {
    const arr = Array.isArray(parsed.findings) ? (parsed.findings as Record<string, unknown>[]) : [];
    return arr.map((f) => ({
      severity: normaliseSeverity(f.severity ?? f.level),
      category: typeof f.scanner === 'string' ? f.scanner : (typeof f.issue === 'string' ? f.issue : (typeof f.eventKind === 'string' ? f.eventKind : undefined)),
      file: typeof f.file === 'string' ? f.file : undefined,
      line: typeof f.line === 'number' ? f.line : undefined,
      route: typeof f.route === 'string' ? f.route : undefined,
      message: typeof f.message === 'string' ? f.message : (typeof f.note === 'string' ? f.note : undefined),
      raw: f,
    }));
  }
  if (shape === 'route-violations') {
    const arr = Array.isArray(parsed.results) ? (parsed.results as Record<string, unknown>[]) : [];
    const out: ScannerFinding[] = [];
    for (const row of arr) {
      const route = typeof row.route === 'string' ? row.route : undefined;
      const violations = Array.isArray(row.violations) ? (row.violations as Record<string, unknown>[]) : [];
      if (violations.length === 0) continue;
      for (const v of violations) {
        out.push({
          severity: normaliseSeverity(v.severity),
          category: typeof v.issue === 'string' ? v.issue : undefined,
          file: typeof v.file === 'string' ? v.file : undefined,
          line: typeof v.line === 'number' ? v.line : undefined,
          route,
          message: typeof v.message === 'string' ? v.message : undefined,
          raw: { ...v, _route: route },
        });
      }
    }
    return out;
  }
  return [];
}

function detectShape(parsed: Record<string, unknown>): ScannerSummary['shape'] {
  if (Array.isArray(parsed.findings)) return 'flat-findings';
  if (Array.isArray(parsed.results)) return 'route-violations';
  return 'unknown';
}

function computeTotals(findings: ScannerFinding[], parsedHints: Record<string, unknown>): ScannerSummary['totals'] {
  // Prefer scanner-supplied totals when present (more accurate than recount).
  const sev = (parsedHints.severity ?? {}) as Record<string, unknown>;
  const num = (k: string): number => {
    const v = sev[k];
    return typeof v === 'number' ? v : 0;
  };
  const fromHints = num('CRITICAL') + num('HIGH') + num('MEDIUM') + num('LOW') + num('INFO');
  if (fromHints > 0) {
    return {
      findings: findings.length || fromHints,
      critical: num('CRITICAL'),
      high: num('HIGH'),
      medium: num('MEDIUM'),
      low: num('LOW'),
      info: num('INFO') + num('OK'),
    };
  }
  // Recount from findings (or top-level critical/low for route-violations shape).
  const tally = { findings: findings.length, critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const f of findings) {
    if (f.severity === 'critical') tally.critical++;
    else if (f.severity === 'high') tally.high++;
    else if (f.severity === 'medium') tally.medium++;
    else if (f.severity === 'low') tally.low++;
    else if (f.severity === 'info') tally.info++;
  }
  // Backfill from top-level when findings array was empty (shape unknown / scanner-aggregate).
  if (tally.findings === 0) {
    if (typeof parsedHints.critical === 'number') tally.critical = parsedHints.critical as number;
    if (typeof parsedHints.low === 'number') tally.low = parsedHints.low as number;
    tally.findings = tally.critical + tally.high + tally.medium + tally.low + tally.info;
  }
  return tally;
}

export function listScannerReports(slug: string): ScannerSummary[] {
  const dir = reportsDir(slug);
  if (!dir) return [];
  const entries = readdirSync(dir);
  const out: ScannerSummary[] = [];
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue;
    if (!looksLikeScanner(entry)) continue;
    const reportPath = join(dir, entry);
    let stats: ReturnType<typeof statSync>;
    try {
      stats = statSync(reportPath);
    } catch {
      continue;
    }
    const parsed = safeRead(reportPath) as Record<string, unknown> | null;
    if (!parsed) continue;
    const shape = detectShape(parsed);
    const findings = toScanners(shape, parsed);
    const totals = computeTotals(findings, parsed);
    const id = entry.replace(/\.json$/, '');
    out.push({
      id,
      name: id.replace(/-/g, ' ').replace(/\breport\b/i, '').trim(),
      reportPath,
      builtAt: stats.mtime.toISOString(),
      ageHours: Math.round((Date.now() - stats.mtime.getTime()) / 3_600_000 * 10) / 10,
      shape,
      totals,
    });
  }
  // Surface highest-severity scanners first, then most recent.
  out.sort((a, b) => {
    const sevA = a.totals.critical * 1e6 + a.totals.high * 1e4 + a.totals.medium * 100 + a.totals.low;
    const sevB = b.totals.critical * 1e6 + b.totals.high * 1e4 + b.totals.medium * 100 + b.totals.low;
    if (sevA !== sevB) return sevB - sevA;
    return Date.parse(b.builtAt) - Date.parse(a.builtAt);
  });
  return out;
}

export function readScannerDetail(
  slug: string,
  scannerId: string,
  opts?: { limit?: number; severity?: ScannerFinding['severity'] | 'any' },
): ScannerDetail | null {
  const dir = reportsDir(slug);
  if (!dir) return null;
  // Whitelist: id must look like a scanner artifact and resolve into reportsDir.
  if (!/^[a-z0-9._-]+$/i.test(scannerId)) return null;
  const reportPath = join(dir, scannerId + '.json');
  if (!existsSync(reportPath)) return null;
  const stats = statSync(reportPath);
  const parsed = safeRead(reportPath) as Record<string, unknown> | null;
  if (!parsed) return null;
  const shape = detectShape(parsed);
  let findings = toScanners(shape, parsed);
  if (opts?.severity && opts.severity !== 'any') {
    findings = findings.filter((f) => f.severity === opts.severity);
  }
  const limit = Math.max(1, Math.min(opts?.limit ?? 200, 1000));
  const truncated = findings.length > limit;
  if (truncated) findings = findings.slice(0, limit);
  const totals = computeTotals(findings, parsed);
  return {
    summary: {
      id: scannerId,
      name: scannerId.replace(/-/g, ' ').replace(/\breport\b/i, '').trim(),
      reportPath,
      builtAt: stats.mtime.toISOString(),
      ageHours: Math.round((Date.now() - stats.mtime.getTime()) / 3_600_000 * 10) / 10,
      shape,
      totals,
    },
    findings,
    truncated,
  };
}

export function basenameForId(p: string): string {
  return basename(p);
}
