import type { TrustLabel } from '../search/search.js';
import type { MissionClassification } from './mission-classifier.js';
import { aggregateConfidence } from '../search/search.js';

export type TaskComplexity = 'memory' | 'simple' | 'light_rag' | 'medium' | 'high' | 'execution';

export type TaskChecklist = {
  id: number;
  step: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  owner: string;
  evidence?: string;
};

export type TaskRoute = {
  complexity: TaskComplexity;
  primaryRole: string | null;
  escalateTo?: string;
  maxIterations: number;
  contextBudget: number;
  skipIfConfidence: number;
  verdict: 'auto_answer' | 'auto_with_review' | 'needs_pm_review' | 'blocked';
  reason: string;
  shouldCompress: boolean;
  checklist?: TaskChecklist[];
  mode: 'light' | 'team_review' | 'execution';
};

// Accept either full SearchHit or trimmed shape (without size) coming from context pack.
export type RouteEvidence = { path: string; trust: string; score: number; snippet: string; size?: number };

export type RouteTaskInput = {
  userInput: string;
  mission: MissionClassification;
  evidence: RouteEvidence[];
  memoryHit: boolean;
  memoryConfidence?: number;
};

function evidenceConfidence(ev: RouteEvidence[]): number {
  return aggregateConfidence(ev.map((e) => ({ path: e.path, trust: e.trust as TrustLabel, score: e.score, snippet: e.snippet, size: e.size ?? 0 })));
}

function generateChecklist(complexity: TaskComplexity, intent: string): TaskChecklist[] {
  const baseChecklist: TaskChecklist[] = [
    { id: 1, step: 'Analyze requirements', status: 'pending', owner: 'architect' },
    { id: 2, step: 'Validate input', status: 'pending', owner: 'planner' },
  ];

  if (complexity === 'execution' || complexity === 'high') {
    const p003Open = process.env.HERMES_P003_OPEN === 'true';
    return [
      ...baseChecklist,
      { id: 3, step: 'Generate plan', status: 'pending', owner: 'planner' },
      { id: 4, step: 'Review plan', status: 'pending', owner: 'reviewer' },
      { id: 5, step: 'Audit compliance', status: 'pending', owner: 'audit' },
      { id: 6, step: 'PM approval', status: 'pending', owner: 'pm' },
      { id: 7, step: p003Open ? 'Execute' : 'Execute (BLOCKED)', status: 'pending', owner: 'executor' },
    ];
  }

  if (complexity === 'medium') {
    return [
      ...baseChecklist,
      { id: 3, step: 'Review analysis', status: 'pending', owner: 'reviewer' },
      { id: 4, step: 'Audit compliance', status: 'pending', owner: 'audit' },
    ];
  }

  return [
    { id: 1, step: 'Quick analysis', status: 'pending', owner: 'light' },
  ];
}

function determineMode(complexity: TaskComplexity, intent: string): 'light' | 'team_review' | 'execution' {
  if (complexity === 'simple' || complexity === 'light_rag' || complexity === 'memory') {
    return 'light';
  }
  if (complexity === 'medium') {
    return 'team_review';
  }
  return 'execution';
}

