import { createFloatingRefreshButton, registerCodeBlockActions, type FloatingRefreshButtonOptions } from 'places-shared/obsidian/ui';
import { createFloatingButton } from 'places-shared/ui';
import { hasSearchCoordinates } from '../modals/PlaceSearchArea';
import { setIcon } from "obsidian";
import { type MapPlace } from "places-shared/overlay";
import { CREATE_NOTE_ACTION, type MapSearchToggle, getMapContainerState, setMapContainerState } from "places-shared/map";
import { type Place } from "places-shared/place";
import { type PlacesBoundingBox } from "places-shared/geo";
import { MapGeocodingSearch } from "./MapGeocodingSearch";
import { MapSearchComponent } from "../ui/MapSearchComponent";
import { type MapControlHandle } from "places-shared/services";

export interface FloatingButtonContainerOptions {
  host: HTMLElement;
  className?: string;
  removeGeocodingSearch?: boolean;
}

export function createMapRefreshButton(enabled: boolean, options: FloatingRefreshButtonOptions): void {
  if (enabled) createFloatingRefreshButton(options);
  else if (options.ctx) registerCodeBlockActions(options.buttonContainer, options.ctx);
}

export function createFloatingButtonContainer(options: FloatingButtonContainerOptions): HTMLElement {
  const className = options.className ?? 'places-floating-buttons';

  options.host.querySelector(`.${className}`)?.remove();

  if (options.removeGeocodingSearch !== false) {
    options.host.querySelectorAll('.places-geocoding-search').forEach((el) => el.remove());
  }

  return options.host.createDiv({ cls: className, attr: { 'data-ignore-swipe': 'true' } });
}

export interface MarkerSearchButtonOptions {
  buttonContainer: HTMLElement;
  searchToggle: MapSearchToggle;
  ariaLabel?: string;
  onBeforeToggle?: () => void;
}

type LoadMarkers = () => Promise<MapPlace[] | undefined>;

export interface MarkerSearchHandle extends MapSearchToggle {
  setPlaces(places: MapPlace[], load?: LoadMarkers): void;
  destroy(): void;
}

export function createMarkerSearchToggle(container: HTMLElement, getControlHandle: () => MapControlHandle | null, places: MapPlace[], load?: LoadMarkers): MarkerSearchHandle | undefined {
  const controlHandle = getControlHandle();

  if (!controlHandle?.centerOnPlace && !controlHandle?.highlightPlace) return undefined;

  const searchComponent = new MapSearchComponent(container, {
    centerOnPlace: (place: MapPlace) => getControlHandle()?.centerOnPlace?.(place),
    highlightPlace: (place: MapPlace) => getControlHandle()?.highlightPlace?.(place),
    setSearchMatches: ids => getControlHandle()?.setSearchMatches?.(ids),
    clearHighlight: () => getControlHandle()?.clearHighlight?.(),
    onClose: () => {
      searchComponent.setLoading(false);
      if (load) searchComponent.setPlaces(places);
      searchToggle.onCloseCallback?.();
    },
    renderIcon: (iconContainer, iconSource) => setIcon(iconContainer, iconSource),
  });

  const loadResults = (): void => {
    const current = load;

    if (!current || !searchComponent.visible) return;
    searchComponent.setLoading(true);
    void current().then(rows => {
      if (load !== current || !searchComponent.visible) return;
      searchComponent.setLoading(false);
      searchComponent.setPlaces(rows ?? places);
    });
  };
  const searchToggle: MarkerSearchHandle = {
    toggle: () => {
      searchComponent.toggle();
      loadResults();
    },
    isVisible: () => searchComponent.visible,
    setPlaces: (nextPlaces, nextLoad) => {
      places = nextPlaces;
      load = nextLoad;
      searchComponent.setLoading(Boolean(load));
      if (!load || !searchComponent.visible) searchComponent.setPlaces(places);
      loadResults();
    },
    destroy: () => searchComponent.destroy(),
  };

  searchComponent.setPlaces(places);

  return searchToggle;
}

export function createMarkerSearchButton(options: MarkerSearchButtonOptions): HTMLElement {
  const searchButton = createFloatingButton(options.buttonContainer, options.ariaLabel ?? 'Find marker on map', 'target');

  options.searchToggle.onCloseCallback = () => {
    searchButton.removeClass('is-active');
  };

  searchButton.addEventListener('click', () => {
    options.onBeforeToggle?.();
    options.searchToggle.toggle();

    if (options.searchToggle.isVisible()) {
      searchButton.addClass('is-active');
    } else {
      searchButton.removeClass('is-active');
    }
  });

  return searchButton;
}

