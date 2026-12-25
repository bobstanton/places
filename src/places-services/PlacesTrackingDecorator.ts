import { logger as rootLogger } from "places-shared/utils";
import { Place } from "places-shared/place";
import { Coordinate, PlacesBoundingBox } from "places-shared/geo";
import { IPlacesService } from "places-shared/services";
import type { BoundedSearchOptions, PartialPlacesResultsCallback, PlaceSearchOptions } from "places-shared/services";
import { ServiceTrackingDecoratorBase } from "../ServiceDecorators";
import { API_USAGE_SERVICES, type ApiUsageOrigin, type ApiUsageRecorder } from "places-shared/services";

const logger = rootLogger.scope('PlacesSearch');

export class PlacesTrackingDecorator
  extends ServiceTrackingDecoratorBase
  implements IPlacesService
{
  constructor(private wrappedService: IPlacesService, serviceName: string, recorder: ApiUsageRecorder, origin?: ApiUsageOrigin) {
    super(recorder, serviceName, API_USAGE_SERVICES.geocoding, origin);
  }

  get supportsUnboundedSearch(): boolean {
    return this.wrappedService.supportsUnboundedSearch !== false;
  }

  async lookupPlace(query: string, onPartialResults?: PartialPlacesResultsCallback, options?: PlaceSearchOptions): Promise<Place[]> {
    logger.debug(`Query: "${query}"`);
    return this.executeAndTrack(() => this.wrappedService.lookupPlace(query, onPartialResults, options));
  }

  async lookupPlaceByCoordinates(coordinate: Coordinate): Promise<Place[]> {
    logger.debug(`Reverse geocode: ${coordinate.latitude}, ${coordinate.longitude}`);
    return this.executeAndTrack(() => this.wrappedService.lookupPlaceByCoordinates(coordinate));
  }

  async lookupPlaceInBounds(query: string, bounds: PlacesBoundingBox, onPartialResults?: PartialPlacesResultsCallback, options?: BoundedSearchOptions): Promise<Place[]> {
    if (!this.wrappedService.lookupPlaceInBounds) {
      return [];
    }

    logger.debug(`Query in bounds: "${query}" (${bounds.minLat},${bounds.minLng} to ${bounds.maxLat},${bounds.maxLng})`);
    return this.executeAndTrack(() => this.wrappedService.lookupPlaceInBounds!(query, bounds, onPartialResults, options));
  }
}
