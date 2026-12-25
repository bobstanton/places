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

export function createSearchPanel(parent: HTMLElement, placeholder: string, close: () => void, refresh?: () => void) {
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
