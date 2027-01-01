import { SharedConsumers } from './SharedConsumers';
import { tilePreparedMarkers } from './MarkerCollection';
import { buildStyleConfig, postProcessPlaces, summarizeLabelOutcomes, type PlaceBatchOptions } from './PlaceBatch';
import { preparePlaceActions } from './MapSurfaceChrome';
import { FIRST_QUERY_PREVIEW_ROWS, isReusableProviderPlace, QueryPreparationCanceled, type VaultQueryPlaceResult } from './VaultQueryService';
import { getPlaceId, getPlaceMarkerRenderSignature, overlayGeometrySignature } from "places-shared/track";
import { MapPlace, Overlay, OverlayResult } from "places-shared/overlay";
import { MarkerStyleService } from "places-shared/map";
import { type ConfigWarning, type MapBlockSettings, type MapConfigPatch, type MapPrepareSourceTiming, type MapPrepareTimings } from "places-shared/settings";
import { getErrorMessage, scalarToString, logger, createPerformanceMonitor, runCooperativeWork, fnvHash, updateFnvHash, stableSignature, stableSignatureCached, queryRowSignature, WorkSlice, reportHeapPressure } from "places-shared/utils";
import PlacesPlugin from "../main";
import { appendedPlacesStart, PlaceDataService } from "./PlaceDataService";
import { OverlayService } from "./OverlayService";
import { RouteOverlayGenerator } from "./RouteOverlayGenerator";
import { type LabelTemplateResult, type PlaceLabelOutcome } from "./LabelTemplateService";
import { PlaceLabelCaches } from './LabelResultCache';
import { ParsedCodeBlock, parseCodeBlock } from 'places/core';
import { applyBlockTemplates } from './BlockTemplateResolver';
import type { TemplateNoteService } from "./TemplateNoteService";
import { resolveMapInput, resolveMapSettings, preparationSettings, withPlaceCount, type ResolvedMapSettings } from "./MapSettingsResolver";
import { queryUsesRoot, parametersForSql, settingsUseParameters } from "places/core";
import { canLoadOptionsWithMap, type BlockParameterTransform, type MapParameterContext } from "./ParameterScopes";
import { MapRefreshService } from './MapRefreshService';
import type { MapDataChange } from './MapRefreshService';
import { queryUsesMapViewport, resolveMapViewportQuery, type MapViewportQueryContext } from './MapViewportQuery';
import { parameterOptionQueries } from "./QueryTableScope";

export type PreparePhase =
  | { kind: 'controls' }
  | { kind: 'waiting-for-index' }
  | { kind: 'querying'; ready?: number }
  | { kind: 'reading-entries'; progress?: { current: number; total: number } }
  | { kind: 'building'; progress?: { current: number; total: number } };

interface PreparedRenderData {
  parsedBlock: ParsedCodeBlock;
  rawBlockSettings: Record<string, unknown>;
  blockSettings: MapBlockSettings;
  providerName: string;
  places: MapPlace[];
  sourcesUnreadable?: boolean;
  queryErrors?: VaultQueryPlaceResult['errors'];
  labelTemplateResult?: LabelTemplateResult;
  initialOverlays: Overlay[];
  asyncOverlayLoad?: Promise<OverlayResult>;
  dataFingerprint: string;
  collectionSignature: string;
  providerRows?: CollectedPlaces['providerRows'];
  calendarMonth?: number;
  isDataStale?: () => boolean;
  liveVisibility?: { hiddenIds: string[] };
  parameterDebug?: PreparedParameterDebug;
  popupDebug?: { markerFilter: readonly string[] };
  parameterErrors?: string[];
  parameterSignature?: string;
  prepareTimings?: MapPrepareTimings;
}

type ReadyRender = PreparedRenderData & {
  unchangedData?: false;
  resolvedSettings: ResolvedMapSettings;
};

export type PreparedPlacesRender = ReadyRender | (PreparedRenderData & {
  unchangedData: true;
  resolvedSettings?: never;
});

export interface CollectedPlaces {
  providerRows?: { fingerprintSource?: string; fingerprint?: string; defaultMarkerIcon: string; sourcePath: string; template: string; rows: readonly MapPlace[] };
  signature: string;
  places?: MapPlace[];
  queryErrors?: VaultQueryPlaceResult['errors'];
}

export function collectedPlacesOf(prepared: PreparedPlacesRender): CollectedPlaces | undefined {
  if (!prepared.liveVisibility && !prepared.providerRows) return undefined;

  return {
    signature: prepared.collectionSignature, places: prepared.liveVisibility ? [...prepared.places] : undefined,
    queryErrors: prepared.queryErrors, providerRows: prepared.providerRows,
  };
}

// Substitution and filter trace computed during prepare for `debug: parameters`.
export interface PreparedParameterDebug {
  // Every block setting that referenced {parameter.*}: raw text and the substituted text the block ran with.
  substitutions: Array<{ setting: string; before: string; after: string }>;
  // Per-rule markerFilter results over the collected (pre-filter) places. Absent when the block has no markerFilter.
  markerFilter?: { rules: Array<{ rule: string; valid: boolean; matched: number }>; total: number; kept: number; live: boolean };
  // Union of metadata field names condition evaluation can see, as normalized from the data source.
  fieldNames: string[];
}

// The modes carried by the `debug:` setting, which accepts a comma list (e.g. `debug: true, parameters`).
export interface DebugModes {
  // `true`: the on-map state/viewport/performance overlay.
  overlay: boolean | 'context';
  // `settings`: the settings-resolution trace table under the block.
  settings: boolean;
  // `parameters`: the parameter & filter trace under the block.
  parameters: boolean;
  any: boolean;
}

export function parseDebugModes(value: unknown): DebugModes {
  const tokens = scalarToString(value).toLowerCase().split(',').map(token => token.trim()).filter(Boolean);
  const overlay = tokens.includes('true') || (tokens.includes('context') && 'context');
  const settings = tokens.includes('settings');
  const parameters = tokens.includes('parameters');

  return { overlay, settings, parameters, any: Boolean(overlay || settings || parameters) };
}

