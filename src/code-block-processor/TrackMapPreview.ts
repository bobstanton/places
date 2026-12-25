import { MarkdownPostProcessorContext, MarkdownRenderChild } from "obsidian";
import { buildTrackPreviewPlace, PreviewTrack } from "places-shared/overlay";
import { type MapContextAction } from "places-shared/settings";
import { renderMapSurface } from "../services/MapSurfaceRenderer";
import { applyBlockWidth } from 'places-shared/obsidian/ui';
import { getErrorMessage, renderError } from 'places-shared/utils';
import PlacesPlugin from '../main';
import { buildMapSurfacePlan } from '../services/MapSurfacePlan';
import { renderMapContentErrors } from '../services/MapSurfaceChrome';
import { clearBlockOutput } from './RefreshableCodeBlock';
import { configurationErrors, resolvePreviewSettings } from "../services/MapSettingsResolver";

export { buildTrackPreviewPlace } from "places-shared/overlay";
export type { PreviewTrack } from "places-shared/overlay";

export interface TrackMapPreviewOptions {
  host: HTMLElement;
  mapContainerClass: string;
  ctx: MarkdownPostProcessorContext;
  block: HTMLElement;
  settings: Record<string, unknown>;
  height: string;
  tracks: PreviewTrack[];
  contextMenuActions?: readonly MapContextAction[];
  isStale?: () => boolean;
}

export async function renderTrackPreviewMap(options: TrackMapPreviewOptions): Promise<boolean> {
  const places = options.tracks.map(buildTrackPreviewPlace);

  const { block, ctx, settings } = options;
  const host = options.host.createDiv();
  const lifetime = new MarkdownRenderChild(host);
  let generation = 0;
  let stop: (() => void) | undefined;

  const render = async (): Promise<boolean> => {
    const current = ++generation;
    const isStale = () => generation !== current || options.isStale?.() === true || !block.contains(host);

    if (isStale()) return false;
    stop = PlacesPlugin.templateNotes?.watch(block, settings, ctx.sourcePath, PlacesPlugin.settings.defaultTemplate, () => void refresh());
    try {
      const { providerName, resolved } = await resolvePreviewSettings(settings, ctx.sourcePath, places.length, { height: options.height });

      if (isStale()) return false;
      clearBlockOutput(host);
      applyBlockWidth(block, resolved.config.width);
      const { plan, errors } = buildMapSurfacePlan({
        surfaceKind: 'other', resolved, source: { path: ctx.sourcePath }, isStale,
        places, overlays: [], contextMenuActions: options.contextMenuActions,
      });
      const result = await renderMapSurface({
        host, mapContainerClass: options.mapContainerClass, height: resolved.config.height,
        providerName, renderPlan: plan, sourcePath: ctx.sourcePath, ctx, isStale, onRerenderRequested: refresh,
      });

      if (isStale()) return false;
      renderMapContentErrors(host, [...errors, ...configurationErrors(resolved)], 'places-preview-config-error');
      return result.rendered;
    } catch (error) {
      if (!isStale()) {
        clearBlockOutput(host);
        renderError(host, { title: 'Map preview error', message: getErrorMessage(error) });
      }
      return false;
    }
  };
  const refresh = async () => { await render(); };

  lifetime.register(() => { generation++; stop?.(); });
  ctx.addChild(lifetime);
  return render();
}
