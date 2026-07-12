// A4 — Context Budget Trimming Strategy
// Priority order: authority > repo map > symbol outline > snippets > full files
// Never cuts mid-function. Summarizes and marks omitted sections.

export interface ContextSection {
  type: 'authority' | 'repo_map' | 'symbol_outline' | 'snippet' | 'full_file' | 'explicit_target';
  source: string;
  content: string;
  tokens: number;
  priority: number;
  canSummarize: boolean;
}

export interface TrimmedContext {
  context: string;
  omitted: Array<{ source: string; reason: string }>;
  included: ContextSection[];
  usedTokens: number;
  totalTokens: number;
}

export interface Budget {
  maxInputTokens: number;
  maxContextChars: number;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  const bytes = Buffer.byteLength(text, 'utf8');
  const words = text.match(/[\p{L}\p{N}_]+/gu)?.length ?? 0;
  const punctuation = text.match(/[{}()[\];:,.<>/=+*|&!?-]/g)?.length ?? 0;
  const structural = text.match(/\n|\t/g)?.length ?? 0;
  return Math.max(1, Math.ceil(Math.max(bytes / 4, words * 1.25 + punctuation * 0.35 + structural * 0.5)));
}

export function buildStructuredContext(sections: ContextSection[], budget: Budget): TrimmedContext {
  // Sort by priority (1 = highest)
  const sorted = sections.sort((a, b) => a.priority - b.priority);

  const included: ContextSection[] = [];
  const omitted: Array<{ source: string; reason: string }> = [];
  let usedTokens = 0;
  const totalTokens = sorted.reduce((sum, s) => sum + s.tokens, 0);

  for (const section of sorted) {
    const sectionTokens = section.tokens;

    if (usedTokens + sectionTokens <= budget.maxInputTokens) {
      included.push(section);
      usedTokens += sectionTokens;
    } else if (section.canSummarize) {
      const available = budget.maxInputTokens - usedTokens;
      const summary = summarizeSection(section, available);
      if (summary && estimateTokens(summary) > 0) {
        const summarizedSection: ContextSection = {
          ...section,
          content: summary,
          tokens: estimateTokens(summary),
        };
        included.push(summarizedSection);
        usedTokens += summarizedSection.tokens;
        omitted.push({ source: section.source, reason: 'summarized (budget)' });
      } else {
        omitted.push({ source: section.source, reason: 'budget exceeded' });
      }
    } else {
      omitted.push({ source: section.source, reason: 'budget exceeded' });
    }
  }

  const context = included
    .map((s) => {
      if (s.type === 'symbol_outline') {
        return `--- ${s.source} (outline) ---\n${s.content}`;
      }
      if (s.type === 'repo_map') {
        return `--- Repository Map ---\n${s.content}`;
      }
      return s.content;
    })
    .join('\n\n');

  return { context, omitted, included, usedTokens, totalTokens };
}

export function extractSymbolOutline(fileContent: string, filePath: string): string {
  const lines = fileContent.split('\n');
  const outline: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Imports
    if (/^import\s+/.test(line)) {
      outline.push(`L${i + 1}: ${line.trim()}`);
      continue;
    }

    // Exports
    if (/^export\s+/.test(line)) {
      outline.push(`L${i + 1}: ${line.trim()}`);
      continue;
    }

    // Functions / Classes / Interfaces / Types
    const declMatch = line.match(/^(export\s+)?(async\s+)?(function|class|interface|type|enum)\s+(\w+)/);
    if (declMatch) {
      outline.push(`L${i + 1}: ${declMatch[3]} ${declMatch[4]}(...)`);
      continue;
    }

    // Const/let declarations with functions
    const constFnMatch = line.match(/^(export\s+)?const\s+(\w+)\s*[:=]/);
    if (constFnMatch) {
      outline.push(`L${i + 1}: const ${constFnMatch[2]} = ...`);
      continue;
    }

    // Route decorators
    const routeMatch = line.match(/@(Get|Post|Put|Delete|Patch|Controller|Module|Injectable)\s*\(/);
    if (routeMatch) {
      outline.push(`L${i + 1}: @${routeMatch[1]}(...)`);
      continue;
    }

    // Guards / Middleware / Interceptors
    if (/\b(CanActivate|Guard|Middleware|UseGuards|UseInterceptors|Interceptor)\b/.test(line)) {
      outline.push(`L${i + 1}: ${line.trim()}`);
    }
  }

  return outline.join('\n');
}

