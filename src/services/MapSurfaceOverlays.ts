import type { MapRenderPlan } from 'places-shared/render';
import type { OverlayResult } from 'places-shared/overlay';
import { getErrorMessage } from 'places-shared/utils';
import PlacesPlugin from '../main';
import type { OverlayService } from './OverlayService';
import { createOverlayLoadProgress, renderMapContentErrors } from './MapSurfaceChrome';
import { getMapSurfaceController } from './MapSurfaceControllers';

export const OVERLAY_ERRORS_CLASS = 'places-map-overlay-error';

export async function loadSurfaceOverlays(options: {
  sourcePath: string;
  host: HTMLElement;
  container: HTMLElement;
  service: OverlayService;
  overlays: unknown;
  waypointLabelTemplate?: string;
  waypointIconMappings?: readonly string[];
  isStale: () => boolean;
  buildPlan: (result: OverlayResult) => MapRenderPlan;
}): Promise<void> {
  const { host, container, service, overlays, waypointLabelTemplate, isStale } = options;
  if (isStale()) return;
  const retry = () => loadSurfaceOverlays(options);
  const progress = createOverlayLoadProgress(host);

  try {
    const result = await service.loadOverlays(overlays, waypointLabelTemplate, { sourcePath: options.sourcePath, units: PlacesPlugin.settings.units, waypointIconMappings: options.waypointIconMappings });

    if (isStale()) return;
    const controller = getMapSurfaceController(container);

    if (controller && (result.overlays.length || result.presetRequests?.length)) {
      controller.setPlan(options.buildPlan(result), { source: 'async-overlays' });
      await controller.reconcile();
    }

    if (!isStale()) renderMapContentErrors(host, result.errors.map(e => ({ ...e, type: 'Overlay' })), OVERLAY_ERRORS_CLASS, retry);
  } catch (error) {
    if (!isStale()) renderMapContentErrors(host, [{ path: 'overlays', error: getErrorMessage(error), type: 'Overlay' }], OVERLAY_ERRORS_CLASS, retry);
  } finally {
    progress.remove();
  }
}
