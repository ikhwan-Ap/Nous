import { type ChainResult } from '../composer/composer-chain.js';
import { type SmokeTestSuite } from '../composer/qa.js';
import { type CriticReport } from '../composer/critic.js';

export type EvidencePack = {
  taskId: string;
  caseId: string;
  timestamp: string;
  mode: string;
  checksPassed: string[];
  filesChanged: string[];
  gaps: string[];
  criticReport: {
    verdict: string;
    confidence: number;
    evidenceOk: boolean;
    authorityOk: boolean;
  };
  auditEvents: string[];
  summary: string;
};

export type EvidenceCollectorDeps = {
  artifactRegistry: any;
  auditTrail: any;
};

export function collectEvidence(
  taskId: string,
  caseId: string,
  mode: string,
  chainResults: ChainResult[],
  smokeTestSuite?: SmokeTestSuite,
  criticReport?: CriticReport,
  auditEvents?: string[]
): EvidencePack {
  const checksPassed: string[] = [];
  const filesChanged: string[] = [];
  const gaps: string[] = [];

  // Collect from chain results
  for (const result of chainResults) {
    if (result.status === 'complete') {
      checksPassed.push(`${result.role}: ${result.status}`);
      
      // Collect evidence links
      if (result.output?.evidenceLinks) {
        filesChanged.push(...result.output.evidenceLinks);
      }
    } else if (result.status === 'blocked') {
      gaps.push(`${result.role}: BLOCKED - ${result.reasoning}`);
    } else if (result.status === 'timeout') {
      gaps.push(`${result.role}: TIMEOUT - ${result.reasoning}`);
    }
  }

  // Collect from smoke test
  if (smokeTestSuite) {
    for (const result of smokeTestSuite.results) {
      if (result.status === 'PASS') {
        checksPassed.push(`Smoke test: ${result.step}`);
      } else if (result.status === 'FAIL') {
        gaps.push(`Smoke test failed: ${result.step}`);
      } else if (result.status === 'BLOCKED') {
        gaps.push(`Smoke test blocked: ${result.step} (P-003)`);
      }
    }
  }

  // Collect from critic report
  const criticSummary = criticReport ? {
    verdict: criticReport.verdict,
    confidence: criticReport.confidence,
    evidenceOk: criticReport.evidenceOk,
    authorityOk: criticReport.authorityOk,
  } : {
    verdict: 'unknown',
    confidence: 0,
    evidenceOk: false,
    authorityOk: false,
  };

  // Generate summary
  const totalChecks = checksPassed.length;
  const totalGaps = gaps.length;
  const totalFiles = filesChanged.length;
  
  const summary = `Task ${taskId} completed with ${totalChecks} checks passed, ${totalFiles} files changed, ${totalGaps} gaps. ${criticSummary.verdict === 'usable' ? 'Critic verdict: usable.' : 'Critic verdict: ' + criticSummary.verdict + '.'}`;

  return {
    taskId,
    caseId,
    timestamp: new Date().toISOString(),
    mode,
    checksPassed: [...new Set(checksPassed)],
    filesChanged: [...new Set(filesChanged)],
    gaps: [...new Set(gaps)],
    criticReport: criticSummary,
    auditEvents: auditEvents || [],
    summary,
  };
}

export function formatEvidencePack(pack: EvidencePack): string {
  const lines: string[] = [
    `=== EVIDENCE PACK ===`,
    `Task: ${pack.taskId}`,
    `Case: ${pack.caseId}`,
    `Mode: ${pack.mode}`,
    `Timestamp: ${pack.timestamp}`,
    '',
    `Summary: ${pack.summary}`,
    '',
    `Checks Passed:`,
    ...(pack.checksPassed.length > 0 ? pack.checksPassed.map(c => `- ${c}`) : ['- None']),
    '',
    `Files Changed:`,
    ...(pack.filesChanged.length > 0 ? pack.filesChanged.map(f => `- ${f}`) : ['- None']),
    '',
    `Gaps:`,
    ...(pack.gaps.length > 0 ? pack.gaps.map(g => `- ${g}`) : ['- None']),
    '',
    `Critic Report:`,
    `- Verdict: ${pack.criticReport.verdict}`,
    `- Confidence: ${pack.criticReport.confidence}%`,
    `- Evidence OK: ${pack.criticReport.evidenceOk ? 'YES' : 'NO'}`,
    `- Authority OK: ${pack.criticReport.authorityOk ? 'YES' : 'NO'}`,
    '',
    `Audit Events:`,
    ...(pack.auditEvents.length > 0 ? pack.auditEvents.map(e => `- ${e}`) : ['- None']),
  ];

  return lines.join('\n');
}

export function compressEvidencePack(pack: EvidencePack): EvidencePack {
  return {
    ...pack,
    checksPassed: pack.checksPassed.slice(0, 50),
    filesChanged: pack.filesChanged.slice(0, 50),
    gaps: pack.gaps.slice(0, 20),
    auditEvents: pack.auditEvents.slice(0, 100),
  };
}
