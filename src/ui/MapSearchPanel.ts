import { positionFloatingPanel } from "places-shared/ui";

export const SearchClasses = {
  container: 'places-geocoding-search',
  input: 'places-geocoding-input',
  results: 'places-geocoding-results',
  resultItem: 'places-geocoding-result-item',
  closeButton: 'places-geocoding-close',
  hidden: 'places-search-hidden',
  refreshButton: 'places-geocoding-refresh',
  selectedResult: 'places-marker-search-selected',
} as const;

export function stopSearchEvent(event: Event): void {
  event.stopPropagation();
  event.stopImmediatePropagation();
}

function createSearchPanel(parent: HTMLElement, placeholder: string, close: () => void, refresh?: () => void) {
  const container = parent.createDiv({ cls: [SearchClasses.container, SearchClasses.hidden] });

  container.dataset.ignoreSwipe = 'true';
  parent.insertBefore(container, parent.firstChild);
  const input = container.createEl('input', {
    cls: SearchClasses.input,
    attr: { type: 'text', placeholder, spellcheck: 'false' },
  });
  const button = (cls: string, text: string, label: string, action: () => void) => {
    const element = container.createDiv({ cls, text });

    element.setAttribute('aria-label', label);
    element.addEventListener('click', event => {
      event.preventDefault();
      stopSearchEvent(event);
      action();
    });

    return element;
  };

  if (refresh) {
    button(SearchClasses.refreshButton, '↻', 'Refresh search in current area', refresh)
      .setAttribute('title', 'Search in current map area');
  }
  button(SearchClasses.closeButton, '×', 'Close search', close);
  const results = container.createDiv({ cls: SearchClasses.results });

  results.addEventListener('wheel', event => {
    if (results.scrollHeight > results.clientHeight) event.stopPropagation();
  }, { passive: true });
  for (const type of ['keydown', 'keyup', 'keypress']) container.addEventListener(type, stopSearchEvent);

  return { container, input, results };
}

export abstract class MapSearchPanel {
  protected readonly container: HTMLElement;
  protected readonly input: HTMLInputElement;
  protected readonly resultsEl: HTMLElement;
  protected destroyed = false;
  private disposePosition?: () => void;

  constructor(protected readonly parentContainer: HTMLElement, placeholder: string, refresh?: () => void) {
    const panel = createSearchPanel(parentContainer, placeholder, () => this.hide(), refresh);

    this.container = panel.container;
    this.input = panel.input;
    this.resultsEl = panel.results;
  }

  get visible(): boolean {
    return !this.container.classList.contains(SearchClasses.hidden);
  }

  show(): void {
    if (this.destroyed) return;
    this.container.removeClass(SearchClasses.hidden);
    this.disposePosition?.();
    this.disposePosition = positionFloatingPanel(this.parentContainer, this.container, 'map');
    this.input.focus();
  }

  hide(): void {
    if (this.destroyed) return;
    this.container.addClass(SearchClasses.hidden);
    this.disposePosition?.();
    this.disposePosition = undefined;
    this.input.value = '';
    this.resultsEl.empty();
    this.resetSearch();
  }

  protected abstract resetSearch(): void;

  toggle(): void {
    if (this.visible) this.hide();
    else this.show();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.hide();
    this.destroyed = true;
    this.container.remove();
  }
}
