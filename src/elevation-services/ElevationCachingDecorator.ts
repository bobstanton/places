import { Coordinate } from "places-shared/geo";
import { IElevationService, ElevationProfile } from "places-shared/services";
import { ServiceCachingDecoratorBase, type SessionCacheStorage } from "../services/ServiceCache";
import { formatCoordinate } from "places-shared/utils";

export class ElevationCachingDecorator
  extends ServiceCachingDecoratorBase<ElevationProfile>
  implements IElevationService
{
  constructor(private wrappedService: IElevationService, private serviceName: string, cacheStorage: SessionCacheStorage<ElevationProfile>, onCacheHit?: () => void) {
    super(cacheStorage, onCacheHit);
  }

  getProviderName(): string {
    return this.wrappedService.getProviderName();
  }

  private generateCoordinatesCacheKey(prefix: string, coordinates: Coordinate[]): string {
    // Round to 5 decimal places (~1 m); near-identical coordinate lists share a key.
    const keyBase = coordinates
      .map(coord => formatCoordinate(coord.latitude, coord.longitude, 5))
      .join("|");

    return `${this.serviceName}:${prefix}:${keyBase}`;
  }

  async getElevationProfile(coordinates: Coordinate[]): Promise<ElevationProfile> {
    const cacheKey = this.generateCoordinatesCacheKey("profile", coordinates);

    return this.executeWithCache(cacheKey, () =>
      this.wrappedService.getElevationProfile(coordinates)
    );
  }
}
