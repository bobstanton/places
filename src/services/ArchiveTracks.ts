import type { FeatureCollection, Position } from 'geojson';
import { viewportBounds, type PlacesBoundingBox } from 'places-shared/geo';
import { intersection, type Polygon } from 'martinez-polygon-clipping';
import type { ArchiveArea, ArchiveTrack } from '../workers/MapArchive';

type Box = ReturnType<typeof viewportBounds>;
const limit = 85.0511287798066;

function boxes(bounds?: PlacesBoundingBox): Box[] {
  if (!bounds) return [{ west: -180, east: 180, north: limit, south: -limit }];
  const [[west, south], [east, north]] = bounds.getLngLatBounds();
  const box = viewportBounds(west, Math.max(-limit, south), east, Math.min(limit, north));

  if (box.south >= box.north) return [];
  return box.west <= box.east ? [box] : [{ ...box, east: 180 }, { ...box, west: -180 }];
}

function valid([x, y]: Position): boolean {
  return Math.abs(x) <= 180 && Math.abs(y) <= 90;
}

function clipLine(line: Position[], box: Box, parts: Position[][]): void {
  let part: Position[] | undefined;
  const segment = (x: number, y: number, u: number, v: number) => {
    const dx = u - x, dy = v - y;
    let start = 0, end = 1;

    if (dx === 0) {
      if (x < box.west || x > box.east) return;
    } else {
      start = Math.max(start, ((dx > 0 ? box.west : box.east) - x) / dx);
      end = Math.min(end, ((dx > 0 ? box.east : box.west) - x) / dx);
    }
    if (dy === 0) {
      if (y < box.south || y > box.north) return;
    } else {
      start = Math.max(start, ((dy > 0 ? box.south : box.north) - y) / dy);
      end = Math.min(end, ((dy > 0 ? box.north : box.south) - y) / dy);
    }
    if (start >= end || (!dx && !dy)) return;
    const first = [x + start * dx, y + start * dy];
    const last = part?.[part.length - 1];

    if (!part || !last || first[0] !== last[0] || first[1] !== last[1]) {
      part = [first];
      parts.push(part);
    }
    part.push(end === 1 ? [u, v] : [x + end * dx, y + end * dy]);
  };

  for (let i = 1; i < line.length; i++) {
    if (!valid(line[i - 1]) || !valid(line[i])) {
      part = undefined;
      continue;
    }
    const [x, y] = line[i - 1], [u, v] = line[i];
    const shift = u - x > 180 ? -360 : u - x < -180 ? 360 : 0;

    segment(x, y, u + shift, v);
    if (shift) segment(x - shift, y, u, v);
  }
}

const commonFields = ['name', 'attribution', 'stroke'] as const;
const allowed = {
  tracks: [...commonFields, 'stroke-width', 'stroke-opacity', '_placesTrackId', '_placesTrackPath', 'stroke-none', 'stroke-elevation', 'stroke-grade', 'stroke-speed', 'stroke-pace'],
  areas: [...commonFields, 'fill', 'fill-opacity', 'contour', 'value', 'unit'],
} as const satisfies Record<'tracks' | 'areas', readonly string[]>;

function propertiesFor(layer: keyof typeof allowed, properties: Record<string, unknown> | null, extra: string[]): ArchiveTrack['properties'] {
  const fields: ArchiveTrack['properties'] = {};

  for (const key of [...allowed[layer], ...extra]) {
    if (key.startsWith('_') && !key.startsWith('_placesTrack')) continue;
    const value = properties?.[key];

    if (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean') fields[key] = value;
  }
  return fields;
}

export function archiveTracks(data: FeatureCollection, bounds?: PlacesBoundingBox, includePaths = true, extra: string[] = []): ArchiveTrack[] {
  const regions = boxes(bounds);
  const tracks: ArchiveTrack[] = [];

  for (const [index, feature] of data.features.entries()) {
    const { geometry, properties } = feature;

    if (geometry?.type !== 'LineString' && geometry?.type !== 'MultiLineString') continue;
    const lines = geometry.type === 'LineString' ? [geometry.coordinates] : geometry.coordinates;
    const coordinates: Position[][] = [];

    for (const box of regions) for (const line of lines) clipLine(line, box, coordinates);
    if (!coordinates.length) continue;
    const fields = propertiesFor('tracks', properties, extra);

    if (!includePaths) delete fields._placesTrackPath;
    tracks.push({ type: 'Feature', id: index + 1, properties: fields, geometry: { type: 'MultiLineString', coordinates } });
  }

  return tracks;
}

function unwrapPolygon(polygon: Position[][]): Polygon {
  const origin = polygon[0][0][0];

  return polygon.map(ring => {
    let previous = origin;

    return ring.map(([x, y]) => {
      const delta = x - previous;

      if (Math.abs(delta) > 180) x -= 360 * Math.round(delta / 360);
      previous = x;
      return [x, y];
    });
  });
}

export function archiveAreas(data: FeatureCollection, bounds?: PlacesBoundingBox, extra: string[] = []): ArchiveArea[] {
  const regions = boxes(bounds);
  const areas: ArchiveArea[] = [];

  for (const [index, feature] of data.features.entries()) {
    const { geometry, properties } = feature;

    if (geometry?.type !== 'Polygon' && geometry?.type !== 'MultiPolygon') continue;
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    const coordinates: Position[][][] = [];

    for (const polygon of polygons) {
      if (!polygon.length || !polygon.every(ring => ring.length >= 4 && ring.every(valid))) continue;
      const unwrapped = unwrapPolygon(polygon);
      let min = Infinity, max = -Infinity;

      for (const [x] of unwrapped[0]) {
        min = Math.min(min, x);
        max = Math.max(max, x);
      }
      for (const box of regions) {
        const { north, south } = box;

        for (let world = Math.ceil((min - box.east) / 360); world <= Math.floor((max - box.west) / 360); world++) {
          const shift = world * 360, west = box.west + shift, east = box.east + shift;
          const clipped = intersection(unwrapped, [[[west, south], [east, south], [east, north], [west, north], [west, south]]]);

          for (const part of clipped) {
            coordinates.push(part.map(ring => ring.map(([x, y]) => [x - shift, y])));
          }
        }
      }
    }
    if (!coordinates.length) continue;
    const fields = propertiesFor('areas', properties, extra);

    areas.push({ type: 'Feature', id: index + 1, properties: fields, geometry: { type: 'MultiPolygon', coordinates } });
  }

  return areas;
}
