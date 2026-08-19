export type RiskLevel = 'medium' | 'high' | 'critical';

export interface RiskHeuristicRule {
  domain: string;
  riskLevel: RiskLevel;
  pathPatterns: RegExp[];
}

export interface RiskAssessment {
  domain: string | null;
  riskLevel: RiskLevel | null;
  reason: string;
}

export interface UnknownSensitiveTag {
  path: string;
  tag: string;
  domain: string;
  riskLevel: RiskLevel;
}

export const RISK_HEURISTICS: RiskHeuristicRule[] = [
  {
    domain: 'authorization',
    riskLevel: 'high',
    pathPatterns: [/(?:auth|permission|role|guard|authenticate)/i],
  },
  {
    domain: 'isolation',
    riskLevel: 'critical',
    pathPatterns: [/(?:tenant|isolation|scope|multitenant)/i],
  },
  {
    domain: 'data',
    riskLevel: 'high',
    pathPatterns: [/(?:schema|migration|cutover)/i],
  },
  {
    domain: 'notification',
    riskLevel: 'high',
    pathPatterns: [/(?:notification|webhook|push|alert|broadcast)/i],
  },
];

export function assessPathRisk(path: string): RiskAssessment {
  for (const rule of RISK_HEURISTICS) {
    if (rule.pathPatterns.some((pattern) => pattern.test(path))) {
      return {
        domain: rule.domain,
        riskLevel: rule.riskLevel,
        reason: `Path matches ${rule.domain} heuristic: ${path}`,
      };
    }
  }

  return { domain: null, riskLevel: null, reason: 'No heuristic match' };
}

export function tagUnknownSensitive(paths: string[]): UnknownSensitiveTag[] {
  return paths.flatMap((path) => {
    const assessment = assessPathRisk(path);
    return assessment.domain && assessment.riskLevel
      ? [{
          path,
          tag: `risk_candidate:${assessment.domain}`,
          domain: assessment.domain,
          riskLevel: assessment.riskLevel,
        }]
      : [];
  });
}
