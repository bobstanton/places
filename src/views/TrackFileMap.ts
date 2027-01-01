import type { FeatureCollection } from 'geojson';
import type { App, TFile } from 'obsidian';
import { createSelectableTrackChart } from '../services/ChartPointSelection';
import type { TrackData } from 'places-shared/geo';
import type { GeoJSONOverlay } from 'places-shared/overlay';
import { normalizeChartBlockSettings } from 'places/core';
import { formatKmInSystem, formatMetersInSystem } from 'places-shared/units';
import { getErrorMessage, Utilities } from 'places-shared/utils';
import { isTrackFeature, trackNoteFields, getSpeedWindow } from 'places/core';
import { ChartService } from 'places/core/charts';
import PlacesPlugin from '../main';
import { applyBlockTemplates } from '../services/BlockTemplateResolver';
import { buildMapSurfacePlan } from '../services/MapSurfacePlan';
import { renderMapContentErrors } from '../services/MapSurfaceChrome';
import { loadSurfaceOverlays, OVERLAY_ERRORS_CLASS } from '../services/MapSurfaceOverlays';
import { OverlayService } from '../services/OverlayService';
import { configurationErrors, resolveMapInput, resolveMapSettings } from '../services/MapSettingsResolver';
import { cleanupMapContainer } from '../services/MapSurfaceCleanup';
import { getMapSurfaceController } from '../services/MapSurfaceControllers';
import { renderMapSurface } from '../services/MapSurfaceRenderer';
import { trackPreparation } from '../services/TrackPreparationWorker';

export class TrackFileMap {
  private container: HTMLElement;
  private readonly footer: HTMLElement;
  private disposeProfile?: () => void;
  private job?: AbortController;
  private provider?: string;

  private readonly overlayService: OverlayService;
  private static readonly active = new Set<TrackFileMap>();
  private refresh?: () => Promise<void>;
  private stopWatchingTemplate?: () => void;

  static refreshAll(): void {
    for (const view of this.active) void view.refresh?.();
  }

  constructor(readonly host: HTMLElement, app: App) {
    this.overlayService = new OverlayService(app, id => PlacesPlugin.getOverlayPreset(id));
    this.container = host.createDiv('places-map-container');
    this.footer = host.createDiv('places-file-footer');
  }

  clear(): void {
    this.stopWatchingTemplate?.();
    TrackFileMap.active.delete(this);
    this.refresh = undefined;
    this.job?.abort();
    this.disposeProfile?.();
    this.disposeProfile = undefined;
    this.footer.empty();
    cleanupMapContainer(this.container);
    this.container.remove();
    this.container = this.host.createDiv('places-map-container');
    this.host.prepend(this.container);
    this.provider = undefined;
  }

  error(message: string): HTMLElement {
    this.clear();
    const panel = this.container.createDiv('places-centered-column');

    panel.createDiv({ text: message });
    return panel;
  }

  show(file: TFile, geojson: FeatureCollection): void {
    this.job?.abort();
    this.job = new AbortController();
    const { signal } = this.job;

    this.disposeProfile?.();
    this.disposeProfile = undefined;
    this.footer.empty();
    const lines = geojson.features.filter(isTrackFeature);

    const profile = lines.length === 1
      ? trackPreparation.prepare({ format: 'geojson', geojson, name: file.basename }, getSpeedWindow(), signal).catch(error => {
        if (!signal.aborted) this.footer.createDiv({ text: getErrorMessage(error) });

        return undefined;
      }) : undefined;

    TrackFileMap.active.add(this);
    let generation = 0;
    let profileChannel: string | undefined;

    this.refresh = async () => {
      const current = ++generation;
      const isStale = () => signal.aborted || current !== generation;

      try {
        await this.render(file, geojson, isStale, channel => {
          void profile?.then(track => {
            if (isStale() || !track || track.points.length < 2 || (this.disposeProfile && profileChannel === channel)) return;
            this.disposeProfile?.();
            profileChannel = channel;
            this.drawProfile(track, file.path, channel);
          }).catch(error => {
            if (!isStale()) this.footer.createDiv({ text: getErrorMessage(error) });
          });
        });
      } catch (error) {
        if (!isStale()) this.error(getErrorMessage(error));
      }
    };

    void this.refresh();
  }

