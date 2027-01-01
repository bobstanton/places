import { parseBoolean } from "places-shared/settings";

const EMPTY_MAP_HELP_CLASS = 'places-empty-map-help';

export function shouldShowEmptyMapHelp(blockSetting: unknown, globalSetting: boolean, trackBuilderEnabled: boolean): boolean {
  if (trackBuilderEnabled) {
    return false;
  }

  return parseBoolean(blockSetting, globalSetting);
}

export function renderEmptyMapHelp(container: HTMLElement, render: (host: HTMLElement) => void): void {
  clearEmptyMapHelp(container);
  if (container.closest('.places-note-map-view')) return;
  render(container.createDiv({ cls: EMPTY_MAP_HELP_CLASS }));
}

export function clearEmptyMapHelp(container: HTMLElement): void {
  for (const element of container.querySelectorAll(`.${EMPTY_MAP_HELP_CLASS}, .places-help-reference`)) {
    element.remove();
  }
}
