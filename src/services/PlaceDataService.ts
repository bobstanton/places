import { getPlaceId } from 'places-shared/track';
import { readOverlayFields } from 'places-shared/services';
import type { GpxCacheLookup } from './GpxGeometryCache';
import { GPX_PREVIEW_INTERVAL_MS, lookupStandaloneGpx } from './OverlayDecodeCache';
import { hasPlaceMarker, normalizeFrontmatterTags } from "places-shared/map";
import type { ParameterScope } from 'vaultquery/api';
import { getErrorMessage, isRecord, logger, sleep, type PerformanceMonitor } from "places-shared/utils";
import { App, MarkdownPostProcessorContext, TFile, normalizePath } from "obsidian";
import { getLocationStringFromFrontmatter } from "places-shared/obsidian/utils";
import { DistanceCalculator, Coordinate, parseNamedCoordinate } from "places-shared/geo";
import { MapPlace } from "places-shared/overlay";
import { resolveMarkerIcon, resolveWaypointIcon } from "places-shared/map";
import { extractFrontmatterTagsFromFile } from "./PlaceTagExtractor";
import { Utilities, getError, getFileNameWithoutExtension, readNormalizedProperty, scalarToString } from "places-shared/utils";
import { createMapPlaceFromProperties } from "./MapPlaceFactory";
import { MapBlockSettings, parseLongDistanceAsKilometers, type PlaceSource, type MapPrepareSourceTiming } from "places-shared/settings";
import { TrackDataService } from "./TrackDataService";
import { QueryPreparationCanceled, VaultQueryService, type VaultQueryPlaceResult, type QueryConversionProgress } from "./VaultQueryService";
import PlacesPlugin from "../main";
import { overlayFormatFromPath } from 'places/core';
import { readTrackFileContent } from './TrackFileReader';
import { resolveCurrentSourcePath } from './SourcePathRenames';
import { installedPlugins } from '../ObsidianInternals';

interface DataviewTableData {
  headers: string[];
  values: unknown[][];
}

type DataviewQueryResult =
  | { type: 'table'; headers: string[]; values: unknown[][] }
  | { type: 'list'; values: unknown[] }
  | { type: 'task' | 'calendar'; values: unknown };

const GPX_READ_WINDOW = 4;

interface DataviewApiAdapter {
  index?: { initialized?: boolean };
  tryQuery(source: string, originFile?: string): Promise<DataviewQueryResult>;
}

// What obsidian-dataview's getAPI() returns. Importing the package would
// bundle its DQL engine + Luxon (~150 KB); queries run inside the user's own
// Dataview plugin.
function isDataviewApi(value: unknown): value is DataviewApiAdapter {
  return isRecord(value) && typeof value.tryQuery === 'function';
}

function getDataviewAPI(app: App): DataviewApiAdapter | undefined {
  const dataview = installedPlugins(app).dataview;

  return isRecord(dataview) && isDataviewApi(dataview.api) ? dataview.api : undefined;
}

const vaultQueryLogger = logger.scope('VaultQuery');
const dataviewLogger = logger.scope('Dataview');
const DATAVIEW_INDEX_WAIT_MS = 10_000;

type WorkspaceEventRef = ReturnType<App['workspace']['on']>;

type PlaceSourceId = 'vault-query' | 'dataview' | 'current-note' | 'places';

interface PlaceCollectionProgress extends QueryConversionProgress {
  pointVisible?: (place: MapPlace) => boolean;
  parameterScope?: ParameterScope;
  onEntriesRead?: (current: number, total: number) => void;
}

interface PlaceSourceResult {
  vectorTiles?: VaultQueryPlaceResult['vectorTiles'];
  id: PlaceSourceId;
  places: MapPlace[];
  error?: Error;
  queryErrors?: VaultQueryPlaceResult['errors'];
  unreadable?: boolean;
}

export interface CollectedPlaces {
  vectorTiles?: VaultQueryPlaceResult['vectorTiles'];
  places: MapPlace[];
  sourcesUnreadable: boolean;
  queryErrors: VaultQueryPlaceResult['errors'];
}

export function appendedPlacesStart(previous: readonly MapPlace[], current: readonly MapPlace[]): number {
  return previous.length <= current.length && previous.every((row, index) => row === current[index]) ? previous.length : 0;
}

