import { VaultQueryPreparingError } from "./VaultQueryServiceBase";
import { logger } from "places-shared/utils";
import { migrateSourcePathState } from "./SharedSelectionStore";
import { resolveCurrentSourcePath } from "./SourcePathRenames";
import { queryReadsTables, relationKeys } from "./QueryTableScope";

export const SINGLE_EDIT_DELAY_MS = 40;

export function mapIsHidden(container: HTMLElement): boolean {
  return container.checkVisibility?.() === false;
}

export interface MapRefreshOptions {
  manual?: boolean;
  parameters?: boolean;
}

// Re-renders the block. Receives the current source path (kept up to date across renames).
export type MapRefreshHandler = (sourcePath: string, options?: MapRefreshOptions) => Promise<void>;

export type MapDataChange = 'all' | 'dataview' | { tables: readonly string[] };

export type QueryRelationResolver = (query: string) => Promise<{ relations: string[]; complete: boolean } | null>;

export interface MapRefreshRegistration {
  sourcePath: string;
  refresh: MapRefreshHandler;
  optionQueries?: readonly string[];
  refreshOptions?: (queries: ReadonlySet<string>) => Promise<void> | undefined;
  usesVaultQuery: boolean;
  query?: string;
  calendarMonth?: () => number | undefined;
  usesDataview: boolean;
  usesSelfReferencingPlaceholders?: boolean;
  dependencyPaths?: Iterable<string>;
}

interface TrackedOptionQuery {
  query: string;
  resolvedTables?: ReadonlySet<string>;
  dirty: boolean;
}

interface TrackedMap {
  providerRetry?: number;
  recentIndexing: number[];
  indexChurnDebounceMs: number;
  lastRefreshCostMs: number;
  container: HTMLElement;
  sourcePath: string;
  refresh: MapRefreshHandler;
  usesVaultQuery: boolean;
  query?: string;
  resolvedTables?: ReadonlySet<string>;
  optionQueries: TrackedOptionQuery[];
  refreshOptions?: MapRefreshRegistration['refreshOptions'];
  calendarMonth?: () => number | undefined;
  usesDataview: boolean;
  usesSelfReferencingPlaceholders: boolean;
  dependencyPaths: Set<string>;
  needsRefreshOnReconnect: boolean;
  deferredOptions?: MapRefreshOptions;
}

export interface RefreshableBlockEntry {
  onRefresh: () => Promise<void>;
  autoRefresh?: boolean;
  shouldAutoRefresh?: (changedPath?: string) => boolean;
  sourcePath?: string;
  query?: string | null;
}

export interface BlockFileChange {
  path: string;
  tables?: readonly string[];
}

export interface RefreshAllBlocksOptions {
  force?: boolean;
  fileChanges?: BlockFileChange[];
}

export type RefreshableBlockRegistration = symbol;

interface MapRefreshWork {
  pending: MapRefreshOptions | null;
  promise: Promise<boolean>;
  cancelRetry?: () => void;
}

export class MapRefreshService {
  private static instance: MapRefreshService | null = null;
  private queryRelationResolver?: QueryRelationResolver;
  private trackedMaps: Map<HTMLElement, TrackedMap> = new Map();
  private reconnectObservers = new Map<HTMLElement, IntersectionObserver | ResizeObserver>();
  private trackedBlocks: Map<HTMLElement, RefreshableBlockEntry & { registration: RefreshableBlockRegistration; resolvedTables?: ReadonlySet<string> }> = new Map();
  private blockRefreshWork = new Map<HTMLElement, { pending: boolean; promise: Promise<void> }>();
  private containerRefreshWork = new Map<HTMLElement, MapRefreshWork>();
  private refreshDebounceTimer: number | null = null;
  private refreshWorkInFlight = false;
  private readonly pendingRefreshContainers = new Map<HTMLElement, { since: number; due: number; indexedTables?: Set<string> }>();
  private unmatchedIndexEvents = 0;
  private unmatchedIndexFiles = 0;
  private unmatchedLogTimer: number | null = null;
  private dataChangeListeners: Set<(change: MapDataChange) => void> = new Set();
  private static readonly DATA_REFRESH_DEBOUNCE_MS = 200;
  private static readonly INDEX_REFRESH_DEBOUNCE_MS = 750;
  private static readonly INDEX_CHURN_MAX_DEBOUNCE_MS = 60000;
  private static readonly CHURN_FAST_RETRY_MAX_MS = 1500;
  private static readonly CHURN_BACKOFF_COST_FACTOR = 2;
  private static readonly BULK_INDEX_FILE_COUNT = 128;
  private static readonly BULK_INDEX_WINDOW_MS = 30000;
  private static readonly BULK_INDEX_REFRESH_DEBOUNCE_MS = 5000;
  private static readonly BULK_INDEX_REFRESH_COST_FACTOR = 9;
  private static readonly BULK_INDEX_MAX_DEBOUNCE_MS = 30000;
  private static readonly REFRESH_MAX_WAIT_MS = 15000;
  private static readonly SOURCE_MODIFIED_REFRESH_DEBOUNCE_MS = 600;
  private static readonly RECONNECT_REFRESH_DEBOUNCE_MS = 150;

