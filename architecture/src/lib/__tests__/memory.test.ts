import test from 'node:test';
import assert from 'node:assert/strict';
import { fingerprint, questionTokens, classifyDomain, scanPriorWork, formatMemoryStats, shouldRecallEntry, trustTier, type MemoryStats } from '../conversation/memory.js';

// trust tier guard

test('trustTier ranks promoted and curated above llm_general', () => {
  assert.ok(trustTier('canonical') > trustTier('curated'));
  assert.ok(trustTier('promoted') > trustTier('curated'));
  assert.ok(trustTier('curated') > trustTier('llm_general'));
  assert.ok(trustTier('usable') > trustTier('llm_general'));
  assert.ok(trustTier('metadata_index') > trustTier('llm_general'));
});

test('trustTier defaults unknown labels to a low-but-not-lowest tier', () => {
  assert.equal(trustTier('llm_general'), 1);
  assert.equal(trustTier(undefined), 1);
  assert.equal(trustTier('something_else'), 2);
});

// fingerprint

test('fingerprint produces consistent output for same input', () => {
  const a = fingerprint('tolong cek kondisi stock inventory');
  const b = fingerprint('tolong cek kondisi stock inventory');
  assert.equal(a, b);
});

test('fingerprint ignores stopwords', () => {
  const a = fingerprint('tolong bantu saya cek status stock inventory');
  const b = fingerprint('cek stock inventory');
  assert.equal(a, b);
});

test('fingerprint normalizes capitalization', () => {
  const a = fingerprint('Stock Inventory');
  const b = fingerprint('stock inventory');
  assert.equal(a, b);
});

test('fingerprint handles empty input', () => {
  const result = fingerprint('');
  assert.ok(result.length === 24, 'fingerprint should return 24-char hex even for empty input');
});

test('fingerprint handles special characters', () => {
  const fp = fingerprint('product.stock_balance check!');
  assert.ok(typeof fp === 'string' && fp.length === 24);
});

// questionTokens

test('questionTokens returns unique tokens', () => {
  const tokens = questionTokens('stock stock stock inventory inventory');
  assert.equal(tokens.length, 2);
  assert.ok(tokens.includes('stock'));
  assert.ok(tokens.includes('inventory'));
});

test('questionTokens filters stopwords and short tokens', () => {
  const tokens = questionTokens('saya tolong cek stock rbac ok');
  assert.ok(tokens.includes('stock'));
  assert.ok(tokens.includes('rbac'));
  assert.ok(!tokens.includes('saya'));
  assert.ok(!tokens.includes('ok'));
});

test('questionTokens handles empty input', () => {
  const tokens = questionTokens('');
  assert.equal(tokens.length, 0);
});

// classifyDomain

test('classifyDomain detects laundry keywords', () => {
  assert.equal(classifyDomain('masalah cucian laundry'), 'laundry');
});

test('classifyDomain detects rbac keywords', () => {
  assert.equal(classifyDomain('cek permission role rbac'), 'rbac');
  assert.equal(classifyDomain('owner asisten'), 'rbac');
});

test('classifyDomain detects stock keywords', () => {
  assert.equal(classifyDomain('cek stok inventory'), 'stock');
  assert.equal(classifyDomain('product.stock'), 'stock');
});

test('classifyDomain detects payment keywords', () => {
  assert.equal(classifyDomain('payment gateway refund'), 'payment');
});

test('classifyDomain detects notification keywords', () => {
  assert.equal(classifyDomain('notifikasi whatsapp'), 'notification');
});

test('classifyDomain detects restaurant keywords', () => {
  assert.equal(classifyDomain('kds table meja'), 'restaurant');
});

test('classifyDomain detects superadmin keywords', () => {
  assert.equal(classifyDomain('superadmin breadcrumb platform'), 'superadmin');
});

test('classifyDomain detects smartpos keywords', () => {
  assert.equal(classifyDomain('jelaskan smartpos'), 'smartpos');
  assert.equal(classifyDomain('cek shift session dashboard'), 'smartpos');
});