export class PlaceDataService {
  private dataviewReady: Promise<void> | null = null;
  private vaultQueryService: VaultQueryService;

  constructor(private app: App, private trackDataService: TrackDataService, vaultQueryService: VaultQueryService) {
    this.vaultQueryService = vaultQueryService;
  }

  invalidateQueryCache(): void {
    this.vaultQueryService.invalidateCache();
  }

  extractFromFrontmatter(ctx: MarkdownPostProcessorContext): Promise<{ places: MapPlace[]; unreadable: boolean }> {
    try {
      const path = normalizePath(ctx.sourcePath);
      const file = this.app.vault.getFileByPath(path);
      const fileCache = file ? this.app.metadataCache.getFileCache(file) : this.app.metadataCache.getCache(path);
      const frontmatter = fileCache?.frontmatter;

      if (!fileCache) {
        logger.debug('The current note is not indexed yet; its places are unknown', { path, inVaultIndex: file !== null });

        return Promise.resolve({ places: [], unreadable: true });
      }

      const fields = readOverlayFields(frontmatter);

      if (!fields.location.value && fields.source.value) {
        if (!file) return Promise.resolve({ places: [], unreadable: false });

        return Promise.resolve({ places: this.extractWaypointsFromFile(file, ctx.sourcePath), unreadable: false });
      }

      if (!frontmatter) return Promise.resolve({ places: [], unreadable: false });

      const place = this.extractPlaceFromFrontmatter(frontmatter, path);

      if (!place) return Promise.resolve({ places: [], unreadable: false });

      place.tags = normalizeFrontmatterTags(frontmatter.tags);
      if (!place.metadata) place.metadata = {};
      place.metadata.sourceFile = ctx.sourcePath;

      return Promise.resolve({ places: [place], unreadable: false });
    } catch (error) {
      logger.error('Error extracting from frontmatter:', error);

      return Promise.resolve({ places: [], unreadable: false });
    }
  }

  loadTrackPlaceFromPath(pathSetting: string, sourcePath: string): MapPlace | null {
    const file = this.trackDataService.resolveMarkdownTrackFile(pathSetting, sourcePath);

    if (!file) return null;
    const place = this.extractPlaceFromFile(file);

    if (!place) return null;
    place.tags = extractFrontmatterTagsFromFile(this.app, file.path);
    place.metadata ??= {};
    place.metadata.sourceFile = file.path;

    return place;
  }

  async collectAllPlaces(blockSettings: MapBlockSettings, ctx: MarkdownPostProcessorContext, perf?: PerformanceMonitor, sourceTimings?: MapPrepareSourceTiming[], progress?: PlaceCollectionProgress): Promise<CollectedPlaces> {
    let previousRows: MapPlace[] = [];
    const unique = new Map<string, MapPlace>();
    let previousStream: object | undefined;
    const collectSnapshot = (rows: MapPlace[], stream?: object) => {
      const start = stream && stream === previousStream ? previousRows.length : appendedPlacesStart(previousRows, rows);
      previousStream = stream;
      if (!start) unique.clear();
      for (let i = start; i < rows.length; i++) unique.set(getPlaceId(rows[i]), rows[i]);
      previousRows = rows;
      return this.applyRadius([...unique.values()], blockSettings, ctx);
    };
    const queryProgress = progress ? {
      ...progress,
      isPriorityPlace: progress.isPriorityPlace ? (place: MapPlace) => progress.isPriorityPlace!(place)
        && this.applyRadius([place], blockSettings, ctx).length > 0 : undefined,
      onBatch: progress.onBatch ? async (result: VaultQueryPlaceResult, stream?: object) => progress.onBatch!({
        ...result, places: collectSnapshot(result.places, stream),
      }) : undefined,
    } : undefined;
    const sourceResults = await Promise.all(this.createPlaceSourceCollectors(blockSettings, ctx, queryProgress).map(async collector => {
      const started = Date.now();
      const result = await collector();
      const durationMs = Date.now() - started;

      perf?.mark('source-collected', { source: result.id, durationMs, places: result.places.length });
      sourceTimings?.push({ id: result.id, durationMs, places: result.places.length });

      return result;
    }));
    const queryError = sourceResults.find(result =>
      (result.id === 'vault-query' || result.id === 'dataview') && result.error
    )?.error ?? null;
    const fallbackPlaces = sourceResults
      .filter(result => result.id !== 'vault-query' && result.id !== 'dataview')
      .flatMap(result => result.places);

    if (queryError && fallbackPlaces.length === 0) {
      throw queryError;
    }

    const query = sourceResults.find(result => result.vectorTiles);

    if (query?.vectorTiles && blockSettings.showLabels !== false && query.places.some(place => place.overlay && hasPlaceMarker(place))) {
      query.places = await query.vectorTiles.loadPlaces(new AbortController().signal, query.places, () => {
        if (progress?.isCanceled?.()) throw new QueryPreparationCanceled();
      });
      query.vectorTiles = undefined;
    }
    const places = collectSnapshot(sourceResults.flatMap(result => result.places));

    return { places, vectorTiles: query?.vectorTiles, sourcesUnreadable: sourceResults.some(result => result.unreadable === true), queryErrors: sourceResults.flatMap(result => result.queryErrors ?? []) };
  }

