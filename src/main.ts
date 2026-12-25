import type { ExtensionBlockInput } from 'places-shared/settings';
import { normalizeExtensionSettings } from './settings/ExtensionSettingsValues';
import { formatMetersInSystem, meters } from "places-shared/units";
import { trackPreparation } from './services/TrackPreparationWorker';
import { logger as rootLogger, clamp, isRecord, loggedRequestUrl, createPerformanceMonitor } from "places-shared/utils";
import { applyExtensionDefaults, extensionOverrides, loadSettings, mergePendingSettingsChanges, settingsJson, settingsOverrides } from './settings/SyncedSettings';
import { isSettingKey, LINE_LIST_KEYS } from './settings/SettingKeys';
import { installPlacesGlobalErrorCapture } from "./services/GlobalErrorCapture";
import { checkForRelease } from "obsidian-update-notice";
import { CodeBlockReader, DEFAULT_SPEED_WINDOW, parseInitialZoom, parseMetricWindow } from "places-shared/settings";
import { applyBlockWidth, previewCallers } from "places-shared/obsidian/ui";
import { setSpeedWindow } from 'places/core';
import { normalizeConsoleLogLevel } from 'obsidian-debug-logger';
import { App, Editor, Events, MarkdownView, MarkdownPostProcessorContext, Notice, Plugin, addIcon, Platform, requestUrl, setIcon } from "obsidian";
import { createPlacesCompletionExtension } from "./editor/PlacesCompletionExtension";
import { placesHighlightPlugin } from "./editor/PlacesHighlightExtension";
import { getVaultQueryAPI, VAULTQUERY_API_READY_EVENT } from 'vaultquery/api';
import type { IVaultQueryAPI } from 'vaultquery/api';
import { placesIndentExtension } from "./editor/PlacesIndentExtension";
import { AggregatorApiService } from "./places-services/AggregatorApiService";
import { configureOverlayDecodeCache } from "./services/OverlayDecodeCache";
import { configureMarkerIconRules, configureWaypointIconMappings, resolveTerrainRuntime, type PopupRenderer, type TerrainRuntime } from "places-shared/map";
import { TileCache } from "places-shared/obsidian/map";
import { IPlacesPluginSettings, DEFAULT_SETTINGS, isPopupRendererId, type IPlacesExtensionHostSettings } from "places-shared/settings";
import { API_USAGE_SERVICES, IPlacesService, IMapBlockProcessor, IElevationService, type ElevationProfile, ITrackMatchService, type ApiUsageOrigin, type RouteOverlayService, type ISnapService, type ITerrainDemProvider } from "places-shared/services";
import { type IPlacesHostServices, PLACES_EXTENSION_READY_EVENT, PLACES_EXTENSION_UNLOADED_EVENT, PLACES_EXTENSION_API_VERSION, type IPlacePluginExtension, type IPlacePluginExtensionExports, type ImageAlignmentProcessor, type PlaceProviderExport, type PlaceExtensionReadyEvent, type PlaceExtensionUnloadedEvent, type ExtensionSettingsGroup, type ExtensionBlockIndexDependencies } from "places-shared/obsidian/services";
import { ServiceRegistry } from "./services/ServiceRegistry";
import { PluginDiscoveryService } from "./services/PluginDiscoveryService";
import type { Place } from "places-shared/place";
import { SessionCacheStorage } from "./services/ServiceCache";
import { renderError, getErrorMessage, configureElementFactory, configureRequestLogging, configureUrlRequester, setOverlayCompressionLevel } from "places-shared/utils";
import { canOpenDevicePaths, configureResourceUrls, obsidianElementFactory } from "places-shared/obsidian/utils";
import { setDevicePathsOpenable } from "places-shared/map";
import { configureHostPrimitives } from "places-shared/services";
import { DebugLogFile } from "./services/DebugLogFile";
import { initOverlayCompression } from "places-shared/compression";
import { PlacesSettingsTab } from "./PlacesSettingsTab";
import { placeDetailsPopupRenderer } from "./popup/PlaceDetailsPopupRenderer";
import { createImagePopupRenderer } from "./popup/ImagePopupRenderer";
import { readKnapTemplateFile } from "places-shared/obsidian/services";
import { createKnapPopupRenderer } from "./popups/KnapPopupRenderer";
import type { OverlayPreset } from "places-shared/overlay";
import { PlaceDataService } from "./services/PlaceDataService";
import { TrackDataService } from "./services/TrackDataService";
import { OverlayService } from "./services/OverlayService";
import { PlacesTrackingDecorator } from "./places-services/PlacesTrackingDecorator";
import { PlacesCachingDecorator } from "./places-services/PlacesCachingDecorator";
import { ElevationTrackingDecorator } from "./elevation-services/ElevationTrackingDecorator";
import { ElevationCachingDecorator } from "./elevation-services/ElevationCachingDecorator";
import { OverlayImportService } from 'places/core';
import { DragDropHandler } from "./DragDropHandler";
import { PlacesChartBlockProcessor } from "./code-block-processor/PlacesChartBlockProcessor";
import { SimilarTracksBlockProcessor } from "./code-block-processor/SimilarTracksBlockProcessor";
import { CompareTracksBlockProcessor } from "./code-block-processor/CompareTracksBlockProcessor";
import { registerNoteMapView } from './views/NoteMapView';
import { PlacesCodeBlockProcessor } from "./code-block-processor/PlacesCodeBlockProcessor";
import { PlacesHelpCodeBlockProcessor } from "./code-block-processor/PlacesHelpCodeBlockProcessor";
import { HeatmapBlockProcessor } from "./code-block-processor/HeatmapBlockProcessor";
import { BlockParameterSupport } from "./services/BlockParameters";
import { readNoteProperties } from './services/NoteProperties';
import { recordSourcePathCreation } from './services/SourcePathRenames';
import { CodeBlockStartup } from './services/CodeBlockStartup';
import { PlacesReferenceCodeBlockProcessor } from "./code-block-processor/PlacesReferenceCodeBlockProcessor";
import { CodeBlockRegistry, MAIN_PLUGIN_DEFINITIONS, MAIN_PLUGIN_HIGHLIGHT_CONFIGS } from "./services/CodeBlockRegistry";
import { withHostCapabilities } from "./services/MapSurfacePlan";
import { renderMapSurface } from "./services/MapSurfaceRenderer";
import { cleanupMapContainer } from "./services/MapSurfaceCleanup";
import { getMapSurfaceController, retryMapSurfacesWaitingForProvider } from "./services/MapSurfaceControllers";
import { PlacesBasesView } from "./bases/PlacesBasesView";
import { PlaceLabelCaches } from './services/LabelResultCache';
import { VaultQueryService } from "./services/VaultQueryService";
import { MapRefreshService } from "./services/MapRefreshService";
import { ExtensionReloadScheduler } from "./services/ExtensionReloadScheduler";
import { parseCoordinate, type Coordinate } from "places-shared/geo";
import { resolveMapSettings } from "./services/MapSettingsResolver";
import { TemplateNoteService } from "./services/TemplateNoteService";
import { PlaceNoteCreationService } from "./services/PlaceNoteCreationService";
import { TemplateRenameQueue } from "./services/TemplateReferenceRenamer";
import { parseExtensionBlock } from "./code-block-processor/ExtensionBlockSource";
import { registerRefreshableCodeBlock, createOwnNoteEditRefreshGuard, createTrackFileRefreshGuard } from "./code-block-processor/RefreshableCodeBlock";
import { RouteOverlayGenerator } from "./services/RouteOverlayGenerator";
import { blockSyntaxErrorOptions } from "./code-block-processor/BlockSyntaxErrorOptions";
import { BlockSyntaxError } from "places-shared/settings";
import { optionalStringSetting, parseCodeBlock } from 'places/core';
import { RouteOverlayCachingDecorator } from 'places/core';
import { RouteOverlayCacheData } from './services/RouteOverlayCacheData';
import { RouteOverlayTrackingDecorator } from "./services/RouteOverlayTrackingDecorator";
import { SnapTrackingDecorator } from "./services/SnapTrackingDecorator";
import { TrackMatchTrackingDecorator } from "./services/TrackMatchTrackingDecorator";
import { ApiUsageStore } from "./places-services/ApiUsageStore";
import { OriginScopedServices } from "./services/OriginScopedServices";

import { CliController } from "./controllers/CliController";
import { CommandRegistrar } from "./controllers/CommandRegistrar";
import { TrackImportController } from "./controllers/TrackImportController";
import { PlaceNoteController } from "./controllers/PlaceNoteController";
import { ReverseGeocodeController } from "./controllers/ReverseGeocodeController";
import { SnapBlockProcessor } from "./code-block-processor/SnapBlockProcessor";
import { getSharedSelection, publishSharedSelection, subscribeSharedSelection } from "./services/SharedSelectionStore";
import { BlockParameterScopes } from "./services/ParameterScopes";
import { ParameterExtensionRegistration } from "./ui/ParameterExtensions";
import { toProviderStyles, type ProviderStyle } from "./services/ProviderStyles";
import { ElevationBlockProcessor } from "./code-block-processor/ElevationBlockProcessor";

import 'obsidian-file-view/styles.css';
import "./styles.css";
import { TrackFileMap } from "./views/TrackFileMap";
import { registerFileView } from "obsidian-file-view/pane";
import { FILE_VIEWERS } from "./views/FileViewers";
import { PmtilesFileView } from "./views/PmtilesFileView";
import { FitFileView, TrackTextFileView } from "./views/TrackFileViews";
import "places-shared/block-styles.css";
import "places-shared/error-styles.css";
import "places-shared/loading-styles.css";
import "places-shared/settings-trace-styles.css";
import "places-shared/marker-styles.css";
import "places-shared/popup-styles.css";
import "places-shared/search-styles.css";
import "places-shared/waypoint-styles.css";
import "places-shared/button-styles.css";
import "places-shared/device-position-styles.css";
import "places-shared/track-position-styles.css";
import "./generated-help/styles.generated.css";

