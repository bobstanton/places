import { normalizeCodeBlockKeys } from "places-shared/settings";
import { logger as rootLogger } from "places-shared/utils";
import { App, MarkdownPostProcessorContext, TFile, setIcon } from "obsidian";
import { UnitsSystem, metersToFeet, meters, getElevationUnit, Meters } from "places-shared/units";
import { ColorSchemes } from "places-shared/track";
import { parsePositiveInt, parsePositiveFloat, parseOpacity, parseEnum, parseShortDistanceAsMeters, conditionalProps } from "places-shared/settings";
import { renderErrorWithHelp, getErrorMessage, numericRange } from "places-shared/utils";
import { createMapExportButton } from "../services/MapExportMenu";
import PlacesPlugin from "../main";
import { FrequencyAnalysisService } from "../services/FrequencyAnalysisService";
import { FrequencySegment, FrequencyAnalysisResult } from 'places/core/strategies';
import { TrackDataService } from "../services/TrackDataService";
import { PlaceDataService } from "../services/PlaceDataService";
import { VaultQueryPreparingError } from '../services/VaultQueryServiceBase';
import { queryFailure, renderVaultQueryWaitingState } from "./VaultQueryWaitingState";
import { applyBlockWidth } from "places-shared/obsidian/ui";
import { MapRefreshService } from "../services/MapRefreshService";
import { registerRefreshableCodeBlock, clearBlockOutput, createOwnNoteEditRefreshGuard } from "./RefreshableCodeBlock";
import { renderHoverPlaceholder } from "places-shared/obsidian/ui";
import { watchBlockTemplates } from './MapRefreshInputs';
import { mapBlockSource } from './MapBlockViewport';
import { MapLoadingProgress } from '../ui/MapLoadingProgress';
import { renderMapContentErrors } from '../services/MapSurfaceChrome';
import { configurationErrors, resolvePreviewSettings } from '../services/MapSettingsResolver';
import { buildLoadingMapPlan, buildMapSurfacePlan } from '../services/MapSurfacePlan';
import { renderMapSurface } from "../services/MapSurfaceRenderer";
import { createMapRefreshButton, createFloatingButtonContainer } from "../services/MapFloatingControls";
import { RenderStalenessGuard } from "places-shared/obsidian/ui";
import { canLoadOptionsWithMap, reserveMapControls, type MapParameterContext } from "../services/ParameterScopes";
import { BlockParameterSupport, type AppliedBlockParameters } from "../services/BlockParameters";
import { ParsedCodeBlock, optionalStringSetting, parseCodeBlock } from 'places/core';
import { resolveEffectiveHeatmapColorScheme, buildHeatmapExportGeoJson, type FrequencyStrategyName } from 'places/core/strategies';

const logger = rootLogger.scope('Heatmap');

interface HeatmapBlockSettings {
  dataview?: string;  
  query?: string;  
  gridSize: Meters;  
  maxSegments: number;
  minFrequency: number;
  colorScheme: string;
  colorSchemeExplicit: boolean;
  units: UnitsSystem;
  presentation: Record<string, unknown>;
  strategy: FrequencyStrategyName;
  legendLocation: 'hidden' | 'top' | 'bottom';
  infoLocation: 'hidden' | 'top' | 'bottom';
  minOpacity: number;  
  maxOpacity: number;  
  lineOpacity?: number;  
  lineWidth: number;  
  lineStyle?: string;  
}

const HeatmapBlockDefaultSettings: Omit<HeatmapBlockSettings, 'units'> = {
  gridSize: meters(100),
  maxSegments: 100,
  minFrequency: 2,
  colorScheme: 'yellow-to-red',
  colorSchemeExplicit: false,
  presentation: {},
  strategy: 'track-corridor',
  legendLocation: 'hidden',
  infoLocation: 'hidden',
  minOpacity: 0.01,
  maxOpacity: 1.0,
  lineWidth: 3,
  lineStyle: ''
};

export class HeatmapBlockProcessor {
  private frequencyService: FrequencyAnalysisService;

