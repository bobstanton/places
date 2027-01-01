import { readOverlayFields } from 'places-shared/services';
import { normalizeFrontmatterTags } from "places-shared/map";
import type { MapPlace } from "places-shared/overlay";
import { resolveMarkerIcon } from "places-shared/map";
import { collectGeoJsonGeometryParts, coordinateFromPosition, parseNamedCoordinate, type Coordinate } from "places-shared/geo";
import type { MapPlaceOverlay } from "places-shared/place";
import { mergePlaceSettings, parsePlaceSettings, querySettingColumns, type MapConfigPatch, type PlaceSettingsLayer } from "places-shared/settings";
import { normalizePropertyName, readNormalizedProperty, scalarToString } from "places-shared/utils";
import { type OverlayLoadMetrics } from "places/core";
import type { GpxCacheLookup } from './GpxGeometryCache';
import { decodeOverlayFieldsDetailedCached } from './OverlayDecodeCache';
import { TrackStyleParser } from 'places/core';

export interface MapPlaceFactoryOptions {
  metrics?: OverlayLoadMetrics;
  gpxCache?: GpxCacheLookup;
  properties: Record<string, unknown>;
  name: string;
  filePath?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  queryRow?: Record<string, unknown>;
  queryPlan?: QueryPlacePlan;
  noteProperties?: Record<string, unknown>;
}

const OVERLAY_BLOB_PROPERTIES = ['overlaysource', 'overlaycache'];

const OMIT_METADATA = new Set(['places', 'settings', ...OVERLAY_BLOB_PROPERTIES, 'content']);

function freezeConfig(value: unknown): void {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return;
  Object.freeze(value);
  for (const nested of Object.values(value)) freezeConfig(nested);
}

export function compileQueryPlacePlan(keys: string[]) {
  const columns = new Map(keys.map(key => [normalizePropertyName(key), key]));

  if (columns.size !== keys.length || OVERLAY_BLOB_PROPERTIES.some(key => columns.has(key)) || columns.has('content')) return undefined;

  const metadataKeys = keys.filter(key => !OMIT_METADATA.has(normalizePropertyName(key)));
  const settingKeys = querySettingColumns(keys);
  const icon = columns.get('icon');
  const location = columns.get('location');
  const recent: { inputs: Record<string, unknown>; layers: PlaceSettingsLayer[]; merged: MapConfigPatch }[] = [];

  return {
    location: (row: Record<string, unknown>) => location ? row[location] : undefined,
    icon: (row: Record<string, unknown>) => icon ? row[icon] : undefined,
    metadata(row: Record<string, unknown>) {
      const result: Record<string, unknown> = {};

      for (const key of metadataKeys) if (row[key] != null) result[key] = row[key];

      return result;
    },
    settings(row: Record<string, unknown>) {
      for (const entry of recent) {
        if (settingKeys.every(key => Object.is(entry.inputs[key], row[key]))) return entry;
      }

      const inputs: Record<string, unknown> = {};
      let reusable = true;

      for (const key of settingKeys) {
        inputs[key] = row[key];
        if (row[key] != null && typeof row[key] === 'object') reusable = false;
      }
      const query = parsePlaceSettings(inputs, 'query');
      const layers: PlaceSettingsLayer[] = [{ source: 'note', values: {} }, { source: 'query', values: query }];
      const merged = mergePlaceSettings(layers);

      if (reusable) {
        freezeConfig(layers);
        freezeConfig(merged);
        recent.unshift({ inputs, layers, merged });
        if (recent.length > 8) recent.pop();
      }

      return { layers, merged };
    },
  };
}

type QueryPlacePlan = ReturnType<typeof compileQueryPlacePlan>;

export function compactOverlayBlobs<T extends Record<string, unknown>>(record: T): T {
  for (const key of Object.keys(record)) {
    if (normalizePropertyName(key) === 'content') { delete record[key]; continue; }
    if (OVERLAY_BLOB_PROPERTIES.includes(normalizePropertyName(key))) (record as Record<string, unknown>)[key] = 'true';
  }

  return record;
}

export function markerIconProperties(properties: Record<string, unknown>, note?: Record<string, unknown>, plan?: QueryPlacePlan) {
  const explicitIcon = (plan ? plan.icon(properties) : readNormalizedProperty(properties, 'icon')) ?? readNormalizedProperty(note, 'icon');

  return { icon: resolveMarkerIcon(explicitIcon), useDefaultIcon: !scalarToString(explicitIcon).trim() };
}