const logger = {
  refresh: rootLogger.scope('Refresh'),
  protocol: rootLogger.scope('Protocol'),
  elevation: rootLogger.scope('Elevation'),
  tracks: rootLogger.scope('Tracks'),
  export: rootLogger.scope('Export'),
  import: rootLogger.scope('Import'),
  settings: rootLogger.scope('Settings'),
  extensions: rootLogger.scope('Extensions'),
};

function isExtensionReadyEvent(value: unknown): value is PlaceExtensionReadyEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as Partial<PlaceExtensionReadyEvent>;

  return typeof event.pluginId === 'string'
    && event.pluginId.startsWith('places-')
    && typeof event.extension?.getPlaceExports === 'function';
}

function isExtensionUnloadedEvent(value: unknown): value is PlaceExtensionUnloadedEvent {
  return Boolean(value && typeof value === 'object'
    && typeof (value as Partial<PlaceExtensionUnloadedEvent>).pluginId === 'string'
    && (value as Partial<PlaceExtensionUnloadedEvent>).pluginId?.startsWith('places-'));
}

function extensionHostSettings(settings: IPlacesPluginSettings): IPlacesExtensionHostSettings {
  return Object.freeze({
    units: settings.units,
    developerMode: settings.developerMode,
    poiFilterPatterns: Object.freeze([...settings.poiFilterPatterns]),
  });
}

export default class PlacesPlugin extends Plugin {
  private readonly basesLabelCaches = new PlaceLabelCaches();
  private parameterScopes!: BlockParameterScopes;
  private debugLogFile: DebugLogFile | null = null;
  private settingsUnreadable = false;
  private settingsIo: Promise<void> = Promise.resolve();
  private settingsBaseline?: IPlacesPluginSettings;
  private settingsFileSeen = false;
  private settingsTab: PlacesSettingsTab | null = null;
  private static _settings: IPlacesPluginSettings;
  private static _instance: PlacesPlugin;
  private static apiStatsSaveTimer: number | null = null;
  private static apiStatsDirty = false;
  private static readonly API_STATS_SAVE_DEBOUNCE_MS = 60000;

  static getSqlHighlighter(): Pick<IVaultQueryAPI, 'highlightSql'> | undefined {
    const app = PlacesPlugin._instance?.app;

    return (app && getVaultQueryAPI(app)) || undefined;
  }

  static get settings(): IPlacesPluginSettings {
    return PlacesPlugin._settings;
  }

  static async saveSettings(): Promise<void> {
    await PlacesPlugin._instance.persistSettings(true);
  }

  private async applyRuntimeSettings(): Promise<void> {
    PlacesPlugin.configureTileCache();
    PlacesPlugin.configureOverlayDecodeCache();
    configureMarkerIconRules(PlacesPlugin._settings.markerIconRules, PlacesPlugin._settings.defaultMarkerIcon);
    configureWaypointIconMappings(PlacesPlugin._settings.waypointIconMappings);
    rootLogger.configure(PlacesPlugin._settings.consoleLogLevel);
    configureRequestLogging(PlacesPlugin._settings.developerMode);
    setOverlayCompressionLevel(PlacesPlugin._settings.overlayCompressionLevel);
    PlacesPlugin.applyMetricWindowSettings();

    await this.applyDebugLogFileSetting();
  }

  static async savePluginData(): Promise<void> {
    await PlacesPlugin._instance.persistSettings(false);
  }

  private async persistSettings(applyRuntime: boolean): Promise<void> {
    let changed = false;
    let changedExtensions: string[] = [];

    await this.withSettingsIo(async () => {
      const next = await this.readLatestSettings(!this.settingsUnreadable);

      if (!next) {
        if (applyRuntime) {
          const message = 'Places could not save changes because data.json could not be read. Retry after the file is readable.';

          new Notice(message);

          throw new Error(message);
        }

        return;
      }

      const previousIcon = this.settingsBaseline?.defaultMarkerIcon;

      ({ changed, changedExtensions } = this.adoptSettings(next));
      changed ||= previousIcon !== PlacesPlugin.settings.defaultMarkerIcon;
      await this.savePluginSnapshot(structuredClone(PlacesPlugin._settings));
      this.settingsFileSeen = true;
      if (applyRuntime || changed) await this.applyRuntimeSettings();
    });

    if (changed) await this.refreshSettingsConsumers(changed, changedExtensions);
  }

  private readPluginData({ routeOverlayCache, ...settings }: Record<string, unknown>): IPlacesPluginSettings {
    this.routeOverlayCacheStorage.merge(routeOverlayCache);

    return this.normalizeSettings(loadSettings(settings, this.extensionInstances));
  }

  private async savePluginSnapshot(settings: IPlacesPluginSettings): Promise<void> {
    const overrides = settingsOverrides(settings, this.extensionInstances);
    const routeOverlayCache = this.routeOverlayCacheStorage.snapshot();

    await this.saveData(Object.keys(routeOverlayCache).length ? { ...overrides, routeOverlayCache } : overrides);
    this.settingsBaseline = settings;
  }

  private async readLatestSettings(allowNewFile: boolean): Promise<IPlacesPluginSettings | undefined> {
    let loaded: unknown;
    let newFile = false;

    try {
      loaded = await this.loadData();

      if (loaded === null && allowNewFile && !this.settingsFileSeen
        && !(await this.app.vault.adapter.exists(`${this.manifest.dir}/data.json`))) {
        loaded = {};
        newFile = true;
      }

      if (!isRecord(loaded)) throw new Error('The settings file could not be read.');
    } catch (error) {
      this.settingsUnreadable = true;
      logger.settings.error('Could not read settings; existing values and file were preserved', error);

      return;
    }

    const incoming = this.readPluginData(loaded);

    if (!newFile) this.settingsFileSeen = true;
    this.settingsUnreadable = false;

    return incoming;
  }

  private adoptSettings(incoming: IPlacesPluginSettings): { changed: boolean; changedExtensions: string[] } {
    const before = PlacesPlugin._settings;
    const baseline = this.settingsBaseline ?? before;
    const merged = { ...incoming };

    this.settingsBaseline = structuredClone(incoming);
    mergePendingSettingsChanges({ ...baseline }, { ...before }, merged);
    const next = this.normalizeSettings(merged);
    const oldOverrides = extensionOverrides(before.extensionSettings, this.extensionInstances);
    const newOverrides = extensionOverrides(next.extensionSettings, this.extensionInstances);
    const hostChanged = settingsJson(extensionHostSettings(before)) !== settingsJson(extensionHostSettings(next));
    const changedExtensions: string[] = [];

    for (const id of this.extensionInstances.keys()) {
      const name = id.slice('places-'.length);
      const same = settingsJson(oldOverrides[name]) === settingsJson(newOverrides[name]);

      if (same && before.extensionSettings[name]) next.extensionSettings[name] = before.extensionSettings[name];
      if (hostChanged || !same) changedExtensions.push(id);
    }
    const sameExtensions = settingsJson(oldOverrides) === settingsJson(newOverrides);

    if (sameExtensions && settingsJson(before.extensionSettings) === settingsJson(next.extensionSettings)) {
      next.extensionSettings = before.extensionSettings;
    }
    const changedKeys = Object.keys(next).filter(isSettingKey).filter(key =>
      key === 'extensionSettings' ? !sameExtensions
        : key !== 'apiStats' && key !== 'apiOrigins' && settingsJson(before[key]) !== settingsJson(next[key]));
    const changed = changedKeys.length > 0;

    PlacesPlugin._settings = next;

    if (changed) logger.settings.debug('Settings merged from disk', { changedKeys, changedExtensions });

    return { changed, changedExtensions };
  }

  private withSettingsIo(operation: () => Promise<void>): Promise<void> {
    const pending = this.settingsIo.then(operation);

    this.settingsIo = pending.catch(() => {});

    return pending;
  }

  override async onExternalSettingsChange(): Promise<void> {
    let changed = false;
    let changedExtensions: string[] = [];

    await this.withSettingsIo(async () => {
      const next = await this.readLatestSettings(false);

      if (!next) return;
      ({ changed, changedExtensions } = this.adoptSettings(next));
      if (changed) await this.applyRuntimeSettings();
    });

    await this.refreshSettingsConsumers(changed, changedExtensions);
  }

  private async refreshSettingsConsumers(changed: boolean, changedExtensions: string[]): Promise<void> {
    if (changed) {
      this.basesLabelCaches.clear();
      this.templateNoteService?.invalidate();
      if (changedExtensions.length) await this.reloadExtensions(changedExtensions, false);
      MapRefreshService.getInstance().onSettingsChanged();
      await MapRefreshService.getInstance().refreshAllBlocks({ force: true });

      await PlacesBasesView.refreshAll();
      TrackFileMap.refreshAll();
    }

    this.settingsTab?.update();
  }

  static scheduleApiStatsSave(): void {
    PlacesPlugin.apiStatsDirty = true;

    if (PlacesPlugin.apiStatsSaveTimer !== null) {
      return;
    }

    PlacesPlugin.apiStatsSaveTimer = window.setTimeout(() => {
      void PlacesPlugin.flushApiStatsSave();
    }, PlacesPlugin.API_STATS_SAVE_DEBOUNCE_MS);
  }