  constructor(private app: App, trackDataService: TrackDataService, private placeDataService: PlaceDataService, private blockParameters: BlockParameterSupport, private readIndexProgress?: () => { current: number; total: number } | undefined) {
    this.frequencyService = new FrequencyAnalysisService(app, trackDataService);
  }

  async processCodeBlock(source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext): Promise<void> {
    if (renderHoverPlaceholder(el, '🗺️ Heatmap preview not available in hover')) return;

    const stalenessGuard = new RenderStalenessGuard(el, ctx.sourcePath);

    ctx.addChild(stalenessGuard);

    const parsed = parseCodeBlock(source);
    const autoRefresh = parsed.settings.autorefresh;
    const deferOptions = canLoadOptionsWithMap(parsed.settings);
    let parameters: AppliedBlockParameters | null = null;
    let releaseControls: (() => void) | undefined;

    const process = this.processCodeBlock.bind(this);
    let waiting = false;
    let failed = false;
    let applied = false;
    const loading = new MapLoadingProgress(el, this.readIndexProgress);

    ctx.addChild(loading);

    try {
      if (parsed.settings.queryParameters) loading.setPhase({ kind: 'controls' });
      if (!deferOptions) parameters = await this.blockParameters.apply(parsed, el, ctx);
      const settings = this.parseSettings(parsed);
      watchBlockTemplates(el, source, ctx, parsed.settings, stalenessGuard, process);

      if (stalenessGuard.superseded) return;
      clearBlockOutput(el);
      if (deferOptions) releaseControls = reserveMapControls(el, parsed.settings, 'above');
      const [view, resolvedParameters] = await Promise.all([
        this.openHeatmap(el, settings, ctx, source, () => failed || stalenessGuard.superseded),
        deferOptions ? this.blockParameters.apply(parsed, el, ctx) : parameters,
      ]);

      parameters = resolvedParameters;

      if (!view || stalenessGuard.superseded) return;
      loading.setPhase({ kind: 'querying' });

      let files: TFile[];

      if (settings.dataview || settings.query) {
        try {
          files = await this.placeDataService.getFilesFromQuerySettings(settings, ctx.sourcePath, parameters?.parameterScope);
        } catch (error) {
          if (stalenessGuard.superseded) return;
          const failure = queryFailure(error);

          if (failure instanceof VaultQueryPreparingError) {
            waiting = true;
            loading.remove();
            renderVaultQueryWaitingState(el, source, ctx, process,
              { providerWait: failure.providerWait, preview: view.mapContainer, readIndexProgress: this.readIndexProgress });
          } else {
            clearBlockOutput(el);
            renderErrorWithHelp(el, failure ?? { title: 'Query Error', message: getErrorMessage(error) });
          }

          return;
        }
      } else {
        files = this.app.vault.getMarkdownFiles();
      }

      if (stalenessGuard.superseded) return;
      if (files.length === 0) {
        logger.warn('No files to analyze');
        clearBlockOutput(el);
        const emptyMessage = el.createDiv({ cls: "places-centered places-empty" });

        setIcon(emptyMessage, "info");
        emptyMessage.appendText(" No files found matching the query.");

        return;
      }

      loading.setPhase({ kind: 'analyzing' });
      const result = await this.frequencyService.analyzeVaultFrequency(
        files,
        settings.gridSize,
        settings.minFrequency,
        settings.maxSegments,
        message => logger.debug(message),
        settings.strategy,
        settings.minOpacity,
        settings.maxOpacity
      );

      if (stalenessGuard.superseded) return;
      if (result.segments.length === 0) {
        clearBlockOutput(el);
        logger.warn('No segments generated');
        const message = settings.strategy === 'track-corridor'
          ? "ℹ️ No overlapping tracks found. Try selecting tracks that cover the same geographic area."
          : "ℹ️ No coordinates found. Files need Location or Overlay Source in frontmatter.";

        el.createDiv({
          text: message,
          cls: "places-centered places-empty"
        });

        return;
      }

      await view.apply(result);
      applied = true;
    } catch (error) {
      if (stalenessGuard.superseded) return;
      failed = true;
      logger.error("Error in places-heatmap code block", error);
      clearBlockOutput(el);
      renderErrorWithHelp(el, {
        icon: "⚠️",
        title: "Heatmap Error",
        message: getErrorMessage(error)
      });
    } finally {
      releaseControls?.();
      loading.remove();
      if (!stalenessGuard.superseded && !waiting) {
        parameters?.renderStrip();
        registerRefreshableCodeBlock({
          ariaLabel: applied ? undefined : "Refresh heatmap",
          autoRefresh,
          source,
          el,
          ctx,
          process,
          shouldAutoRefresh: createOwnNoteEditRefreshGuard(source, ctx.sourcePath),
          query: typeof parsed.settings.query === 'string' ? parsed.settings.query || null : null,
        });
      }
    }
  }

