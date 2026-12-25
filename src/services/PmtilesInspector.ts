import { VectorTile, VectorTileFeature, type VectorTileLayer } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { decodeTile, type FeatureTable } from '@maplibre/mlt';
import { TileType, Compression, tileIdToZxy, zxyToTileId } from 'pmtiles';
import type { VaultArchive } from 'places-shared/obsidian/maplibre';

export type Archive = VaultArchive;
export type InspectorLayer = VectorTileLayer | { name: string; extent: number; version: 'MLT'; length: number; table: FeatureTable };
interface FeaturePage {
  name: string;
  version: number | 'MLT';
  extent: number;
  features: {
    id: number | bigint | undefined;
    type: string;
    properties: Record<string, unknown>;
    geometry: { x: number; y: number }[][];
  }[];
}
export const PAGE_SIZE = 250;
export type Tile = { id: number; z: number; x: number; y: number; offset: number; bytes: number };

export function tileAddressId(address: string) {
  if (!/^\d+\/\d+\/\d+$/.test(address)) throw new Error('Enter a tile as z/x/y.');
  const [z, x, y] = address.split('/').map(Number);

  return zxyToTileId(z, x, y);
}

export async function* archiveTiles({ reader, header }: Archive, signal: AbortSignal, start = 0): AsyncGenerator<Tile> {
  async function* walk(offset: number, length: number, depth: number): AsyncGenerator<Tile> {
    signal.throwIfAborted();
    if (depth > 3) throw new Error('PMTiles directory depth exceeds four.');
    const entries = await reader.cache.getDirectory(reader.source, offset, length, header, signal);

    for (const [i, entry] of entries.entries()) {
      if (!entry.runLength) {
        if (entry.offset + entry.length > (header.leafDirectoryLength ?? 0)) throw new Error('Directory reference exceeds the leaf section.');
        if ((entries[i + 1]?.tileId ?? Infinity) > start) {
          yield* walk(header.leafDirectoryOffset + entry.offset, entry.length, depth + 1);
        }
        continue;
      }
      const end = entry.tileId + entry.runLength;

      for (let id = Math.max(start, entry.tileId); id < end; id++) {
        signal.throwIfAborted();
        const [z, x, y] = tileIdToZxy(id);
        const tile = { id, z, x, y, offset: header.tileDataOffset + entry.offset, bytes: entry.length };

        yield tile;
      }
    }
  }

  yield* walk(header.rootDirectoryOffset, header.rootDirectoryLength, 0);
}

export async function tilePage(archive: Archive, signal: AbortSignal, start: number, exact = false): Promise<{ rows: Tile[]; next?: number }> {
  const rows: Tile[] = [];

  for await (const tile of archiveTiles(archive, signal, start)) {
    if (exact && tile.id !== start) break;
    if (rows.length === PAGE_SIZE) return { rows, next: tile.id };
    rows.push(tile);
    if (exact) break;
  }

  return { rows, next: undefined };
}

export async function tileBytes({ reader, header }: Archive, tile: Tile, signal: AbortSignal) {
  const { data } = await reader.source.getBytes(tile.offset, tile.bytes, signal);

  signal.throwIfAborted();

  return reader.decompress(data, header.tileCompression);
}

export async function vectorLayers(archive: Archive, tile: Tile, signal: AbortSignal): Promise<Record<string, InspectorLayer>> {
  const data = await tileBytes(archive, tile, signal);

  signal.throwIfAborted();
  return decodeLayers(archive.header.tileType, data);
}

export function decodeLayers(type: TileType, data: ArrayBuffer): Record<string, InspectorLayer> {
  if (type === TileType.Mlt) {
    return Object.fromEntries(decodeTile(new Uint8Array(data)).map(table => [table.name, {
      name: table.name, extent: table.extent, version: 'MLT', length: table.numFeatures, table,
    }]));
  }

  return new VectorTile(new PbfReader(new Uint8Array(data))).layers;
}

export function canDecodeTiles(archive: Archive) {
  return [Compression.Unknown, Compression.None, Compression.Gzip].includes(archive.header.tileCompression);
}

export function featurePage(layer: InspectorLayer, start = 0, limit = PAGE_SIZE): FeaturePage {
  const features: FeaturePage['features'] = [];

  for (let i = start; i < Math.min(start + limit, layer.length); i++) {
    if ('table' in layer) {
      const { id, properties, geometry } = layer.table.getFeature(i);
      const type = ['Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon'][geometry.type];

      features.push({ id, properties, type, geometry: geometry.coordinates });
      continue;
    }
    const feature = layer.feature(i);

    features.push({
      id: feature.id,
      type: VectorTileFeature.types[feature.type],
      properties: feature.properties,
      geometry: feature.loadGeometry(),
    });
  }

  return { name: layer.name, version: layer.version, extent: layer.extent, features };
}
