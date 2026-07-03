import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { type SharedContext } from './context-builder.js';

export type BudgetMode = 'light' | 'team_review' | 'execution';

export type BudgetConfig = {
  maxTokens: number;
  autoCompactThreshold: number; // 80% of max
  blockHeavyThreshold: number; // 100% of max
};

export const BUDGET_CONFIGS: Record<BudgetMode, BudgetConfig> = {
  light: {
    maxTokens: 8000,
    autoCompactThreshold: 6400, // 80%
    blockHeavyThreshold: 8000, // 100%
  },
  team_review: {
    maxTokens: 32000,
    autoCompactThreshold: 25600, // 80%
    blockHeavyThreshold: 32000, // 100%
  },
  execution: {
    maxTokens: 128000,
    autoCompactThreshold: 102400, // 80%
    blockHeavyThreshold: 128000, // 100%
  },
};

export type BudgetCheckResult = {
  withinBudget: boolean;
  needsCompact: boolean;
  blockHeavy: boolean;
  usedTokens: number;
  maxTokens: number;
  remainingTokens: number;
  usagePercent: number;
};

export function checkBudget(usedTokens: number, mode: BudgetMode): BudgetCheckResult {
  const config = BUDGET_CONFIGS[mode];
  const remainingTokens = Math.max(0, config.maxTokens - usedTokens);
  const usagePercent = (usedTokens / config.maxTokens) * 100;
  
  return {
    withinBudget: usedTokens <= config.maxTokens,
    needsCompact: usedTokens > config.autoCompactThreshold && usedTokens <= config.maxTokens,
    blockHeavy: usedTokens > config.blockHeavyThreshold,
    usedTokens,
    maxTokens: config.maxTokens,
    remainingTokens,
    usagePercent: Math.round(usagePercent * 10) / 10,
  };
}

export function formatBudgetStatus(result: BudgetCheckResult): string {
  const status = result.blockHeavy 
    ? '⚠️ OVER BUDGET' 
    : result.needsCompact 
    ? '⚡ COMPACT REQUIRED' 
    : '✅ WITHIN BUDGET';
  
  return [
    `=== CONTEXT BUDGET ===`,
    `Status: ${status}`,
    `Used: ${result.usedTokens.toLocaleString()} tokens`,
    `Max: ${result.maxTokens.toLocaleString()} tokens`,
    `Remaining: ${result.remainingTokens.toLocaleString()} tokens`,
    `Usage: ${result.usagePercent}%`,
  ].join('\n');
}

export function suggestBudgetAction(result: BudgetCheckResult): string {
  if (result.blockHeavy) {
    return 'BLOCK: Context exceeds budget. Split into smaller tasks or use lighter mode.';
  }
  if (result.needsCompact) {
    return 'COMPACT: Context approaching budget limit. Enable compression or reduce scope.';
  }
  if (result.usagePercent > 60) {
    return 'WARNING: Context usage above 60%. Monitor closely.';
  }
  return 'OK: Context well within budget.';
}

export function estimateContextSize(text: string): number {
  // Rough estimate: 1 token ≈ 4 characters for English, 1-2 for other languages
  const bytes = Buffer.byteLength(text, 'utf8');
  return Math.ceil(bytes / 4);
}

// Tool output budget guard (G-004)
export const TOOL_OUTPUT_LIMITS = {
  softLimitChars: 12_000,
  hardLimitChars: 30_000,
  skillLimitChars: 8_000,
};

export type ToolOutputCheck = {
  allowed: boolean;
  action: 'pass' | 'summarize' | 'artifact_only';
  chars: number;
  summary?: string;
  artifactPath?: string;
};

let artifactCounter = 0;

function projectSlugForArtifacts(): string {
  const raw = process.env.HERMES_PROJECT_SLUG || 'hermes';
  return /^[a-z0-9][a-z0-9_-]{1,63}$/.test(raw) ? raw : 'hermes';
}

function toolOutputArtifactDir(): string {
  return join(process.cwd(), 'projects', projectSlugForArtifacts(), 'runtime', 'evidence', 'tool-outputs');
}

function generateArtifactPath(toolName?: string): string {
  const timestamp = Date.now();
  const counter = ++artifactCounter;
  const toolPrefix = toolName ? toolName.replace(/[^a-z0-9]/gi, '_') : 'output';
  return join(toolOutputArtifactDir(), `tool-output-${toolPrefix}-${timestamp}-${counter}.json`);
}

