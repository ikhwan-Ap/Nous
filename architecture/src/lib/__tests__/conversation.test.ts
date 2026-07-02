import test from 'node:test';
import assert from 'node:assert/strict';
import {
  userMessageWindow,
  resolveConversationTopic,
  formatTopicShiftBanner,
  formatConversationScopeChoice,
  CONVERSATION_TOPIC_WINDOW,
  type ConversationMessage,
} from '../conversation/conversation.js';

function userMsg(text: string): ConversationMessage {
  return { role: 'user', content: text };
}

function asstMsg(text: string): ConversationMessage {
  return { role: 'assistant', content: text };
}

test('userMessageWindow keeps only the last 5 user messages in order', () => {
  const messages: ConversationMessage[] = [];
  for (let i = 1; i <= 8; i++) {
    messages.push(userMsg(`pesan ${i}`));
    messages.push(asstMsg(`balasan ${i}`));
  }
  const window = userMessageWindow(messages);
  assert.equal(window.length, CONVERSATION_TOPIC_WINDOW);
  assert.deepEqual(window, ['pesan 4', 'pesan 5', 'pesan 6', 'pesan 7', 'pesan 8']);
});

test('userMessageWindow ignores assistant messages and handles array content', () => {
  const messages: ConversationMessage[] = [
    asstMsg('halo'),
    { role: 'user', content: [{ type: 'text', text: 'cek rbac cashier' }] },
  ];
  const window = userMessageWindow(messages);
  assert.deepEqual(window, ['cek rbac cashier']);
});

test('resolveConversationTopic locks a stable project topic', () => {
  const messages: ConversationMessage[] = [
    userMsg('cek role rbac cashier'),
    asstMsg('...'),
    userMsg('permissions.json di backend gimana'),
  ];
  const state = resolveConversationTopic({
    messages,
    question: 'permissions.json di backend gimana',
    projectSlug: 'my-monorepo',
  });
  assert.equal(state.currentTopic, 'project');
  assert.equal(state.ambiguous, false);
});

test('resolveConversationTopic detects project -> hermes_meta shift', () => {
  const messages: ConversationMessage[] = [
    userMsg('cek role rbac cashier permissions.json backend'),
    asstMsg('...'),
    userMsg('cek stock inventory product backend'),
    asstMsg('...'),
    userMsg('sekarang jelaskan project isolation dan topic lock hermes'),
  ];
  const state = resolveConversationTopic({
    messages,
    question: 'sekarang jelaskan project isolation dan topic lock hermes',
    projectSlug: 'my-monorepo',
  });
  assert.equal(state.currentTopic, 'hermes_meta');
  assert.equal(state.priorTopic, 'project');
  assert.equal(state.topicShifted, true);
  assert.match(formatTopicShiftBanner(state), /Topic shift detected: project → hermes_meta/);
});

test('resolveConversationTopic returns scope options when current question is ambiguous', () => {
  const state = resolveConversationTopic({
    messages: [userMsg('runtime hermes vs rbac cashier permissions.json backend SmartPOS')],
    question: 'runtime hermes vs rbac cashier permissions.json backend SmartPOS',
    projectSlug: 'my-monorepo',
  });
  assert.equal(state.ambiguous, true);
  assert.ok(state.scopeOptions && state.scopeOptions.length === 4);
  assert.match(formatConversationScopeChoice(state), /scope 1\/2\/3\/4/);
});

test('formatTopicShiftBanner is empty when no shift', () => {
  const state = resolveConversationTopic({
    messages: [userMsg('cek rbac cashier')],
    question: 'cek rbac cashier',
    projectSlug: 'my-monorepo',
  });
  assert.equal(formatTopicShiftBanner(state), '');
});