  private applyRadius<T extends Coordinate>(places: T[], blockSettings: MapBlockSettings, ctx: MarkdownPostProcessorContext): T[] {

    if (blockSettings.radius) {
      let fallbackCenter: Coordinate | undefined;

      if (!blockSettings.radius.toLowerCase().includes(' from ')) {
        if (blockSettings.location) {
          fallbackCenter = parseNamedCoordinate(blockSettings.location) ?? undefined;
        }

        if (!fallbackCenter && ctx.sourcePath) {
          fallbackCenter = parseNamedCoordinate(getLocationStringFromFrontmatter(this.app, ctx.sourcePath)) ?? undefined;
        }
      }

      places = this.filterPlacesByRadius(places, blockSettings, fallbackCenter);
    }

    return places;
  }

  private createPlaceSourceCollectors(blockSettings: MapBlockSettings, ctx: MarkdownPostProcessorContext, progress?: PlaceCollectionProgress): Array<() => Promise<PlaceSourceResult>> {
    const collectors: Array<() => Promise<PlaceSourceResult>> = [];

    if (blockSettings.query) {
      collectors.push(() => this.collectQuerySource('vault-query', async () => {
        if (blockSettings.markerRenderer === 'tiled' && progress?.vector !== 'markers') {
          if (blockSettings.radius || progress?.pointVisible) {
            const { places, errors, vectorTiles } = await this.vaultQueryService.extractFromQuery(
              blockSettings.query!, ctx.sourcePath, { ...progress, vector: 'tiles' }, progress?.parameterScope,
            );

            const selected = await vectorTiles?.selectPoints(rows => this.applyRadius(rows, blockSettings, ctx), progress?.pointVisible, () => {
              if (progress?.isCanceled?.()) throw new QueryPreparationCanceled();
            });

            return { places, queryErrors: errors, vectorTiles: selected };
          }
          const { places, errors, vectorTiles } = await this.vaultQueryService.extractVectorQuery(
            blockSettings.query!, ctx.sourcePath, progress, progress?.parameterScope,
          );

          return { places, queryErrors: errors, vectorTiles };
        }
        const { places, errors } = await this.vaultQueryService.extractFromQuery(blockSettings.query!, ctx.sourcePath, progress, progress?.parameterScope);

        return { places, queryErrors: errors };
      }));
    } else if (blockSettings.dataview) {
      collectors.push(() => this.collectQuerySource('dataview', async () => ({ places: await this.extractFromDataviewQuery(blockSettings.dataview!, ctx.sourcePath) })));
    }

    if (!blockSettings.query && !blockSettings.dataview && blockSettings.places === undefined) {
      collectors.push(async () => {
        const { places, unreadable } = await this.extractFromFrontmatter(ctx);

        return { id: 'current-note', places, unreadable };
      });
    }

    if (blockSettings.places !== undefined) {
      collectors.push(async () => {
        const { places, errors } = await this.extractFromPlaces(blockSettings.places!, ctx.sourcePath, {
          isCanceled: progress?.isCanceled,
          onBatch: !blockSettings.query && !blockSettings.dataview ? progress?.onBatch : undefined,
          onEntriesRead: !blockSettings.query && !blockSettings.dataview ? progress?.onEntriesRead : undefined,
        });

        return { id: 'places', places, queryErrors: errors };
      });
    }

    return collectors;
  }

