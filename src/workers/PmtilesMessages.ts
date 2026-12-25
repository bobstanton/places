import type { FeatureCollection } from 'geojson';
import type { ArchivePoint, ArchiveThumbnail } from './MapArchive';

export type AreaBounds = [west: number, south: number, east: number, north: number];

export type PmtilesRequest =
  | { kind: 'prepare'; extra?: string[]; images?: Record<string, ArchiveThumbnail>; points: ArchivePoint[]; data: FeatureCollection; bounds?: [[number, number], [number, number]]; includePaths: boolean }
  | { kind: 'export'; minZoom: number; maxZoom: number; zoom: number };

export type PmtilesResponse =
  | { kind: 'ready'; points: number; tracks: number; areas: number; areaBounds: AreaBounds[] }
  | { kind: 'progress'; zoom: number }
  | { kind: 'done'; buffer: ArrayBuffer }
  | { kind: 'error'; error: string };

export function validateZoomRange(min: number, max: number): void {
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max > 22 || min > max) {
    throw new Error('Choose a zoom range from 0 to 22.');
  }
}

export function mercator(lat: number): number {
  return Math.asinh(Math.tan(lat * Math.PI / 180)) / (2 * Math.PI);
}

export function areaTileEstimate(bounds: AreaBounds[], zoom: number): number {
  const size = 2 ** zoom;
  const tile = (n: number) => Math.max(0, Math.min(size - 1, Math.floor(n * size)));

  return bounds.reduce((sum, [west, south, east, north]) => sum +
    (tile(0.5 + east / 360) - tile(0.5 + west / 360) + 1) *
    (tile(0.5 - mercator(south)) - tile(0.5 - mercator(north)) + 1), 0);
}
