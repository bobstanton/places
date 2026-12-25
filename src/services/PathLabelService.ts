import { applyContextOverrides, parsePathLabelRoles, segmentLabelValues, type PathLabelRole } from 'places/core';
import { MapPlace } from "places-shared/overlay";
import type { ResolvedMapConfig } from 'places-shared/settings';
import type { UnitsSystem } from 'places-shared/units';
import { buildPathLabelFeatures, buildSegmentedPathLabelFeatures, getPathLabelSegments } from "places-shared/services";
import { buildPlaceTemplateContext, createLabelResolver, createPlaceLabelResolver, resolvePlaceLabelTemplate } from "./PlaceLabelTemplate";
import type * as GeoJSON from 'geojson';
import { overlayGeometrySignature } from "places-shared/track";
import { canReuseLabelContext, labelInputSignature, type LabelResultCache } from './LabelResultCache';
import { LoopYieldController } from 'places/core/strategies';

// The block-setting fields used for path-overlay labels (the resolved track.labels.* values).
type PathLabelBlockSettings = Pick<ResolvedMapConfig,
  'showLabels' | 'trackLabelsVisibility' | 'trackLabelsStart' | 'trackLabelsMidpoint' | 'trackLabelsEnd'>;

interface PathLabelSlot {
  role: PathLabelRole;
  settingKey: 'trackLabelsStart' | 'trackLabelsMidpoint' | 'trackLabelsEnd';
  template: string;
}

function placeOverride(place: MapPlace, key: PathLabelSlot['settingKey']): string | undefined {
  const value = place.settings?.[key];

  return typeof value === "string" ? value : undefined;
}

export async function injectPathLabels(
  places: MapPlace[],
  block: PathLabelBlockSettings,
  units: UnitsSystem,
  cache?: LabelResultCache<GeoJSON.Feature[]>,
): Promise<{ resolvedSegments: number; labels: number; yieldCount: number; yieldMs: number }> {
  const loop = new LoopYieldController(8);
  let resolvedSegments = 0;
  let labels = 0;

  const slots: PathLabelSlot[] = [
    { role: "start", settingKey: "trackLabelsStart", template: block.trackLabelsStart },
    { role: "mid", settingKey: "trackLabelsMidpoint", template: block.trackLabelsMidpoint },
    { role: "end", settingKey: "trackLabelsEnd", template: block.trackLabelsEnd },
  ];

  const processPlace = async (place: MapPlace): Promise<void> => {
    const roles = parsePathLabelRoles(place.settings?.trackLabelsVisibility ?? block.trackLabelsVisibility);
    const overlay = place.overlay;
    const geojson = overlay?.geojson;

    if (!overlay || !geojson?.features) return;

    overlay.pathLabels = [];
    if (!block.showLabels || roles.size === 0 || !place.filePath) return;

    const templates: Record<PathLabelRole, string> = { start: "", mid: "", end: "" };

    for (const slot of slots) {
      if (!roles.has(slot.role)) continue;
      templates[slot.role] = placeOverride(place, slot.settingKey) ?? slot.template;
    }

    if (!Object.values(templates).some(Boolean)) return;
    const inputKey = cache ? labelInputSignature(place, Object.values(templates)) : undefined;
    const cacheKey = inputKey ? `${inputKey}:${overlayGeometrySignature(geojson)}:${units}` : undefined;
    const cached = cache?.get(cacheKey);

    if (cached) {
      overlay.pathLabels = cloneLabels(cached);

      return;
    }

    let emptyResolution = false;

    const resolveSet = async (resolver: ReturnType<typeof createLabelResolver>): Promise<Record<PathLabelRole, string>> => {
      const resolved: Record<PathLabelRole, string> = { start: "", mid: "", end: "" };

      await Promise.all(slots.map(async (slot) => {
        if (!templates[slot.role]) return;
        resolved[slot.role] = await resolvePlaceLabelTemplate(place, templates[slot.role], resolver);
        if (!resolved[slot.role]) emptyResolution = true;
      }));

      return resolved;
    };

    const segments = getPathLabelSegments(geojson);

    resolvedSegments += segments.length;

    if (segments.length <= 1) {
      overlay.pathLabels = buildPathLabelFeatures(geojson, await resolveSet(createPlaceLabelResolver(place)));
    } else {
      const perSegment: Record<PathLabelRole, string>[] = [];

      const reuse = cache ? inputKey !== undefined : canReuseLabelContext(Object.values(templates));
      const shared = reuse ? buildPlaceTemplateContext(place) : undefined;
      const resolver = shared && createLabelResolver(shared);

      for (let index = 0; index < segments.length; index++) {
        const context = shared ?? buildPlaceTemplateContext(place);

        applyContextOverrides(context, segmentLabelValues(segments[index], index, segments.length, units));
        perSegment.push(await resolveSet(resolver ?? createLabelResolver(context)));

        await loop.yieldIfNeeded();
      }

      overlay.pathLabels = buildSegmentedPathLabelFeatures(segments, perSegment);
    }

    if (cacheKey && !emptyResolution) cache?.set(cacheKey, cloneLabels(overlay.pathLabels));
  };

  for (const place of places) {
    if (!place.overlay?.geojson?.features) continue;
    await processPlace(place);
    labels += place.overlay?.pathLabels?.length ?? 0;

    await loop.yieldIfNeeded();
  }

  return { resolvedSegments, labels, ...loop.getStats() };
}

function cloneLabels(features: GeoJSON.Feature[]): GeoJSON.Feature[] {
  return features.map(feature => feature.geometry.type === 'Point'
    ? { ...feature, properties: { ...feature.properties }, geometry: { ...feature.geometry, coordinates: [...feature.geometry.coordinates] } }
    : { ...feature, properties: { ...feature.properties } });
}