export function createMapPlaceFromProperties(options: MapPlaceFactoryOptions): MapPlace | null {
  const properties = options.properties;
  const plan = options.queryPlan;
  const fields = plan ? undefined : readOverlayFields(properties);
  const location = plan ? plan.location(properties) : fields?.location.value;
  let coordinates: Coordinate | null = parseNamedCoordinate(location);

  if (!coordinates && location !== undefined && location !== null && location !== '') throw new Error('Invalid Location: expected latitude, longitude.');
  const source = fields?.source.value;
  let overlaySource: string | Uint8Array | undefined;

  if (typeof source === 'string') overlaySource = source || undefined;
  else if (source != null) {
    if (!ArrayBuffer.isView(source) || Object.prototype.toString.call(source) !== '[object Uint8Array]') throw new Error('Overlay Source must contain text or bytes.');
    overlaySource = new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  }

  const overlayCache = scalarToString(fields?.cache.value) || undefined;
  const decoded = overlaySource || overlayCache ? decodeOverlayFieldsDetailedCached(options.filePath, overlaySource, overlayCache, readStatHint(properties), options.metrics, overlayCache ? undefined : options.gpxCache) : undefined;

  if (!coordinates && decoded?.overlay) coordinates = coordinatesFromOverlay(decoded.overlay);

  if (!coordinates) {
    if (decoded?.errors.length) throw new Error(decoded.errors.join('; '));
    const contentStatus = scalarToString(readNormalizedProperty(properties, 'content status'));

    if (contentStatus && contentStatus !== 'ready') throw new Error(scalarToString(readNormalizedProperty(properties, 'content error')) || `Overlay contents unavailable (${contentStatus}).`);
    if (source != null || overlayCache) throw new Error('Overlay contains no valid coordinates.');

    return null;
  }

  const noteProperties = options.queryRow ? options.noteProperties : properties;
  const prepared = !noteProperties && plan ? plan.settings(properties) : undefined;
  const settingsLayers: PlaceSettingsLayer[] = prepared?.layers ?? [{ source: 'note', values: noteProperties ? parsePlaceSettings(noteProperties, 'note') : {} }];

  if (!prepared && options.queryRow) settingsLayers.push({ source: 'query', values: parsePlaceSettings(options.queryRow, 'query') });
  const tags = options.tags ?? normalizeFrontmatterTags(readNormalizedProperty(properties, 'tags'));
  const settings = prepared?.merged ?? mergePlaceSettings(settingsLayers);
  const { icon, useDefaultIcon } = markerIconProperties(properties, options.noteProperties, plan);
  const place: MapPlace = {
    latitude: coordinates.latitude,
    longitude: coordinates.longitude,
    name: options.name,
    icon,
    useDefaultIcon,
    tags,
    metadata: plan && !options.metadata && !noteProperties ? plan.metadata(properties) : buildPlaceMetadata(options.noteProperties, options.metadata ?? properties),
    settingsLayers,
    settings,
  };

  if (options.filePath) place.filePath = options.filePath;
  if (options.queryRow) place.queryRow = plan ? options.queryRow : compactOverlayBlobs({ ...options.queryRow });

  if (decoded && (decoded.overlay || decoded.errors.length)) {
    place.overlay = decoded.overlay ? { ...decoded.overlay } : undefined;

    if (decoded.errors.length > 0) {
      place.metadata ??= {};
      place.metadata._overlayLoadErrors = decoded.errors;
    }
  }


  if (place.overlay || settings.trackStyle !== undefined || settings.trackColorBy !== undefined
    || settings.trackDefaultVisibility !== undefined || settings.trackOutline !== undefined) applyPlaceTrackSettings(place);

  return place;
}

function coordinatesFromOverlay(overlay: MapPlaceOverlay): Coordinate | null {
  for (const trackOnly of [true, false]) {
    for (const feature of overlay.geojson.features) {
      if (trackOnly && feature.geometry?.type !== 'LineString' && feature.geometry?.type !== 'MultiLineString') continue;
      const parts = collectGeoJsonGeometryParts(feature.geometry);
      const groups = [...parts.lines, parts.points];

      for (const group of groups) {
        for (const position of group) {
          if (Number.isFinite(position?.[0]) && Number.isFinite(position?.[1]) && Math.abs(position[0]) <= 180 && Math.abs(position[1]) <= 90) return coordinateFromPosition(position);
        }
      }
    }
  }

  return null;
}

export function applyPlaceTrackSettings(place: MapPlace, block: MapConfigPatch = {}): void {
  const layers = [block, ...(place.settingsLayers ?? []).map(layer => layer.values)];

  if (place.overlay && layers.some(values => values.trackStyle !== undefined)) {
    const geojson = place.overlay.geojson;

    place.overlay = { ...place.overlay, geojson: { ...geojson, features: geojson.features.map(feature => ({ ...feature, properties: { ...feature.properties } })) } };
  }

  for (const values of layers) {
    TrackStyleParser.applyStyles(place, values.trackStyle, values.trackColorBy);
    if (values.trackDefaultVisibility !== undefined) place.trackDefaultVisibility = values.trackDefaultVisibility;
    if (values.trackOutline !== undefined) place.trackOutline = values.trackOutline;
  }
}

export function buildPlaceMetadata(note: Record<string, unknown> | undefined, properties: Record<string, unknown>): Record<string, unknown> {
  const values = new Map<string, [string, unknown]>();

  for (const source of [note, properties]) {
    for (const [key, value] of Object.entries(source ?? {})) {
      const normalized = normalizePropertyName(key);

      if (OMIT_METADATA.has(normalized) || value == null) continue;
      values.set(normalized, [key, value]);
    }
  }

  return Object.fromEntries(values.values());
}

function readStatHint(properties: Record<string, unknown>): { mtime: number; size: number } | undefined {
  const mtime = Number(readNormalizedProperty(properties, 'note modified'));
  const size = Number(readNormalizedProperty(properties, 'note size'));

  return Number.isFinite(mtime) && mtime > 0 && Number.isFinite(size) ? { mtime, size } : undefined;
}