  private parseSettings(parsed: ParsedCodeBlock): HeatmapBlockSettings {
    const pairs = normalizeCodeBlockKeys(parsed.settings, ['lineWidth', 'lineStyle']);
    const settings: HeatmapBlockSettings = { ...HeatmapBlockDefaultSettings, units: PlacesPlugin.settings.units };

    settings.presentation = pairs;

    Object.assign(settings, conditionalProps({
      dataview: optionalStringSetting(pairs, 'dataview'),
      query: optionalStringSetting(pairs, 'query'),
      lineStyle: optionalStringSetting(pairs, 'lineStyle')?.trim(),  
      gridSize: parseShortDistanceAsMeters(pairs.gridSize, settings.units),
      maxSegments: parsePositiveInt(pairs.maxSegments),
      minFrequency: parsePositiveInt(pairs.minFrequency),
      colorScheme: optionalStringSetting(pairs, 'colorScheme')?.trim() || undefined,
      colorSchemeExplicit: !!optionalStringSetting(pairs, 'colorScheme')?.trim(),
      strategy: parseEnum(pairs.strategy, ['density-cloud', 'track-corridor', 'opacity-stacking'] as const),
      legendLocation: parseEnum(pairs.legendLocation, ['hidden', 'top', 'bottom'] as const),
      infoLocation: parseEnum(pairs.infoLocation, ['hidden', 'top', 'bottom'] as const),
      minOpacity: parseOpacity(pairs.minOpacity),
      maxOpacity: parseOpacity(pairs.maxOpacity),
      lineOpacity: parseOpacity(pairs.lineOpacity),
      lineWidth: parsePositiveFloat(pairs.lineWidth),
    }));

    return settings;
  }

