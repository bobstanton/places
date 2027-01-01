import { openMarkerClusterTiles } from './MarkerClusterTiles';
import { createPointProperties } from 'places-shared/maplibre';
import type { App } from 'obsidian';
import { applyMarkerPresentation } from './MarkerPresentation';
import { createQueryMarker, queryPlaceId, queryTags } from './QueryRowPlan';
import { buildPlaceMetadata, markerIconProperties, type MapPlaceFactoryOptions } from './MapPlaceFactory';
import type { PlaceLabelCaches } from './LabelResultCache';
import { defaultPictureShape, markerStackingOrder, buildMarkerOffsetExpressions, getMarkerOffsetLayout, markerPictureImageId, resolveIconImageQuality, markerIconImageId, MarkerStyleService, type MarkerStyleConfig, collectIconZoomSizeStops, resolveDefaultMarkerIcon } from 'places-shared/map';
import { getPlaceId } from 'places-shared/track';
import { longitudeDelta, parseNamedCoordinate } from 'places-shared/geo';
import type { MapPlace, QueryTileLoader, VectorTileOverlay } from 'places-shared/overlay';
import type { ResolvedMapConfig } from 'places-shared/settings';
import { isRecord, runCooperativeWork, WorkSlice, updateFnvHash } from 'places-shared/utils';
import { mercator } from '../workers/PmtilesMessages';
import { tilePixel, encodeTileWork, pointLayerName, POINTS_PER_LAYER, type TilePoint } from '../workers/PointTile';

type Bounds = [number, number, number, number];
export interface QueryPoint {
  prepared?: MapPlace;
  markerId?: string;
  precedingMarkers?: number;
  note?: Record<string, unknown>;
  row: Record<string, unknown>;
  longitude: number;
  latitude: number;
  fields: Record<string, string>;
  id: number;
}
type ReadPoints = (bounds: Bounds, signal: AbortSignal, keys?: Set<string>) => Promise<QueryPoint[]>;

export const MERCATOR_LIMIT = 85.0511287798066;

export function queryPoint(row: Record<string, unknown>, name: string, key?: string, note?: Record<string, unknown>, markerIconRules?: readonly string[], plan?: MapPlaceFactoryOptions['queryPlan']): QueryPoint | undefined {
  const position = typeof row.latitude === 'number' && typeof row.longitude === 'number'
    ? { latitude: row.latitude, longitude: row.longitude } : parseNamedCoordinate(row.location);

  if (!position || !(Math.abs(position.latitude) <= MERCATOR_LIMIT && Math.abs(position.longitude) <= 180)) return;
  const filePath = typeof row.path === 'string' && row.path.trim() ? row.path : undefined;
  const explicit = markerIconProperties(row, note, plan);
  const icon = explicit.useDefaultIcon
    ? resolveDefaultMarkerIcon(queryTags(row, note), name, filePath, markerIconRules) : explicit.icon;

  return tilePoint({ latitude: position.latitude, longitude: position.longitude, name, icon, filePath, id: key }, row, note);
}

function tilePoint(place: MapPlace, row: Record<string, unknown>, note?: Record<string, unknown>): QueryPoint {
  const { latitude, longitude, filePath, icon, id: markerId } = place;
  const name = place.originalName ?? place.name;
  const placeId = getPlaceId(place);
  const fields: Record<string, string> = { name, icon, placeId, _placesIdentity: markerId ?? filePath ?? placeId };

  if (filePath !== undefined) fields.path = filePath;
  return { note, row, latitude, longitude, markerId, fields, id: updateFnvHash(placeId) };
}

export function tileBounds(z: number, x: number, y: number): Bounds {
  const size = 2 ** z;
  const lng = (column: number) => column / size * 360 - 180;
  const lat = (line: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * line / size))) * 180 / Math.PI;

  return [lng(x), lat(y + 1), lng(x + 1), lat(y)];
}

function inTile({ longitude, latitude }: QueryPoint, [west, south, east, north]: Bounds): boolean {
  return longitude >= west && (longitude < east || east === 180) && latitude <= north && (latitude > south || south === -MERCATOR_LIMIT);
}

export function tileSql(sql: string, [west, south, east, north]: Bounds): string {
  return `SELECT * FROM (\n${sql}\n) AS q WHERE q.longitude >= ${west} AND q.longitude ${east === 180 ? '<=' : '<'} ${east}
    AND q.latitude ${south === -MERCATOR_LIMIT ? '>=' : '>'} ${south} AND q.latitude <= ${north}`;
}

