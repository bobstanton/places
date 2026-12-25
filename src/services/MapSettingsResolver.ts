import type { ParsedCodeBlock } from 'places/core';
import { applyBlockTemplates } from './BlockTemplateResolver';
import { COMMON_KEYS, MAP_KEYS } from './CodeBlockRegistry';
import { Platform } from 'obsidian';
import { mapControlSettings, CODED_MAP_DEFAULTS, DEFAULT_GRADE_WINDOW, DEFAULT_SPEED_WINDOW, parseMetricWindow, parseMapConfigPatch, resolveMapConfiguration, type ConfigWarning, type MapBlockSettings, type MapConfigPatch, type ResolvedMapConfig, type SettingsTraceLayer } from "places-shared/settings";
import { shouldClusterCount } from "places-shared/map";
import PlacesPlugin from '../main';

export function resolveMapInput(block: ParsedCodeBlock, settings = block.settings) {
  const parsed = parseMapConfigPatch(settings);
  const blockPatch = block.terrainFromDefaultTemplate ? { ...parsed, nativeHillshade: undefined } : parsed;
  const providerName = PlacesPlugin.resolveMapProvider(blockPatch.mapProvider ?? CODED_MAP_DEFAULTS.mapProvider);

  return { blockPatch, providerName };
}

export interface ResolveMapSettingsOptions {
  readonly providerName: string;
  readonly rawBlockSettings: Readonly<Record<string, unknown>>;
  readonly placeCount: number;
  readonly blockOverrides?: MapConfigPatch;
  // When supplied, rawBlockSettings is NOT re-parsed - the render path parses the block
  // once (for both collection and rendering) and passes the result here.
  readonly blockPatch?: MapConfigPatch;
  // Warnings collector shared with the caller's parse; returned verbatim when blockPatch is supplied.
  readonly warnings?: ConfigWarning[];
}

export interface ResolvedMapSettings {
  readonly config: ResolvedMapConfig;
  readonly clusteringEnabled: boolean;
  readonly layers: readonly SettingsTraceLayer[];
  readonly traceNotes: Readonly<Record<string, string>>;
  readonly warnings: readonly ConfigWarning[];
}