  async resetApiStats(): Promise<void> {
    this.apiUsage.clear();

    await PlacesPlugin.savePluginData();
  }

  static async flushApiStatsSave(rescheduleOnError = true): Promise<void> {
    if (PlacesPlugin.apiStatsSaveTimer !== null) {
      window.clearTimeout(PlacesPlugin.apiStatsSaveTimer);
      PlacesPlugin.apiStatsSaveTimer = null;
    }

    if (!PlacesPlugin.apiStatsDirty) {
      return;
    }

    PlacesPlugin.apiStatsDirty = false;

    try {
      await PlacesPlugin.savePluginData();
    } catch (error) {
      PlacesPlugin.apiStatsDirty = true;
      logger.settings.error('Failed to save API usage statistics', error);

      if (rescheduleOnError) {
        PlacesPlugin.scheduleApiStatsSave();
      }
    }
  }

  // The speed window keys the parsed-track caches; a change takes effect on
  // the next render.
  static applyMetricWindowSettings(): void {
    try {
      setSpeedWindow(parseMetricWindow(PlacesPlugin.settings.speedWindow, DEFAULT_SPEED_WINDOW));
    } catch (error) {
      rootLogger.warn("Invalid speedWindow setting; keeping the default", { value: PlacesPlugin.settings.speedWindow, error });
      setSpeedWindow(DEFAULT_SPEED_WINDOW);
    }
  }

  static configureOverlayDecodeCache(): void {
    configureOverlayDecodeCache({
      maxSizeMB: Platform.isMobile
        ? PlacesPlugin._settings.overlayCacheMaxSizeMBMobile
        : PlacesPlugin._settings.overlayCacheMaxSizeMBDesktop,
    });
  }

  static configureTileCache(): void {
    TileCache.configure({
      durationHours: Platform.isMobile
        ? PlacesPlugin._settings.tileCacheDurationHoursMobile
        : PlacesPlugin._settings.tileCacheDurationHoursDesktop,
      maxSizeMB: Platform.isMobile
        ? PlacesPlugin._settings.tileCacheMaxSizeMBMobile
        : PlacesPlugin._settings.tileCacheMaxSizeMBDesktop,
      enabledProviders: PlacesPlugin._settings.tileCacheEnabledProviders,
    });
  }

  private registerTileUsageTracking(): void {
    TileCache.configureUsageSink(event => {
      this.apiUsage.record({
        provider: event.provider,
        service: API_USAGE_SERVICES.tiles,
        success: event.success,
        durationMs: 0,
        ...(event.network ? {} : { cached: true }),
      });
    });
  }

  static getMapProvider(providerName: string): IMapBlockProcessor | undefined {
    return PlacesPlugin._instance?.mapBlockProcessors.get(providerName);
  }

  static getMapProviderDefaults(providerName: string): import('places-shared/obsidian/settings').MapConfigPatch {
    return PlacesPlugin._instance?.mapProviderDefaults.get(providerName) ?? {};
  }

  static getSnapService(providerName: string, origin?: ApiUsageOrigin): ISnapService | undefined {
    if (!origin) return PlacesPlugin._instance?.snapServices.get(providerName);

    return PlacesPlugin._instance?.originScopedSnap.get(providerName, origin);
  }

  static getFirstSnapService(origin?: ApiUsageOrigin): ISnapService | undefined {
    const first = PlacesPlugin._instance?.snapServices.getNames()[0];

    return first === undefined ? undefined : PlacesPlugin.getSnapService(first, origin);
  }

  static getSnapServiceNames(): string[] {
    return PlacesPlugin._instance?.snapServices.getNames() ?? [];
  }

  static getElevationService(providerName: string, origin?: ApiUsageOrigin): IElevationService | undefined {
    if (!origin) return PlacesPlugin._instance?.elevationServices.get(providerName);

    return PlacesPlugin._instance?.originScopedElevation.get(providerName, origin);
  }

  static getFirstElevationService(origin?: ApiUsageOrigin): IElevationService | undefined {
    const first = PlacesPlugin._instance?.elevationServices.getNames()[0];

    return first === undefined ? undefined : PlacesPlugin.getElevationService(first, origin);
  }

  static getElevationServiceNames(): string[] {
    return PlacesPlugin._instance?.elevationServices.getNames() ?? [];
  }

  static getAllMapProviders(): string[] {
    return PlacesPlugin._instance?.mapBlockProcessors.getNames() ?? [];
  }

  static getMapTools() {
    return PlacesPlugin._instance?.getRegisteredMapTools() ?? [];
  }

  static getPopupRenderers(): readonly PopupRenderer[] {
    return PlacesPlugin._instance?.getRegisteredPopupRenderers() ?? [];
  }

  private static readonly overlayRegistryListeners = new Set<() => void>();
  static subscribeOverlayPresets(listener: () => void): () => void {
    PlacesPlugin.overlayRegistryListeners.add(listener);

    return () => { PlacesPlugin.overlayRegistryListeners.delete(listener); };
  }

  static getOverlayPreset(id: string): OverlayPreset | undefined {
    return PlacesPlugin._instance?.registeredOverlayPresets.get(id);
  }

  static getTrackMatchService(providerName: string, origin?: ApiUsageOrigin): ITrackMatchService | undefined {
    if (!origin) return PlacesPlugin._instance?.trackMatchServices.get(providerName);

    return PlacesPlugin._instance?.originScopedTrackMatch.get(providerName, origin);
  }

  static resolveTerrainRuntime(config: import('places-shared/obsidian/settings').ResolvedMapConfig): TerrainRuntime {
    return resolveTerrainRuntime(
      config,
      (name) => PlacesPlugin._instance?.terrainDemProviders.get(name)?.getDemSource(),
      () => PlacesPlugin._instance?.terrainDemProviders.getNames() ?? [],
    );
  }

  static getTrackMatchServiceNames(): string[] {
    return PlacesPlugin._instance?.trackMatchServices.getNames() ?? [];
  }

  // Returns lowercase; '' when no provider is available.
  static resolveMapProvider(explicitProvider?: string): string {
    if (explicitProvider) {
      return explicitProvider.toLowerCase();
    }

    const defaultProvider = PlacesPlugin.settings.defaultMapProvider?.toLowerCase();
    const providers = PlacesPlugin.getAllMapProviders();

    if (defaultProvider && providers.includes(defaultProvider)) {
      return defaultProvider;
    }

    return providers.length > 0 ? providers[0] : '';
  }

  static getTrackDataService(): TrackDataService | undefined {
    return PlacesPlugin._instance?.trackDataService;
  }

  static getApp(): App | undefined {
    return PlacesPlugin._instance?.app;
  }

  private placesServices = new ServiceRegistry<IPlacesService>();
  private placesServiceAggregator = new AggregatorApiService(this.placesServices, () => PlacesPlugin.settings.placeSearchExclusions);
  private mapBlockProcessors = new ServiceRegistry<IMapBlockProcessor>();
  private mapProviderDefaults = new ServiceRegistry<import('places-shared/obsidian/settings').MapConfigPatch>();
  private elevationServices = new ServiceRegistry<IElevationService>();
  private routeOverlayServices = new ServiceRegistry<RouteOverlayService>();
  private snapServices = new ServiceRegistry<ISnapService>();
  private trackMatchServices = new ServiceRegistry<ITrackMatchService>();
  private readonly rawPlacesServices = new Map<string, IPlacesService>();
  private readonly rawElevationServices = new Map<string, IElevationService>();
  private readonly rawRouteOverlayServices = new Map<string, RouteOverlayService>();
  private readonly rawSnapServices = new Map<string, ISnapService>();
  private readonly rawTrackMatchServices = new Map<string, ITrackMatchService>();
  private readonly originScopedPlaces = new OriginScopedServices<IPlacesService>((name, origin) => {
    const raw = this.rawPlacesServices.get(name.toLowerCase());

    return raw && this.wrapPlacesService(raw, name.toLowerCase(), origin);
  });
  private readonly originScopedElevation = new OriginScopedServices<IElevationService>((name, origin) => {
    const raw = this.rawElevationServices.get(name.toLowerCase());

    return raw && this.wrapElevationService(raw, name.toLowerCase(), origin);
  });
  private readonly originScopedRouteOverlay = new OriginScopedServices<RouteOverlayService>((name, origin) => {
    const raw = this.rawRouteOverlayServices.get(name.toLowerCase());

    return raw && this.wrapRouteOverlayService(raw, name.toLowerCase(), origin);
  });
  private readonly originScopedSnap = new OriginScopedServices<ISnapService>((name, origin) => {
    const raw = this.rawSnapServices.get(name.toLowerCase());

    return raw && new SnapTrackingDecorator(raw, name.toLowerCase(), this.apiUsage, origin);
  });
  private readonly originScopedTrackMatch = new OriginScopedServices<ITrackMatchService>((name, origin) => {
    const raw = this.rawTrackMatchServices.get(name.toLowerCase());

    return raw && new TrackMatchTrackingDecorator(raw, name.toLowerCase(), this.apiUsage, origin);
  });
  private readonly originScopedAggregators = new OriginScopedServices<AggregatorApiService>((_providerName, origin) => new AggregatorApiService({
    getAll: () => this.placesServices.getNames()
      .map(name => this.originScopedPlaces.get(name, origin))
      .filter((service): service is IPlacesService => service !== undefined),
  }, () => PlacesPlugin.settings.placeSearchExclusions));
  private readonly apiUsage = new ApiUsageStore(
    () => ({ stats: PlacesPlugin.settings.apiStats, origins: PlacesPlugin.settings.apiOrigins }),
    () => PlacesPlugin.scheduleApiStatsSave(),
  );
  private terrainDemProviders = new ServiceRegistry<ITerrainDemProvider>();
  private providerStyles = new ServiceRegistry<ProviderStyle[]>();
  private imageAlignmentProcessors = new ServiceRegistry<ImageAlignmentProcessor>();
  private imageAlignmentOverlayService?: OverlayService;
  private extensionSettingsGroups: Record<string, ExtensionSettingsGroup> = {};
  // Session caches outlive extension re-initialization.
  private readonly apiCacheStorage = new SessionCacheStorage<Place[]>();
  private readonly elevationCacheStorage = new SessionCacheStorage<ElevationProfile>();
  private readonly routeOverlayCacheStorage = new RouteOverlayCacheData(() => this.persistSettings(false));
  private readonly extensionCodeBlockHandlers = new Map<string, (input: ExtensionBlockInput, el: HTMLElement, ctx: MarkdownPostProcessorContext) => void | Promise<void>>();
  private readonly extensionSourceFormats = new Map<string, 'yaml' | 'yaml-template'>();
  private readonly extensionIndexDependencies = new Map<string, ExtensionBlockIndexDependencies>();
  private readonly extensionColonTextKeys = new Map<string, readonly string[]>();
  private readonly registeredExtensionBlockTypes = new Set<string>();
  private extensionCommandIds = new Set<string>();
  private extensionCommandHelp: Array<{ name: string; description: string }> = [];
  private commandRegistrar!: CommandRegistrar;
  private registeredProviderExports: PlaceProviderExport[] = [];
  private registeredPopupRenderers: PopupRenderer[] = [];
  private registeredOverlayPresets = new Map<string, OverlayPreset>();
  private readonly extensionInstances = new Map<string, IPlacePluginExtension>();
  private readonly extensionExports = new Map<string, { name: string; exports: IPlacePluginExtensionExports }>();
  private readonly versionMismatchWarned = new Set<string>();
  private readonly extensionReloads = new ExtensionReloadScheduler(
    pluginIds => this.reloadExtensions(pluginIds),
    500,
    error => logger.extensions.error('Failed to apply extension settings', error),
  );