  private constructor() {}

  static getInstance(): MapRefreshService {
    if (MapRefreshService.instance === null) {
      MapRefreshService.instance = new MapRefreshService();
    }

    return MapRefreshService.instance;
  }

  setQueryRelationResolver(resolver: QueryRelationResolver | undefined): void {
    this.queryRelationResolver = resolver;
    if (resolver) this.resolveTrackedQueries();
  }

  resolvedTablesFor(query: string): ReadonlySet<string> | undefined {
    for (const tracked of this.trackedMaps.values()) {
      if (tracked.query === query && tracked.resolvedTables) return tracked.resolvedTables;
      const option = tracked.optionQueries.find(candidate => candidate.query === query && candidate.resolvedTables);

      if (option) return option.resolvedTables;
    }

    return undefined;
  }

  trackPreparationQueries(queries: string[]): (tables: readonly string[]) => boolean {
    const resolver = this.queryRelationResolver;
    const tracked = [...new Set(queries)].map(query => ({ query, resolvedTables: this.resolvedTablesFor(query) }));

    for (const entry of tracked) this.resolveTrackedQuery(entry);

    return tables => tracked.some(entry => resolver !== this.queryRelationResolver
      || queryReadsTables(tables, entry.resolvedTables ?? this.resolvedTablesFor(entry.query)));
  }

  private resolveTrackedQueries(): void {
    for (const tracked of this.trackedMaps.values()) this.resolveMapQueries(tracked);
    for (const tracked of this.trackedBlocks.values()) this.resolveTrackedQuery(tracked);
  }

  private resolveMapQueries(tracked: TrackedMap): void {
    this.resolveTrackedQuery(tracked);
    for (const option of tracked.optionQueries) this.resolveTrackedQuery(option);
  }

  private resolveTrackedQuery(tracked: { query?: string | null; resolvedTables?: ReadonlySet<string> }): void {
    const resolver = this.queryRelationResolver;
    const query = tracked.query;

    if (!resolver || !query || tracked.resolvedTables) return;

    void resolver(query)
      .then(resolved => {
        if (resolver !== this.queryRelationResolver || !resolved?.complete || tracked.query !== query) return;
        tracked.resolvedTables = relationKeys(resolved.relations);
      })
      .catch((error: unknown) => logger.debug('map query relations unresolved; refreshing on every index change', { error }));
  }

  private clearProviderRetry(tracked?: TrackedMap): void {
    if (tracked?.providerRetry === undefined) return;
    window.clearTimeout(tracked.providerRetry);
    tracked.providerRetry = undefined;
  }

  registerMap(container: HTMLElement, registration: MapRefreshRegistration): void {
    this.stopReconnectWatch(container);
    this.clearProviderRetry(this.trackedMaps.get(container));
    this.containerRefreshWork.get(container)?.cancelRetry?.();
    this.trackedMaps.set(container, {
      container,
      sourcePath: resolveCurrentSourcePath(registration.sourcePath),
      refresh: registration.refresh,
      usesVaultQuery: registration.usesVaultQuery,
      query: registration.query,
      optionQueries: (registration.optionQueries ?? []).map(query => ({ query, dirty: false })),
      refreshOptions: registration.refreshOptions,
      calendarMonth: registration.calendarMonth,
      usesDataview: registration.usesDataview,
      usesSelfReferencingPlaceholders: registration.usesSelfReferencingPlaceholders ?? false,
      dependencyPaths: new Set(registration.dependencyPaths ?? []),
      recentIndexing: [],
      indexChurnDebounceMs: 0,
      lastRefreshCostMs: 0,
      needsRefreshOnReconnect: false
    });

    this.resolveMapQueries(this.trackedMaps.get(container)!);
  }

