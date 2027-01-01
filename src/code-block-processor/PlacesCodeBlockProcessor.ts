import { getSharedSelection, publishSharedSelection, subscribeSharedSelection } from '../services/SharedSelectionStore';
import { parameterOptionQueries } from '../services/QueryTableScope';
import { parseCodeBlock, queryUsesRoot } from 'places/core';
import { TemplateNotFoundError } from '../services/BlockTemplateResolver';
import { logger, createPerformanceMonitor } from "places-shared/utils";
import { MarkdownPostProcessorContext, MarkdownRenderChild, App, Component } from "obsidian";
import { hasTrackData, hasTrackLine } from "places-shared/place";
import { collectViewportTrackCandidates, selectViewportTracks } from "places-shared/track";
import { Coordinate, parseNamedCoordinate } from "places-shared/geo";
import { MapPlace, Overlay, type OverlayResult } from "places-shared/overlay";
import { dispatchMapTrackSelection, onMapTrackSelection, TRACK_PLAYBACK_POSITION_EVENT } from "places-shared/map";
import type { TrackPointEventDetail } from "places-shared/map";
import { buildMapSurfacePlan, buildLoadingMapPlan } from "../services/MapSurfacePlan";
import { EMPTY_BOUNDS_SIGNATURE, resolveCameraIntent, type MapCameraIntent, type MapRenderPlan } from "places-shared/render";
import { DEFAULT_MAP_HEIGHT, DEFAULT_MARKER_ICON, MapContextAction, MapBlockSettings, buildSettingsTrace, type MapSourceContext, type MapPrepareTimings, type MapTrackLoader, type ResolvedMapConfig, type TrackBuilderConfig } from "places-shared/settings";
import { IMapBlockProcessor } from "places-shared/services";
import { type PlaceProviderExport } from "places-shared/obsidian/services";
import { ServiceRegistry } from "../services/ServiceRegistry";
import { renderErrorWithHelp, getErrorMessage, roundTo, isRecord } from "places-shared/utils";
import PlacesPlugin from "../main";
import { PlaceDataService } from "../services/PlaceDataService";
import { PlacesHelpCodeBlockProcessor } from "./PlacesHelpCodeBlockProcessor";
import { OverlayService, resolveOverlayPath } from "../services/OverlayService";
import { MapRefreshService, mapIsHidden } from "../services/MapRefreshService";
import { createMapRefreshInputResolver, watchBlockTemplates } from "./MapRefreshInputs";
import { mapBlockSource } from "./MapBlockViewport";
import { MapCleanupRenderChild } from "./MapCleanupRenderChild";
import type { CodeBlockStartup } from '../services/CodeBlockStartup';
import { RenderStalenessGuard } from "places-shared/obsidian/ui";
import { isProviderSnapshotError, VaultQueryPreparingError } from '../services/VaultQueryServiceBase';
import { queryFailure, renderVaultQueryWaitingState } from "./VaultQueryWaitingState";
import { QueryPreparationCanceled, VaultQueryService } from "../services/VaultQueryService";
import { getMapSurfaceController } from "../services/MapSurfaceControllers";
import { RouteOverlayGenerator } from "../services/RouteOverlayGenerator";
import { configurationErrors, type ResolvedMapSettings } from "../services/MapSettingsResolver";
import { createOverlayLoadProgress, handleSearchResultAction, preparePlaceActions, SET_SELECTION_ACTION_ID, renderMapContentErrors, type MapContentError } from "../services/MapSurfaceChrome";
import { applyBlockWidth, createFloatingRefreshButton, renderSettingsTraceView } from "places-shared/obsidian/ui";
import { MAP_VIEW_LABEL, openNoteMap } from '../views/NoteMapView';
import { cleanupMapContainer } from "../services/MapSurfaceCleanup";
import { renderMapSurface, type MapSurfaceRenderResult } from "../services/MapSurfaceRenderer";
import { MapLoadingProgress } from '../ui/MapLoadingProgress';
import { collectedPlacesOf, type CollectedPlaces, PlacesRenderPreparer, parseDebugModes, type PreparePhase, type PreparedPlacesRender } from "../services/PlacesRenderPreparer";
import { removeParameterDebugPanel, renderParameterDebugPanel } from "../ui/ParameterDebugView";
import type { TemplateNoteService } from "../services/TemplateNoteService";
import { placeSourcePaths } from "places-shared/settings";
import { blockSyntaxErrorOptions } from "./BlockSyntaxErrorOptions";
import { BlockSyntaxError } from "places-shared/settings";
import { CodeBlockRegistry } from "../services/CodeBlockRegistry";
import { writePointParameter, BlockParameterScopes, createBlockParameterTransform, parameterStripSettings, reserveMapControls, type BlockParameterTransform, type MapParameterContext } from "../services/ParameterScopes";
import type { ParameterChange, ParameterScope } from "vaultquery/api";
import { readNoteProperties } from "../services/NoteProperties";
import { createLiveCodeBlockContext, resolveVaultLink } from '../services/SourcePathRenames';
import { TrackDataService } from "../services/TrackDataService";
import { clearEmptyMapHelp, renderEmptyMapHelp, shouldShowEmptyMapHelp } from "./EmptyMapHelp";
import { MapViewportBuffer, mapViewportBindings, queryUsesMapViewport, readMapViewport, resolveMapViewportQuery, subscribeMapViewportQuery, viewportParameterNames, viewportParameterValues, type MapViewportQueryContext } from "../services/MapViewportQuery";

// Per-place action id for storing the place under the block's selectionParameter.
const MAP_PARAMETER_DELAY_MS = 40;
const mapOrigins = new WeakMap<HTMLElement, { id: string }>();
let nextMapOrigin = 0;

function mapOrigin(container: HTMLElement): { id: string } {
  let origin = mapOrigins.get(container);

  if (!origin) {
    origin = { id: `map:${++nextMapOrigin}` };
    mapOrigins.set(container, origin);
  }

  return origin;
}

function selectionWritesParameters(settings: Record<string, unknown>): boolean {
  const selection = settings.selection;

  if (!isRecord(selection)) return false;

  return [selection.itemParameter, selection.pointParameter, selection.viewportParameter].some(value => typeof value === 'string' && value.trim() !== '');
}

const REFRESH_WARNING_THRESHOLD_MS = 500;

const PREPARE_CANCELLATION_ATTEMPTS = 10;

export class PlacesCodeBlockProcessor {
  private helpProcessor: PlacesHelpCodeBlockProcessor;
  private overlayService: OverlayService;
  private renderPreparer: PlacesRenderPreparer;