  private dragDropHandler!: DragDropHandler;
  private placesChartBlockProcessor!: PlacesChartBlockProcessor;
  private placeDataService!: PlaceDataService;
  private trackDataService!: TrackDataService;
  private overlayImportService!: OverlayImportService;
  private trackImportController!: TrackImportController;
  private placeNoteController!: PlaceNoteController;
  private codeBlockProcessor!: PlacesCodeBlockProcessor;
  private templateNoteService!: TemplateNoteService;
  private templateRenameQueue!: TemplateRenameQueue;
  private placeNoteCreationService!: PlaceNoteCreationService;
  private reverseGeocodeController!: ReverseGeocodeController;

  static get templateNotes(): TemplateNoteService {
    return PlacesPlugin._instance.templateNoteService;
  }

  // Stamped onto every render plan.
  static get placeNoteHost(): PlaceNoteCreationService {
    return PlacesPlugin._instance.placeNoteCreationService;
  }

  static get placesService(): AggregatorApiService {
    return PlacesPlugin._instance.placesServiceAggregator;
  }

  static placesServiceFor(origin: ApiUsageOrigin): AggregatorApiService {
    return PlacesPlugin._instance?.originScopedAggregators.get('all', origin) ?? PlacesPlugin._instance.placesServiceAggregator;
  }

  static get reverseGeocodeHost(): (coordinate: Coordinate, sourcePath?: string) => void {
    return (coordinate, sourcePath) => PlacesPlugin._instance.reverseGeocodeController.openReverseGeocode(coordinate, sourcePath);
  }
  private helpCodeBlockProcessor!: PlacesHelpCodeBlockProcessor;
  private codeBlockStartup!: CodeBlockStartup;
  private vaultQueryService!: VaultQueryService;
  private routeOverlayGenerator!: RouteOverlayGenerator;

  override async onload() {
    const loadPerf = createPerformanceMonitor('plugin-load');

    PlacesPlugin._instance = this;
    this.codeBlockStartup = new CodeBlockStartup(this.app, (error, el) => {
      rootLogger.error('Error rendering block after startup:', error);
      renderError(el, { title: 'Error loading block', message: getErrorMessage(error) });
    });
    this.register(() => this.codeBlockStartup.cleanup());
    configureHostPrimitives({
      setIcon,
      notify: (message: string) => new Notice(message),
      isMobile: Platform.isMobile,
    });
    configureUrlRequester(requestUrl);
    configureElementFactory(obsidianElementFactory);
    configureResourceUrls(this.app);
    setDevicePathsOpenable(canOpenDevicePaths(this.app));
    this.register(installPlacesGlobalErrorCapture(window));
    const loadedData: unknown = await this.loadData();

    if (loadedData === null) await this.quarantineUnreadableSettings();
    PlacesPlugin._settings = this.readPluginData(isRecord(loadedData) ? loadedData : {});
    this.settingsBaseline = structuredClone(PlacesPlugin._settings);
    this.settingsFileSeen = isRecord(loadedData);
    await this.applyRuntimeSettings();
    this.templateNoteService = new TemplateNoteService(this.app);
    const formats = FILE_VIEWERS.filter(({ key }) => PlacesPlugin.settings[key]).map(({ extension }) => extension);
    const onConflict = (extension: string, error: unknown) => {
      rootLogger.warn(`Could not register .${extension} viewer`, error);
      new Notice(`Places could not register the .${extension} viewer.`);
    };

    for (const [View, extensions] of [
      [TrackTextFileView, formats.filter(ext => ext === "gpx" || ext === "geojson")],
      [FitFileView, formats.filter(ext => ext === "fit")],
      [PmtilesFileView, formats.filter(ext => ext === "pmtiles")],
    ] as const) {
      registerFileView(this, View.type, extensions, (leaf, accepts) => new View(leaf, accepts), onConflict);
    }
    this.registerTileUsageTracking();
    loadPerf.mark('settings-loaded');

    try {
      await initOverlayCompression();
      loadPerf.mark('overlay-compression-ready');
    } catch (error) {
      logger.settings.error("Overlay compression failed to initialize", error);
      new Notice("Overlay compression failed to initialize. Overlay Source and Overlay Cache values cannot be read or written.", 8000);
    }

    this.trackDataService = new TrackDataService(this.app, () => PlacesPlugin.settings);
    this.overlayImportService = new OverlayImportService(() => PlacesPlugin.settings);
    this.trackImportController = new TrackImportController(this.app, this.trackDataService, this.overlayImportService, () => PlacesPlugin.settings);
    this.placeNoteController = new PlaceNoteController(this.app, () => PlacesPlugin.settings);
    this.vaultQueryService = new VaultQueryService(this.app);
    this.parameterScopes = new BlockParameterScopes(request => this.vaultQueryService.openParameterScope(request));
    const parameterExtensions = new ParameterExtensionRegistration(this.app);

    const syncParameterExtensions = (): void => {
      const api = getVaultQueryAPI(this.app);

      parameterExtensions.sync(api);
      CodeBlockRegistry.instance.setQueryParameterKeys(api?.parameters.keys() ?? []);
    };

    syncParameterExtensions();
    this.register(() => parameterExtensions.dispose());
    this.registerEvent((this.app.workspace as Events).on(VAULTQUERY_API_READY_EVENT, syncParameterExtensions));
    this.placeDataService = new PlaceDataService(this.app, this.trackDataService, this.vaultQueryService);
    this.routeOverlayGenerator = new RouteOverlayGenerator(
      this.app,
      {
        get: (name, origin) => origin ? this.originScopedRouteOverlay.get(name, origin) : this.routeOverlayServices.get(name),
        getNames: () => this.routeOverlayServices.getNames(),
      },
      this.vaultQueryService,
      () => PlacesPlugin.settings.units,
    );

    this.vaultQueryService.initialize().catch(() => {   });

    new CliController(this.app, this.overlayImportService, this.trackImportController, () => PlacesPlugin.settings).register(this);

    this.initializeBasesView();

    this.registerEditorExtension(placesHighlightPlugin);
    this.registerEvent((this.app.workspace as Events).on(VAULTQUERY_API_READY_EVENT, () => {
      rootLogger.debug('VaultQuery API ready, updating workspace options');
      this.app.workspace.updateOptions();
    }));
    this.registerEditorExtension(placesIndentExtension);
    this.registerEditorExtension(createPlacesCompletionExtension({
      app: this.app,
      getSettings: () => PlacesPlugin.settings,
      getOverlayPreset: id => this.registeredOverlayPresets.get(id),
      getMapProviders: () => this.mapBlockProcessors.getNames(),
      getRouteProviders: () => this.routeOverlayServices.getNames(),
      getSnapProviders: () => this.snapServices.getNames(),
      getElevationProviders: () => this.elevationServices.getNames(),
      getTrackMatchProviders: () => this.trackMatchServices.getNames(),
      isTrackMatchAvailable: name => this.trackMatchServices.get(name)?.isAvailable() ?? false,
      getTerrainProviders: () => this.terrainDemProviders.getNames(),
      getStylesForProvider: (providerName) => this.providerStyles.get(providerName) ?? [],
      getStyleProviders: () => this.providerStyles.getNames(),
      resolveMapProvider: (explicitProvider) => PlacesPlugin.resolveMapProvider(explicitProvider),
    }));

    this.registerEvent((this.app.workspace as Events).on(PLACES_EXTENSION_READY_EVENT, (payload: unknown) => {
      if (!isExtensionReadyEvent(payload)) return;
      const event = payload;

      this.loadExtension(event.pluginId, event.extension);
      this.rebuildExtensionRegistries();
      this.settingsTab?.update();
    }));

    this.registerEvent((this.app.workspace as Events).on(PLACES_EXTENSION_UNLOADED_EVENT, (payload: unknown) => {
      if (!isExtensionUnloadedEvent(payload)) return;
      const event = payload;

      this.extensionInstances.delete(event.pluginId);
      this.extensionReloads.cancel(event.pluginId);
      void this.disposeExtension(event.pluginId);
      this.extensionExports.delete(event.pluginId);
      this.rebuildExtensionRegistries();
      this.settingsTab?.update();
    }));

    this.initializeExtensions();
    this.registerCodeBlockProcessors();
    this.commandRegistrar = new CommandRegistrar(
      this,
      sourcePath => PlacesPlugin.placesServiceFor({ sourcePath }),
      this.trackImportController,
      () => PlacesPlugin.settings,
      (file, place) => this.placeNoteController.sync(file, place),
    );
    this.commandRegistrar.register();
    this.registerEvent(this.app.workspace.on('file-menu', (menu, file) => this.trackImportController.addExportItems(menu, file)));
    this.settingsTab = new PlacesSettingsTab(this.app, this, this.extensionSettingsGroups);
    this.addSettingTab(this.settingsTab);
    this.registerDragAndDrop();
    this.reverseGeocodeController = new ReverseGeocodeController(
      this.app,
      sourcePath => PlacesPlugin.placesServiceFor({ sourcePath }),
      () => PlacesPlugin.settings,
      this.placeNoteCreationService,
    );
    this.subscribeToVaultQueryEvents();

    loadPerf.mark('loaded', { extensions: this.extensionExports.size });

    this.app.workspace.onLayoutReady(() => {
      if (PlacesPlugin.settings.developerMode) this.traceStartupPreviews();
      this.initializeExtensions();
      loadPerf.mark('layout-ready', { extensions: this.extensionExports.size });

      this.registerInterval(window.setInterval(() => {
        this.codeBlockProcessor.pruneExpiredResults();
        MapRefreshService.getInstance().checkAndRestoreMaps();
        PlacesBasesView.refreshCalendar();
      }, 10000));
    });

    void checkForRelease(this, {
      settings: () => PlacesPlugin.settings,
      request: loggedRequestUrl,
      onError: error => rootLogger.debug("Could not check for a Places release", error),
    });
  }