export function storeToolOutputArtifact(output: string, toolName?: string): { path: string; summary: string } {
  const path = generateArtifactPath(toolName);
  const lines = output.split('\n');
  const totalLines = lines.length;
  
  // Create artifact content
  const artifact = {
    source: toolName || 'unknown',
    timestamp: new Date().toISOString(),
    totalChars: output.length,
    totalLines,
    content: output,
  };
  
  // Summary for prompt injection
  const summary = [
    `## ${toolName || 'Tool'} Output Stored as Artifact`,
    '',
    `- Total size: ${output.length.toLocaleString()} chars, ${totalLines} lines`,
    `- Artifact path: ${path}`,
    `- Stored at: ${artifact.timestamp}`,
    '',
    '## Summary (first 20 lines):',
    '',
    ...lines.slice(0, 20),
    ...(lines.length > 20 ? [`\n[... ${lines.length - 20} more lines in artifact ...]`] : []),
    '',
    `Full content available at: ${path}`,
  ].join('\n');
  
  const dir = toolOutputArtifactDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(path, JSON.stringify(artifact, null, 2), 'utf8');
  return { path, summary };
}

export function checkToolOutputBudget(output: string, toolName?: string): ToolOutputCheck {
  const chars = output.length;
  const isSkill = toolName?.includes('skill') || false;
  const limit = isSkill ? TOOL_OUTPUT_LIMITS.skillLimitChars : TOOL_OUTPUT_LIMITS.softLimitChars;
  
  if (chars <= limit) {
    return { allowed: true, action: 'pass', chars };
  }
  
  if (chars <= TOOL_OUTPUT_LIMITS.hardLimitChars) {
    // >12K: Summarize and store artifact with pointer
    const { path, summary } = storeToolOutputArtifact(output, toolName);
    return {
      allowed: true,
      action: 'summarize',
      chars,
      summary,
      artifactPath: path,
    };
  }
  
  // >30K: NO raw in prompt, only artifact pointer
  const { path, summary } = storeToolOutputArtifact(output, toolName);
  return {
    allowed: true,
    action: 'artifact_only',
    chars,
    summary: `Tool output too large (${chars.toLocaleString()} chars). Stored as artifact at ${path}.\n\nUse artifact retrieval to access full content.`,
    artifactPath: path,
  };
}

function summarizeToolOutput(output: string, toolName?: string): string {
  const lines = output.split('\n');
  const firstLines = lines.slice(0, 20).join('\n');
  const totalLines = lines.length;
  const omitted = totalLines - 20;
  
  return [
    `## ${toolName || 'Tool'} Output Summary`,
    '',
    `Total lines: ${totalLines}`,
    `Showing first 20 lines (${omitted > 0 ? `${omitted} omitted` : 'all'}):`,
    '',
    firstLines,
    '',
    omitted > 0 ? `[${omitted} more lines... Full output stored as artifact]` : '',
  ].join('\n');
}

export function formatToolOutputCheck(check: ToolOutputCheck): string {
  if (check.action === 'pass') {
    return `✅ Tool output within budget (${check.chars.toLocaleString()} chars)`;
  }
  if (check.action === 'summarize') {
    return `⚡ Tool output summarized (${check.chars.toLocaleString()} chars → summary)`;
  }
  return `⚠️ Tool output blocked (${check.chars.toLocaleString()} chars exceeds hard limit)`;
}

// G-002: Agent-callable compaction request
export type CompactionRequest = {
  reason: string;
  targetRatio?: number;
  preserve?: string[];
};

export type CompactionResult = {
  compacted: boolean;
  originalTokens: number;
  compactedTokens: number;
  preserved: string[];
  summary: string;
};

export function requestContextCompaction(
  currentContext: string,
  request: CompactionRequest,
): CompactionResult {
  const originalTokens = estimateContextSize(currentContext);
  
  // Simple compaction: keep first 1000 chars + last 1000 chars, middle summarized
  const maxKeep = 2000;
  if (currentContext.length <= maxKeep) {
    return {
      compacted: false,
      originalTokens,
      compactedTokens: originalTokens,
      preserved: request.preserve || [],
      summary: 'Context already within budget.',
    };
  }
  
  const head = currentContext.slice(0, 1000);
  const tail = currentContext.slice(-1000);
  const middle = currentContext.slice(1000, -1000);
  
  const compacted = [
    head,
    '',
    `## [COMPACTED] ${middle.length.toLocaleString()} chars omitted`,
    `Reason: ${request.reason}`,
    '',
    tail,
  ].join('\n');
  
  return {
    compacted: true,
    originalTokens,
    compactedTokens: estimateContextSize(compacted),
    preserved: request.preserve || [],
    summary: `Compacted from ${originalTokens.toLocaleString()} to ${estimateContextSize(compacted).toLocaleString()} tokens`,
  };
}

export function shouldAutoCompact(context: string): boolean {
  return estimateContextSize(context) > 50_000;
}