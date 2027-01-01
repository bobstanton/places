import { bindMapInteractions } from '../ui/MapViewLayout';
import { MapTrackPoints } from './MapTrackPoints';
import { registerLoadingHost } from 'places-shared/obsidian/ui';
import { ManagedOverlayController } from './ManagedOverlayController';
import { MarkdownPostProcessorContext } from "obsidian";
import { MapPlace, Overlay } from "places-shared/overlay";
import { clearMapRecoveryState, setMapRecoveryState } from "places-shared/obsidian/map";
import { ensureMapSurfaceLifecycle, mapsAreDisabledForRender, renderSuppressedMapPlaceholder } from "places-shared/map";
import { buildMapSurfacePlan, withHostCapabilities } from "./MapSurfacePlan";
import { resolveCameraIntent, type MapCameraIntent, type MapRenderPlan } from "places-shared/render";
import { type MapContextAction, type MapSourceContext, type MapTrackLoader, type ResolvedMapConfig } from "places-shared/settings";
import { type IMapBlockProcessor } from "places-shared/services";
import { logger as rootLogger } from "places-shared/utils";
import { RenderStalenessGuard } from "places-shared/obsidian/ui";
import PlacesPlugin from "../main";
import { renderMissingMapProvider } from "./MissingPluginError";
import { resolveMapSettings } from "./MapSettingsResolver";
import { MapCleanupRenderChild } from "../code-block-processor/MapCleanupRenderChild";
import { MapSurfaceController, type MapSurfaceControllerOptions, type MapRebuildHistory } from "./MapSurfaceController";
import { createDomMapSurfaceDriver } from "./MapSurfaceDriverDom";
import { disposeMapSurfaceController, setMapSurfaceController, setMapSurfaceProviderWaiter } from "./MapSurfaceControllers";
import { attachMapSurfaceChrome } from "./MapSurfaceChrome";

const rebuildHistory = new WeakMap<HTMLElement, MapRebuildHistory>();
const logger = rootLogger.scope('MapSurface');

interface MapSurfaceRenderOptionsBase {
  host: HTMLElement;
  providerName: string;
  ctx?: MarkdownPostProcessorContext;
  mapContainer?: HTMLElement;
  mapContainerClass?: string;
  height?: string;
  sourcePath?: string;
  registerCleanup?: boolean;
  onRerenderRequested?: (reason: string) => Promise<void>;
  onPlanApplied?: MapSurfaceControllerOptions['onPlanApplied'];
  chrome?: { onRefresh: () => Promise<unknown> };
  isStale?: () => boolean;
}

// Inputs used ONLY to derive a plan for render-only surfaces that have none.
// A supplied plan owns the entire runtime (CLAUDE.md contract #5), and these are
// dead alongside one: the union below turns passing both into a compile error
// rather than a silently ignored handler.
interface MapSurfacePlanInputs {
  source?: MapSourceContext;
  clusteringEnabled?: boolean;
  config?: ResolvedMapConfig;
  rawSettings?: Record<string, unknown>;
  places: MapPlace[];
  overlays?: Overlay[];
  contextMenuActions?: readonly MapContextAction[];
  onPlaceAction?: (place: MapPlace, actionId: string, state: { checked?: boolean }) => void;
  trackLoader?: MapTrackLoader;
  camera?: MapCameraIntent;
}

export type MapSurfaceRenderOptions =
  | (MapSurfaceRenderOptionsBase & MapSurfacePlanInputs & { renderPlan?: undefined })
  | (MapSurfaceRenderOptionsBase & { [K in keyof MapSurfacePlanInputs]?: never } & {
    // Full render plan for this surface; a minimal plan is derived when absent (render-only surfaces).
    renderPlan: MapRenderPlan;
  });

export interface MapSurfaceRenderResult {
  // Includes a retained plan waiting for layout before engine creation.
  rendered: boolean;
  provider: IMapBlockProcessor | null;
  mapContainer: HTMLElement;
  config: ResolvedMapConfig | null;
  clusteringEnabled: boolean;
  controller: MapSurfaceController | null;
}

