import { decodeCachePayload, encodeCachePayload, isZstdCachePayload, type ZstdCachePayload } from "places-shared/compression";
import { isRecord, logger as rootLogger } from "places-shared/utils";
import { type CachedRouteOverlay, isCachedRouteOverlay, ROUTE_OVERLAY_MAX_CACHE_ENTRIES, type RouteOverlayCacheStorage } from 'places/core';

const logger = rootLogger.scope('Settings');

type StoredRoutes = Record<string, { t: number; d: ZstdCachePayload }>;

export class RouteOverlayCacheData implements RouteOverlayCacheStorage {
  private readonly cache: StoredRoutes = {};

  constructor(private readonly save: () => Promise<void>) {}

  merge(raw: unknown): void {
    if (!isRecord(raw)) return;

    for (const [key, entry] of Object.entries(raw)) {
      if (!isRecord(entry) || typeof entry.t !== 'number' || !isZstdCachePayload(entry.d)) continue;
      if (this.cache[key]?.t >= entry.t) continue;
      this.cache[key] = { t: entry.t, d: entry.d };
    }
    this.prune(this.cache);
  }

  snapshot(): StoredRoutes {
    return { ...this.cache };
  }

  async get(key: string): Promise<CachedRouteOverlay | null> {
    const cache = this.cache;
    const entry = cache[key];

    if (!entry) return null;

    try {
      const decoded = { t: entry.t, d: decodeCachePayload(entry.d) };

      if (isCachedRouteOverlay(decoded)) return decoded;
    } catch (error) {
      logger.warn('Route overlay cache entry could not be decoded', error);
    }

    delete cache[key];

    return null;
  }

  async set(key: string, entry: CachedRouteOverlay): Promise<void> {
    const cache = this.cache;

    cache[key] = { t: entry.t, d: encodeCachePayload(entry.d) };
    this.prune(cache);

    await this.save();
  }

  private prune(cache: StoredRoutes): void {
    const entries = Object.entries(cache)
      .map(([key, entry]) => ({ key, timestamp: entry.t }));

    if (entries.length <= ROUTE_OVERLAY_MAX_CACHE_ENTRIES) return;

    for (const entry of entries
      .sort((left, right) => left.timestamp - right.timestamp)
      .slice(0, entries.length - ROUTE_OVERLAY_MAX_CACHE_ENTRIES)) {
      delete cache[entry.key];
    }
  }
}
