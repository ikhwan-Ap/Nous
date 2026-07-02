// A4 — Risk Heuristic Fallback
// Detects sensitive domains in unknown paths using regex patterns.
// Never treats unknown sensitive path as low-risk.

export interface RiskHeuristicRule {
  domain: string;
  riskLevel: 'medium' | 'high' | 'critical';
  policyGate: string;
  patterns: RegExp[];
  pathPatterns: RegExp[];
}

export interface RiskAssessment {
  domain: string | null;
  riskLevel: string | null;
  policyGate: string | null;
  reason: string;
}

export interface UnknownSensitiveTag {
  path: string;
  tag: string;
  domain: string;
  riskLevel: string;
  policyGate: string;
}

export const RISK_HEURISTICS: RiskHeuristicRule[] = [
  {
    domain: 'rbac',
    riskLevel: 'high',
    policyGate: 'P-005',
    patterns: [/\b(rbac|auth|permission|policy|scope|guard|role|authorize|authentication)\b/i],
    pathPatterns: [/(?:auth|rbac|permission|role|guard|authenticate)/i],
  },
  {
    domain: 'tenant',
    riskLevel: 'critical',
    policyGate: 'P-004',
    patterns: [/\b(tenant|branch|isolation|context|scopeassignment|multitenant|cross-tenant|tenantid|branchid)\b/i],
    pathPatterns: [/(?:tenant|branch|isolation|scope|multitenant)/i],
  },
  {
    domain: 'payment',
    riskLevel: 'high',
    policyGate: 'P-007',
    patterns: [/\b(payment|billing|tax|fee|refund|invoice|gateway|subscription|plan|addon|entitlement|charge|pricing)\b/i],
    pathPatterns: [/(?:payment|billing|tax|fee|refund|invoice|subscription|pricing|charge)/i],
  },
  {
    domain: 'stock',
    riskLevel: 'high',
    policyGate: 'P-009',
    patterns: [/\b(stock|inventory|warehouse|movement|opname|stockonhand|cutover|dual-write|stockbalance|product\.stock)\b/i],
    pathPatterns: [/(?:stock|inventory|warehouse|opname|movement)/i],
  },
  {
    domain: 'notification',
    riskLevel: 'high',
    policyGate: 'P-008',
    patterns: [/\b(notification|notif|whatsapp|telegram|webhook|push|email|sms|alert|broadcast)\b/i],
    pathPatterns: [/(?:notification|notif|webhook|push|alert|broadcast)/i],
  },
];

// Hardcoded high-risk zones from context-pack.ts (kept for compatibility)
export const HIGH_RISK_ZONES = [
  'apps/backend/src/auth/',
  'apps/backend/src/payment/',
  'apps/backend/src/billing/',
  'apps/backend/src/stock/',
  'apps/backend/src/tenant/',
  'apps/backend/src/notification/',
  'apps/backend/prisma/schema.prisma',
  'role.seed.js',
  'permissions.json',
  'final_decision/',
];

export function assessPathRisk(path: string): RiskAssessment {
  // First check hardcoded zones
  for (const zone of HIGH_RISK_ZONES) {
    if (path.includes(zone)) {
      return {
        domain: 'known_zone',
        riskLevel: 'high',
        policyGate: 'P-001',
        reason: `Path matches known high-risk zone: ${zone}`,
      };
    }
  }

  // Then check heuristics
  for (const rule of RISK_HEURISTICS) {
    if (rule.pathPatterns.some((re) => re.test(path))) {
      return {
        domain: rule.domain,
        riskLevel: rule.riskLevel,
        policyGate: rule.policyGate,
        reason: `Path matches ${rule.domain} heuristic: ${path}`,
      };
    }
  }

  return { domain: null, riskLevel: null, policyGate: null, reason: 'No heuristic match' };
}