  private async collectQuerySource(id: 'vault-query' | 'dataview', collect: () => Promise<Pick<PlaceSourceResult, 'places' | 'queryErrors'>>): Promise<PlaceSourceResult> {
    try {
      return { id, ...await collect() };
    } catch (error) {
      if (Utilities.isDataviewUnavailableError(error) || Utilities.isVaultQueryUnavailableError(error)) {
        return { id, places: [], error: getError(error) };
      }

      throw error;
    }
  }

  async extractFromPlaces(sources: readonly PlaceSource[], sourcePath: string, progress?: PlaceCollectionProgress): Promise<VaultQueryPlaceResult> {
    const places: MapPlace[] = [];
    const errors: VaultQueryPlaceResult['errors'] = [];
    const seen = new Set<string>();
    let yieldedAt = performance.now(), publishedAt = yieldedAt, publicationDelay = 50;
    let nextProgressAt = -Infinity;
    let hasGpx = false;
    let published = 0;
    const loadGpx = async (file: TFile) => {
      try {
        const content = await readTrackFileContent(this.app, file);
        const gpxCache = typeof content === 'string' && !progress?.isCanceled?.()
          ? await lookupStandaloneGpx(file.path, content) : undefined;

        return { content, gpxCache };
      } catch (error) {
        return { error };
      }
    };
    const pending = new Map<number, { file: TFile; read: ReturnType<typeof loadGpx> }>();
    let queuedUntil = 0;
    const resolveLink = (link: string) => this.app.metadataCache.getFirstLinkpathDest(
      resolveCurrentSourcePath(link), resolveCurrentSourcePath(sourcePath),
    );
    const queueFollowingTracks = (index: number) => {
      queuedUntil = Math.max(queuedUntil, index + 1);
      const end = Math.min(sources.length, index + GPX_READ_WINDOW);

      while (queuedUntil < end) {
        const next = sources[queuedUntil];

        if (typeof next !== 'string' || !/\.gpx$/i.test(next)) return;
        const target = resolveLink(next);

        if (!target || seen.has(target.path) || overlayFormatFromPath(target.path) !== 'gpx') return;
        for (const item of pending.values()) if (item.file.path === target.path) return;
        pending.set(queuedUntil++, { file: target, read: loadGpx(target) });
      }
    };

    for (const [index, entry] of sources.entries()) {
      if (progress?.isCanceled?.()) throw new QueryPreparationCanceled();

      if (progress?.onEntriesRead && performance.now() >= nextProgressAt) {
        progress.onEntriesRead(index, sources.length);
        nextProgressAt = performance.now() + 250;
      }

      let errorPath = `places[${index}]`;

      try {
        let place: MapPlace | null;

        if (typeof entry === 'string') {
          errorPath = entry;
          const queued = pending.get(index);
          pending.delete(index);
          const file = queued?.file ?? resolveLink(entry);

          if (!file) throw new Error('Linked file was not found.');
          if (seen.has(file.path)) continue;
          seen.add(file.path);
          errorPath = file.path;
          const format = overlayFormatFromPath(file.path);

          if (format === 'md') {
            place = this.extractPlaceFromFile(file);
          } else if (format === 'gpx' || format === 'fit' || format === 'geojson' || format === 'csv') {
            let content: string | Uint8Array;
            let gpxCache: GpxCacheLookup | undefined;
            if (format === 'gpx') {
              const current = queued?.read ?? loadGpx(file);
              queueFollowingTracks(index);
              const result = await current;
              if ('error' in result) throw result.error;
              ({ content, gpxCache } = result);
            } else {
              content = await readTrackFileContent(this.app, file);
            }
            if (progress?.isCanceled?.()) throw new QueryPreparationCanceled();
            place = createMapPlaceFromProperties({ gpxCache, properties: { overlay_source: content }, name: file.basename, filePath: file.path });
          } else {
            throw new Error('Linked file must be a place note, GPX, FIT, GeoJSON or coordinate CSV.');
          }

          if (!place) throw new Error('Linked file has no valid Location or overlay contents.');
          hasGpx ||= format === 'gpx';
          place.metadata ??= {};
          place.metadata.sourceFile = file.path;
        } else {
          const coordinate = parseNamedCoordinate(readNormalizedProperty(entry, 'location'));

          if (!coordinate) continue;
          place = createMapPlaceFromProperties({
            properties: entry,
            name: scalarToString(readNormalizedProperty(entry, 'name')) || coordinate.name || '',
          });
        }

        if (place) places.push(place);
      } catch (error) {
        if (error instanceof QueryPreparationCanceled) throw error;
        errors.push({ path: errorPath, error: getErrorMessage(error) });
      }

      const firstGpxPreview = !published && hasGpx;
      const previewDue = firstGpxPreview ? places.length > 1 : performance.now() - publishedAt >= publicationDelay;
      if (progress?.onBatch && index + 1 < sources.length && places.length > published && previewDue) {
        await progress.onBatch({ places: [...places], errors: [...errors] });
        publishedAt = performance.now();
        published = places.length;
        publicationDelay = Math.min(1000, Math.max(hasGpx ? GPX_PREVIEW_INTERVAL_MS : 0, publicationDelay * 2));
      }

      if (performance.now() - yieldedAt >= 8) { await sleep(0); yieldedAt = performance.now(); }
    }

    if (progress?.isCanceled?.()) throw new QueryPreparationCanceled();
    if (sources.length) progress?.onEntriesRead?.(sources.length, sources.length);

    return { places, errors };
  }