export interface PreparePlacesRenderOptions {
  parsed?: ParsedCodeBlock;
  source: string;
  ctx: MapParameterContext;
  mode: 'initial' | 'refresh';
  bypassOverlayCache?: boolean;
  transformBlock?: BlockParameterTransform;
  previousDataFingerprint?: string;
  collectionReuse?: CollectedPlaces;
  previousProviderRows?: CollectedPlaces['providerRows'];
  mapConfigOverrides?: MapConfigPatch;
  supportsLiveVisibility?: (providerName: string) => boolean;
  onPhase?: (phase: PreparePhase) => void;
  readInitialViewport?: () => Promise<MapViewportQueryContext | undefined>;
  onSnapshotRead?: () => void;
  onSettingsReady?: (settings: PreparedMapSettings) => void;
  onBatch?: (prepared: ReadyRender) => Promise<void>;
  isPriorityPlace?: (place: MapPlace) => boolean;
  signal?: AbortSignal;
  isCanceled?: () => boolean;
}

export type PreparedMapSettings = Pick<PreparedPlacesRender, 'rawBlockSettings' | 'blockSettings' | 'providerName'> & {
  resolvedSettings: ResolvedMapSettings;
};

interface InFlightPrepare {
  promise: Promise<PreparedPlacesRender>;
  phase: { listeners: Set<(phase: PreparePhase) => void>; last?: PreparePhase };
  settings: { listeners: Set<(settings: PreparedMapSettings) => void>; last?: PreparedMapSettings };
  callers: SharedConsumers<PreparePlacesRenderOptions>;
}


export class PlacesRenderPreparer {
  constructor(
    private placeDataService: PlaceDataService,
    private overlayService: OverlayService,
    private routeOverlayGenerator?: RouteOverlayGenerator,
    private templateNotes?: TemplateNoteService,
    private defaultTemplate?: () => string
  ) {}

  private readonly inFlight = new Map<string, InFlightPrepare>();
  private readonly labelCaches = new PlaceLabelCaches();
  private readonly preparedGenerations = new Map<string, { rows: WeakMap<MapPlace, MapPlace>; labels: WeakMap<MapPlace, PlaceLabelOutcome> }>();
  private static readonly PREPARED_GENERATIONS = 8;
  // Settled results, answering re-renders that arrive after the pipeline finished.
  private readonly completed = new Map<string, { result: PreparedPlacesRender; expiresAt: number }>();
  private static readonly COMPLETED_TTL_MS = 5000;
  private generation = 0;
  private dataviewGeneration = 0;
  private scopedChanges: Array<{ id: number; tables: readonly string[] }> = [];
  private scopedChangeId = 0;
  private static readonly SCOPED_CHANGE_HISTORY = 50;

  private trackPreparation() {
    const started = this.scopedChangeId;
    let querySince = started;
    let reads: ((tables: readonly string[]) => boolean) | undefined;
    let readsOptions: typeof reads;

    return {
      configure: (settings: PreparedMapSettings) => {
        const service = MapRefreshService.getInstance();
        const options = parameterOptionQueries(settings.rawBlockSettings?.queryParameters);

        reads = service.trackPreparationQueries(settings.blockSettings.query ? [settings.blockSettings.query] : []);
        if (options.length) readsOptions = service.trackPreparationQueries(options);
      },
      onSnapshotRead: () => { querySince = this.scopedChangeId; },
      isStale: () => this.scopedDataChanged(querySince, reads)
        || (readsOptions !== undefined && this.scopedDataChanged(started, readsOptions)),
    };
  }

  private preparedGeneration(key: string): { rows: WeakMap<MapPlace, MapPlace>; labels: WeakMap<MapPlace, PlaceLabelOutcome> } {
    let generation = this.preparedGenerations.get(key);

    if (generation) this.preparedGenerations.delete(key);
    else generation = { rows: new WeakMap(), labels: new WeakMap() };

    this.preparedGenerations.set(key, generation);
    while (this.preparedGenerations.size > PlacesRenderPreparer.PREPARED_GENERATIONS) this.preparedGenerations.delete(this.preparedGenerations.keys().next().value!);

    return generation;
  }

  invalidateCompleted(change: MapDataChange = 'all'): void {
    if (typeof change === 'object') {
      this.scopedChangeId++;
      this.scopedChanges.push({ id: this.scopedChangeId, tables: change.tables });
      if (this.scopedChanges.length > PlacesRenderPreparer.SCOPED_CHANGE_HISTORY) this.scopedChanges.shift();

      for (const [key, entry] of this.completed) {
        if (entry.result.isDataStale?.() !== false) this.completed.delete(key);
      }

      return;
    }

    if (change === 'dataview') {
      this.dataviewGeneration++;

      for (const [key, entry] of this.completed) {
        if (entry.result.blockSettings.dataview) this.completed.delete(key);
      }

      for (const [key, entry] of this.inFlight) {
        if (entry.settings.last?.blockSettings.dataview) this.inFlight.delete(key);
      }

      return;
    }

    this.completed.clear();
    this.generation++;
    for (const entry of this.inFlight.values()) entry.callers.controller.abort();
    this.inFlight.clear();
  }

  private scopedDataChanged(since: number, reads?: (tables: readonly string[]) => boolean): boolean {
    if (this.scopedChanges.length && since < this.scopedChanges[0].id - 1) return true;

    return this.scopedChanges.some(change => change.id > since && (!reads || reads(change.tables)));
  }

  // Null for requests that must not share a pipeline: a refresh carries one
  // live map's own previousDataFingerprint, an extension-owned block hands in
  // typed config this key cannot summarize, and a cache bypass is a demand for
  // fresh work. The key holds the full source text rather than a hash: a
  // 32-bit collision between two different blocks would silently share a result.
  private coalesceKey(options: PreparePlacesRenderOptions): string | null {
    if (options.mode !== 'initial' || queryUsesMapViewport(options.source) || options.mapConfigOverrides || options.bypassOverlayCache) return null;

    return `${this.templateNotes?.revision ?? 0}\u0000${new Date().getMonth()}\u0000${options.ctx.sourcePath}\u0000${options.source}`;
  }

  // Every caller, the one that started the pipeline included, gets a clone; the
  // shared result is never handed out. Copied here are the arrays a caller does
  // take ownership of - map tools contribute into `places`. Everything else
  // (parsedBlock, blockSettings, resolvedSettings, the places themselves) is read.
  private static cloneForCaller<T extends PreparedPlacesRender>(prepared: T): T {
    return {
      ...prepared,
      places: [...prepared.places],
      initialOverlays: [...prepared.initialOverlays],
    };
  }