  updateMapDependencies(container: HTMLElement, dependencyPaths: Iterable<string>): void {
    const tracked = this.trackedMaps.get(container);

    if (!tracked) {
      return;
    }

    tracked.dependencyPaths = new Set(dependencyPaths);
  }

  queueContainerRefresh(container: HTMLElement, refreshOptions = false): void {
    const tracked = this.trackedMaps.get(container);

    if (!tracked) return;
    if (refreshOptions) for (const option of tracked.optionQueries) option.dirty = true;

    if (!this.canRefresh(container)) {
      this.deferUntilReconnect(tracked);

      return;
    }

    this.enqueue(container);
    this.schedulePendingWork();
  }

  unregisterMap(container: HTMLElement): void {
    this.stopReconnectWatch(container);
    this.clearProviderRetry(this.trackedMaps.get(container));
    this.containerRefreshWork.get(container)?.cancelRetry?.();
    this.containerRefreshWork.delete(container);
    this.trackedMaps.delete(container);
    this.pendingRefreshContainers.delete(container);
  }

  registerBlock(container: HTMLElement, entry: RefreshableBlockEntry): RefreshableBlockRegistration {
    const registration = Symbol('refreshable-block');

    this.trackedBlocks.set(container, {
      ...entry,
      sourcePath: entry.sourcePath ? resolveCurrentSourcePath(entry.sourcePath) : undefined,
      registration
    });
    this.resolveTrackedQuery(this.trackedBlocks.get(container)!);

    return registration;
  }

  unregisterBlock(container: HTMLElement, registration?: RefreshableBlockRegistration): void {
    for (const registeredContainer of this.trackedBlocks.keys()) {
      if (registeredContainer === container || container.contains(registeredContainer)) {
        if (registration !== undefined && this.trackedBlocks.get(registeredContainer)?.registration !== registration) {
          continue;
        }

        this.trackedBlocks.delete(registeredContainer);
      }
    }
  }

  async refreshAllBlocks(options: RefreshAllBlocksOptions = {}): Promise<void> {
    const promises: Promise<void>[] = [];
    const changes = options.fileChanges ?? [];

    for (const [container, entry] of Array.from(this.trackedBlocks.entries())) {
      if (!container.isConnected) {
        this.trackedBlocks.delete(container);
        continue;
      }

      if (!options.force && !entry.autoRefresh) {
        continue;
      }

      if (!options.force) {
        const shouldRefresh = changes.length === 0
          ? entry.shouldAutoRefresh?.() ?? true
          : changes.some(({ path, tables }) => {
            if (entry.shouldAutoRefresh && !entry.shouldAutoRefresh(path)) return false;
            if (!tables || entry.query === undefined) return true;
            if (entry.sourcePath && path === resolveCurrentSourcePath(entry.sourcePath)) return true;

            return entry.query !== null && queryReadsTables(tables, entry.resolvedTables);
          });

        if (!shouldRefresh) {
          continue;
        }
      }

      promises.push(this.runBlockRefresh(container));
    }

    const results = await Promise.allSettled(promises);

    for (const result of results) {
      if (result.status === 'rejected') {
        logger.error('Block refresh failed', result.reason);
      }
    }
  }

  async refreshBlockForElement(element: HTMLElement): Promise<boolean> {
    let matchingContainer: HTMLElement | null = null;
    let matchingEntry: RefreshableBlockEntry | null = null;

    for (const [container, entry] of this.trackedBlocks.entries()) {
      if (!container.isConnected) {
        this.trackedBlocks.delete(container);
        continue;
      }

      if (container === element || container.contains(element)) {
        if (!matchingContainer || matchingContainer.contains(container)) {
          matchingContainer = container;
          matchingEntry = entry;
        }
      }
    }

    if (!matchingEntry) {
      return false;
    }

    try {
      await this.runBlockRefresh(matchingContainer!);

      return true;
    }
    catch (error) {
      logger.error('Block refresh failed', error);

      return false;
    }
  }

