import { SharedConsumers } from './SharedConsumers';
import { createQueryMarker, fullMarkerColumns, QueryRowPlan, queryPlaceId, queryName } from './QueryRowPlan';
import { MERCATOR_LIMIT, QueryVectorTiles, type QueryPoint, queryPoint, tileSql } from './QueryVectorTiles';
import { GPX_PREVIEW_INTERVAL_MS, lookupStandaloneGpx, overlayDecodeCacheStats } from './OverlayDecodeCache';
import { parametersForSql } from 'places/core';
import { logger as rootLogger } from "places-shared/utils";
import { MapPlace } from "places-shared/overlay";
import { WorkSlice, toError, Utilities, getErrorMessage, scalarToString, normalizePropertyName, readNormalizedProperty, sleep, isRecord } from "places-shared/utils";
import { OverlayLoadMetrics } from "places/core";
import { VaultQueryPreparingError, VaultQueryService as VaultQueryServiceBase, vaultQuerySqlError } from "./VaultQueryServiceBase";
export { VaultQueryPreparingError } from "./VaultQueryServiceBase";
import type { IVaultQueryAPI, ParameterScope, EventRef, QueryResult } from "vaultquery/api";
import { resolveCurrentSourcePath } from "./SourcePathRenames";
import { relationKeys } from './QueryTableScope';

declare module 'vaultquery/api' {
  interface IVaultQueryAPI {
    on(event: 'index-sweep-complete', callback: (event: { table: string }) => void): EventRef;
  }
}

export interface VaultQueryPlaceResult {
  vectorTiles?: QueryVectorTiles;
  places: MapPlace[];
  errors: Array<{ path: string; error: string }>;
}

export const FIRST_QUERY_PREVIEW_ROWS = 256;

export interface QueryConversionProgress {
  markerIconRules?: readonly string[];
  vector?: 'markers' | 'tiles';
  viewportQuery?: string;
  previousProviderRows?: readonly MapPlace[];
  onBatch?: (result: VaultQueryPlaceResult, stream?: object) => Promise<void>;
  onSnapshotRead?: () => void;
  onIndexWait?: (waiting: boolean) => void;
  signal?: AbortSignal;
  isCanceled?: () => boolean;
  isPriorityPlace?: (place: MapPlace) => boolean;
}

export class QueryPreparationCanceled extends Error {
  constructor() { super('Query preparation was superseded'); }
}

const logger = rootLogger.scope('VaultQuery');

const VAULTQUERY_DATABASE_PREPARING_MESSAGE = 'Waiting for VaultQuery...';

const FRONTMATTER_INDEXING_DISABLED_MESSAGE = 'Enable frontmatter indexing in VaultQuery to use note properties (including Location) in Places queries.';

function queryCacheKeySourcePath(key: string): unknown {
  const parsed: unknown = JSON.parse(key);

  return Array.isArray(parsed) ? parsed[1] : undefined;
}

function isFrontmatterIndexingDisabled(api: IVaultQueryAPI): boolean {
  return api.getCapabilities().indexing.frontmatter === false;
}

function frontmatterIndexingDisabledError(): VaultQueryValidationError {
  return new VaultQueryValidationError(FRONTMATTER_INDEXING_DISABLED_MESSAGE, [
    {
      type: 'text',
      title: 'How to fix',
      items: ['Enable "Index frontmatter" in Settings > VaultQuery, wait for indexing to finish, then refresh this block.'],
    },
  ]);
}

export interface VaultQueryHelpSection {
  type: 'text' | 'sql';
  title: string;
  items?: string[];
  code?: string;
}

export class VaultQueryValidationError extends Error {
  constructor(message: string, public readonly helpSections: VaultQueryHelpSection[]) {
    super(message);
    this.name = 'VaultQueryValidationError';
  }
}

interface QueryConsumer {
  progress?: QueryConversionProgress;
  error?: Error;
}

interface PlaceQueryEntry {
  reuseKey?: string;
  reusable?: Map<string, MapPlace[]>;
  providerOnly?: boolean;
  invalidatedPaths?: Set<string>;
  stale?: boolean;
  result: Promise<VaultQueryPlaceResult>;
  waitingForIndex?: boolean;
  consumers: SharedConsumers<QueryConsumer>;
  timestamp: number;
  bytes?: number;
}

interface QueryCacheEntry {
  results: unknown[];
  timestamp: number;
  bytes: number;
}

interface PlacesSchemaResult {
  success: boolean;
  error?: string;
  frontmatterIndexingDisabled?: boolean;
}

const QUERY_RESULT_CACHE_TTL_MS = 30 * 1000;
const QUERY_RESULT_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const QUERY_RESULT_CACHE_MAX_ENTRIES = 50;

class QueryByteCounter {
  private static readonly placeBytes = new WeakMap<MapPlace, number>();
  private readonly seen = new Set<object | string>();
  private bytes = 0;
  private readonly rowValues = new Set<string | object>();

  countPlace(place: MapPlace): void {
    if (this.bytes > QUERY_RESULT_CACHE_MAX_BYTES) return;
    if (place.settings) this.visit(place.settings);
    if (place.settingsLayers) this.visit(place.settingsLayers);
    const cached = QueryByteCounter.placeBytes.get(place);

    if (cached !== undefined) {
      this.bytes += cached;
      return;
    }
    const before = this.bytes;
    const { metadata, queryRow } = place;

    if (metadata && queryRow && metadata !== queryRow && !this.seen.has(metadata)) {
      const keys = Object.keys(metadata);

      if (keys.every(key => Object.prototype.hasOwnProperty.call(queryRow, key) && metadata[key] === queryRow[key])) {
        this.rowValues.add(metadata);
        this.bytes += 64 + keys.length * 24;
      }
    }
    this.visit(place, this.rowValues);
    this.rowValues.clear();
    if (!place.overlay && this.bytes <= QUERY_RESULT_CACHE_MAX_BYTES) QueryByteCounter.placeBytes.set(place, this.bytes - before);
  }