  async prepare(options: PreparePlacesRenderOptions): Promise<PreparedPlacesRender> {
    const key = this.coalesceKey(options);

    if (!key) return this.prepareAlone(options);

    const settled = this.completed.get(key);

    if (settled) {
      if (settled.expiresAt > Date.now()) return this.joinPrepared(options, settled.result, options.onSettingsReady);
      this.completed.delete(key);
    }

    const existing = this.inFlight.get(key);

    if (existing && !existing.callers.controller.signal.aborted) {
      const release = existing.callers.join(options, options.signal);

      if (options.onSettingsReady) {
        existing.settings.listeners.add(options.onSettingsReady);
        if (existing.settings.last) options.onSettingsReady(existing.settings.last);
      }

      if (options.onPhase) {
        existing.phase.listeners.add(options.onPhase);
        if (existing.phase.last !== undefined) options.onPhase(existing.phase.last);
      }

      try {
        return this.joinPrepared(options, await existing.promise);
      } finally {
        release();
      }
    }

    return this.prepareShared(key, options);
  }

  private async joinPrepared(options: PreparePlacesRenderOptions, prepared: PreparedPlacesRender, onCachedSettings?: PreparePlacesRenderOptions['onSettingsReady']): Promise<PreparedPlacesRender> {
    if (options.readInitialViewport && typeof prepared.rawBlockSettings.query === 'string' && queryUsesMapViewport(prepared.rawBlockSettings.query)) return this.prepareAlone(options);
    if (options.transformBlock) {
      const parsedBlock = options.parsed ? { ...options.parsed } : parseCodeBlock(options.source);

      await applyBlockTemplates(parsedBlock, options.ctx?.sourcePath ?? '', this.templateNotes, this.defaultTemplate?.());
      if (onCachedSettings && !prepared.unchangedData && canLoadOptionsWithMap(parsedBlock.settings, options.ctx)) onCachedSettings(prepared);
      const own = await options.transformBlock(parsedBlock.settings);

      if (own.parameterSignature !== (prepared.parameterSignature ?? '')) return this.prepareAlone(options);
    }

    return PlacesRenderPreparer.cloneForCaller(prepared);
  }

  private async prepareAlone(options: PreparePlacesRenderOptions): Promise<PreparedPlacesRender> {
    if (options.mode !== 'initial') return this.runPrepare(options);
    const dataviewGeneration = this.dataviewGeneration;
    const generation = this.generation;
    const tracking = this.trackPreparation();
    let usesDataview = false;
    const result = await this.runPrepare({
      ...options,
      onBatch: options.onBatch && (batch => options.onBatch!(PlacesRenderPreparer.cloneForCaller(batch))),
      onSnapshotRead: tracking.onSnapshotRead,
      onSettingsReady: settings => {
        usesDataview = Boolean(settings.blockSettings.dataview);
        tracking.configure(settings);
        options.onSettingsReady?.(settings);
      },
      isCanceled: () => generation !== this.generation
        || (usesDataview && dataviewGeneration !== this.dataviewGeneration)
        || options.isCanceled?.() === true,
    });

    return { ...result, isDataStale: () => generation !== this.generation
      || (usesDataview && dataviewGeneration !== this.dataviewGeneration)
      || tracking.isStale() };
  }

  private async prepareShared(key: string, options: PreparePlacesRenderOptions): Promise<PreparedPlacesRender> {
    const dataviewGeneration = this.dataviewGeneration;
    const phase: InFlightPrepare['phase'] = { listeners: new Set(options.onPhase ? [options.onPhase] : []) };
    const settings: InFlightPrepare['settings'] = { listeners: new Set(options.onSettingsReady ? [options.onSettingsReady] : []) };
    const callers = new SharedConsumers<PreparePlacesRenderOptions>();
    const release = callers.join(options, options.signal);
    const generation = this.generation;
    const tracking = this.trackPreparation();
    let parameterSignature = '';
    const transformBlock = options.transformBlock;
    const promise = this.runPrepare({
      ...options,
      signal: callers.controller.signal,
      transformBlock: transformBlock && (async blockSettings => {
        const transformed = await transformBlock(blockSettings);

        parameterSignature = transformed.parameterSignature;

        return transformed;
      }),
      isCanceled: () => {
        if (generation !== this.generation) return true;
        if (settings.last?.blockSettings.dataview && dataviewGeneration !== this.dataviewGeneration) return true;
        if (!callers.size) return callers.controller.signal.aborted;
        for (const caller of callers) if (!caller.isCanceled?.()) return false;
        return true;
      },
      isPriorityPlace: place => [...callers].some(caller => !caller.isCanceled?.() && caller.isPriorityPlace?.(place)),
      onBatch: options.onBatch ? async prepared => {
        await Promise.all([...callers].filter(caller => !caller.isCanceled?.()).flatMap(caller =>
          caller.onBatch ? [caller.onBatch(PlacesRenderPreparer.cloneForCaller(prepared))] : []));
      } : undefined,
      onPhase: next => {
        phase.last = next;
        for (const listener of phase.listeners) listener(next);
      },
      onSnapshotRead: tracking.onSnapshotRead,
      onSettingsReady: next => {
        settings.last = next;
        tracking.configure(next);
        for (const listener of settings.listeners) listener(next);
      },
    }).then(result => ({ ...result, parameterSignature, isDataStale: () => generation !== this.generation
      || (Boolean(result.blockSettings.dataview) && dataviewGeneration !== this.dataviewGeneration)
      || tracking.isStale() }));

    this.inFlight.set(key, { promise, phase, settings, callers });

    try {
      const result = await promise;

      if (!result.isDataStale()) {
        this.storeCompleted(key, result);
      }

      return PlacesRenderPreparer.cloneForCaller(result);
    } finally {
      release();
      if (this.inFlight.get(key)?.promise === promise) this.inFlight.delete(key);
    }
  }

  private storeCompleted(key: string, result: PreparedPlacesRender): void {
    if (result.places.length === 0 && result.initialOverlays.length === 0) return;

    const now = Date.now();

    this.pruneExpiredResults(now);
    this.completed.set(key, { result, expiresAt: now + PlacesRenderPreparer.COMPLETED_TTL_MS });
  }

