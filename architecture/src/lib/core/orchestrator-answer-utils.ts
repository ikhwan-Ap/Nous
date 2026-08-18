import type { CriticReport } from '../composer/critic.js';

export type NousAwareness = 'KNOWS' | 'PARTIALLY' | 'DOESNT_KNOW' | 'GENERAL_KNOWLEDGE' | 'MEMORY_HIT' | 'CHALLENGE' | 'NEEDS_CLARIFICATION' | 'SMALL_TALK';

export function deriveAwareness(input: {
  memoryHit: boolean;
  challengeSignal: boolean;
  llmUsed: boolean;
  hitCount: number;
  confidence: number;
}): NousAwareness {
  if (input.challengeSignal) return 'CHALLENGE';
  if (input.memoryHit) return 'MEMORY_HIT';
  if (input.hitCount >= 3 && input.confidence >= 70) return 'KNOWS';
  if (input.hitCount > 0) return 'PARTIALLY';
  if (input.llmUsed) return 'GENERAL_KNOWLEDGE';
  return 'DOESNT_KNOW';
}

/**
 * Loop-break gate. The deterministic critic's `usable` verdict is NOT an
 * acceptance-authoritative PASS — it means "no deterministic objection found".
 * Never break the LLM retry loop on a report carrying a provable contradiction;
 * give the model a chance to correct it.
 */
export function shouldBreakLlmLoop(critic: CriticReport): boolean {
  if (critic.contradictionDetected) return false;
  return critic.verdict === 'usable' || critic.confidence >= 70;
}

/**
 * Knowledge-persistence gate (critic-level). Block caching as authoritative
 * fact when a deterministic contradiction is present, even if confidence is
 * otherwise high. Answer-quality heuristics (low-information, raw-leak,
 * unsafe-absence) are applied by the caller alongside this gate.
 */
export function shouldPersistKnowledge(critic: CriticReport): boolean {
  if (critic.verdict === 'discuss_further') return false;
  if (critic.contradictionDetected) return false;
  if (critic.confidence < 50) return false;
  return true;
}

export function cleanLlmAnswer(raw: string): string {
  const withoutTag = raw.replace(/^\[LLM:[^\n]+\]\n?/, '').trim();
  const lines = withoutTag.split('\n');
  const metaKeywords = '(project|domain|intent|base confidence|prior work(?: hits)?|owner|risk|review|pm gate|runtime|scope|scopeconf|ownership)';
  const bullet = new RegExp(`^-\\s*${metaKeywords}\\b`, 'i');
  const bare = new RegExp(`^${metaKeywords}\\s*:`, 'i');
  while (lines.length) {
    const line = lines[0].trim();
    if (!line) { lines.shift(); continue; }
    if (/^(the user is asking|i am acting|context provided:?|context:|berdasarkan instruksi|berdasarkan prompt)/i.test(line)) { lines.shift(); continue; }
    if (bullet.test(line) || bare.test(line)) { lines.shift(); continue; }
    break;
  }
  return lines.join('\n').trim();
}

export function isLowInformationAnswer(answer: string): boolean {
  const text = answer.toLowerCase();
  return /tidak cukup informasi|belum cukup bukti|context kurang|data project terbatas|tidak punya data internal/.test(text);
}

export function hasRawSnippetLeak(answer: string): boolean {
  return /processed_reference_candidate|draft_domain_registry|source_batch|retrieval_policy|authority_level|context yang diberikan mencakup|path fragment|draft marker|raw snippet|```txt|\.{3,}\s*$|###\s+.*\.(md|yaml|ts|js)|^\s*\d+\.\s+.*\.(md|yaml|ts|js)\s*:/im.test(answer);
}

export function mapRouteRoleToOrchestratorRole(routeRole: string | null | undefined): 'architect' | 'planner' | 'reviewer' | 'audit' | 'executor' | null {
  if (!routeRole) return null;
  switch (routeRole) {
    case 'architect':
      return 'architect';
    case 'planner':
      return 'planner';
    case 'light_rag':
    case 'light_simple':
    case 'light':
      return 'reviewer';
    case 'reviewer':
      return 'reviewer';
    case 'audit':
      return 'audit';
    case 'executor':
      return 'executor';
    default:
      return null;
  }
}