  // A place within the radius of ANY center point is included.
  // `{distance}[unit] from {lat}, {lng} [or {lat}, {lng} ...]`,
  // where an omitted unit takes the configured units setting.
  //   "50 from 41.408, -75.662"
  //   "50mi from 41.408, -75.662"
  //   "15mi from 41.408, -75.662 or 41.573, -75.501"
  //   "80km from 41.408, -75.662 or 41.573, -75.501 or 40.986, -75.195"
  private filterPlacesByRadius<T extends Coordinate>(places: T[], blockSettings: MapBlockSettings, fallbackCenter?: Coordinate): T[] {
    if (!blockSettings.radius) return places;

    const radiusStr = blockSettings.radius.toLowerCase();
    const fromIndex = radiusStr.indexOf(' from ');

    const distanceStr = fromIndex !== -1
      ? radiusStr.substring(0, fromIndex).trim()
      : radiusStr.trim();

    const radiusKm = parseLongDistanceAsKilometers(distanceStr, PlacesPlugin.settings.units);

    if (radiusKm === undefined) {
      logger.warn('Invalid radius distance:', distanceStr);

      return places;
    }

    let centers: Coordinate[];

    if (fromIndex !== -1) {
      const coordsStr = blockSettings.radius.substring(fromIndex + 6).trim(); // preserve case for parsing
      const coordParts = coordsStr.split(/\s+or\s+/i);

      centers = [];

      for (const coordPart of coordParts) {
        const center = parseNamedCoordinate(coordPart.trim());

        if (!center) {
          logger.warn('Invalid radius coordinate:', coordPart.trim());

          return places;
        }

        centers.push(center);
      }
    } else if (fallbackCenter) {
      centers = [fallbackCenter];
    } else {
      logger.warn('radius has no "from" clause and no location was found in the code block settings or note frontmatter. Use: radius: 50 from lat, lng');

      return places;
    }

    return places.filter(place =>
      centers.some(center => {
        const distanceKm = DistanceCalculator.haversineDistance(
          center.latitude, center.longitude,
          place.latitude, place.longitude
        );

        return (distanceKm) <= (radiusKm);
      })
    );
  }

  async extractFromDataviewQuery(query: string, sourcePath: string): Promise<MapPlace[]> {
    try {
      const results = await this.executePlacesQuery(query, sourcePath);

      if (!results) return [];

      const places = this.convertQueryResultsToPlaces(results);

      return places;
    } catch (error) {
      if (Utilities.isDataviewUnavailableError(error)) {
        throw error;
      }

      logger.warn('Dataview query error:', error);

      return [];
    }
  }

  private async executePlacesQuery(query: string, sourcePath: string): Promise<DataviewTableData | undefined> {
    const dataview = getDataviewAPI(this.app);

    if (!dataview) {
      throw new Error("Dataview plugin is not available");
    }

    await this.ensureDataviewReady(dataview);

    if (!query) {
      throw new Error("Query parameter is required");
    }

    const tableQuery = this.transformToTableQuery(query);

    // Yield to allow loading indicator to render before query execution
    await new Promise(resolve => window.requestAnimationFrame(resolve));

    const result = await dataview.tryQuery(tableQuery, sourcePath);

    if (result.type !== 'table') {
      throw new Error(`Expected a Dataview table result, received ${result.type}.`);
    }

    if (result.values.length === 0) {
      return undefined;
    }

    return { headers: result.headers, values: result.values };
  }