  pruneExpiredResults(now = Date.now()): void {
    for (const [staleKey, entry] of this.completed) {
      if (entry.expiresAt <= now) this.completed.delete(staleKey);
    }
  }

  private async runPrepare(options: PreparePlacesRenderOptions): Promise<PreparedPlacesRender> {
    if (options.bypassOverlayCache) this.labelCaches.clear();
    const prepareStartTime = Date.now();
    const month = new Date(prepareStartTime).getMonth() + 1;
    const sourceTimings: MapPrepareSourceTiming[] = [];
    const parsedBlock = options.parsed ? { ...options.parsed } : parseCodeBlock(options.source);
    const templateWarnings = await applyBlockTemplates(parsedBlock, options.ctx?.sourcePath ?? '', this.templateNotes, this.defaultTemplate?.());
    const visibleUsesParameters = parsedBlock.settings.markerFilter !== undefined && settingsUseParameters(parsedBlock.settings.markerFilter);
    const debugModes = parseDebugModes(parsedBlock.settings.debug);
    const diagnostics = debugModes.overlay === true || debugModes.settings || debugModes.parameters;
    const parameterizedBefore = debugModes.parameters ? captureParameterizedSettings(parsedBlock.settings) : [];
    const queryTemplate = parsedBlock.settings.query;
    const deferOptions = options.mode === 'initial' && canLoadOptionsWithMap(parsedBlock.settings, options.ctx);
    if (options.transformBlock && (parsedBlock.settings.queryParameters || options.ctx.parameterBlocks?.length)) options.onPhase?.({ kind: 'controls' });
    let transformResult = !deferOptions && options.transformBlock ? await options.transformBlock(parsedBlock.settings) : undefined;

    if (transformResult) parsedBlock.settings = transformResult.settings;
    const rawBlockSettings = { ...parsedBlock.settings };
    const configInput = omitNonMapSettings(parsedBlock.settings);

    if (typeof queryTemplate === 'string') rawBlockSettings.query = queryTemplate;

    if (parsedBlock.settings.debug !== undefined) {
      configInput.debug = debugModes.overlay;
    }

    const configWarnings: ConfigWarning[] = [...templateWarnings];
    const viewportQuery = typeof queryTemplate === 'string' && queryUsesMapViewport(queryTemplate) ? queryTemplate : undefined;
    const input = resolveMapInput(parsedBlock, configInput);
    const { providerName } = input;
    const { blockPatch } = input;
    const markerOptions = { ...blockPatch, ...options.mapConfigOverrides };
    let initial = resolveMapSettings({
      providerName, rawBlockSettings: configInput, blockPatch: markerOptions, warnings: configWarnings, placeCount: 0,
    });
    const blockSettings = preparationSettings(initial, markerOptions);
    const useTiles = blockSettings.markerRenderer === 'tiled';
    const liveVisibilityEligible = visibleUsesParameters
      && blockSettings.markerRenderer === 'native'
      && (options.supportsLiveVisibility?.(providerName) ?? false);
    const perf = createPerformanceMonitor('places-prepare', {
      mode: options.mode,
      bypassOverlayCache: Boolean(options.bypassOverlayCache),
      provider: providerName,
      sourcePath: options.ctx.sourcePath,
      blockSignature: fnvHash(options.source),
    }, { enabled: PlacesPlugin.settings.developerMode });

    const overlaysSetting = parsedBlock.settings.overlays;

    if (options.mode === 'initial' && (blockSettings.query || blockSettings.dataview || blockSettings.places?.length)) {
      options.onSettingsReady?.({
        rawBlockSettings, blockSettings, providerName,
        resolvedSettings: initial,
      });
    }

    if (deferOptions) {
      transformResult = await options.transformBlock?.(parsedBlock.settings);
      if (options.isCanceled?.()) throw new QueryPreparationCanceled();
    }
    const parameterSignature = transformResult?.parameterSignature ?? '';
    const parameterErrors = transformResult?.parameterErrors;

    if (viewportQuery && blockSettings.query && options.mode === 'initial' && options.readInitialViewport) {
      const viewport = await options.readInitialViewport();

      if (options.isCanceled?.()) throw new QueryPreparationCanceled();
      const query = resolveMapViewportQuery(blockSettings.query, viewport);

      parsedBlock.settings.query = configInput.query = query;
      blockSettings.query = query;
      initial = { ...initial, config: { ...initial.config, query } };
    }

    options.onPhase?.({ kind: 'querying' });

    const routeQueries = blockSettings.directions?.flatMap(definition =>
      definition.routes.map(route => route.kind === 'query' ? route.query : '')) ?? [];
    const routeSql = routeQueries.join('\n');
    const { defaultMarkerIcon, newPlaceTagFilterPatterns, noteNameFormat } = PlacesPlugin.settings;
    const markerDefaults = [defaultMarkerIcon, initial.config.markerIconRules, initial.config.waypointIconMappings,
      ...(blockSettings.query ? [newPlaceTagFilterPatterns, noteNameFormat] : [])];
    const collectionSignature = stableSignature({
      markerDefaults,
      ...parsedBlock.settings, markerFilter: undefined, queryParameters: undefined, month,
      parameterMarkers: transformResult?.parameterMarkers,
      queryParametersUsed: parametersForSql([blockSettings.query, routeSql].join('\n'), transformResult?.parameterScope?.values()),
    });
    const visibleRules = normalizeVisibilityRules(parsedBlock.settings.markerFilter);
    const hasSelfReferencingQuery = queryUsesRoot(blockSettings.query, 'this') || queryUsesRoot(routeSql, 'this');
    const canReuse = !options.bypassOverlayCache && !hasSelfReferencingQuery && !diagnostics;
    const reuse = canReuse ? options.collectionReuse : undefined;

    if (options.mode === 'refresh' && reuse?.places && reuse.signature === collectionSignature && liveVisibilityEligible
      && options.previousDataFingerprint !== undefined) {
      perf.mark('reused-collection', { places: reuse.places.length });

      return {
        parsedBlock, rawBlockSettings, blockSettings, providerName, places: reuse.places, queryErrors: reuse.queryErrors, initialOverlays: [],
        dataFingerprint: options.previousDataFingerprint, collectionSignature, unchangedData: true, calendarMonth: usesCalendarRules(blockSettings, reuse.places, visibleRules) ? month : undefined,
        liveVisibility: { hiddenIds: hiddenPlaceIds(reuse.places, visibleRules, month) }, parameterErrors,
        prepareTimings: { startTime: prepareStartTime, collectMs: 0, sources: [], fingerprintMs: 0, stylesMs: 0, labelsMs: 0, totalMs: Date.now() - prepareStartTime },
      };
    }

    const collectStarted = Date.now();
    const parameterQuery = typeof queryTemplate === 'string' && queryUsesRoot(queryTemplate, 'parameter') ? queryTemplate : undefined;
    const previous = canReuse ? options.previousProviderRows ?? reuse?.providerRows : undefined;
    const { defaultLabelTemplate, defaultIconStyles, defaultLabelStyles } = PlacesPlugin.settings;
    const presentationSignature = stableSignature({
      markerDefaults,
      vectorDefaults: blockSettings.markerRenderer === 'tiled' ? [defaultLabelTemplate, defaultIconStyles, defaultLabelStyles] : undefined,
      routeParameters: parametersForSql(routeSql, transformResult?.parameterScope?.values()),
      ...parsedBlock.settings, query: undefined, dataview: undefined, queryParameters: undefined, month,
      markerFilter: liveVisibilityEligible ? undefined : parsedBlock.settings.markerFilter,
      mapConfigOverrides: options.mapConfigOverrides,
      parameterMarkers: transformResult?.parameterMarkers,
      debugParameters: diagnostics ? parameterSignature : undefined,
    });
    const { rows: preparedRows, labels: labelOutcomes } = (options.mode === 'refresh' || viewportQuery || parameterQuery) && canReuse
      ? this.preparedGeneration(stableSignature({
        source: options.source, sourcePath: options.ctx.sourcePath, presentationSignature, providerName,
        defaults: [PlacesPlugin.settings.defaultIconStyles, PlacesPlugin.settings.defaultLabelStyles, PlacesPlugin.settings.defaultLabelTemplate, PlacesPlugin.settings.waypointLabelTemplate],
      }))
      : { rows: new WeakMap<MapPlace, MapPlace>(), labels: new WeakMap<MapPlace, PlaceLabelOutcome>() };
    let streamedStylesMs = 0;
    let streamedLabelsMs = 0;
    const baseCss = blockSettings.css;
    let firstQueryPreview = Boolean(blockSettings.query);
    const badgeRules = new Map<string, string>();
    let previousRows: MapPlace[] = [];
    let previousPrepared: MapPlace[] = [];
    const settingsForRows = (placeCount: number) => withPlaceCount(initial, placeCount);
    const prepareRows = async (rows: MapPlace[], batchSettings = settingsForRows(rows.length), final = false) => {
      const fresh: MapPlace[] = [];
      const freshRows: MapPlace[] = [];
      const start = appendedPlacesStart(previousRows, rows);
      const preparedPlaces = start ? previousPrepared.slice() : [];

      for (let i = start; i < rows.length; i++) {
        const row = rows[i];
        let place = preparedRows.get(row);

        if (!place) {
          place = { ...row, overlay: row.overlay ? { ...row.overlay } : undefined };
          freshRows.push(row);
          fresh.push(place);
        }

        preparedPlaces.push(place);
      }
      const settings = { ...blockSettings, css: baseCss, clusteringEnabled: batchSettings.clusteringEnabled };
      if (!start) badgeRules.clear();
      const processed = await preparePlaceRows(preparedPlaces, fresh, settings, {
        start, badgeRules, streaming: !final, tiled: useTiles,
        onProgress: final && fresh.length > 256
          ? (current, total) => options.onPhase?.({ kind: 'building', progress: { current, total } }) : undefined,
        batchSettings, isCanceled: options.isCanceled,
        month, labelCaches: this.labelCaches,
        labelOutcomes,
        blockOverrides: options.mapConfigOverrides,
        selfNoteMap: isSelfNoteMap(blockSettings), perf,
      });

      if (!processed || options.isCanceled?.()) throw new QueryPreparationCanceled();
      for (let i = 0; i < fresh.length; i++) preparedRows.set(freshRows[i], fresh[i]);
      streamedStylesMs += processed.stylesMs;
      streamedLabelsMs += processed.labelsMs;
      previousRows = rows;
      previousPrepared = preparedPlaces;

      return { places: preparedPlaces, blockSettings: settings, resolvedSettings: processed.resolvedSettings };
    };
    const needsUnfilteredRows = diagnostics || blockSettings.directions?.length || blockSettings.isochrones?.length
      || transformResult?.parameterMarkers?.length;
    const vectorMarkers = useTiles && (initial.config.clusterThreshold > 0 || (visibleRules.length && needsUnfilteredRows));
    const pointVisible = useTiles && !needsUnfilteredRows ? MarkerStyleService.markerVisibilityPredicate(visibleRules, month) : undefined;
    const collected = await perf.measureAsync(
      'collect-places',
      () => this.placeDataService.collectAllPlaces(blockSettings, options.ctx, perf, sourceTimings, {
        markerIconRules: useTiles ? initial.config.markerIconRules : undefined,
        vector: vectorMarkers ? 'markers' : undefined,
        pointVisible,
        viewportQuery,
        previousProviderRows: previous && previous.defaultMarkerIcon === defaultMarkerIcon && previous.template === queryTemplate && previous.sourcePath === options.ctx.sourcePath
          ? previous.rows : undefined,
        parameterScope: transformResult?.parameterScope,
        signal: options.signal,
        isCanceled: options.isCanceled,
        onSnapshotRead: options.onSnapshotRead,
        onIndexWait: waiting => options.onPhase?.({ kind: waiting ? 'waiting-for-index' : 'querying' }),
        onEntriesRead: (current, total) => options.onPhase?.({ kind: 'reading-entries', progress: { current, total } }),
        isPriorityPlace: options.isPriorityPlace ? place => options.isPriorityPlace!(place) && MarkerStyleService.filterVisiblePlaces([place], visibleRules, month).length > 0 : undefined,
        onBatch: !useTiles && options.mode === 'initial' && options.onBatch ? async batch => {
          const rows = liveVisibilityEligible ? batch.places : MarkerStyleService.filterVisiblePlaces(batch.places, visibleRules, month);

          if (!rows.length) return;
          const previewRows = firstQueryPreview && rows.length > FIRST_QUERY_PREVIEW_ROWS ? rows.slice(0, FIRST_QUERY_PREVIEW_ROWS) : rows;
          firstQueryPreview = false;
          const partial = await prepareRows(previewRows);

          if (options.isCanceled?.()) throw new QueryPreparationCanceled();

          if (blockSettings.query) options.onPhase?.({ kind: 'querying', ready: partial.places.length });

          await options.onBatch!({
            parsedBlock, rawBlockSettings, providerName, ...partial,
            initialOverlays: [], queryErrors: batch.errors, dataFingerprint: '', collectionSignature,
            liveVisibility: liveVisibilityEligible ? { hiddenIds: hiddenPlaceIds(previewRows, visibleRules, month) } : undefined,
            popupDebug: diagnostics ? { markerFilter: visibleRules } : undefined,
          });
        } : undefined,
      }),
      { hasQuery: Boolean(blockSettings.query), hasDataview: Boolean(blockSettings.dataview) },
    );

    if (options.isCanceled?.()) throw new QueryPreparationCanceled();
    const tileStops = collected.vectorTiles && this.routeOverlayGenerator ? await collected.vectorTiles.waypointPlaces(
      this.routeOverlayGenerator.waypointKeys(
        { directions: blockSettings.directions ?? [], isochrones: blockSettings.isochrones ?? [] },
        transformResult?.parameterMarkers ?? [],
        options.ctx.sourcePath,
      ),
      new AbortController().signal,
    ) : [];
    const routePlaces = (rows: MapPlace[]) => tileStops.length ? [...rows, ...tileStops] : rows;
    const resolvedParameterMarkers = this.routeOverlayGenerator?.resolveParameterMarkers(
      transformResult?.parameterMarkers ?? [],
      routePlaces(collected.places),
      options.ctx.sourcePath,
    ) ?? [];
    const collectedPlaces = mergeParameterMarkers(collected.places, resolvedParameterMarkers);
    const calendarMonth = usesCalendarRules(blockSettings, collectedPlaces, visibleRules) ? month : undefined;
    const sourcesUnreadable = collected.sourcesUnreadable;
    const queryErrors = collected.queryErrors ?? [];
    const collectMs = Math.max(0, Date.now() - collectStarted - streamedStylesMs - streamedLabelsMs);

    options.onPhase?.({ kind: 'building' });
    let places: MapPlace[];
    let liveVisibility: { hiddenIds: string[] } | undefined;

    if (liveVisibilityEligible) {
      places = collectedPlaces;
      liveVisibility = { hiddenIds: hiddenPlaceIds(collectedPlaces, visibleRules, month) };
    } else {
      places = MarkerStyleService.filterVisiblePlaces(collectedPlaces, visibleRules, month);
    }

    const popupDebug = diagnostics ? { markerFilter: visibleRules } : undefined;
    const parameterDebug: PreparedParameterDebug | undefined = debugModes.parameters
      ? (() => {
          const explanation = MarkerStyleService.explainMarkerFilter(collectedPlaces, visibleRules, month);

          return {
            substitutions: parameterizedBefore.map(({ setting, before }) => ({ setting, before, after: displaySettingValue(parsedBlock.settings[setting]) })),
            markerFilter: visibleRules.length > 0
              ? { rules: explanation.rules, total: explanation.total, kept: explanation.kept, live: Boolean(liveVisibility) }
              : undefined,
            fieldNames: explanation.fieldNames,
          };
        })()
      : undefined;

    const fingerprintSource = `${collected.vectorTiles?.id ?? ''}${options.source}\u0001${presentationSignature}\u0001${JSON.stringify(queryErrors)}`;
    const fingerprintStarted = Date.now();
    const profile = PlacesPlugin.settings.developerMode ? { activeMs: 0, maxChunkMs: 0 } : undefined;
    const identical = previous?.fingerprintSource === fingerprintSource && previous.fingerprint !== undefined
      && previous.fingerprint === options.previousDataFingerprint && previous.rows.length === places.length
      && places.every((place, index) => place === previous.rows[index]);
    const dataFingerprint = (identical ? previous.fingerprint : undefined) ?? await perf.measureAsync('fingerprint', () =>
      runCooperativeWork(fingerprintWork(places, fingerprintSource, options.isCanceled, profile)), { places: places.length });

    if (identical) perf.mark('reused-fingerprint', { places: places.length });
    if (profile) perf.mark('fingerprint-profile', { places: places.length, ...profile });
    const fingerprintMs = Date.now() - fingerprintStarted;
    const buildPrepareTimings = (stylesMs: number, labelsMs: number): MapPrepareTimings => ({
      startTime: prepareStartTime,
      collectMs,
      sources: sourceTimings,
      fingerprintMs,
      stylesMs,
      labelsMs,
      totalMs: Date.now() - prepareStartTime,
    });

    if (options.mode === 'refresh' && !options.bypassOverlayCache && !hasSelfReferencingQuery && options.previousDataFingerprint !== undefined && options.previousDataFingerprint === dataFingerprint) {
      perf.mark('skipped-unchanged', { places: places.length });

      return { parsedBlock, rawBlockSettings, blockSettings, providerName, places, queryErrors, labelTemplateResult: undefined, initialOverlays: [], dataFingerprint, collectionSignature, unchangedData: true, calendarMonth, liveVisibility, parameterDebug, popupDebug, parameterErrors, prepareTimings: buildPrepareTimings(0, 0) };
    }

    let providerRows: CollectedPlaces['providerRows'];

    if (canReuse && typeof queryTemplate === 'string') {
      const rows = places.filter(isReusableProviderPlace);

      if (rows.length) {
        providerRows = { defaultMarkerIcon, template: queryTemplate, sourcePath: options.ctx.sourcePath, rows };
        if (rows.length === places.length) {
          providerRows.fingerprintSource = fingerprintSource;
          providerRows.fingerprint = dataFingerprint;
        }
      }
    }
    const finalSettings = settingsForRows(places.length);
    const overlayLoadPromise: Promise<OverlayResult> = overlaysSetting
      ? this.overlayService.loadOverlays(overlaysSetting, finalSettings.config.waypointLabelTemplate, { sourcePath: options.ctx.sourcePath, units: PlacesPlugin.settings.units, forceRefresh: options.bypassOverlayCache, waypointIconMappings: finalSettings.config.waypointIconMappings })
      : Promise.resolve({ overlays: [], errors: [] });

    const final = await prepareRows(places, finalSettings, true);
    const { resolvedSettings } = final;
    places = final.places;
    blockSettings.css = final.blockSettings.css;
    blockSettings.clusteringEnabled = finalSettings.clusteringEnabled;
    const diagnosticsStarted = performance.now();
    const labelTemplateResult = summarizeLabelOutcomes(places, blockSettings, labelOutcomes);

    streamedLabelsMs += performance.now() - diagnosticsStarted;
    const template = resolvedSettings.config.showLabels ? blockSettings.labelTemplate : undefined;
    const app = markerOptions.iconImage && collected.vectorTiles ? PlacesPlugin.getApp() : undefined;
    const hasPresentation = markerOptions.iconImage || markerOptions.iconRotation || template || markerOptions.iconStyles || markerOptions.labelStyles || defaultIconStyles || defaultLabelStyles;
    const queryOverlays = collected.vectorTiles?.overlays(resolvedSettings.config, hasPresentation ? {
      key: presentationSignature,
      pictures: app && markerOptions.iconImage ? { app, template: markerOptions.iconImage, detail: resolvedSettings.config.iconImageDetail } : undefined,
      template, rotation: markerOptions.iconRotation, caches: this.labelCaches,
      rules: buildStyleConfig(blockSettings, false, month),
    } : undefined, place => preparePlaceActions(place, blockSettings.selectionParameter, options.ctx.sourcePath)) ?? [];

    const { directions, isochrones } = resolvedSettings.config;
    const routeRows = directions?.length || isochrones?.length ? routePlaces(places) : undefined;

    if (useTiles) {
      const result = tilePreparedMarkers(places, resolvedSettings.config, this.labelCaches,
        place => preparePlaceActions(place, blockSettings.selectionParameter, options.ctx.sourcePath));

      places = result.places;
      queryOverlays.push(...result.overlays);
    }

    if (options.isCanceled?.()) throw new QueryPreparationCanceled();

    if (options.mode === 'refresh') reportHeapPressure(usage => logger.warn('Heap pressure', {
      usedMB: usage.usedMB, limitMB: usage.limitMB, percent: Math.round(usage.ratio * 100),
      places: places.length, sourcePath: options.ctx.sourcePath,
    }));

    const asyncOverlayLoad = overlaysSetting || routeRows ? Promise.all([
      overlayLoadPromise,
      routeRows ? this.routeOverlayGenerator?.generateForBlock(resolvedSettings.config, routeRows, providerName, options.ctx, {
        bypassCache: options.bypassOverlayCache, parameterScope: transformResult?.parameterScope,
      }) : undefined,
    ]).then(([requested, generated]) => ({
      presetRequests: requested.presetRequests,
      overlays: [...requested.overlays, ...generated?.overlays ?? []],
      errors: [...requested.errors, ...generated?.errors ?? []],
    })).catch((error: unknown) => ({
      overlays: [], errors: [{ path: 'overlays', error: getErrorMessage(error) }],
    })) : undefined;

    perf.mark('complete', { places: places.length, overlaysDeferred: Boolean(asyncOverlayLoad) });

    return {
      parsedBlock,
      rawBlockSettings,
      blockSettings,
      providerName,
      resolvedSettings,
      places,
      sourcesUnreadable,
      queryErrors,
      labelTemplateResult,
      dataFingerprint,
      collectionSignature, providerRows, calendarMonth,
      initialOverlays: queryOverlays,
      asyncOverlayLoad,
      liveVisibility,
      parameterDebug,
      popupDebug,
      parameterErrors,
      prepareTimings: buildPrepareTimings(streamedStylesMs, streamedLabelsMs),
    };
  }
}