interface Presentation {
  key: string;
  prepared?: MapPlace[];
  rules: MarkerStyleConfig;
  template?: string;
  caches: PlaceLabelCaches;
  rotation?: string;
  pictures?: { app: App; template: string; detail: ResolvedMapConfig['iconImageDetail'] };
}

function marker(point: QueryPoint): MapPlace {
  return point.prepared ?? pointMarker(point, point.note ? buildPlaceMetadata(point.note, point.row) : point.row);
}

function pointMarker({ latitude, longitude, fields, row, note, markerId }: QueryPoint, metadata: Record<string, unknown>): MapPlace {
  return {
    latitude, longitude, name: fields.name, icon: fields.icon, filePath: fields.path, id: markerId,
    queryRow: row, metadata, tags: queryTags(row, note),
  };
}

function fullMarker(point: QueryPoint): MapPlace {
  if (point.prepared) return point.prepared;
  const { fields, row, note, latitude, longitude } = point;
  const place = createQueryMarker(row, {
    name: fields.name, properties: { ...row, location: [latitude, longitude] },
    filePath: fields.path, noteProperties: note, id: point.markerId,
  });

  if (!place) return marker(point);
  place.icon = fields.icon;
  return place;
}

type PictureLookup = NonNullable<NonNullable<VectorTileOverlay['queryStyle']>['viewportPictures']>;

function tilePresentation({ prepared, rules, template, caches, rotation, pictures }: Presentation, spatial?: () => PointIndex) {
  const icons = new Map<string, Pick<MapPlace, 'icon' | 'iconStyle'>>();
  const zoomStops = collectIconZoomSizeStops(prepared?.flatMap(place => place.iconStyle ? [place.iconStyle] : []) ?? (rules.iconStyles ?? []).map(rule => ({
    ...MarkerStyleService.extractIconZoomSizeStops(rule.css), inlineCss: '', classes: [],
  })));
  const hasPictures = !!pictures || !!prepared?.some(place => place.iconImageUrl);
  const quality = resolveIconImageQuality(pictures?.detail);
  const rotate = !!rotation || !!prepared?.some(place => place.iconRotation !== undefined);
  const layouts = prepared?.map(place => getMarkerOffsetLayout(place.iconStyle, place.labelStyle?.fontSize, rotate));
  const offsets = layouts ? buildMarkerOffsetExpressions(layouts) : pictures ? buildMarkerOffsetExpressions([
    getMarkerOffsetLayout(undefined, 14, rotate),
    getMarkerOffsetLayout({ shape: defaultPictureShape(), inlineCss: '', classes: [] }, 14, rotate),
  ]) : undefined;
  const stacked = prepared ? prepared.some(place => markerStackingOrder(place) < 0)
    : hasPictures || rules.iconStyles?.some(rule => /z-index\s*:\s*-/.test(rule.css));
  const picturePlaces = hasPictures && spatial ? new WeakMap<QueryPoint, MapPlace>() : undefined;
  const viewportPictures: PictureLookup | undefined = picturePlaces && spatial
    ? extent => spatial().pictures(extent, picturePlaces) : undefined;
  const queryStyle = { pictures: hasPictures, viewportPictures, stacked, rotate, offsets, zoomStops, image: (id: string) => icons.get(id) };

  const styled = new WeakMap<QueryPoint, { labeled: boolean; fields: TilePoint['fields'] }>();
  const usesTemplate = (z?: number) => !!template && (z === undefined
    || (z + 1 >= (rules.labelMinZoom ?? 0) && z <= (rules.labelMaxZoom ?? 22)));

  async function apply(places: MapPlace[], z?: number) {
    if (!prepared) {
      MarkerStyleService.processPlaces(places, rules, { dataAttributes: z === undefined });
      await applyMarkerPresentation(places, {
        labelTemplate: usesTemplate(z) ? template : undefined, iconRotation: rotation, iconImage: pictures?.template,
      }, caches, pictures?.app);
    }
  }

  async function style(points: QueryPoint[], tile: TilePoint[], signal: AbortSignal, z: number): Promise<void> {
    const slice = new WorkSlice();

    const labeled = usesTemplate(z);

    for (let start = 0; start < points.length; start += 256) {
      signal.throwIfAborted();
      const pending: number[] = [];

      for (let i = start; i < Math.min(start + 256, points.length); i++) {
        const cached = styled.get(points[i]);

        if (cached?.labeled === labeled) tile[i].fields = cached.fields;
        else pending.push(i);
      }
      const places = pending.map(i => marker(points[i]));

      if (places.length) await apply(places, z);
      signal.throwIfAborted();
      for (const [i, place] of places.entries()) {
        const image = markerIconImageId(place.icon, place.iconStyle);

        if (!icons.has(image)) icons.set(image, { icon: place.icon, iconStyle: place.iconStyle });
        const styleFields = createPointProperties({ place, iconImageId: image, zoomSizeStops: zoomStops, mapAlignedIcons: rotate });
        const index = pending[i];
        const fields = tile[index].fields;

        for (const [key, value] of Object.entries(styleFields)) {
          if (key === 'description' || key === 'file_path' || key === 'iconImage' || (!offsets && key === 'markerOffsetLayout')) continue;
          if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') fields[key] = value;
        }
        if (hasPictures && quality && place.iconImageUrl) {
          const id = markerPictureImageId(place.iconImageUrl, place.iconStyle, quality);

          fields.iconImage = id;
          fields._placesPicture = place.iconImageUrl;
          if (picturePlaces) {
            const point = points[index];
            const previous = picturePlaces.get(point);
            const icon = icons.get(image)!;

            if (!previous || previous.iconImageUrl !== place.iconImageUrl || previous.iconStyle !== icon.iconStyle) {
              picturePlaces.set(point, point.prepared ?? {
                name: '', latitude: point.latitude, longitude: point.longitude,
                ...icon, iconImageUrl: place.iconImageUrl,
              });
            }
          }
        } else if (hasPictures) fields.iconImage = image;
        fields._placesLabel = place.name;
        if (typeof fields._placesPopup === 'number') styled.set(points[index], { labeled, fields });
      }
      const pause = slice.pauseIfNeeded();

      if (pause) await pause;
    }
  }

  return { id: crypto.randomUUID(), style, apply, queryStyle };
}