  private transformToTableQuery(query: string): string {
    const trimmed = query.trim();
    const upperQuery = trimmed.toUpperCase();

    const fields = 'file.frontmatter';

    if (upperQuery.startsWith('TABLE')) {
      return this.augmentTableQuery(trimmed, fields);
    }

    if (upperQuery.startsWith('LIST')) {
      const afterList = trimmed.substring(4).trim();

      return `TABLE ${fields}\n${afterList}`;
    }

    return `TABLE ${fields}\n${trimmed}`;
  }

  private augmentTableQuery(query: string, requiredFields: string): string {
    const upperQuery = query.toUpperCase();
    const fromIndex = upperQuery.indexOf('FROM');

    if (fromIndex === -1) {
      return query;
    }

    const tableIndex = upperQuery.indexOf('TABLE') + 5;
    const existingFields = query.substring(tableIndex, fromIndex).trim();
    const afterFrom = query.substring(fromIndex);

    if (existingFields.toUpperCase().includes('FILE.FRONTMATTER')) {
      return query;
    }

    const allFields = existingFields ? `${existingFields}, ${requiredFields}` : requiredFields;

    return `TABLE ${allFields}\n${afterFrom}`;
  }

  private convertQueryResultsToPlaces(queryResults: DataviewTableData): MapPlace[] {
    const headers = queryResults.headers;
    const rows = queryResults.values;

    const colIndex: Record<string, number> = {};

    headers.forEach((header, idx) => {
      colIndex[header.toLowerCase()] = idx;
    });

    const getCol = (row: Array<unknown>, name: string): unknown => {
      const idx = colIndex[name.toLowerCase()];

      return idx !== undefined ? row[idx] : undefined;
    };

    const places: MapPlace[] = [];

    for (const row of rows) {
      try {
        const fileLink = row[0];
        const filePath = isRecord(fileLink) && typeof fileLink.path === 'string' ? fileLink.path : undefined;

        if (!filePath) continue;

        const rawFrontmatter = getCol(row, 'file.frontmatter');

        if (!isRecord(rawFrontmatter)) continue;
        const frontmatter = rawFrontmatter;

        const place = createMapPlaceFromProperties({
          properties: frontmatter,
          name: getFileNameWithoutExtension(filePath, 'Unknown', /\.md$/i),
          filePath,
          tags: normalizeFrontmatterTags(frontmatter['tags']),
          metadata: { ...frontmatter, sourceFile: filePath },
        });

        if (!place) continue;

        places.push(place);
      } catch {
        continue;
      }
    }

    return places;
  }

  private extractWaypointsFromFile(file: TFile, filePath: string): MapPlace[] {
    try {
      const trackData = this.trackDataService.extractTrackFromNote(file);
      const { waypoints } = trackData;

      if (!waypoints || waypoints.length === 0) return [];

      return waypoints.map((waypoint, index) => {
        const place: MapPlace = {
          id: `waypoint:${filePath}:${index}`,
          latitude: waypoint.lat,
          longitude: waypoint.lon,
          name: waypoint.name,
          icon: resolveWaypointIcon(waypoint) ?? resolveMarkerIcon(),
          filePath: filePath
        };

        place.tags = extractFrontmatterTagsFromFile(this.app, filePath);
        if (!place.metadata) place.metadata = {};
        place.metadata.sourceFile = filePath;

        place.metadata.isWaypoint = true;
        place.metadata.waypointDescription = waypoint.description;
        place.metadata.waypointSymbol = waypoint.symbol;
        place.metadata.waypointType = waypoint.type;
        place.metadata.waypointComment = waypoint.comment;
        place.metadata.waypointLink = waypoint.link;
        place.metadata.waypointElevation = waypoint.elevation;

        return place;
      });
    } catch {
      return [];
    }
  }

  private extractPlaceFromFrontmatter(frontmatter: Record<string, unknown>, filePath: string): MapPlace | null {
    try {
      const noteTitle = getFileNameWithoutExtension(filePath, 'Unknown', /\.md$/i);

      return createMapPlaceFromProperties({
        properties: frontmatter,
        name: noteTitle,
        filePath,
      });
    } catch (error) {
      logger.error('Error extracting place from frontmatter:', error);

      return null;
    }
  }

