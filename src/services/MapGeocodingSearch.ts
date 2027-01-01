import { renderSearchProviderIcons } from '../ui/SearchProviderIcons';
import { MapSearchPanel, SearchClasses, stopSearchEvent } from '../ui/MapSearchPanel';
import { distinctSearchResults } from '../places-services/SearchResults';
import { resolveSearchResult, searchAreaFromBounds } from '../modals/PlaceSearchArea';
import type { PlaceSearchArea } from 'places-shared/settings';
import { beginLoading, type LoadingHandle } from 'places-shared/obsidian/ui';
import { logger, renderError } from "places-shared/utils";
import { Place } from "places-shared/place";
import { PlacesBoundingBox } from "places-shared/geo";
import { renderSearchResult } from "places-shared/map";
import type { PartialPlacesResultsCallback } from "places-shared/services";

export interface GeocodingSearchCallbacks {
  searchPlaces: (query: string, bounds: PlacesBoundingBox, onPartialResults?: PartialPlacesResultsCallback) => Promise<Place[]>;
  // Called when a result's create-note button is pressed
  onCreateNote: (place: Place) => void;
  // Called when a result row is clicked - focuses the map on that result's marker
  centerOnPlace?: (place: Place) => void;
  getMapBounds: () => PlacesBoundingBox;
  // Called when search bar is closed
  onClose?: () => void;
  renderIcon?: (iconContainer: HTMLElement, source: string) => void;
  // The marker-rule icon a result would get as a note, shown in the list
  resolveResultIcon?: (place: Place) => string;
  // Called whenever the result list changes (new results or cleared)
  onResultsChanged?: (places: Place[], area?: PlaceSearchArea | null) => void;
}

export class MapGeocodingSearch extends MapSearchPanel {
  private loading?: LoadingHandle;

  private callbacks: GeocodingSearchCallbacks;
  private searchTimeout: number | null = null;
  private focusTimeout: number | null = null;
  private resultsArea: PlaceSearchArea | null = null;
  private currentResults: Place[] = [];
  private lastSearchedQuery = '';
  private activeInputQuery = '';
  private abortController: AbortController | null = null;

  constructor(parentContainer: HTMLElement, callbacks: GeocodingSearchCallbacks) {
    super(parentContainer, 'Search for places', () => this.refreshSearch());
    this.callbacks = callbacks;
    this.bindSearchEvents();
  }

  protected resetSearch(): void {
    this.cancelPendingSearch();
    if (this.focusTimeout !== null) window.clearTimeout(this.focusTimeout);
    this.focusTimeout = null;

    this.currentResults = [];
    this.lastSearchedQuery = '';
    this.activeInputQuery = '';
    this.callbacks.onResultsChanged?.([]);
    this.callbacks.onClose?.();
  }

  private bindSearchEvents(): void {
    const container = this.container;
    this.input.addEventListener('input', (e) => {
      stopSearchEvent(e);
      this.debouncedSearch(this.input.value);
    });

    this.input.addEventListener('focus', () => {
      this.expandResults();
    });

    this.input.addEventListener('keydown', (e) => {
      stopSearchEvent(e);

      if (e.key === 'Escape') {
        this.hide();
        e.preventDefault();
      }
    });

    container.addEventListener('focusout', () => {
      if (!this.visible || this.destroyed) return;
      if (this.focusTimeout !== null) window.clearTimeout(this.focusTimeout);
      this.focusTimeout = window.setTimeout(() => {
        this.focusTimeout = null;

        if (!container.contains(container.ownerDocument.activeElement)) {
          this.collapseResults();
        }
      }, 150);
    });
    container.addEventListener('focusin', () => {
      this.expandResults();
    });
  }

  private collapseResults(): void {
    this.resultsEl.addClass('places-hidden');
  }

  private expandResults(): void {
    this.resultsEl.removeClass('places-hidden');
  }

  private debouncedSearch(query: string): void {
    this.cancelPendingSearch();

    const trimmedQuery = query.trim();

    this.activeInputQuery = trimmedQuery;
    this.currentResults = [];
    this.resultsEl.empty();
    this.expandResults();
    this.callbacks.onResultsChanged?.([]);

    if (trimmedQuery.length < 3) {
      this.lastSearchedQuery = '';

      return;
    }

    this.searchTimeout = window.setTimeout(() => {
      this.searchTimeout = null;
      void this.performSearch(trimmedQuery);
    }, 500);
  }

  // Refresh search with current query in current map bounds.
  private refreshSearch(): void {
    const query = this.input.value.trim();

    this.activeInputQuery = query;

    if (query.length >= 3) {
      this.cancelPendingSearch();
      void this.performSearch(query);
    }
  }

