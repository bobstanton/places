import { combineMapPlaces, searchWaypoints } from './MarkerCollection';
import { archiveExportData, createMapExportButton, mapExportData } from './MapExportMenu';
import { readSearchArea, resolveSearchResult } from '../modals/PlaceSearchArea';
import { CREATE_NOTE_ACTION, CREATE_NOTE_ACTION_ID } from 'places-shared/map';
import { resolveOverlayTrackData } from "places-shared/track";
import { mapControlSettings } from "places-shared/settings";
import { Notice, type MarkdownPostProcessorContext } from "obsidian";
import { createElevationLegend, createGradeLegend, getElevationRange, getLegendPosition } from 'places/core/charts';
import type { MapPlace } from "places-shared/overlay";
import { hasTrackData, type Place } from "places-shared/place";
import type { Meters } from "places-shared/units";
import type { MapRenderPlan } from "places-shared/render";
import type { IMapBlockProcessor, MapControlHandle } from "places-shared/services";
import { beginLoading } from "places-shared/obsidian/ui";
import { getErrorMessage, logger, readNormalizedProperty, renderError, createPerformanceMonitor } from "places-shared/utils";
import PlacesPlugin from "../main";
import type { SurfaceOverlayAction } from "./ManagedOverlayController";
import { createMapRefreshButton, createDevicePositionButton, createFloatingButtonContainer, createOverlayActionButton, createGeocodingSearchButton, createMarkerSearchButton, createMarkerSearchToggle, type GeocodingSearchButtonHandle, type MarkerSearchHandle } from "./MapFloatingControls";


export interface MapSurfaceChromeOptions {
  host: HTMLElement;
  mapContainer: HTMLElement;
  getProvider: () => IMapBlockProcessor | null;
  ctx?: MarkdownPostProcessorContext;
  onRefresh: () => Promise<unknown>;
  overlayActions?: () => readonly SurfaceOverlayAction[];
}

export interface MapSurfaceChrome {
  update(plan: MapRenderPlan): void;
  dispose(): void;
}

