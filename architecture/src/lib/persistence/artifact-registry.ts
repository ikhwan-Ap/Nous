import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { storePromotedEvidenceKnowledge, type MemoryDeps } from '../conversation/memory.js';
import { type ContextPackRole as ChainContextPackRole } from '../context/context-pack.js';

export type ContextPackRole = ChainContextPackRole;
export type ArtifactRole = ContextPackRole | 'judge';

export type RoleOutput = {
  role: ArtifactRole;
  status: 'complete' | 'incomplete' | 'blocked' | 'timeout';
  needsNextRole: boolean;
  nextRole?: ContextPackRole;
  requiresPmApproval: boolean;
  pmApprovalReason?: string;
  artifactPath: string;
  artifactJson: string;
  summary: string;
  evidenceLinks: string[];
  trustLabel: 'draft' | 'candidate' | 'curated' | 'canonical';
  createdAt: string;
  caseId: string;
  question: string;
  summaryForAggregator?: string;
  detailPath?: string;
};

export type CaseManifest = {
  caseId: string;
  question: string;
  projectSlug: string;
  status: 'draft' | 'in_progress' | 'awaiting_pm' | 'complete' | 'promoted';
  currentRole: ArtifactRole | null;
  artifacts: RoleOutput[];
  createdAt: string;
  updatedAt: string;
  promotedAt?: string;
  evidencePath?: string;
  jobId?: string;
};

export type RegistryIndex = {
  cases: Record<string, string>; // caseId -> manifestPath
  lastCaseNumber: number;
  updatedAt: string;
};

const REGISTRY_DIR = '.registry';
const CASES_JSON = 'cases.json';
const EVIDENCE_DIR = 'evidence';

function ensureDir(dir: string): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