// Entries of the parsed block whose values reference {parameter.*}, snapshotted before substitution.
function captureParameterizedSettings(settings: Record<string, unknown>): Array<{ setting: string; before: string }> {
  return Object.entries(settings)
    .filter(([, value]) => settingsUseParameters(value))
    .map(([setting, value]) => ({ setting, before: displaySettingValue(value) }));
}

// A block setting value as display text for the debug trace: strings verbatim, lists one entry per line.
function displaySettingValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(entry => `- ${displaySettingValue(entry)}`).join('\n');
  if (value && typeof value === 'object') return JSON.stringify(value, null, 2);

  return String(value);
}

export function usesCalendarRules(block: MapBlockSettings, places: readonly MapPlace[], filters: readonly string[] = []): boolean {
  const mentionsMonth = (value: string) => /today\(\)\.month/i.test(value);
  const usesMonth = (rules: string | readonly string[] | undefined) => typeof rules === 'string' ? mentionsMonth(rules) : rules?.some(mentionsMonth);
  const usesStyle = (settings: Pick<MapBlockSettings, 'iconStyles' | 'iconImageStyles' | 'labelStyles'>) =>
    usesMonth(settings.iconStyles) || usesMonth(settings.iconImageStyles) || usesMonth(settings.labelStyles);

  return Boolean(usesMonth(PlacesPlugin.settings.defaultIconStyles) || usesMonth(PlacesPlugin.settings.defaultLabelStyles)
    || usesMonth(filters) || usesStyle(block) || places.some(place => place.settings && usesStyle(place.settings)));
}

