import { hasGpxWaypoints, type MapPlace } from 'places-shared/overlay';
import { applyWaypointIconsToGeoJson, matchMarkerIconRule, resolveDefaultMarkerIcon, resolveWaypointIcon, resolveMarkerIcon, waypointMappings, type MarkerStyleConfig, MarkerStyleService } from 'places-shared/map';
import { cascadeRules, type MapBlockSettings } from 'places-shared/settings';
import type { PerformanceMonitor } from 'places-shared/utils';
import PlacesPlugin from '../main';
import { applyMarkerPresentation } from './MarkerPresentation';
import { applyPlaceTrackSettings } from './MapPlaceFactory';
import { prepareWaypointLabels } from './OverlayService';
import type { LabelTemplateResult, PlaceLabelOutcome } from './LabelTemplateService';
import { injectPathLabels } from './PathLabelService';
import type { PlaceLabelCaches } from './LabelResultCache';
import type { ResolvedMapSettings } from './MapSettingsResolver';

export interface PlaceBatchOptions {
  readonly batchSettings: ResolvedMapSettings;
  readonly labelCaches?: PlaceLabelCaches;
  readonly labelOutcomes: WeakMap<MapPlace, PlaceLabelOutcome>;
  readonly perf: PerformanceMonitor;
}

export function applyPlaceIconRules(places: MapPlace[], config: MapBlockSettings): void {
  const { markerIconRules, waypointIconMappings } = config;
  const mappings = waypointMappings(waypointIconMappings);

  for (const place of places) {
    const local = place.settings;
    const waypointRules = local?.waypointIconMappings
      ? waypointMappings(cascadeRules('waypointIconMappings', waypointIconMappings, local.waypointIconMappings))
      : mappings;

    if (place.metadata?.isWaypoint) {
      place.icon = resolveWaypointIcon({ name: place.name, symbol: place.metadata.waypointSymbol, type: place.metadata.waypointType }, waypointRules) ?? resolveMarkerIcon();
    } else if (place.useDefaultIcon) {
      const rules = local?.markerIconRules;
      const match = rules && matchMarkerIconRule(place.tags, place.name, place.filePath, rules);

      place.icon = match ?? resolveDefaultMarkerIcon(place.tags, place.name, place.filePath, rules?.length === 0 ? rules : markerIconRules);
    }

    if (place.overlay?.geojson) {
      place.overlay = { ...place.overlay, geojson: applyWaypointIconsToGeoJson(place.overlay.geojson, waypointRules) };
    }
  }
}

export async function postProcessPlaces(places: MapPlace[], blockSettings: MapBlockSettings, options: PlaceBatchOptions, styleConfig: MarkerStyleConfig) {
  const { perf, batchSettings: resolvedSettings } = options;
  const stylesStarted = performance.now();

  applyPlaceIconRules(places, resolvedSettings.config);
  const profile = perf.measure('process-styles', () =>
    MarkerStyleService.processPlaces(places, styleConfig, { profile: PlacesPlugin.settings.developerMode }), { places: places.length });

  if (profile) {
    perf.mark('style-profile', {
      ...profile,
      instrumentationMs: Math.max(0, profile.totalMs - profile.metadataContextMs - profile.attributesAndZoomMs - profile.iconStyleMs - profile.labelStyleMs),
    });
  }
  const stylesMs = performance.now() - stylesStarted;
  const labelsStarted = performance.now();
  const markerCacheBefore = options.labelCaches?.markers.stats();
  const pathCacheBefore = options.labelCaches?.paths.stats();
  const waypointTemplate = resolvedSettings.config.waypointLabelTemplate;

  let hasGeometry = false;
  let hasImages = !!blockSettings.iconImage;

  for (const place of places) {
    applyPlaceTrackSettings(place, resolvedSettings.config);
    hasImages ||= !!place.settings?.iconImage;
    const overlay = place.overlay;

    if (!overlay?.geojson) continue;
    hasGeometry = true;
    if (!hasGpxWaypoints(overlay.geojson)) continue;
    const geojson = await prepareWaypointLabels(overlay.geojson, place.filePath ?? place.name, waypointTemplate);

    place.overlay = { ...overlay, geojson };
  }

  await applyMarkerPresentation(places, blockSettings, options.labelCaches, hasImages ? PlacesPlugin.getApp() : undefined, options);

  if (hasGeometry) {
    const pathLabelProfile = await perf.measureAsync('inject-path-labels', () => injectPathLabels(places, blockSettings, PlacesPlugin.settings.units, options.labelCaches?.paths));

    perf.mark('path-label-profile', pathLabelProfile);
  }

  for (const [kind, cache, before] of [
    ['marker', options.labelCaches?.markers, markerCacheBefore],
    ['path', options.labelCaches?.paths, pathCacheBefore],
  ] as const) {
    if (!cache || !before) continue;
    const after = cache.stats();

    perf.mark('label-cache', {
      kind, hits: after.hits - before.hits, misses: after.misses - before.misses,
      bypasses: after.bypasses - before.bypasses, entries: after.entries,
    });
  }

  const labelsMs = performance.now() - labelsStarted;

  return { stylesMs, labelsMs };
}

function getStyleRules(defaultRules: string | undefined, blockRules: string | readonly string[] | undefined, selfNoteMap: boolean) {
  if (Array.isArray(blockRules) && !blockRules.length) return [];
  const defaults = MarkerStyleService.parseRules(defaultRules);
  const applicableDefaults = selfNoteMap ? MarkerStyleService.withoutZoomVisibility(defaults) : defaults;

  return [...applicableDefaults, ...MarkerStyleService.parseRules(blockRules)];
}

export function buildStyleConfig(blockSettings: MapBlockSettings, selfNoteMap: boolean, month = new Date().getMonth() + 1): MarkerStyleConfig {
  return {
    ...blockSettings, month,
    iconStyles: getStyleRules(PlacesPlugin.settings.defaultIconStyles, blockSettings.iconStyles, selfNoteMap),
    iconImageStyles: MarkerStyleService.parseRules(blockSettings.iconImageStyles),
    labelStyles: getStyleRules(PlacesPlugin.settings.defaultLabelStyles, blockSettings.labelStyles, selfNoteMap)
  };
}

export function summarizeLabelOutcomes(places: MapPlace[], blockSettings: MapBlockSettings, outcomes: WeakMap<MapPlace, PlaceLabelOutcome>): LabelTemplateResult | undefined {
  if (!blockSettings.labelTemplate && !places.some(place => place.settings?.labelTemplate !== undefined)) return;
  const result: LabelTemplateResult = { successCount: 0, errors: [] };
  const reported = new Set<string>();

  for (const place of places) {
    const outcome = outcomes.get(place);

    if (!outcome?.error) result.successCount++;
    else {
      const template = place.settings?.labelTemplate ?? blockSettings.labelTemplate ?? '';

      if (outcome.templateError && reported.has(template)) continue;
      if (outcome.templateError) reported.add(template);
      result.errors.push(outcome.error);
    }
  }

  return result;
}
