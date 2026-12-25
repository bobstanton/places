import { Place } from "places-shared/place";
import { Coordinate, PlacesBoundingBox } from "places-shared/geo";
import { IPlacesService } from "places-shared/services";
import { ServiceCachingDecoratorBase, type SessionCacheStorage } from "../services/ServiceCache";
import { formatCoordinate, hashString36 } from "places-shared/utils";
import type { BoundedSearchOptions, PartialPlacesResultsCallback, PlaceSearchOptions } from "places-shared/services";

export class PlacesCachingDecorator
  extends ServiceCachingDecoratorBase<Place[]>
  implements IPlacesService
{
  private readonly cacheNamespace: string;

  constructor(private wrappedService: IPlacesService, serviceName: string, cacheStorage: SessionCacheStorage<Place[]>, onCacheHit?: () => void, settings?: Readonly<Record<string, string>>) {
    super(cacheStorage, onCacheHit);
    this.cacheNamespace = settings
      ? `${serviceName}:${hashString36(JSON.stringify(Object.entries(settings).sort(([left], [right]) => left.localeCompare(right))))}`
      : serviceName;
  }

  private normalizeQuery(query: string): string {
    return query.toLowerCase().trim().replace(/\s+/g, ' ');
  }

  private generateQueryCacheKey(query: string): string {
    return `${this.cacheNamespace}:query:${this.normalizeQuery(query)}`;
  }

  private generateCoordCacheKey(coord: Coordinate): string {
    // Round coordinates to 5 decimal places (~1m precision)
    return `${this.cacheNamespace}:coord:${formatCoordinate(coord.latitude, coord.longitude, 5)}`;
  }

  private generateBoundsCacheKey(query: string, bounds: PlacesBoundingBox): string {
    const normalizedQuery = this.normalizeQuery(query);
    // Round bounds to 3 decimal places (~100m precision)
    const boundsKey = `${bounds.minLat.toFixed(3)},${bounds.minLng.toFixed(3)},${bounds.maxLat.toFixed(3)},${bounds.maxLng.toFixed(3)}`;

    return `${this.cacheNamespace}:bounds:${normalizedQuery}:${boundsKey}`;
  }

  get supportsUnboundedSearch(): boolean {
    return this.wrappedService.supportsUnboundedSearch !== false;
  }

  async lookupPlace(query: string, onPartialResults?: PartialPlacesResultsCallback, options?: PlaceSearchOptions): Promise<Place[]> {
    if (!this.supportsUnboundedSearch) return [];
    const cacheKey = this.generateQueryCacheKey(query) + JSON.stringify(options ?? {});
    const results = await this.executeWithCache(cacheKey, () =>
      this.wrappedService.lookupPlace(query, onPartialResults, options)
    );

    return results;
  }

  async lookupPlaceByCoordinates(coordinate: Coordinate): Promise<Place[]> {
    const cacheKey = this.generateCoordCacheKey(coordinate);

    return this.executeWithCache(cacheKey, () =>
      this.wrappedService.lookupPlaceByCoordinates(coordinate)
    );
  }

  async lookupPlaceInBounds(query: string, bounds: PlacesBoundingBox, onPartialResults?: PartialPlacesResultsCallback, options?: BoundedSearchOptions): Promise<Place[]> {
    if (!this.wrappedService.lookupPlaceInBounds) {
      return [];
    }

    const cacheKey = this.generateBoundsCacheKey(query, bounds) + JSON.stringify(options ?? {});
    const results = await this.executeWithCache(cacheKey, () =>
      this.wrappedService.lookupPlaceInBounds!(query, bounds, onPartialResults, options)
    );

    return results;
  }
}
