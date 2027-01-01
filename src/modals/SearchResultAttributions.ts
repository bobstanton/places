import { sanitizeHTMLToDom } from 'obsidian';
import type { Place } from 'places-shared/place';

function parts(text: string): string[] {
  return text.split(/\s*[|;]\s*|\s+(?=©)/).map(part => part.trim()).filter(Boolean);
}

function creditKey(text: string): string {
  return text.replace(/^©\s*/, '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export class SearchResultAttributions {
  private readonly credits = new Map<string, Node>();
  private readonly element: HTMLSpanElement;
  private map?: HTMLElement;
  private attributionSelector?: string;
  private observer?: MutationObserver;
  private renderedKeys?: string;

  constructor(private readonly footer: HTMLElement) {
    this.element = createSpan();
  }

  setMap(map?: HTMLElement, attributionSelector?: string): void {
    this.observer?.disconnect();
    this.map = map;
    this.attributionSelector = attributionSelector;

    if (map) {
      this.observer = new MutationObserver(() => this.render());
      this.observer.observe(map, { childList: true, subtree: true, characterData: true });
    }

    this.render();
  }

  setResults(results: Place[]): void {
    this.credits.clear();

    for (const raw of new Set(results.flatMap(place => place.attributions ?? [place.attribution]).filter(Boolean))) {
      const fragment = sanitizeHTMLToDom(raw);
      const text = fragment.textContent?.trim() ?? '';

      if (fragment.querySelector('a')) {
        if (text) this.credits.set(creditKey(text), fragment);
      } else {
        for (const part of parts(text)) this.credits.set(creditKey(part), this.footer.ownerDocument.createTextNode(part));
      }
    }

    this.renderedKeys = undefined;
    this.render();
  }

  private render(): void {
    const native = this.attributionSelector ? this.map?.querySelector<HTMLElement>(this.attributionSelector) : null;
    const existing = new Set<string>();

    if (native && this.credits.size) {
      const nativeText = Array.from(native.childNodes).filter(node => node !== this.element).map(node => node.textContent).join('');

      for (const part of parts(nativeText)) existing.add(creditKey(part));

      for (const link of native.querySelectorAll('a')) {
        if (!this.element.contains(link)) existing.add(creditKey(link.textContent ?? ''));
      }
    }

    const missing = [...this.credits.keys()].filter(key => !existing.has(key));
    const target = native ?? this.footer;

    if (!missing.length) {
      this.element.remove();
      this.renderedKeys = undefined;

      return;
    }

    const hasBasemapCredits = existing.size > 0;
    const keys = JSON.stringify([hasBasemapCredits, ...missing]);

    if (keys === this.renderedKeys && this.element.parentElement === target) return;
    this.renderedKeys = keys;
    this.element.className = native ? 'places-map-result-attributions' : 'places-search-result-attributions';
    this.element.replaceChildren();

    for (const key of missing) {
      if (hasBasemapCredits || this.element.hasChildNodes()) this.element.append(' | ');
      this.element.append(this.credits.get(key)!.cloneNode(true));
    }

    if (native) native.append(this.element);
    else this.footer.prepend(this.element);
  }

  dispose(): void {
    this.observer?.disconnect();
    this.element.remove();
  }
}
