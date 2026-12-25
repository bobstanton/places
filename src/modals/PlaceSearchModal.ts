import { distinctSearchResults } from '../places-services/SearchResults';
import { App, SuggestModal, ToggleComponent, setIcon } from 'obsidian';
import { logger } from 'places-shared/utils';
import type { Place } from 'places-shared/place';
import { renderSearchResult } from 'places-shared/map';
import type { MapCameraIntent } from 'places-shared/render';
import type { PlaceSearchArea } from 'places-shared/settings';
import { AggregatorApiService } from '../places-services/AggregatorApiService';
import { highlightSuggestion, refreshSuggestModal, useTextInputHomeEndKeys } from './SuggestModalKeymap';
import { nameInSearchArea, readSearchArea, resolveSearchResult, searchAreaBoxes } from './PlaceSearchArea';
import { SearchResultAttributions } from './SearchResultAttributions';
import { SearchAreaPicker } from './SearchAreaPicker';

export class PlaceSearchModal extends SuggestModal<Place> {
  private results: Place[] = [];
  private version = 0;
  private opened = false;
  private timer?: number;
  private areaEnabled: boolean;
  private areaHost?: HTMLElement;
  private footer?: HTMLElement;
  private picker?: SearchAreaPicker;
  private attributions?: SearchResultAttributions;
  private highlighted?: Place;
  private lastCamera?: MapCameraIntent;
  private readonly defaultArea: PlaceSearchArea | null;
  private resultsArea: PlaceSearchArea | null = null;

  constructor(app: App, private service: AggregatorApiService, private query: string, private callback: (place: Place) => void, defaultArea?: PlaceSearchArea | null) {
    super(app);
    this.limit = Infinity;
    this.defaultArea = readSearchArea(defaultArea);
    this.areaEnabled = Boolean(this.defaultArea);
    this.setPlaceholder('Search for places by name, address, or category');
  }

  override onOpen(): void {
    this.inputEl.value = this.query;
    useTextInputHomeEndKeys(this);
    this.opened = true;
    this.areaHost = createDiv();
    this.resultContainerEl.before(this.areaHost);
    this.footer = createDiv({ cls: 'places-search-footer places-attributions' });
    this.resultContainerEl.after(this.footer);
    this.attributions = new SearchResultAttributions(this.footer);
    const controls = this.footer.createDiv({ cls: 'places-search-area-controls' });
    const label = controls.createSpan({ text: 'Show map' });
    const toggle = new ToggleComponent(controls).setValue(this.areaEnabled).onChange(enabled => {
      this.areaEnabled = enabled;
      this.updateMap();
      this.startSearch('open');
    });

    toggle.toggleEl.setAttribute('aria-label', 'Show map');
    label.onclick = () => toggle.toggleEl.click();
    this.updateMap();
    this.startSearch('open');
  }

  private updateMap(): void {
    if (this.areaEnabled && this.areaHost) {
      this.picker = new SearchAreaPicker(this.areaHost, this.defaultArea, this.lastCamera, this.results, () => {
        if (this.opened && this.areaEnabled) this.startSearch('viewport');
      }, place => this.highlightResult(place));
    } else {
      this.lastCamera = this.picker?.currentCamera() ?? this.lastCamera;
      this.picker?.dispose();
      this.picker = undefined;
    }

    this.attributions?.setMap(this.picker?.map, this.picker?.attributionSelector);
  }

  getSuggestions(query: string): Place[] {
    if (this.opened && query !== this.query) {
      this.query = query;
      this.startSearch('input');
    }

    return this.results;
  }

  private startSearch(trigger: 'open' | 'input' | 'viewport'): void {
    const area = this.areaEnabled ? this.picker?.currentArea() ?? null : null;

    if (trigger === 'viewport' && JSON.stringify(area) === JSON.stringify(this.resultsArea)) return;
    const version = ++this.version;

    window.clearTimeout(this.timer);
    this.results = [];
    this.highlighted = undefined;
    this.resultsArea = area;
    const name = area ? nameInSearchArea(this.query) : this.query.trim();
    const configured = this.service.hasAvailableServices();
    const available = this.areaEnabled ? configured : this.service.hasUnboundedSearchProvider();

    this.emptyStateText = 'No results found.';
    if (!configured) this.emptyStateText = 'Enable a place search provider in Places settings.';
    else if (!available) this.emptyStateText = 'Show the map to search with the enabled providers.';
    else if (name.length < 3) this.emptyStateText = 'Enter at least three characters.';
    if (trigger !== 'input') refreshSuggestModal(this);
    this.updatePreview();
    if (name.length < 3 || !available || (this.areaEnabled && !area)) return;

    const update = (results: Place[]): void => {
      if (version !== this.version || !this.opened) return;
      const previous = this.highlighted;

      this.results = results;
      refreshSuggestModal(this);
      if (previous && previous !== this.highlighted) this.highlightResult(previous);
      this.updatePreview();
    };
    const search = async (): Promise<void> => {
      try {
        const publish = distinctSearchResults(update);

        publish(await (area
          ? this.service.lookupPlaceNameInArea(name, searchAreaBoxes(area), publish)
          : this.service.lookupPlace(name, publish)));
      } catch (error) {
        logger.error('Place search failed', error);
      }
    };

    if (trigger !== 'open') this.timer = window.setTimeout(() => { void search(); }, 500);
    else void search();
  }

  private updatePreview(): void {
    this.picker?.setResults(this.results);
    this.attributions?.setResults(this.results);
  }

  onSelectedChange(place: Place): void {
    this.highlighted = place;
    this.picker?.highlight(place);
  }

  private highlightResult(place: Place): void {
    const index = this.results.indexOf(place);

    if (index >= 0) highlightSuggestion(this, index);
  }

  renderSuggestion(place: Place, el: HTMLElement): void {
    el.addClass('place-suggestion-item');
    renderSearchResult(el, place, { renderIcon: (iconContainer, source) => setIcon(iconContainer, source), showWebsite: true, showTags: true });
  }

  onChooseSuggestion(place: Place): void {
    void resolveSearchResult(place, this.resultsArea).then(resolved => {
      if (resolved) this.callback(resolved);
    }).catch(error => { logger.error('Could not select the place', error); });
  }

  override onClose(): void {
    this.opened = false;
    this.version++;
    window.clearTimeout(this.timer);
    this.picker?.dispose();
    this.attributions?.dispose();
    this.areaHost?.remove();
    this.footer?.remove();
  }
}