class EncodedTileCache {
  private readonly entries = new Map<string, Uint8Array>();
  private bytes = 0;

  get(key: string): ArrayBuffer | undefined {
    const bytes = this.entries.get(key);

    if (!bytes) return;
    this.entries.delete(key);
    this.entries.set(key, bytes);
    return bytes.slice().buffer;
  }

  store(key: string, encoded: Uint8Array): void {
    const limit = 8 * 1024 * 1024;

    if (encoded.byteLength > limit || this.entries.has(key)) return;
    const bytes = encoded.slice();

    this.entries.set(key, bytes);
    this.bytes += bytes.byteLength;
    for (const [old, data] of this.entries) {
      if (this.bytes <= limit && this.entries.size <= 128) break;
      this.entries.delete(old);
      this.bytes -= data.byteLength;
    }
  }
}

class PointIndex {
  private readonly order: number[];

  constructor(private readonly points: QueryPoint[]) {
    this.order = points.map((_, i) => i).sort((a, b) => points[a].longitude - points[b].longitude);
  }

  private lowerBound(west: number): number {
    let low = 0;
    let high = this.order.length;

    while (low < high) {
      const mid = (low + high) >>> 1;

      if (this.points[this.order[mid]].longitude < west) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  pictures({ center, halfWidth, south, north }: Parameters<PictureLookup>[0], places: WeakMap<QueryPoint, MapPlace>): MapPlace[] {
    const result: MapPlace[] = [];
    const scan = (west: number, east: number) => {
      for (let i = this.lowerBound(west); i < this.order.length; i++) {
        const point = this.points[this.order[i]];

        if (point.longitude > east) break;
        if (point.latitude < south || point.latitude > north) continue;
        const place = places.get(point);

        if (place) result.push(place);
      }
    };
    const middle = longitudeDelta(0, center);
    const west = middle - halfWidth;
    const east = middle + halfWidth;

    if (halfWidth >= 180) scan(-180, 180);
    else {
      scan(west, east);
      if (west <= -180) scan(west + 360, 180);
      if (east >= 180) scan(-180, east - 360);
    }
    return result;
  }

  range(bounds: Bounds): number[] {
    const [west, , east] = bounds;
    const indices: number[] = [];

    for (let i = this.lowerBound(west); i < this.order.length; i++) {
      const index = this.order[i];
      const point = this.points[index];

      if (point.longitude > east) break;
      if (inTile(point, bounds)) indices.push(index);
    }
    return indices.sort((a, b) => a - b);
  }
}

export class QueryVectorTiles {
  readonly id = crypto.randomUUID();
  private readonly points: QueryPoint[] = [];
  private encoded?: EncodedTileCache;
  private spatial?: PointIndex;
  private columns?: string[];
  private readonly positions = new Map<string, number>();

  constructor(private readonly read?: ReadPoints, private readonly count = 0, private bounds?: Bounds) {}

  add(point: QueryPoint): void {
    this.spatial = undefined;
    this.encoded = undefined;
    const id = point.fields.placeId;
    const existing = this.positions.get(id);

    if (existing !== undefined) {
      point.precedingMarkers = this.points[existing].precedingMarkers;
      this.points[existing] = point;
      return;
    }
    this.positions.set(id, this.points.length);
    this.points.push(point);
    const { longitude: x, latitude: y } = point;
    const b = this.bounds ??= [x, y, x, y];

    b[0] = Math.min(b[0], x);
    b[1] = Math.min(b[1], y);
    b[2] = Math.max(b[2], x);
    b[3] = Math.max(b[3], y);
  }

  get pointCount(): number {
    return this.read ? this.count : this.points.length;
  }

  async selectPoints(select: (points: QueryPoint[]) => QueryPoint[], visible?: (place: MapPlace) => boolean,
    checkCanceled?: () => void): Promise<QueryVectorTiles> {
    if (this.read) throw new Error('Expected in-memory query points.');
    const candidates = select(this.points);

    if (!visible && candidates.length === this.points.length) return this;
    const tiles = new QueryVectorTiles();
    const slice = new WorkSlice();

    for (let i = 0; i < candidates.length; i++) {
      if (i % 256 === 0) {
        const pause = slice.pauseIfNeeded();

        if (pause) await pause;
        checkCanceled?.();
      }
      const point = candidates[i];

      if (visible) {
        const { fields, row, note } = point;
        const place = point.prepared ?? pointMarker(point, buildPlaceMetadata(note, fields.path ? { sourceFile: fields.path, ...row } : row));

        if (!visible(place)) continue;
      }
      tiles.add(point);
    }
    return tiles.pointCount === this.pointCount ? this : tiles;
  }

  preview(limit: number): MapPlace[] {
    return this.points.slice(0, limit).map(fullMarker);
  }

  readonly loadPlaces = async (signal: AbortSignal, markers: MapPlace[] = [], checkCanceled?: () => void): Promise<MapPlace[]> => {
    signal.throwIfAborted();
    const points = this.read ? await this.read(tileBounds(0, 0, 0), signal) : this.points;

    signal.throwIfAborted();
    const slice = new WorkSlice();
    const ordered: MapPlace[] = [];
    let index = 0;

    for (const point of points) {
      while (index < (point.precedingMarkers ?? 0) && index < markers.length) ordered.push(markers[index++]);
      ordered.push(fullMarker(point));
      if (ordered.length % 128 === 0) {
        const pause = slice.pauseIfNeeded();

        if (pause) await pause;
        signal.throwIfAborted();
        checkCanceled?.();
      }
    }
    while (index < markers.length) ordered.push(markers[index++]);

    return ordered;
  };

  addPrepared(place: MapPlace): void {
    const point = tilePoint(place, place.queryRow ?? place.metadata ?? {});

    point.prepared = place;
    this.add(point);
  }

  async waypointPlaces(keys: Set<string>, signal: AbortSignal): Promise<MapPlace[]> {
    if (!keys.size) return [];
    const points = this.read ? await this.read(tileBounds(0, 0, 0), signal, keys) : this.points;

    signal.throwIfAborted();
    return points.filter(({ fields }) => keys.has(fields.path) || keys.has(fields.name)).map(marker);
  }

  private readonly recentTiles = new Map<string, QueryPoint[]>();
  private retainedPoints = 0;

  private async readPoints(z: number, x: number, y: number, bounds: Bounds, signal: AbortSignal) {
    if (!this.read) return this.points;
    signal.throwIfAborted();
    const key = `${z}/${x}/${y}`;
    for (let level = z; level >= 0; level--) {
      const ancestor = level === z ? key : `${level}/${x >> (z - level)}/${y >> (z - level)}`;
      const cached = this.recentTiles.get(ancestor);

      if (!cached) continue;
      this.recentTiles.delete(ancestor);
      this.recentTiles.set(ancestor, cached);
      return cached;
    }
    const points = await this.read(bounds, signal);

    signal.throwIfAborted();

    if (points.length <= POINTS_PER_LAYER && !this.recentTiles.has(key)) {
      this.recentTiles.set(key, points);
      this.retainedPoints += points.length;
      for (const [old, rows] of this.recentTiles) {
        if (this.retainedPoints <= POINTS_PER_LAYER && this.recentTiles.size <= 64) break;
        this.recentTiles.delete(old);
        this.retainedPoints -= rows.length;
      }
    }
    return points;
  }

  private presentation?: ReturnType<typeof tilePresentation> & { key: string };

  readonly load: QueryTileLoader = (z, x, y, signal) => this.readTile(z, x, y, signal);

  private readonly popupValues: string[] = [];
  private readonly popupIndices = new WeakMap<QueryPoint, number>();
  private popupChars = 0;

  private popupFields(point: QueryPoint): TilePoint['fields'] {
    const cached = this.popupIndices.get(point);

    if (cached !== undefined) return { _placesPopup: cached };
    const { row } = point;
    const keys = Object.keys(row);
    const columns = this.columns ??= keys;

    if (columns.length === keys.length && keys.every((key, i) => key === columns[i] && row[key] !== undefined)) {
      const values = JSON.stringify(Object.values(row));

      if (this.popupValues.length >= POINTS_PER_LAYER || this.popupChars + values.length > 16 * 1024 * 1024) {
        return { _placesValues: values };
      }
      const index = this.popupValues.length;

      this.popupValues.push(values);
      this.popupIndices.set(point, index);
      this.popupChars += values.length;
      return { _placesPopup: index };
    }
    return { _placesRow: JSON.stringify(row) };
  }

  private async readTile(z: number, x: number, y: number, signal: AbortSignal, presentation?: ReturnType<typeof tilePresentation>) {
    signal.throwIfAborted();
    const cache = this.encoded ??= new EncodedTileCache();
    const key = [presentation?.id ?? this.id, z, x, y].join('/');
    const cached = cache.get(key);

    if (cached) return cached;
    const bounds = tileBounds(z, x, y);
    const points = await this.readPoints(z, x, y, bounds, signal);
    const size = 2 ** z;
    const tile: TilePoint[] = [];

    signal.throwIfAborted();
    const visible: QueryPoint[] = [];

    const indices = !this.read && points.length >= 1024 && z > 0 &&
      this.bounds && (bounds[0] > this.bounds[0] || bounds[2] < this.bounds[2] || bounds[1] > this.bounds[1] || bounds[3] < this.bounds[3])
      ? (this.spatial ??= new PointIndex(points)).range(bounds) : undefined;

    for (let i = 0; i < (indices?.length ?? points.length); i++) {
      const index = indices ? indices[i] : i;
      const point = points[index];
      const { id, latitude, longitude, fields } = point;

      if (!indices && !inTile(point, bounds)) continue;
      const reference: TilePoint['fields'] = this.read ? this.popupFields(point) : { _placesIndex: index };

      if (presentation) visible.push(point);
      tile.push({
        id, fields: { ...fields, ...reference },
        x: tilePixel((longitude + 180) / 360 * size - x),
        y: tilePixel((0.5 - mercator(latitude)) * size - y),
      });
    }

    if (presentation) await presentation.style(visible, tile, signal, z);
    signal.throwIfAborted();
    const encoded = await runCooperativeWork(encodeTileWork(tile, true), signal);

    signal.throwIfAborted();
    cache.store(key, encoded);
    return encoded.byteOffset === 0 && encoded.byteLength === encoded.buffer.byteLength && encoded.buffer instanceof ArrayBuffer
      ? encoded.buffer : encoded.slice().buffer;
  }

  overlays(config: ResolvedMapConfig, options?: Presentation, prepare?: (place: MapPlace) => void): VectorTileOverlay[] {
    const clusterPlaces = config.markerRenderer === 'tiled' && config.clusterThreshold > 0 && options?.prepared
      ? this.points.map(point => point.prepared!) : undefined;
    if (!this.read && !this.points.length && !(clusterPlaces && config.clusterGeoJsonOverlays)) return [];
    const count = Math.max(1, Math.ceil(this.pointCount / POINTS_PER_LAYER));

    if (options && options.key !== this.presentation?.key) {
      const spatial = this.read ? undefined : () => this.spatial ??= new PointIndex(this.points);

      this.presentation = { key: options.key, ...tilePresentation(options, spatial) };
    }
    const presentation = options ? this.presentation : undefined;
    const load: QueryTileLoader = presentation ? (z, x, y, signal) => this.readTile(z, x, y, signal, presentation) : this.load;

    const loadQueryPlaces = presentation && !options?.prepared ? async (signal: AbortSignal) => {
      const places = await this.loadPlaces(signal);
      const slice = new WorkSlice();

      for (let i = 0; i < places.length; i += 256) {
        signal.throwIfAborted();
        await presentation.apply(places.slice(i, i + 256));
        const pause = slice.pauseIfNeeded();

        if (pause) await pause;
      }
      return places;
    } : this.loadPlaces;

    const queryClusters: VectorTileOverlay['queryClusters'] = clusterPlaces ? {
      places: () => clusterPlaces,
      open: waypoints => openMarkerClusterTiles(clusterPlaces, waypoints, config.clusterStyle === 'heatmap'),
    } : undefined;

    return Array.from({ length: count }, (_, i) => pointLayerName(i)).flatMap(layer =>
      this.layerStyles(config, layer, load, presentation)).map(overlay => ({
        ...overlay,
        loadQueryPlaces, queryClusters,
        queryMarker: (identity, fields) => {
          let point: QueryPoint | undefined;
          const restore = (row: Record<string, unknown>) => {
            const id = fields.path === identity ? queryPlaceId(row) : fields.placeId === identity ? undefined : identity;

            return queryPoint(row, String(fields.name), id, undefined, config.markerIconRules);
          };

          if (typeof fields._placesIndex === 'number') point = this.points[fields._placesIndex];
          else if (this.read && this.columns && fields._placesRow === undefined) {
            const encoded = typeof fields._placesPopup === 'number' ? this.popupValues[fields._placesPopup] : fields._placesValues;

            if (typeof encoded !== 'string') return;
            const values: unknown = JSON.parse(encoded);

            if (Array.isArray(values) && values.length === this.columns.length) {
              const row = Object.fromEntries(this.columns.map((key, i) => [key, values[i]]));

              point = restore(row);
            }
          }
          else if (this.read && typeof fields._placesRow === 'string') {
            const row: unknown = JSON.parse(fields._placesRow);

            if (isRecord(row)) point = restore(row);
          }
          if (!point || point.fields._placesIdentity !== identity) return;
          if (fields.placeId != null && point.fields.placeId !== fields.placeId) return;
          const place = fullMarker(point);

          prepare?.(place);
          return place;
        },
      }));
  }

  private tileBounds(): Bounds | undefined {
    if (!this.bounds) return;
    const [west, south, east, north] = this.bounds;

    return [Math.max(-180, west - 1e-9), Math.max(-MERCATOR_LIMIT, south - 1e-9), Math.min(180, east + 1e-9), Math.min(MERCATOR_LIMIT, north + 1e-9)];
  }

  private layerStyles(config: ResolvedMapConfig, sourceLayer: string, load: QueryTileLoader, presentation?: ReturnType<typeof tilePresentation>): VectorTileOverlay[] {
    const base: VectorTileOverlay = {
      type: 'vector-tile', source: 'Query', sourceLayer, layerType: 'symbol',
      tiles: [`places-query://${presentation?.id ?? this.id}/{z}/{x}/{y}`], loadQueryTile: load, queryStyle: presentation?.queryStyle,
      iconField: 'icon', bounds: this.tileBounds(), tileZoom: { maxZoom: 22 },
      popup: config.popup ?? { content: [{ type: 'renderer', rendererId: 'place.details' }] },
    };
    const min = config.markerMinZoom ?? 0;
    const max = config.markerMaxZoom ?? 22;
    const from = Math.max(min, config.labelMinZoom ?? min);
    const to = Math.min(max, config.labelMaxZoom ?? max);

    if (!config.showLabels || from > to) return [{ ...base, zoom: { minZoom: min, maxZoom: max } }];

    if (presentation) return [
      { ...base, zoom: { minZoom: min, maxZoom: max } },
      { ...base, iconField: undefined, textField: '_placesLabel', zoom: { minZoom: from, maxZoom: to } },
    ];

    const layers: VectorTileOverlay[] = [];
    if (from > min) layers.push({ ...base, zoom: { minZoom: min, maxZoom: from - 1e-6 } });
    layers.push({ ...base, textField: 'name', zoom: { minZoom: from, maxZoom: to } });
    if (to < max) layers.push({ ...base, zoom: { minZoom: to + 1e-6, maxZoom: max } });

    return layers;
  }
}
