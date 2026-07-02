import { classifyProjectDomain, formatScopeChoice, scopeOptionsFor, type DomainClassification, type DomainMode, type ScopeOption } from '../core/domain.js';

export type ConversationMessage = {
  role?: string;
  content?: unknown;
};

export type ConversationTopicState = {
  currentTopic: DomainMode;
  priorTopic: DomainMode | null;
  topicShifted: boolean;
  ambiguous: boolean;
  scopeOptions?: ScopeOption[];
  scope?: DomainClassification;
  userWindow: string[];
};

export const CONVERSATION_TOPIC_WINDOW = 5;

function contentToText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text?: unknown }).text || '') : ''))
    .join(' ')
    .trim();
}

export function userMessageWindow(messages: ConversationMessage[] | undefined, size = CONVERSATION_TOPIC_WINDOW): string[] {
  if (!Array.isArray(messages)) return [];
  const out: string[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== 'user') continue;
    const text = contentToText(message.content);
    if (text) out.unshift(text);
    if (out.length >= size) break;
  }
  return out;
}

function stableTopicFrom(scopes: DomainClassification[]): DomainMode | null {
  const known = scopes.filter((scope) => scope.mode !== 'ambiguous' && scope.mode !== 'off_topic');
  if (!known.length) return null;
  const last = known[known.length - 1];
  const same = known.filter((scope) => scope.mode === last.mode).length;
  if (same >= 2 || last.confidence >= 75) return last.mode;
  return last.mode;
}

export function resolveConversationTopic(input: {
  messages?: ConversationMessage[];
  question: string;
  projectSlug: string;
}): ConversationTopicState {
  const priorWindow = userMessageWindow(input.messages).filter((text) => text !== input.question);
  const priorScopes = priorWindow.map((text) => classifyProjectDomain(text, input.projectSlug));
  const priorTopic = stableTopicFrom(priorScopes);
  const scope = classifyProjectDomain(input.question, input.projectSlug);
  const currentTopic = scope.mode;
  const ambiguous = currentTopic === 'ambiguous';
  const topicShifted = !!priorTopic && !ambiguous && priorTopic !== currentTopic;
  return {
    currentTopic,
    priorTopic,
    topicShifted,
    ambiguous,
    scopeOptions: ambiguous ? (scope.scopeOptions ?? scopeOptionsFor(input.projectSlug)) : undefined,
    scope,
    userWindow: [...priorWindow, input.question].slice(-CONVERSATION_TOPIC_WINDOW),
  };
}

export function formatTopicShiftBanner(state: ConversationTopicState): string {
  if (!state.topicShifted || !state.priorTopic) return '';
  return [
    `Topic shift detected: ${state.priorTopic} → ${state.currentTopic}.`,
    'Previous-topic memory recall cleared for this turn.',
  ].join('\n');
}

export function formatConversationScopeChoice(state: ConversationTopicState): string {
  return formatScopeChoice({
    ...(state.scope as DomainClassification),
    scopeOptions: state.scopeOptions,
  });
}
