import { SINGLE_EDIT_DELAY_MS } from '../services/MapRefreshService';
import { tilePreparedMarkers } from '../services/MarkerCollection';
import { logger as rootLogger, createPerformanceMonitor, renderError, renderMapSurfaceError, getErrorMessage, hashString36, normalizeStableValue, isRecord } from "places-shared/utils";
import { BasesView, debounce, Menu, Platform, QueryController } from "obsidian";
import type { BasesAllOptions, BasesPropertyId, TFile } from "obsidian";
import { MapPlace, Overlay } from "places-shared/overlay";
import { TRACK_COLOR_BY_MODES, resolveTrackVisibility } from "places-shared/track";
import { PlacesBoundingBox } from "places-shared/geo";
import { MapLoadingProgress } from "../ui/MapLoadingProgress";
import { buildLoadingMapPlan, buildMapSurfacePlan, dataCamera } from "../services/MapSurfacePlan";
import { type MapCameraIntent, type MapRenderPlan } from "places-shared/render";
import { MAP_CONTROLS, DEFAULT_MAP_HEIGHT, DEFAULT_SETTINGS, MARKER_RENDERERS, mapConfigPaths, parseBoolean } from "places-shared/settings";
import { IMapBlockProcessor } from "places-shared/services";
import * as BasesDataAdapter from "./BasesDataAdapter";
import { BasesPreparedRows } from "./BasesDataAdapter";
import { BASES_TEMPLATE_KEYS, BasesMapParameters } from './BasesMapParameters';
import type { VaultQueryService } from '../services/VaultQueryService';
import PlacesPlugin from "../main";
import { OverlayService } from "../services/OverlayService";
import { getMapSurfaceController } from "../services/MapSurfaceControllers";
import { cleanupMapContainer } from "../services/MapSurfaceCleanup";
import { configurationErrors, resolveMapInput, resolveMapSettings, preparationSettings, withPlaceCount, type ResolvedMapSettings } from "../services/MapSettingsResolver";
import { renderMapSurface } from "../services/MapSurfaceRenderer";
import type { MapSurfaceController } from "../services/MapSurfaceController";
import { ensureMapSurfaceLifecycle } from "places-shared/map";
import type { PlaceLabelOutcome } from "../services/LabelTemplateService";
import { usesCalendarRules, preparePlaceRows, parseDebugModes } from "../services/PlacesRenderPreparer";
import { summarizeLabelOutcomes } from '../services/PlaceBatch';
import { PlaceLabelCaches } from '../services/LabelResultCache';
import { loadSurfaceOverlays, OVERLAY_ERRORS_CLASS } from "../services/MapSurfaceOverlays";
import { handleSearchResultAction, renderMapContentErrors, type MapContentError } from "../services/MapSurfaceChrome";
import { applyBlockTemplates, TemplateNotFoundError } from '../services/BlockTemplateResolver';
import { providerStyle, readMapOption, viewControls, type ViewConfig, type ViewProviders } from './BasesViewOptions';
import { collectTemplateNames, parsePathLabelRoles, type ParsedCodeBlock } from 'places/core';

const logger = rootLogger.scope('Places Bases');

const PlacesMapViewType = 'places-map';

const inheritedProviders = new WeakMap<ViewConfig, string>();
function selectedProvider(config: ViewConfig): string {
  const name = config.get('mapProvider');

  return typeof name === 'string' && name ? name.toLowerCase()
    : inheritedProviders.get(config) ?? PlacesPlugin.resolveMapProvider();
}

type VisibilityDefaults = Partial<Pick<ResolvedMapSettings['config'],
  'trackColorBy' | 'trackLabelsVisibility' | 'heatmapLayer' | 'clusterStyle' | 'clusterThreshold' | 'markerRenderer'>>;
const inheritedOptions = new WeakMap<ViewConfig, VisibilityDefaults>();

const BASES_RENDER_DEBOUNCE_MS = 150;
const CONFIG_ERRORS_CLASS = 'places-bases-config-error';

export interface PropertyMappings {
  location: string;
  icon: string;
  title: string;
  locationId: BasesPropertyId | null;
  iconId: BasesPropertyId | null;
  titleId: BasesPropertyId | null;
}

interface BasesPlanInput {
  presetRequests?: import('places-shared/overlay').OverlayPresetRequest[];
  places: MapPlace[];
  overlays: Overlay[];
  resolved: ResolvedMapSettings;
  camera: MapCameraIntent;
  mapSource: { path: string; lineStart: number };
}

const basesMapPaths = mapConfigPaths().filter(path => path !== 'css');

export class PlacesBasesView extends BasesView {
  type = PlacesMapViewType;
  scrollEl: HTMLElement;
  containerEl: HTMLElement;
  mapContainerEl: HTMLElement;

  private mapProvider = '';
  private mapHeight: string = DEFAULT_MAP_HEIGHT;
  private stopWatchingTemplate?: () => void;
  private templateWarnings: ResolvedMapSettings['warnings'] = [];
  private templateError?: HTMLElement;
  private propertyMappings: PropertyMappings = {
    location: "Location",
    icon: "icon",
    title: "",
    locationId: null,
    iconId: null,
    titleId: null
  };

