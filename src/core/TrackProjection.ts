import type { GeoJSON, Position } from 'geojson';
import { DEG_TO_RAD, longitudeDelta, type Coordinate } from 'places-shared/geo';

export interface TrackProjection<T> {
  point: T;
  next?: T;
  t: number;
  coordinate: Coordinate;
}

type Vertex = Position | Coordinate;

function lat(point: Vertex): number {
  return Array.isArray(point) ? point[1] : point.latitude;
}

function lng(point: Vertex): number {
  return Array.isArray(point) ? point[0] : point.longitude;
}

function mercatorY(latitude: number): number {
  return Math.asinh(Math.tan(latitude * DEG_TO_RAD)) / DEG_TO_RAD;
}

export function nearestTrackProjection<T extends Vertex>(
  paths: Iterable<readonly T[]>, target: Coordinate,
): TrackProjection<T> | undefined {
  const targetY = mercatorY(target.latitude);
  let best: { point: T; next?: T; t: number } | undefined;
  let bestSquared = Infinity;

  for (const path of paths) {
    if (!path.length) continue;
    let startY = mercatorY(lat(path[0]));

    for (let i = 0; i < Math.max(1, path.length - 1); i++) {
      const point = path[i];
      const next = path[i + 1];
      const endY = next ? mercatorY(lat(next)) : startY;
      const dx = next ? longitudeDelta(lng(point), lng(next)) : 0;
      const dy = endY - startY;
      const x = longitudeDelta(lng(point), target.longitude);
      const y = targetY - startY;
      const lengthSquared = dx * dx + dy * dy;
      const t = lengthSquared ? Math.max(0, Math.min(1, (x * dx + y * dy) / lengthSquared)) : 0;
      const squared = (x - t * dx) ** 2 + (y - t * dy) ** 2;

      if (squared < bestSquared) {
        bestSquared = squared;
        best = { point, next, t };
      }
      startY = endY;
    }
  }

  if (!best) return undefined;
  const { point, next, t } = best;
  const endpoint = t === 1 && next ? next : point;

  if (!next || t === 0 || t === 1) {
    return { ...best, coordinate: { latitude: lat(endpoint), longitude: lng(endpoint) } };
  }

  const y = mercatorY(lat(point)) * (1 - t) + mercatorY(lat(next)) * t;
  const longitude = lng(point) + longitudeDelta(lng(point), lng(next)) * t;

  return {
    ...best,
    coordinate: { latitude: Math.atan(Math.sinh(y * DEG_TO_RAD)) / DEG_TO_RAD, longitude: longitudeDelta(0, longitude) },
  };
}

function* trackLines(source: GeoJSON): Generator<Position[]> {
  switch (source.type) {
    case 'Point':
    case 'MultiPoint':
    case 'Polygon':
    case 'MultiPolygon':
      return;
    case 'FeatureCollection':
      for (const feature of source.features) yield* trackLines(feature);
      break;
    case 'Feature':
      if (source.geometry) yield* trackLines(source.geometry);
      break;
    case 'GeometryCollection':
      for (const geometry of source.geometries) yield* trackLines(geometry);
      break;
    case 'LineString':
      if (source.coordinates.length >= 2) yield source.coordinates;
      break;
    case 'MultiLineString':
      for (const line of source.coordinates) if (line.length >= 2) yield line;
      break;
  }
}

export function snapTrackPoint(source: GeoJSON, target: Coordinate): Coordinate | undefined {
  return nearestTrackProjection(trackLines(source), target)?.coordinate;
}