  private runBlockRefresh(container: HTMLElement): Promise<void> {
    const active = this.blockRefreshWork.get(container);

    if (active) {
      active.pending = true;

      return active.promise;
    }

    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<void>((done, failed) => { resolve = done; reject = failed; });
    const work = { pending: true, promise };

    this.blockRefreshWork.set(container, work);

    void (async () => {
      try {
        while (work.pending && container.isConnected && this.blockRefreshWork.get(container) === work) {
          work.pending = false;
          const entry = this.trackedBlocks.get(container);

          if (!entry) break;

          try {
            await entry.onRefresh();
          } catch (error) {
            if (!work.pending) throw error;
          }
        }

        resolve();
      } catch (error) {
        reject(error);
      } finally {
        if (this.blockRefreshWork.get(container) === work) this.blockRefreshWork.delete(container);
      }
    })();

    return promise;
  }

  onDataChanged(listener: (change: MapDataChange) => void): () => void {
    this.dataChangeListeners.add(listener);

    return () => this.dataChangeListeners.delete(listener);
  }

  private notifyDataChanged(change: MapDataChange = 'all'): void {
    for (const listener of this.dataChangeListeners) listener(change);
  }

  async refreshContainerNow(container: HTMLElement, options: MapRefreshOptions = { manual: true }): Promise<boolean> {
    if (!options.parameters || options.manual) this.notifyDataChanged();

    const tracked = this.trackedMaps.get(container);

    if (!tracked) return false;
    if (!this.canRefresh(container)) {
      this.deferUntilReconnect(tracked, options);

      return false;
    }

    return this.runContainerRefresh(container, options);
  }

  private runContainerRefresh(container: HTMLElement, options: MapRefreshOptions): Promise<boolean> {
    const active = this.containerRefreshWork.get(container);

    if (active) {
      active.pending = {
        manual: Boolean(active.pending?.manual) || Boolean(options.manual),
        parameters: (active.pending ? Boolean(active.pending.parameters) : true) && Boolean(options.parameters),
      };

      return active.promise;
    }

    const work: MapRefreshWork = { pending: null, promise: Promise.resolve(false) };

    work.promise = Promise.resolve().then(async () => {
      let next: MapRefreshOptions | null = options;
      let refreshed = false;
      let retries = 0;

      try {
        while (next && this.canRefresh(container) && this.containerRefreshWork.get(container) === work) {
          const current: MapRefreshOptions = next;

          work.pending = null;
          const tracked = this.trackedMaps.get(container);

          if (!tracked) break;
          this.clearProviderRetry(tracked);
          const attemptStarted = performance.now();

          try {
            const dirty = tracked.optionQueries.filter(option => current.manual || (!current.parameters && option.dirty));

            if (dirty.length && tracked.refreshOptions) {
              for (const option of dirty) option.dirty = false;
              await tracked.refreshOptions(new Set(dirty.map(option => option.query)));
              if (this.trackedMaps.get(container) !== tracked) break;
            }

            await tracked.refresh(tracked.sourcePath, current);
            refreshed = true;
            retries = 0;
            tracked.indexChurnDebounceMs = 0;
          } catch (error) {
            const attemptMs = performance.now() - attemptStarted;

            if (this.trackedMaps.get(container) !== tracked) break;
            if (error instanceof VaultQueryPreparingError && error.providerWait) {
              tracked.providerRetry = window.setTimeout(() => {
                tracked.providerRetry = undefined;
                this.queueContainerRefresh(container, true);
              }, error.providerWait.timeoutMs);
              refreshed = false;
              next = work.pending;
              continue;
            }

            if (error instanceof VaultQueryPreparingError && retries < 2 && attemptMs < MapRefreshService.CHURN_FAST_RETRY_MAX_MS) {
              await new Promise<void>(resolve => {
                const finish = (): void => { window.clearTimeout(timer); work.cancelRetry = undefined; resolve(); };
                const timer = window.setTimeout(finish, 500 * ++retries);

                work.cancelRetry = finish;
              });
              if (this.trackedMaps.get(container) !== tracked) break;
              const pending = work.pending as MapRefreshOptions | null;

              next = {
                manual: Boolean(current.manual || pending?.manual),
                parameters: Boolean(current.parameters && (!pending || pending.parameters)),
              };
              continue;
            }

            if (error instanceof VaultQueryPreparingError) {
              tracked.indexChurnDebounceMs = Math.min(MapRefreshService.INDEX_CHURN_MAX_DEBOUNCE_MS,
                Math.max(MapRefreshService.INDEX_REFRESH_DEBOUNCE_MS * 2, tracked.indexChurnDebounceMs * 2,
                  attemptMs * MapRefreshService.CHURN_BACKOFF_COST_FACTOR));
              logger.warn('map refresh outpaced by the index; waiting longer',
                { nextDebounceMs: tracked.indexChurnDebounceMs, attemptMs: Math.round(attemptMs), sourcePath: tracked.sourcePath });
            } else {
              logger.error(`Error refreshing map:`, error);
            }

            refreshed = false;
          }

          next = work.pending;
        }
      } finally {
        if (this.containerRefreshWork.get(container) === work) this.containerRefreshWork.delete(container);
      }

      return refreshed;
    });
    this.containerRefreshWork.set(container, work);

    return work.promise;
  }

