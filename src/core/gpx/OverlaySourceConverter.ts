import type { OverlayLoadMetrics } from "../OverlayLoadMetrics";
import { MapPlaceOverlay, OverlayTrackData } from 'places-shared/place';
import { PolylineCodec, extractTrackDataFromGeoJson, readGeoJsonCoordTimes } from 'places-shared/track';
import { meters, type Meters } from 'places-shared/units';
import { coordinateFromPosition, isValidCoordinate, isGeoJsonFeature, isGeoJsonFeatureCollection, isGeoJsonGeometry } from 'places-shared/geo';
import type * as GeoJson from 'geojson';
import * as GpxParser from './GpxParser';
import * as FitParser from './FitParser';
import { parseCsvCoordinates } from './CsvCoordinateParser';
import { TRACK_MEASUREMENT_FIELDS, type RawTrackPoint } from './TrackPointProcessor';
import { selectPrimaryPaths, type TrackDocumentModel } from './TrackDocumentModel';
import { serializeTrackDocumentToGpx } from './TrackDocumentGpx';
import { gpxWaypointToFeature } from './GpxWaypointFeature';
import { dispatchOverlayFormat, overlayFormatFromPath, type OverlayContentFormat, type OverlayPathFormat } from '../overlay/OverlayFormatDispatcher';
import { isFitBytes } from '../overlay/FitSignature';
import { isRecord } from 'places-shared/utils';

export interface OverlayConversionOptions {
  metrics?: OverlayLoadMetrics;
  deferTrackData?: boolean;
  primaryPathsOnly?: boolean;
}

export type OverlaySourceFormat = OverlayContentFormat;
export type { OverlayPathFormat };

export function detectOverlayFormat(content: string): OverlaySourceFormat;
export function detectOverlayFormat(path: string, options: { sourceType: 'path' }): OverlayPathFormat;
export function detectOverlayFormat(source: string, options?: { sourceType?: 'content' | 'path' }): OverlaySourceFormat | OverlayPathFormat;

export function detectOverlayFormat(source: string, options?: { sourceType?: 'content' | 'path' }): OverlaySourceFormat | OverlayPathFormat {
  if (options?.sourceType === 'path') {
    return detectOverlayPathFormat(source);
  }

  const format = dispatchOverlayFormat({ content: source, allowTrack: true });

  if (format === 'unknown' || format === 'md' || format === 'image') {
    throw new Error('Unable to determine overlay source format.');
  }

  return format;
}

function detectOverlayPathFormat(path: string): OverlayPathFormat {
  return overlayFormatFromPath(path);
}

export function convertOverlaySourceToGeoJson(content: string | Uint8Array, format?: OverlaySourceFormat, options: OverlayConversionOptions = {}): MapPlaceOverlay {
  const convert = (): MapPlaceOverlay => {
    if (typeof content !== 'string') {
      if (isFitBytes(content) && (format === undefined || format === 'fit')) {
        return convertTrackDocumentToGeoJson(FitParser.parseModel(content), options);
      }

      content = new TextDecoder('utf-8', { fatal: true }).decode(content);
    }

    const detectedFormat = format ?? detectOverlayFormat(content);

    switch (detectedFormat) {
      case 'geojson':
        return convertGeoJsonSource(content, options);
      case 'gpx':
        return convertTrackDocumentToGeoJson(GpxParser.parseModel(content), options);
      case 'fit':
        return convertTrackDocumentToGeoJson(FitParser.parseModel(content), options);
      case 'csv':
        return convertCsvToGeoJson(content, options);
      case 'polyline':
        return convertPolylineToGeoJson(content);
      default:
        throw new Error('Unknown overlay source format.');
    }
  };

  return options.metrics ? options.metrics.measure('parse', convert) : convert();
}

export function convertOverlaySourceToGpx(content: string, format?: OverlaySourceFormat, fallbackName = 'Track'): string {
  const detectedFormat = format ?? detectOverlayFormat(content);

  if (detectedFormat === 'gpx') {
    return content;
  }

  if (detectedFormat === 'fit') {
    return serializeTrackDocumentToGpx(FitParser.parseModel(content));
  }

  const overlay = convertOverlaySourceToGeoJson(content, detectedFormat);

  return convertGeoJsonToGpx(overlay.geojson, fallbackName);
}