test('classifyDomain routes cashier/role to rbac (not smartpos)', () => {
  assert.equal(classifyDomain('cek rbac cashier role'), 'rbac');
  assert.equal(classifyDomain('permission cashier'), 'rbac');
});

test('classifyDomain falls back to general', () => {
  assert.equal(classifyDomain('halo apa kabar'), 'general');
  assert.equal(classifyDomain('random text tanpa keyword'), 'general');
});

// scanPriorWork

test('scanPriorWork finds matching lines in known ledger files', () => {
  const hits = scanPriorWork('D:/App/laragon/www/JS-Project/hermes', 'stock inventory');
  assert.ok(Array.isArray(hits));
});

test('scanPriorWork returns empty for nonsense query', () => {
  const hits = scanPriorWork('D:/App/laragon/www/JS-Project/hermes', 'xyzzyplugh');
  assert.equal(hits.length, 0);
});

test('scanPriorWork returns empty when root does not exist', () => {
  const hits = scanPriorWork('/nonexistent/path', 'stock inventory');
  assert.equal(hits.length, 0);
});

// formatMemoryStats

test('formatMemoryStats shows offline message for null stats', () => {
  const result = formatMemoryStats(null, 'my-monorepo');
  assert.ok(result.includes('offline'));
  assert.ok(result.includes('my-monorepo'));
});

test('formatMemoryStats includes project slug', () => {
  const stats: MemoryStats = {
    totalKnowledge: 10,
    activeKnowledge: 8,
    supersededKnowledge: 1,
    rejectedKnowledge: 1,
    totalFeedback: 5,
    feedbackByType: { challenge: 2, confirmation: 3 },
    topTopics: [{ topic: 'stock', count: 4, reuseTotal: 12 }],
    recent: [{
      topic: 'stock',
      question: 'cek stock',
      verdict: 'curated',
      confidence: 80,
      reusedCount: 2,
      createdAt: '2026-06-07T10:00:00.000Z',
    }],
  };
  const result = formatMemoryStats(stats, 'my-monorepo');
  assert.ok(result.includes('my-monorepo'));
  assert.ok(result.includes('total=10'));
  assert.ok(result.includes('active=8'));
  assert.ok(result.includes('stock'));
});

test('formatMemoryStats handles empty knowledge', () => {
  const stats: MemoryStats = {
    totalKnowledge: 0,
    activeKnowledge: 0,
    supersededKnowledge: 0,
    rejectedKnowledge: 0,
    totalFeedback: 0,
    feedbackByType: {},
    topTopics: [],
    recent: [],
  };
  const result = formatMemoryStats(stats, 'empty-project');
  assert.ok(result.includes('belum ada knowledge'));
});

// conversation topic isolation

test('shouldRecallEntry allows same conversation topic', () => {
  assert.equal(shouldRecallEntry({ candidateConversationTopic: 'project', candidateConfidence: 70, currentConversationTopic: 'project' }), true);
});

test('shouldRecallEntry blocks different conversation topic', () => {
  assert.equal(shouldRecallEntry({ candidateConversationTopic: 'project', candidateConfidence: 95, currentConversationTopic: 'hermes_meta' }), false);
});

test('shouldRecallEntry allows unknown fallback only at high confidence', () => {
  assert.equal(shouldRecallEntry({ candidateConversationTopic: 'unknown', candidateConfidence: 79, currentConversationTopic: 'project' }), false);
  assert.equal(shouldRecallEntry({ candidateConversationTopic: 'unknown', candidateConfidence: 80, currentConversationTopic: 'project' }), true);
});

test('shouldRecallEntry can disable unknown fallback for topic shift turn', () => {
  assert.equal(shouldRecallEntry({ candidateConversationTopic: 'unknown', candidateConfidence: 95, currentConversationTopic: 'hermes_meta', allowUnknownFallback: false }), false);
});