  onSourceFileModified(modifiedPath: string): void {
    logger.debug('map refresh source file modified', { modifiedPath });
    this.queueRefreshes(tracked =>
      (tracked.sourcePath === modifiedPath && !tracked.usesVaultQuery)
      || (!modifiedPath.toLowerCase().endsWith('.md') && tracked.dependencyPaths.has(modifiedPath))
    , 'source-file-modified', MapRefreshService.SOURCE_MODIFIED_REFRESH_DEBOUNCE_MS, false);
  }

  private blockRefreshTimer: number | null = null;
  private pendingBlockRefreshChanges = new Map<string, BlockFileChange>();

  private scheduleDataBlockRefresh(paths: string | readonly string[], tables?: BlockFileChange['tables']): void {
    if (!paths.length || !this.trackedBlocks.size) return;
    for (const path of typeof paths === 'string' ? [paths] : paths) {
      const previous = this.pendingBlockRefreshChanges.get(path);

      if (!previous || !tables) this.pendingBlockRefreshChanges.set(path, { path, tables });
      else if (previous.tables) previous.tables = [...new Set([...previous.tables, ...tables])];
    }

    if (this.blockRefreshTimer !== null) {
      window.clearTimeout(this.blockRefreshTimer);
    }

    this.blockRefreshTimer = window.setTimeout(() => {
      const fileChanges = Array.from(this.pendingBlockRefreshChanges.values());

      this.pendingBlockRefreshChanges.clear();
      this.blockRefreshTimer = null;
      void this.refreshAllBlocks({ fileChanges });
    }, 200);
  }

  onSourceContextChanged(path: string): void {
    this.scheduleDataBlockRefresh(path);
    this.queueRefreshes(tracked => (tracked.sourcePath === path && tracked.usesSelfReferencingPlaceholders)
      || tracked.dependencyPaths.has(path),
      'source-context-changed', MapRefreshService.SOURCE_MODIFIED_REFRESH_DEBOUNCE_MS, false);
  }

  onFileIndexed(indexedPath: string, tables?: readonly string[]): void {
    this.onFilesIndexed([indexedPath], tables);
  }

  onFilesIndexed(indexedPaths: readonly string[], tables?: readonly string[]): void {
    if (!indexedPaths.length) return;
    this.scheduleDataBlockRefresh(indexedPaths, tables);

    this.queueRefreshes(tracked => {
      const queryMatch = tracked.usesVaultQuery && (!tables || queryReadsTables(tables, tracked.resolvedTables));
      if (queryMatch && tracked.usesSelfReferencingPlaceholders) return indexedPaths.length;
      if (!queryMatch && !tracked.dependencyPaths.size) {
        return !tracked.usesVaultQuery && indexedPaths.includes(tracked.sourcePath) ? 1 : 0;
      }
      let count = 0;

      for (const path of indexedPaths) {
        if ((queryMatch && tracked.sourcePath !== path)
          || (!tracked.usesVaultQuery && path === tracked.sourcePath)
          || tracked.dependencyPaths.has(path)) count++;
        if (count === MapRefreshService.BULK_INDEX_FILE_COUNT) break;
      }

      return count;
    }, 'file-indexed', undefined, tables ? { tables } : 'all', tables ?? [], indexedPaths.length);
  }