function convertGeoJsonSource(content: string, options: OverlayConversionOptions): MapPlaceOverlay {
  return overlayFromFeatures(normalizeTrackGeoJson(JSON.parse(content)), options);
}

export function normalizeTrackGeoJson(parsed: unknown): GeoJson.FeatureCollection {

  let geojson: GeoJson.FeatureCollection;

  if (isGeoJsonFeatureCollection(parsed)) {
    geojson = parsed;
  } else if (isGeoJsonFeature(parsed)) {
    geojson = { type: 'FeatureCollection', features: [parsed] };
  } else if (isGeoJsonGeometry(parsed)) {
    geojson = {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: {}, geometry: parsed }]
    };
  } else {
    throw new Error('Overlay source is not valid GeoJson.');
  }

  const features: GeoJson.Feature[] = [];
  const position = (value: unknown): boolean => Array.isArray(value) && value.length >= 2
    && Number.isFinite(value[0]) && Number.isFinite(value[1]);
  const positions = (value: unknown): boolean => Array.isArray(value) && value.every(position);
  const lines = (value: unknown): boolean => Array.isArray(value) && value.every(positions);
  const append = (feature: GeoJson.Feature, geometry: GeoJson.Geometry | null, suffix = ''): void => {
    if (!geometry) return;

    if (geometry.type === 'GeometryCollection') {
      if (!Array.isArray(geometry.geometries)) throw new Error('Overlay source contains invalid geometry.');
      geometry.geometries.forEach((child, index) => append(feature, child, `${suffix}:${index}`));

      return;
    }

    const valid = geometry.type === 'Point' ? position(geometry.coordinates)
      : geometry.type === 'LineString' || geometry.type === 'MultiPoint' ? positions(geometry.coordinates)
      : geometry.type === 'MultiLineString' || geometry.type === 'Polygon' ? lines(geometry.coordinates)
      : geometry.type === 'MultiPolygon' && Array.isArray(geometry.coordinates) && geometry.coordinates.every(lines);

    if (!valid) throw new Error('Overlay source contains invalid coordinates.');

    if (geometry.type === 'MultiPoint') {
      geometry.coordinates.forEach((coordinates, index) => append(feature, { type: 'Point', coordinates }, `${suffix}:${index}`));

      return;
    }

    features.push(suffix ? { ...feature, geometry, ...(feature.id !== undefined ? { id: `${feature.id}${suffix}` } : {}) } : feature);
  };

  for (const feature of geojson.features) append(feature, feature.geometry);
  return { ...geojson, features };
}

function overlayFromFeatures(geojson: GeoJson.FeatureCollection, options: OverlayConversionOptions): MapPlaceOverlay {

  if (options.deferTrackData) {
    if (options.metrics) options.metrics.counts.deferredOverlays++;

    return { geojson, track: null };
  }

  const track = options.metrics ? options.metrics.measure('extract', () => extractTrackDataFromGeoJson(geojson)) : extractTrackDataFromGeoJson(geojson);

  return { geojson, track };
}

