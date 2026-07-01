/**
 * Feedback Loop — auto-generate rules from repeated critic patterns.
 * 
 * Flow:
 * 1. post_critic hook captures evaluation results
 * 2. Pattern tracker counts occurrences
 * 3. If pattern repeats N times → propose new rule
 * 4. PM approves → persist to config/rules/
 * 5. Rules loaded into skill context on next run
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { createHash } from 'crypto';

export type CriticPattern = {
  id: string;
  pattern: string;
  category: 'code_quality' | 'security' | 'architecture' | 'naming' | 'other';
  severity: 'critical' | 'high' | 'medium' | 'low';
  occurrences: number;
  firstSeen: string;
  lastSeen: string;
  examples: string[];
};

export type RuleProposal = {
  id: string;
  patternId: string;
  title: string;
  description: string;
  trigger: string;
  action: string;
  status: 'pending' | 'approved' | 'rejected';
  proposedAt: string;
  reviewedAt?: string;
  reviewedBy?: string;
};

export type FeedbackLoopState = {
  patterns: CriticPattern[];
  proposals: RuleProposal[];
  config: {
    minOccurrences: number;
    maxExamples: number;
    autoPropose: boolean;
  };
};

const DEFAULT_STATE: FeedbackLoopState = {
  patterns: [],
  proposals: [],
  config: {
    minOccurrences: 3,
    maxExamples: 5,
    autoPropose: true,
  },
};

function stateFilePath(hermesRoot: string): string {
  return join(hermesRoot, 'data', 'feedback-loop-state.json');
}

function rulesDir(hermesRoot: string): string {
  return join(hermesRoot, 'config', 'rules');
}

export function loadFeedbackState(hermesRoot: string): FeedbackLoopState {
  const path = stateFilePath(hermesRoot);
  try {
    if (existsSync(path)) {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<FeedbackLoopState>;
      // Deep merge to preserve config overrides
      return {
        patterns: Array.isArray(parsed.patterns) ? parsed.patterns : [],
        proposals: Array.isArray(parsed.proposals) ? parsed.proposals : [],
        config: { ...DEFAULT_STATE.config, ...(parsed.config ?? {}) },
      };
    }
  } catch {
    // ignore
  }
  return { ...DEFAULT_STATE };
}

export function saveFeedbackState(hermesRoot: string, state: FeedbackLoopState): void {
  const path = stateFilePath(hermesRoot);
  const dir = join(hermesRoot, 'data');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(path, JSON.stringify(state, null, 2));
}

function normalizePattern(text: string): string {
  // Normalize to detect similar patterns
  return text
    .toLowerCase()
    .replace(/`[^`]+`/g, '`CODE`')
    .replace(/['"][^'"]+['"]/g, '"STRING"')
    .replace(/\d+/g, 'N')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

function hashPattern(normalized: string): string {
  // SHA256-based hash — collision-resistant even with 10k+ patterns
  return `pat_${createHash('sha256').update(normalized).digest('hex').slice(0, 12)}`;
}

function inferCategory(text: string): CriticPattern['category'] {
  const lower = text.toLowerCase();
  if (/security|auth|injection|xss|csrf|secret|password|token/i.test(lower)) return 'security';
  if (/architect|coupling|depend|import|module|boundary/i.test(lower)) return 'architecture';
  if (/naming|convention|camel|snake|prefix|suffix/i.test(lower)) return 'naming';
  if (/type|null|undefined|error|exception|handle/i.test(lower)) return 'code_quality';
  return 'other';
}

function inferSeverity(text: string): CriticPattern['severity'] {
  const lower = text.toLowerCase();
  if (/critical|severe|urgent|blocker/i.test(lower)) return 'critical';
  if (/high|important|major/i.test(lower)) return 'high';
  if (/medium|moderate|should/i.test(lower)) return 'medium';
  return 'low';
}

export type CriticFeedback = {
  issue: string;
  file?: string;
  line?: number;
  suggestion?: string;
  role?: string;
};

/**
 * Record critic feedback and track patterns.
 */