  private normalizeSettings(settings: IPlacesPluginSettings): IPlacesPluginSettings {
    if (settings.units !== 'imperial' && settings.units !== 'metric') settings.units = DEFAULT_SETTINGS.units;
    for (const provider of Object.values(settings.extensionSettings)) normalizeExtensionSettings(provider);
    const center = parseCoordinate(settings.initialCenter);

    settings.initialCenter = center ? [center.latitude, center.longitude] : DEFAULT_SETTINGS.initialCenter;
    settings.initialZoom = parseInitialZoom(settings.initialZoom) ?? DEFAULT_SETTINGS.initialZoom;
    settings.defaultMarkerIcon = typeof settings.defaultMarkerIcon === 'string' && settings.defaultMarkerIcon.trim() || DEFAULT_SETTINGS.defaultMarkerIcon;
    settings.consoleLogLevel = normalizeConsoleLogLevel(settings.consoleLogLevel);
    for (const key of ['tileCacheDurationHoursDesktop', 'tileCacheDurationHoursMobile'] as const) {
      settings[key] = Number.isFinite(settings[key]) ? clamp(Math.floor(settings[key]), 0, 999) : DEFAULT_SETTINGS[key];
    }
    for (const key of ['tileCacheMaxSizeMBDesktop', 'tileCacheMaxSizeMBMobile'] as const) {
      settings[key] = Number.isFinite(settings[key]) ? Math.max(1, Math.floor(settings[key])) : DEFAULT_SETTINGS[key];
    }
    settings.tileCacheEnabledProviders = TileCache.normalizeEnabledProviders(settings.tileCacheEnabledProviders);
    for (const key of LINE_LIST_KEYS) {
      if (!Array.isArray(settings[key])) settings[key] = [...DEFAULT_SETTINGS[key]];
    }

    return settings;
  }

  private initializeExtensions() {
    let discovered = false;

    for (const { pluginId, extension } of new PluginDiscoveryService(this.app).discoverPlugins()) {
      if (this.extensionExports.has(pluginId)) continue;
      this.loadExtension(pluginId, extension);
      discovered = true;
    }

    if (discovered) {
      this.rebuildExtensionRegistries();
      this.settingsTab?.update();
    }
  }

  private loadExtension(pluginId: string, extension: IPlacePluginExtension): void {
    const apiVersion = extension.placesExtensionApiVersion;

    if (apiVersion !== PLACES_EXTENSION_API_VERSION) {
      if (!this.versionMismatchWarned.has(pluginId)) {
        this.versionMismatchWarned.add(pluginId);
        logger.extensions.error(`${pluginId} exposes Places extension API v${apiVersion ?? 'unknown'}; this plugin expects v${PLACES_EXTENSION_API_VERSION}.`);
        new Notice(`Places: ${pluginId} is incompatible with this version of Places and was skipped.`);
      }

      return;
    }

    this.extensionInstances.set(pluginId, extension);
    const pluginName = pluginId.slice('places-'.length);

    applyExtensionDefaults(PlacesPlugin.settings, pluginId, extension);
    if (this.settingsBaseline) applyExtensionDefaults(this.settingsBaseline, pluginId, extension);
    normalizeExtensionSettings(PlacesPlugin.settings.extensionSettings[pluginName]);
    void this.disposeExtension(pluginId);
    this.extensionExports.delete(pluginId);

    try {
      const exports = createPerformanceMonitor('extension-load', { pluginId }).measure('exports', () => extension.getPlaceExports(
        this.app,
        PlacesPlugin.settings.extensionSettings[pluginName],
        extensionHostSettings(PlacesPlugin.settings),
        this.buildHostServices(),
      ), undefined, { warnOnSlow: false });

      if (exports.apiVersion !== PLACES_EXTENSION_API_VERSION) {
        throw new Error(`factory returned API v${exports.apiVersion ?? 'unknown'}`);
      }

      this.extensionExports.set(pluginId, { name: pluginName, exports });
    } catch (error) {
      this.extensionExports.delete(pluginId);
      logger.extensions.error(`Failed to initialize ${pluginId}`, error);
      new Notice(`Places: ${pluginId} failed to initialize and was skipped.`);
    }
  }

  async scheduleExtensionReload(pluginName: string, immediate = false): Promise<void> {
    const id = `places-${pluginName}`;

    if (immediate) {
      this.extensionReloads.cancel(id);
      await this.reloadExtensions([id]);
    } else {
      this.extensionReloads.schedule(id);
    }
  }

  scheduleAllExtensionReloads(): void {
    this.extensionReloads.scheduleAll(this.extensionInstances.keys());
  }

  private async reloadExtensions(pluginIds: readonly string[], refreshBlocks = true): Promise<void> {
    if (pluginIds.length === 0) return;

    for (const pluginId of pluginIds) {
      const extension = this.extensionInstances.get(pluginId);

      if (!extension) continue;
      await this.disposeExtension(pluginId);
      this.extensionExports.delete(pluginId);
      this.loadExtension(pluginId, extension);
    }

    this.rebuildExtensionRegistries();

    if (refreshBlocks) await MapRefreshService.getInstance().refreshAllBlocks({ force: true });
  }

  private async disposeExtension(pluginId: string): Promise<void> {
    const current = this.extensionExports.get(pluginId)?.exports;

    if (!current) return;

    for (const provider of current.providers ?? []) {
      try {
        provider.map?.cleanup();
      } catch (error) {
        logger.extensions.warn(`Failed to clean up ${pluginId} map provider`, error);
      }
    }

    try {
      const disposal = current.dispose?.();

      if (disposal) await disposal;
    } catch (error) {
      logger.extensions.warn(`Failed to dispose ${pluginId}`, error);
    }
  }