  private extractPlaceFromFile(file: TFile): MapPlace | null {
    const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;

    if (!frontmatter) return null;

    return this.extractPlaceFromFrontmatter(frontmatter, file.path);
  }

  async getFilesFromQuerySettings(settings: { dataview?: string; query?: string }, sourcePath: string, parameterScope?: ParameterScope): Promise<TFile[]> {
    if (settings.query) {
      return await this.getFilesFromVaultQuery(settings.query, sourcePath, parameterScope);
    } else if (settings.dataview) {
      return await this.getFilesFromDataviewQuery(settings.dataview, sourcePath);
    }

    return [];
  }

  async getFilesFromDataviewQuery(query: string, sourcePath: string): Promise<TFile[]> {
    const dataview = getDataviewAPI(this.app);

    if (!dataview) {
      throw new Error("Dataview plugin is not available");
    }

    await this.ensureDataviewReady(dataview);

    if (!query || typeof query !== 'string') {
      throw new Error("Dataview query parameter is required and must be a string");
    }

    let dqlQuery = query;

    if (!dqlQuery.startsWith("LIST")) {
      dqlQuery = "LIST \n" + query;
    }

    const result = await dataview.tryQuery(dqlQuery, sourcePath);

    if (result.type !== 'list') {
      throw new Error(`Expected a Dataview list result, received ${result.type}.`);
    }

    if (result.values.length === 0) {
      return [];
    }

    const files: TFile[] = [];

    for (const value of result.values) {
      const filePath = isRecord(value) && typeof value.path === 'string' ? value.path : undefined;

      if (!filePath) continue;
      const file = this.app.vault.getFileByPath(normalizePath(filePath));

      if (file) {
        files.push(file);
      }
    }

    return files;
  }

  // `sourcePath` resolves placeholders like {this.outgoingLinks} against that note.
  async getFilesFromVaultQuery(query: string, sourcePath?: string, parameterScope?: ParameterScope): Promise<TFile[]> {
    try {
      const results = await this.vaultQueryService.executeQuery(query, sourcePath, parameterScope);

      if (!results || results.length === 0) {
        return [];
      }

      const files: TFile[] = [];

      for (const row of results) {
        const path = isRecord(row) ? row.path : undefined;

        if (typeof path !== 'string' || !path) {
          vaultQueryLogger.warn('Skipping row: missing required "path" column');
          continue;
        }

        const file = this.app.vault.getFileByPath(normalizePath(path));

        if (file) {
          files.push(file);
        }
      }

      return files;
    } catch (error) {
      throw getError(error);
    }
  }

  private async ensureDataviewReady(dataview: DataviewApiAdapter): Promise<void> {
    if (dataview.index?.initialized) return;
    if (!this.dataviewReady) this.dataviewReady = this.waitForDataviewIndex(dataview);

    await this.dataviewReady;
  }

  private waitForDataviewIndex(dataview: DataviewApiAdapter): Promise<void> {
    const startTime = Date.now();

    dataviewLogger.info('Waiting for Dataview index initialization');

    return new Promise(resolve => {
      if (dataview.index?.initialized) {
        dataviewLogger.debug('Dataview index already initialized');
        resolve();

        return;
      }

      let resolved = false;
      let refreshRef: WorkspaceEventRef | null = null;
      const resolveOnce = (ready: boolean, reason: string) => {
        if (resolved) return;
        resolved = true;
        window.clearTimeout(timeout);
        if (refreshRef) this.app.workspace.offref(refreshRef);
        const duration = Date.now() - startTime;

        if (ready) {
          dataviewLogger.info(`Index ready after ${duration}ms (${reason})`);
        } else {
          dataviewLogger.warn(`Index not ready after ${duration}ms (${reason}); proceeding with current Dataview state`);
        }

        resolve();
      };

      const timeout = window.setTimeout(() => resolveOnce(Boolean(dataview.index?.initialized), 'timeout'), DATAVIEW_INDEX_WAIT_MS);

      refreshRef = this.app.workspace.on('dataview:refresh-views', () => {
        if (dataview.index?.initialized) resolveOnce(true, 'dataview:refresh-views');
      });
    });
  }
}