  private async rerenderMapBlock(source: string, container: HTMLElement, ctx: MarkdownPostProcessorContext, trackBuilder?: TrackBuilderConfig): Promise<void> {
    const oldMapContainer = container.querySelector<HTMLElement>('.places-map-container');

    if (oldMapContainer) {
      cleanupMapContainer(oldMapContainer);
    }

    container.empty();

    await this.processMarkdownCodeBlock(source, container, ctx, trackBuilder);
  }

  private async prepareThroughDataChanges(run: () => Promise<PreparedPlacesRender>, guard: RenderStalenessGuard, surface: () => MapSurfaceRenderResult | undefined): Promise<PreparedPlacesRender> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await run();
      } catch (error) {
        const controller = surface()?.controller;

        if (!(error instanceof QueryPreparationCanceled) || guard.superseded || !controller || controller.getState().disposed || attempt >= PREPARE_CANCELLATION_ATTEMPTS) {
          throw error;
        }

        logger.debug('preparation canceled by a data change; preparing again on the same surface', { attempt });
      }
    }
  }

  private renderRefreshableError(el: HTMLElement, source: string, ctx: MarkdownPostProcessorContext, options: Parameters<typeof renderErrorWithHelp>[1], trackBuilder?: TrackBuilderConfig, query?: string): HTMLElement {
    const mapContainer = el.querySelector<HTMLElement>('.places-map-container');

    if (mapContainer) cleanupMapContainer(mapContainer);
    el.empty();
    const errorElement = renderErrorWithHelp(el, options);
    const resolveRefreshInputs = createMapRefreshInputResolver(el, source, ctx);
    const refreshService = MapRefreshService.getInstance();
    const refresh = async (currentSourcePath = ctx.sourcePath): Promise<void> => {
      refreshService.unregisterMap(errorElement);
      const inputs = resolveRefreshInputs(currentSourcePath);

      await this.rerenderMapBlock(inputs.source, el, inputs.ctx, trackBuilder);
    };

    if (query) {
      refreshService.registerMap(errorElement, {
        sourcePath: ctx.sourcePath, query, usesVaultQuery: true, usesDataview: false, refresh,
      });
      ctx.addChild(new class extends MarkdownRenderChild {
        override onunload(): void { refreshService.unregisterMap(errorElement); }
      }(errorElement));
    }

    createFloatingRefreshButton({
      ctx,
      buttonContainer: errorElement.createDiv('places-floating-buttons'),
      ariaLabel: 'Refresh Places block',
      progressHost: errorElement,
      onRefresh: () => refresh(),
      onError: error => logger.warn('Places error refresh failed', error),
    });

    return errorElement;
  }

  // Maps render in hover previews for other files while preventing
  // infinite recursion when a map links to its own note.
  private isRecursiveRender(el: HTMLElement, sourcePath: string): boolean {
    const popover = el.closest('.popover.hover-popover');

    if (!popover) return false;

    const escapedPath = CSS.escape(sourcePath);

    return popover.ownerDocument.querySelector(`.places-map-container[data-source-path="${escapedPath}"]`) !== null;
  }

  constructor(
    private app: App,
    private component: Component,
    private placeDataService: PlaceDataService,
    mapBlockProcessors: ServiceRegistry<IMapBlockProcessor>,
    getProviders: () => readonly PlaceProviderExport[],
    private vaultQueryService: VaultQueryService,
    private trackDataService: TrackDataService,
    routeOverlayGenerator: RouteOverlayGenerator | undefined,
    templateNotes: TemplateNoteService | undefined,
    defaultTemplate: (() => string) | undefined,
    private parameterScopes: BlockParameterScopes,
    private startup: CodeBlockStartup,
  ) {
    this.helpProcessor = new PlacesHelpCodeBlockProcessor(this.app, this.component, mapBlockProcessors, getProviders);
    this.overlayService = new OverlayService(app, id => PlacesPlugin.getOverlayPreset(id));
    this.renderPreparer = new PlacesRenderPreparer(placeDataService, this.overlayService, routeOverlayGenerator, templateNotes, defaultTemplate);
    this.component.register(MapRefreshService.getInstance().onDataChanged(change => this.renderPreparer.invalidateCompleted(change)));
  }

  pruneExpiredResults(): void {
    this.renderPreparer.pruneExpiredResults();
  }

  private readonly awaitedNoteIndex = new WeakSet<HTMLElement>();

  private renderWhenNoteIndexed(el: HTMLElement, source: string, ctx: MarkdownPostProcessorContext, guard: RenderStalenessGuard, trackBuilder?: TrackBuilderConfig): void {
    guard.register(this.startup.waitForNote(el, ctx, () => {
      if (guard.superseded) return;
      el.empty();
      void this.processMarkdownCodeBlock(source, el, ctx, trackBuilder);
    }));
  }

  async processMarkdownCodeBlock(source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext, trackBuilder?: TrackBuilderConfig): Promise<void> {
    if (ctx?.sourcePath && this.isRecursiveRender(el, ctx.sourcePath)) {
      el.createDiv({
        cls: 'places-popover-placeholder',
        text: '🗺️ Map preview not available (self-reference)'
      });

      return;
    }

    const stalenessGuard = new RenderStalenessGuard(el, ctx.sourcePath, PlacesPlugin.settings.developerMode);

    ctx.addChild(stalenessGuard);
    const Observer = el.ownerDocument?.defaultView?.ResizeObserver;

    if (Observer && mapIsHidden(el)) {
      const observer = new Observer(() => {
        if (stalenessGuard.superseded || mapIsHidden(el)) return;
        observer.disconnect();
        void this.processMarkdownCodeBlock(source, el, ctx, trackBuilder);
      });

      stalenessGuard.register(() => observer.disconnect());
      observer.observe(el);

      return;
    }
    let loadingSurface: MapSurfaceRenderResult | undefined;
    let previewRender: Promise<void> | undefined;
    let releaseControls: (() => void) | undefined;
    const loadingProgress = new MapLoadingProgress(el, () => this.vaultQueryService.getLoadingProgress());

    ctx.addChild(loadingProgress);
    let hasInitialView = false;
    let query: string | undefined;

    try {
      const parsed = parseCodeBlock(source);
      const height = parsed.settings.height;

      el.setCssProps({ '--places-map-height': typeof height === 'string' && height.trim() ? height : DEFAULT_MAP_HEIGHT });
      watchBlockTemplates(el, source, ctx, parsed.settings, stalenessGuard,
        (src, container, context) => this.rerenderMapBlock(src, container, context, trackBuilder));
      const reportPhase = (phase: PreparePhase): void => {
        loadingProgress.setPhase(phase);
      };
      const mapSource = mapBlockSource(ctx, el, source, this.app.vault.getFileByPath(ctx.sourcePath));
      const viewportBuffer = new MapViewportBuffer();
      const prepared = await this.prepareThroughDataChanges(() => this.renderPreparer.prepare({
        source, parsed,
        ctx,
        mode: 'initial',
        transformBlock: this.createBlockTransform(el, ctx, mapSource),
        readInitialViewport: async () => {
          if (!hasInitialView) return undefined;
          await previewRender;
          if (!loadingSurface) return undefined;

          return viewportBuffer.read(loadingSurface.provider?.getMapControlHandle?.(loadingSurface.mapContainer));
        },
        mapConfigOverrides: trackBuilder ? { trackBuilder } : undefined,
        supportsLiveVisibility: name => PlacesPlugin.getMapProvider(name)?.supportsLiveMarkerVisibility === true,
        onPhase: reportPhase,
        signal: stalenessGuard.signal,
        isCanceled: () => stalenessGuard.superseded || loadingSurface?.controller?.getState().disposed === true,
        isPriorityPlace: place => {
          if (!hasInitialView || !loadingSurface) return false;
          const bounds = loadingSurface.provider?.getMapControlHandle?.(loadingSurface.mapContainer)?.getBounds?.();

          return Boolean(bounds?.isValid() && selectViewportTracks(collectViewportTrackCandidates([place]), bounds, {
            worldCopies: loadingSurface.provider?.getRendererCapabilities?.().worldCopies !== false, isActive: () => false,
          }).desired.length);
        },
        onBatch: async partial => {
          await previewRender;
          const controller = loadingSurface?.controller;

          if (!controller || stalenessGuard.superseded || controller.getState().disposed) return;

          if (controller.storesPlansOnly()) return;

          this.applyPlaceActions(partial.places, partial.blockSettings.selectionParameter, ctx.sourcePath);
          const runtime = this.createPlanRuntime(el, ctx, mapSource, () => stalenessGuard.superseded);
          const { plan } = buildMapSurfacePlan({
            ...runtime, dataState: 'loading', places: partial.places, overlays: [],
            resolved: partial.resolvedSettings,
            markerVisibilityHiddenIds: partial.liveVisibility?.hiddenIds, popupDebug: partial.popupDebug,
          });

          controller.setPlan(plan, { source: 'places-batch' });

          await controller.reconcile();
        },
        onSettingsReady: settings => {
          query = settings.blockSettings.query;
          if (previewRender || stalenessGuard.superseded || !PlacesPlugin.getMapProvider(settings.providerName)) return;
          const planRuntime = this.createPlanRuntime(el, ctx, mapSource, () => stalenessGuard.superseded);
          const camera = resolveCameraIntent(settings.resolvedSettings.config, mapSource);
          const previewPlan = buildLoadingMapPlan({
            camera,
            perf: createPerformanceMonitor('places-preview-plan', { sourcePath: ctx.sourcePath }, { enabled: PlacesPlugin.settings.developerMode }),
            ...planRuntime,
            resolved: settings.resolvedSettings,
          });

          hasInitialView = camera.kind === 'explicit';
          applyBlockWidth(el, settings.resolvedSettings.config.width);
          releaseControls = reserveMapControls(el, settings.rawBlockSettings, 'below', ctx);
          previewRender = renderMapSurface({
            host: el, ctx, providerName: settings.providerName,
            renderPlan: previewPlan,
            height: settings.blockSettings.height ?? '', sourcePath: ctx.sourcePath,
            registerCleanup: false,
            onRerenderRequested: () => this.rerenderMapBlock(source, el, ctx, trackBuilder),
            onPlanApplied: plan => {
              if (plan.places.length > 0 || plan.overlays.length > 0) {
                clearEmptyMapHelp(el);
              }
            },
            chrome: { onRefresh: async () => {
              if (!await MapRefreshService.getInstance().refreshContainerNow(el)) {
                const inputs = createMapRefreshInputResolver(el, source, ctx)(ctx.sourcePath);

                await this.rerenderMapBlock(inputs.source, el, inputs.ctx, trackBuilder);
              }
            } },
          }).then(surface => {
            if (stalenessGuard.superseded || !surface.rendered || !surface.controller) {
              cleanupMapContainer(surface.mapContainer);
              surface.mapContainer.remove();

              return;
            }

            loadingSurface = surface;
            ctx.addChild(new MapCleanupRenderChild(el));
          }).catch(error => logger.debug('Base map preview unavailable; continuing normal render', error));
        },
      }), stalenessGuard, () => loadingSurface);

      loadingProgress.setPhase({ kind: 'map' });
      await previewRender;

      if (stalenessGuard.superseded || prepared.unchangedData) return;

      const { blockSettings, places, asyncOverlayLoad } = prepared;
      const overlays = prepared.initialOverlays;

      if (places.length === 0 && overlays.length === 0 && prepared.sourcesUnreadable === true && !this.awaitedNoteIndex.has(el)) {
        this.awaitedNoteIndex.add(el);
        this.renderWhenNoteIndexed(el, source, ctx, stalenessGuard, trackBuilder);

        return;
      }

      const resolvedConfig = prepared.resolvedSettings.config;
      const mapTools = PlacesPlugin.getMapTools();
      const collection = collectedPlacesOf(prepared);
      const toolErrors = await this.contributeToolPlaces(resolvedConfig, places, ctx.sourcePath, { validate: true });

      const allOverlayErrors = this.collectPreparedErrors(prepared, places, toolErrors);

      if (places.length === 0 && overlays.length === 0 && !asyncOverlayLoad) {
        if (allOverlayErrors.length > 0) {
          const errorContainer = this.renderRefreshableError(el, source, ctx, {
            icon: "⚠️",
            title: "Failed to load map content",
            className: "overlay-error"
          }, trackBuilder);
          const errorList = errorContainer.createEl("ul");

          for (const err of allOverlayErrors) {
            errorList.createEl("li", { text: `[${err.type}] ${err.path}: ${err.error}` });
          }

          return;
        }

        if (stalenessGuard.superseded) return;
        await this.renderMap(places, [], el, blockSettings, prepared.rawBlockSettings, prepared.resolvedSettings, source, ctx, mapSource, [], undefined, undefined, trackBuilder, undefined, prepared.prepareTimings, prepared.popupDebug, () => stalenessGuard.superseded, loadingSurface, collection, prepared.isDataStale, prepared.calendarMonth, viewportBuffer);
        this.renderDebugTraces(el, prepared);
        const showHelp = !resolvedConfig.basemap && shouldShowEmptyMapHelp(
          blockSettings.showHelpWithEmptyMap,
          PlacesPlugin.settings.showHelpWithEmptyMap,
          mapTools.some(factory =>
              factory.suppressEmptyMapHelp === true
              && resolvedConfig.tools[factory.id] !== undefined
              && resolvedConfig.tools[factory.id] !== false)
        );

        if (showHelp) {
          renderEmptyMapHelp(el, host => this.helpProcessor.renderPlaceMethods(host));
        }

        return;
      }

      if (stalenessGuard.superseded) return;

      await this.renderMap(places, overlays, el, blockSettings, prepared.rawBlockSettings, prepared.resolvedSettings, source, ctx, mapSource, allOverlayErrors, asyncOverlayLoad, prepared.dataFingerprint, trackBuilder, prepared.liveVisibility, prepared.prepareTimings, prepared.popupDebug, () => stalenessGuard.superseded, loadingSurface, collection, prepared.isDataStale, prepared.calendarMonth, viewportBuffer);
      this.renderDebugTraces(el, prepared);
    } catch (error) {
      await previewRender;
      if (stalenessGuard.superseded) return;

      if (error instanceof QueryPreparationCanceled) {
        if (!loadingSurface?.controller?.getState().disposed) await this.rerenderMapBlock(source, el, ctx, trackBuilder);

        return;
      }

      const failure = queryFailure(error);

      if (failure instanceof VaultQueryPreparingError) {
        renderVaultQueryWaitingState(el, source, ctx,
          (src, container, context) => this.rerenderMapBlock(src, container, context, trackBuilder),
          { providerWait: failure.providerWait, preview: loadingSurface?.mapContainer, readIndexProgress: () => this.vaultQueryService.getLoadingProgress() });

        return;
      }

      if (failure) {
        this.renderRefreshableError(el, source, ctx, failure, trackBuilder, query);
        return;
      }

      logger.error('Error processing places code block:', error);

      if (error instanceof BlockSyntaxError) {
        this.renderRefreshableError(el, source, ctx, blockSyntaxErrorOptions("places", error), trackBuilder);

        return;
      }

      if (error instanceof TemplateNotFoundError) {
        this.renderRefreshableError(el, source, ctx, {
          icon: "⚠️",
          title: "Unknown Template",
          message: error.message,
          helpSections: [{
            type: "text",
            title: "A template is a places-template code block. Check that:",
            items: [
              "the name resolves to a note, exactly as a [[link]] to it would",
              "that note contains a places-template block",
              "a #heading reference names the heading the block sits under",
            ],
          }],
        }, trackBuilder);

        return;
      }

      this.renderRefreshableError(el, source, ctx, { icon: "⚠️", title: "Error", message: getErrorMessage(error) }, trackBuilder, query);
    } finally {
      releaseControls?.();
      loadingProgress.remove();
    }
  }

  private createBlockTransform(container: HTMLElement, ctx: MarkdownPostProcessorContext, mapSource: MapSourceContext, onErrors?: (errors: string[]) => void, getViewport?: () => MapViewportQueryContext | undefined): BlockParameterTransform {
    const context = createLiveCodeBlockContext(this.app, ctx);

    return settings => {
      const viewport = getViewport?.();
      const transform = createBlockParameterTransform(
        settings => this.parameterScopes.scopeFor(container, context, settings, {
          order: mapSource.viewportId ? Number(mapSource.viewportId) : mapSource.lineStart,
          delayMs: MAP_PARAMETER_DELAY_MS,
          bindings: { map: mapViewportBindings(viewport) },
          always: selectionWritesParameters(settings),
          onChange: change => this.onMapParameterChange(container, change),
        }),
        onErrors,
        () => readNoteProperties(this.app, context.sourcePath),
      );

      return transform(getViewport && typeof settings.query === 'string' ? { ...settings, query: resolveMapViewportQuery(settings.query, viewport) } : settings);
    };
  }

  private onMapParameterChange(container: HTMLElement, change: ParameterChange): void {
    if (change.origin === mapOrigins.get(container)) return;
    void MapRefreshService.getInstance().refreshContainerNow(container, { parameters: true });
  }

  private async contributeToolPlaces(config: ResolvedMapConfig, places: MapPlace[], sourcePath: string, options: { validate?: boolean } = {}): Promise<MapContentError[]> {
    const errors: MapContentError[] = [];
    const trackLoader = this.createToolTrackLoader();

    for (const factory of PlacesPlugin.getMapTools()) {
      const toolConfig = config.tools[factory.id];

      if (toolConfig === undefined || toolConfig === false) continue;

      if (options.validate && factory.validateToolConfig) {
        try {
          factory.validateToolConfig(toolConfig);
        } catch (error) {
          errors.push({ path: `tools.${factory.id}`, error: getErrorMessage(error), type: 'Tool' });
          continue;
        }
      }

      if (!factory.contributePlaces) continue;

      try {
        const contributed = await factory.contributePlaces({ source: { path: sourcePath }, config, toolConfig, trackLoader });
        const existingPaths = new Set(places.map(place => place.filePath).filter((path): path is string => !!path));

        for (const place of contributed) {
          if (place.filePath && existingPaths.has(place.filePath)) continue;
          places.push(place);
          if (place.filePath) existingPaths.add(place.filePath);
        }
      } catch (error) {
        errors.push({ path: `tools.${factory.id}`, error: getErrorMessage(error), type: 'Tool' });
      }
    }

    return errors;
  }

  private createToolTrackLoader(): MapTrackLoader {
    return {
      resolveTrackPath: (pathSetting, sourcePath) => this.trackDataService.resolveTrackFile(pathSetting, sourcePath)?.path,
      loadTrackFromPath: (pathSetting, sourcePath, options) => this.trackDataService.loadTrackFromPath(pathSetting, sourcePath, options),
      loadTrackPlaceFromPath: (pathSetting, sourcePath) => Promise.resolve(this.placeDataService.loadTrackPlaceFromPath(pathSetting, sourcePath)),
    };
  }

  private createPlanRuntime(container: HTMLElement, ctx: MapParameterContext, mapSource: MapSourceContext, isStale?: () => boolean) {
    const contextMenuActions = this.createLocationParameterActions(container);

    if (ctx.noteViewAction) {
      contextMenuActions.push(ctx.noteViewAction);
    } else if (mapSource.lineStart !== undefined) {
      contextMenuActions.push({
        text: MAP_VIEW_LABEL,
        icon: '🗺️',
        onClick: () => openNoteMap(this.app, ctx.sourcePath, mapSource.lineStart),
      });
    }

    return {
      surfaceKind: 'places-block' as const,
      source: mapSource,
      onPlaceAction: this.createPlaceActionHandler({ get sourcePath() { return ctx.sourcePath; }, container }),
      contextMenuActions,
      trackLoader: this.createToolTrackLoader(),
      mapTools: PlacesPlugin.getMapTools(),
      isStale,
    };
  }

  private collectPreparedErrors(prepared: PreparedPlacesRender, places: readonly MapPlace[], extra: readonly MapContentError[]): MapContentError[] {
    return [
      ...(prepared.labelTemplateResult?.errors || []).map(e => ({ path: e.filePath || e.placeName, error: e.message, type: 'Label Template' })),
      ...configurationErrors(prepared.resolvedSettings),
      ...(prepared.parameterErrors ?? []).map(error => ({ path: 'queryParameters', error, type: 'Query Parameter' })),
      ...(prepared.queryErrors ?? []).map(error => ({ ...error, type: 'Query' })),
      ...this.collectStoredOverlayErrors(places),
      ...extra,
    ];
  }

  private async renderMap(
    places: MapPlace[],
    overlays: Overlay[],
    container: HTMLElement,
    blockSettings: MapBlockSettings,
    rawBlockSettings: Record<string, unknown>,
    builtPreviewSettings: ResolvedMapSettings,
    source: string,
    ctx: MarkdownPostProcessorContext,
    mapSource: MapSourceContext,
    overlayErrors: MapContentError[] = [],
    asyncOverlayLoad?: Promise<OverlayResult>,
    initialDataFingerprint?: string,
    trackBuilder?: TrackBuilderConfig,
    liveVisibility?: { hiddenIds: string[] },
    prepareTimings?: MapPrepareTimings,
    popupDebug?: PreparedPlacesRender['popupDebug'],
    isStale?: () => boolean,
    loadingSurface?: MapSurfaceRenderResult,
    initialCollection?: CollectedPlaces,
    isDataStale?: () => boolean,
    calendarMonth?: number,
    viewportBuffer = new MapViewportBuffer(),
  ): Promise<void> {
    let loaded: OverlayResult | undefined;
    let overlayProgress: ReturnType<typeof createOverlayLoadProgress> | undefined;
    let lastDataFingerprint = initialDataFingerprint;
    let lastCollection = initialCollection;
    const providerName = PlacesPlugin.resolveMapProvider(blockSettings.mapProvider);

    applyBlockWidth(container, builtPreviewSettings.config.width);

    const origin = mapOrigin(container);
    const registeredToolIds = new Set(PlacesPlugin.getMapTools().map(tool => tool.id));

    for (const toolId of Object.keys(builtPreviewSettings.config.tools)) {
      if (!registeredToolIds.has(toolId)) {
        overlayErrors.push({ path: `tools.${toolId}`, error: `No installed extension registered the "${toolId}" map tool.`, type: 'Tool' });
      }
    }

    let selectablePlaces = places;
    const selectionParameter = blockSettings.selectionParameter?.trim();
    const selectionPointParameter = blockSettings.selectionPointParameter?.trim();
    const selectionChannel = blockSettings.selectionChannel?.trim() || 'primary';

    {
      const selectionLifecycle = new MarkdownRenderChild(container);

      selectionLifecycle.register(onMapTrackSelection(container, selection => {
        if (selection.coordinate) return;
        publishSharedSelection(ctx.sourcePath, {
          kind: hasTrackData(selection.place) ? 'track' : 'place',
          id: selection.place.filePath ?? selection.place.name,
          label: selection.place.name,
          path: selection.place.filePath,
          data: { origin: origin.id },
        }, selectionChannel);

        if (selectionParameter && selection.intent === 'commit') {
          this.parameterScopes.peek(container)?.set({ [selectionParameter]: selection.place.filePath ?? selection.place.name });
        }
      }));

      if (selectionPointParameter) {
        selectionLifecycle.register(subscribeSharedSelection(ctx.sourcePath, selection => {
          if (selection?.kind !== 'track-point' || !selection.coordinate || selection.data?.origin === 'restore') return;
          if (!selectablePlaces.some(p => selection.path ? p.filePath === selection.path : p.name === selection.id)) return;
          const { latitude, longitude } = selection.coordinate;

          writePointParameter(this.parameterScopes.peek(container), selectionPointParameter, latitude, longitude, origin);
        }, selectionChannel));
        const onTrackPosition = (event: CustomEvent<TrackPointEventDetail | null>): void => {
          const detail = event.detail;

          if (!detail || detail.latitude === undefined || detail.longitude === undefined) return;
          writePointParameter(this.parameterScopes.peek(container), selectionPointParameter, detail.latitude, detail.longitude, origin);
        };

        container.addEventListener(TRACK_PLAYBACK_POSITION_EVENT, onTrackPosition);
        selectionLifecycle.register(() => container.removeEventListener(TRACK_PLAYBACK_POSITION_EVENT, onTrackPosition));
      }

      ctx.addChild(selectionLifecycle);
    }

    this.applyPlaceActions(places, blockSettings.selectionParameter, ctx.sourcePath);

    const buildPlan = (input: {
      places: MapPlace[];
      overlays: Overlay[];
      resolvedSettings: ResolvedMapSettings;
      camera?: MapCameraIntent;
      liveVisibility?: { hiddenIds: string[] };
      popupDebug?: PreparedPlacesRender['popupDebug'];
      prepareTimings?: MapPrepareTimings;
    }) => {
      return buildMapSurfacePlan({
        perf: createPerformanceMonitor('places-plan', { sourcePath: ctx.sourcePath, places: input.places.length }, { enabled: PlacesPlugin.settings.developerMode }),
        ...this.createPlanRuntime(container, ctx, mapSource, isStale),
        places: input.places,
        overlays: loaded?.overlays.length ? [...input.overlays, ...loaded.overlays] : input.overlays,
        overlayPresetRequests: loaded?.presetRequests,
        resolved: input.resolvedSettings,
        camera: input.camera,
        markerVisibilityHiddenIds: input.liveVisibility?.hiddenIds,
        popupDebug: input.popupDebug,
        prepareTimings: input.prepareTimings,
      });

    };

    const planPerf = createPerformanceMonitor('places-block-plan', { sourcePath: ctx.sourcePath, places: places.length }, { enabled: PlacesPlugin.settings.developerMode });
    const built = planPerf.measure('build-plan', () => buildPlan({
      places, overlays, resolvedSettings: builtPreviewSettings,
      liveVisibility, popupDebug, prepareTimings,
    }));
    const renderPlan = built.plan;
    let awaitingInitialData = renderPlan.boundsSignature === EMPTY_BOUNDS_SIGNATURE;

    overlayErrors.push(...built.errors);

    const rerenderMap = async (): Promise<void> => {
      await this.rerenderMapBlock(source, container, ctx, trackBuilder);
    };

    const surface = loadingSurface ?? await renderMapSurface({
      host: container,
      providerName,
      ctx,
      height: blockSettings.height ?? '',
      sourcePath: ctx.sourcePath,
      registerCleanup: false,
      renderPlan,
      onRerenderRequested: rerenderMap,
      onPlanApplied: plan => {
        if (plan.places.length > 0 || plan.overlays.length > 0) {
          clearEmptyMapHelp(container);
        }
      },
      chrome: { onRefresh: () => MapRefreshService.getInstance().refreshContainerNow(container) },
    });

    if (!surface.rendered || !surface.provider || !surface.config || !surface.controller) {
      return;
    }

    if (loadingSurface) {
      surface.controller.setPlan(renderPlan, { source: 'places-ready' });
      await surface.controller.reconcile();
      if (surface.controller.getState().disposed) return;
      surface.config = renderPlan.config;
      surface.clusteringEnabled = renderPlan.clusteringEnabled;
    }

    if (selectionPointParameter) {
      const value = this.parameterScopes.peek(container)?.values([selectionPointParameter])[selectionPointParameter];
      const coordinate = typeof value === 'string' ? parseNamedCoordinate(value) : undefined;

      const current = getSharedSelection(ctx.sourcePath, selectionChannel);

      if (coordinate && (!current || current.kind === 'track')) {
        const selected = selectionParameter ? this.parameterScopes.peek(container)?.values([selectionParameter])[selectionParameter] : undefined;
        const tracks = renderPlan.places.filter(hasTrackLine);
        const target = current?.path ?? selected;
        const track = target ? tracks.find(p => (p.filePath ?? p.name) === target) : tracks.length === 1 ? tracks[0] : undefined;

        if (track) publishSharedSelection(ctx.sourcePath, {
          kind: 'track-point', path: track.filePath, id: track.filePath ?? track.name, coordinate, data: { origin: 'restore' },
        }, selectionChannel);
      }
    }

    const mapContainer = surface.mapContainer;
    const mapProvider = surface.provider;
    const controller = surface.controller;

    if (!loadingSurface) ctx.addChild(new MapCleanupRenderChild(container));

    const recordAppliedPlan = (plan: MapRenderPlan, state: ReturnType<typeof controller.getState>) => {
      if (state.appliedPlanSignature !== plan.signature) return;
      selectablePlaces = plan.places;
      if (plan.boundsSignature !== EMPTY_BOUNDS_SIGNATURE
        && (plan.camera.kind !== 'fit-data' || state.fittedBoundsSignature === plan.boundsSignature)) {
        awaitingInitialData = false;
      }
    };

    const retryContent = () => MapRefreshService.getInstance().refreshContainerNow(container);
    const finishOverlays = async (load: Promise<OverlayResult>, input: Parameters<typeof buildPlan>[0]) => {
      const progress = overlayProgress = createOverlayLoadProgress(container);
      const stale = () => overlayProgress !== progress || isStale?.() || controller.getState().disposed;

      try {
        const result = await load;

        if (stale()) return;
        renderMapContentErrors(container, result.errors.map(error => ({ ...error, type: 'Overlay' })), 'places-map-overlay-error', retryContent);
        if (!result.overlays.length && !result.presetRequests?.length && (!loaded || result.errors.length)) return;
        loaded = result;
        const next = buildPlan({ ...input, liveVisibility });

        renderMapContentErrors(container, next.errors, 'places-async-overlay-plan-error', retryContent);
        controller.setPlan(next.plan, { source: 'async-overlays' });
        await controller.reconcile();
        if (!stale()) recordAppliedPlan(next.plan, controller.getState());
      } catch (error) {
        if (!stale()) renderMapContentErrors(container, [{
          path: 'overlays', error: getErrorMessage(error), type: 'Overlay',
        }], 'places-map-overlay-error', retryContent);
      } finally {
        progress.remove();
        if (overlayProgress === progress) overlayProgress = undefined;
      }
    };

    if (asyncOverlayLoad) void finishOverlays(asyncOverlayLoad, {
      places, overlays, resolvedSettings: builtPreviewSettings, popupDebug,
    });

    const usesVaultQuery = !!blockSettings.query;
    const usesDataview = !!blockSettings.dataview;
    const usesSelfReferencingPlaceholders = queryUsesRoot(blockSettings.query, 'this');
    let dependencies = this.mapDependencies(blockSettings, rawBlockSettings, ctx.sourcePath);

    const refreshService = MapRefreshService.getInstance();
    const resolveRefreshInputs = createMapRefreshInputResolver(container, source, ctx, mapSource.lineStart);
    let viewport = new AbortController();
    const refreshTransformBlock = this.createBlockTransform(container, ctx, mapSource,
      errors => logger.warn('Query parameter errors during refresh', errors),
      () => viewportBuffer.read(mapProvider.getMapControlHandle?.(mapContainer)));

    const optionScopes = this.parameterScopes.optionScopes(container);
    const optionQueries = parameterOptionQueries(optionScopes.length > 1
      ? optionScopes.flatMap(scope => scope.definitions)
      : rawBlockSettings.queryParameters);

    refreshService.registerMap(container, {
      sourcePath: ctx.sourcePath,
      usesVaultQuery,
      query: blockSettings.query,
      optionQueries,
      refreshOptions: async queries => {
        for (const scope of this.parameterScopes.optionScopes(container)) await scope.refreshOptions?.(queries, origin);
      },
      usesDataview,
      usesSelfReferencingPlaceholders,
      calendarMonth: () => calendarMonth,
      dependencyPaths: dependencies.paths,
      refresh: async (currentSourcePath, refreshOptions) => {
        const el = container;
        const { source: src, ctx: context } = resolveRefreshInputs(currentSourcePath);
        const refreshPerf = createPerformanceMonitor('places-block-refresh', { manual: Boolean(refreshOptions?.manual) }, { enabled: PlacesPlugin.settings.developerMode });

        if (dependencies.changed()) {
          await this.rerenderMapBlock(src, el, context, trackBuilder);
          return;
        }
        if (refreshOptions?.manual) {
          this.placeDataService.invalidateQueryCache();
        }

        const signal = refreshOptions?.parameters && !refreshOptions.manual ? viewport.signal : undefined;
        const superseded = () => signal?.aborted === true;
        let refreshProgress: MapLoadingProgress | undefined;
        const prepared = await refreshPerf.measureAsync(
          'prepare',
          () => this.renderPreparer.prepare({
            source: src,
            ctx: context,
            mode: 'refresh',
            signal,
            isCanceled: superseded,
            onPhase: phase => {
              if (isStale?.() || controller.getState().disposed) return;

              if (!refreshProgress && (refreshOptions?.manual || phase.kind === 'waiting-for-index')) {
                refreshProgress = new MapLoadingProgress(mapContainer, () => this.vaultQueryService.getLoadingProgress());
              }

              refreshProgress?.setPhase(phase);
            },
            bypassOverlayCache: refreshOptions?.manual,
            transformBlock: refreshTransformBlock,
            previousDataFingerprint: lastDataFingerprint,
            previousProviderRows: lastCollection?.providerRows,
            collectionReuse: refreshOptions?.parameters ? lastCollection : undefined,
            mapConfigOverrides: trackBuilder ? { trackBuilder } : undefined,
            supportsLiveVisibility: name => PlacesPlugin.getMapProvider(name)?.supportsLiveMarkerVisibility === true,
          }),
          undefined,
          { thresholdMs: REFRESH_WARNING_THRESHOLD_MS, warnOnSlow: true },
        ).catch((error: unknown) => {
          if (error instanceof QueryPreparationCanceled && superseded()) return undefined;
          if (isProviderSnapshotError(error) && !isStale?.() && !controller.getState().disposed) {
            renderMapContentErrors(el, [{
              path: error.tableName ?? 'VaultQuery', type: 'Query', error: error.message,
            }], 'places-provider-error', retryContent);
          }
          throw error;
        }).finally(() => refreshProgress?.remove());

        if (!prepared || superseded()) return;
        renderMapContentErrors(el, [], 'places-provider-error');

        this.renderDebugTraces(el, prepared);

        calendarMonth = prepared.calendarMonth;

        if (prepared.unchangedData) {
          if (prepared.liveVisibility) {
            liveVisibility = prepared.liveVisibility;
            controller.setMarkerVisibility(prepared.liveVisibility.hiddenIds);

            await controller.reconcile();
          }

          refreshPerf.mark('data-unchanged-skip', { places: prepared.places.length });
          logger.debug('map refresh skipped - collected data unchanged', { sourcePath: context.sourcePath, places: prepared.places.length });

          return;
        }

        const refreshToolErrors = await this.contributeToolPlaces(prepared.resolvedSettings.config, prepared.places, context.sourcePath);

        if (superseded()) return;
        lastCollection = collectedPlacesOf(prepared);
        lastDataFingerprint = prepared.dataFingerprint;
        const newBlockSettings = prepared.blockSettings;

        dependencies = this.mapDependencies(newBlockSettings, prepared.rawBlockSettings, context.sourcePath);
        refreshService.updateMapDependencies(el, dependencies.paths);
        const newPlaces = prepared.places;
        const nextProviderName = PlacesPlugin.resolveMapProvider(newBlockSettings.mapProvider);

        logger.debug('map refresh callback started', {
          sourcePath: context.sourcePath,
          hasQuery: Boolean(newBlockSettings.query),
          hasDataview: Boolean(newBlockSettings.dataview),
          hasOverlays: Boolean(prepared.rawBlockSettings.overlays),
          hasDirections: Boolean(newBlockSettings.directions),
          hasIsochrones: Boolean(newBlockSettings.isochrones),
          hasPlaces: newBlockSettings.places !== undefined,
        });

        if (nextProviderName !== providerName) {
          logger.debug('map refresh requires full render', {
            reason: 'provider changed',
            previousProvider: providerName,
            nextProvider: nextProviderName
          });
          await this.rerenderMapBlock(src, el, context, trackBuilder);

          return;
        }

        const refreshOverlays = prepared.initialOverlays;

        overlayProgress?.remove();
        overlayProgress = undefined;
        liveVisibility = prepared.liveVisibility;
        if (!prepared.asyncOverlayLoad) {
          loaded = undefined;
          renderMapContentErrors(el, [], 'places-map-overlay-error');
        }

        logger.debug('map refresh state prepared', {
          sourcePath: context.sourcePath,
          places: newPlaces.length,
          overlays: refreshOverlays.length,
        });

        const mapContainerEl = el.querySelector<HTMLElement>('.places-map-container');
        const mapController = mapContainerEl ? getMapSurfaceController(mapContainerEl) : undefined;

        if (!mapController) {
          await this.rerenderMapBlock(src, el, context, trackBuilder);

          return;
        }

        this.applyPlaceActions(newPlaces, newBlockSettings.selectionParameter, ctx.sourcePath);
        const input: Parameters<typeof buildPlan>[0] = {
          places: newPlaces, overlays: refreshOverlays, resolvedSettings: prepared.resolvedSettings,
          camera: awaitingInitialData ? undefined : { kind: 'preserve' },
          liveVisibility: prepared.liveVisibility, popupDebug: prepared.popupDebug,
        };
        const next = refreshPerf.measure('build-plan', () => buildPlan(input), { places: newPlaces.length });

        for (const className of ['places-initial-overlay-error', 'places-async-overlay-plan-error']) {
          renderMapContentErrors(el, [], className);
        }

        renderMapContentErrors(el, this.collectPreparedErrors(prepared, newPlaces, [...refreshToolErrors, ...next.errors]), 'places-async-overlay-error', retryContent);

        mapController.setPlan(next.plan, { source: 'refresh' });
        await refreshPerf.measureAsync(
          'provider-update',
          () => mapController.reconcile(),
          { places: next.plan.places.length },
          { thresholdMs: REFRESH_WARNING_THRESHOLD_MS, warnOnSlow: true },
        );

        if (prepared.asyncOverlayLoad && !superseded()) void finishOverlays(prepared.asyncOverlayLoad, input);
        recordAppliedPlan(next.plan, mapController.getState());
      },
    });

    this.wireMapParameters(container, mapContainer, mapProvider, blockSettings, rawBlockSettings, optionQueries, ctx, viewportBuffer, () => {
      viewport.abort();
      viewport = new AbortController();
    });
    this.parameterScopes.renderStrip(container, container, {
      ...parameterStripSettings(rawBlockSettings, 'below'),
      declared: rawBlockSettings.queryParameters !== undefined,
      anchor: mapContainer,
    });

    renderMapContentErrors(container, overlayErrors, 'places-initial-overlay-error', retryContent);

    if (!isStale?.() && isDataStale?.()) {
      logger.debug('map snapshot completed with newer data available; queuing refresh', { sourcePath: ctx.sourcePath });
      refreshService.queueContainerRefresh(container, true);
    }
  }

  private collectStoredOverlayErrors(places: readonly MapPlace[]): MapContentError[] {
    return places.flatMap(place => {
      const errors = place.metadata?._overlayLoadErrors;

      return Array.isArray(errors)
        ? errors.map(error => ({ path: place.filePath ?? place.name, error: String(error), type: 'Stored Overlay' }))
        : [];
    });
  }

  private createPlaceActionHandler(parameterContext?: { sourcePath: string; container: HTMLElement }): (place: MapPlace, actionId: string) => void {
    return (place, actionId) => {
      handleSearchResultAction(place, actionId, parameterContext?.sourcePath);

      if (actionId === SET_SELECTION_ACTION_ID && parameterContext) {
        dispatchMapTrackSelection(parameterContext.container, { place, intent: 'commit', source: 'popup-action' });
      }
    };
  }

  private mapDependencies(settings: MapBlockSettings, raw: Record<string, unknown>, sourcePath: string) {
    const files = new Map<string, string | undefined>();
    const revision = (path: string) => {
      const file = this.app.vault.getFileByPath(path);
      return file ? file.stat.mtime + ':' + file.stat.size : undefined;
    };
    const add = (value: unknown) => {
      if (typeof value === 'string' && /\.(pmtiles|json)$/i.test(value) && !/^\w+:/.test(value)) files.set(value, revision(value));
    };
    add(settings.basemap);
    if (settings.basemap) add(settings.style);
    add(settings.terrainProvider);
    for (const item of Array.isArray(raw.overlays) ? raw.overlays : [raw.overlays]) {
      const path: unknown = isRecord(item) ? item.path : item;

      if (typeof path === 'string' && !/^\w+:/.test(path)) {
        const resolved = resolveOverlayPath(this.app, path, sourcePath);

        files.set(resolved, revision(resolved));
      }
      if (isRecord(item)) add(item.style);
    }
    const paths = new Set(files.keys());
    for (const path of placeSourcePaths(settings.places)) {
      const file = resolveVaultLink(this.app, path, sourcePath);

      if (file) paths.add(file.path);
    }

    return { paths, changed: () => Array.from(files).some(([path, saved]) => revision(path) !== saved) };
  }

  private renderDebugTraces(container: HTMLElement, prepared: PreparedPlacesRender): void {
    const resolved = prepared.resolvedSettings;
    const debugSettings = parseDebugModes(prepared.rawBlockSettings.debug).settings;

    if (resolved || !debugSettings) container.querySelector('.places-settings-trace')?.remove();

    if (resolved && debugSettings) {
      const trace = buildSettingsTrace([...resolved.layers], { ...resolved.config }, {
        notes: { ...resolved.traceNotes },
        ignored: CodeBlockRegistry.instance.getIgnoredSettings('places', prepared.rawBlockSettings),
      });

      renderSettingsTraceView(container, trace, 'Settings resolution (places block)');
    }

    if (!prepared.parameterDebug) {
      removeParameterDebugPanel(container);

      return;
    }

    const scope = this.parameterScopes.peek(container);

    renderParameterDebugPanel(container, { definitions: scope?.definitions ?? [], values: scope?.values() ?? {}, trace: prepared.parameterDebug });
  }

  private applyPlaceActions(places: MapPlace[], selectionParameter: string | undefined, sourcePath: string): void {
    for (const place of places) preparePlaceActions(place, selectionParameter, sourcePath);
  }

  private wireMapParameters(container: HTMLElement, mapContainer: HTMLElement, mapProvider: IMapBlockProcessor, blockSettings: MapBlockSettings, rawBlockSettings: Record<string, unknown>, optionQueries: string[], ctx: MarkdownPostProcessorContext, viewportBuffer: MapViewportBuffer, invalidateViewport: () => void): void {
    const handle = mapProvider.getMapControlHandle?.(mapContainer);

    if (!handle?.onBoundsChanged) return;
    const scope = (): ParameterScope | undefined => this.parameterScopes.peek(container);
    const origin = mapOrigin(container);
    const baseName = blockSettings.viewportParameter?.trim();
    const names = baseName ? viewportParameterNames(baseName) : undefined;
    const lifecycle = new MarkdownRenderChild(container);
    let published: string | null = null;

    const publish = (): void => {
      const values = names ? viewportParameterValues(names, readMapViewport(handle)) : undefined;
      const signature = JSON.stringify(values);

      if (!values || signature === published) return;
      published = signature;
      scope()?.publish(values, { origin });
    };

    if (names) lifecycle.register(handle.onBoundsChanged(publish));

    const query = typeof rawBlockSettings.query === 'string' ? rawBlockSettings.query : '';
    const viewportSource = [query, ...optionQueries].join('\n');

    if (queryUsesMapViewport(viewportSource)) {
      let lastQuery = blockSettings.query;
      let timer: number | undefined;
      const refreshViewport = (view: MapViewportQueryContext | undefined): void => {
        for (const target of this.parameterScopes.optionScopes(container)) target.provideBindings('map', mapViewportBindings(view));
        if (!queryUsesMapViewport(query)) return;
        const next = resolveMapViewportQuery(query, view);

        if (next === lastQuery) return;
        lastQuery = next;
        invalidateViewport();
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          void MapRefreshService.getInstance().refreshContainerNow(container, { parameters: true });
        }, MAP_PARAMETER_DELAY_MS);
      };

      lifecycle.register(() => window.clearTimeout(timer));
      lifecycle.register(subscribeMapViewportQuery(viewportSource, handle, refreshViewport, viewportBuffer));
      const initial = viewportBuffer.read(handle);

      if (initial?.bounds) refreshViewport(initial);
    }

    ctx.addChild(lifecycle);
    publish();
  }

  private createLocationParameterActions(container: HTMLElement): MapContextAction[] {
    const scope = this.parameterScopes.peek(container);

    return (scope?.definitions ?? [])
      .filter(definition => definition.type === 'location')
      .map(definition => ({
        text: `Set ${definition.label} here`,
        icon: DEFAULT_MARKER_ICON,
        onClick: (coordinate?: Coordinate) => {
          if (coordinate) scope?.set({ [definition.name]: `${roundTo(coordinate.latitude, 5)}, ${roundTo(coordinate.longitude, 5)}` });
        },
      }));
  }
}
