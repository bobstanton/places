import { MarkdownRenderChild } from "obsidian";
import { MapRefreshService } from "../services/MapRefreshService";
import { cleanupMapContainer } from "../services/MapSurfaceCleanup";

const MAP_CONTAINER_SELECTOR = '.places-map-container';

export class MapCleanupRenderChild extends MarkdownRenderChild {
  override onunload(): void {
    const mapContainer = this.containerEl.matches(MAP_CONTAINER_SELECTOR)
      ? this.containerEl
      : this.containerEl.querySelector<HTMLElement>(MAP_CONTAINER_SELECTOR);

    if (mapContainer) {
      cleanupMapContainer(mapContainer);
    }

    MapRefreshService.getInstance().unregisterMap(this.containerEl);
  }
}