  count(item: unknown): number {
    this.visit(item);

    return this.bytes;
  }

  private visit(item: unknown, rowValues?: Set<string | object>): void {
    if (this.bytes > QUERY_RESULT_CACHE_MAX_BYTES) return;
    if (typeof item === 'string') {
      this.bytes += rowValues?.has(item) ? 8 : 16 + item.length * 2;
      rowValues?.add(item);

      return;
    }
    if (!item || typeof item !== 'object') {
      this.bytes += 8;

      return;
    }
    if (Array.isArray(item) && item.length > 0 && item.every(value => typeof value === 'number')) {
      this.bytes += 32 + item.length * 8;

      return;
    }
    if (this.seen.has(item) || rowValues?.has(item)) return;
    (rowValues ?? this.seen).add(item);
    this.bytes += 64;

    if (ArrayBuffer.isView(item)) {
      this.bytes += item.buffer.byteLength;
    } else if (item instanceof ArrayBuffer) {
      this.bytes += item.byteLength;
    } else if (Array.isArray(item)) {
      for (const value of item) {
        this.bytes += 8;
        this.visit(value, rowValues);
        if (this.bytes > QUERY_RESULT_CACHE_MAX_BYTES) break;
      }
    } else if (isRecord(item)) {
      for (const key of Object.keys(item)) {
        this.bytes += 16;
        if (!this.seen.has(key)) {
          this.seen.add(key);
          this.bytes += key.length * 2;
        }
        this.visit(item[key], rowValues);
        if (this.bytes > QUERY_RESULT_CACHE_MAX_BYTES) break;
      }
    }
  }
}

function providerKey(id: string | undefined): string | undefined {
  return id === undefined ? undefined : `\0${id}`;
}

export function isReusableProviderPlace(place: MapPlace): boolean {
  return !place.filePath && !place.overlay && !!place.queryRow && queryPlaceId(place.queryRow) !== undefined;
}

class ConvertedRowReuse {
  private counter = new QueryByteCounter();

  resultBytes(value: VaultQueryPlaceResult): number {
    return this.counter.count({ ...value, places: [] }) + value.places.length * 8;
  }

  readonly next = new Map<string, MapPlace[]>();
  private readonly used = new Set<MapPlace>();
  reused = 0;

  constructor(private previous: ReadonlyMap<string, readonly MapPlace[]> | undefined, private readonly providerOnly = false) {}

  static fromActiveRows(rows: readonly MapPlace[]): ConvertedRowReuse {
    const previous = new Map<string, MapPlace[]>();

    for (const place of rows) {
      if (place.queryRow && !place.filePath) ConvertedRowReuse.index(previous, providerKey(queryPlaceId(place.queryRow)), place);
    }

    return new ConvertedRowReuse(previous);
  }

  reset(): void {
    this.counter = new QueryByteCounter();
    this.previous = undefined;
    this.next.clear();
    this.used.clear();
    this.reused = 0;
  }

  take(path: string | undefined, row: Record<string, unknown>): MapPlace | undefined {
    if (!path || !this.previous) return undefined;
    const place = this.previous.get(path)?.find(candidate =>
      (!this.providerOnly || !candidate.filePath) && !this.used.has(candidate)
      && candidate.queryRow !== undefined && sameColumns(row, candidate.queryRow));

    if (!place) return undefined;
    this.used.add(place);
    this.reused++;

    return place;
  }

  record(path: string | undefined, place: MapPlace): void {
    this.counter.countPlace(place);
    ConvertedRowReuse.index(this.next, path, place);
  }

  private static index(index: Map<string, MapPlace[]>, path: string | undefined, place: MapPlace): void {
    if (!path || place.overlay) return;
    const places = index.get(path);

    if (places) places.push(place);
    else index.set(path, [place]);
  }
}

function sameColumns(row: Record<string, unknown>, previous: Record<string, unknown>): boolean {
  let columns = 0;

  for (const key in row) {
    if (row[key] !== previous[key]) return false;
    columns++;
  }

  for (const key in previous) {
    if (!(key in row)) return false;
    columns--;
  }

  return columns === 0;
}



interface VaultQueryRefresh {
  onFilesIndexed(paths: readonly string[], tables: readonly string[] | undefined): void;
  onFileRemoved(path: string): void;
  onVaultIndexed(): void;
  onProviderTablesChanged(tables: readonly string[]): void;
  onIndexSweepComplete(table: string): void;
}

export class VaultQueryService extends VaultQueryServiceBase {
  private schemaResult: PlacesSchemaResult = { success: false };
  private queryCache: Map<string, QueryCacheEntry> = new Map();
  private placeQueries = new Map<string, PlaceQueryEntry>();
  // Identical queries already running share one execution.
  //
  // `queryCache` only fills once a query completes, and N map blocks opening
  // together all miss it and each ran its own copy of the same SQL - on an
  // eight-map note the last block waited ~2s for rows the first already had.
  private inFlightQueries: Map<string, Promise<unknown[]>> = new Map();
  private readonly relationLookups = new Map<string, Promise<{ relations: string[]; complete: boolean } | null>>();
  private queryScopes = new Map<string, { tables?: ReadonlySet<string> }>();
  private refreshEvents?: { api: IVaultQueryAPI; refs: EventRef[] };
  private refresh?: VaultQueryRefresh;
  private cacheExpiry: number | undefined;
  private queriesDisposed = false;

  protected override async onInitialized(api: IVaultQueryAPI): Promise<void> {
    await this.ensureFilesView(api);
    this.schemaResult = await this.tryCreateSchema(api);

    this.subscribeToRefreshEvents(api);
  }