  private currentMapProcessor: IMapBlockProcessor | null = null;
  private needsFullRender = false;
  private overlayService: OverlayService;
  private readonly rowPaths: string[] = [];
  private readonly rowTimes: number[] = [];
  private lastConfigSignature: string | null = null;
  private pendingRenderReason = 'initial';
  private progress?: MapLoadingProgress;
  private renderGeneration = 0;
  private renderTimer: number | null = null;
  private hasRenderedMap = false;
  private preparedRows?: BasesPreparedRows;
  private sourceFiles = new WeakSet<TFile>();
  private metadataTimer?: number;
  private earlyViewportAttempted = false;
  private openingViewport?: Promise<boolean>;
  private readonly parameters: BasesMapParameters;
  private readonly viewId = PlacesBasesView.nextViewId();
  private readonly perf = createPerformanceMonitor('bases-view', { viewId: this.viewId }, { enabled: PlacesPlugin.settings.developerMode });
  private calendarMonth?: number;
  private static activeViews = new Set<PlacesBasesView>();
  private static viewSequence = 0;

  static metadataChanged(file: TFile): void {
    for (const view of PlacesBasesView.activeViews) {
      if (!view.sourceFiles.has(file)) continue;
      view.preparedRows?.entries.delete(file.path);
      const delay = view.metadataTimer === undefined ? SINGLE_EDIT_DELAY_MS : BASES_RENDER_DEBOUNCE_MS;
      window.clearTimeout(view.metadataTimer);
      view.metadataTimer = window.setTimeout(() => {
        view.metadataTimer = undefined;
        if (view.renderTimer === null) view.scheduleMapUpdate({ force: true, reason: 'data', alreadyDebounced: true });
      }, delay);
    }
  }

  static refreshCalendar(): void {
    const month = new Date().getMonth() + 1;

    for (const view of PlacesBasesView.activeViews) {
      if (view.calendarMonth !== undefined && view.calendarMonth !== month) {
        view.calendarMonth = month;
        view.scheduleMapUpdate({ force: true, reason: 'calendar month changed' });
      }
    }
  }

  static async refreshAll(): Promise<void> {
    await Promise.all([...PlacesBasesView.activeViews].map(view => view.updateMapNow('settings changed')));
  }

  private static nextViewId(): number {
    PlacesBasesView.viewSequence += 1;

    return PlacesBasesView.viewSequence;
  }

  constructor(private readonly queryController: QueryController, scrollEl: HTMLElement, parameterScopes: Pick<VaultQueryService, 'openParameterScope'>, private readonly labelCaches = new PlaceLabelCaches()) {
    super(queryController);
    this.parameters = new BasesMapParameters(request => parameterScopes.openParameterScope(request), this);
    this.scrollEl = scrollEl;
    this.containerEl = scrollEl.createDiv({ cls: 'places-bases-container is-loading', attr: { tabIndex: '0' } });
    this.mapContainerEl = this.containerEl.createDiv({ cls: 'places-bases-map', attr: { tabIndex: '0' } });
    this.overlayService = new OverlayService(this.app, id => PlacesPlugin.getOverlayPreset(id));
  }

  override onload(): void {
    this.progress = this.addChild(new MapLoadingProgress(this.containerEl));
    PlacesBasesView.activeViews.add(this);
    this.logDebug('view loaded', { activeViews: PlacesBasesView.activeViews.size });

    this.tryStartEarlyViewport();
    if (!this.earlyViewportAttempted) {
      const win = this.mapContainerEl.ownerDocument.defaultView;
      if (win) {
        const frame = win.requestAnimationFrame(() => this.tryStartEarlyViewport());
        this.register(() => win.cancelAnimationFrame(frame));
      }
    }

    this.registerDomEvent(this.containerEl, 'contextmenu', (evt) => {
      evt.preventDefault();
      this.showContextMenu(evt);
    });
  }

  override onunload(): void {
    MapLoadingProgress.clear(this.containerEl);
    this.progress = undefined;
    this.preparedRows = undefined;
    window.clearTimeout(this.metadataTimer);
    this.renderGeneration++;
    this.templateError?.remove();
    this.parameters.clear();
    this.stopWatchingTemplate?.();
    PlacesBasesView.activeViews.delete(this);
    this.logDebug('view unloaded', { activeViews: PlacesBasesView.activeViews.size });

    if (this.renderTimer !== null) {
      window.clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }

    this.cleanupMap();
  }

  private onResizeDebounce = debounce(
    () => {
      this.mapContainerEl.setCssProps({
        '--places-map-height': this.mapHeight
      });
    },
    100,
    true
  );

  private tryStartEarlyViewport(): void {
    if (this.earlyViewportAttempted || this.renderGeneration !== 0 || !PlacesBasesView.activeViews.has(this)) return;
    const el = this.mapContainerEl;
    if (!this.config || !el.isConnected || !el.clientWidth || !el.clientHeight || !this.getBasesFilePath()) return;

    this.earlyViewportAttempted = true;
    void this.renderMapGuarded(true);
  }