export function recordCriticFeedback(
  hermesRoot: string,
  feedback: CriticFeedback,
): { patternId: string; occurrences: number; proposalGenerated: boolean } {
  const state = loadFeedbackState(hermesRoot);
  const normalized = normalizePattern(feedback.issue);
  const patternId = hashPattern(normalized);
  
  let pattern = state.patterns.find(p => p.id === patternId);
  const now = new Date().toISOString();
  
  if (pattern) {
    pattern.occurrences++;
    pattern.lastSeen = now;
    if (pattern.examples.length < state.config.maxExamples) {
      pattern.examples.push(feedback.issue.slice(0, 500));
    }
  } else {
    pattern = {
      id: patternId,
      pattern: normalized,
      category: inferCategory(feedback.issue),
      severity: inferSeverity(feedback.issue),
      occurrences: 1,
      firstSeen: now,
      lastSeen: now,
      examples: [feedback.issue.slice(0, 500)],
    };
    state.patterns.push(pattern);
  }
  
  // Check if we should auto-propose a rule
  let proposalGenerated = false;
  if (
    state.config.autoPropose &&
    pattern.occurrences >= state.config.minOccurrences &&
    !state.proposals.some(p => p.patternId === patternId)
  ) {
    const proposal: RuleProposal = {
      id: `prop_${Date.now().toString(36)}`,
      patternId,
      title: `Auto-rule: ${pattern.category} pattern (${pattern.occurrences} occurrences)`,
      description: `Detected recurring pattern: ${pattern.pattern}`,
      trigger: pattern.pattern,
      action: `Flag ${pattern.severity} ${pattern.category} issue`,
      status: 'pending',
      proposedAt: now,
    };
    state.proposals.push(proposal);
    proposalGenerated = true;
  }
  
  saveFeedbackState(hermesRoot, state);
  
  return {
    patternId,
    occurrences: pattern.occurrences,
    proposalGenerated,
  };
}

/**
 * List pending rule proposals.
 */
export function listPendingProposals(hermesRoot: string): RuleProposal[] {
  const state = loadFeedbackState(hermesRoot);
  return state.proposals.filter(p => p.status === 'pending');
}

/**
 * Approve a rule proposal → persist to config/rules/
 */
export function approveProposal(
  hermesRoot: string,
  proposalId: string,
  reviewedBy: string,
): { success: boolean; rulePath?: string; error?: string } {
  const state = loadFeedbackState(hermesRoot);
  const proposal = state.proposals.find(p => p.id === proposalId);
  
  if (!proposal) {
    return { success: false, error: 'Proposal not found' };
  }
  
  if (proposal.status !== 'pending') {
    return { success: false, error: `Proposal already ${proposal.status}` };
  }
  
  const pattern = state.patterns.find(p => p.id === proposal.patternId);
  if (!pattern) {
    return { success: false, error: 'Pattern not found' };
  }
  
  // Persist rule
  const dir = rulesDir(hermesRoot);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  
  const ruleFile = `${pattern.category}-${proposal.id}.md`;
  const rulePath = join(dir, ruleFile);
  
  const ruleContent = `---
id: ${proposal.id}
title: ${proposal.title}
category: ${pattern.category}
severity: ${pattern.severity}
trigger: ${proposal.trigger}
autoGenerated: true
approvedBy: ${reviewedBy}
approvedAt: ${new Date().toISOString()}
---

# ${proposal.title}

${proposal.description}

## Pattern

\`\`\`
${pattern.pattern}
\`\`\`

## Examples

${pattern.examples.map((ex, i) => `${i + 1}. ${ex}`).join('\n')}

## Action

${proposal.action}

---
*Auto-generated from feedback loop. ${pattern.occurrences} occurrences detected.*
`;

  writeFileSync(rulePath, ruleContent);
  
  // Update proposal status
  proposal.status = 'approved';
  proposal.reviewedAt = new Date().toISOString();
  proposal.reviewedBy = reviewedBy;
  saveFeedbackState(hermesRoot, state);
  
  return { success: true, rulePath };
}

/**
 * Reject a rule proposal.
 */
export function rejectProposal(
  hermesRoot: string,
  proposalId: string,
  reviewedBy: string,
): { success: boolean; error?: string } {
  const state = loadFeedbackState(hermesRoot);
  const proposal = state.proposals.find(p => p.id === proposalId);
  
  if (!proposal) {
    return { success: false, error: 'Proposal not found' };
  }
  
  proposal.status = 'rejected';
  proposal.reviewedAt = new Date().toISOString();
  proposal.reviewedBy = reviewedBy;
  saveFeedbackState(hermesRoot, state);
  
  return { success: true };
}

/**
 * Get feedback loop stats.
 */
export function getFeedbackStats(hermesRoot: string): {
  totalPatterns: number;
  pendingProposals: number;
  approvedRules: number;
  rejectedProposals: number;
  topPatterns: Array<{ id: string; pattern: string; occurrences: number; category: string }>;
} {
  const state = loadFeedbackState(hermesRoot);
  
  return {
    totalPatterns: state.patterns.length,
    pendingProposals: state.proposals.filter(p => p.status === 'pending').length,
    approvedRules: state.proposals.filter(p => p.status === 'approved').length,
    rejectedProposals: state.proposals.filter(p => p.status === 'rejected').length,
    topPatterns: state.patterns
      .sort((a, b) => b.occurrences - a.occurrences)
      .slice(0, 10)
      .map(p => ({
        id: p.id,
        pattern: p.pattern,
        occurrences: p.occurrences,
        category: p.category,
      })),
  };
}