export function attachMapSurfaceChrome(options: MapSurfaceChromeOptions): MapSurfaceChrome {
  const { host, mapContainer } = options;
  let buttons: HTMLElement | null = null;
  let controls: MapControlHandle | null = null;
  let controlProvider: IMapBlockProcessor | null = null;
  let toolbarKey = '';
  let exportButton: HTMLElement | undefined;
  let exportPlan: MapRenderPlan | undefined;
  let disposed = false;
  let source: MapRenderPlan['runtime']['source'] | undefined;
  let markerSearch: MarkerSearchHandle | undefined;
  let geocoding: GeocodingSearchButtonHandle | null = null;

  let loadMarkers: (() => Promise<MapPlace[] | undefined>) | undefined;
  let markerRead: AbortController | undefined;

  function isMarker(place: MapPlace): boolean {
    return !place.metadata?.boundsAnchor && place.markerEnabled !== false;
  }

  const disposeButtons = (): void => {
    markerSearch?.destroy();
    markerSearch = undefined;
    geocoding?.destroy();
    geocoding = null;
    controls?.setDevicePositionControl?.(null);
    controls = null;
    controlProvider = null;
    buttons?.remove();
    buttons = null;
    exportButton = undefined;
  };

  const removeLegends = (): void => {
    for (const legend of host.querySelectorAll(':scope > .places-color-legend')) legend.remove();
  };

  const renderLegend = (plan: MapRenderPlan): void => {
    removeLegends();
    const position = getLegendPosition(plan.config.trackColorBy, plan.config.legend);

    if (position === null) return;
    const legend = createLegend(host, plan.config.trackColorBy, plan.places);

    if (legend) {
      if (position === 'top') mapContainer.before(legend);
      else mapContainer.after(legend);
    }
  };

  const renderButtons = (plan: MapRenderPlan): void => {
    source = plan.runtime.source;
    const places = plan.places.filter(isMarker);
    const loaders = new Set(plan.overlays.flatMap(overlay =>
      overlay.type === 'vector-tile' && overlay.loadQueryPlaces ? [overlay.loadQueryPlaces] : []));

    markerRead?.abort();
    markerRead = undefined;
    let pending: Promise<MapPlace[] | undefined> | undefined;
    loadMarkers = loaders.size ? () => {
      if (pending) return pending;
      markerRead = new AbortController();
      const { signal } = markerRead;
      const loading = beginLoading(host);

      pending = Promise.all(Array.from(loaders, load => load(signal)))
        .then(groups => signal.aborted ? undefined : combineMapPlaces(plan.places, groups.flat()))
        .catch((error: unknown) => {
          if (!signal.aborted) new Notice(getErrorMessage(error));
          return undefined;
        }).finally(() => {
          loading.remove();
          pending = undefined;
        });

      return pending;
    } : undefined;

    const load = loadMarkers;
    const hasGeometry = plan.places.some(place => place.overlay) || plan.overlays.some(overlay => overlay.type === 'geojson');
    const searchMarkers = load || hasGeometry ? async () => {
      const rows = load ? await load() : plan.places;

      if (!rows) return;
      const markers = load ? rows.filter(isMarker) : places;

      return hasGeometry ? markers.concat(searchWaypoints(rows, plan.overlays)) : markers;
    } : undefined;

    exportPlan = !plan.dataState && (loaders.size || places.length || hasGeometry) ? plan : undefined;
    const provider = options.getProvider();
    const controlHandle = provider?.getMapControlHandle?.(mapContainer) ?? null;
    const showDevicePosition = plan.config.showCurrentDevicePosition && !!mapContainer.ownerDocument.defaultView?.navigator.geolocation;

    const overlayActions = plan.config.showOverlayActions ? options.overlayActions?.() ?? [] : [];
    const nextToolbarKey = JSON.stringify([mapControlSettings(plan.config), overlayActions.map(action => [action.key, action.label, action.icon])]);

    if (buttons?.parentElement === host && controlProvider === provider && controls === controlHandle && toolbarKey === nextToolbarKey) {
      if (exportButton) exportButton.hidden = !exportPlan;
      markerSearch?.setPlaces(places, searchMarkers);

      return;
    }

    disposeButtons();
    controls = controlHandle;
    controlProvider = provider;
    toolbarKey = nextToolbarKey;
    const buttonContainer = createFloatingButtonContainer({ host });

    buttons = buttonContainer;
    const getCurrentControls = (): MapControlHandle | null => !disposed && buttons === buttonContainer
      && options.getProvider() === provider && provider?.getMapControlHandle?.(mapContainer) === controlHandle
      ? controlHandle : null;
    const searchToggle = plan.config.showFindMarker ? createMarkerSearchToggle(host, getCurrentControls, places, searchMarkers) : undefined;

    markerSearch = searchToggle;

    const setGeocodingSearchMarkers = (markers: MapPlace[]): void => {
      const current = getCurrentControls();

      if (!current) return;

      if (current.setGeocodingSearchMarkers) current.setGeocodingSearchMarkers(markers);
      else provider?.setGeocodingSearchMarkers?.(markers, mapContainer);
    };

    let markerSearchButton: HTMLElement | null = null;

    if (showDevicePosition && controlHandle?.setDevicePositionControl) {
      createDevicePositionButton({ buttonContainer, setControl: controlHandle.setDevicePositionControl });
    } else {
      controlHandle?.setDevicePositionControl?.(null);
    }

    if (searchToggle) {
      markerSearchButton = createMarkerSearchButton({
        buttonContainer,
        searchToggle,
        onBeforeToggle: () => geocoding?.hide(),
      });
    }

    const getMapBounds = controlHandle?.getBounds;

    if (plan.config.showSearchPlaces && getMapBounds) {
      geocoding = createGeocodingSearchButton({
        buttonContainer,
        container: host,
        mapContainer,
        getMapBounds: () => {
          if (!getCurrentControls()) throw new DOMException('Map replaced', 'AbortError');

          return getMapBounds();
        },
        setGeocodingSearchMarkers,
        searchPlaces: (query, bounds, onPartialResults) => PlacesPlugin.placesServiceFor({ ...(source?.path ? { sourcePath: source.path } : {}), blockType: 'places' }).lookupPlaceInBounds(query, bounds, onPartialResults),
        onCreateNote: place => void createNoteFromSearchResult(place, source?.path),
        centerOnPlace: place => getCurrentControls()?.centerOnPlace?.(place),
        resolveResultIcon: place => PlacesPlugin.placeNoteHost.resolveIcon(searchResultNoteRequest(place, source?.path)),
        onBeforeOpen: () => {
          if (!searchToggle?.isVisible()) return;
          searchToggle.toggle();
          markerSearchButton?.removeClass('is-active');
        },
      });
    }

    for (const action of overlayActions) createOverlayActionButton({ buttonContainer, label: action.label, icon: action.icon, run: () => action.run() });

    exportButton = plan.config.showMapExport ? createMapExportButton(buttonContainer, () => {
      const app = PlacesPlugin.getApp();

      if (!app || !exportPlan || disposed || buttons !== buttonContainer) return;
      const { path, lineStart } = exportPlan.runtime.source;
      const name = path?.split('/').pop()?.replace(/\.[^.]+$/, '') || 'Places';

      const plan = exportPlan;
      const info = { app, path, name: lineStart === undefined ? name : `${name} - ${lineStart + 1}`,
        camera: getCurrentControls()?.getViewState?.() };

      const load = loadMarkers;

      return { ...info, data: async format => {
        const rows = load ? await load() : plan.places;

        if (!rows || plan !== exportPlan || disposed) return;
        const input = { ...plan, places: rows };

        return format === 'PMTiles' ? archiveExportData(input) : mapExportData(input);
      } };
    }) : undefined;

    if (exportButton) exportButton.hidden = !exportPlan;

    createMapRefreshButton(plan.config.showMapRefresh, {
      buttonContainer,
      ctx: options.ctx,
      ariaLabel: 'Refresh map',
      onRefresh: options.onRefresh,
      onError: error => logger.error('Refresh failed:', error),
    });
  };

  return {
    update: plan => {
      if (disposed) return;
      const perf = createPerformanceMonitor('map-chrome', { sourcePath: plan.runtime.source.path, places: plan.places.length }, { enabled: PlacesPlugin.settings.developerMode });

      perf.measure('legend', () => renderLegend(plan));
      perf.measure('controls', () => renderButtons(plan));
    },
    dispose: () => {
      if (disposed) return;
      disposeButtons();
      markerRead?.abort();
      loadMarkers = undefined;
      disposed = true;
      exportPlan = undefined;
      removeLegends();
    },
  };
}

