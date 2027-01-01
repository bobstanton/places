import type { MapCameraIntent } from 'places-shared/render';
import type { PlaceSearchArea } from 'places-shared/settings';
import type { MapControlHandle } from 'places-shared/services';
import type { Place } from 'places-shared/place';
import { getStoredSearchResultMarkers } from 'places-shared/obsidian/map';
import { searchResultNoteRequest } from '../services/MapSurfaceChrome';
import { getErrorMessage, renderError } from 'places-shared/utils';
import { ensureMapSurfaceLifecycle } from 'places-shared/map';
import PlacesPlugin from '../main';
import { renderMapSurface } from '../services/MapSurfaceRenderer';
import { cleanupMapContainer } from '../services/MapSurfaceCleanup';
import { hasSearchCoordinates, resultsExtent, searchAreaCamera, searchAreaFromBounds } from './PlaceSearchArea';

export class SearchAreaPicker {
  private readonly host: HTMLElement;
  readonly map: HTMLElement;
  readonly attributionSelector = PlacesPlugin.getMapProvider(PlacesPlugin.resolveMapProvider())?.getRendererCapabilities?.().attributionSelector;
  private results: Place[] = [];
  private pins = new Map<Place, HTMLElement>();
  private highlighted?: Place;
  private disposed = false;
  private control?: MapControlHandle;
  private unsubscribeBounds?: () => void;
  private unsubscribe?: () => void;

  constructor(parent: HTMLElement, defaultArea: PlaceSearchArea | null, previousCamera: MapCameraIntent | undefined, results: Place[], private onViewportChange: () => void, private preview: (place: Place) => void) {
    const host = this.host = parent.createDiv({ cls: 'places-search-area-picker' });

    this.map = host.createDiv({ cls: 'places-map-container' });
    const mount = async (): Promise<void> => {
      if (this.disposed) return;
      try {
        await this.mount(host, defaultArea, previousCamera, results);
      } catch (error) {
        if (this.disposed) return;
        const panel = renderError(host, {
          title: 'Search map unavailable', message: getErrorMessage(error),
          retry: () => { panel.remove(); return mount(); },
        });
      }
    };
    void mount();
  }

  private async mount(host: HTMLElement, defaultArea: PlaceSearchArea | null, previousCamera: MapCameraIntent | undefined, results: Place[]): Promise<void> {
    const providerName = PlacesPlugin.resolveMapProvider();
    const provider = PlacesPlugin.getMapProvider(providerName);
    const worldSize = provider?.getRendererCapabilities?.().worldSizePx ?? 512;
    const area = defaultArea ?? resultsExtent(results);
    const camera = previousCamera ?? (area ? searchAreaCamera(area,
      this.map.clientWidth, this.map.clientHeight, worldSize, defaultArea ? 20 : 12, defaultArea ? 0 : 20) : undefined);
    const captureView = (): void => {
      if (this.disposed) return;
      const control = provider?.getMapControlHandle?.(this.map);

      if (!control || control === this.control) return;
      const bounds = control.getBounds?.();
      const view = bounds && searchAreaFromBounds(bounds);

      if (!view) return;
      this.unsubscribeBounds?.();
      this.control = control;
      this.unsubscribeBounds = control.onBoundsChanged?.(this.onViewportChange);
      this.drawPins();
      this.onViewportChange();
    };

    this.unsubscribe?.();
    this.unsubscribe = ensureMapSurfaceLifecycle(this.map).subscribe((_state, event) => {
      if (event === 'created' || event === 'sized') queueMicrotask(captureView);
    });

    await renderMapSurface({
      host, mapContainer: this.map, providerName, places: [], isStale: () => this.disposed,
      rawSettings: { poiDiscovery: false, mapControls: { currentLocation: false }, minZoom: 0 },
      camera,
      onPlanApplied: () => {
        if (this.disposed) return;
        captureView();
        if (!this.control) host.createEl('p', { text: 'This map provider cannot select a search area.' });
      },
    });
  }

  setResults(results: Place[]): void {
    if (results.length === this.results.length && results.every((place, i) => place === this.results[i])) return;
    this.results = results;
    this.drawPins();
  }

  highlight(place?: Place): void {
    if (this.highlighted) this.pins.get(this.highlighted)?.classList.remove('is-highlighted');
    this.highlighted = place;
    if (place) this.pins.get(place)?.classList.add('is-highlighted');
  }

  private drawPins(): void {
    this.pins.clear();
    if (!this.control?.setGeocodingSearchMarkers) return;
    const places = this.results.filter(hasSearchCoordinates);

    this.control.setGeocodingSearchMarkers(places.map((place, i) => ({
      id: `search-result:${i}`, name: place.name, latitude: place.latitude, longitude: place.longitude,
      icon: PlacesPlugin.placeNoteHost.resolveIcon(searchResultNoteRequest(place)),
    })));
    const markers = getStoredSearchResultMarkers(this.map);

    for (const [index, marker] of markers.entries()) {
      const element = marker.getElement?.();
      const place = places[index];

      if (!element || !place) continue;
      this.pins.set(place, element);
      element.classList.add('places-search-preview-pin');
      element.setAttribute('aria-label', place.name || place.address);
      element.title = place.name || place.address;
      element.classList.toggle('is-highlighted', place === this.highlighted);
      element.addEventListener('click', event => {
        event.stopImmediatePropagation();
        event.preventDefault();
        this.preview(place);
      }, { capture: true });
    }
  }

  currentArea(): PlaceSearchArea | null {
    const bounds = this.control?.getBounds?.();

    return bounds ? searchAreaFromBounds(bounds) : null;
  }

  currentCamera(): MapCameraIntent | undefined {
    const view = this.control?.getViewState?.();

    if (view) return { kind: 'explicit', center: [view.center.longitude, view.center.latitude], zoom: view.zoom };
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribeBounds?.();
    this.unsubscribe?.();
    cleanupMapContainer(this.map);
    this.host.remove();
  }
}