export async function renderMapSurface(options: MapSurfaceRenderOptions): Promise<MapSurfaceRenderResult> {
  const mapContainer = options.mapContainer ?? createMapSurfaceContainer(options);

  configureMapSurfaceContainer(mapContainer, options);

  if (mapsAreDisabledForRender(mapContainer)) {
    renderSuppressedMapPlaceholder(mapContainer);

    return {
      rendered: true,
      provider: null,
      mapContainer,
      config: options.renderPlan?.config ?? options.config ?? null,
      clusteringEnabled: options.renderPlan?.clusteringEnabled ?? options.clusteringEnabled ?? options.config?.clusteringEnabled ?? false,
      controller: null,
    };
  }

  const provider = PlacesPlugin.getMapProvider(options.providerName);

  if (!provider) {
    renderMissingMapProvider(mapContainer, options.providerName);

    if (options.onRerenderRequested) {
      setMapSurfaceProviderWaiter(mapContainer, { providerName: options.providerName, rerender: options.onRerenderRequested });
    }

    return { rendered: false, provider: null, mapContainer, config: null, clusteringEnabled: false, controller: null };
  }

  const planSource = options.renderPlan?.runtime.source ?? options.source ?? { path: options.sourcePath };
  const isStale = options.isStale ?? options.renderPlan?.runtime.isStale ?? createStalenessCheck(options);
  let initialPlan: MapRenderPlan;

  if (options.renderPlan) {
    const plan = withHostCapabilities(options.renderPlan);

    initialPlan = plan.runtime.isStale ? plan : { ...plan, runtime: { ...plan.runtime, isStale } };
  } else {
    const resolved = options.config
      ? { config: options.config, clusteringEnabled: options.clusteringEnabled ?? options.config.clusteringEnabled }
      : resolveMapSettings({
        providerName: options.providerName,
        rawBlockSettings: options.rawSettings ?? {},
        placeCount: options.places.length,
      });

    initialPlan = buildMapSurfacePlan({
      surfaceKind: 'other', resolved, source: planSource, isStale,
      places: options.places,
      overlays: options.overlays,
      contextMenuActions: options.contextMenuActions,
      onPlaceAction: options.onPlaceAction,
      trackLoader: options.trackLoader,
      camera: options.camera ?? resolveCameraIntent(resolved.config, planSource),
    }).plan;
  }

  if (initialPlan.runtime.isStale?.()) {
    logger.debug('map surface render abandoned - caller superseded', { source: planSource.path });

    return { rendered: false, provider, mapContainer, config: initialPlan.config, clusteringEnabled: initialPlan.clusteringEnabled, controller: null };
  }

  const controller = createMapSurfaceController(options, mapContainer, initialPlan);

  setMapRecoveryState(mapContainer, {
    retryMap: () => controller.restartSurface('overlay retry'),
    rehydrate: () => controller.restartSurface('webgl-context-lost'),
  });

  controller.setPlan(initialPlan, { source: 'initial' });
  await controller.reconcile();
  const state = controller.getState();

  if (!controller.hasRetry && state.appliedPlanSignature !== state.desiredPlanSignature && state.pending?.reason !== 'awaiting-size' && state.pending?.reason !== 'awaiting-initialization') {
    logger.debug('map surface render discarded - initial plan never applied', {
      source: planSource.path,
      desired: state.desiredPlanSignature,
      applied: state.appliedPlanSignature,
      pending: state.pending?.reason ?? null,
      stale: Boolean(initialPlan.runtime.isStale?.()),
    });
    disposeMapSurfaceController(mapContainer);
    clearMapRecoveryState(mapContainer);

    return {
      rendered: false,
      provider,
      mapContainer,
      config: initialPlan.config,
      clusteringEnabled: initialPlan.clusteringEnabled,
      controller: null,
    };
  }

  if (options.registerCleanup !== false && options.ctx) {
    options.ctx.addChild(new MapCleanupRenderChild(options.host));
  }

  return {
    rendered: true,
    provider,
    mapContainer,
    config: initialPlan.config,
    clusteringEnabled: initialPlan.clusteringEnabled,
    controller,
  };
}