export function convertTrackDocumentToGeoJson(model: TrackDocumentModel, options: OverlayConversionOptions = {}): MapPlaceOverlay {
  const features: GeoJson.Feature[] = [];
  const allElevations: Meters[] = [];
  let allTimes: number[] | undefined;
  let pointCount = 0;

  for (const waypoint of model.waypoints) {
    features.push(gpxWaypointToFeature(waypoint, { includeElevationCoordinate: true }));
  }

  const appendLines = (name: string | undefined, rawSegments: RawTrackPoint[][], description?: string): void => {
    const nonempty = rawSegments.filter(segment => segment.length > 0);
    const segmentTimes: string[][] = [];
    const segments = nonempty.map(segment => {
      const hasTimes = segment.some(point => Number.isFinite(point.time?.getTime()));

      segmentTimes.push(hasTimes ? segment.map(point => Number.isFinite(point.time?.getTime()) ? point.time!.toISOString() : '') : []);
      if (hasTimes && !options.deferTrackData) allTimes ??= new Array<number>(pointCount).fill(Number.NaN);
      if (allTimes) for (const point of segment) allTimes.push(point.time?.getTime() ?? Number.NaN);
      pointCount += segment.length;

      return segment.map(point => {
        if (!options.deferTrackData && point.elevationMeters !== undefined) allElevations.push(point.elevationMeters);

        return point.elevationMeters === undefined
          ? [point.longitude, point.latitude]
          : [point.longitude, point.latitude, point.elevationMeters];
      });
    });

    if (segments[0]) {
      const geometry: GeoJson.LineString | GeoJson.MultiLineString = segments.length === 1
        ? { type: 'LineString', coordinates: segments[0] }
        : { type: 'MultiLineString', coordinates: segments };
      const coordTimes = segments.length === 1 ? segmentTimes[0] : segmentTimes;
      const hasTimes = segmentTimes.some(times => times.some(Boolean));
      const coordMeasurements: Record<string, (number | null)[] | (number | null)[][]> = {};

      for (const field of TRACK_MEASUREMENT_FIELDS) {
        if (!nonempty.some(segment => segment.some(point => Number.isFinite(point[field])))) continue;
        const values = nonempty.map(segment => segment.map(point => Number.isFinite(point[field]) ? point[field]! : null));

        coordMeasurements[field] = segments.length === 1 && values[0] ? values[0] : values;
      }

      features.push({
        type: 'Feature',
        properties: { name, ...(description ? { description } : {}), ...(hasTimes ? { coordTimes } : {}), ...(Object.keys(coordMeasurements).length ? { coordMeasurements } : {}) },
        geometry,
      });
    }
  };

  const paths = options.primaryPathsOnly ? selectPrimaryPaths(model) : model.tracks;

  for (const track of paths) appendLines(track.name, track.segments, track.description);
  if (!options.primaryPathsOnly) {
    for (const route of model.routes) appendLines(route.name, [route.points], route.description);
  }

  const geojson: GeoJson.FeatureCollection = { type: 'FeatureCollection', features };

  if (options.deferTrackData) {
    if (options.metrics) options.metrics.counts.deferredOverlays++;

    return { geojson, track: null };
  }

  const track: OverlayTrackData = {};

  if (allElevations.length > 0) {
    track.elevation = allElevations;
  }

  if (allTimes) {
    track.time = allTimes;
  }

  if (model.waypoints.length > 0) {
    track.waypoints = model.waypoints;
  }

  return { geojson, track: Object.keys(track).length > 0 ? track : undefined };
}

export function convertCsvToGeoJson(content: string, options: OverlayConversionOptions = {}, overlayStyle?: GeoJson.GeoJsonProperties): MapPlaceOverlay {
  const { rows, header, rawPoints } = parseCsvCoordinates(content);

  if (!rows.length) throw new Error('No valid coordinates found in CSV');
  const name = header.indexOf('name');
  const icon = header.indexOf('icon');
  const description = header.findIndex(column => column === 'description' || column === 'desc');
  const asPoints = rows.length === 1 || (overlayStyle && rows.some(row => row.values[name]?.trim() || row.values[icon]?.trim()));

  if (asPoints) {
    const features: GeoJson.Feature[] = rows.map(row => {
      const symbol = row.values[icon]?.trim();
      const coordinates = [row.longitude, row.latitude];

      if (row.elevation !== undefined) coordinates.push(row.elevation);

      return {
        type: 'Feature',
        properties: {
          ...(row.values[name] && { name: row.values[name] }),
          ...(row.values[description] && { description: row.values[description] }),
          ...(symbol && { icon: symbol, 'marker-symbol': symbol }),
          ...(row.time && { time: row.time.toISOString() }),
        },
        geometry: { type: 'Point', coordinates },
      };
    });

    return overlayFromFeatures({ type: 'FeatureCollection', features }, options);
  }

  const overlay = convertTrackDocumentToGeoJson({
    metadata: {}, routes: [], waypoints: [], tracks: [{ segments: [rawPoints] }],
  }, options);

  if (overlayStyle) Object.assign(overlay.geojson.features[0]?.properties ?? {}, overlayStyle);

  return overlay;
}