export function resolveMapSettings(options: ResolveMapSettingsOptions): ResolvedMapSettings {
  const globalThreshold = Platform.isMobile
    ? PlacesPlugin.settings.clusterThresholdMobile
    : PlacesPlugin.settings.clusterThresholdDesktop;
  const globalPatch: MapConfigPatch = {
    trackSpeedWindow: parseMetricWindow(PlacesPlugin.settings.speedWindow, DEFAULT_SPEED_WINDOW),
    trackGradeWindow: parseMetricWindow(PlacesPlugin.settings.gradeWindow, DEFAULT_GRADE_WINDOW),
    poiDiscovery: PlacesPlugin.settings.poiDiscovery,
    ...mapControlSettings(PlacesPlugin.settings),
    poiFilterPatterns: PlacesPlugin.settings.poiFilterPatterns,
    markerIconRules: PlacesPlugin.settings.markerIconRules,
    waypointIconMappings: PlacesPlugin.settings.waypointIconMappings,
    vectorLabelRenames: PlacesPlugin.settings.vectorLabelRenames,
    labelTemplate: PlacesPlugin.settings.defaultLabelTemplate,
    routeLabelTemplate: PlacesPlugin.settings.defaultRouteLabelTemplate,
    waypointLabelTemplate: PlacesPlugin.settings.waypointLabelTemplate || undefined,
    trackLabelsStart: PlacesPlugin.settings.pathStartLabelTemplate || undefined,
    trackLabelsMidpoint: PlacesPlugin.settings.pathMidpointLabelTemplate || undefined,
    trackLabelsEnd: PlacesPlugin.settings.pathEndLabelTemplate || undefined,
    iconStyles: PlacesPlugin.settings.defaultIconStyles || undefined,
    labelStyles: PlacesPlugin.settings.defaultLabelStyles || undefined,
    clusterThreshold: globalThreshold,
    clusterGeoJsonOverlays: PlacesPlugin.settings.clusterGeoJsonOverlays,
    clusterStyle: PlacesPlugin.settings.clusterStyle,
  };
  const providerPatch = PlacesPlugin.getMapProviderDefaults(options.providerName);
  const configWarnings: ConfigWarning[] = options.warnings ?? [];
  const parsedBlock = options.blockPatch ?? parseMapConfigPatch(options.rawBlockSettings);
  const blockPatch = { ...parsedBlock, ...(options.blockOverrides ?? {}) };
  const resolved = resolveMapConfiguration([
    { source: 'global', values: globalPatch },
    { source: 'provider', values: providerPatch },
    { source: 'block', values: blockPatch },
  ]);

  const { basemap, terrainProvider } = resolved.config;
  const archiveTerrain = /\.pmtiles$/i.test(terrainProvider);
  if (basemap || archiveTerrain) {
    if (!PlacesPlugin.getMapProvider(options.providerName)?.getRendererCapabilities?.().localVectorTiles) {
      throw new Error(options.providerName + ' does not support local PMTiles.');
    }
    if (basemap === 'none' && blockPatch.style) throw new Error('Remove the background style when basemap is none.');
    if (basemap && blockPatch.style && !/\.json$/i.test(blockPatch.style)) throw new Error('Use a local JSON style document with a PMTiles basemap.');
    if (basemap && basemap !== 'none' && (!/\.pmtiles$/i.test(basemap) || /^\w+:/.test(basemap))) throw new Error('Use a vault .pmtiles path for basemap.');
  }
  const tiled = resolved.config.markerRenderer === 'tiled';
  const tiledThreshold = Math.max(0, Math.floor(blockPatch.clusterThreshold ?? 0));

  if (tiled) {
    const provider = PlacesPlugin.getMapProvider(options.providerName);

    if (provider && !provider.getRendererCapabilities?.().localVectorTiles) {
      throw new Error(`${options.providerName} does not support local vector tiles for tiled marker rendering.`);
    }
    if (!tiledThreshold && (blockPatch.clusterGeoJsonOverlays || blockPatch.clusteringEnabled)) {
      throw new Error('Set a positive clusterThreshold to cluster tiled markers.');
    }
  }

  return withPlaceCount({
    config: tiled ? { ...resolved.config, clusterThreshold: tiledThreshold, clusterGeoJsonOverlays: tiledThreshold > 0 && resolved.config.clusterGeoJsonOverlays } : resolved.config,
    layers: [
      { name: 'Default', values: { ...CODED_MAP_DEFAULTS } },
      { name: 'Global', values: { ...globalPatch } },
      { name: `Provider (${options.providerName})`, values: { ...providerPatch } },
      { name: 'Block', values: { ...blockPatch } },
    ],
    traceNotes: {
      ...(tiled && !tiledThreshold ? { clusterThreshold: 'Disabled for tiled markers' } : resolved.provenance.clusterThreshold === 'global'
        ? { clusterThreshold: Platform.isMobile ? 'global value for mobile' : 'global value for desktop' }
        : {}),
    },
    warnings: configWarnings,
  }, options.placeCount);
}

export function withPlaceCount(settings: Omit<ResolvedMapSettings, 'clusteringEnabled'>, count: number): ResolvedMapSettings {
  const clusterThreshold = Math.max(0, Math.floor(settings.config.clusterThreshold));
  const clusteringEnabled = shouldClusterCount(count, clusterThreshold);

  return {
    ...settings, clusteringEnabled,
    config: Object.freeze({ ...settings.config, clusterThreshold, clusteringEnabled }),
    traceNotes: { ...settings.traceNotes, clusteringEnabled: `${count} places vs threshold ${clusterThreshold}` },
  };
}

export function preparationSettings({ config }: ResolvedMapSettings, patch: MapConfigPatch): MapBlockSettings {
  return { ...config, iconStyles: patch.iconStyles, labelStyles: patch.labelStyles };
}

export async function resolvePreviewSettings(settings: Record<string, unknown>, sourcePath: string,
  placeCount: number, defaults: MapConfigPatch = {}, overrides: MapConfigPatch = {}) {
  const block = { settings };
  const warnings = await applyBlockTemplates(block, sourcePath, PlacesPlugin.templateNotes, PlacesPlugin.settings.defaultTemplate);
  const rawBlockSettings: Record<string, unknown> = {};

  for (const key of [...COMMON_KEYS, ...MAP_KEYS]) {
    if (block.settings[key] !== undefined) rawBlockSettings[key] = block.settings[key];
  }
  const { providerName, blockPatch } = resolveMapInput(block, rawBlockSettings);
  const resolved = resolveMapSettings({
    providerName, rawBlockSettings, placeCount, warnings,
    blockPatch: { poiDiscovery: false, ...defaults, ...blockPatch },
    blockOverrides: { showLabels: false, trackDefaultVisibility: 'visible', ...overrides },
  });

  return { providerName, resolved };
}

export function configurationErrors(resolved?: ResolvedMapSettings) {
  return (resolved?.warnings ?? []).map(warning => ({ path: warning.path, error: warning.message, type: 'Configuration' }));
}