function createLegend(host: HTMLElement, colorBy: string | undefined, places: readonly MapPlace[]): HTMLElement | undefined {
  if (colorBy === 'grade') {
    return createGradeLegend(host);
  }

  if (colorBy === 'elevation') {
    const range = getElevationRange(trackElevations(places));

    if (range) return createElevationLegend(host, range.min, range.max, PlacesPlugin.settings.units);
  }

  return undefined;
}

function* trackElevations(places: readonly MapPlace[]): Iterable<Meters> {
  for (const place of places) {
    const elevations = place.overlay ? resolveOverlayTrackData(place.overlay)?.elevation : undefined;

    if (elevations) yield* elevations;
  }
}

export interface MapContentError {
  path: string;
  error: string;
  type: string;
}

export function renderMapContentErrors(host: HTMLElement, errors: readonly MapContentError[], className: string): void {
  for (const existing of host.querySelectorAll(`.${className}`)) existing.remove();
  if (errors.length === 0) return;

  const errorContainer = renderError(host, {
    icon: "⚠️",
    title: "Some map content failed to load",
    className: `overlay-error places-error-below-map ${className}`,
  });
  const errorList = errorContainer.createEl("ul");

  for (const err of errors) {
    errorList.createEl("li", { text: `[${err.type}] ${err.path}: ${err.error}` });
  }
}

export function createOverlayLoadProgress(host: HTMLElement): { remove: () => void } {
  return beginLoading(host);
}

function queryPlace(place: MapPlace): (Place & { sourceId?: string }) | undefined {
  const row = place.queryRow;

  if (!row || place.filePath || place.overlay || ![row.title, row.name].some(value => typeof value === 'string' && value.trim())) return undefined;
  const field = (key: string) => {
    const value = readNormalizedProperty(row, key);

    return typeof value === 'string' ? value.trim() : '';
  };

  return {
    name: place.name, latitude: place.latitude, longitude: place.longitude, tags: place.tags ?? [],
    address: field('address'), city: field('city'), state: field('state') || field('region'),
    postalCode: field('postal_code'), country: field('country'), website: field('website'),
    source: field('source'), sourceId: field('source_id') || undefined, attribution: field('attribution'),
  };
}

export const SET_SELECTION_ACTION_ID = 'set-selection-parameter';

export function preparePlaceActions(place: MapPlace, selectionParameter: string | undefined, sourcePath: string): void {
  if (place.queryRow) prepareQueryMarker(place, sourcePath);
  if (!selectionParameter?.trim() || place.actions?.some(action => action.id === SET_SELECTION_ACTION_ID)) return;
  place.actions = [...(place.actions ?? []), { id: SET_SELECTION_ACTION_ID, label: hasTrackData(place) ? '📌 Select this track' : '📌 Select this place' }];
}

export function prepareQueryMarker(place: MapPlace, sourcePath: string): void {
  if (place.actions?.some(action => action.id === CREATE_NOTE_ACTION_ID)) return;
  const result = queryPlace(place);

  if (!result) return;
  if (!readNormalizedProperty(place.queryRow, 'icon') && !place.iconImage && !place.iconImageUrl) {
    place.icon = PlacesPlugin.placeNoteHost.resolveIcon(searchResultNoteRequest(result, sourcePath));
  }
  const createNote = place.queryRow?.create_note;

  if (createNote !== 0 && createNote !== false) place.actions = [...(place.actions ?? []), CREATE_NOTE_ACTION];
}

export function searchResultNoteRequest(place: Place, sourcePath?: string) {
  return {
    ...place,
    sourcePath,
    kind: 'place' as const,
    name: place.name || 'New Place',
    lat: place.latitude,
    lng: place.longitude,
    address: place.address,
    website: place.website,
    tags: place.tags,
  };
}

async function createNoteFromSearchResult(place: Place, sourcePath?: string): Promise<void> {
  try {
    await PlacesPlugin.placeNoteHost.createNote(searchResultNoteRequest(place, sourcePath));
  } catch (error) {
    logger.error('Failed to create a place note:', error);
    new Notice('Failed to create note');
  }
}

export function handleSearchResultAction(place: MapPlace, actionId: string, sourcePath?: string): void {
  if (actionId !== CREATE_NOTE_ACTION_ID) return;
  const searchResult = place.queryRow ? queryPlace(place) : place.metadata?.geocodingSearchResult;

  if (searchResult) {
    void resolveSearchResult(searchResult, readSearchArea(place.metadata?.searchArea)).then(resolved => {
      if (resolved) return createNoteFromSearchResult(resolved, sourcePath);
    });
  }
}