  onIndexSweepComplete(table: string): void {
    const now = Date.now();
    let changed = false;

    for (const pending of this.pendingRefreshContainers.values()) {
      if (!pending.indexedTables?.delete(table)) continue;
      pending.due = now;
      changed = true;
    }
    if (changed) this.schedulePendingWork();
  }

  onFileRemoved(removedPath: string): void {
    this.scheduleDataBlockRefresh(removedPath);
    logger.debug('map refresh file removed', { removedPath });
    this.queueRefreshes(
      tracked => tracked.usesVaultQuery || tracked.dependencyPaths.delete(removedPath),
      'file-removed',
      MapRefreshService.INDEX_REFRESH_DEBOUNCE_MS, 'all', [],
    );
  }

  onFileRenamed(oldPath: string, newPath: string): void {
    logger.debug('map refresh file renamed', { oldPath, newPath });
    migrateSourcePathState(oldPath, newPath);
    this.scheduleDataBlockRefresh(newPath);

    for (const entry of this.trackedBlocks.values()) {
      if (entry.sourcePath === oldPath) entry.sourcePath = newPath;
    }

    this.queueRefreshes(tracked => {
      if (tracked.sourcePath === oldPath) {
        tracked.sourcePath = newPath;

        return true;
      }

      if (tracked.dependencyPaths.delete(oldPath)) {
        tracked.dependencyPaths.add(newPath);

        return true;
      }

      return false;
    }, 'file-renamed', undefined, false);
  }

  onVaultIndexed(): void {
    logger.debug('map refresh vault indexed');
    for (const tracked of this.trackedMaps.values()) {
      tracked.indexChurnDebounceMs = 0;
      tracked.recentIndexing.length = 0;
    }
    this.resolveTrackedQueries();
    this.queueRefreshes(tracked => tracked.usesVaultQuery, 'vault-indexed', undefined, 'all', []);
  }

  onProviderTablesChanged(tables: readonly string[] = []): void {
    logger.debug('map refresh provider tables changed', { tables });
    this.queueRefreshes(tracked => tracked.usesVaultQuery && queryReadsTables(tables, tracked.resolvedTables),
      'provider-tables-changed', undefined, tables.length ? { tables } : 'all', tables);
  }

  onDataviewIndexChanged(): void {
    logger.debug('map refresh dataview index changed');
    this.queueRefreshes(tracked => tracked.usesDataview, 'dataview-index-changed', undefined, 'dataview');
  }

  onSettingsChanged(): void {
    this.queueRefreshes(() => true, 'settings-changed');
  }

  private queueRefreshes(shouldRefresh: (tracked: TrackedMap) => boolean | number, reason: string, delayMs?: number, change: MapDataChange | false = 'all', optionTables?: readonly string[], indexedCount = 0): void {
    let matched = 0;
    let queued = 0;
    const matchedMaps: Array<{
      sourcePath: string;
      usesVaultQuery: boolean;
      usesDataview: boolean;
      usesSelfReferencingPlaceholders: boolean;
      connected: boolean;
    }> = [];

    for (const [container, tracked] of this.trackedMaps) {
      let optionsChanged = false;

      if (optionTables) {
        for (const option of tracked.optionQueries) {
          if (queryReadsTables(optionTables, option.resolvedTables)) {
            option.dirty = true;
            optionsChanged = true;
          }
        }
      }

      const match = optionsChanged || shouldRefresh(tracked);

      if (!match) {
        continue;
      }

      matched++;
      const connected = this.canRefresh(container);

      matchedMaps.push({
        sourcePath: tracked.sourcePath,
        usesVaultQuery: tracked.usesVaultQuery,
        usesDataview: tracked.usesDataview,
        usesSelfReferencingPlaceholders: tracked.usesSelfReferencingPlaceholders,
        connected,
      });

      if (!connected) {
        this.deferUntilReconnect(tracked);
        logger.debug('map refresh deferred until reconnect', {
          reason,
          sourcePath: tracked.sourcePath,
          usesVaultQuery: tracked.usesVaultQuery,
          usesDataview: tracked.usesDataview,
          usesSelfReferencingPlaceholders: tracked.usesSelfReferencingPlaceholders,
        });
        continue;
      }

      const count = typeof match === 'number' ? match : indexedCount;

      this.enqueue(container, count ? this.indexRefreshDelay(tracked, count) : delayMs, indexedCount ? optionTables : undefined);
      queued++;
    }

    if (matched || change) this.notifyDataChanged(change || 'all');
    if (!matched && indexedCount) {
      this.unmatchedIndexEvents++;
      this.unmatchedIndexFiles += indexedCount;
      if (this.unmatchedLogTimer === null) {
        this.unmatchedLogTimer = window.setTimeout(() => {
          logger.debug('map refresh skipped unrelated index events', {
            events: this.unmatchedIndexEvents, files: this.unmatchedIndexFiles,
          });
          this.unmatchedIndexEvents = this.unmatchedIndexFiles = 0;
          this.unmatchedLogTimer = null;
        }, 10000);
      }

      return;
    }
    if (!queued) return;
    logger.debug('map refresh queued', {
      reason,
      matched,
      pendingRefreshCount: this.pendingRefreshContainers.size,
      matchedMaps,
    });

    this.schedulePendingWork();
  }