  setRefreshHandler(refresh: VaultQueryRefresh): void {
    this.refresh = refresh;
    this.subscribeToRefreshEvents();
  }

  private subscribeToRefreshEvents(api = this.getApi()): void {
    if (!api || this.refreshEvents?.api === api || this.queriesDisposed) return;
    this.unsubscribeFromRefreshEvents();
    const refs = [
      api.on('files-indexed', event => this.notifyFileIndexed(event.paths, event.tables)),
      api.on('index-sweep-complete', ({ table }) => this.refresh?.onIndexSweepComplete(table)),
      api.on('file-removed', ({ path }) => {
        this.invalidateCache();
        this.refresh?.onFileRemoved(path);
      }),
      api.on('vault-indexed', () => {
        this.invalidateCache();
        this.refresh?.onVaultIndexed();
      }),
      api.on('provider-tables-changed', event => {
        this.invalidateTables(event.tables, 'provider');
        logger.debug('Provider tables changed', event);
        this.refresh?.onProviderTablesChanged(event.tables);
      }),
    ];

    this.refreshEvents = { api, refs };
  }

  private unsubscribeFromRefreshEvents(): void {
    if (!this.refreshEvents) return;
    const { api, refs } = this.refreshEvents;

    this.refreshEvents = undefined;
    for (const ref of refs) api.off(ref);
  }

  protected override resetState(): void {
    super.resetState();
    this.schemaResult = { success: false };
    this.invalidateCache();
  }

  protected override onDatabaseLost(): void {
    this.unsubscribeFromRefreshEvents();
  }

  private async ensureFilesView(api: IVaultQueryAPI): Promise<void> {
    await api.execute(`CREATE VIEW IF NOT EXISTS places_files AS
      SELECT path, basename AS title, name, basename, extension, folder,
        size, created, modified, revision, indexed, content_status, content_error,
        content AS overlay_source
      FROM other_files WHERE extension IN ('gpx', 'fit', 'geojson')`);
  }

  private async tryCreateSchema(api: IVaultQueryAPI): Promise<PlacesSchemaResult> {
    if (isFrontmatterIndexingDisabled(api)) {
      return { success: false, error: FRONTMATTER_INDEXING_DISABLED_MESSAGE, frontmatterIndexingDisabled: true };
    }

    try {
      await api.execute(`CREATE INDEX IF NOT EXISTS idx_prop_location ON properties(path, value) WHERE key = 'Location'`);
    } catch (error) {
      logger.debug('Location index creation failed', { error: getErrorMessage(error) });
    }

    try {
      const views = ['places', 'places_simple', 'places_tracks'];

      for (const view of views) {
        await api.execute(`DROP VIEW IF EXISTS ${view}`);
      }

      const columns = await api.query("SELECT name FROM pragma_table_info('note_properties')");
      const names = new Set(columns.map(row => String(row.name).toLowerCase()));
      const missingOverlayColumns = ['overlay_source', 'overlay_cache']
        .filter(column => !names.has(column)).map(column => `NULL AS ${column}`);

      const overlayColumns = missingOverlayColumns.length ? `, ${missingOverlayColumns.join(', ')}` : '';

      await api.execute(`CREATE VIEW IF NOT EXISTS places AS SELECT n.title AS title, np.*${overlayColumns}, n.modified AS note_modified, n.size AS note_size, (SELECT GROUP_CONCAT(value, char(10)) FROM properties p WHERE p.path = np.path AND p.key = 'tags') AS note_tags FROM note_properties np JOIN notes n ON n.path = np.path WHERE "Location" IS NOT NULL`);
      await api.execute(`CREATE VIEW IF NOT EXISTS places_simple AS SELECT np.path, n.title, "Location" as location, np.icon FROM note_properties np JOIN notes n ON n.path = np.path WHERE "Location" IS NOT NULL`);
      await api.execute(`CREATE VIEW IF NOT EXISTS places_tracks AS SELECT * FROM places`);

      this.invalidateCache();

      return { success: true };
    } catch (e) {
      logger.error('Failed to create views', e);

      return { success: false, error: getErrorMessage(e) };
    }
  }

  private async recoverQuerySchema(api: IVaultQueryAPI, error: unknown): Promise<boolean> {
    if (!isRecord(error) || typeof error.missingRelation !== 'string') return false;
    const relation = error.missingRelation;

    if (relation === 'other_files') throw new VaultQueryValidationError(getErrorMessage(error), []);
    if (relation === 'places_files') {
      await this.ensureFilesView(api);

      return true;
    }

    if (!['places', 'places_simple', 'places_tracks', 'note_properties'].includes(relation)) return false;
    this.schemaResult = await this.tryCreateSchema(api);
    if (this.schemaResult.frontmatterIndexingDisabled) throw frontmatterIndexingDisabledError();
    if (!this.schemaResult.success) throw new VaultQueryPreparingError(this.schemaResult.error ?? VAULTQUERY_DATABASE_PREPARING_MESSAGE);

    return true;
  }

  private getCacheKey(sql: string, sourcePath?: string, parameter?: Record<string, unknown>, vector?: QueryConversionProgress['vector'], markerIconRules?: readonly string[]): string {
    return JSON.stringify([sql, sourcePath ?? '', parameter, vector, markerIconRules]);
  }

