import { CompressionCache, type CompressionCacheEntry } from './compression-cache.js';

export interface CacheManager {
  shouldCompress(input: string): boolean;
  getCompressed(input: string, projectSlug: string, sessionToken: string): Promise<CompressionCacheEntry | null>;
  storeCompressed(input: string, compressed: string, projectSlug: string, sessionToken: string, sourceType: string): Promise<CompressionCacheEntry>;
  getCompressedForSource(input: string, projectSlug: string, sessionToken: string, sourceType: string, toolName?: string): Promise<CompressionCacheEntry | null>;
  storeCompressedForSource(input: string, compressed: string, projectSlug: string, sessionToken: string, sourceType: string, toolName?: string): Promise<CompressionCacheEntry>;
  invalidate(hash: string): Promise<void>;
  getStats(): Promise<{ totalEntries: number; totalSaved: number; avgCompression: number }>;
}

export class HermesCacheManager implements CacheManager {
  private cache: CompressionCache;
  private threshold: number = 10000; // Compress kalau input > 10K chars

  constructor(dbUrl: string) {
    this.cache = new CompressionCache(dbUrl);
  }

  shouldCompress(input: string): boolean {
    return input.length > this.threshold;
  }

  async getCompressed(input: string, projectSlug: string, sessionToken: string): Promise<CompressionCacheEntry | null> {
    const result = await this.cache.check(input, projectSlug, sessionToken);
    if (result.hit && result.entry) {
      return result.entry;
    }
    return null;
  }

  async storeCompressed(input: string, compressed: string, projectSlug: string, sessionToken: string, sourceType: string): Promise<CompressionCacheEntry> {
    return await this.cache.save(input, compressed, projectSlug, sessionToken, sourceType as any);
  }

  async getCompressedForSource(input: string, projectSlug: string, sessionToken: string, sourceType: string, toolName = 'unknown'): Promise<CompressionCacheEntry | null> {
    const result = await this.cache.check(input, projectSlug, sessionToken, sourceType as any, toolName);
    return result.hit && result.entry ? result.entry : null;
  }

  async storeCompressedForSource(input: string, compressed: string, projectSlug: string, sessionToken: string, sourceType: string, toolName = 'unknown'): Promise<CompressionCacheEntry> {
    return await this.cache.save(input, compressed, projectSlug, sessionToken, sourceType as any, toolName);
  }

  async invalidate(hash: string): Promise<void> {
    // Not implemented — cache auto-expire
  }

  async getStats(): Promise<{ totalEntries: number; totalSaved: number; avgCompression: number }> {
    return await this.cache.getStats();
  }
}