function createMapSurfaceController(options: MapSurfaceRenderOptions, mapContainer: HTMLElement, initialPlan: MapRenderPlan): MapSurfaceController {
  const unbindLoading = registerLoadingHost(mapContainer, options.host);
  const getProvider = () => PlacesPlugin.getMapProvider(options.providerName) ?? null;
  const driver = createDomMapSurfaceDriver({
    container: () => mapContainer,
    beforeRender: () => {
      if (!mapContainer.classList.contains('places-map-surface-error')) return;
      mapContainer.empty();
      configureMapSurfaceContainer(mapContainer, options);
    },
    provider: getProvider,
    providerName: () => options.providerName,
    rerender: options.onRerenderRequested ?? (reason => {
      logger.warn('map surface rebuild requested but surface has no rerender handler', { reason, provider: options.providerName });

      return Promise.resolve();
    }),
  });

  const chrome = options.chrome
    ? attachMapSurfaceChrome({ host: options.host, mapContainer, getProvider, ctx: options.ctx, onRefresh: options.chrome.onRefresh, overlayActions: () => overlays.actions() })
    : undefined;
  const overlays = new ManagedOverlayController({ host: options.host, mapContainer, preset: id => PlacesPlugin.getOverlayPreset(id), provider: getProvider, publish: plan => controller.setPlan(plan, { source: 'overlay-data' }) });
  const unsubscribePresets = PlacesPlugin.subscribeOverlayPresets(() => overlays.registryChanged());
  const trackPoints = new MapTrackPoints(mapContainer, () => controller.canRevealTrackPoint());
  const history = rebuildHistory.get(options.host) ?? {};
  rebuildHistory.set(options.host, history);
  const controller: MapSurfaceController = new MapSurfaceController(driver, {
    rebuildHistory: history,
    showRetry: (message, retry) => {
      const error = mapContainer.querySelector<HTMLElement>('.places-error');
      const notice = error ? error.createDiv() : mapContainer.createDiv({ cls: 'places-map-retry', text: message });
      const button = notice.createEl('button', { text: 'Retry map', attr: { type: 'button' } });
      button.addEventListener('click', event => {
        event.stopPropagation();
        retry();
      });
      return () => notice.remove();
    },
    preparePlan: plan => {
      const prepared = overlays.prepare(plan);

      return { ...prepared, runtime: { ...prepared.runtime, trackPoints } };
    },
    onDispose: () => { trackPoints.dispose(); unsubscribePresets(); overlays.dispose(); unbindLoading(); },
    onPlanApplied: plan => {
      trackPoints.syncPlan(plan);
      chrome?.update(plan);
      overlays.applied();
      options.onPlanApplied?.(plan);
    },
  });

  trackPoints.syncPlan(initialPlan);
  setMapSurfaceController(mapContainer, controller, chrome);

  const lifecycle = ensureMapSurfaceLifecycle(mapContainer);

  if (mapContainer.clientWidth > 0 && mapContainer.clientHeight > 0) {
    lifecycle.reportSize(mapContainer.clientWidth, mapContainer.clientHeight);
  }

  return controller;
}

function createStalenessCheck(options: MapSurfaceRenderOptions): (() => boolean) | undefined {
  if (!options.ctx) return undefined;
  const guard = new RenderStalenessGuard(options.host, options.sourcePath ?? options.ctx?.sourcePath);

  options.ctx.addChild(guard);

  return () => guard.superseded;
}

export function configureMapSurfaceContainer(mapContainer: HTMLElement, options: Pick<MapSurfaceRenderOptions, 'mapContainerClass' | 'height' | 'sourcePath'>): void {
  if (mapContainer.classList.contains('places-map-surface-error')) {
    mapContainer.removeClass('places-map-surface-error');
    mapContainer.style.removeProperty('height');
    mapContainer.style.removeProperty('min-height');
  }

  if (options.mapContainerClass) {
    mapContainer.addClass(options.mapContainerClass);
  }

  if (options.height) {
    mapContainer.setCssProps({ '--places-map-height': options.height });
  }

  mapContainer.setAttribute("tabindex", "0");

  if (options.sourcePath) {
    mapContainer.setAttribute("data-source-path", options.sourcePath);
  }

  bindMapInteractions(mapContainer);
}

function createMapSurfaceContainer(options: MapSurfaceRenderOptions): HTMLElement {
  return options.host.createDiv({ cls: "places-map-container" });
}