function hiddenPlaceIds(places: readonly MapPlace[], visibleRules: readonly string[], month: number): string[] {
  const visibleIds = new Set(MarkerStyleService.filterVisiblePlaces([...places], visibleRules, month).map(getPlaceId));

  return places.filter(place => !visibleIds.has(getPlaceId(place))).map(getPlaceId);
}

// The `markerFilter:` value (a single condition string or a YAML list) as a rule list.
function normalizeVisibilityRules(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(entry => String(entry).trim()).filter(entry => entry.length > 0);
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();

    return trimmed ? [trimmed] : [];
  }

  return [];
}

function isSelfNoteMap(blockSettings: MapBlockSettings): boolean {
  return !blockSettings.query && !blockSettings.dataview && blockSettings.places === undefined;
}

interface PreparePlaceRowsOptions extends PlaceBatchOptions {
  readonly streaming?: boolean;
  readonly tiled?: boolean;
  readonly blockOverrides?: MapConfigPatch;
  readonly month?: number;
  readonly selfNoteMap: boolean;
  readonly isCanceled?: () => boolean;
  readonly mapLoaded?: () => boolean;
  readonly summaryMonitor?: import("places-shared/utils").PerformanceMonitor;
  readonly onProgress?: (current: number, total: number) => void;
  readonly badgeRules?: Map<string, string>;
  readonly start?: number;
}

