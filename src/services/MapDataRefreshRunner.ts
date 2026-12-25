import { MapPlace } from "places-shared/overlay";
import { classifyMapRenderPlanChanges, diffMapRenderPlans, summarizeMapRenderPlanDiff, type MapRenderPlan } from "places-shared/render";
import { type MapRenderRequest } from "places-shared/settings";
import { IMapBlockProcessor } from "places-shared/services";
import { getErrorMessage, hashString36 } from "places-shared/utils";

export interface MapDataRefreshLogger {
  debug(message: string, details?: Record<string, unknown>): void;
}

export interface MapDataRefreshRequest {
  provider: IMapBlockProcessor;
  mapContainer: HTMLElement;
  places: MapPlace[];
  renderRequest: MapRenderRequest;
  previousPlan: MapRenderPlan;
  nextPlan: MapRenderPlan;
  providerName?: string;
  logger?: MapDataRefreshLogger;
}

export interface MapDataRefreshResult {
  refreshed: boolean;
  status?: 'requires-rebuild' | 'temporarily-unavailable';
  reason?: string;
}

export async function runMapDataRefresh(request: MapDataRefreshRequest): Promise<MapDataRefreshResult> {
  const {
    provider,
    mapContainer,
    places,
    renderRequest,
    previousPlan,
    nextPlan,
    providerName,
    logger,
  } = request;

  const planDiff = diffMapRenderPlans(previousPlan, nextPlan);

  try {
    const changes = classifyMapRenderPlanChanges(previousPlan, nextPlan, planDiff);
    const capabilities = provider.getIncrementalUpdateCapabilities();
    const unsupported = [...changes].filter(change => !capabilities[change]);

    if (unsupported.length > 0) {
      return {
        refreshed: false,
        status: 'requires-rebuild',
        reason: `provider requires rebuild for: ${unsupported.join(', ')}`,
      };
    }

    logger?.debug('map data update started', {
      provider: providerName,
      places: places.length,
      previousPlanHash: hashString36(previousPlan.signature),
      nextPlanHash: hashString36(nextPlan.signature),
      planDiff: summarizeMapRenderPlanDiff(planDiff),
    });

    const updateStarted = Date.now();
    const result = await provider.updateMapData(mapContainer, places, renderRequest, {
      previousPlan,
      nextPlan,
      planDiff,
    });

    if (!result.updated) {
      logger?.debug('map data update rejected by provider', {
        provider: providerName,
        places: places.length,
        reason: result.reason
      });

      return { refreshed: false, status: result.status, reason: result.reason };
    }

    logger?.debug('map data update complete', {
      provider: providerName,
      places: places.length,
      providerAwaitMs: Date.now() - updateStarted,
    });

    return { refreshed: true };
  } catch (error) {
    logger?.debug('map data update failed', {
      provider: providerName,
      error
    });

    return { refreshed: false, status: 'temporarily-unavailable', reason: getErrorMessage(error) };
  }
}