  onResize(): void {
    this.tryStartEarlyViewport();
    this.onResizeDebounce();
  }

  public focus(): void {
    this.containerEl.focus({ preventScroll: true });
  }

  private captureRowChanges(): number {
    const entries = this.data?.data ?? [];
    let changed = Math.max(0, this.rowPaths.length - entries.length);

    for (let i = 0; i < entries.length; i++) {
      const { path, stat } = entries[i].file;

      if (this.rowPaths[i] === path && this.rowTimes[i] === stat.mtime) continue;
      this.rowPaths[i] = path;
      this.rowTimes[i] = stat.mtime;
      changed++;
    }

    this.rowPaths.length = this.rowTimes.length = entries.length;

    return changed;
  }

  private collectRawSettings(): Record<string, unknown> {
    const raw: Record<string, unknown> = {};

    for (const path of basesMapPaths) {
      const segments = path.split('.');
      const configured = readMapOption(this.config, path);
      const value = coerceViewOptionValue(path, configured);

      if (value === undefined || value === null || value === '') continue;

      let node = raw;

      for (const segment of segments.slice(0, -1)) {
        const child = node[segment];

        if (isRecord(child)) {
          node = child;
        } else {
          const created: Record<string, unknown> = {};

          node[segment] = created;
          node = created;
        }
      }

      node[segments[segments.length - 1]] = value;
    }

    for (const key of BASES_TEMPLATE_KEYS) {
      const value = this.readConfigValue(key);

      if (value !== undefined && value !== null && value !== '') raw[key] = value;
    }

    raw.width = '100%';

    return raw;
  }

  private readConfigValue(key: string): unknown {
    if (key === 'style') return providerStyle(this.config, selectedProvider(this.config)) ?? this.config.get(key);
    const value = readMapOption(this.config, key);

    return key === 'fromTemplate' ? collectTemplateNames({ fromTemplate: value }, { ignoreIncompleteWikiLinks: true }) : value;
  }

  private computeConfigSignature(): string {
    const configKeys = [...basesMapPaths, ...new Set(basesMapPaths.map(path => path.split('.')[0])), ...BASES_TEMPLATE_KEYS,
      'locationProperty', 'titleProperty', 'iconProperty'];

    return JSON.stringify(normalizeStableValue(configKeys.map(key => this.readConfigValue(key))));
  }

  public onDataUpdated(): void {
    this.perf.mark('data-updated', { entries: this.data?.data?.length ?? 0, mapExists: this.hasRenderedMap });
    this.containerEl.removeClass('is-loading');
    this.scheduleMapUpdate();
  }

