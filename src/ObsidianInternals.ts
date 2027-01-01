import { isRecord } from 'places-shared/utils';
import type { App, EventRef as ObsidianEventRef } from 'obsidian';

declare module 'obsidian' {
  interface SuggestModal<T> {
    updateSuggestions(): void;
    chooser: { setSelectedItem(index: number, event: null): void; values?: T[] };
  }

  interface Workspace {
    on(name: 'dataview:refresh-views', callback: () => void): ObsidianEventRef;
  }
}

export function installedPlugins(app: App): Record<string, unknown> {
  const registry: unknown = 'plugins' in app ? app.plugins : undefined;

  return isRecord(registry) && isRecord(registry.plugins) ? registry.plugins : {};
}
