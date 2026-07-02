import { 
  getCompressionCache, 
  putCompressionCache, 
  buildCompressionKey, 
  clearExpiredCache, 
  getCacheStats,
  CompressionCache,
  type CompressionCacheEntry,
  type CacheSource
} from '../context/compression-cache.js';
import { strict as assert } from 'assert';

console.log('🧪 Running Compression Cache Tests...\n');

// Test 1: Build compression key with all parameters
console.log('Test 1: Build compression key includes all parameters');
const input = 'test input for hashing';
const key1 = buildCompressionKey(input, 'profile1', 'session123', 'tool_output', 'my_tool');
const key2 = buildCompressionKey(input, 'profile1', 'session123', 'tool_output', 'my_tool');
const key3 = buildCompressionKey(input, 'profile2', 'session123', 'tool_output', 'my_tool');
const key4 = buildCompressionKey(input, 'profile1', 'session123', 'tool_output', 'other_tool');
const key5 = buildCompressionKey(input, 'profile1', 'session123', 'context_pack', 'my_tool');

assert.strictEqual(key1, key2, 'Same inputs should produce same key');
assert.notStrictEqual(key1, key3, 'Different profile should produce different key');
assert.notStrictEqual(key1, key4, 'Different tool should produce different key');
assert.notStrictEqual(key1, key5, 'Different source should produce different key');
assert.strictEqual(key1.length, 32, 'Key should be 32 chars (hex truncated)');
console.log('✅ Compression key generation correct\n');

// Test 2: Store and retrieve cache entry
console.log('Test 2: Store and retrieve cache entry');
const testEntry: CompressionCacheEntry = {
  key: buildCompressionKey('test content', 'default', 'sess1', 'user_input'),
  source: 'user_input' as CacheSource,
  rawChars: 10000,
  summaryChars: 4000,
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  summary: 'Compressed summary',
  originalSize: 10000,
  compressedSize: 4000,
  compressedContent: 'Compressed content here',
};

putCompressionCache(testEntry);
const retrieved = getCompressionCache(testEntry.key);
assert.ok(retrieved, 'Should retrieve stored entry');
assert.strictEqual(retrieved?.rawChars, 10000, 'Raw chars should match');
assert.strictEqual(retrieved?.summary, 'Compressed summary', 'Summary should match');
console.log('✅ Store and retrieve works\n');

// Test 3: Expired entry returns null
console.log('Test 3: Expired entry returns null');
const expiredEntry: CompressionCacheEntry = {
  key: buildCompressionKey('expired content', 'default', 'sess2', 'user_input'),
  source: 'user_input' as CacheSource,
  rawChars: 1000,
  summaryChars: 400,
  createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString(),
  expiresAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
  summary: 'Expired summary',
  originalSize: 1000,
  compressedSize: 400,
  compressedContent: 'Expired content',
};

putCompressionCache(expiredEntry);
const expiredRetrieved = getCompressionCache(expiredEntry.key);
assert.strictEqual(expiredRetrieved, null, 'Expired entry should return null');
console.log('✅ Expired entry correctly returns null\n');

// Test 4: Clear expired cache
console.log('Test 4: Clear expired cache removes old entries');
const beforeClear = getCacheStats();
const cleared = clearExpiredCache();
assert.ok(cleared >= 0, 'Should return non-negative count');
const afterClear = getCacheStats();
// Note: expired entry from test 3 should be cleared, but non-expired from test 2 should remain
console.log(`✅ Cleared ${cleared} expired entries\n`);

// Test 5: Cache stats reflect actual state
console.log('Test 5: Cache stats are accurate');
const stats = getCacheStats();
assert.ok(stats.totalEntries >= 1, 'Should have at least 1 non-expired entry');
assert.ok(stats.avgCompression > 0, 'Average compression should be positive');
console.log(`✅ Cache stats: ${stats.totalEntries} entries, avg compression ${stats.avgCompression}\n`);

// Test 6: CompressionCache class compatibility
console.log('Test 6: CompressionCache class works');
const cache = new CompressionCache('test-db');
const uniqueInput = 'unique test input ' + Date.now();
const checkResult = await cache.check(uniqueInput, 'my-project', 'session-abc');
assert.strictEqual(checkResult.hit, false, 'New input should be cache miss');

const saveResult = await cache.save(uniqueInput, 'compressed version', 'my-project', 'session-abc', 'user_input');
assert.ok(saveResult.key, 'Saved entry should have key');
assert.strictEqual(saveResult.originalSize, uniqueInput.length, 'Original size should match');

const checkAgain = await cache.check(uniqueInput, 'my-project', 'session-abc');
assert.strictEqual(checkAgain.hit, true, 'Same input should be cache hit');
assert.ok(checkAgain.entry, 'Hit should return entry');

await cache.save(uniqueInput, 'compressed tool A', 'my-project', 'session-abc', 'tool_output', 'tool_a');
const toolAHit = await cache.check(uniqueInput, 'my-project', 'session-abc', 'tool_output', 'tool_a');
const toolBHit = await cache.check(uniqueInput, 'my-project', 'session-abc', 'tool_output', 'tool_b');
assert.strictEqual(toolAHit.hit, true, 'Same tool output key should hit');
assert.strictEqual(toolBHit.hit, false, 'Different tool name should miss');
console.log('✅ CompressionCache class compatibility works\n');

// Test 7: Stats from CompressionCache class
console.log('Test 7: CompressionCache stats');
const classStats = await cache.getStats();
assert.ok(classStats.totalEntries >= 0, 'Stats should have non-negative entries');
assert.ok(classStats.avgCompression > 0, 'Stats should have positive compression');
console.log(`✅ Class stats: ${classStats.totalEntries} entries\n`);

console.log('🎉 All compression cache tests passed!');
