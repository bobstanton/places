export class SessionCacheStorage<T> {
  private static readonly MAX_ENTRIES = 500;
  private cache = new Map<string, T>();

  get(key: string): T | undefined {
    const entry = this.cache.get(key);

    if (entry === undefined) return;
    this.cache.delete(key);
    this.cache.set(key, entry);

    return entry;
  }

  set(key: string, data: T): void {
    this.cache.set(key, data);

    if (this.cache.size > SessionCacheStorage.MAX_ENTRIES) {
      const oldest = this.cache.keys().next().value;

      if (oldest !== undefined) this.cache.delete(oldest);
    }
  }
}

export abstract class ServiceCachingDecoratorBase<T> {
  constructor(protected readonly cacheStorage: SessionCacheStorage<T>, private readonly onCacheHit?: () => void) {}

  protected async executeWithCache(cacheKey: string, fn: () => Promise<T>): Promise<T> {
    const cached = this.cacheStorage.get(cacheKey);

    if (cached !== undefined) {
      this.onCacheHit?.();

      return cached;
    }

    const result = await fn();

    this.cacheStorage.set(cacheKey, result);

    return result;
  }
}