  private async openHeatmap(el: HTMLElement, settings: HeatmapBlockSettings, ctx: MapParameterContext, source: string, isStale: () => boolean) {

    const strategy = this.frequencyService.getStrategy(settings.strategy);
    const isHeatmapLayer = strategy.outputType === 'points';

    const effectiveColorScheme = resolveEffectiveHeatmapColorScheme(isHeatmapLayer, settings.colorScheme, settings.colorSchemeExplicit);

    const { providerName, resolved } = await resolvePreviewSettings(settings.presentation, ctx.sourcePath, 0, {},
      isHeatmapLayer ? { heatmapLayer: true, heatmapColorScheme: effectiveColorScheme } : {});

    if (isStale()) return;
    applyBlockWidth(el, resolved.config.width);
    const container = el.createDiv("places-heatmap-container");

    if (settings.legendLocation === 'top') {
      this.createLegend(container, effectiveColorScheme, settings.strategy);
    }

    const topInfo = settings.infoLocation === 'top' ? container.createDiv() : undefined;

    const input = { surfaceKind: 'other' as const, resolved, isStale,
      contextMenuActions: ctx.noteViewAction ? [ctx.noteViewAction] : [],
      source: mapBlockSource(ctx, el, source, this.app.vault.getFileByPath(ctx.sourcePath), 'places-heatmap') };
    const { mapContainer, controller, provider } = await renderMapSurface({
      host: container, providerName, ctx, renderPlan: buildLoadingMapPlan(input),
      mapContainerClass: "places-heatmap-map", height: resolved.config.height,
      onRerenderRequested: () => MapRefreshService.getInstance().refreshBlockForElement(el).then(() => undefined),
    });

    if (!controller || isStale()) return;

    const apply = async (result: FrequencyAnalysisResult) => {
      const { segments } = result;
      const mapPlaces = strategy.convertToMapPlaces(result, settings.colorScheme, settings.lineWidth, settings.lineStyle, settings.lineOpacity);

      const { minLng, minLat, maxLng, maxLat } = result.bounds;
      const { plan, errors } = buildMapSurfacePlan({
        ...input, overlays: [],
        places: isHeatmapLayer ? mapPlaces : mapPlaces.filter(place => !place.metadata?.boundsAnchor),
        initialBounds: !isHeatmapLayer && segments.length ? [[minLng, minLat], [maxLng, maxLat]] : undefined,
      });

      controller.setPlan(plan, { source: 'places-ready' });
      await controller.reconcile();
      if (isStale()) return;

      renderMapContentErrors(container, [...errors, ...configurationErrors(resolved)], 'places-heatmap-config-error', () => MapRefreshService.getInstance().refreshBlockForElement(el));
      if (topInfo) this.addSettingsInfo(topInfo, settings, segments, effectiveColorScheme);
      const buttonContainer = createFloatingButtonContainer({
        host: container,
        className: 'places-heatmap-floating-buttons',
        removeGeocodingSearch: false,
      });
      if (resolved.config.showMapExport) createMapExportButton(buttonContainer, () => ({
        app: this.app, path: ctx.sourcePath, name: `frequency-analysis-${settings.strategy}-${Date.now()}`,
        camera: provider?.getMapControlHandle?.(mapContainer)?.getViewState?.(),
        data: buildHeatmapExportGeoJson(result, mapPlaces),
      }));

      createMapRefreshButton(resolved.config.showMapRefresh, {
        buttonContainer,
        ctx,
        ariaLabel: 'Refresh heatmap',
        onRefresh: () => MapRefreshService.getInstance().refreshBlockForElement(el),
        onError: error => logger.error('Heatmap refresh failed:', error),
      });

      if (settings.legendLocation === 'bottom') {
        this.createLegend(container, effectiveColorScheme, settings.strategy);
      }

      if (settings.infoLocation === 'bottom') {
        this.addSettingsInfo(container, settings, segments, effectiveColorScheme);
      }

    };

    return { mapContainer, apply };
  }

  private createLegend(container: HTMLElement, colorScheme: string, strategy: HeatmapBlockSettings['strategy']): void {
    const legend = container.createDiv({ cls: "places-heatmap-legend" });
    const label = strategy === 'opacity-stacking' ? "Overlap: Low " : "Intensity: Low ";

    legend.createSpan({ text: label, cls: "places-heatmap-legend-label" });

    const gradientBar = legend.createDiv({ cls: "places-heatmap-legend-gradient" });

    gradientBar.setCssProps({
      '--places-legend-gradient': strategy === 'opacity-stacking'
        ? ColorSchemes.getHeatmapOpacityGradientCSS(colorScheme)
        : ColorSchemes.getHeatmapGradientCSS(colorScheme)
    });

    legend.createSpan({ text: " High", cls: "places-heatmap-legend-high" });
  }

  private addSettingsInfo(container: HTMLElement, settings: HeatmapBlockSettings, segments: FrequencySegment[], effectiveColorScheme: string): void {
    const info = container.createDiv({ cls: "places-heatmap-info" });

    const { min: minFreq, max: maxFreq } = numericRange(segments.map(s => s.frequency)) ?? { min: 0, max: 0 };

    const gridSizeConverted = settings.units === 'imperial'
      ? metersToFeet(settings.gridSize)
      : settings.gridSize;
    const unit = getElevationUnit(settings.units); // Elevation units double as short-distance units (m/ft)
    const gridSizeDisplay = `${Math.round(gridSizeConverted)}${unit.abbreviation}`;

    const infoText = [
      `Grid size: ${gridSizeDisplay}`,
      `Frequency range: ${minFreq}-${maxFreq}`,
      `Min threshold: ${settings.minFrequency}`,
      `Color scheme: ${effectiveColorScheme}`
    ].join(' • ');

    info.createSpan({ text: infoText, cls: "places-heatmap-info-text" });
  }
}