  private trimQueryCache(): void {
    if (this.cacheExpiry !== undefined) window.clearTimeout(this.cacheExpiry);
    this.cacheExpiry = undefined;
    const now = Date.now();
    const completed = [
      ...[...this.queryCache].map(([key, entry]) => ({ key, entry, cache: this.queryCache })),
      ...[...this.placeQueries].filter(([, entry]) => entry.bytes !== undefined)
        .map(([key, entry]) => ({ key, entry, cache: this.placeQueries })),
    ].sort((a, b) => b.entry.timestamp - a.entry.timestamp);
    let bytes = 0;
    let count = 0;
    let expires = Infinity;

    for (const { key, entry, cache } of completed) {
      const size = entry.bytes!;

      if (now - entry.timestamp >= QUERY_RESULT_CACHE_TTL_MS
        || size > QUERY_RESULT_CACHE_MAX_BYTES - bytes || count >= QUERY_RESULT_CACHE_MAX_ENTRIES) {
        cache.delete(key);
      } else {
        count++;
        bytes += size;
        expires = Math.min(expires, entry.timestamp + QUERY_RESULT_CACHE_TTL_MS);
      }
    }

    if (Number.isFinite(expires)) {
      this.cacheExpiry = window.setTimeout(() => this.trimQueryCache(), Math.max(1, expires - now));
    }

    for (const key of this.queryScopes.keys()) {
      if (!this.queryCache.has(key) && !this.placeQueries.has(key) && !this.inFlightQueries.has(key)) this.queryScopes.delete(key);
    }
  }

  invalidateCache(sourcePath?: string): void {
    this.invalidateQueryCaches(key => sourcePath === undefined || queryCacheKeySourcePath(key) === sourcePath);
  }

  private invalidateQueryCaches(matches: (key: string) => boolean, retainRows?: 'indexed' | 'provider'): void {
    for (const [key, entry] of this.placeQueries) {
      if (!matches(key)) continue;
      if (retainRows && (entry.bytes === undefined || entry.reusable?.size)) {
        entry.stale = true;
        if (retainRows === 'provider') entry.providerOnly = true;
      } else this.placeQueries.delete(key);
    }
    for (const cache of [this.queryCache, this.inFlightQueries]) {
      for (const key of cache.keys()) {
        if (matches(key)) cache.delete(key);
      }
    }

    this.trimQueryCache();
  }

  private invalidateTables(tables?: readonly string[], retainRows?: 'indexed' | 'provider'): void {
    if (!tables?.length) {
      this.invalidateQueryCaches(() => true, retainRows);
      return;
    }

    const changed = relationKeys(tables);

    this.invalidateQueryCaches(key => {
      const reads = this.queryScopes.get(key)?.tables;

      return !reads || [...changed].some(table => reads.has(table));
    }, retainRows);
  }

  private rememberQueryScope(key: string, query: string): void {
    if (this.queryScopes.has(key)) return;
    const scope: { tables?: ReadonlySet<string> } = {};

    this.queryScopes.set(key, scope);
    if (query.includes('{')) return;
    void this.resolveQueryRelations(query).then(resolved => {
      if (this.queryScopes.get(key) === scope && resolved?.complete) scope.tables = relationKeys(resolved.relations);
    });
  }

  override async executeQuery(sql: string, sourcePath?: string, scope?: ParameterScope): Promise<unknown[]> {
    sourcePath = sourcePath ? resolveCurrentSourcePath(sourcePath) : undefined;
    const api = await this.ensureQueryReady();

    this.trimQueryCache();
    const cacheKey = this.getCacheKey(sql, sourcePath, parametersForSql(sql, scope?.values()));
    const cached = this.queryCache.get(cacheKey);

    if (cached) return cached.results;
    const existing = this.inFlightQueries.get(cacheKey);

    if (existing) return await existing;

    const execution = this.runQuery(api, sql, sourcePath, scope).then(results => {
      if (this.inFlightQueries.get(cacheKey) === execution && results.length && !api.getIndexingStatus().isIndexing) {
        this.queryCache.set(cacheKey, { results, timestamp: Date.now(), bytes: new QueryByteCounter().count(results) + cacheKey.length * 2 });
        this.trimQueryCache();
      }

      return results;
    });

    this.inFlightQueries.set(cacheKey, execution);
    this.rememberQueryScope(cacheKey, sql);
    void execution.catch(() => undefined).finally(() => {
      if (this.inFlightQueries.get(cacheKey) === execution) this.inFlightQueries.delete(cacheKey);
      this.trimQueryCache();
    });

    return await execution;
  }

  private async ensureQueryReady(): Promise<IVaultQueryAPI> {
    await this.ensureReady();

    return this.getApi()!;
  }

  private async waitForIndex(api: IVaultQueryAPI, onWait?: () => void): Promise<void> {
    if (api.getIndexingStatus().isIndexing) {
      onWait?.();

      await this.waitForReadyIndex(api);
    }

    if (api.getIndexingStatus().isIndexing) throw new VaultQueryPreparingError(VAULTQUERY_DATABASE_PREPARING_MESSAGE);
  }

  private async runQuery(api: IVaultQueryAPI, sql: string, sourcePath?: string, scope?: ParameterScope): Promise<unknown[]> {
    await this.waitForIndex(api);

    const read = () => scope ? api.query(sql, sourcePath, { scope }) : api.query(sql, sourcePath);

    try {
      return await read();
    } catch (error) {
      if (await this.recoverQuerySchema(api, error)) return read();

      throw vaultQuerySqlError(sql, sourcePath, error);
    }
  }

