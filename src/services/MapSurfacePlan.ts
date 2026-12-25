import { createMapRenderPlan, EMPTY_BOUNDS_SIGNATURE, resolveCameraIntent, withPlanCamera, type CreateMapRenderPlanOptions, type MapCameraIntent, type MapRenderPlan } from 'places-shared/render';
import { TrackInspectionService } from './TrackInspectionService';
import { DEFAULT_SETTINGS } from 'places-shared/settings';
import PlacesPlugin from '../main';
import type { ResolvedMapSettings } from './MapSettingsResolver';

type SurfacePlanInput = Omit<CreateMapRenderPlanOptions, 'config' | 'clusteringEnabled' | 'camera' | 'terrainDem' | 'reliefDem'> & {
  resolved: Pick<ResolvedMapSettings, 'config' | 'clusteringEnabled'>;
  camera?: MapCameraIntent;
};

function hostCapabilities() {
  return {
    placeNoteHost: PlacesPlugin.placeNoteHost,
    reverseGeocodeHost: PlacesPlugin.reverseGeocodeHost,
    popupRenderers: PlacesPlugin.getPopupRenderers(),
  };
}

export function withHostCapabilities(plan: MapRenderPlan): MapRenderPlan {
  const runtime = plan.runtime;
  const host = hostCapabilities();

  if (runtime.placeNoteHost && runtime.reverseGeocodeHost && runtime.popupRenderers === host.popupRenderers) return plan;
  return { ...plan, runtime: {
    ...runtime, ...host,
    placeNoteHost: runtime.placeNoteHost ?? host.placeNoteHost,
    reverseGeocodeHost: runtime.reverseGeocodeHost ?? host.reverseGeocodeHost,
  } };
}

export function dataCamera(config: ResolvedMapSettings['config'], source: SurfacePlanInput['source']) {
  return resolveCameraIntent(config, source, { rememberedFit: 'ignore' });
}

export function buildMapSurfacePlan({ resolved, camera, ...input }: SurfacePlanInput) {
  const { config, clusteringEnabled } = resolved;
  const terrain = PlacesPlugin.resolveTerrainRuntime(config);
  let inspectTrack = input.inspectTrack;

  if (!inspectTrack && (input.surfaceKind === 'places-block' || input.surfaceKind === 'bases-view')) {
    const source = input.source;
    const inspector = new TrackInspectionService(() => PlacesPlugin.settings, config.trackSpeedWindow);

    inspectTrack = (place, coordinate, signal) => inspector.inspect(place, coordinate, source?.path ?? '', signal);
  }
  const plan = createMapRenderPlan({
    ...input,
    config,
    clusteringEnabled,
    camera: camera ?? dataCamera(config, input.source),
    terrainDem: terrain.terrainDem,
    reliefDem: terrain.reliefDem,
    ...hostCapabilities(),
    inspectTrack,
    trackLoader: input.trackLoader ?? PlacesPlugin.getTrackDataService(),
  });

  return { plan: withEmptyMapCamera(plan), errors: terrain.errors.map(error => ({ ...error, type: 'Terrain' })) };
}

function withEmptyMapCamera(plan: MapRenderPlan): MapRenderPlan {
  const { camera } = plan;

  if (plan.config.basemap || plan.boundsSignature !== EMPTY_BOUNDS_SIGNATURE || camera.kind === 'preserve') return plan;
  if (camera.kind === 'explicit' && camera.center && camera.zoom !== undefined) return plan;

  const settings = PlacesPlugin.settings;
  const [latitude, longitude] = settings?.initialCenter ?? DEFAULT_SETTINGS.initialCenter;
  const explicit = camera.kind === 'explicit' ? camera : undefined;

  return withPlanCamera(plan, {
    kind: 'explicit',
    center: explicit?.center ?? [longitude, latitude],
    zoom: explicit?.zoom ?? settings?.initialZoom ?? DEFAULT_SETTINGS.initialZoom,
  });
}

export function buildLoadingMapPlan(input: Omit<SurfacePlanInput, 'places' | 'overlays' | 'dataState'>) {
  return buildMapSurfacePlan({
    ...input, dataState: 'loading', places: [], overlays: [],
    camera: input.camera ?? resolveCameraIntent(input.resolved.config, input.source),
  }).plan;
}