export async function preparePlaceRows(places: MapPlace[], fresh: MapPlace[], settings: MapBlockSettings, options: PreparePlaceRowsOptions) {
  const { perf, isCanceled } = options;
  const styleConfig = buildStyleConfig(settings, options.selfNoteMap, options.month);
  const started = performance.now();
  const slice = new WorkSlice();
  let batches = 0, batchWorkMs = 0, stylesMs = 0, labelsMs = 0;
  let size = options.mapLoaded ? 64 : 256;

  for (let offset = 0; offset < fresh.length;) {
    if (isCanceled?.()) return;
    const before = performance.now();
    const end = Math.min(fresh.length, offset + size);
    const rows = !offset && end === fresh.length ? fresh : fresh.slice(offset, end);
    const processed = await postProcessPlaces(rows, settings, options, styleConfig);

    if (isCanceled?.()) return;
    if (!options.tiled && places.length > 1024) {
      for (const place of rows) {
        if (options.streaming && place.queryRow) queryRowSignature(place.queryRow, place.metadata);
        if (!place.overlay && place.markerEnabled !== false) getPlaceMarkerRenderSignature(place);
      }
    }
    stylesMs += processed.stylesMs;
    labelsMs += processed.labelsMs;
    const prepareMs = performance.now() - before;

    batches++;
    batchWorkMs += prepareMs;
    perf.mark('prepared-batch', { batch: batches, added: rows.length, places: end, totalPlaces: fresh.length, prepareMs });
    offset = end;
    options.onProgress?.(end, fresh.length);
    if (end === fresh.length) break;

    const opening = options.mapLoaded?.() === false;
    const pause = slice.pauseIfNeeded(opening ? 0 : 8);

    if (pause) await pause;
    size = Math.max(8, Math.min(256, Math.round(size * (opening ? 50 : 8) / Math.max(1, prepareMs))));
  }

  if (isCanceled?.()) return;
  const badgeCss = MarkerStyleService.buildBadgeCss(places, options.badgeRules, options.start);
  let resolvedSettings = options.batchSettings;

  if (badgeCss) {
    settings.css = [settings.css, badgeCss].filter(Boolean).join('\n');
    resolvedSettings = { ...resolvedSettings, config: { ...resolvedSettings.config, css: options.blockOverrides?.css ?? settings.css } };
  }
  (options.summaryMonitor ?? perf).mark('preparation-complete', { batches, places: places.length, batchWorkMs,
    yieldMs: slice.yieldMs, durationMs: performance.now() - started });

  return { resolvedSettings, stylesMs, labelsMs };
}

function omitNonMapSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const mapSettings = { ...settings };

  delete mapSettings.overlays;
  delete mapSettings.heatmapLayer;

  return mapSettings;
}

function mergeParameterMarkers(places: MapPlace[], markers: readonly MapPlace[]): MapPlace[] {
  if (markers.length === 0) return places;
  const merged = [...places];
  const pathIndexes = new Map<string, number>();
  const coordinateIndexes = new Map<string, number>();
  const coordinateKey = (place: MapPlace): string => `${place.latitude.toFixed(7)},${place.longitude.toFixed(7)}`;

  merged.forEach((place, index) => {
    if (place.filePath) pathIndexes.set(place.filePath, index);
    coordinateIndexes.set(coordinateKey(place), index);
  });

  for (const marker of markers) {
    const existingIndex = (marker.filePath ? pathIndexes.get(marker.filePath) : undefined)
      ?? coordinateIndexes.get(coordinateKey(marker));

    if (existingIndex !== undefined) {
      const existing = merged[existingIndex];

      merged[existingIndex] = {
        ...existing,
        icon: marker.icon,
        metadata: { ...(existing.metadata ?? {}), ...(marker.metadata ?? {}) },
      };
      continue;
    }

    const index = merged.push(marker) - 1;

    if (marker.filePath) pathIndexes.set(marker.filePath, index);
    coordinateIndexes.set(coordinateKey(marker), index);
  }

  return merged;
}

export function* fingerprintWork(places: MapPlace[], source: string, isCanceled?: () => boolean,
  profile?: { activeMs: number; maxChunkMs: number }): Generator<void, string> {
  let started = profile ? performance.now() : 0;
  let hash = updateFnvHash(source + '\u0001' + places.length);
  const parts: string[] = [];

  for (let i = 0; i < places.length; i++) {
    const place = places[i];

    parts.push(
      getPlaceId(place), place.name, place.icon,
      String(place.latitude), String(place.longitude),
      place.filePath ?? '', String(place.trackDefaultVisibility ?? ''),
      place.queryRow ? queryRowSignature(place.queryRow, place.metadata) : '',
      place.metadata ? stableSignatureCached(place.metadata) : '',
      place.settings ? stableSignatureCached(place.settings) : '',
      place.overlay ? overlayGeometrySignature(place.overlay.geojson) : '',
    );
    if ((i + 1) % 16 === 0 || i + 1 === places.length) {
      hash = updateFnvHash('\u0001' + parts.join('\u0001'), hash);
      parts.length = 0;
      if (profile) {
        const duration = performance.now() - started;

        profile.activeMs += duration;
        profile.maxChunkMs = Math.max(profile.maxChunkMs, duration);
      }
      if (i + 1 < places.length) {
        yield;
        if (profile) started = performance.now();
      }
      if (isCanceled?.()) throw new QueryPreparationCanceled();
    }
  }

  return hash.toString(36);
}