  async extractVectorQuery(query: string, sourcePath: string, progress?: QueryConversionProgress, scope?: ParameterScope): Promise<VaultQueryPlaceResult> {
    const path = resolveCurrentSourcePath(sourcePath);
    const sql = query.trim().replace(/;$/, '');

    if (/\blatitude\b/i.test(sql) && /\blongitude\b/i.test(sql)) {
      const api = await this.ensureQueryReady();
      const sample = await this.runQuery(api, `SELECT * FROM (\n${sql}\n) AS q LIMIT 1`, path, scope);

      if (progress?.signal?.aborted || progress?.isCanceled?.()) throw new QueryPreparationCanceled();
      const first = sample[0];

      if (isRecord(first) && typeof first.latitude === 'number' && typeof first.longitude === 'number'
        && !fullMarkerColumns(Object.keys(first)).length
        && !Object.keys(first).some(k => normalizePropertyName(k) === 'path')) {
        const [summary] = await this.runQuery(api, `SELECT count(*) AS n,
          count(*) FILTER (WHERE typeof(q.latitude) IN ('integer', 'real') AND typeof(q.longitude) IN ('integer', 'real')
            AND q.latitude BETWEEN -${MERCATOR_LIMIT} AND ${MERCATOR_LIMIT} AND q.longitude BETWEEN -180 AND 180) AS eligible,
          min(q.longitude) AS west, min(q.latitude) AS south,
          max(q.longitude) AS east, max(q.latitude) AS north FROM (\n${sql}\n) AS q`, path, scope);

        if (progress?.signal?.aborted || progress?.isCanceled?.()) throw new QueryPreparationCanceled();
        if (!isRecord(summary)) throw new Error('Query bounds missing.');
        if (summary.eligible !== summary.n) return this.extractFromQuery(query, path, { ...progress, vector: 'tiles' }, scope);
        progress?.onSnapshotRead?.();
        const vectorTiles = new QueryVectorTiles(async (bounds, signal, keys) => {
          const slice = new WorkSlice();
          const points = new Map<string, QueryPoint>();
          let plan: QueryRowPlan | undefined;

          let statement = tileSql(sql, bounds);
          let processed = 0;

          if (keys && !keys.has('Unknown')) {
            const names = Object.keys(first).map(key => key.toLowerCase());
            const columns = ['title', 'name'].filter(key => names.includes(key)).map(key => 'q.' + key);

            if (!columns.length) return [];
            const column = columns.length === 1 ? columns[0] : 'coalesce(' + columns.join(', ') + ')';
            const values = Array.from(keys, key => "'" + key.replace(/'/g, "''") + "'");

            statement += ` AND CAST(${column} AS TEXT) IN (${values.join(', ')})`;
          }
          for await (const batch of api.iterateQueryBatches(statement, path, { signal, snapshot: true, scope })) {
            signal.throwIfAborted();
            for (const raw of batch) {
              plan ??= new QueryRowPlan(Object.keys(raw));
              const row = plan.normalize(raw);
              const point = queryPoint(row, queryName(row.title ?? row.name), queryPlaceId(row), undefined, progress?.markerIconRules, plan.placePlan);

              if (point) points.set(point.fields.placeId, point);
              if (++processed % 256 === 0) {
                const pause = slice.pauseIfNeeded();

                if (pause) await pause;
                signal.throwIfAborted();
              }
            }
          }

          return [...points.values()];
        }, Number(summary.n), [Number(summary.west), Number(summary.south), Number(summary.east), Number(summary.north)]);

        return { places: [], errors: [], vectorTiles };
      }
    }

    return this.extractFromQuery(query, path, { ...progress, vector: 'tiles' }, scope);
  }

  async extractFromQuery(query: string, sourcePath?: string, progress?: QueryConversionProgress, scope?: ParameterScope): Promise<VaultQueryPlaceResult> {
    if (progress?.signal?.aborted || progress?.isCanceled?.()) throw new QueryPreparationCanceled();
    sourcePath = sourcePath ? resolveCurrentSourcePath(sourcePath) : undefined;
    this.trimQueryCache();
    const now = Date.now();

    const parameters = parametersForSql(query, scope?.values());
    const key = this.getCacheKey(query, sourcePath, parameters, progress?.vector, progress?.markerIconRules);
    const template = progress?.viewportQuery ?? (parameters ? query : undefined);
    const reuseKey = progress?.vector ? undefined : template && this.getCacheKey(template, sourcePath);
    const consumer: QueryConsumer = { progress };
    let entry = this.placeQueries.get(key);

    if (!entry || entry.stale || entry.consumers.controller.signal.aborted) {
      let previous = entry;
      if (!previous && reuseKey) {
        for (const candidate of this.placeQueries.values()) {
          if (candidate.reuseKey === reuseKey && candidate.reusable?.size && !candidate.stale
            && (!previous || candidate.timestamp >= previous.timestamp)) previous = candidate;
        }
      }
      const reuse = !previous?.reusable && progress?.previousProviderRows
        ? ConvertedRowReuse.fromActiveRows(progress.previousProviderRows)
        : new ConvertedRowReuse(previous?.reusable, previous?.providerOnly);
      const consumers = new SharedConsumers<QueryConsumer>();
      const active = (): Set<QueryConsumer> => {
        if (this.queriesDisposed) consumers.clear();

        for (const item of consumers) {
          if (item.progress?.isCanceled?.()) {
            item.error = new QueryPreparationCanceled();
            consumers.delete(item);
          }
        }

        return consumers;
      };
      const publish = async (batch: VaultQueryPlaceResult, stream?: object): Promise<void> => {
        await Promise.all(Array.from(active(), async item => {
          try {
            await item.progress?.onBatch?.({ places: [...batch.places], errors: [...batch.errors] }, stream);
          } catch (error) {
            item.error = toError(error);
            consumers.delete(item);
          }
        }));
      };
      const result = Promise.resolve().then(() => this.extractQueryBatches(query, reuse, sourcePath, {
        signal: consumers.controller.signal,
        markerIconRules: progress?.markerIconRules,
        vector: progress?.vector,
        onSnapshotRead: () => {
          if (current.providerOnly && !current.invalidatedPaths) {
            current.stale = false;
            current.providerOnly = false;
          }
          for (const item of active()) item.progress?.onSnapshotRead?.();
        },
        onIndexWait: waiting => {
          if (Boolean(current.waitingForIndex) === waiting) return;
          current.waitingForIndex = waiting;
          for (const item of active()) item.progress?.onIndexWait?.(waiting);
        },
        isCanceled: () => active().size === 0,
        isPriorityPlace: place => {
          for (const item of active()) if (item.progress?.isPriorityPlace?.(place)) return true;
          return false;
        },
        get onBatch() {
          for (const item of active()) if (item.progress?.onBatch) return publish;
          return undefined;
        },
      }, scope));

      entry = { result, consumers, timestamp: now, reuseKey };
      this.placeQueries.set(key, entry);
      this.rememberQueryScope(key, query);
      const current = entry;

      void result.then(value => {
        if (this.placeQueries.get(key) !== current) return;
        current.timestamp = Date.now();
        if (current.invalidatedPaths) {
          for (const path of current.invalidatedPaths) reuse.next.delete(path);
          current.invalidatedPaths = undefined;
        }
        current.reusable = reuse.next;
        current.bytes = reuse.resultBytes(value) + (key.length + (reuseKey?.length ?? 0)) * 2 + reuse.next.size * 96;
        if ((!value.places.length && !value.vectorTiles) || (current.stale && !reuse.next.size)) this.placeQueries.delete(key);
        this.trimQueryCache();
      }, () => { if (this.placeQueries.get(key) === current) this.placeQueries.delete(key); this.trimQueryCache(); });
    }

    const release = entry.consumers.join(consumer, progress?.signal);

    try {
      if (entry.waitingForIndex) progress?.onIndexWait?.(true);
      const result = await entry.result;

      if (consumer.error) throw consumer.error;
      if (progress?.signal?.aborted || progress?.isCanceled?.()) throw new QueryPreparationCanceled();

      return { ...result, places: [...result.places], errors: [...result.errors] };
    } catch (error) {
      throw consumer.error ?? toError(error);
    } finally {
      release();
    }
  }

  private async extractQueryBatches(query: string, reuse: ConvertedRowReuse, sourcePath?: string, progress?: QueryConversionProgress, scope?: ParameterScope, schemaRetried = false): Promise<VaultQueryPlaceResult> {
    try {
      const readinessStarted = Date.now();
      const readiness = this.ensureQueryReady();

      if (this.pendingReadiness()) progress?.onIndexWait?.(true);
      const api = await readiness;

      await this.waitForIndex(api, () => progress?.onIndexWait?.(true));
      progress?.onIndexWait?.(false);
      if (progress?.signal?.aborted || progress?.isCanceled?.()) throw new QueryPreparationCanceled();
      const readinessMs = Date.now() - readinessStarted;
      const controller = new AbortController();
      const snapshotTimings = {};
      const signal = progress?.signal ? AbortSignal.any([controller.signal, progress.signal]) : controller.signal;
      const iteration = { signal, snapshot: true, snapshotTimings, onSnapshotRead: progress?.onSnapshotRead, ...(scope && { scope }) };
      const iterator = api.iterateQueryBatches(query, sourcePath, iteration);
      let iteratorWaitMs = 0;
      let resultRows = 0;
      const resultBatches = (async function* () {
        try {
          while (true) {
            if (progress?.signal?.aborted || progress?.isCanceled?.()) throw new QueryPreparationCanceled();
            const started = performance.now();
            const batch = await iterator.next();

            iteratorWaitMs += performance.now() - started;
            if (batch.done) return;
            resultRows += batch.value.length;
            yield batch.value;
          }
        } finally {
          controller.abort();
          await iterator.return?.();
        }
      })();
      const metrics = new OverlayLoadMetrics();
      const convertStarted = performance.now();
      let batches = 0;
      let publishMs = 0;
      let firstBatchMs: number | undefined;
      let converted: VaultQueryPlaceResult | undefined;
      let conversionCanceled = false;
      let cancellationReason: string | undefined;
      let queryInvalidated = false;
      let conversionComplete = false;

      try {
        const publish = progress?.onBatch;
        const stream = {};
        converted = await this.convertResultsToPlaces(resultBatches, metrics, {
          markerIconRules: progress?.markerIconRules,
          vector: progress?.vector,
          isCanceled: progress?.isCanceled,
          isPriorityPlace: progress?.isPriorityPlace,
          onBatch: publish ? async batch => {
            const started = performance.now();

            await publish(batch, stream);
            publishMs += performance.now() - started;
            firstBatchMs ??= performance.now() - convertStarted;
            batches++;
          } : undefined,
        }, reuse);
        conversionComplete = true;
        return converted;
      } catch (error) {
        conversionCanceled = error instanceof QueryPreparationCanceled || progress?.isCanceled?.() === true;
        queryInvalidated = error instanceof Error && error.name === 'QueryIterationInvalidatedError';
        cancellationReason = conversionCanceled ? 'consumer-canceled' : queryInvalidated ? 'index-changed' : undefined;

        throw error;
      } finally {
        const convertMs = performance.now() - convertStarted;
        const mirrorStatus = this.getApi()?.getQueryMirrorStatus?.();

        rootLogger.scope('Performance').debug('[Places Performance] vault-query timings', {
          sourcePath, readinessMs, iteratorWaitMs, snapshotTimings, convertMs,
          activeMs: convertMs - iteratorWaitMs - metrics.yieldMs, yieldMs: metrics.yieldMs, maxRowMs: metrics.maxRowMs,
          batches, publishMs, firstBatchMs,
          rows: resultRows, reusedRows: reuse.reused, places: converted?.places.length ?? 0,
          conversionFailed: !conversionComplete && !conversionCanceled && !queryInvalidated, conversionCanceled, queryInvalidated,
          ...(cancellationReason ? { cancellationReason } : {}),
          counts: metrics.counts, phaseMs: metrics.phaseMs, phaseFailures: metrics.phaseFailures,
          sqlOffThread: mirrorStatus?.active, conversionThread: 'main', overlayCache: overlayDecodeCacheStats(),
          ...(mirrorStatus?.reason ? { mirrorReason: mirrorStatus.reason } : {}),
        });
      }
    } catch (error) {
      if (progress?.signal?.aborted || progress?.isCanceled?.()) throw new QueryPreparationCanceled();
      if (error instanceof Error && error.name === 'QueryIterationInvalidatedError') throw new VaultQueryPreparingError('The index changed while loading places. Waiting to reload.');

      if (Utilities.isVaultQueryUnavailableError(error) || error instanceof VaultQueryValidationError || error instanceof VaultQueryPreparingError || error instanceof QueryPreparationCanceled) {
        throw error;
      }

      const api = this.getApi();

      if (!schemaRetried && api && await this.recoverQuerySchema(api, error)) {
        reuse.reset();

        return this.extractQueryBatches(query, reuse, sourcePath, progress, scope, true);
      }

      throw vaultQuerySqlError(query, sourcePath, error);
    }
  }

  private validateColumns(results: Record<string, unknown>[]): void {
    if (results.length === 0) return;

    const columns = Object.keys(results[0]);
    const missing: string[] = [];

    if (!columns.some(key => ['location', 'overlaysource', 'overlaycache'].includes(normalizePropertyName(key)))) missing.push('Location or Overlay Source');

    if (missing.length > 0) {
      throw new VaultQueryValidationError(
        `Missing required column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}`,
        [
          {
            type: 'text',
            title: 'Required columns',
            items: [
              'Location - latitude, longitude; or Overlay Source / Overlay Cache containing drawable geometry.'
            ]
          },
          {
            type: 'text',
            title: 'Optional columns',
            items: [
              'title - marker label (defaults to filename)',
              'icon - marker icon (uses the default marker icon when omitted)',
              'path - identifies the source and links to it; file contents must be returned in Overlay Source',
              '"Overlay Source" - original overlay text or bytes (including GPX, FIT and GeoJSON); compressed text is also supported',
              '"Overlay Cache" - precomputed GeoJSON for faster rendering',
              'Setting columns - quote paths such as "track.colorBy", "track.defaultVisibility", "popup.content.options.templateFile", or labelTemplate; query rows override note properties, then the block',
              'Other data columns - available to templates and style conditions; scalar values can become CSS data attributes'
            ]
          },
          {
            type: 'sql',
            title: 'Use the built-in view (includes all properties)',
            code: 'SELECT * FROM places_files'
          }
        ]
      );
    }
  }

  private async convertResultsToPlaces(results: AsyncIterable<QueryResult[]>, metrics: OverlayLoadMetrics, progress: QueryConversionProgress | undefined, reuse: ConvertedRowReuse): Promise<VaultQueryPlaceResult> {
    const places: MapPlace[] = [];
    const errors: VaultQueryPlaceResult['errors'] = [];
    const vectorTiles = progress?.vector === 'tiles' ? new QueryVectorTiles() : undefined;

    const WORK_BUDGET_MS = 8;
    let budgetStarted: number | undefined;
    let processed = 0;
    let submitted = 0;
    let preview: MapPlace[] | undefined;
    let submittedAt: number | undefined;
    let submittedChars = 0;
    let conversionSinceSubmission = 0;
    let publicationDelayMs = 50;
    let conversionBudgetMs = 100;
    let decodedBudgetChars = 2 * 1024 * 1024;
    let hasGpx = false;
    let hasTrack = false;
    let submittedTrack = false;
    let hasPriorityTrack = false;
    let submittedPriorityTrack = false;
    let plan: QueryRowPlan | undefined;

    for await (const batch of results) {
      if (!batch.length) continue;
      budgetStarted ??= performance.now();
      submittedAt ??= budgetStarted;

      for (const rawRow of batch) {
        if (progress?.signal?.aborted || progress?.isCanceled?.()) throw new QueryPreparationCanceled();
        const elapsedSinceSubmission = performance.now() - submittedAt;
        const firstPriorityTrack = hasPriorityTrack && !submittedPriorityTrack;

        const allowPreview = !hasGpx || (places.length > 1 &&
          (!submittedTrack || firstPriorityTrack || elapsedSinceSubmission >= GPX_PREVIEW_INTERVAL_MS));
        const previewPoints = vectorTiles && !preview && !submitted && vectorTiles.pointCount >= FIRST_QUERY_PREVIEW_ROWS
          && elapsedSinceSubmission >= publicationDelayMs;
        if (allowPreview && progress?.onBatch && (previewPoints || places.length > submitted)
          && ((submitted === 0 && (places.length >= FIRST_QUERY_PREVIEW_ROWS || hasGpx))
            || elapsedSinceSubmission >= publicationDelayMs || conversionSinceSubmission >= conversionBudgetMs
            || (hasTrack && !submittedTrack && elapsedSinceSubmission >= 50)
            || (firstPriorityTrack && elapsedSinceSubmission >= 50)
            || metrics.counts.decodedChars + metrics.counts.binaryBytes - submittedChars >= decodedBudgetChars)) {
          const submittedStarted = performance.now();

          if (previewPoints) preview = vectorTiles.preview(FIRST_QUERY_PREVIEW_ROWS);
          await progress.onBatch({ places: preview ? [...preview, ...places] : places, errors });
          const publicationMs = performance.now() - submittedStarted;

          publicationDelayMs = Math.min(1000, Math.max(publicationDelayMs * (firstPriorityTrack ? 4 : 2), publicationMs * 2));
          conversionBudgetMs = firstPriorityTrack ? 200 : 100;

          if (metrics.counts.decodedChars + metrics.counts.binaryBytes > submittedChars) {
            conversionBudgetMs = Math.min(400, Math.max(conversionBudgetMs, publicationMs));
          }

          decodedBudgetChars = 2 * 1024 * 1024 * conversionBudgetMs / 100;
          await sleep(0);
          budgetStarted = performance.now();
          metrics.yieldMs += budgetStarted - submittedStarted;
          submittedAt = budgetStarted;
          conversionSinceSubmission = 0;
          submittedChars = metrics.counts.decodedChars + metrics.counts.binaryBytes;
          submitted = places.length;
          submittedTrack = hasTrack;
          submittedPriorityTrack = hasPriorityTrack;
          if (progress.isCanceled?.()) throw new QueryPreparationCanceled();
        }

        if (processed > 0 && performance.now() - budgetStarted >= WORK_BUDGET_MS) {
          const yieldedAt = performance.now();

          await sleep(0);
          budgetStarted = performance.now();
          metrics.yieldMs += budgetStarted - yieldedAt;
          metrics.counts.yields++;
          if (progress?.signal?.aborted || progress?.isCanceled?.()) throw new QueryPreparationCanceled();
        }

        const rowStarted = performance.now();

        metrics.counts.processedRows++;
        const keys = Object.keys(rawRow);

        if (!plan?.matches(keys)) plan = new QueryRowPlan(keys, !!progress?.vector);
        const current = plan;
        const row = metrics.measure('normalize', () => current.normalize(rawRow));

        if (processed++ === 0 && !(vectorTiles && 'latitude' in row && 'longitude' in row)) this.validateColumns([row]);
        const path = typeof row.path === 'string' && row.path.trim() ? row.path : undefined;
        const placeId = path && !progress?.vector ? undefined : queryPlaceId(row);
        const identity = providerKey(placeId) ?? path;
        const previous = reuse.take(identity, row);

        if (previous) {
          places.push(previous);
          reuse.record(identity, previous);
          const rowMs = performance.now() - rowStarted;

          conversionSinceSubmission += rowMs;
          metrics.maxRowMs = Math.max(metrics.maxRowMs, rowMs);
          continue;
        }

        try {
          const name = queryName(row.title ?? row.name, path);
          const noteProperties = path ? this.app.metadataCache?.getCache(path)?.frontmatter : undefined;

          if (vectorTiles && !current.requiresFullMarker(row, noteProperties)) {
            const point = queryPoint(row, name, placeId, noteProperties, progress?.markerIconRules, current.placePlan);

            if (point) {
              point.precedingMarkers = places.length;
              vectorTiles.add(point);
              continue;
            }
          }
          const xml = path && /\.gpx$/i.test(path) ? readNormalizedProperty(row, 'overlay source') : undefined;
          const standaloneGpx = path && typeof xml === 'string' && !readNormalizedProperty(row, 'overlay cache');
          const gpxCache = standaloneGpx ? await lookupStandaloneGpx(path, xml) : undefined;
          if (standaloneGpx && progress?.isCanceled?.()) throw new QueryPreparationCanceled();
          const place = metrics.measure('place', () => createQueryMarker(row, {
            queryPlan: current.placePlan, gpxCache, noteProperties, name, filePath: path, id: placeId, metrics,
          }));

          if (!place) {
            metrics.counts.skippedRows++;
            errors.push({ path: path ?? name, error: 'No valid Location or overlay contents. Include overlay_source to draw a file.' });
            continue;
          }

          places.push(place);
          reuse.record(identity, place);
          hasGpx ||= Boolean(standaloneGpx && place.overlay?.geojson);
          hasTrack ||= Boolean(place.overlay?.geojson);
          if (place.overlay?.geojson && !hasPriorityTrack) hasPriorityTrack = progress?.isPriorityPlace?.(place) === true;
        } catch (error) {
          if (error instanceof QueryPreparationCanceled) throw error;
          metrics.counts.rowFailures++;
          errors.push({
            path: scalarToString(row.path ?? row.title) || `Query row ${processed}`,
            error: getErrorMessage(error),
          });
        } finally {
          const rowMs = performance.now() - rowStarted;

          conversionSinceSubmission += rowMs;
          metrics.maxRowMs = Math.max(metrics.maxRowMs, rowMs);
        }
      }
    }

    if (progress?.signal?.aborted || progress?.isCanceled?.()) throw new QueryPreparationCanceled();

    return vectorTiles ? { places, errors, vectorTiles } : { places, errors };
  }

  private notifyFileIndexed(paths: readonly string[], tables: readonly string[] | undefined): void {
    this.invalidateTables(tables, 'indexed');

    for (const entry of this.placeQueries.values()) {
      if (entry.bytes === undefined && entry.stale) {
        const changed = entry.invalidatedPaths ??= new Set<string>();

        for (const path of paths) changed.add(path);
      } else if (entry.reusable) {
        for (const path of paths) entry.reusable.delete(path);
      }
    }

    this.refresh?.onFilesIndexed(paths, tables);
  }

  async resolveQueryRelations(query: string): Promise<{ relations: string[]; complete: boolean } | null> {
    const existing = this.relationLookups.get(query);

    if (existing) return existing;
    const lookup = this.lookupRelations(query);

    this.relationLookups.set(query, lookup);
    try {
      return await lookup;
    } finally {
      this.relationLookups.delete(query);
    }
  }

  private async lookupRelations(query: string): Promise<{ relations: string[]; complete: boolean } | null> {
    try {
      if (!this.getApi()) await this.ensureReady();
      const api = this.getApi();

      if (!api) return null;

      return await api.getQueryRelations(query);
    } catch (error) {
      logger.debug('Could not resolve query relations', { error });

      return null;
    }
  }

  override cleanup(): void {
    this.queriesDisposed = true;
    this.unsubscribeFromRefreshEvents();
    this.refresh = undefined;
    for (const entry of this.placeQueries.values()) entry.consumers.controller.abort();
    this.invalidateCache();

    super.cleanup();
  }
}
