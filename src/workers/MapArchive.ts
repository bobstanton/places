import { archiveAttribution } from 'places-shared/worker-safe';
import { mercator, validateZoomRange } from './PmtilesMessages';
import { assembleArchive, compress } from './ArchiveWriter';
import type { Feature, MultiLineString, MultiPolygon } from 'geojson';
import { GeoJSONVT } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import { tilePixel, encodeTile, pointLayerName, POINTS_PER_LAYER, type TilePoint } from './PointTile';
import { zxyToTileId } from 'pmtiles';

export interface ArchivePoint {
  layer?: string;
  latitude: number;
  longitude: number;
  fields: TilePoint['fields'];
}

export type ArchiveTrack = Feature<MultiLineString, TilePoint['fields']>;

export type ArchiveArea = Feature<MultiPolygon, TilePoint['fields']>;

export interface ArchiveThumbnail {
  width: number;
  height: number;
  pixels: string;
}

export interface MapArchive {
  images?: Record<string, ArchiveThumbnail>;
  areas?: ArchiveArea[];
  tracks?: ArchiveTrack[];
  points: ArchivePoint[];
  minZoom: number;
  maxZoom: number;
  zoom: number;
}

type GeometryLayer = { id: 'tracks'; features: ArchiveTrack[]; tolerance: number }
  | { id: 'areas'; features: ArchiveArea[]; tolerance: number };

function* geometryTiles({ id, features, tolerance }: GeometryLayer, minZoom: number, maxZoom: number): Generator<Map<number, Uint8Array>, undefined> {
  const index = new GeoJSONVT({ type: 'FeatureCollection', features }, { maxZoom, indexMaxZoom: 0, wrap: false, tolerance });
  let cells = [{ x: 0, y: 0 }];

  for (let z = 0; z <= maxZoom; z++) {
    const next = [];
    const tiles = new Map<number, Uint8Array>();

    for (const { x, y } of cells) {
      const tile = index.getTile(z, x, y);

      if (!tile) continue;
      if (z >= minZoom && tile.features.length) tiles.set(zxyToTileId(z, x, y), fromGeojsonVt({ [id]: tile }, { version: 2, extent: 4096 }));
      if (z < maxZoom) {
        for (let i = 0; i < 4; i++) next.push({ x: x * 2 + (i & 1), y: y * 2 + (i >> 1) });
      }
    }
    cells = next;
    if (z >= minZoom) yield tiles;
  }
}

function combine(markers?: Uint8Array, tracks?: Uint8Array): Uint8Array {
  if (!tracks) return markers ?? new Uint8Array();
  if (!markers) return tracks;
  const layers = new Uint8Array(markers.length + tracks.length);

  layers.set(markers);
  layers.set(tracks, markers.length);

  return layers;
}