export function buildRepoMap(repoRoot: string, maxDepth = 2): string {
  // Simple repo map: list directories and key files
  // In production, this could be cached
  const entries: string[] = [];
  
  function scan(dir: string, depth: number): void {
    if (depth > maxDepth) return;
    try {
      const items = require('fs').readdirSync(dir, { withFileTypes: true });
      for (const item of items) {
        if (item.name.startsWith('.') || item.name === 'node_modules') continue;
        const fullPath = require('path').join(dir, item.name);
        const relPath = fullPath.replace(repoRoot, '').replace(/^\\?\//, '');
        if (item.isDirectory()) {
          entries.push(`${'  '.repeat(depth)}📁 ${relPath}/`);
          scan(fullPath, depth + 1);
        } else if (item.name.endsWith('.ts') || item.name.endsWith('.tsx') || item.name.endsWith('.js') || item.name.endsWith('.prisma')) {
          entries.push(`${'  '.repeat(depth)}📄 ${relPath}`);
        }
      }
    } catch {
      // Skip unreadable directories
    }
  }

  scan(repoRoot, 0);
  return entries.slice(0, 200).join('\n');
}

function summarizeSection(section: ContextSection, tokenBudget: number): string | null {
  if (tokenBudget < 50) return null; // Too small to summarize meaningfully

  const paragraphs = section.content.split('\n\n');
  let summary = '';
  let addedCount = 0;

  for (const para of paragraphs) {
    const paraTokens = estimateTokens(para);
    if (estimateTokens(summary) + paraTokens <= tokenBudget) {
      summary += para + '\n\n';
      addedCount++;
    } else {
      const remaining = paragraphs.length - addedCount;
      if (remaining > 0) {
        summary += `[... ${remaining} section${remaining > 1 ? 's' : ''} omitted: budget exceeded ...]`;
      }
      break;
    }
  }

  return summary.trim() || null;
}

// Helper: Create sections from hits + authority docs
export function createContextSections(
  authorityDocs: Array<{ path: string; content: string }>,
  repoRoot: string,
  codeHits: Array<{ path: string; snippet: string }>,
  otherHits: Array<{ path: string; snippet: string }>,
  budget: Budget,
  explicitTargets: Array<{ path: string; content: string; full?: boolean }> = [],
): TrimmedContext {
  const sections: ContextSection[] = [];

  for (const target of explicitTargets) {
    sections.push({
      type: target.full === false ? 'explicit_target' : 'full_file',
      source: target.path,
      content: `--- ${target.path} (explicit target) ---\n${target.content}`,
      tokens: estimateTokens(target.content),
      priority: 0,
      canSummarize: true,
    });
  }

  // 1. Authority docs (priority 1)
  for (const doc of authorityDocs) {
    sections.push({
      type: 'authority',
      source: doc.path,
      content: doc.content,
      tokens: estimateTokens(doc.content),
      priority: 1,
      canSummarize: true,
    });
  }

  // 2. Repo map (priority 2)
  try {
    const repoMap = buildRepoMap(repoRoot);
    sections.push({
      type: 'repo_map',
      source: 'repo_map',
      content: repoMap,
      tokens: estimateTokens(repoMap),
      priority: 2,
      canSummarize: true,
    });
  } catch {
    // Skip repo map if unreadable
  }

  // 3. Symbol outlines for code files (priority 3)
  for (const hit of codeHits) {
    const outline = extractSymbolOutline(hit.snippet, hit.path);
    if (outline.length > 0) {
      sections.push({
        type: 'symbol_outline',
        source: hit.path,
        content: outline,
        tokens: estimateTokens(outline),
        priority: 3,
        canSummarize: false, // Symbol outline is already minimal
      });
    }
  }

  // 4. Relevant snippets (priority 4)
  for (const hit of otherHits) {
    sections.push({
      type: 'snippet',
      source: hit.path,
      content: hit.snippet,
      tokens: estimateTokens(hit.snippet),
      priority: 4,
      canSummarize: true,
    });
  }

  return buildStructuredContext(sections, budget);
}

// Parallel context sharing: build once, share to all roles
export type SharedContext = {
  context: string;
  usedTokens: number;
  totalTokens: number;
  omitted: Array<{ source: string; reason: string }>;
  lockTimestamp: number;
};

export function createSharedContext(
  sections: ContextSection[],
  budget: Budget
): SharedContext {
  const trimmed = buildStructuredContext(sections, budget);
  
  return {
    context: trimmed.context,
    usedTokens: trimmed.usedTokens,
    totalTokens: trimmed.totalTokens,
    omitted: trimmed.omitted,
    lockTimestamp: Date.now(),
  };
}

export function isContextExpired(shared: SharedContext, maxAgeMs = 300000): boolean {
  return Date.now() - shared.lockTimestamp > maxAgeMs;
}