export function tagUnknownSensitive(paths: string[]): UnknownSensitiveTag[] {
  const tagged: UnknownSensitiveTag[] = [];
  for (const path of paths) {
    const assessment = assessPathRisk(path);
    if (assessment.riskLevel && !HIGH_RISK_ZONES.some((zone) => path.includes(zone))) {
      tagged.push({
        path,
        tag: `risk_candidate:${assessment.domain}`,
        domain: assessment.domain || 'unknown',
        riskLevel: assessment.riskLevel,
        policyGate: assessment.policyGate || 'unknown',
      });
    }
  }
  return tagged;
}

export function assessTextRisk(text: string): Array<{ domain: string; riskLevel: string; policyGate: string; matched: string }> {
  const results: Array<{ domain: string; riskLevel: string; policyGate: string; matched: string }> = [];
  const lower = text.toLowerCase();

  for (const rule of RISK_HEURISTICS) {
    for (const pattern of rule.patterns) {
      const match = lower.match(pattern);
      if (match) {
        results.push({
          domain: rule.domain,
          riskLevel: rule.riskLevel,
          policyGate: rule.policyGate,
          matched: match[0],
        });
        break; // Only one match per rule
      }
    }
  }

  return results;
}

// Combined assessment for a batch of paths + text
export function comprehensiveRiskAssessment(paths: string[], text?: string): {
  highRiskPaths: string[];
  unknownSensitive: UnknownSensitiveTag[];
  textMatches: Array<{ domain: string; riskLevel: string; policyGate: string; matched: string }>;
  overallRisk: 'low' | 'medium' | 'high' | 'critical';
} {
  const highRiskPaths: string[] = [];
  const unknownSensitive: UnknownSensitiveTag[] = [];

  for (const path of paths) {
    const assessment = assessPathRisk(path);
    if (assessment.riskLevel) {
      if (HIGH_RISK_ZONES.some((zone) => path.includes(zone))) {
        highRiskPaths.push(path);
      } else {
        const tags = tagUnknownSensitive([path]);
        unknownSensitive.push(...tags);
      }
    }
  }

  const textMatches = text ? assessTextRisk(text) : [];

  // Determine overall risk
  let overallRisk: 'low' | 'medium' | 'high' | 'critical' = 'low';
  const allRisks = [
    ...highRiskPaths.map(() => 'high'),
    ...unknownSensitive.map((t) => t.riskLevel),
    ...textMatches.map((t) => t.riskLevel),
  ];

  if (allRisks.includes('critical')) overallRisk = 'critical';
  else if (allRisks.includes('high')) overallRisk = 'high';
  else if (allRisks.includes('medium')) overallRisk = 'medium';

  return { highRiskPaths, unknownSensitive, textMatches, overallRisk };
}

export function formatRiskSummary(assessment: ReturnType<typeof comprehensiveRiskAssessment>): string {
  const lines: string[] = ['RISK ASSESSMENT'];
  lines.push(`Overall: ${assessment.overallRisk.toUpperCase()}`);
  
  if (assessment.highRiskPaths.length > 0) {
    lines.push('\nKnown high-risk zones:');
    for (const p of assessment.highRiskPaths) lines.push(`  • ${p}`);
  }

  if (assessment.unknownSensitive.length > 0) {
    lines.push('\nUnknown sensitive paths (needs review):');
    for (const t of assessment.unknownSensitive) {
      lines.push(`  • ${t.path} → ${t.tag} (${t.riskLevel}, ${t.policyGate})`);
    }
  }

  if (assessment.textMatches.length > 0) {
    lines.push('\nText keyword matches:');
    for (const m of assessment.textMatches) {
      lines.push(`  • ${m.domain} (${m.riskLevel}, ${m.policyGate}): "${m.matched}"`);
    }
  }

  if (assessment.highRiskPaths.length === 0 && assessment.unknownSensitive.length === 0 && assessment.textMatches.length === 0) {
    lines.push('No risk signals detected.');
  }

  return lines.join('\n');
}