export function encodeMapArchive({ points, images, tracks = [], areas = [], minZoom, maxZoom, zoom }: MapArchive, progress: (zoom: number) => void): ArrayBuffer {
  if (!points.length && !tracks.length && !areas.length) throw new Error('No features to export.');
  validateZoomRange(minZoom, maxZoom);
  const tiles: Uint8Array[] = [];
  const entries: { id: number; length: number }[] = [];
  const layers = new Map<string, Map<string, string>>();
  const credits = new Set<string>();
  let west = 180, east = -180, south = 90, north = -90;
  const extend = (longitude: number, latitude: number) => {
    west = Math.min(west, longitude);
    east = Math.max(east, longitude);
    south = Math.min(south, latitude);
    north = Math.max(north, latitude);
  };
  const collect = (id: string, properties: TilePoint['fields']) => {
    let fields = layers.get(id);

    if (!fields) layers.set(id, fields = new Map<string, string>());
    for (const [key, value] of Object.entries(properties)) {
      const type = typeof value === 'number' ? 'Number' : typeof value === 'boolean' ? 'Boolean' : 'String';

      fields.set(key, fields.has(key) && fields.get(key) !== type ? 'Mixed' : type);
    }
    if (typeof properties.attribution === 'string' && properties.attribution) credits.add(properties.attribution);
  };
  const layouts = new Set<string>();
  const thumbnails: Record<string, ArchiveThumbnail> = {};
  const markerParts = new Map<string, number>();
  const projected = points.map(({ latitude, longitude, fields, layer = 'places' }, i) => {
    if (!markerParts.has(layer)) {
      if (['tracks', 'areas', '__proto__', 'constructor', 'prototype'].includes(layer)) throw new Error(`Reserved point layer name "${layer}". Choose another grouping field.`);
      if (markerParts.size >= 64) throw new Error('More than 64 point layers. Choose a field with fewer distinct values.');
      markerParts.set(layer, 1);
    }
    extend(longitude, latitude);
    collect(layer, fields);
    const id = fields.glyphImage;

    if (images && typeof id === 'string' && id.startsWith('places-thumbnail-') && images[id]) thumbnails[id] = images[id];
    if (typeof fields.markerOffsetLayout === 'string') layouts.add(fields.markerOffsetLayout);
    return { id: i + 1, layer, x: (longitude + 180) / 360, y: 0.5 - mercator(latitude), fields };
  });
  const geometry: GeometryLayer[] = [{ id: 'areas', features: areas, tolerance: 3 }, { id: 'tracks', features: tracks, tolerance: 0 }];
  const generators = geometry.filter(layer => layer.features.length).map(layer => {
    for (const { geometry, properties } of layer.features) {
      collect(layer.id, properties);
      const polygons = geometry.type === 'MultiPolygon' ? geometry.coordinates : [geometry.coordinates];

      for (const polygon of polygons) for (const ring of polygon) for (const [x, y] of ring) extend(x, y);
    }
    return geometryTiles(layer, minZoom, maxZoom);
  });
  let denseThrough = -1;
  const markDensity = ![...layers.values()].some(fields => fields.has('_placesDense'));

  for (let z = minZoom; z <= maxZoom; z++) {
    progress(z);
    const groups = new Map<number, Map<string, TilePoint[]>>();
    const size = 2 ** z;

    for (const point of projected) {
      const x = point.x * size, y = point.y * size;
      const tx = Math.min(size - 1, Math.floor(x)), ty = Math.max(0, Math.min(size - 1, Math.floor(y)));
      const id = zxyToTileId(z, tx, ty);
      let tile = groups.get(id);

      if (!tile) groups.set(id, tile = new Map<string, TilePoint[]>());
      let group = tile.get(point.layer);

      if (!group) tile.set(point.layer, group = []);
      group.push({ ...point, x: tilePixel(x - tx), y: tilePixel(y - ty) });
    }
    const parts = generators.map(generator => generator.next().value);
    const ids = new Set(groups.keys());

    for (const part of parts) if (part) for (const id of part.keys()) ids.add(id);
    for (const id of [...ids].sort((a, b) => a - b)) {
      let raw: Uint8Array | undefined;

      for (const [layer, group] of groups.get(id) ?? []) {
        markerParts.set(layer, Math.max(markerParts.get(layer)!, Math.ceil(group.length / POINTS_PER_LAYER)));
        if (group.length > 2048) {
          denseThrough = z;
          if (markDensity) {
            layers.get(layer)?.set('_placesDense', 'Boolean');
            for (const point of group) point.fields = { ...point.fields, _placesDense: true };
          }
        }
        raw = combine(raw, encodeTile(group, true, layer));
      }

      for (const part of parts) raw = combine(raw, part?.get(id));
      if (!raw) continue;
      const tile = compress(raw);

      tiles.push(tile);
      entries.push({ id, length: tile.length });
    }
  }
  const partsFor = (name: string) => Array.from({ length: markerParts.get(name) ?? 1 }, (_, i) => pointLayerName(i, name));
  const split = [...markerParts.keys()].map(partsFor).filter(group => group.length > 1);
  for (const group of split) {
    for (const id of group.slice(1)) if (layers.has(id)) throw new Error(`Duplicate layer name "${id}" after splitting dense markers.`);
  }
  const metadata = compress(new TextEncoder().encode(JSON.stringify({
    attribution: archiveAttribution([...credits].join(' | ')),
    markerThumbnails: Object.keys(thumbnails).length ? thumbnails : undefined,
    markerLayouts: layouts.size ? [...layouts] : undefined,
    markerLayers: split[0],
    markerGroups: split.length > 1 ? split : undefined,
    markerDensityField: markDensity && denseThrough >= 0 ? '_placesDense' : undefined,
    markerLabelMinZoom: denseThrough >= 0 ? denseThrough + 1 : undefined,
    vector_layers: Array.from(layers, ([id, fields]) => {
      const schema = Object.fromEntries(fields);

      return partsFor(id).map(name => ({ id: name, fields: schema }));
    }).flat(),
  })));
  return assembleArchive(entries, tiles, metadata, [west, south, east, north], minZoom, maxZoom, zoom);
}
