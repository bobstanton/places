import { finishWork } from 'places-shared/worker-safe';
import { PbfWriter } from 'pbf';

export interface TilePoint {
  id: number;
  x: number;
  y: number;
  fields: Record<string, string | number | boolean>;
}

const pointExtent = 8192;

export function tilePixel(position: number): number {
  return Math.max(0, Math.min(pointExtent - 1, Math.round(position * pointExtent)));
}

export const POINTS_PER_LAYER = 30000;

export function pointLayerName(index: number, name = 'places'): string {
  return index ? `${name}-${index}` : name;
}

function* writeLayer(tile: PbfWriter, name: string, rows: TilePoint[]): Generator<void> {
  const layer = new PbfWriter();
  let count = 0;
  const keys = new Map<string, number>();
  const values = new Map<string | number | boolean, number>();
  const index = <T>(table: Map<T, number>, value: T) => {
    const existing = table.get(value);

    if (existing !== undefined) return existing;
    const next = table.size;

    table.set(value, next);

    return next;
  };

  layer.writeVarintField(15, 2);
  layer.writeStringField(1, name);
  layer.writeVarintField(5, pointExtent);
  const tags: number[] = [];
  const geometry = [9, 0, 0];

  for (const row of rows) {
    layer.writeMessage(2, (point, feature) => {
      tags.length = 0;
      for (const key of Object.keys(point.fields)) {
        const value = point.fields[key];

        if (value !== undefined) tags.push(index(keys, key), index(values, value));
      }
      feature.writeVarintField(1, point.id);
      feature.writePackedVarint(2, tags);
      feature.writeVarintField(3, 1);
      geometry[1] = point.x * 2;
      geometry[2] = point.y * 2;
      feature.writePackedVarint(4, geometry);
    }, row);
    if (++count % 256 === 0) yield;
  }
  for (const key of keys.keys()) layer.writeStringField(3, key);
  for (const value of values.keys()) {
    layer.writeMessage(4, (item, field) => {
      if (typeof item === 'number') field.writeDoubleField(3, item);
      else if (typeof item === 'boolean') field.writeBooleanField(7, item);
      else field.writeStringField(1, item);
    }, value);
    if (++count % 1024 === 0) yield;
  }
  tile.writeBytesField(3, layer.finish());
}

export function encodeTile(points: TilePoint[], split = false, name = 'places'): Uint8Array {
  return finishWork(encodeTileWork(points, split, name));
}

export function* encodeTileWork(points: TilePoint[], split: boolean, name = 'places'): Generator<void, Uint8Array> {
  const tile = new PbfWriter();

  if (!split || points.length <= POINTS_PER_LAYER) yield* writeLayer(tile, name, points);
  else {
    for (let i = 0; i < points.length; i += POINTS_PER_LAYER) {
      yield* writeLayer(tile, pointLayerName(i / POINTS_PER_LAYER, name), points.slice(i, i + POINTS_PER_LAYER));
    }
  }
  return tile.finish();
}