  private rebuildExtensionRegistries(): void {
    this.placesServices.clear();
    this.mapBlockProcessors.clear();
    this.mapProviderDefaults.clear();
    this.elevationServices.clear();
    this.routeOverlayServices.clear();
    this.snapServices.clear();
    this.trackMatchServices.clear();
    this.rawPlacesServices.clear();
    this.rawElevationServices.clear();
    this.rawRouteOverlayServices.clear();
    this.rawSnapServices.clear();
    this.rawTrackMatchServices.clear();
    this.originScopedPlaces.clear();
    this.originScopedElevation.clear();
    this.originScopedRouteOverlay.clear();
    this.originScopedSnap.clear();
    this.originScopedTrackMatch.clear();
    this.originScopedAggregators.clear();
    this.terrainDemProviders.clear();
    this.providerStyles.clear();
    this.imageAlignmentProcessors.clear();
    this.extensionCodeBlockHandlers.clear();
    this.extensionColonTextKeys.clear();
    this.extensionIndexDependencies.clear();
    this.registeredProviderExports = [];
    this.registeredPopupRenderers = [];
    this.registeredOverlayPresets = new Map();

    for (const key of Object.keys(this.extensionSettingsGroups)) {
      delete this.extensionSettingsGroups[key];
    }

    const registry = CodeBlockRegistry.instance;

    registry.clear(getVaultQueryAPI(this.app)?.parameters.keys());
    registry.registerDefinitions(MAIN_PLUGIN_DEFINITIONS);
    registry.registerHighlightConfigs(MAIN_PLUGIN_HIGHLIGHT_CONFIGS);

    const previousCommandIds = this.extensionCommandIds;

    this.extensionCommandIds = new Set<string>();
    this.extensionCommandHelp = [];
    const popupRenderers = new Map<string, PopupRenderer>();
    const overlayPresets = new Map<string, OverlayPreset>();

    for (const renderer of [placeDetailsPopupRenderer, createImagePopupRenderer(this.app), createKnapPopupRenderer((reference, sourcePath) => readKnapTemplateFile(this.app, reference, sourcePath))]) {
      popupRenderers.set(renderer.id, renderer);
    }

    for (const { name: pluginName, exports } of this.extensionExports.values()) {
      for (const renderer of exports.popupRenderers ?? []) {
        if (!isPopupRendererId(renderer.id) || (renderer.kind !== 'sections' && renderer.kind !== 'dom') || typeof renderer.render !== 'function') {
          logger.extensions.warn(`Invalid popup renderer exported by places-${pluginName}; renderer ignored.`);
          continue;
        }

        if (popupRenderers.has(renderer.id)) {
          logger.extensions.warn(`Duplicate popup renderer id "${renderer.id}" ignored.`);
          continue;
        }

        popupRenderers.set(renderer.id, renderer);
      }

      for (const preset of exports.overlayPresets ?? []) {
        const valid = 'kind' in preset && preset.kind === 'managed'
          ? typeof preset.create === 'function'
          : 'layers' in preset && Array.isArray(preset.layers)
            && (typeof preset.tiles === 'function' || typeof preset.tileJson === 'function');

        if (!isPopupRendererId(preset.id) || !valid) {
          logger.extensions.warn(`Invalid overlay preset exported by places-${pluginName}; preset ignored.`);
          continue;
        }

        if (overlayPresets.has(preset.id)) {
          logger.extensions.warn(`Duplicate overlay preset id "${preset.id}" ignored.`);
          continue;
        }

        overlayPresets.set(preset.id, preset);
      }

      if (exports.providers) {
        this.registeredProviderExports.push(...exports.providers);

        exports.providers.forEach(provider => {
          const providerName = provider.name;

          if (provider.geocoding) {
            this.rawPlacesServices.set(providerName.toLowerCase(), provider.geocoding.service);
            this.placesServices.register(providerName, this.wrapPlacesService(provider.geocoding.service, providerName.toLowerCase()));
            addIcon(providerName, provider.geocoding.icon);
          }

          if (provider.map) {
            this.mapBlockProcessors.register(providerName, provider.map);
          }

          this.mapProviderDefaults.register(providerName, provider.mapDefaults ?? {});

          if (provider.styles) {
            this.providerStyles.register(providerName, toProviderStyles(provider));
          }

          if (provider.elevation) {
            this.rawElevationServices.set(providerName.toLowerCase(), provider.elevation);
            this.elevationServices.register(providerName, this.wrapElevationService(provider.elevation, providerName.toLowerCase()));
          }

          if (provider.trackMatch) {
            this.rawTrackMatchServices.set(providerName.toLowerCase(), provider.trackMatch);
            this.trackMatchServices.register(providerName, new TrackMatchTrackingDecorator(provider.trackMatch, providerName.toLowerCase(), this.apiUsage));
          }

          if (provider.terrain) {
            this.terrainDemProviders.register(providerName, provider.terrain);
          }

          if (provider.routeOverlay) {
            this.rawRouteOverlayServices.set(providerName.toLowerCase(), provider.routeOverlay);
            this.routeOverlayServices.register(providerName, this.wrapRouteOverlayService(provider.routeOverlay, providerName.toLowerCase()));
          }

          if (provider.snap) {
            this.rawSnapServices.set(providerName.toLowerCase(), provider.snap);
            this.snapServices.register(providerName, new SnapTrackingDecorator(provider.snap, providerName.toLowerCase(), this.apiUsage));
          }

          if (provider.imageAlignment) {
            this.imageAlignmentProcessors.register(providerName, provider.imageAlignment);
          }
        });
      }

      if (exports.commands) {
        exports.commands.forEach(command => {
          this.extensionCommandIds.add(command.id);
          this.extensionCommandHelp.push({ name: command.name, description: command.description ?? '' });
          this.addCommand(command);
        });
      }

      if (exports.codeBlockProcessors) {
        exports.codeBlockProcessors.forEach(processor => {
          this.registerExtensionCodeBlockProcessor(processor.blockType, processor.processor, processor.colonTextKeys, processor.sourceFormat, processor.indexDependencies);
        });
      }

      if (exports.codeBlockDefinitions) {
        registry.registerDefinitions(exports.codeBlockDefinitions);
      }

      if (exports.highlightConfigs) {
        registry.registerHighlightConfigs(exports.highlightConfigs);
      }

      if (exports.settingsGroup) {
        this.extensionSettingsGroups[pluginName] = exports.settingsGroup;
      }
    }

    for (const commandId of previousCommandIds) {
      if (!this.extensionCommandIds.has(commandId)) {
        this.removeCommand(commandId);
      }
    }

    registry.setProvidedValues('style', this.providerStyles.getNames().flatMap(name => (this.providerStyles.get(name) ?? []).map(style => style.id)));
    this.registeredPopupRenderers = [...popupRenderers.values()];
    TileCache.setUncachedProviders(this.registeredProviderExports.filter(provider => provider.features?.tileCache === false).map(provider => provider.name));
    this.registeredOverlayPresets = overlayPresets;
    for (const preset of overlayPresets.values()) if ('parameters' in preset && preset.parameters) registry.setOverlayParameters(preset.id, preset.parameters);
    for (const listener of PlacesPlugin.overlayRegistryListeners) listener();
    registry.setProvidedValues('preset', [...overlayPresets.values()].map(preset => ({
      value: preset.id,
      description: preset.description,
    })));
    registry.setProvidedValues('renderer', [...popupRenderers.values()].map(renderer => ({
      value: renderer.id,
      description: renderer.description,
    })));

    retryMapSurfacesWaitingForProvider(name => this.mapBlockProcessors.get(name || PlacesPlugin.resolveMapProvider()) !== undefined);
  }

  // Provider capability bundles registered by the last extension scan.
  getRegisteredProviders(): readonly PlaceProviderExport[] {
    return this.registeredProviderExports;
  }

  getRegisteredMapTools() {
    const tools = [...this.extensionExports.values()].flatMap(entry => entry.exports.mapTools ?? []);
    const unique = new Map<string, typeof tools[number]>();

    for (const tool of tools) {
      if (unique.has(tool.id)) {
        logger.extensions.warn(`Duplicate map tool id "${tool.id}" ignored.`);
        continue;
      }

      unique.set(tool.id, tool);
    }

    return [...unique.values()];
  }

  getRegisteredPopupRenderers(): readonly PopupRenderer[] {
    return this.registeredPopupRenderers;
  }

  override registerMarkdownCodeBlockProcessor(language: string, handler: Parameters<Plugin['registerMarkdownCodeBlockProcessor']>[1], sortOrder?: number): ReturnType<Plugin['registerMarkdownCodeBlockProcessor']> {
    return super.registerMarkdownCodeBlockProcessor(language, this.blockRenderer(language, handler), sortOrder);
  }

  private blockRenderer(language: string, handler: Parameters<Plugin['registerMarkdownCodeBlockProcessor']>[1]) {
    return (source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) =>
      this.codeBlockStartup.process(source, el, ctx, handler, language === 'places' ? 'progressive-map' : 'block');
  }

  private registerExtensionCodeBlockProcessor(blockType: string, processor: (input: ExtensionBlockInput, el: HTMLElement, ctx: MarkdownPostProcessorContext) => void | Promise<void>, colonTextKeys?: readonly string[], sourceFormat: 'yaml' | 'yaml-template' = 'yaml', indexDependencies?: ExtensionBlockIndexDependencies): void {
    this.extensionCodeBlockHandlers.set(blockType, processor);
    this.extensionSourceFormats.set(blockType, sourceFormat);

    if (indexDependencies) this.extensionIndexDependencies.set(blockType, indexDependencies);
    else this.extensionIndexDependencies.delete(blockType);

    if (colonTextKeys?.length) this.extensionColonTextKeys.set(blockType, colonTextKeys);
    else this.extensionColonTextKeys.delete(blockType);

    if (this.registeredExtensionBlockTypes.has(blockType)) {
      return;
    }

    this.registeredExtensionBlockTypes.add(blockType);

    const processExtensionBlock = async (source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext): Promise<void> => {
      const handler = this.extensionCodeBlockHandlers.get(blockType);

      if (!handler) {
        renderError(el, {
          title: "Plugin unavailable",
          message: `The plugin that renders ${blockType} blocks is disabled.`
        });

        return;
      }

      try {
        const input = parseExtensionBlock(source, this.extensionSourceFormats.get(blockType), this.extensionColonTextKeys.get(blockType));
        const parsed = { settings: input.settings.values };
        const autoRefresh = parsed.settings.autorefresh;
        const parameterSupport = new BlockParameterSupport(this.app, this.parameterScopes);
        const parameters = await parameterSupport.apply(parsed, el, ctx);
        const indexDependencies = parameters === null ? this.extensionIndexDependencies.get(blockType) : undefined;
        const trackKeys = typeof indexDependencies === 'object' ? indexDependencies.trackKeys : undefined;

        registerRefreshableCodeBlock({
          autoRefresh,
          source,
          el,
          ctx,
          process: processExtensionBlock,
          shouldAutoRefresh: trackKeys
            ? createTrackFileRefreshGuard(source, ctx.sourcePath,
              trackKeys.map(key => parsed.settings[key]).filter((value): value is string => typeof value === 'string' && value.trim() !== ''),
              (input, sourcePath) => this.trackDataService.resolveTrackFile(input, sourcePath))
            : createOwnNoteEditRefreshGuard(source, ctx.sourcePath, path => readNoteProperties(this.app, path)),
          ariaLabel: `Refresh ${blockType}`,
          onError: error => rootLogger.error(`Refresh ${blockType} failed:`, error),
          query: indexDependencies === 'notes' ? null : undefined,
        });
        const settings = new CodeBlockReader(parsed.settings);

        applyBlockWidth(el, settings.text('width'));
        await handler({ ...input, settings }, el, ctx);

        parameters?.renderStrip();
      } catch (error) {
        rootLogger.error(`Error processing ${blockType} code block:`, error);
        this.renderCodeBlockError(el, blockType, error);
      }
    };

    this.registerMarkdownCodeBlockProcessor(blockType, processExtensionBlock);
  }

