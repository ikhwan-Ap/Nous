import { createHash } from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, unlinkSync, statSync } from 'fs';
import { join } from 'path';

export type CacheSource = 'tool_output' | 'history' | 'user_input' | 'context_pack';

export type CacheEntry = {
  key: string;
  source: CacheSource;
  rawChars: number;
  summaryChars: number;
  createdAt: string;
  expiresAt: string;
  summary: string;
  artifactPath?: string;
  // Fields expected by orchestrator/cache-manager
  originalSize?: number;
  compressedSize?: number;
  compressedContent?: string;
};

// Alias for backward compatibility with cache-manager.ts
export type CompressionCacheEntry = {
  key: string;
  source: CacheSource;
  rawChars: number;
  summaryChars: number;
  createdAt: string;
  expiresAt: string;
  summary: string;
  artifactPath?: string;
  // Required fields for orchestrator
  originalSize: number;
  compressedSize: number;
  compressedContent: string;
};

// Stub class for backward compatibility with cache-manager.ts
export class CompressionCache {
  constructor(private _dbUrl: string) {}

  async check(input: string, projectSlug: string, sessionToken: string, sourceType: CacheSource = 'user_input', toolName = 'unknown'): Promise<{ hit: boolean; entry?: CompressionCacheEntry }> {
    const key = buildCompressionKey(input, projectSlug || 'default', sessionToken, sourceType, toolName);
    const entry = getCompressionCache(key);
    if (entry && entry.originalSize !== undefined && entry.compressedSize !== undefined && entry.compressedContent !== undefined) {
      return { hit: true, entry: entry as CompressionCacheEntry };
    }
    return { hit: false };
  }

  async save(input: string, compressed: string, projectSlug: string, sessionToken: string, sourceType: CacheSource, toolName = 'unknown'): Promise<CompressionCacheEntry> {
    const key = buildCompressionKey(input, projectSlug || 'default', sessionToken, sourceType, toolName);
    const entry: CompressionCacheEntry = {
      key,
      source: sourceType,
      rawChars: input.length,
      summaryChars: compressed.length,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      summary: compressed,
      originalSize: input.length,
      compressedSize: compressed.length,
      compressedContent: compressed,
    };
    putCompressionCache(entry);
    return entry;
  }

  async getStats(): Promise<{ totalEntries: number; totalSaved: number; avgCompression: number }> {
    return getCacheStats();
  }
}

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const CACHE_DIR = join(process.cwd(), 'data', 'compression-cache');

function ensureCacheDir(): void {
  if (!existsSync(CACHE_DIR)) {
    mkdirSync(CACHE_DIR, { recursive: true });
  }
}

function cacheFilePath(key: string): string {
  return join(CACHE_DIR, `${key}.json`);
}

export function buildCompressionKey(input: string, profile?: string, sessionId?: string, source?: string, toolName?: string): string {
  const hash = createHash('sha256');
  hash.update(profile || 'default');
  hash.update(sessionId || 'default');
  hash.update(source || 'unknown');
  hash.update(toolName || 'unknown');
  hash.update(input);
  return hash.digest('hex').slice(0, 32);
}

export function getCompressionCache(key: string): CacheEntry | null {
  ensureCacheDir();
  const path = cacheFilePath(key);
  if (!existsSync(path)) return null;
  
  try {
    const entry = JSON.parse(readFileSync(path, 'utf8')) as CacheEntry;
    if (new Date(entry.expiresAt) < new Date()) {
      // Expired
      return null;
    }
    return entry;
  } catch {
    return null;
  }
}

export function putCompressionCache(entry: CacheEntry): void {
  ensureCacheDir();
  const path = cacheFilePath(entry.key);
  writeFileSync(path, JSON.stringify(entry, null, 2));
}

export function clearExpiredCache(): number {
  ensureCacheDir();
  let cleared = 0;
  const now = new Date();
  
  try {
    const files = readdirSync(CACHE_DIR);
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      
      const filePath = join(CACHE_DIR, file);
      try {
        const entry = JSON.parse(readFileSync(filePath, 'utf8')) as CacheEntry;
        if (new Date(entry.expiresAt) < now) {
          unlinkSync(filePath);
          cleared++;
        }
      } catch {
        // Invalid file, remove it
        try {
          unlinkSync(filePath);
          cleared++;
        } catch {
          // Ignore errors
        }
      }
    }
  } catch {
    // Directory might not exist or be readable
  }
  
  return cleared;
}

export function getCacheStats(): { totalEntries: number; totalSaved: number; avgCompression: number } {
  ensureCacheDir();
  let totalEntries = 0;
  let totalSaved = 0;
  let totalCompression = 0;
  const now = new Date();
  
  try {
    const files = readdirSync(CACHE_DIR);
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      
      const filePath = join(CACHE_DIR, file);
      try {
        const entry = JSON.parse(readFileSync(filePath, 'utf8')) as CacheEntry;
        // Only count non-expired entries
        if (new Date(entry.expiresAt) >= now) {
          totalEntries++;
          const saved = entry.rawChars - entry.summaryChars;
          totalSaved += saved;
          totalCompression += entry.summaryChars / entry.rawChars;
        }
      } catch {
        // Invalid file, skip
      }
    }
  } catch {
    // Directory might not exist or be readable
  }
  
  const avgCompression = totalEntries > 0 ? totalCompression / totalEntries : 1;
  
  return {
    totalEntries,
    totalSaved,
    avgCompression: Math.round(avgCompression * 100) / 100,
  };
}

export function formatCacheHit(entry: CacheEntry): string {
  return [
    `✅ Compression cache HIT`,
    `Key: ${entry.key.slice(0, 8)}...`,
    `Source: ${entry.source}`,
    `Original: ${entry.rawChars.toLocaleString()} chars`,
    `Summary: ${entry.summaryChars.toLocaleString()} chars`,
    `Saved: ${(entry.rawChars - entry.summaryChars).toLocaleString()} chars`,
  ].join('\n');
}

export function formatCacheMiss(key: string): string {
  return `❌ Compression cache MISS (key: ${key.slice(0, 8)}...)`;
}
