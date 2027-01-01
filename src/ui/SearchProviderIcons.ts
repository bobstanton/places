import { setIcon, setTooltip } from 'obsidian';
import type { Place } from 'places-shared/place';
import { SearchResultClasses } from 'places-shared/map';

export const searchProviderNames = new Map<string, string>();

export function renderSearchProviderIcons(row: HTMLElement, place: Place, draw: (el: HTMLElement, source: string) => void = setIcon): void {
  if (!place.source) return;
  const group = row.createSpan({ cls: 'places-search-result-providers' });

  for (const source of place.sources ?? [place.source]) {
    const name = searchProviderNames.get(source) ?? source;
    const icon = group.createSpan({ cls: SearchResultClasses.icon, attr: { role: 'img', 'aria-label': name } });

    draw(icon, source);
    setTooltip(icon, name);
  }
}