function convertPolylineToGeoJson(encodedPolyline: string): MapPlaceOverlay {
  const coordinates = PolylineCodec.decode(encodedPolyline);

  const geoJsonCoords: [number, number][] = coordinates.map(coord => [coord.longitude, coord.latitude]);

  const geojson: GeoJson.FeatureCollection = {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      properties: {},
      geometry: { type: 'LineString', coordinates: geoJsonCoords }
    }]
  };

  return { geojson };
}

function readTrackSegment(coordinates: GeoJson.Position[], rawTimes: unknown, series: Record<string, unknown>): RawTrackPoint[] {
  const times = readGeoJsonCoordTimes(rawTimes, coordinates.length);

  return coordinates.flatMap((coord, index) => {
    if (!Array.isArray(coord)) return [];
    const point = coordinateFromPosition(coord);

    if (!isValidCoordinate(point)) return [];
    const measurements: Partial<RawTrackPoint> = {};

    for (const field of TRACK_MEASUREMENT_FIELDS) {
      const values = series[field];
      const value: unknown = Array.isArray(values) ? values[index] : undefined;

      if (typeof value === 'number' && Number.isFinite(value)) {
        Object.assign(measurements, { [field]: value });
      }
    }

    return {
      ...measurements,
      ...point,
      elevationMeters: coord[2] !== undefined ? meters(coord[2]) : undefined,
      time: times && Number.isFinite(times[index]) ? new Date(Number(times[index])) : undefined,
    };
  });
}

export function isTrackFeature(feature: GeoJson.Feature): feature is GeoJson.Feature<GeoJson.LineString | GeoJson.MultiLineString> {
  return feature.geometry?.type === 'LineString' || feature.geometry?.type === 'MultiLineString';
}

export function readFeatureSegments(feature: GeoJson.Feature): RawTrackPoint[][] {
  if (!isTrackFeature(feature)) return [];
  const geom = feature.geometry;
  const props: Record<string, unknown> | null = feature.properties;
  const rawSegments: RawTrackPoint[][] = [];
  const rawTimes = props?.coordTimes;
  const rawMeasurements = props?.coordMeasurements;
  const measurements = isRecord(rawMeasurements) ? rawMeasurements : {};
  const multipart = geom.type === 'MultiLineString';
  const lines = geom.type === 'LineString' ? [geom.coordinates] : geom.coordinates;

  for (const [index, coordinates] of lines.entries()) {
    const times: unknown = multipart && Array.isArray(rawTimes) ? rawTimes[index] : rawTimes;
    const series = multipart ? Object.fromEntries(TRACK_MEASUREMENT_FIELDS.map(field => [
      field, Array.isArray(measurements[field]) ? measurements[field][index] : undefined,
    ])) : measurements;
    const segment = readTrackSegment(coordinates, times, series);

    if (segment.length) rawSegments.push(segment);
  }

  return rawSegments;
}

export function convertGeoJsonToGpx(geojson: GeoJson.FeatureCollection, fallbackName: string): string {
  const points = geojson.features.filter(feature => feature.geometry?.type === 'Point');
  const waypoints = extractTrackDataFromGeoJson({ type: 'FeatureCollection', features: points })?.waypoints ?? [];
  const tracks: TrackDocumentModel['tracks'] = [];

  for (const feature of geojson.features) {
    const segments = readFeatureSegments(feature);

    if (!segments.length) continue;
    const name: unknown = feature.properties?.name;
    const description: unknown = feature.properties?.description;

    tracks.push({
      name: typeof name === 'string' && name.trim() ? name : fallbackName,
      description: typeof description === 'string' ? description : undefined,
      segments,
    });
  }

  if (!tracks.length && !waypoints.length) throw new Error('No GPX-compatible points or line geometry found in overlay source.');

  return serializeTrackDocumentToGpx({ metadata: {}, tracks, routes: [], waypoints });
}