  // Keep processor failures inside the code block instead of falling through to Obsidian's generic notice.
  private renderCodeBlockError(el: HTMLElement, blockType: string, error: unknown): void {
    if (error instanceof BlockSyntaxError) {
      renderError(el, blockSyntaxErrorOptions(blockType, error));

      return;
    }

    renderError(el, {
      icon: "⚠️",
      title: "Error",
      message: getErrorMessage(error),
    });
  }

  private buildHostServices(): IPlacesHostServices {
    return {
      get placeNotes() { return PlacesPlugin.placeNoteHost; },
      get placeSearchExclusions() { return PlacesPlugin.settings.placeSearchExclusions; },
      selections: { get: getSharedSelection, publish: publishSharedSelection, subscribe: subscribeSharedSelection },
      tracks: {
        loadTrackFromPath: (pathSetting, sourcePath, options) => this.trackDataService.loadTrackFromPath(pathSetting, sourcePath, options),
        resolveMarkdownTrackFile: (pathSetting, sourcePath) => this.trackDataService.resolveMarkdownTrackFile(pathSetting, sourcePath),
      },
      maps: {
        resolveMapProvider: (explicitProvider) => PlacesPlugin.resolveMapProvider(explicitProvider),
        resolveMapConfig: (request) => {
          const resolved = resolveMapSettings({
            providerName: request.providerName,
            rawBlockSettings: request.blockSettings,
            placeCount: request.placeCount,
            warnings: request.warnings,
          });

          return { config: resolved.config, clusteringEnabled: resolved.clusteringEnabled };
        },
        renderMapSurface: async (request) => {
          const surface = await renderMapSurface(request);

          if (!surface.rendered || !surface.controller) return null;
          const mapContainer = surface.mapContainer;

          return {
            mapContainer,
            update: async (renderPlan) => {
              const controller = getMapSurfaceController(mapContainer);

              if (!controller) return false;
              const plan = withHostCapabilities(renderPlan);

              controller.setPlan(plan, { source: 'host-update' });
              await controller.reconcile();

              return controller.getState().appliedPlanSignature === plan.signature;
            },
            dispose: () => cleanupMapContainer(mapContainer),
          };
        },
        disposeMapSurfaces: (element) => {
          for (const mapContainer of element.querySelectorAll<HTMLElement>('.places-map-container')) cleanupMapContainer(mapContainer);
        },
      },
      trackMatch: {
        get: (providerName, origin) => PlacesPlugin.getTrackMatchService(providerName, origin),
        getNames: () => this.trackMatchServices.getNames(),
      },
      apiUsage: this.apiUsage,
    };
  }

  private wrapPlacesService(service: IPlacesService, serviceName: string, origin?: ApiUsageOrigin): IPlacesService {
    const trackedService = new PlacesTrackingDecorator(service, serviceName, this.apiUsage, origin);

    return new PlacesCachingDecorator(trackedService, serviceName, this.apiCacheStorage,
      () => this.recordCacheHit(serviceName, API_USAGE_SERVICES.geocoding, origin), PlacesPlugin.settings.extensionSettings[serviceName]);
  }

  private wrapElevationService(service: IElevationService, serviceName: string, origin?: ApiUsageOrigin): IElevationService {
    const trackedService = new ElevationTrackingDecorator(service, serviceName, this.apiUsage, origin);

    return new ElevationCachingDecorator(trackedService, serviceName, this.elevationCacheStorage, () => this.recordCacheHit(serviceName, API_USAGE_SERVICES.elevation, origin));
  }

  private wrapRouteOverlayService(service: RouteOverlayService, serviceName: string, origin?: ApiUsageOrigin): RouteOverlayService {
    const trackedService = new RouteOverlayTrackingDecorator(service, serviceName, this.apiUsage, origin);

    return new RouteOverlayCachingDecorator(trackedService, serviceName, this.routeOverlayCacheStorage, () => this.recordCacheHit(serviceName, API_USAGE_SERVICES.routeOverlay, origin));
  }

  private recordCacheHit(serviceName: string, service: string, origin?: ApiUsageOrigin): void {
    this.apiUsage.record({ provider: serviceName, service, success: true, durationMs: 0, cached: true, ...(origin ? { origin } : {}) });
  }

  private registerCodeBlockProcessors() {
    const blockParameters = new BlockParameterSupport(this.app, this.parameterScopes);

    this.placeNoteCreationService = new PlaceNoteCreationService(this.app, () => PlacesPlugin.settings);
    this.templateRenameQueue = new TemplateRenameQueue(this.app, () => this.templateNoteService.changed(), {
      get: () => PlacesPlugin.settings.defaultTemplate,
      set: async value => {
        PlacesPlugin.settings.defaultTemplate = value;

        await PlacesPlugin.saveSettings();
      },
    });
    this.codeBlockProcessor = new PlacesCodeBlockProcessor(this.app, this, this.placeDataService, this.mapBlockProcessors, () => this.getRegisteredProviders(), this.vaultQueryService, this.trackDataService, this.routeOverlayGenerator, this.templateNoteService, () => PlacesPlugin.settings.defaultTemplate, this.parameterScopes, this.codeBlockStartup);
    const heatmapProcessor = new HeatmapBlockProcessor(this.app, this.trackDataService, this.placeDataService, blockParameters, () => this.vaultQueryService.getLoadingProgress());
    const maps = {
      places: this.blockRenderer('places', (source, el, ctx) => this.codeBlockProcessor.processMarkdownCodeBlock(source, el, ctx)),
      'places-heatmap': this.blockRenderer('places-heatmap', (source, el, ctx) => heatmapProcessor.processCodeBlock(source, el, ctx)),
    };

    for (const [language, render] of Object.entries(maps)) super.registerMarkdownCodeBlockProcessor(language, render);
    registerNoteMapView(this, (source, el, ctx, language) => maps[language](source, el, ctx));

    this.placesChartBlockProcessor = new PlacesChartBlockProcessor(this.app, this.trackDataService, blockParameters);
    this.registerMarkdownCodeBlockProcessor("places-chart",
      (source, el, ctx) => this.placesChartBlockProcessor.processCodeBlock(source, el, ctx)
    );

    const similarTracksProcessor = new SimilarTracksBlockProcessor(this.app, this.trackDataService, blockParameters);

    this.registerMarkdownCodeBlockProcessor("places-similar",
      (source, el, ctx) => similarTracksProcessor.processCodeBlock(source, el, ctx)
    );

    const compareTracksProcessor = new CompareTracksBlockProcessor(this.app, this.trackDataService, blockParameters);

    this.registerMarkdownCodeBlockProcessor("places-compare",
      (source, el, ctx) => compareTracksProcessor.processCodeBlock(source, el, ctx)
    );

    const snapProcessor = new SnapBlockProcessor(this.trackDataService, blockParameters);

    this.registerMarkdownCodeBlockProcessor("places-snap",
      (source, el, ctx) => snapProcessor.processCodeBlock(source, el, ctx)
    );

    const elevationProcessor = new ElevationBlockProcessor(this.trackDataService, blockParameters);

    this.registerMarkdownCodeBlockProcessor("places-elevation",
      (source, el, ctx) => elevationProcessor.processCodeBlock(source, el, ctx)
    );

    this.helpCodeBlockProcessor = new PlacesHelpCodeBlockProcessor(this.app, this, this.mapBlockProcessors, () => this.getRegisteredProviders(),
      () => Array.from(this.extensionCodeBlockHandlers.keys()).filter((blockType) => blockType.endsWith('-help')),
      () => [...this.commandRegistrar.getCommandHelp(), ...this.extensionCommandHelp],
      () => this.getRegisteredPopupRenderers(),
      () => [...this.registeredOverlayPresets.values()]);

    for (const helpType of this.helpCodeBlockProcessor.getHelpTypes()) {
      this.registerMarkdownCodeBlockProcessor(helpType,
        (_source, el) => this.helpCodeBlockProcessor.processHelpCodeBlock(helpType, el)
      );
    }

    const referenceProcessor = new PlacesReferenceCodeBlockProcessor(capability => {
      const installed = {
        map: [PlacesPlugin.resolveMapProvider(), ...PlacesPlugin.getAllMapProviders()].filter(Boolean),
        route: this.routeOverlayServices.getNames(),
        snap: this.snapServices.getNames(),
        elevation: this.elevationServices.getNames(),
        trackMatch: this.trackMatchServices.getNames(),
        terrain: this.terrainDemProviders.getNames(),
      };

      return installed[capability];
    });

    this.registerMarkdownCodeBlockProcessor("places-reference",
      (_source, el) => referenceProcessor.processReferenceCodeBlock(el)
    );

    this.registerMarkdownCodeBlockProcessor("places-image-align",
      (source, el, ctx) => this.processImageAlignCodeBlock(source, el, ctx)
    );
  }