  private scheduleMapUpdate(options: { force?: boolean; reason?: string; alreadyDebounced?: boolean } = {}): void {
    const changedRows = options.force ? 0 : this.captureRowChanges();
    const configSignature = this.computeConfigSignature();

    const formula = ['locationProperty', 'titleProperty', 'iconProperty']
      .some(key => this.config.getAsPropertyId(key)?.startsWith('formula.'));
    if (!options.force && !formula && changedRows === 0 && configSignature === this.lastConfigSignature) {
      this.logDebug('onDataUpdated skipped', {
        reason: 'signature unchanged',
        entries: this.data?.data?.length ?? 0,
        changedRows,
        configHash: hashString36(configSignature)
      });

      return;
    }

    const dataChanged = changedRows > 0;
    const configChanged = this.lastConfigSignature !== null && this.lastConfigSignature !== configSignature;
    const reason = options.reason ?? (this.lastConfigSignature === null
      ? 'initial'
      : [dataChanged ? 'data' : '', configChanged ? 'config' : ''].filter(Boolean).join('+') || 'manual');

    this.lastConfigSignature = configSignature;
    this.pendingRenderReason = reason;
    this.renderGeneration++;

    if (this.renderTimer !== null) {
      window.clearTimeout(this.renderTimer);
      this.logDebug('render timer coalesced', { reason });
    }

    const isolatedEdit = reason === 'data' && changedRows === 1 && this.renderTimer === null;
    const renderDelay = !this.hasRenderedMap || reason === 'initial' || options.alreadyDebounced
      ? 0 : isolatedEdit ? SINGLE_EDIT_DELAY_MS : BASES_RENDER_DEBOUNCE_MS;

    this.logDebug('render scheduled', {
      reason,
      delayMs: renderDelay,
      entries: this.data?.data?.length ?? 0,
      changedRows,
      configHash: hashString36(configSignature)
    });

    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null;
      window.clearTimeout(this.metadataTimer);
      this.metadataTimer = undefined;
      this.loadConfig();
      void this.renderMapGuarded();
    }, renderDelay);
  }

  private reportRenderError(error: unknown): void {
    this.templateError?.remove();

    if (error instanceof TemplateNotFoundError) {
      this.templateError = renderError(this.containerEl, { title: 'Template not found', message: error.message, retry: () => this.updateMapNow('manual refresh') });
      this.mapContainerEl.before(this.templateError);

      return;
    }

    this.lastConfigSignature = null;
    logger.error('Error rendering map', error);
    this.cleanupMap();
    renderMapSurfaceError(this.mapContainerEl, {
      icon: '⚠️',
      title: 'Error rendering map',
      retry: () => this.updateMapNow('manual refresh'),
      message: getErrorMessage(error)
    });
    this.mountParameters();
  }

  private async renderMapGuarded(previewOnly = false): Promise<void> {
    const generation = this.renderGeneration;

    try {
      if (!previewOnly && this.openingViewport) {
        await this.openingViewport.catch(() => false);
        if (generation !== this.renderGeneration) return;
      }
      await this.renderMap(previewOnly);
    } catch (error) {
      if (generation === this.renderGeneration) this.reportRenderError(error);
    }
  }

  private async renderMap(previewOnly = false): Promise<void> {
    const progress = this.progress ?? this.addChild(new MapLoadingProgress(this.containerEl));

    if (!previewOnly) this.progress = undefined;
    let keepForData = false;

    try {
      await this.renderMapContent(previewOnly, progress);
      keepForData = previewOnly && this.progress === progress;
    } finally {
      if (!keepForData) {
        if (this.progress === progress) this.progress = undefined;
        progress.remove();
        this.removeChild(progress);
      }
    }
  }

  private async updateMapNow(reason: string): Promise<void> {
    this.labelCaches.clear();
    const configSignature = this.computeConfigSignature();

    this.lastConfigSignature = configSignature;
    this.pendingRenderReason = reason;

    if (this.renderTimer !== null) {
      window.clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }

    this.loadConfig();
    this.renderGeneration++;

    await this.renderMapGuarded();
  }

  private loadConfig(): void {
    this.propertyMappings = {
      location: "Location",
      icon: "icon",
      title: "",
      locationId: this.config.getAsPropertyId('locationProperty'),
      iconId: this.config.getAsPropertyId('iconProperty'),
      titleId: this.config.getAsPropertyId('titleProperty')
    };
  }

  private async resolveViewSettings(previewOnly = false): Promise<ParsedCodeBlock> {
    const generation = this.renderGeneration;
    const block = { settings: this.collectRawSettings() };
    const sourcePath = this.getBasesFilePath() ?? '';
    const defaultTemplate = PlacesPlugin.settings.defaultTemplate;

    this.stopWatchingTemplate = PlacesPlugin.templateNotes?.watch(this, block.settings, sourcePath, defaultTemplate, () => {
      this.labelCaches.clear();
      this.scheduleMapUpdate({ force: true, reason: 'template changed' });
    });
    const warnings = await applyBlockTemplates(block, sourcePath, PlacesPlugin.templateNotes, defaultTemplate).catch(error => {
      if (generation === this.renderGeneration) this.parameters.clear();

      throw error;
    });

    if (generation !== this.renderGeneration) return block;
    let settings = block.settings;

    const provider = PlacesPlugin.resolveMapProvider(typeof settings.mapProvider === 'string' ? settings.mapProvider : undefined);

    if (!this.config.get('mapProvider')) inheritedProviders.set(this.config, provider);
    const style = providerStyle(this.config, provider);

    if (style === '') delete settings.style;
    else if (typeof style === 'string') settings.style = style;

    if (settings.queryParameters) {
      if (previewOnly) return block;
      settings = await this.parameters.apply(settings, this.getBasesFilePath() ?? this.getViewportStateSourcePath(), () => { void this.updateMapNow('parameter changed'); });
    } else {
      this.parameters.clear();
    }

    const debug = parseDebugModes(settings.debug);

    if (debug.settings) for (const warning of warnings) logger.debug('template setting', warning);
    if (settings.debug !== undefined) settings.debug = debug.overlay;

    this.templateWarnings = warnings;
    return { ...block, settings };
  }

  private runtime(mapSource: BasesPlanInput['mapSource']) {
    return {
      perf: this.perf, surfaceKind: 'bases-view' as const, source: mapSource,
      onPlaceAction: (place: MapPlace, actionId: string) => handleSearchResultAction(place, actionId, mapSource.path),
    };
  }

  private buildPlan({ mapSource, presetRequests, ...input }: BasesPlanInput) {
    return buildMapSurfacePlan({ ...this.runtime(mapSource), ...input, overlayPresetRequests: presetRequests });
  }

  private async openPreview(provider: IMapBlockProcessor | null, resolved: ResolvedMapSettings, camera: MapCameraIntent,
    mapSource: BasesPlanInput['mapSource'], generation: number, bounds?: PlacesBoundingBox): Promise<boolean> {
    const preview = buildLoadingMapPlan({ ...this.runtime(mapSource), resolved, camera, initialBounds: bounds?.getLngLatBounds() });
    const surface = await this.applyPlan(provider, preview, generation);

    if (generation !== this.renderGeneration || !surface) return false;
    this.mountParameters();
    return true;
  }

  private async renderMapContent(previewOnly: boolean, progress: MapLoadingProgress): Promise<void> {
    const myGeneration = this.renderGeneration;

    if (!previewOnly && !this.data) {
      logger.warn('No data available for map rendering');

      return;
    }

    const block = await this.resolveViewSettings(previewOnly);
    const rawSettings = block.settings;

    if (myGeneration !== this.renderGeneration || (previewOnly && rawSettings.queryParameters)) return;
    this.templateError?.remove();
    this.templateError = undefined;
    const { blockPatch, providerName } = resolveMapInput(block);

    this.mapProvider = providerName;

    const entries = previewOnly ? [] : this.data.data ?? [];
    if (!previewOnly) this.sourceFiles = new WeakSet(entries.map(entry => entry.file));
    const provider = PlacesPlugin.getMapProvider(this.mapProvider) ?? null;
    const mapSource = { path: this.getViewportStateSourcePath(), lineStart: 0 };
    const settingsOptions = { providerName: this.mapProvider, rawBlockSettings: rawSettings, blockPatch, warnings: [...this.templateWarnings] };
    let initial = resolveMapSettings({ ...settingsOptions, placeCount: entries.length });
    const local = (key: string) => {
      const value = readMapOption(this.config, key);

      return value != null && value !== '';
    };

    inheritedOptions.set(this.config, {
      trackColorBy: local('track.colorBy') ? undefined : initial.config.trackColorBy,
      trackLabelsVisibility: local('track.labels.visibility') ? undefined : initial.config.trackLabelsVisibility,
      heatmapLayer: local('heatmapLayer') ? undefined : initial.config.heatmapLayer,
      clusterStyle: local('clusterStyle') ? undefined : initial.config.clusterStyle,
      clusterThreshold: local('clusterThreshold') ? undefined : blockPatch.clusterThreshold,
      markerRenderer: local('markerRenderer') ? undefined : initial.config.markerRenderer,
    });
    const blockSettings = preparationSettings(initial, blockPatch);
    const camera = dataCamera(initial.config, mapSource);
    this.mapHeight = initial.config.height;
    this.mapContainerEl.setCssProps({ '--places-map-height': this.mapHeight });

    const needsPreview = !blockSettings.heatmapLayer &&
      (this.needsFullRender || this.currentMapProcessor !== provider || !getMapSurfaceController(this.mapContainerEl));
    const fixedCamera = camera.kind === 'explicit' && camera.center !== undefined && camera.zoom !== undefined;
    if (previewOnly) {
      if (needsPreview && fixedCamera && provider) {
        this.openingViewport = this.openPreview(provider, initial, camera, mapSource, myGeneration);
        try {
          await this.openingViewport;
        } finally {
          this.openingViewport = undefined;
        }
      }
      return;
    }

    const previewBounds = needsPreview && !fixedCamera ? new PlacesBoundingBox() : undefined;
    if (needsPreview && fixedCamera && entries.length > 0) {
      if (!await this.openPreview(provider, initial, camera, mapSource, myGeneration)) return;
    }

    const month = new Date().getMonth() + 1;
    const canReuse = !blockSettings.heatmapLayer && !blockSettings.labelTemplate
      && !blockSettings.iconImage && !blockSettings.iconRotation;
    const next = canReuse ? new BasesPreparedRows(JSON.stringify([rawSettings, this.mapProvider, month,
      initial.config.markerIconRules, initial.config.waypointIconMappings, PlacesPlugin.settings.defaultMarkerIcon, PlacesPlugin.settings.defaultIconStyles, PlacesPlugin.settings.defaultLabelStyles, PlacesPlugin.settings.waypointLabelTemplate])) : undefined;
    const previous = next && this.pendingRenderReason === 'data' && this.preparedRows?.settingsKey === next.settingsKey
      ? this.preparedRows : undefined;
    progress.setPhase({ kind: 'reading-entries' });
    const changed: MapPlace[] = [];
    const places = await this.perf.measureAsync('convert-entries', () => BasesDataAdapter.convertToMapPlaces(entries, this.app, this.propertyMappings, {
      previewBounds, previous, next, fresh: previous ? changed : undefined,
      isCanceled: () => myGeneration !== this.renderGeneration,
      onTiming: timing => this.perf.mark('conversion-profile', timing),
    }));

    if (myGeneration !== this.renderGeneration) return;
    this.perf.mark('render-started', { rows: this.data.data?.length ?? 0, places: places.length, reason: this.pendingRenderReason });
    this.logDebug('render started', {
      generation: myGeneration,
      reason: this.pendingRenderReason,
      rows: this.data.data?.length ?? 0,
      places: places.length,
      provider: this.mapProvider
    });

    if (places.length !== entries.length) initial = withPlaceCount(initial, places.length);
    const pending = previous ? changed : places;

    this.calendarMonth = usesCalendarRules(blockSettings, places) ? month : undefined;
    const preparePlaces = places.length > 0 && !blockSettings.heatmapLayer;
    const useTiles = preparePlaces && initial.config.markerRenderer === 'tiled';

    if (preparePlaces && previewBounds) {
      const visibility = resolveTrackVisibility({ places, settings: initial.config, clusteringEnabled: initial.clusteringEnabled });

      for (const { place, showOnLoad } of visibility.placeStates) {
        if (showOnLoad && place.overlay) previewBounds.extend(PlacesBoundingBox.fromImmutableGeoJSON(place.overlay.geojson));
      }
    }

    if (preparePlaces && previewBounds?.isValid()) {
      if (!await this.openPreview(provider, initial, camera, mapSource, myGeneration, previewBounds)) return;
    }

    let resolved = initial;
    let labelErrors: MapContentError[] = [];

    if (preparePlaces) {
      const perf = createPerformanceMonitor('bases-prepare', { places: places.length, provider: this.mapProvider }, { enabled: PlacesPlugin.settings.developerMode });
      progress.setPhase({ kind: 'building', progress: { current: 0, total: places.length } });
      const labelOutcomes = new WeakMap<MapPlace, PlaceLabelOutcome>();
      const lifecycle = ensureMapSurfaceLifecycle(this.mapContainerEl);
      const prepared = await preparePlaceRows(places, pending, { ...blockSettings }, {
        ...settingsOptions, month, labelCaches: this.labelCaches, labelOutcomes, batchSettings: initial,
        tiled: useTiles, selfNoteMap: false, perf, summaryMonitor: this.perf,
        isCanceled: () => myGeneration !== this.renderGeneration,
        mapLoaded: () => lifecycle.getState().phase === 'loaded',
        onProgress: (current, total) => progress.setPhase({ kind: 'building', progress: { current, total } }),
      });

      if (!prepared || myGeneration !== this.renderGeneration) return;
      resolved = prepared.resolvedSettings;
      labelErrors = (summarizeLabelOutcomes(places, blockSettings, labelOutcomes)?.errors ?? []).map(e => ({ path: e.filePath || e.placeName, error: e.message, type: 'Label Template' }));
    }

    progress.setPhase({ kind: 'map' });
    const planPerf = createPerformanceMonitor('bases-plan', { places: places.length, provider: this.mapProvider }, { enabled: PlacesPlugin.settings.developerMode });
    const points = useTiles
      ? tilePreparedMarkers(places, resolved.config, this.labelCaches) : { places, overlays: [] };
    const built = planPerf.measure('build-plan', () => this.buildPlan({ ...points, resolved, camera, mapSource }));

    built.errors.push(...configurationErrors(resolved), ...labelErrors);
    const surface = await this.applyPlan(provider, built.plan, myGeneration);

    if (myGeneration !== this.renderGeneration) return;
    this.mountParameters();
    if (!surface) return;
    this.preparedRows = next;
    renderMapContentErrors(this.containerEl, built.errors, CONFIG_ERRORS_CLASS, () => this.updateMapNow('manual refresh'));

    if (rawSettings.overlays) {
      void loadSurfaceOverlays({
        sourcePath: this.getBasesFilePath() ?? '',
        host: this.containerEl, container: this.mapContainerEl, service: this.overlayService,
        overlays: rawSettings.overlays, waypointLabelTemplate: resolved.config.waypointLabelTemplate, waypointIconMappings: resolved.config.waypointIconMappings,
        isStale: () => myGeneration !== this.renderGeneration,
        buildPlan: ({ overlays, presetRequests }) => this.buildPlan({ places: points.places, resolved, camera, mapSource, overlays: [...points.overlays, ...overlays], presetRequests }).plan,
      });
    }
  }

  private mountParameters(): void {
    this.parameters.mount(this.containerEl, this.mapContainerEl, this.currentMapProcessor);
  }

  private async applyPlan(provider: IMapBlockProcessor | null, plan: MapRenderPlan, myGeneration: number): Promise<MapSurfaceController | null> {
    const configSignature = this.computeConfigSignature();
    const existing = this.needsFullRender ? undefined : getMapSurfaceController(this.mapContainerEl);

    if (existing && provider && this.currentMapProcessor === provider) {
      this.logDebug('plan handed to surface controller', {
        reason: this.pendingRenderReason,
        places: plan.places.length,
        configHash: hashString36(configSignature),
        planHash: hashString36(plan.signature),
      });
      const runtime = { ...plan.runtime, isStale: () => myGeneration !== this.renderGeneration };

      existing.setPlan({ ...plan, runtime }, { source: 'bases-update' });
      await existing.reconcile();
      if (myGeneration === this.renderGeneration) this.hasRenderedMap = true;

      return existing;
    }

    this.logDebug('full render', {
      reason: this.pendingRenderReason,
      provider: this.mapProvider,
      places: plan.places.length,
      configHash: hashString36(configSignature),
      planHash: hashString36(plan.signature),
    });

    this.needsFullRender = false;
    this.cleanupMap();
    this.currentMapProcessor = provider;

    const surface = await renderMapSurface({
      host: this.containerEl,
      mapContainer: this.mapContainerEl,
      providerName: this.mapProvider,
      height: plan.config.height,
      registerCleanup: false,
      renderPlan: plan,
      onRerenderRequested: reason => {
        this.needsFullRender = true;
        this.scheduleMapUpdate({ force: true, reason: `rebuild: ${reason}` });

        return Promise.resolve();
      },
      chrome: { onRefresh: () => this.updateMapNow('manual refresh') },
    });

    if (!surface.rendered || !surface.controller) {
      this.lastConfigSignature = null;

      return null;
    }

    if (myGeneration !== this.renderGeneration) return null;
    this.hasRenderedMap = true;
    this.logDebug('full render complete', {
      provider: this.mapProvider,
      places: plan.places.length,
      configHash: hashString36(configSignature),
      planHash: hashString36(plan.signature),
    });

    return surface.controller;
  }

  private logDebug(message: string, details?: Record<string, unknown>): void {
    logger.debug(`${message}`, {
      viewId: this.viewId,
      activeViews: PlacesBasesView.activeViews.size,
      ...(details ?? {}),
    });
  }

  private cleanupMap(): void {
    cleanupMapContainer(this.mapContainerEl);
    this.currentMapProcessor = null;

    for (const className of [CONFIG_ERRORS_CLASS, OVERLAY_ERRORS_CLASS]) {
      renderMapContentErrors(this.containerEl, [], className);
    }

    this.mapContainerEl.empty();
  }

  private getViewportStateSourcePath(): string {
    const basesPath = this.getBasesFilePath();
    const viewName = this.config?.name || 'places-map';

    return ['bases', basesPath ?? this.getDataSignatureFallback(), viewName].join(':');
  }

  private getBasesFilePath(): string | null {
    const controller = this.queryController;
    const query = 'query' in controller && isRecord(controller.query) ? controller.query : undefined;
    const candidates = [
      this.readPath(query?.file),
      this.readString('sourcePath' in controller ? controller.sourcePath : undefined),
      this.app.workspace.getActiveFile()?.path ?? null,
      this.scrollEl.closest('[data-path]')?.getAttribute('data-path') ?? null
    ];

    return candidates.find((path): path is string => Boolean(path)) ?? null;
  }

  private readPath(value: unknown): string | null {
    if (value && typeof value === 'object' && 'path' in value) {
      return this.readString((value as { path?: unknown }).path);
    }

    return null;
  }

  private readString(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value : null;
  }

  private getDataSignatureFallback(): string {
    const paths = (this.data?.data ?? [])
      .map(entry => entry.file?.path)
      .filter((path): path is string => Boolean(path))
      .sort()
      .join('|');

    return paths ? ['query', paths].join(':') : 'unknown';
  }

  private showContextMenu(evt: MouseEvent): void {
    Menu.forEvent(evt);
  }

  static getViewOptions(config: ViewConfig, providers: ViewProviders): BasesAllOptions[] {
    const { text, dropdown, style, withCustom } = viewControls(config);
    const selected = () => selectedProvider(config);
    const maps = new Set([...providers.maps, selected(), PlacesPlugin.resolveMapProvider()]);
    const styles = [...maps].flatMap(provider => style(provider, providers.styles(provider), selected));

    const inherited = () => inheritedOptions.get(config);
    const value = (key: string) => {
      const current = readMapOption(config, key);

      return current === '' ? undefined : current;
    };
    const colorBy = () => value('track.colorBy') ?? inherited()?.trackColorBy;
    const roles = () => {
      const positions = value('track.labels.visibility');

      return parsePathLabelRoles(typeof positions === 'string' ? positions : inherited()?.trackLabelsVisibility);
    };
    const hidePalette = () => {
      const defaults = inherited();
      const layer = value('heatmapLayer') ?? defaults?.heatmapLayer;

      if (parseBoolean(layer, false)) return false;
      const appearance = value('clusterStyle') ?? defaults?.clusterStyle ?? PlacesPlugin.settings.clusterStyle;
      const threshold = value('clusterThreshold') ?? defaults?.clusterThreshold;
      const tiled = (value('markerRenderer') ?? defaults?.markerRenderer) === 'tiled';
      const globalThreshold = Platform.isMobile ? PlacesPlugin.settings.clusterThresholdMobile : PlacesPlugin.settings.clusterThresholdDesktop;
      const fallback = tiled ? 0 : PlacesPlugin.getMapProviderDefaults(selected()).clusterThreshold ?? globalThreshold;

      return appearance !== 'heatmap' || !(Number(threshold ?? fallback) >= 1);
    };

    return [
      {
        displayName: 'Map',
        type: 'group',
        items: [
          {
            displayName: 'Use default template',
            type: 'toggle',
            key: 'useDefaultTemplate',
            default: true,
          },
          text('From template', 'fromTemplate'),
          dropdown('Map provider', 'mapProvider', providers.maps),
          ...styles,
          text('Height', 'height', DEFAULT_MAP_HEIGHT),
          text('Initial center', 'initialCenter'),
          text('Initial zoom', 'initialZoom'),
          text('Minimum zoom', 'minZoom'),
          {
            displayName: 'Map diagnostics',
            type: 'dropdown',
            key: 'debug',
            default: 'false',
            options: { false: 'Off', context: 'Context menu', true: 'Live overlay' },
          },
        ]
      },
      {
        displayName: 'Map controls',
        type: 'group',
        items: MAP_CONTROLS.map(({ label, name }) => ({
          displayName: label, type: 'dropdown' as const, key: `mapControls.${name}`,
          default: '', options: { '': '', true: 'Show', false: 'Hide' },
        })),
      },
      {
        displayName: 'Markers',
        type: 'group',
        items: [
          dropdown('Marker renderer', 'markerRenderer', MARKER_RENDERERS),
          text('Marker icon rules', 'markerIconRules'),
          text('Waypoint icons', 'waypointIconMappings'),
          text('Icon styles', 'iconStyles'),
          text('Icon rotation', 'iconRotation'),
        ]
      },
      {
        displayName: 'Labels',
        type: 'group',
        items: [
          {
            displayName: 'Show labels',
            type: 'toggle',
            key: 'showLabels',
            default: true,
          },
          text('Marker label template', 'labelTemplate'),
          text('Label styles', 'labelStyles'),
          dropdown('Track label positions', 'track.labels.visibility', ['all', 'none', 'start', 'midpoint', 'end', 'start, midpoint', 'start, end', 'midpoint, end']),
          { ...text('Track start label', 'track.labels.start'), shouldHide: () => !roles().has('start') },
          { ...text('Track midpoint label', 'track.labels.midpoint'), shouldHide: () => !roles().has('mid') },
          { ...text('Track end label', 'track.labels.end'), shouldHide: () => !roles().has('end') },
        ]
      },
      {
        displayName: 'Clustering and heatmaps',
        type: 'group',
        items: [
          text('Cluster threshold', 'clusterThreshold'),
          {
            displayName: 'Cluster GeoJSON overlays',
            type: 'toggle',
            key: 'clusterGeoJsonOverlays',
          },
          dropdown('Cluster appearance', 'clusterStyle', ['circles', 'heatmap']),
          {
            displayName: 'Heatmap layer',
            type: 'toggle',
            key: 'heatmapLayer',
            default: false,
          },
          { ...text('Heatmap color scheme', 'heatmapColorScheme'), shouldHide: hidePalette },
        ]
      },
      {
        displayName: 'Map layers',
        type: 'group',
        items: [
          text('Overlays', 'overlays'),
          {
            displayName: 'POI discovery',
            type: 'toggle',
            key: 'poiDiscovery',
            default: PlacesPlugin.settings.poiDiscovery,
          },
          text('POI filter patterns', 'poiFilterPatterns'),
          text('Vector map label renames', 'vectorLabelRenames'),
        ]
      },
      {
        displayName: 'Terrain and perspective',
        type: 'group',
        items: [
          {
            displayName: 'Allow map tilt',
            type: 'toggle',
            key: 'pitch',
            default: false,
          },
          ...withCustom(dropdown('Terrain provider', 'terrain.provider', providers.terrain), 'Terrain tile URL', 'customTerrainUrl'),
          text('Exaggeration', 'terrain.exaggeration'),
          text('Color relief opacity', 'terrain.colorRelief.opacity'),
        ]
      },
      {
        displayName: 'Tracks',
        type: 'group',
        items: [
          dropdown('Default track visibility', 'track.defaultVisibility', ['hidden', 'visible']),
          dropdown('Color tracks by', 'track.colorBy', TRACK_COLOR_BY_MODES),
          { ...text('Grade window', 'track.gradeWindow', DEFAULT_SETTINGS.gradeWindow), shouldHide: () => colorBy() !== 'grade' },
          { ...dropdown('Color legend', 'legend', ['hidden', 'top', 'bottom']), shouldHide: () => colorBy() !== 'grade' && colorBy() !== 'elevation' },
          text('Direction arrows', 'track.directionArrows'),
          {
            displayName: 'Track outline',
            type: 'toggle',
            key: 'track.outline',
            default: false,
          },
        ]
      },
      {
        displayName: 'Property mappings',
        type: 'group',
        items: [
          {
            displayName: 'Location property',
            type: 'property',
            key: 'locationProperty',
            default: 'Location',
          },
          {
            displayName: 'Title property',
            type: 'property',
            key: 'titleProperty',
            default: '',
          },
          {
            displayName: 'Icon property',
            type: 'property',
            key: 'iconProperty',
            default: 'icon',
          },
        ]
      },
    ];
  }
}

export function coerceViewOptionValue(path: string, value: unknown): unknown {
  if (path === 'height' && typeof value === 'number') return `${value}px`;
  if (path === 'track.directionArrows' && typeof value === 'boolean') return value ? 1 : 0;
  if (path === 'initialCenter' && Array.isArray(value) && value.length >= 2) return `${String(value[0])},${String(value[1])}`;

  return value;
}
