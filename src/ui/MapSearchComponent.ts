import { createSearchPanel, SearchClasses, stopSearchEvent } from '../ui/MapSearchPanel';
import { positionFloatingPanel } from "places-shared/ui";
import { MapPlace } from "places-shared/place";
import { renderSearchResult } from "places-shared/map";
import { getPlaceId } from "places-shared/track";

export interface SearchResult {
  place: MapPlace;
  index: number;
}

export interface MapSearchCallbacks {
  centerOnPlace: (place: MapPlace) => void;
  highlightPlace: (place: MapPlace) => void;
  setSearchMatches?: (ids: readonly string[]) => void;
  clearHighlight?: () => void;
  onClose?: () => void;
  renderIcon?: (iconContainer: HTMLElement, iconName: string) => void;
}

export { SearchClasses } from './MapSearchPanel';

export class MapSearchComponent {
  private markerObserver?: MutationObserver;
  private container: HTMLElement;
  private input!: HTMLInputElement;
  private resultsEl!: HTMLElement;

  private places: MapPlace[] = [];
  private results: SearchResult[] = [];
  private currentIndex = 0;
  private firstResult = 0;
  private callbacks: MapSearchCallbacks;
  private isVisible = false;
  private loading = false;
  private awaitingMatch = false;
  private destroyed = false;
  private disposePosition: (() => void) | null = null;
  private disposeDocumentKeys: (() => void) | null = null;

  constructor(private readonly parentContainer: HTMLElement, callbacks: MapSearchCallbacks) {
    this.callbacks = callbacks;
    this.container = this.createSearchBar(parentContainer);
  }

  setLoading(loading: boolean): void {
    this.loading = loading;
  }

  setPlaces(places: MapPlace[]): void {
    if (this.destroyed) return;
    this.places = places;

    if (this.input.value) {
      this.performSearch(this.input.value, !this.awaitingMatch);
      this.awaitingMatch = false;
    }
  }

  show(): void {
    if (this.destroyed) return;
    this.container.removeClass(SearchClasses.hidden);
    this.isVisible = true;
    this.disposePosition?.();
    this.disposePosition = positionFloatingPanel(this.parentContainer, this.container, 'map');
    this.input.focus();
  }

  hide(): void {
    if (this.destroyed) return;
    this.container.addClass(SearchClasses.hidden);
    this.isVisible = false;
    this.disposePosition?.();
    this.disposePosition = null;
    this.input.value = '';
    this.awaitingMatch = false;
    this.results = [];
    this.currentIndex = 0;
    this.resultsEl.empty();
    this.clearHighlight();
    this.callbacks.onClose?.();
  }

  toggle(): void {
    if (this.isVisible) {
      this.hide();
    } else {
      this.show();
    }
  }

  get visible(): boolean {
    return this.isVisible;
  }

