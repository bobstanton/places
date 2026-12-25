import * as GpxParser from './gpx/GpxParser';
import { normalizeTrackGeoJson, readFeatureSegments } from './gpx/OverlaySourceConverter';
import { PolylineCodec } from 'places-shared/track';
import type { TrackData } from 'places-shared/geo';
import type { MetricWindow } from 'places-shared/settings';
import { scalarToString } from 'places-shared/utils';
import { parseCsvCoordinates } from './gpx/CsvCoordinateParser';
import * as TrackPointProcessor from './gpx/TrackPointProcessor';
import { type RawTrackPoint } from './gpx/TrackPointProcessor';
import type * as GeoJSON from 'geojson';
import { extractTrackDataFromGeoJson } from 'places-shared/track';
import * as FitParser from './gpx/FitParser';

export function extractTimeMetrics(points: Array<{ time?: Date }>): {
  startTime?: Date;
  endTime?: Date;
  durationSeconds?: number;
} {
  const startTime = points.find(p => Number.isFinite(p.time?.getTime()))?.time;

  let endTime: Date | undefined;

  for (let i = points.length - 1; i >= 0; i--) {
    if (Number.isFinite(points[i].time?.getTime())) {
      endTime = points[i].time;
      break;
    }
  }

  const durationSeconds = startTime && endTime
    ? (endTime.getTime() - startTime.getTime()) / 1000
    : undefined;

  return { startTime, endTime, durationSeconds };
}

export function trackNoteFields({ points, metrics, metadata }: TrackData) {
  const { startTime, endTime } = extractTimeMetrics(points);

  return {
    startCoordinate: points[0],
    totalPoints: points.length,
    distanceKm: metrics.distance,
    featureCount: metadata.featureCount,
    name: metadata.name,
    description: metadata.description,
    durationSeconds: metrics.duration !== undefined ? metrics.duration * 3600 : undefined,
    movingTimeSeconds: metrics.movingTime !== undefined ? metrics.movingTime * 3600 : undefined,
    startTime,
    endTime,
    averageSpeedKph: metrics.averageSpeed,
    maxSpeedKph: metrics.maxSpeed,
    averagePaceMinPerKm: metrics.averagePace,
    bestPaceMinPerKm: metrics.bestPace,
    elevationGainMeters: metrics.elevationGain,
    elevationLossMeters: metrics.elevationLoss,
    minElevationMeters: metrics.minElevation,
    maxElevationMeters: metrics.maxElevation,
  };
}

export function parseGeoJsonContent(geoJsonContent: string | GeoJSON.FeatureCollection, speedWindow?: MetricWindow): TrackData {
  const geojson: unknown = typeof geoJsonContent === 'string' ? JSON.parse(geoJsonContent) : geoJsonContent;

  return parseNormalizedTrack(normalizeTrackGeoJson(geojson), speedWindow);
}

export function parseNormalizedTrack({ features }: GeoJSON.FeatureCollection, speedWindow?: MetricWindow): TrackData {

  if (features.length === 0) {
    throw new Error("No features found in GeoJSON");
  }

  const rawSegments: RawTrackPoint[][] = [];
  const featureSegmentCounts: number[] = [];
  let featureName: string | undefined;
  let featureDescription: string | undefined;

  for (const feature of features) {
    const props: Record<string, unknown> | null = feature.properties;
    const segments = readFeatureSegments(feature);

    if (!segments.length) continue;
    rawSegments.push(...segments);
    featureSegmentCounts.push(segments.length);
    const trails: unknown[] = Array.isArray(props?.trails) ? props.trails : [];

    featureName ??= scalarToString(props?.name) || scalarToString(trails[0]) || (feature.id !== undefined ? `Feature ${feature.id}` : undefined);
    featureDescription ??= [
      scalarToString(props?.description) || scalarToString(props?.desc),
      props?.state && `State: ${scalarToString(props.state)}`,
      trails.length > 1 && `Trails: ${trails.map(item => scalarToString(item)).filter(Boolean).join(', ')}`,
    ].filter(Boolean).join(' | ') || undefined;
  }

  if (!rawSegments.length) throw new Error("No LineString geometry found in GeoJSON");

  return {
    ...TrackPointProcessor.processSegmentedTrackData(rawSegments, speedWindow),
    waypoints: extractTrackDataFromGeoJson({ type: 'FeatureCollection', features: features.filter(feature => feature.geometry?.type === 'Point') })?.waypoints ?? [],
    metadata: {
      featureCount: featureSegmentCounts.length,
      featureSegmentCounts: featureSegmentCounts.length > 1 ? featureSegmentCounts : undefined,
      name: featureName,
      description: featureDescription,
      source: 'manual'
    }
  };
}

export function parseEncodedPolyline(encodedPolyline: string, speedWindow?: MetricWindow): TrackData {
  const coordinates = PolylineCodec.decode(encodedPolyline);

  if (!coordinates || coordinates.length === 0) {
    throw new Error("Failed to decode polyline data");
  }

  const { points, metrics: populatedMetrics } = TrackPointProcessor.processTrackData(coordinates, speedWindow);

  return {
    points,
    metrics: populatedMetrics,
    waypoints: [],
    metadata: {
      source: 'polyline'
    }
  };
}

export function parseCsvContent(csvContent: string, name?: string, speedWindow?: MetricWindow): TrackData {
  const { rawPoints } = parseCsvCoordinates(csvContent);

  if (rawPoints.length === 0) {
    throw new Error('No valid coordinates found in CSV');
  }

  if (rawPoints.length < 2) throw new Error('A CSV track requires at least two valid coordinates.');

  const { points, metrics: populatedMetrics } = TrackPointProcessor.processTrackData(rawPoints, speedWindow);

  return {
    points,
    metrics: populatedMetrics,
    waypoints: [],
    metadata: {
      name,
      source: 'manual'
    }
  };
}

export type TrackContent = {
  preserveGpx?: boolean;
  content: string | Uint8Array;
  format: 'geojson' | 'csv' | 'polyline' | 'gpx' | 'fit';
  name?: string;
} | {
  geojson: GeoJSON.FeatureCollection;
  format: 'geojson';
  name?: string;
};

export function parseTrackContent(input: TrackContent, speedWindow?: MetricWindow): TrackData {
  if ('geojson' in input) return parseGeoJsonContent(input.geojson, speedWindow);
  if (input.format === 'fit') return FitParser.parse(input.content, speedWindow);
  const content = typeof input.content === 'string' ? input.content : new TextDecoder('utf-8', { fatal: true }).decode(input.content);

  switch (input.format) {
    case 'geojson': return parseGeoJsonContent(content, speedWindow);
    case 'csv': return parseCsvContent(content, input.name, speedWindow);
    case 'polyline': return parseEncodedPolyline(content, speedWindow);
    case 'gpx': return GpxParser.fromModel(GpxParser.parseModel(content, input.preserveGpx), speedWindow);
  }
}