  private async processImageAlignCodeBlock(source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext): Promise<void> {
    try {
      const settings = parseCodeBlock(source).settings;

      applyBlockWidth(el, new CodeBlockReader(settings).text('width'));
      const requested = optionalStringSetting(settings, 'mapProvider')?.toLowerCase();
      const availableProviders = this.imageAlignmentProcessors.getNames();

      if (availableProviders.length === 0) {
        renderError(el, {
          icon: "🖼️",
          title: "No Image Alignment Providers",
          message: "Enable a map provider plugin that supports image alignment. `places-help` lists what each installed provider supports.",
          className: "image-align-error"
        });

        return;
      }

      if (requested && !this.imageAlignmentProcessors.has(requested)) {
        renderError(el, {
          icon: "🖼️",
          title: "Image Alignment Provider Not Found",
          message: `"${requested}" does not support image alignment.`,
          className: "image-align-error"
        });
        const helpDiv = el.createDiv({ cls: 'places-help-section' });

        helpDiv.createEl("p", { text: `Providers that do: ${availableProviders.join(", ")}` });

        return;
      }

      const defaultProvider = PlacesPlugin.resolveMapProvider(undefined).toLowerCase();
      const providerName = requested
        ?? (this.imageAlignmentProcessors.has(defaultProvider) ? defaultProvider : availableProviders[0]);

      const processor = this.imageAlignmentProcessors.get(providerName)!;
      const overlayService = this.imageAlignmentOverlayService ??= new OverlayService(this.app);

      await processor(source, el, ctx, {
        loadOverlays: definitions => overlayService.loadOverlays(definitions, undefined, { units: PlacesPlugin.settings.units }),
        formatDistance: value => formatMetersInSystem(meters(value), PlacesPlugin.settings.units, 1),
      });
    } catch (error) {
      rootLogger.error('Error processing places-image-align code block:', error);
      this.renderCodeBlockError(el, 'places-image-align', error);
    }
  }

  private registerDragAndDrop() {
    this.dragDropHandler = new DragDropHandler(this.app, this.overlayImportService, this.trackImportController, () => PlacesPlugin.settings);

    this.registerEvent(this.app.workspace.on("editor-drop", (evt: DragEvent, _editor: Editor) => {
      if (evt.defaultPrevented) {
        return;
      }

      const handled = this.dragDropHandler.handleEditorDrop(evt);

      if (!handled) {
        return;
      }

      evt.preventDefault();
    }));

    // Capture phase (true) intercepts events before Obsidian's default handlers,
    // keeping GPX files from being copied into the vault when handled here.
    this.registerDomEvent(activeDocument, "drop", (evt: DragEvent) => this.dragDropHandler.handleDrop(evt), { capture: true });
    this.registerDomEvent(activeDocument, "dragover", (evt: DragEvent) => this.dragDropHandler.handleDragOver(evt), { capture: true });
    this.registerDomEvent(activeDocument, "dragenter", (evt: DragEvent) => this.dragDropHandler.handleDragEnter(evt), { capture: true });
    this.registerDomEvent(activeDocument, "dragleave", (evt: DragEvent) => this.dragDropHandler.handleDragLeave(evt), { capture: true });
  }

  private subscribeToVaultQueryEvents(): void {
    this.registerEvent(this.app.vault.on('create', file => recordSourcePathCreation(file.path)));
    this.registerEvent(this.app.metadataCache.on('changed', file => {
      PlacesBasesView.metadataChanged(file);
      this.vaultQueryService.invalidateCache(file.path);
      MapRefreshService.getInstance().onSourceContextChanged(file.path);
      this.onTemplateNoteMaybeChanged(file.path);
    }));
    MapRefreshService.getInstance().setQueryRelationResolver(query => this.vaultQueryService.resolveQueryRelations(query));
    this.vaultQueryService.setRefreshHandler({
      onFilesIndexed: (paths, tables) => MapRefreshService.getInstance().onFilesIndexed(paths, tables),
      onFileRemoved: path => MapRefreshService.getInstance().onFileRemoved(path),
      onVaultIndexed: () => MapRefreshService.getInstance().onVaultIndexed(),
      onProviderTablesChanged: tables => MapRefreshService.getInstance().onProviderTablesChanged(tables),
      onIndexSweepComplete: table => MapRefreshService.getInstance().onIndexSweepComplete(table),
    });

    this.registerEvent((this.app.workspace as Events).on('dataview:refresh-views', () => MapRefreshService.getInstance().onDataviewIndexChanged()));

    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      this.vaultQueryService.invalidateCache(oldPath);
      this.vaultQueryService.invalidateCache(file.path);
      MapRefreshService.getInstance().onFileRenamed(oldPath, file.path);
    }));

    this.registerEvent(this.app.workspace.on('active-leaf-change', () => {
      MapRefreshService.getInstance().onLeafChange();
    }));

    this.registerEvent(this.app.vault.on('modify', (file) => {
      MapRefreshService.getInstance().onSourceFileModified(file.path);
      this.onTemplateNoteMaybeChanged(file.path);
    }));

    this.registerEvent(this.app.vault.on('create', (file) => this.onTemplateNoteMaybeChanged(file.path)));
    this.registerEvent(this.app.vault.on('delete', (file) => this.onTemplateNoteMaybeChanged(file.path)));
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      this.onTemplateNoteMaybeChanged(file.path);
      this.onTemplateNoteMaybeChanged(oldPath);
      void this.templateRenameQueue.queue(oldPath, file.path)
        .catch(error => logger.refresh.error('Error updating template references after rename', error));
    }));
  }

  // Templates can live in any note; there is no path test to skip on.
  private onTemplateNoteMaybeChanged(path: string): void {
    this.templateNoteService.changed(path);
  }

  private initializeBasesView() {
    this.registerBasesView("places-map", {
        name: "Places Map",
        icon: "lucide-map",
        factory: (controller, containerEl) => new PlacesBasesView(controller, containerEl, this.vaultQueryService, this.basesLabelCaches),
        options: config => PlacesBasesView.getViewOptions(config, {
          maps: PlacesPlugin.getAllMapProviders(),
          terrain: this.terrainDemProviders.getNames(),
          styles: provider => (this.providerStyles.get(provider) ?? []).map(style => style.id),
        }),
    });
  }

  // loadData answers null both for a vault with no settings yet and for a file
  // it could not parse.
  private async quarantineUnreadableSettings(): Promise<void> {
    const path = `${this.manifest.dir}/data.json`;

    try {
      if (!(await this.app.vault.adapter.exists(path))) return;
      this.settingsUnreadable = true;
      const contents = await this.app.vault.adapter.read(path);
      const kept = `${this.manifest.dir}/data.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;

      await this.app.vault.adapter.write(kept, contents);
      logger.settings.error('Settings file could not be read', { path, size: contents.length, kept });
      new Notice(`Places settings could not be read. A copy was kept as ${kept.split('/').pop()}, and saves are paused until data.json is readable again.`, 0);
    } catch (error) {
      logger.settings.error('Settings file could not be set aside', error);
    }
  }

  private traceStartupPreviews(): void {
    let active = true;
    const restore: Array<() => void> = [];
    const install = () => {
      for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
        const view = leaf.view;

        if (!(view instanceof MarkdownView)) continue;
        const preview = view.previewMode;

        if (!preview || seen.has(preview)) continue;
        seen.add(preview);
        const original = preview.rerender.bind(preview);
        const descriptor = Object.getOwnPropertyDescriptor(preview, 'rerender');
        const traced = (...args: Parameters<typeof original>) => {
          if (!active) return original(...args);
          rootLogger.scope('MapSurface').debug('Markdown preview rerender', {
            source: view.file?.path, full: args[0], callers: previewCallers(),
          });

          return original(...args);
        };

        preview.rerender = traced;
        restore.push(() => {
          if (preview.rerender !== traced) return;
          if (descriptor) Object.defineProperty(preview, 'rerender', descriptor);
          else Reflect.deleteProperty(preview, 'rerender');
        });
      }
    };
    const seen = new WeakSet<object>();
    const ref = this.app.workspace.on('layout-change', install);
    const stop = () => {
      if (!active) return;
      active = false;
      this.app.workspace.offref(ref);
      for (const undo of restore.splice(0)) undo();
    };
    const timer = window.setTimeout(stop, 15000);

    this.register(() => {
      window.clearTimeout(timer);
      stop();
    });
    install();
  }

  private async applyDebugLogFileSetting(): Promise<void> {
    const wanted = PlacesPlugin._settings.developerMode;

    if (wanted === Boolean(this.debugLogFile)) return;

    if (!wanted) {
      const file = this.debugLogFile;

      this.debugLogFile = null;
      await file?.stop();

      return;
    }

    this.debugLogFile = await DebugLogFile.start(this.app, this.manifest.id);
  }

  override onunload(): void {
    void this.debugLogFile?.stop();
    this.debugLogFile = null;
    TileCache.configureUsageSink(null);
    trackPreparation.dispose();
    this.basesLabelCaches.clear();

    this.extensionReloads.dispose();
    this.settingsTab = null;

    this.templateRenameQueue.dispose();

    this.vaultQueryService.cleanup();

    MapRefreshService.getInstance().cleanup();

    void TileCache.shutdown();
    void PlacesPlugin.flushApiStatsSave(false);
  }
}