export interface OverlayActionButtonOptions {
  buttonContainer: HTMLElement;
  label: string;
  icon: string;
  run(): Promise<void>;
}

export function createOverlayActionButton(options: OverlayActionButtonOptions): HTMLElement {
  const button = createFloatingButton(options.buttonContainer, options.label, options.icon);
  button.addEventListener('click', () => {
    if (button.hasClass('is-loading')) return;
    button.addClass('is-loading');
    void options.run().finally(() => button.removeClass('is-loading'));
  });

  return button;
}

export interface DevicePositionButtonOptions {
  buttonContainer: HTMLElement;
  setControl: NonNullable<MapControlHandle['setDevicePositionControl']>;
}

export function createDevicePositionButton(options: DevicePositionButtonOptions): HTMLButtonElement {
  const button = createFloatingButton(options.buttonContainer);

  options.setControl(button);

  return button;
}

// Per-place action id for turning a geocoding search result into a note.
export interface GeocodingSearchButtonOptions {
  // Row the button is added to.
  buttonContainer: HTMLElement;
  // Host the search panel mounts into.
  container: HTMLElement;
  // Map container carrying the toggle state other surfaces read.
  mapContainer: HTMLElement;
  getMapBounds: NonNullable<MapControlHandle['getBounds']>;
  setGeocodingSearchMarkers: (places: MapPlace[]) => void;
  searchPlaces: (query: string, bounds: PlacesBoundingBox, onPartialResults?: (places: Place[]) => void) => Promise<Place[]>;
  // Create a note for a result - reached only through the explicit create-note affordances.
  onCreateNote: (place: Place) => void;
  // Focus the map on a clicked result's preview marker.
  centerOnPlace?: MapControlHandle['centerOnPlace'];
  // The icon the result's note would get (the host's marker icon rules).
  resolveResultIcon: (place: Place) => string;
  // Close a panel that must not be open alongside this one.
  onBeforeOpen?: () => void;
}

export interface GeocodingSearchButtonHandle {
  readonly button: HTMLElement;
  isVisible(): boolean;
  hide(): void;
  destroy(): void;
}

export function createGeocodingSearchButton(options: GeocodingSearchButtonOptions): GeocodingSearchButtonHandle {
  const button = createFloatingButton(options.buttonContainer, 'Search for places', 'search');

  const search = new MapGeocodingSearch(options.container, {
    searchPlaces: options.searchPlaces,
    onCreateNote: options.onCreateNote,
    centerOnPlace: options.centerOnPlace
      ? (place: Place) => options.centerOnPlace?.({ latitude: place.latitude, longitude: place.longitude, name: place.name, icon: '' })
      : undefined,
    resolveResultIcon: options.resolveResultIcon,
    getMapBounds: options.getMapBounds,
    onResultsChanged: (places, searchArea) => {
      options.setGeocodingSearchMarkers(places.filter(hasSearchCoordinates).map((place, index) => ({
        id: `geocoding-search:${index}`,
        latitude: place.latitude,
        longitude: place.longitude,
        name: place.name,
        icon: options.resolveResultIcon(place),
        metadata: { geocodingSearchResult: place, searchArea },
        actions: [CREATE_NOTE_ACTION],
      })));
    },
    onClose: () => button.removeClass('is-active'),
    renderIcon: (iconContainer, iconSource) => setIcon(iconContainer, iconSource),
  });

  const geocodingToggle = {
    toggle: () => search.toggle(),
    isVisible: () => search.visible,
    onCloseCallback: () => button.removeClass('is-active'),
  };

  setMapContainerState(options.mapContainer, { geocodingToggle });

  button.addEventListener('click', () => {
    options.onBeforeOpen?.();
    search.toggle();
    button.toggleClass('is-active', search.visible);
  });

  return {
    button,
    isVisible: () => search.visible,
    hide: () => {
      search.hide();
      button.removeClass('is-active');
    },
    destroy: () => {
      search.destroy();

      if (getMapContainerState(options.mapContainer)?.geocodingToggle === geocodingToggle) {
        setMapContainerState(options.mapContainer, { geocodingToggle: undefined });
      }

      button.remove();
    },
  };
}