  private indexRefreshDelay(tracked: TrackedMap, indexedCount: number): number {
    const now = Date.now();
    const recent = tracked.recentIndexing;
    const limit = MapRefreshService.BULK_INDEX_FILE_COUNT;

    const isolated = indexedCount === 1 && (!recent.length || now - recent[recent.length - 1] >= MapRefreshService.INDEX_REFRESH_DEBOUNCE_MS);

    for (let i = 0; i < Math.min(indexedCount, limit); i++) recent.push(now);
    if (recent.length > limit) recent.splice(0, recent.length - limit);
    const bulk = recent.length === limit && recent[0] >= now - MapRefreshService.BULK_INDEX_WINDOW_MS
      ? Math.min(MapRefreshService.BULK_INDEX_MAX_DEBOUNCE_MS, Math.max(
        MapRefreshService.BULK_INDEX_REFRESH_DEBOUNCE_MS,
        tracked.lastRefreshCostMs * MapRefreshService.BULK_INDEX_REFRESH_COST_FACTOR))
      : 0;

    return Math.max(isolated ? SINGLE_EDIT_DELAY_MS : MapRefreshService.INDEX_REFRESH_DEBOUNCE_MS, tracked.indexChurnDebounceMs, bulk);
  }

  private enqueue(container: HTMLElement, delayMs = MapRefreshService.DATA_REFRESH_DEBOUNCE_MS, tables?: readonly string[]): void {
    const now = Date.now();
    const pending = this.pendingRefreshContainers.get(container) ?? { since: now, due: now };
    const maxWait = Math.max(MapRefreshService.REFRESH_MAX_WAIT_MS, delayMs);

    pending.due = Math.min(now + delayMs, pending.since + maxWait);
    if (tables?.length) {
      pending.indexedTables ??= new Set();
      for (const table of tables) pending.indexedTables.add(table);
    }
    this.pendingRefreshContainers.set(container, pending);
  }

  private schedulePendingWork(): void {
    if (this.refreshWorkInFlight || !this.pendingRefreshContainers.size) return;
    if (this.refreshDebounceTimer !== null) window.clearTimeout(this.refreshDebounceTimer);
    let earliest = Infinity;

    for (const { due } of this.pendingRefreshContainers.values()) earliest = Math.min(earliest, due);
    const delay = Math.max(0, Math.ceil(earliest - Date.now()));

    this.refreshDebounceTimer = window.setTimeout(() => { void this.executePendingWork(); }, delay);
  }

  private async executePendingWork(): Promise<void> {
    this.refreshDebounceTimer = null;

    const now = Date.now();
    const containersToRefresh: HTMLElement[] = [];

    for (const [container, { due }] of this.pendingRefreshContainers) {
      if (due > now) continue;
      containersToRefresh.push(container);
      this.pendingRefreshContainers.delete(container);
    }
    if (!containersToRefresh.length) {
      this.schedulePendingWork();

      return;
    }

    this.refreshWorkInFlight = true;
    logger.debug('map refresh executing pending work', {
      refreshCount: containersToRefresh.length,
    });
    try {
      for (const container of containersToRefresh) {
        const tracked = this.trackedMaps.get(container);

        if (!tracked) continue;

        if (!this.canRefresh(container)) {
          this.deferUntilReconnect(tracked);
          continue;
        }

        const started = performance.now();
        const options = tracked.deferredOptions ?? {};

        tracked.deferredOptions = undefined;
        const refreshed = await this.runContainerRefresh(container, options);

        tracked.lastRefreshCostMs = performance.now() - started;

        if (!refreshed && this.trackedMaps.get(container) === tracked && !this.canRefresh(container)) {
          this.deferUntilReconnect(tracked);
        }
      }
    } finally {
      this.refreshWorkInFlight = false;

      if (this.pendingRefreshContainers.size > 0 && this.refreshDebounceTimer === null) {
        this.schedulePendingWork();
      }
    }
  }

