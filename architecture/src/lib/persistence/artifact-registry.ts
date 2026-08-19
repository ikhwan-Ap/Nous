import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { digestLabel } from './durable-executor-result.js';

export type ArtifactWorkerRole = 'architect' | 'planner' | 'executor' | 'reviewer' | 'qa' | 'audit' | 'compressor' | 'composer' | 'general';
export type ArtifactRole = ArtifactWorkerRole | 'judge';

export type DurableRoleOutput = {
  role: ArtifactRole;
  status: 'complete' | 'incomplete' | 'blocked' | 'timeout';
  needsNextRole: boolean;
  nextRole?: ArtifactWorkerRole;
  requiresPmApproval: boolean;
  pmApprovalReason?: string;
  artifactPath: string;
  summary: string;
  evidenceLinks: string[];
  trustLabel: 'draft' | 'candidate' | 'curated' | 'canonical';
  createdAt: string;
  caseId: string;
  summaryForAggregator?: string;
  detailPath?: string;
  questionDigest: string;
  artifactJsonDigest: string;
};

export type CaseManifest = {
  caseId: string;
  questionDigest: string;
  projectSlug: string;
  status: 'draft' | 'in_progress' | 'awaiting_pm' | 'complete' | 'promoted';
  currentRole: ArtifactRole | null;
  artifacts: DurableRoleOutput[];
  createdAt: string;
  updatedAt: string;
  promotedAt?: string;
  evidencePath?: string;
};

export type RegistryIndex = {
  cases: Record<string, string>;
  lastCaseNumber: number;
  updatedAt: string;
};

const REGISTRY_DIR = '.registry';
const CASES_JSON = 'cases.json';
const EVIDENCE_DIR = 'evidence';

function loadJson<T>(path: string): T | null {
  try {
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return null;
  }
}

function saveJson(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(data, null, 2), 'utf8');
}

function durableManifest(value: unknown): CaseManifest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { question, artifacts, ...manifest } = value as Record<string, unknown>;
  const questionDigest = typeof manifest.questionDigest === 'string'
    ? manifest.questionDigest
    : digestLabel(typeof question === 'string' ? question : '');
  const durableArtifacts = Array.isArray(artifacts) ? artifacts.map((value) => {
    const artifact = value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : {};
    const { question, artifactJson, ...bounded } = artifact;
    return {
      ...bounded,
      questionDigest: typeof bounded.questionDigest === 'string'
        ? bounded.questionDigest
        : digestLabel(typeof question === 'string' ? question : ''),
      artifactJsonDigest: typeof bounded.artifactJsonDigest === 'string'
        ? bounded.artifactJsonDigest
        : digestLabel(typeof artifactJson === 'string' ? artifactJson : ''),
    };
  }) : [];
  return { ...manifest, questionDigest, artifacts: durableArtifacts } as CaseManifest;
}

export class ArtifactRegistry {
  private readonly nousRoot: string;
  private readonly casesPath: string;
  private readonly legacyCasesPath: string;

  constructor(nousRoot: string) {
    this.nousRoot = nousRoot;
    this.casesPath = join(
      nousRoot,
      'projects',
      '_global',
      'runtime',
      'evidence',
      'composer',
      REGISTRY_DIR,
      CASES_JSON,
    );
    this.legacyCasesPath = join(nousRoot, 'projects', REGISTRY_DIR, CASES_JSON);
  }

  private scanCaseIndex(): RegistryIndex {
    const projectsDir = join(this.nousRoot, 'projects');
    const cases: Record<string, string> = {};
    let lastCaseNumber = 0;
    if (!existsSync(projectsDir)) {
      return { cases, lastCaseNumber, updatedAt: new Date().toISOString() };
    }
    for (const project of readdirSync(projectsDir, { withFileTypes: true })) {
      if (!project.isDirectory() || project.name.startsWith('.')) continue;
      const registryDir = join(
        projectsDir,
        project.name,
        'runtime',
        'evidence',
        'composer',
        REGISTRY_DIR,
      );
      if (!existsSync(registryDir)) continue;
      for (const entry of readdirSync(registryDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^R\d{3,}$/i.test(entry.name)) continue;
        const manifestPath = join(registryDir, entry.name, 'manifest.json');
        if (!existsSync(manifestPath)) continue;
        cases[entry.name] = manifestPath;
        lastCaseNumber = Math.max(lastCaseNumber, Number(entry.name.slice(1)) || 0);
      }
    }
    return { cases, lastCaseNumber, updatedAt: new Date().toISOString() };
  }

  private loadIndex(): RegistryIndex {
    const scanned = this.scanCaseIndex();
    const canonical = loadJson<RegistryIndex>(this.casesPath);
    const legacy = loadJson<RegistryIndex>(this.legacyCasesPath);
    return {
      cases: { ...(legacy?.cases ?? {}), ...(canonical?.cases ?? {}), ...scanned.cases },
      lastCaseNumber: Math.max(
        legacy?.lastCaseNumber ?? 0,
        canonical?.lastCaseNumber ?? 0,
        scanned.lastCaseNumber,
      ),
      updatedAt: new Date().toISOString(),
    };
  }

  private manifestPath(caseId: string): string | null {
    return this.loadIndex().cases[caseId] ?? null;
  }

  getCase(caseId: string): CaseManifest | null {
    const path = this.manifestPath(caseId);
    return path ? durableManifest(loadJson<unknown>(path)) : null;
  }

  async promoteToEvidence(
    caseId: string,
  ): Promise<{ evidencePath: string; manifest: CaseManifest } | null> {
    const path = this.manifestPath(caseId);
    const manifest = path ? durableManifest(loadJson<unknown>(path)) : null;
    if (!path || !manifest || manifest.status !== 'complete') return null;

    const evidenceDir = join(dirname(path), EVIDENCE_DIR);
    const promotedAt = new Date().toISOString();
    saveJson(join(evidenceDir, 'manifest.json'), {
      caseId,
      questionDigest: manifest.questionDigest,
      projectSlug: manifest.projectSlug,
      artifacts: manifest.artifacts.map((artifact) => ({
        role: artifact.role,
        trust: artifact.trustLabel,
        summary: artifact.summary,
        questionDigest: artifact.questionDigest,
        artifactJsonDigest: artifact.artifactJsonDigest,
      })),
      promotedAt,
    });

    manifest.status = 'promoted';
    manifest.promotedAt = promotedAt;
    manifest.evidencePath = evidenceDir;
    saveJson(path, manifest);
    return { evidencePath: evidenceDir, manifest };
  }
}

export function createArtifactRegistry(
  nousRoot: string,
  _monorepoRoot?: string,
): ArtifactRegistry {
  return new ArtifactRegistry(nousRoot);
}