  private async performSearch(query: string): Promise<void> {
    this.lastSearchedQuery = query;

    const searchAbortController = new AbortController();

    this.abortController = searchAbortController;
    const isCurrent = () => this.abortController === searchAbortController && !searchAbortController.signal.aborted
      && query === this.lastSearchedQuery && query === this.activeInputQuery && this.visible;

    this.loading?.remove();
    const loading = this.loading = beginLoading(this.container, { independent: true });

    this.resultsEl.empty();

    try {
      const bounds = this.callbacks.getMapBounds();
      const updateResultsIfCurrent = (results: Place[]) => {
        if (!isCurrent()) {
          return;
        }

        this.resultsArea = searchAreaFromBounds(bounds);
        this.currentResults = results;
        this.renderResults();
        this.expandResults();
        this.callbacks.onResultsChanged?.(this.currentResults, this.resultsArea);
      };

      const publish = distinctSearchResults(updateResultsIfCurrent);

      publish(await this.callbacks.searchPlaces(query, bounds, publish));
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        return;
      }

      if (!isCurrent()) {
        return;
      }

      logger.error('Geocoding search error:', error);
      this.resultsEl.empty();
      renderError(this.resultsEl, {
        title: 'Search failed.',
        retry: () => {
          if (this.visible && !this.abortController && query === this.input.value.trim()) return this.performSearch(query);
        },
      });
      this.expandResults();
      this.currentResults = [];
      this.callbacks.onResultsChanged?.([]);
    } finally {
      loading.remove();
      if (this.loading === loading) this.loading = undefined;

      if (this.abortController === searchAbortController) {
        this.abortController = null;
      }
    }
  }

  private renderResults(): void {
    this.resultsEl.empty();

    if (this.currentResults.length === 0) {
      this.resultsEl.createDiv({ cls: 'places-geocoding-no-results', text: 'No results found in this area.' });

      return;
    }

    this.currentResults.forEach((place, index) => {
      const item = this.resultsEl.createDiv({ cls: SearchClasses.resultItem });

      item.setAttribute('data-index', String(index));

      // Show the marker-rule icon the result's note would get: the row, the
      // preview marker, and the eventual note all agree.
      const ruleIcon = this.callbacks.resolveResultIcon?.(place);

      renderSearchResult(item, place, {
        renderIcon: ruleIcon
          ? (iconEl) => { iconEl.textContent = ruleIcon; }
          : undefined,
        showWebsite: false,
        renderActions: (actionsEl) => {
          const createButton = actionsEl.createEl('button', { cls: 'places-button mod-cta places-geocoding-create-note', text: 'Create note' });

          createButton.setAttribute('aria-label', `Create note for ${place.name || 'this place'}`);
          createButton.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            void this.selectResult(this.currentResults[index], true);
          });
        },
      });

      renderSearchProviderIcons(item, place, this.callbacks.renderIcon);

      // A row click only focuses the map on the result's preview marker;
      // creating a note takes the explicit button.
      item.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        void this.selectResult(this.currentResults[index], false);
      });
    });
    const current = this.currentResults;
    const page = current.find(place => place.loadMoreResults);
    if (page?.loadMoreResults) {
      const more = page.loadMoreResults;
      const button = this.resultsEl.createEl("button", { text: "More results" });
      button.addEventListener("click", () => {
        button.disabled = true;
        void more().then(results => {
          if (current !== this.currentResults || !button.isConnected) return;
          delete page.loadMoreResults;
          this.currentResults = current.concat(results);
          this.renderResults();
          this.callbacks.onResultsChanged?.(this.currentResults, this.resultsArea);
        }).catch((error: unknown) => {
          logger.error("Could not load more results", error);
          button.disabled = false;
          button.setText("Retry loading more results");
        });
      });
    }
  }

  private async selectResult(place: Place, createNote: boolean): Promise<void> {
    const index = this.currentResults.indexOf(place);

    if (index < 0) return;
    const resolved = await resolveSearchResult(place, this.resultsArea);

    if (!resolved || !this.visible || (this.currentResults[index] !== place && this.currentResults[index] !== resolved)) return;

    if (createNote) {
      this.callbacks.onCreateNote(resolved);
      this.hide();
    } else {
      if (resolved !== place) {
        this.currentResults[index] = resolved;
        this.callbacks.onResultsChanged?.(this.currentResults, this.resultsArea);
      }

      this.callbacks.centerOnPlace?.(resolved);
    }
  }

  private cancelPendingSearch(): void {
    this.loading?.remove();
    this.loading = undefined;

    if (this.searchTimeout !== null) {
      window.clearTimeout(this.searchTimeout);
      this.searchTimeout = null;
    }

    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
  }
}