  private deferUntilReconnect(tracked: TrackedMap, options: MapRefreshOptions = {}): void {
    tracked.deferredOptions = {
      manual: Boolean(options.manual || tracked.deferredOptions?.manual),
      parameters: Boolean(options.parameters && (!tracked.deferredOptions || tracked.deferredOptions.parameters)),
    };
    tracked.needsRefreshOnReconnect = true;
    const container = tracked.container;
    const host = container.ownerDocument?.defaultView;

    if (this.reconnectObservers.has(container)) return;
    if (host?.ResizeObserver && (container.isConnected || !host.IntersectionObserver)) {
      const observer = new host.ResizeObserver(() => {
        if (this.trackedMaps.get(container) === tracked && this.canRefresh(container)) this.checkAndRestoreMaps();
      });

      this.reconnectObservers.set(container, observer);
      observer.observe(container);

      return;
    }
    const Observer = host?.IntersectionObserver;

    if (!Observer) return;

    const observer = new Observer(records => {
      if (this.trackedMaps.get(container) === tracked && records.some(record => record.isIntersecting)) {
        this.checkAndRestoreMaps();
      }
    });

    this.reconnectObservers.set(container, observer);
    observer.observe(container);
  }

  private stopReconnectWatch(container: HTMLElement): void {
    this.reconnectObservers.get(container)?.disconnect();
    this.reconnectObservers.delete(container);
  }

  checkAndRestoreMaps(): void {
    let restored = false;
    const month = new Date().getMonth() + 1;

    for (const [container, tracked] of this.trackedMaps) {
      if (!this.canRefresh(container)) {
        continue;
      }

      const renderedMonth = tracked.calendarMonth?.();

      if (tracked.needsRefreshOnReconnect || (renderedMonth !== undefined && renderedMonth !== month && !this.containerRefreshWork.has(container))) {
        this.stopReconnectWatch(container);
        tracked.needsRefreshOnReconnect = false;
        this.enqueue(container, MapRefreshService.RECONNECT_REFRESH_DEBOUNCE_MS);
        restored = true;
        logger.debug('scheduled refresh for stale map', { sourcePath: tracked.sourcePath, query: tracked.query });
      }
    }

    if (!restored) return;

    this.schedulePendingWork();
  }

  private canRefresh(container: HTMLElement): boolean {
    return container.isConnected && !mapIsHidden(container);
  }

  // Called when the active leaf changes (workspace navigation).
  // On mobile, containers that were off-screen may have been disconnected from the DOM.
  // Any map that was marked stale while disconnected is refreshed now that it may be visible.
  onLeafChange(): void {
    this.checkAndRestoreMaps();
  }

  cleanup(): void {
    if (this.blockRefreshTimer !== null) window.clearTimeout(this.blockRefreshTimer);
    this.blockRefreshTimer = null;
    this.pendingBlockRefreshChanges.clear();
    if (this.refreshDebounceTimer !== null) {
      window.clearTimeout(this.refreshDebounceTimer);
      this.refreshDebounceTimer = null;
    }

    for (const container of this.reconnectObservers.keys()) this.stopReconnectWatch(container);
    for (const tracked of this.trackedMaps.values()) this.clearProviderRetry(tracked);
    this.trackedMaps.clear();
    this.trackedBlocks.clear();
    this.blockRefreshWork.clear();
    for (const work of this.containerRefreshWork.values()) work.cancelRetry?.();
    this.containerRefreshWork.clear();
    this.refreshWorkInFlight = false;
    this.pendingRefreshContainers.clear();
    if (this.unmatchedLogTimer !== null) window.clearTimeout(this.unmatchedLogTimer);
    this.unmatchedLogTimer = null;
    this.dataChangeListeners.clear();

    MapRefreshService.instance = null;
  }
}