export function routeTask(input: RouteTaskInput): TaskRoute {
  const confidence = evidenceConfidence(input.evidence);
  const isShort = input.userInput.length < 200;
  const isReadOnly = input.mission.verdict === 'ALLOW_READ_ONLY';
  const posture = input.mission.responsePosture;
  const isDeep = posture === 'insight' || posture === 'critique' || /arsitektur|architecture|redesign|rancang|design ulang|brainstorm|multi.?tenant/i.test(input.userInput);
  const needsExecution = input.mission.verdict === 'NEEDS_PM_ACTIVATION' || input.mission.verdict === 'BLOCKED' || posture === 'handoff';

  // 0. Memory hit — no LLM needed (S3 hook: confidence gate)
  if (input.memoryHit && (input.memoryConfidence ?? 90) >= 85) {
    return { 
      complexity: 'memory', 
      primaryRole: null, 
      maxIterations: 0, 
      contextBudget: 0, 
      skipIfConfidence: 100, 
      verdict: 'auto_answer', 
      reason: 'Memory hit confidence >= 85; serve cache.', 
      shouldCompress: false,
      mode: 'light',
    };
  }

  // 1. Execution intent — P-003 toggle via env var (default BLOCKED for safety)
  const p003Open = process.env.HERMES_P003_OPEN === 'true';
  if (needsExecution) {
    const blocked = input.mission.verdict === 'BLOCKED';
    const complexity: TaskComplexity = 'execution';
    if (blocked) {
    return {
      complexity,
      primaryRole: 'architect',
      escalateTo: 'planner',
      maxIterations: 3,
      contextBudget: 200000,
      skipIfConfidence: 70,
      verdict: 'blocked',
      reason: 'Mission BLOCKED; execution route prepared but not runnable (P-003).',
      shouldCompress: input.userInput.length > 10000,
      checklist: generateChecklist(complexity, 'execution'),
      mode: 'execution',
    };
    }
    // P-003 open: allow execution with review, otherwise needs PM activation
    return {
      complexity,
      primaryRole: 'architect',
      escalateTo: 'planner',
      maxIterations: 3,
      contextBudget: 200000,
      skipIfConfidence: 70,
      verdict: p003Open ? 'auto_with_review' : 'needs_pm_review',
      reason: p003Open ? 'P-003 OPEN — execution allowed with review gate.' : 'Execution needs PM activation; route prepared, executor BLOCKED by P-003 (set HERMES_P003_OPEN=true to enable).',
      shouldCompress: input.userInput.length > 10000,
      checklist: generateChecklist(complexity, 'execution'),
      mode: 'execution',
    };
  }

  // 2. Deep reasoning — architect (Thinking-agent) with full pipeline
  if (isDeep) {
    const complexity: TaskComplexity = 'high';
    return { 
      complexity, 
      primaryRole: 'architect', 
      escalateTo: 'planner', 
      maxIterations: 5, 
      contextBudget: 200000, 
      skipIfConfidence: 70, 
      verdict: 'auto_with_review', 
      reason: 'Deep reasoning — full pipeline: architect -> planner -> executor -> reviewer -> audit.', 
      shouldCompress: input.userInput.length > 10000,
      checklist: generateChecklist(complexity, 'deep'),
      mode: 'execution',
    };
  }

  // 3a. Simple lookup — light_simple (S1)
  if (isReadOnly && input.evidence.length < 3 && isShort) {
    const complexity: TaskComplexity = 'simple';
    return { 
      complexity, 
      primaryRole: 'light_simple', 
      escalateTo: 'light_rag', 
      maxIterations: 1, 
      contextBudget: 8000, 
      skipIfConfidence: 75, 
      verdict: 'auto_answer', 
      reason: 'Short read-only, sparse evidence; light_simple.', 
      shouldCompress: false,
      checklist: generateChecklist(complexity, 'simple'),
      mode: 'light',
    };
  }

  // 3b. Evidence-rich RAG — light_rag (S1). Note: aggregateConfidence caps curated at 60,
  // so the realistic high-evidence threshold is >=55 rather than 80.
  if (isReadOnly && input.evidence.length >= 3 && confidence >= 55 && isShort) {
    const complexity: TaskComplexity = 'light_rag';
    return { 
      complexity, 
      primaryRole: 'light_rag', 
      escalateTo: 'planner', 
      maxIterations: 1, 
      contextBudget: 32000, 
      skipIfConfidence: 75, 
      verdict: 'auto_answer', 
      reason: 'Read-only, evidence>=3, confidence>=55; light_rag.', 
      shouldCompress: false,
      checklist: generateChecklist(complexity, 'rag'),
      mode: 'light',
    };
  }

  // 4. Default medium analysis — planner (Planner)
  const complexity: TaskComplexity = 'medium';
    return { 
      complexity, 
      primaryRole: 'planner', 
      escalateTo: 'architect', 
      maxIterations: 2, 
      contextBudget: 200000, 
      skipIfConfidence: 70, 
      verdict: 'auto_with_review', 
      reason: 'Default medium analysis.', 
      shouldCompress: input.userInput.length > 10000,
      checklist: generateChecklist(complexity, 'medium'),
      mode: 'team_review',
    };
}