function loadJson<T>(path: string): T | null {
  try {
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch { return null; }
}

function saveJson(path: string, data: unknown): void {
  ensureDir(dirname(path));
  writeFileSync(path, JSON.stringify(data, null, 2), 'utf8');
}

function nextCaseId(last: number): string {
  return `R${String(last + 1).padStart(3, '0')}`;
}

export class ArtifactRegistry {
  private nousRoot: string;
  private monorepoRoot: string;
  private registryPath: string;
  private casesPath: string;
  private legacyCasesPath: string;

  constructor(nousRoot: string, monorepoRoot: string) {
    this.nousRoot = nousRoot;
    this.monorepoRoot = monorepoRoot;
    this.registryPath = join(nousRoot, 'projects', '_global', 'runtime', 'evidence', 'composer', REGISTRY_DIR);
    this.casesPath = join(this.registryPath, CASES_JSON);
    this.legacyCasesPath = join(nousRoot, 'projects', REGISTRY_DIR, CASES_JSON);
  }

  private loadIndex(): RegistryIndex {
    const scanned = this.scanCaseIndex();
    const canonical = loadJson<RegistryIndex>(this.casesPath);
    const legacy = loadJson<RegistryIndex>(this.legacyCasesPath);
    const cases = { ...(legacy?.cases ?? {}), ...(canonical?.cases ?? {}), ...scanned.cases };
    const lastCaseNumber = Math.max(
      legacy?.lastCaseNumber ?? 0,
      canonical?.lastCaseNumber ?? 0,
      scanned.lastCaseNumber,
      ...Object.keys(cases).map((id) => Number(id.replace(/^R/i, '')) || 0),
    );
    return { cases, lastCaseNumber, updatedAt: new Date().toISOString() };
  }

  private scanCaseIndex(): RegistryIndex {
    const projectsDir = join(this.nousRoot, 'projects');
    const cases: Record<string, string> = {};
    let lastCaseNumber = 0;
    if (!existsSync(projectsDir)) return { cases, lastCaseNumber, updatedAt: new Date().toISOString() };
    for (const project of readdirSync(projectsDir, { withFileTypes: true })) {
      if (!project.isDirectory() || project.name.startsWith('.')) continue;
      const registryDir = join(projectsDir, project.name, 'runtime', 'evidence', 'composer', REGISTRY_DIR);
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

  private projectCaseDir(projectSlug: string, caseId: string): string {
    const slug = /^[a-z0-9][a-z0-9_-]{1,63}$/.test(projectSlug) ? projectSlug : 'nous';
    return join(this.nousRoot, 'projects', slug, 'runtime', 'evidence', 'composer', REGISTRY_DIR, caseId);
  }

  private caseDir(caseId: string): string {
    const index = this.loadIndex();
    const path = index.cases[caseId];
    if (!path) throw new Error('Case not found: ' + caseId);
    return dirname(path);
  }

  createCase(question: string, projectSlug: string): string {
    const index = this.loadIndex();
    const caseId = nextCaseId(index.lastCaseNumber);
    index.lastCaseNumber += 1;

    const manifest: CaseManifest = {
      caseId,
      question,
      projectSlug,
      status: 'draft',
      currentRole: null,
      artifacts: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const caseDir = this.projectCaseDir(projectSlug, caseId);
    ensureDir(caseDir);
    ensureDir(join(caseDir, EVIDENCE_DIR));
    saveJson(join(caseDir, 'manifest.json'), manifest);

    return caseId;
  }

  getCase(caseId: string): CaseManifest | null {
    const index = this.loadIndex();
    const path = index.cases[caseId];
    if (!path) return null;
    return loadJson<CaseManifest>(path);
  }

  private saveCase(manifest: CaseManifest): void {
    const index = this.loadIndex();
    const path = index.cases[manifest.caseId];
    if (!path) throw new Error('Case not found: ' + manifest.caseId);
    manifest.updatedAt = new Date().toISOString();
    saveJson(path, manifest);
  }

  registerArtifact(output: RoleOutput): void {
    const manifest = this.getCase(output.caseId);
    if (!manifest) throw new Error('Case not found: ' + output.caseId);

    const existing = manifest.artifacts.findIndex(a => a.role === output.role);
    const artifactIndex = existing >= 0 ? existing + 1 : manifest.artifacts.length + 1;
    const caseDir = this.caseDir(output.caseId);
    const prefix = String(artifactIndex).padStart(2, '0') + '_' + output.role;
    const jsonPath = join(caseDir, prefix + '.json');
    const mdPath = join(caseDir, prefix + '.md');
    output.artifactPath = mdPath;
    output.detailPath = output.detailPath || caseDir;

    if (existing >= 0) manifest.artifacts[existing] = output;
    else manifest.artifacts.push(output);

    manifest.currentRole = output.role;
    // PM approval outranks the needsNextRole shortcut: never mark 'complete' while a PM gate is open.
    manifest.status = output.requiresPmApproval
      ? 'awaiting_pm'
      : (output.needsNextRole ? 'in_progress' : 'complete');

    saveJson(jsonPath, output);
    writeFileSync(mdPath, this.toMarkdown(output), 'utf8');
    this.saveCase(manifest);
  }

  private toMarkdown(output: RoleOutput): string {
    const lines = [
      `# ${output.role.toUpperCase()} Output — Case ${output.caseId}`,
      '',
      `- **Question**: ${output.question}`,
      `- **Status**: ${output.status}`,
      `- **Trust**: ${output.trustLabel}`,
      `- **Created**: ${output.createdAt}`,
      `- **Summary**: ${output.summary}`,
      '',
      `## Evidence Links`,
      ...output.evidenceLinks.map(l => `- ${l}`),
      ...(output.evidenceLinks.length ? [] : ['_none_']),
      '',
      `## Next Steps`,
      output.needsNextRole
        ? `- Next role: **${output.nextRole}**${output.requiresPmApproval ? ' (requires PM approval)' : ''}`
        : '- Chain complete',
      '',
      `## Full Output`,
      output.summary,
    ];
    return lines.join('\n');
  }

  getNextRole(caseId: string): { nextRole: ContextPackRole | null; requiresPmApproval: boolean; reason?: string } | null {
    const manifest = this.getCase(caseId);
    if (!manifest) return null;

    const last = manifest.artifacts[manifest.artifacts.length - 1];
    if (!last) return null;

    if (last.needsNextRole && last.nextRole) {
      return {
        nextRole: last.nextRole,
        requiresPmApproval: last.requiresPmApproval,
        reason: last.pmApprovalReason,
      };
    }
    return { nextRole: null, requiresPmApproval: false };
  }

  needsPmApproval(caseId: string): boolean {
    const manifest = this.getCase(caseId);
    if (!manifest) return false;
    return manifest.status === 'awaiting_pm';
  }

  approveNextRole(caseId: string): void {
    const manifest = this.getCase(caseId);
    if (!manifest) throw new Error('Case not found: ' + caseId);
    if (manifest.status !== 'awaiting_pm') throw new Error('Case not awaiting PM approval');

    manifest.status = 'in_progress';
    manifest.updatedAt = new Date().toISOString();
    this.saveCase(manifest);
  }

  async promoteToEvidence(caseId: string, memoryDeps?: MemoryDeps): Promise<{ evidencePath: string; manifest: CaseManifest; nousV2Injected: boolean; inserted: number; superseded: number } | null> {
    const manifest = this.getCase(caseId);
    if (!manifest) return null;
    if (manifest.status !== 'complete') return null;

    const caseDir = this.caseDir(caseId);
    const evidenceDir = join(caseDir, EVIDENCE_DIR);
    ensureDir(evidenceDir);

    for (const artifact of manifest.artifacts) {
      const prefix = String(manifest.artifacts.indexOf(artifact) + 1).padStart(2, '0') + '_' + artifact.role;
      const srcJson = join(caseDir, prefix + '.json');
      const srcMd = join(caseDir, prefix + '.md');
      const dstJson = join(evidenceDir, prefix + '.json');
      const dstMd = join(evidenceDir, prefix + '.md');

      if (existsSync(srcJson)) writeFileSync(dstJson, readFileSync(srcJson, 'utf8'), 'utf8');
      if (existsSync(srcMd)) writeFileSync(dstMd, readFileSync(srcMd, 'utf8'), 'utf8');
    }

    const evidenceManifest = {
      caseId,
      question: manifest.question,
      projectSlug: manifest.projectSlug,
      artifacts: manifest.artifacts.map(a => ({ role: a.role, trust: a.trustLabel, summary: a.summary })),
      promotedAt: new Date().toISOString(),
    };
    saveJson(join(evidenceDir, 'manifest.json'), evidenceManifest);

    manifest.status = 'promoted';
    manifest.promotedAt = new Date().toISOString();
    manifest.evidencePath = evidenceDir;
    this.saveCase(manifest);

    let nousV2Injected = false;
    let inserted = 0;
    let superseded = 0;
    if (memoryDeps?.databaseUrl) {
      for (const artifact of manifest.artifacts) {
        const result = await storePromotedEvidenceKnowledge(memoryDeps, {
          question: artifact.question,
          answer: artifact.summary.slice(0, 8000),
          topic: 'project',
          domain: artifact.role === 'architect' ? 'architecture' : (artifact.role === 'planner' ? 'planning' : artifact.role),
          confidence: artifact.trustLabel === 'candidate' ? 75 : 65,
          sources: artifact.evidenceLinks,
          caseId,
        });
        if (result.inserted) inserted += 1;
        superseded += result.superseded;
      }
      nousV2Injected = inserted > 0;
    }

    return { evidencePath: evidenceDir, manifest, nousV2Injected, inserted, superseded };
  }

  listCases(): Array<{ caseId: string; status: string; currentRole: string | null; question: string; updatedAt: string }> {
    const index = this.loadIndex();
    return Object.entries(index.cases).map(([caseId, path]) => {
      const manifest = loadJson<CaseManifest>(path);
      return {
        caseId,
        status: manifest?.status || 'unknown',
        currentRole: manifest?.currentRole || null,
        question: manifest?.question || '',
        updatedAt: manifest?.updatedAt || '',
      };
    }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getArtifactPath(caseId: string, role: ContextPackRole): string | null {
    const manifest = this.getCase(caseId);
    if (!manifest) return null;
    const artifact = manifest.artifacts.find(a => a.role === role);
    return artifact?.artifactPath || null;
  }

  linkJobId(caseId: string, jobId: string): void {
    const manifest = this.getCase(caseId);
    if (!manifest) return;
    manifest.jobId = jobId;
    this.saveCase(manifest);
  }
}

export function createArtifactRegistry(nousRoot: string, monorepoRoot: string): ArtifactRegistry {
  return new ArtifactRegistry(nousRoot, monorepoRoot);
}