  private async render(file: TFile, geojson: FeatureCollection, isStale: () => boolean, onSettings: (channel?: string) => void): Promise<void> {
    const block = { settings: {} as Record<string, unknown> };
    const template = PlacesPlugin.settings.defaultTemplate;
    this.stopWatchingTemplate = PlacesPlugin.templateNotes?.watch(this, block.settings, file.path, template, () => void this.refresh?.());
    const warnings = await applyBlockTemplates(block, file.path, PlacesPlugin.templateNotes, template);

    if (isStale()) return;
    const { providerName, blockPatch } = resolveMapInput(block);
    const resolved = resolveMapSettings({ providerName, rawBlockSettings: block.settings, blockPatch, warnings, placeCount: 0 });
    onSettings(resolved.config.selectionChannel);
    const overlay: GeoJSONOverlay = { type: 'geojson', geojson, source: file.path };

    await this.overlayService.prepareWaypoints(overlay, resolved.config.waypointLabelTemplate, resolved.config.waypointIconMappings);
    if (isStale()) return;
    const input = { surfaceKind: 'other' as const, resolved, places: [], source: { path: file.path }, isStale };
    const { plan, errors } = buildMapSurfacePlan({ ...input, overlays: [overlay] });
    const mapContainer = this.container;
    const controller = getMapSurfaceController(mapContainer);

    if (controller && this.provider === providerName) {
      controller.setPlan(plan, { source: 'file' });
      await controller.reconcile();
    } else {
      if (controller) cleanupMapContainer(mapContainer);
      mapContainer.empty();
      this.provider = providerName;
      await renderMapSurface({
        host: this.host, mapContainer, height: '100%', sourcePath: file.path,
        providerName, renderPlan: plan,
        chrome: { onRefresh: async () => this.refresh?.() },
        onRerenderRequested: async reason => {
          const active = getMapSurfaceController(mapContainer);

          if (active) active.restartSurface(reason);
          else await this.refresh?.();
        },
      });
    }

    if (isStale()) return;
    renderMapContentErrors(this.footer, [
      ...errors, ...configurationErrors(resolved),
    ], 'places-file-config-error', this.refresh);
    renderMapContentErrors(this.footer, [], OVERLAY_ERRORS_CLASS);
    if (block.settings.overlays) {
      await loadSurfaceOverlays({
        sourcePath: file.path,
        host: this.footer, container: mapContainer, service: this.overlayService, isStale,
        overlays: block.settings.overlays, waypointLabelTemplate: resolved.config.waypointLabelTemplate, waypointIconMappings: resolved.config.waypointIconMappings,
        buildPlan: ({ overlays, presetRequests }) => buildMapSurfacePlan({
          ...input, overlays: [overlay, ...overlays], overlayPresetRequests: presetRequests,
        }).plan,
      });
    }
  }

  private drawProfile(track: TrackData, trackPath: string, channel?: string): void {
    const { units } = PlacesPlugin.settings;
    const { metrics, points } = track;
    const stats = [formatKmInSystem(metrics.distance, units)];
    let samples = 0;
    const elevation = points.some(p => Number.isFinite(p.elevationMeters) && ++samples === 2);

    if (elevation) {
      stats.push('↑ ' + formatMetersInSystem(metrics.elevationGain, units), '↓ ' + formatMetersInSystem(metrics.elevationLoss, units));
    }
    const { durationSeconds } = trackNoteFields(track);

    if (durationSeconds) stats.push(Utilities.formatDuration(durationSeconds, true, false));
    const summary = { cls: 'places-file-stats', text: stats.join('   ·   ') };

    if (!elevation) {
      const totals = this.footer.createDiv(summary);

      this.disposeProfile = () => totals.remove();
      return;
    }

    const profile = this.footer.createEl('details', { cls: 'places-file-profile' });

    profile.open = true;
    profile.createEl('summary', { ...summary, attr: { 'aria-label': 'Elevation Profile, ' + summary.text } });
    const chartEl = profile.createDiv('places-chart');
    const settings = normalizeChartBlockSettings({ chartType: 'elevation' });
    const { chart, dispose } = createSelectableTrackChart(new ChartService(), chartEl, track, settings, units, {
      sourcePath: trackPath, trackPath, channel,
    });

    this.disposeProfile = () => {
      dispose();
      chart.destroy();
      profile.remove();
    };
  }
}