  private createSearchBar(parent: HTMLElement): HTMLElement {
    const { container, input, results } = createSearchPanel(parent, 'Search markers and waypoints...', () => this.hide());

    this.input = input;
    this.resultsEl = results;
    results.addEventListener('scroll', () => {
      if (results.scrollTop + results.clientHeight >= results.scrollHeight - 100) this.appendResults();
    });
    this.input.dataset.placesSearchInput = 'true';

    this.input.addEventListener('input', (e) => {
      stopSearchEvent(e);
      this.performSearch(this.input.value);
      this.awaitingMatch = this.loading && !this.results.length;
    });

    const handleKeydown = (e: KeyboardEvent) => {
      stopSearchEvent(e);

      if (e.key === 'Enter') {
        if (this.results.length > 0) {
          this.navigateToResult(this.currentIndex);
        }

        e.preventDefault();
      } else if (e.key === 'Escape') {
        this.hide();
        e.preventDefault();
      } else if (e.key === 'ArrowUp') {
        this.selectPrev();
        e.preventDefault();
      } else if (e.key === 'ArrowDown') {
        this.selectNext();
        e.preventDefault();
      }
    };

    this.input.addEventListener('keydown', handleKeydown);

    const documentKeyHandler = (e: KeyboardEvent) => {
      if (e.target === this.input) {
        if (e.type === 'keydown') handleKeydown(e);
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
    };
    const ownerDocument = this.input.ownerDocument;

    ownerDocument.addEventListener('keydown', documentKeyHandler, true);
    ownerDocument.addEventListener('keyup', documentKeyHandler, true);
    ownerDocument.addEventListener('keypress', documentKeyHandler, true);

    this.disposeDocumentKeys = () => {
      ownerDocument.removeEventListener('keydown', documentKeyHandler, true);
      ownerDocument.removeEventListener('keyup', documentKeyHandler, true);
      ownerDocument.removeEventListener('keypress', documentKeyHandler, true);
    };

    return container;
  }

  private performSearch(query: string, preserveSelection = false): void {
    const selected = preserveSelection ? this.results[this.currentIndex]?.place : undefined;
    const selectedId = selected ? getPlaceId(selected) : undefined;
    const scrollTop = this.resultsEl.scrollTop;
    const normalizedQuery = query.toLowerCase().trim();

    if (!normalizedQuery) {
      this.results = [];
      this.currentIndex = 0;
      this.resultsEl.empty();
      this.clearHighlight();

      return;
    }

    this.results = this.places
      .map((place, index) => ({ place, index }))
      .filter(({ place }) =>
        place.name.toLowerCase().includes(normalizedQuery)
        || (place.metadata?.isWaypoint && place.originalName?.toLowerCase().includes(normalizedQuery))
      )
      .sort((a, b) => {
        const aStarts = a.place.name.toLowerCase().startsWith(normalizedQuery);
        const bStarts = b.place.name.toLowerCase().startsWith(normalizedQuery);

        if (aStarts !== bStarts) return aStarts ? -1 : 1;

        return 0;
      });

    const selectedIndex = selectedId === undefined ? -1 : this.results.findIndex(result => getPlaceId(result.place) === selectedId);

    this.currentIndex = Math.max(0, selectedIndex);
    this.renderResults();

    if (preserveSelection) this.resultsEl.scrollTop = scrollTop;
    if (!this.results.length) {
      this.clearHighlight();

      return;
    }

    if (selectedId !== undefined && selectedIndex < 0) this.clearHighlight();
    const ids = new Set<string>();

    for (const { place } of this.results) {
      const owner = place.metadata?.waypointOwner;

      ids.add(typeof owner === 'string' ? owner : getPlaceId(place));
    }
    this.callbacks.setSearchMatches?.([...ids]);
    this.markMatches(ids);
    if (!preserveSelection) this.navigateToResult(0);
  }

  private markMatches(ids: Set<string>): void {
    this.markerObserver?.disconnect();
    const map = this.parentContainer.querySelector<HTMLElement>('.places-map-container');

    if (!map) return;
    const selector = '.places-marker[data-place-id]';
    const mark = (marker: Element) => marker.classList.toggle('places-marker-matched', ids.has(marker.getAttribute('data-place-id') ?? ''));

    map.querySelectorAll<HTMLElement>(selector).forEach(mark);
    this.markerObserver = new MutationObserver(records => {
      for (const record of records) {
        record.addedNodes.forEach(node => {
          const win = node.ownerDocument?.defaultView;

          if (!win || !(node instanceof win.Element)) return;
          if (node.matches(selector)) mark(node);
          node.querySelectorAll(selector).forEach(mark);
        });
      }
    });
    this.markerObserver.observe(map, { childList: true, subtree: true });
  }

  private clearHighlight(): void {
    this.markerObserver?.disconnect();
    this.markerObserver = undefined;
    this.parentContainer.querySelectorAll('.places-marker-matched').forEach(marker => marker.classList.remove('places-marker-matched'));
    this.callbacks.clearHighlight?.();
  }

  private renderResults(): void {
    this.resultsEl.empty();

    if (this.results.length === 0) {
      if (this.input.value.trim() && !this.loading) {
        this.resultsEl.createDiv({ cls: 'places-geocoding-no-results', text: 'No markers or waypoints found' });
      }

      return;
    }

    this.firstResult = Math.max(0, this.currentIndex - 99);
    this.appendResults();
  }

  private appendResults(): void {
    const start = this.firstResult + this.resultsEl.childElementCount;

    this.results.slice(start, start + 100).forEach((result, offset) => {
      const displayIndex = start + offset;
      const item = this.resultsEl.createDiv({ cls: SearchClasses.resultItem });

      item.setAttribute('data-index', String(displayIndex));

      if (displayIndex === this.currentIndex) {
        item.addClass(SearchClasses.selectedResult);
      }

      const placeForRenderer = {
        name: result.place.name,
        latitude: result.place.latitude,
        longitude: result.place.longitude,
        address: result.place.metadata?.isWaypoint ? result.place.subtitle ?? '' : '',
        city: '',
        state: '',
        postalCode: '',
        country: '',
        website: '',
        tags: [],
        source: 'marker',
        attribution: ''
      };

      renderSearchResult(item, placeForRenderer, {
        renderIcon: this.callbacks.renderIcon ? (iconEl) => {
          if (result.place.icon) {
            iconEl.textContent = result.place.icon;
          } else if (this.callbacks.renderIcon) {
            this.callbacks.renderIcon(iconEl, 'target');
          }
        } : undefined,
        showWebsite: false,
        showTags: false
      });

      item.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.currentIndex = displayIndex;
        this.updateSelectedResult();
        this.navigateToResult(displayIndex);
      });
    });
  }

  private updateSelectedResult(): void {
    const end = this.firstResult + this.resultsEl.childElementCount;

    if (this.currentIndex < this.firstResult || this.currentIndex > end) this.renderResults();
    else if (this.currentIndex === end) this.appendResults();
    this.resultsEl.querySelectorAll(`.${SearchClasses.resultItem}`).forEach(item => {
      item.removeClass(SearchClasses.selectedResult);
    });

    const currentItem = this.resultsEl.querySelector(`[data-index="${this.currentIndex}"]`);

    if (currentItem) {
      currentItem.addClass(SearchClasses.selectedResult);
      currentItem.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  private selectNext(): void {
    if (this.results.length === 0) return;
    this.currentIndex = (this.currentIndex + 1) % this.results.length;
    this.updateSelectedResult();
    this.navigateToResult(this.currentIndex);
  }

  private selectPrev(): void {
    if (this.results.length === 0) return;
    this.currentIndex = (this.currentIndex - 1 + this.results.length) % this.results.length;
    this.updateSelectedResult();
    this.navigateToResult(this.currentIndex);
  }

  private navigateToResult(index: number): void {
    if (this.results.length === 0 || index < 0 || index >= this.results.length) return;

    const result = this.results[index];

    this.callbacks.centerOnPlace(result.place);
    this.callbacks.highlightPlace(result.place);

    this.input.focus();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.hide();
    this.destroyed = true;
    this.disposePosition?.();
    this.disposePosition = null;
    this.disposeDocumentKeys?.();
    this.disposeDocumentKeys = null;
    this.container.remove();
  }
}
