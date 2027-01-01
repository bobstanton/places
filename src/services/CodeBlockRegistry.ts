import { MAP_RULE_DESCRIPTIONS } from "../settings/MapRuleDescriptions";
import { COLOR_RELIEF_PRESETS, TERRAIN_ENCODINGS, HILLSHADE_METHODS } from "places-shared/map";
import type { OverlayParameterDefinition } from 'places-shared/overlay';
import { TRACK_COLOR_BY_MODES, HEATMAP_COLOR_PRESETS, DEFAULT_DENSITY_COLOR_SCHEME } from "places-shared/track";
import { CACHE_PARAMETER_DESCRIPTION, CACHE_PARAMETER_VALUES, COMMON_SIZE_PARAMS, COMMON_SIZE_KEYS, MAP_CONTROLS, MAP_PROJECTIONS, MARKER_RENDERERS } from "places-shared/settings";
import type { ParameterKeyInfo } from "vaultquery/api";

// Nested `cache:` under a directions/isochrones group - same grammar as every block-level `cache:`.
const NESTED_CACHE_DESCRIPTION = `Route overlay cache for this group. ${CACHE_PARAMETER_DESCRIPTION}`;

import { CodeBlockDefinition, CodeBlockHighlightConfig, ListItemTemplate } from "places-shared/obsidian/services";
import { defaultExample, ParameterDefinition, NestedKeyDefinition, ROUTE_CONDITION_KINDS } from "places-shared/services";
import { isRecord, normalizePropertyName } from "places-shared/utils";

export const RASTER_OVERLAY_IGNORED_KEYS: ReadonlySet<string> = new Set(['sourceLayer', 'sourceLayers', 'layerType', 'tileJson', 'hoverStyle', 'popup', 'filter', 'textField', 'iconField', 'colorField', 'sprite', 'icon', 'symbolPlacement', 'bounds', 'corners', 'labelTemplate', 'waypointLabelTemplate', 'parameters'].map(normalizePropertyName));

export interface ProvidedCodeBlockValue {
  value: string;
  description?: string;
}

export class CodeBlockRegistry {
  private static _instance: CodeBlockRegistry;
  private definitions: CodeBlockDefinition[] = [];
  private readonly overlayParameters = new Map<string, readonly OverlayParameterDefinition[]>();
  private queryParameterKeys: readonly ParameterKeyInfo[] = [];
  private highlightConfigs: Map<string, CodeBlockHighlightConfig> = new Map();
  private knownValues: Map<string, Set<string>> = new Map();
  private providedValues: Map<string, Set<string>> = new Map();
  private providedValueDescriptions: Map<string, Map<string, string>> = new Map();
  private validKeysByBlockType: Map<string, Set<string>> = new Map();

  static get instance(): CodeBlockRegistry {
    if (!CodeBlockRegistry._instance) {
      CodeBlockRegistry._instance = new CodeBlockRegistry();
    }

    return CodeBlockRegistry._instance;
  }

  setOverlayParameters(id: string, parameters: readonly OverlayParameterDefinition[]): void {
    this.overlayParameters.set(id, parameters);
    this.validKeysByBlockType.clear();
  }

  acceptsOverlayParameter(id: string, key: string): boolean | undefined {
    const normalized = normalizePropertyName(key);

    return this.overlayParameters.get(id)?.some(parameter => normalizePropertyName(parameter.key) === normalized);
  }

  registerDefinitions(defs: CodeBlockDefinition[]): void {
    this.definitions.push(...defs);
  }

  registerHighlightConfigs(configs: CodeBlockHighlightConfig[]): void {
    for (const incoming of configs) {
      const existing = this.highlightConfigs.get(incoming.blockType);
      const inherited = incoming.extendsBlockType
        ? this.highlightConfigs.get(incoming.extendsBlockType)
        : undefined;
      const inheritedConfig = inherited
        ? { ...mergeHighlightConfig(inherited, incoming), blockType: incoming.blockType }
        : incoming;
      const declaredChoices = Object.fromEntries((this.getDefinition(incoming.blockType)?.parameters ?? [])
        .flatMap(parameter => typeof parameter.values !== 'string' && 'choices' in parameter.values
          ? [[parameter.name, parameter.values.choices.map(value => value.toLowerCase())]] : []));
      const withChoices = { ...inheritedConfig, knownValues: { ...declaredChoices, ...inheritedConfig.knownValues } };
      const config = existing ? mergeHighlightConfig(existing, withChoices) : withChoices;

      this.storeHighlightConfig(config);

      if (config.knownValues) {
        for (const [key, values] of Object.entries(config.knownValues)) {
          if (!this.knownValues.has(key)) {
            this.knownValues.set(key, new Set());
          }

          values.forEach(v => this.knownValues.get(key)!.add(v));
        }
      }
    }
  }

  setQueryParameterKeys(keys: readonly ParameterKeyInfo[]): void {
    this.queryParameterKeys = keys;

    for (const [blockType, config] of this.highlightConfigs) {
      if (!blockType.endsWith('-help')) this.storeHighlightConfig(config);
    }
  }

  getQueryParameterKey(key: string): ParameterKeyInfo | undefined {
    return this.queryParameterKeys.find(info => info.key === key);
  }

  private storeHighlightConfig(stored: CodeBlockHighlightConfig): void {
    const config = stored.validKeys.includes('queryParameters') ? this.withQueryParameterKeys(stored) : stored;
    this.highlightConfigs.set(config.blockType, config);
    this.highlightConfigs.set(`${config.blockType}-help`, config);
    this.validKeysByBlockType.delete(config.blockType);
  }

  private withQueryParameterKeys(config: CodeBlockHighlightConfig): CodeBlockHighlightConfig {
    const knownValues: Record<string, string[]> = { ...config.knownValues };

    for (const info of this.queryParameterKeys) {
      if (info.choices?.length) knownValues[info.key] = [...new Set([...(knownValues[info.key] ?? []), ...info.choices])];
    }

    const queryParameters = this.queryParameterKeys.map(info => ({ name: info.key, description: info.description, apply: info.apply }));

    return { ...config, knownValues, nestedKeys: { ...config.nestedKeys, queryParameters } };
  }

  getAllDefinitions(): CodeBlockDefinition[] {
    return this.definitions;
  }

  getDefinition(blockType: string): CodeBlockDefinition | undefined {
    const directMatch = this.definitions.find((definition) => definition.type === blockType);

    if (directMatch) {
      return directMatch;
    }

    if (blockType.endsWith("-help")) {
      const baseBlockType = blockType.slice(0, -"-help".length);

      return this.definitions.find((definition) => definition.type === baseBlockType);
    }

    return undefined;
  }

  getValidKeys(blockType: string): ReadonlySet<string> | undefined {
    const config = this.highlightConfigs.get(blockType);

    if (!config) return undefined;
    const cached = this.validKeysByBlockType.get(config.blockType);

    if (cached) return cached;
    const validKeys = new Set(config.validKeys);

    for (const definitions of Object.values(config.nestedKeys ?? {})) {
      for (const definition of definitions) {
        validKeys.add(definition.name);
      }
    }

    if (config.nestedKeys?.['overlays.parameters']) {
      for (const parameters of this.overlayParameters.values()) {
        for (const parameter of parameters) validKeys.add(parameter.key);
      }
    }
    this.validKeysByBlockType.set(config.blockType, validKeys);

    return validKeys;
  }

  // Top-level keys for root completion; falls back to the full validKeys union when a block declares no rootKeys.
  getRootKeys(blockType: string): Set<string> | undefined {
    const config = this.highlightConfigs.get(blockType);

    if (!config) return undefined;

    return new Set(config.rootKeys ?? config.validKeys);
  }

  setProvidedValues(key: string, values: Iterable<string | ProvidedCodeBlockValue>): void {
    const normalized = [...values].map(value => typeof value === 'string'
      ? { value: value.toLowerCase() }
      : { value: value.value.toLowerCase(), description: value.description });

    this.providedValues.set(key, new Set(normalized.map(value => value.value)));
    this.providedValueDescriptions.set(key, new Map(normalized.flatMap(value =>
      value.description ? [[value.value, value.description] as const] : [])));
  }

  getProvidedValueDescription(key: string, value: string): string | undefined {
    return this.providedValueDescriptions.get(key)?.get(value.toLowerCase());
  }

  getValueDetailForBlock(blockType: string, key: string, value: string): string | undefined {
    return this.highlightConfigs.get(blockType)?.valueDetails?.[key]?.[value];
  }

  private mergeProvided(key: string, declared: string[] | undefined): Set<string> | undefined {
    const provided = this.providedValues.get(key);

    if (!declared && !provided) return undefined;

    return new Set([...(declared ?? []), ...(provided ?? [])]);
  }

  getKnownValues(key: string): Set<string> | undefined {
    return this.mergeProvided(key, this.knownValues.get(key) ? [...this.knownValues.get(key)!] : undefined);
  }

  getKnownValuesForBlock(blockType: string, key: string): Set<string> | undefined {
    const config = this.highlightConfigs.get(blockType);

    return this.mergeProvided(key, config?.knownValues?.[key]);
  }

  getMultiValueKeysForBlock(blockType: string): Set<string> {
    const config = this.highlightConfigs.get(blockType);

    return new Set(config?.multiValueKeys ?? []);
  }

  getContextualKnownValuesForBlock(blockType: string, key: string, contextKey: string, contextValue: string): Set<string> | undefined {
    const config = this.highlightConfigs.get(blockType);
    const contextual = config?.contextualKnownValues?.find((entry) =>
      entry.key === key && entry.dependsOn === contextKey,
    );
    const values = contextual?.valuesByContext[contextValue];

    return values ? new Set(values) : undefined;
  }

  getNestedKeys(blockType: string, parentKey: string): NestedKeyDefinition[] | undefined {
    return this.highlightConfigs.get(blockType)?.nestedKeys?.[parentKey];
  }

  hasNestedKeys(blockType: string, parentKey: string): boolean {
    return Boolean(this.getNestedKeys(blockType, parentKey)?.length);
  }

  getIgnoredSettings(blockType: string, settings: Readonly<Record<string, unknown>>): Record<string, unknown> {
    const config = this.highlightConfigs.get(blockType);

    if (!config) return {};
    const ignored: Record<string, unknown> = {};
    const walk = (value: unknown, keys: readonly string[], path: string, schemaPath: string): void => {
      if (Array.isArray(value)) {
        value.forEach((entry, index) => walk(entry, keys, `${path}[${index}]`, schemaPath));

        return;
      }

      if (!isRecord(value)) return;
      const raster = schemaPath === 'overlays' && Object.entries(value).some(([key, entry]) => normalizePropertyName(key) === 'type' && entry === 'raster-tile');
      const known = new Map(keys.filter(key => !raster || !RASTER_OVERLAY_IGNORED_KEYS.has(normalizePropertyName(key))).map(key => [normalizePropertyName(key), key]));

      for (const [key, entry] of Object.entries(value)) {
        const entryPath = path ? `${path}.${key}` : key;
        const canonical = known.get(normalizePropertyName(key));

        if (!canonical) {
          ignored[entryPath] = entry;
          continue;
        }

        const childPath = schemaPath ? `${schemaPath}.${canonical}` : canonical;
        const declared = childPath === 'overlays.parameters' && typeof value.preset === 'string' ? this.overlayParameters.get(value.preset) : undefined;
        const nested = raster && normalizePropertyName(canonical) === 'style' ? [{ name: 'opacity' }] : declared?.map(parameter => ({ name: parameter.key })) ?? config.nestedKeys?.[childPath] ?? config.nestedKeys?.[canonical];

        if (nested) walk(entry, nested.map(definition => definition.name), entryPath, childPath);
      }
    };

    walk(settings, config.rootKeys ?? config.validKeys, '', '');

    return ignored;
  }

  // The description of a sub-key regardless of which parent declares it.
  // Nested-only keys (colorBy, outline, details, ...) have no top-level
  // ParameterDefinition, and this is the only place their prose lives.
  findNestedKeyDescription(blockType: string, key: string): string | undefined {
    const nestedKeys = this.highlightConfigs.get(blockType)?.nestedKeys;

    if (!nestedKeys) return undefined;

    for (const definitions of Object.values(nestedKeys)) {
      const match = definitions.find(definition => definition.name === key);

      if (match?.description) return match.description;
    }

    return undefined;
  }

  getListItemTemplates(blockType: string, parentKey: string): ListItemTemplate[] | undefined {
    return this.highlightConfigs.get(blockType)?.listItemTemplates?.[parentKey];
  }

  hasListItemTemplates(blockType: string, parentKey: string): boolean {
    return Boolean(this.getListItemTemplates(blockType, parentKey)?.length);
  }

  // Keys whose child lines get an extra indent step on Enter (schema-declared structural parents).
  hasChildBlockKeys(blockType: string, key: string): boolean {
    return this.hasNestedKeys(blockType, key) || this.hasListItemTemplates(blockType, key);
  }

  clear(parameterKeys: readonly ParameterKeyInfo[] = []): void {
    this.overlayParameters.clear();
    this.queryParameterKeys = parameterKeys;
    this.definitions = [];
    this.highlightConfigs.clear();
    this.knownValues.clear();
    this.providedValues.clear();
    this.providedValueDescriptions.clear();
    this.validKeysByBlockType.clear();
  }
}

function mergeHighlightConfig(existing: CodeBlockHighlightConfig, incoming: CodeBlockHighlightConfig): CodeBlockHighlightConfig {
  const mergeNested = <T extends { name?: string; label?: string }>(left: readonly T[] = [], right: readonly T[] = []): T[] => {
    const merged = new Map<string, T>();

    for (const item of [...left, ...right]) merged.set(item.name ?? item.label ?? JSON.stringify(item), item);

    return [...merged.values()];
  };
  const nestedKeys: Record<string, NestedKeyDefinition[]> = { ...(existing.nestedKeys ?? {}) };

  for (const [parent, definitions] of Object.entries(incoming.nestedKeys ?? {})) {
    nestedKeys[parent] = mergeNested(nestedKeys[parent], definitions);
  }

  const listItemTemplates: Record<string, ListItemTemplate[]> = { ...(existing.listItemTemplates ?? {}) };

  for (const [parent, templates] of Object.entries(incoming.listItemTemplates ?? {})) {
    listItemTemplates[parent] = mergeNested(listItemTemplates[parent], templates);
  }

  const knownValues: Record<string, string[]> = { ...(existing.knownValues ?? {}) };

  for (const [key, values] of Object.entries(incoming.knownValues ?? {})) {
    knownValues[key] = [...new Set([...(knownValues[key] ?? []), ...values])];
  }

  const valueDetails: Record<string, Record<string, string>> = { ...(existing.valueDetails ?? {}) };

  for (const [key, details] of Object.entries(incoming.valueDetails ?? {})) {
    valueDetails[key] = { ...(valueDetails[key] ?? {}), ...details };
  }

  return {
    ...existing,
    validKeys: [...new Set([...existing.validKeys, ...incoming.validKeys])],
    rootKeys: [...new Set([...(existing.rootKeys ?? existing.validKeys), ...(incoming.rootKeys ?? [])])],
    knownValues,
    valueDetails,
    multiValueKeys: [...new Set([...(existing.multiValueKeys ?? []), ...(incoming.multiValueKeys ?? [])])],
    contextualKnownValues: [...(existing.contextualKnownValues ?? []), ...(incoming.contextualKnownValues ?? [])],
    nestedKeys,
    listItemTemplates,
  };
}

// For use by PlacesHighlightExtension.
export const COMMON_KEYS = COMMON_SIZE_KEYS;

const PREVIEW_MAP_PARAMS: ParameterDefinition[] = [
  { name: "terrain", description: "3D terrain, hillshade, and elevation tint", blockExample: true, values: { provider: "terrain", settings: "exaggeration: 2\nhillshade:\n  intensity: 0.8" } },
  { name: "pitch", description: "Allow tilt and show 3D terrain when an elevation source is set", values: { examples: ["false", "true"], default: "false" } },
  { name: "poiFilterPatterns", description: MAP_RULE_DESCRIPTIONS.poiFilterPatterns, blockExample: true, values: "- category:church|chapel" },
  { name: "vectorLabelRenames", description: MAP_RULE_DESCRIPTIONS.vectorLabelRenames, blockExample: true, values: "- Mount McKinley => Denali" },
  { name: "poiDiscovery", description: "Enable clicking map features to discover POIs", values: { choices: ["true", "false"], default: "true" } },
  { name: "useDefaultTemplate", description: "Apply the vault template before local settings.", values: { choices: ["false", "true"], default: "true" } },
  { name: "fromTemplate", description: "Inherit settings from template notes. Later templates take precedence.", values: "[[Base Map Template]]" },
  { name: "mapProvider", description: "Source of the base map", values: { provider: "map" } },
  { name: "style", description: "Base map theme from the selected provider", values: "streets" },
  { name: "basemap", description: "Local background map", values: { examples: ["Maps/World.pmtiles", "none"] } },
  { name: "projection", description: "Map shape at low zoom", values: { choices: [...MAP_PROJECTIONS], default: "auto" } },
  { name: "initialZoom", description: "Zoom level when the map opens", values: "auto" },
  { name: "initialCenter", description: "Initial map center as lat,lng", values: "41.408, -75.662" },
  { name: "minZoom", description: "How far the map can zoom out", values: "0" }
];

const COMMON_QUERY_PARAMS: ParameterDefinition[] = [
  { name: "dataview", description: "Filter notes by their fields before mapping them", values: { examples: ["WHERE Location"] } },
  { name: "query", description: "SQL that selects the places to map", values: "SELECT * FROM places" },
  { name: "places", description: "A list of linked files and manual place properties", blockExample: true, values: "- \"[[Alfredos Pizza Cafe]]\"\n- \"[[Poor Richards]]\"" }
];

const MAP_CONTROLS_PARAMETER: ParameterDefinition = { name: "mapControls", description: "Choose which buttons appear on the map", blockExample: true, values: "currentLocation: true\nrefresh: false" };
const COMMON_MAP_PARAMS = [...PREVIEW_MAP_PARAMS, MAP_CONTROLS_PARAMETER];
export const MAP_KEYS = COMMON_MAP_PARAMS.map(parameter => parameter.name);
const PREVIEW_MAP_KEYS = PREVIEW_MAP_PARAMS.map(param => param.name);
const previewParameters = (height?: string): ParameterDefinition[] => [
  ...COMMON_SIZE_PARAMS.map(param => param.name === 'height' && height ? { ...param, values: defaultExample(height) } : param),
  ...PREVIEW_MAP_PARAMS.map(param => param.name === 'poiDiscovery'
    ? { ...param, values: { choices: ['true', 'false'], default: 'false' } } : param),
];
export const QUERY_KEYS_HIGHLIGHT = ['query', 'dataview'];

const OVERLAY_KEYS = ['overlays'];
const STRUCTURED_OVERLAY_KEYS = ['path', 'bounds', 'corners', 'tiles', 'url', 'tileJson', 'preset', 'sourceLayer', 'sourceLayers', 'type', 'layerType', 'encoding', 'heightField', 'style', 'hoverStyle', 'popup', 'attribution', 'filter', 'textField', 'iconField', 'colorField', 'symbolPlacement', 'sprite', 'icon', 'visible'];

const MAP_NAME_PARAMETER = { name: 'name', description: "Map view label", values: { examples: ['Hiking trails', '"{note.title} - {parameter.theme}"'] } };

export function isTemplateKey(key: string): boolean {
  return key !== 'useDefaultTemplate' && key !== 'fromTemplate';
}

const PLACES_ROOT_KEYS = [
  ...COMMON_KEYS, ...MAP_KEYS, ...QUERY_KEYS_HIGHLIGHT,
  'places', 'radius', 'location',
  'showLabels', 'labelTemplate', 'iconRotation', 'iconImage', 'markerRenderer', 'legend',
  'popup',
  'markerMinZoom', 'markerMaxZoom', 'labelMinZoom', 'labelMaxZoom',
  'trackMinZoom', 'trackMaxZoom', 'overlayMinZoom', 'overlayMaxZoom',
  'clusterThreshold', 'clusterGeoJsonOverlays', 'clusterStyle', 'heatmapColorScheme', 'iconImageDetail',
  ...OVERLAY_KEYS,
  'css', 'iconStyles', 'iconImageStyles', 'labelStyles', 'markerIconRules', 'waypointIconMappings', 'markerFilter',
  'routeProvider', 'directions', 'isochrones',
  'routeLabelTemplate', 'routeLabels', 'legLabelTemplate',
  'waypointLabelTemplate',
  'queryParameters', 'queryParametersPosition', 'queryParametersLayout', 'queryParametersCollapsed', 'track', 'selection',
  'tools',
  'showHelpWithEmptyMap', 'debug',
];

// Sub-keys completable on lines nested under structural parent keys. Field
// lists mirror what OverlayService actually reads per entry kind; the unified
// `overlays` key offers the union because entry kind is inferred.
const OVERLAY_ZOOM_NESTED_KEYS: NestedKeyDefinition[] = [
  { name: "minZoom", description: "Minimum map zoom where this overlay is visible" },
  { name: "maxZoom", description: "Maximum map zoom where this overlay is visible" },
];

const OVERLAY_STYLE_NESTED_KEYS: NestedKeyDefinition[] = [
  { name: "color", description: "Line, circle, or fallback fill color" },
  { name: "opacity", description: "Line, circle, text, or icon opacity" },
  { name: "width", description: "Line width in pixels" },
  { name: "dashArray", description: "Comma-separated dash and gap lengths in multiples of line width" },
  { name: "fillColor", description: "Polygon or circle fill color" },
  { name: "fillOpacity", description: "Polygon fill opacity, 0-1" },
  { name: "circleRadius", description: "Circle radius in pixels" },
  { name: "strokeColor", description: "Polygon outline or circle stroke color" },
  { name: "strokeWidth", description: "Polygon outline or circle stroke width" },
  { name: "strokeOpacity", description: "Polygon outline or circle stroke opacity" },
  { name: "textSize", description: "Symbol label size in pixels" },
  { name: "textColor", description: "Color of the letters in symbol labels" },
  { name: "textHaloColor", description: "Color of the outline around symbol labels" },
  { name: "textHaloWidth", description: "Thickness of the label outline in pixels" },
  { name: "iconSize", description: "Symbol icon scale" },
];

// The completion offered under any `style:`/`hoverStyle:` node. Union of the file/vector-tile
// overlay style fields plus the isochrone-only `colors` list: directions/isochrones/overlay
// style all complete (and never squiggle) from one shared set.
const ALL_STYLE_NESTED_KEYS: NestedKeyDefinition[] = unionNestedKeys(OVERLAY_STYLE_NESTED_KEYS, [
  { name: "colors", description: "Isochrone contour colors (list); repeat when there are more contours than colors", apply: "colors:\n  - " },
]);

const IMAGE_OVERLAY_NESTED_KEYS: NestedKeyDefinition[] = [
  { name: "path", description: "Vault image file to overlay" },
  { name: "corners", description: "Four-corner georeference, clockwise from NW: nwLat,nwLng, neLat,neLng, seLat,seLng, swLat,swLng" },
  { name: "style", description: "Image styling (opacity)", apply: "style:\n  opacity: " },
  ...OVERLAY_ZOOM_NESTED_KEYS,
];

const VECTOR_OVERLAY_NESTED_KEYS: NestedKeyDefinition[] = [
  { name: 'type', description: 'Explicit source kind' },
  { name: 'parameters', description: 'Selections declared by this preset', apply: 'parameters:\n  ' },
  { name: 'cache', description: `Cache for this overlay entry. ${CACHE_PARAMETER_DESCRIPTION}` },
  { name: 'tileSize', description: "Raster tile width in pixels", defaultValue: "256" },
  { name: 'tileZoom', description: 'Native raster zoom range', apply: 'tileZoom:\n  maxZoom: ' },
  { name: 'coverage', description: 'Raster coverage bounds: [west, south, east, north]' },
  { name: 'resampling', description: "Raster interpolation", defaultValue: "linear" },

  { name: "preset", description: "An overlay supplied by an installed extension; selections are nested under parameters" },
  { name: "tiles", description: "Vector tile URL template with {z}/{x}/{y}" },
  { name: "url", description: "TileJSON URL supplying the tile source" },
  { name: "tileJson", description: "Identify a TileJSON document when the tiles address lacks a .json extension" },
  { name: "sourceLayer", description: "Source layer name inside the tiles" },
  { name: "sourceLayers", description: "Source layer names inside the tiles", apply: "sourceLayers:\n  - " },
  { name: "layerType", description: "How to draw layer features" },
  { name: "encoding", description: "Pixel encoding of elevation tiles" },
  { name: "heightField", description: "Feature property containing the extrusion height in meters" },
  { name: "style", description: "Normal feature style", apply: "style:\n  color: " },
  { name: "hoverStyle", description: "Style overrides for the feature under the pointer", apply: "hoverStyle:\n  color: " },
  { name: "popup", description: "Popup content for selected features", apply: "popup:\n  content:\n    - renderer: knap\n      options:\n        templateFile: " },
  { name: "filter", description: "Show features that match the filter expression" },
  { name: "colorField", description: "Feature property containing a line color", apply: "colorField: stroke" },
  { name: "iconField", description: "Feature property containing a marker emoji", apply: "iconField: icon" },
  { name: "textField", description: "Feature property used for symbol labels" },
  { name: "sprite", description: "Symbol layers: external sprite sheet URL supplying icon images (base URL without .json/.png)" },
  { name: "icon", description: "Symbol layers: sprite image name rendered at each feature" },
  { name: "symbolPlacement", description: "Label placement along features" },
  { name: "attribution", description: "Attribution text for the tile source" },
  ...OVERLAY_ZOOM_NESTED_KEYS,
];

const GEODATA_OVERLAY_NESTED_KEYS: NestedKeyDefinition[] = [
  { name: "path", description: "Overlay file path" },
  { name: "labelTemplate", description: "Label template resolved against overlay features" },
  { name: "waypointLabelTemplate", description: "Text beside route waypoints" },
  { name: "style", description: "Normal feature style", apply: "style:\n  color: " },
  { name: "hoverStyle", description: "Style overrides for the feature under the pointer", apply: "hoverStyle:\n  color: " },
  { name: "popup", description: "Popup body sections for this overlay", apply: "popup:\n  content:\n    - renderer: knap\n      options:\n        templateFile: " },
  ...OVERLAY_ZOOM_NESTED_KEYS,
];

function unionNestedKeys(...lists: NestedKeyDefinition[][]): NestedKeyDefinition[] {
  const byName = new Map<string, NestedKeyDefinition>();

  for (const list of lists) {
    for (const definition of list) {
      if (!byName.has(definition.name)) {
        byName.set(definition.name, definition);
      }
    }
  }

  return [...byName.values()];
}

const PLACES_NESTED_KEYS: Record<string, NestedKeyDefinition[]> = {
  mapControls: MAP_CONTROLS.map(({ name, description }) => ({ name, description })),
  'overlays.parameters': [],
  'overlays.tileZoom': OVERLAY_ZOOM_NESTED_KEYS,
  popup: [
    { name: "content", description: "Ordered renderer and note sections", apply: "content:\n  - renderer: knap\n    options:\n      templateFile: " },
  ],
  content: [
    { name: "note", description: "Source note body" },
    { name: "renderer", description: "How to format this popup section" },
    { name: "options", description: "Settings for the selected popup renderer", apply: "options:\n  templateFile: " },
  ],
  'content.options.place.details': [
    { name: "fields", description: "Place properties to include in the popup", apply: "fields: [category, address, attribution]" },
  ],
  'content.options': [
    { name: "templateFile", description: "Vault template for the popup body" },
  ],
  style: ALL_STYLE_NESTED_KEYS,
  hoverStyle: ALL_STYLE_NESTED_KEYS,
  'directions.style': OVERLAY_STYLE_NESTED_KEYS.filter(key => ['color', 'strokeWidth', 'strokeOpacity'].includes(key.name)),
  'isochrones.style': ALL_STYLE_NESTED_KEYS.filter(key => ['colors', 'fillOpacity', 'strokeWidth', 'strokeOpacity'].includes(key.name)),
  terrain: [
    { name: "encoding", description: "Elevation encoding for a local archive" },
    { name: "tileSize", description: "Elevation tile width in pixels" },
    { name: "provider", description: "Elevation source for relief and, with pitch enabled, 3D terrain" },
    { name: "reliefProvider", description: "DEM source for hillshade and color relief on a flat map" },
    { name: "exaggeration", description: "Vertical scale by zoom level", defaultValue: "1.4" },
    { name: "hillshade", description: "Shaded-relief layer settings", apply: "hillshade:\n  intensity: 0.8" },
    { name: "colorRelief", description: "Elevation-tint layer settings", apply: "colorRelief:\n  opacity: 0.4" },
  ],
  hillshade: [
    { name: "intensity", description: "Hillshade strength from 0 to 1", defaultValue: "0.5" },
    { name: "method", description: "Shading algorithm", defaultValue: "standard" },
    { name: "direction", description: "Light direction in degrees, 0\u2013359", defaultValue: "335" },
    { name: "shadowColor", description: "Color of slopes facing away from the light", defaultValue: "#000000" },
    { name: "highlightColor", description: "Color of slopes facing the light", defaultValue: "#ffffff" },
    { name: "accentColor", description: "Accent color for steep slopes", defaultValue: "#000000" },
  ],
  colorRelief: [
    { name: "opacity", description: "Elevation tint opacity from 0 to 1", defaultValue: "0.4" },
    { name: "colors", description: "Color gradient by elevation", defaultValue: "hypsometric", apply: "colors: viridis" },
  ],
  track: [
    { name: "style", description: "Track line and outline styling", apply: 'style: "4 solid red"' },
    { name: "directionArrows", description: "Track direction arrow size", defaultValue: "1" },
    { name: "details", description: "Where to show selected track point details", defaultValue: "popup" },
    { name: "colorBy", description: "Color track lines by a metric" },
    { name: "outline", description: "Show an outline around track lines" },
    { name: "defaultVisibility", description: "Initial track visibility" },
    { name: "gradeWindow", description: "Distance used to calculate grade" },
    { name: "speedWindow", description: "Interval used to average speed and pace" },
    { name: "labels", description: "Text and placement of labels along a track", apply: "labels:\n  visibility: all" },
  ],
  selection: [
    { name: "itemParameter", description: "Parameter receiving the selected item id or path" },
    { name: "pointParameter", description: "Location parameter receiving the exact selected point" },
    { name: "channel", description: "Shared selection channel", defaultValue: "primary" },
    { name: "viewportParameter", description: "Prefix for viewport parameters shared within this note" },
  ],
  roundTrip: [
    { name: 'length', description: 'Target loop length with a distance unit' },
    { name: 'points', description: 'More turning points make a rounder loop.' },
    { name: 'seed', description: 'Change this integer to vary the loop for the same target length.' },
  ],
  routes: [
    { name: 'waypoints', description: 'Ordered waypoint notes or coordinates' },
    { name: 'query', description: 'Query returning ordered waypoints' },
  ],
  labels: [
    { name: "visibility", description: "Which track labels to show" },
    { name: "start", description: "Text at the first track point" },
    { name: "midpoint", description: "Text halfway along the track" },
    { name: "end", description: "Text at the last track point" },
  ],
  directions: [
    { name: "name", description: "Optional overlay group name" },
    { name: "mode", description: "Travel mode" },
    { name: "provider", description: "Route service for this group; overrides routeProvider" },
    { name: "visible", description: "Include this route group", defaultValue: "true" },
    { name: "cache", description: NESTED_CACHE_DESCRIPTION },
    { name: "traffic", description: "Account for traffic" },
    { name: "matrix", description: "Compare travel times and distances from the first waypoint to each destination" },
    { name: "optimize", description: "Reorder intermediate stops" },
    { name: "roundTrip", description: "Plan a loop of about this length from each route's single waypoint", apply: "roundTrip:\n  length: 10 mi" },
    { name: "colorBy", description: "What determines the route color" },
    { name: "gradeWindow", description: "Distance used to calculate grade", defaultValue: "200m" },
    { name: "style", description: "Route line styling", apply: "style:\n  color: " },
    { name: "routeLabels", description: "Which route distances and durations to label" },
    { name: "labelTemplate", description: "Resolves {this.*} against the whole route, for its total distance and duration label" },
    { name: "legLabelTemplate", description: "Resolves {this.*} against one leg, replacing the total-route label per leg" },
    { name: "routes", description: "Structured route entries", apply: "routes:\n  - waypoints:\n      - " },
  ],
  isochrones: [
    { name: "name", description: "Optional overlay group name" },
    { name: "mode", description: "Travel mode" },
    { name: "provider", description: "Route service for this group; overrides routeProvider" },
    { name: "visible", description: "Include this isochrone group", defaultValue: "true" },
    { name: "cache", description: NESTED_CACHE_DESCRIPTION },
    { name: "traffic", description: "Account for traffic" },
    { name: "ranges", description: "Time or distance contours with units" },
    { name: "centers", description: "Isochrone center points as notes, coordinates, or Name: lat, lng", apply: "centers:\n  - " },
    { name: "tolerance", description: "Outline simplification in meters" },
    { name: "polygons", description: "Fill isochrone areas" },
    { name: "minZoom", description: "Minimum map zoom where this isochrone overlay is visible" },
    { name: "maxZoom", description: "Maximum map zoom where this isochrone overlay is visible" },
    { name: "style", description: "Contour styling", apply: "style:\n  colors:\n    - " },
  ],
  overlays: unionNestedKeys(GEODATA_OVERLAY_NESTED_KEYS, IMAGE_OVERLAY_NESTED_KEYS, VECTOR_OVERLAY_NESTED_KEYS, [
    { name: "bounds", description: "West, south, east, north (longitude first)" },
    { name: "type", description: "How to interpret the layer source" },
    { name: "visible", description: "Show this overlay", defaultValue: "true" },
  ]),
};

const PREVIEW_NESTED_KEYS = { terrain: PLACES_NESTED_KEYS.terrain, hillshade: PLACES_NESTED_KEYS.hillshade, colorRelief: PLACES_NESTED_KEYS.colorRelief };

const PLACES_LIST_ITEM_TEMPLATES: Record<string, ListItemTemplate[]> = {
  places: [{ label: "location", insert: "location: 41.408, -75.662\n  name: ", description: "Add a manual place" }],
  routes: [
    { label: "waypoints", insert: "waypoints:\n    - \n    - ", description: "Route through an explicit list of waypoint notes or coordinates" },
    { label: "query", insert: "query: SELECT * FROM places WHERE path IN ({this.outgoingLinks}) ORDER BY title", description: "Route through query results" },
    { label: "waypoints from current note", insert: "waypoints:\n    - \"{this}\"\n    - ", description: "Route from this note to a destination" },
  ],
  content: [
    { label: "note", insert: "note", description: "Source note body" },
    { label: "renderer", insert: "renderer: ", description: "How to format this popup section" },
  ],
};

// Every key the highlighter accepts anywhere in a places block. The highlighter
// validates keys lexically (no YAML-path awareness), and nested sub-keys are
// accepted too; rootKeys (PLACES_ROOT_KEYS) narrows COMPLETION to the top level.
// Derived from PLACES_NESTED_KEYS: the union follows sub-key changes without a hand-kept list.
const PLACES_NESTED_KEY_NAMES = Object.values(PLACES_NESTED_KEYS).flatMap(defs => defs.map(def => def.name));
const PLACES_BLOCK_KEYS = Array.from(new Set([
  ...PLACES_ROOT_KEYS,
  ...PLACES_NESTED_KEY_NAMES,
  ...STRUCTURED_OVERLAY_KEYS,
  'waypoints',        
]));

const heatmapControls = PLACES_NESTED_KEYS.mapControls.filter(({ name }) => name === 'export' || name === 'refresh');
const controlValues = (controls: NestedKeyDefinition[]) => Object.fromEntries(controls.map(({ name }) => [name, ['false', 'true']]));

const PREVIEW_KNOWN_VALUES = {
  poiDiscovery: ['true', 'false'],
  method: [...HILLSHADE_METHODS],
  encoding: [...TERRAIN_ENCODINGS],
  tileSize: ['256', '512'],
  'colorRelief.colors': Object.keys(COLOR_RELIEF_PRESETS),
};

const PLACES_BLOCK_KNOWN_VALUES = {
  ...PREVIEW_KNOWN_VALUES,
  ...controlValues(PLACES_NESTED_KEYS.mapControls),
  clusterGeoJsonOverlays: ['true', 'false'],
  clusterStyle: ['circles', 'heatmap'],
  heatmapColorScheme: Object.keys(HEATMAP_COLOR_PRESETS),
  iconImageDetail: ['standard', 'sharp', 'maximum'],
  showLabels: ['true', 'false'],
  details: ['popup', 'panel'],
  content: ['note', 'none'],
  colorBy: [...new Set([...TRACK_COLOR_BY_MODES, ...ROUTE_CONDITION_KINDS])],
  'track.colorBy': [...TRACK_COLOR_BY_MODES],
  'directions.colorBy': [...ROUTE_CONDITION_KINDS],
  outline: ['true', 'false'],
  defaultVisibility: ['hidden', 'visible'],
  shapeMatch: ['map_snap', 'edge_walk', 'walk_or_snap'],
  wayDetails: ['true', 'false'],
  tidy: ['true', 'false'],
  timestamps: ['true', 'false'],
  visibility: ['all', 'none', 'start', 'midpoint', 'end', 'mid', 'middle'],
  markerRenderer: [...MARKER_RENDERERS],
  showHelpWithEmptyMap: ['true', 'false'],
  debug: ['true', 'false', 'context', 'settings', 'parameters'],
  legend: ['hidden', 'top', 'bottom'],
  mode: ['drive', 'walk', 'bike'],
  polygons: ['true', 'false'],
  traffic: ['true', 'false'],
  queryParametersPosition: ['below', 'above', 'floating'],
  queryParametersLayout: ['horizontal', 'vertical'],
  queryParametersCollapsed: ['true', 'false'],
  type: ['geodata', 'image', 'vector-tile', 'raster-tile'],
  layerType: ['line', 'fill', 'circle', 'symbol', 'heatmap', 'fill-extrusion', 'raster', 'hillshade'],
  tileJson: ['true', 'false'],
  symbolPlacement: ['point', 'line', 'line-center'],
  resampling: ['nearest', 'linear'],
  visible: ['true', 'false'],
};

const PLACES_BLOCK_DEFINITION: CodeBlockDefinition = {
  type: "places",
  description: "Map with markers, paths, and overlays",
  parameters: [
      MAP_NAME_PARAMETER,
      ...COMMON_SIZE_PARAMS,
      ...COMMON_MAP_PARAMS,
      ...COMMON_QUERY_PARAMS,
      { name: "showLabels", description: "Show each marker name beside its icon", values: { choices: ["true", "false"], default: "true" } },
      { name: "popup", description: "Marker popup body sections", blockExample: true, values: "content:\n  - renderer: knap\n    options:\n      templateFile: \n  - note" },
      ...['marker', 'label', 'track', 'overlay'].flatMap(target => [
        { name: `${target}MinZoom`, description: `Minimum zoom for ${target} visibility`, values: { examples: ["0", "12", "24"] } },
        { name: `${target}MaxZoom`, description: `Maximum zoom for ${target} visibility`, values: { examples: ["0", "12", "24"] } },
      ]),
      { name: "markerFilter", description: "Filter markers and labels by metadata conditions; a list keeps matches to any rule", values: "tag IN {parameter.show}" },
      { name: "iconRotation", description: "Rotation in degrees clockwise from north", values: "45" },
      { name: "iconImageStyles", description: MAP_RULE_DESCRIPTIONS.iconImageStyles, blockExample: true, values: "- => border: 2px solid white" },
      { name: "iconImage", description: "Picture to use as the marker", values: { examples: ["{this.path}"] } },
      { name: "markerRenderer", description: "How to draw map markers", values: { choices: [...MARKER_RENDERERS], default: "native" } },
      { name: "track", description: "Track rendering, details, and labels.", blockExample: true, values: "directionArrows: 1\ndetails: panel" },
      { name: "selection", description: "Parameters for selected items, track points, and the map viewport", blockExample: true, values: "itemParameter: selectedItem\npointParameter: selectedPoint\nviewportParameter: view" },
      { name: "legend", description: "Track and overlay color legends", values: { choices: ["hidden", "top", "bottom"], default: "hidden" } },
      { name: "overlays", description: "Layers to display over the map", blockExample: true, values: { examples: [] } },
      { name: "routeProvider", description: "Routing service for this map", values: { provider: "route" } },
      { name: "directions", description: "Route overlays; each route specifies waypoints or a query", blockExample: true, values: "- mode: drive\n  routes:\n    - waypoints:\n        - \"[[Poor Richards]]\"\n        - \"[[Alfredos Pizza Cafe]]\"" },
      { name: "isochrones", description: "Reachable-area overlays with time or distance ranges", blockExample: true, values: "- mode: walk\n  ranges:\n    - 15 min\n    - 5 mi\n  centers:\n    - \"[[Dunder Mifflin Scranton]]\"" },

      { name: "provider", description: "Route service for one directions/isochrones group when nested under those settings. Overrides routeProvider.", values: { provider: "route" } },
      { name: "cache", description: `Set inside a directions/isochrones group. ${CACHE_PARAMETER_DESCRIPTION}`, values: CACHE_PARAMETER_VALUES },
      { name: "mode", description: "Travel mode for directions/isochrones when nested under those settings", values: { choices: ["drive", "walk", "bike"], default: "drive" } },
      { name: "routes", description: "Route definitions within a directions group", blockExample: true, values: "- waypoints:\n    - \"[[Poor Richards]]\"\n    - \"[[Dunder Mifflin Scranton]]\"\n    - \"[[Alfredos Pizza Cafe]]\"" },
      { name: "matrix", description: "Compare travel times and distances from the first waypoint to each destination", values: { examples: ["false", "true"], default: "false" } },
      { name: "optimize", description: "Reorder intermediate stops", values: { examples: ["false", "true"], default: "false" } },
      { name: "roundTrip", description: "Plan a loop from each starting waypoint", blockExample: true, values: "length: 10 mi\npoints: 4\nseed: 1" },
      { name: "routeLabels", description: "Which route distances and durations to label", values: { choices: ["total", "legs", "both", "none"], default: "total" } },
      { name: "color", description: "Directions route line color", values: "\"#2563eb\"" },
      { name: "routeLabelTemplate", description: "Labels resolved against generated route properties", values: "{this.distance_text} · {this.duration_text}" },
      { name: "legLabelTemplate", description: "Labels resolved against properties of each route leg", values: "{this.from_name} → {this.to_name}: {this.distance_text} · {this.duration_text}" },
      { name: "waypointLabelTemplate", description: "Text beside route and GPX waypoints", values: "'{this.role_label}: {this.name}'" },
      { name: "ranges", description: "Positive isochrone contours with a time or distance unit. Time and distance values may be mixed.", blockExample: true, values: "- 15 min\n- 30 min\n- 5 mi" },
      { name: "centers", description: "Starting points for travel ranges", blockExample: true, values: "- \"[[Schrute Farms]]\"\n- \"Downtown Scranton: 41.408, -75.662\"" },
      { name: "tolerance", description: "Outline simplification in meters", values: { examples: ["50", "250"] } },
      { name: "polygons", description: "Fill isochrone areas", values: { choices: ["true", "false"], default: "true" } },
      { name: "traffic", description: "Account for traffic and bypass the overlay cache", values: { choices: ["false", "true"], default: "false" } },
      { name: "colors", description: "List of quoted colors for isochrone polygons. Colors repeat when there are more contours than colors.", blockExample: true, values: "- \"#4f46e5\"\n- \"#0891b2\"\n- \"#16a34a\"" },
      { name: "fillOpacity", description: "Isochrone polygon fill opacity. Accepts decimals from 0 to 1 or percentages.", values: "0.14" },
      { name: "strokeOpacity", description: "Directions route or isochrone contour line opacity. Accepts decimals from 0 to 1 or percentages.", values: "0.85" },
      { name: "strokeWidth", description: "Directions route or isochrone contour line width in pixels.", values: "2" },
      { name: "maxZoom", description: "Maximum zoom where an isochrone overlay group is visible.", values: "8" },
      { name: "clusterThreshold", description: "Minimum point count for clustering on this map", values: { examples: ["0", "100"] } },
      { name: "clusterGeoJsonOverlays", description: "Include GeoJSON overlay point features in marker clustering for this map.", values: { choices: ["true", "false"], default: "true" } },
      { name: "clusterStyle", description: "How to draw marker clusters", values: { choices: ["circles", "heatmap"], default: "circles" } },
      { name: "heatmapColorScheme", description: "Color gradient for heatmap clusters", values: { choices: Object.keys(HEATMAP_COLOR_PRESETS), default: DEFAULT_DENSITY_COLOR_SCHEME } },
      { name: "iconImageDetail", description: "Image pixel ratio for picture markers", values: { choices: ["standard", "sharp", "maximum"], default: "standard" } },
      { name: "css", description: "Custom CSS for this map", values: "'.places-marker-icon { opacity: 0.7; }'" },
      { name: "markerIconRules", description: MAP_RULE_DESCRIPTIONS.markerIconRules, blockExample: true, values: "- tag:^pizza$ => 🍕" },
      { name: "waypointIconMappings", description: MAP_RULE_DESCRIPTIONS.waypointIconMappings, blockExample: true, values: "- Trailhead => 🥾" },
      { name: "iconStyles", description: MAP_RULE_DESCRIPTIONS.iconStyles, blockExample: true, values: "- Rating < 20 => opacity: 0.4" },
      { name: "labelStyles", description: MAP_RULE_DESCRIPTIONS.labelStyles, blockExample: true, values: "- Type == \"restaurant\" => color: orange" },
      { name: "labelTemplate", description: "Template for marker label text", values: "{this.filename}" },
      { name: "queryParameters", description: "Controls for {parameter.name} values; changes refresh affected data", blockExample: true, values: "- name: days\n  type: int\n  control: slider\n  min: 0\n  max: 100\n  default: 7" },
      { name: "queryParametersPosition", description: "Where the query parameter controls render relative to the map.", values: { choices: ["below", "above", "floating"], default: "below" } },
      { name: "queryParametersLayout", description: "Layout of query controls", values: { choices: ["horizontal", "vertical"], default: "horizontal" } },
      { name: "queryParametersCollapsed", description: "Start with query controls collapsed", values: { choices: ["true", "false"], default: "false" } },
      { name: "tools", description: "Interactive map tools supplied by installed extensions", blockExample: true, values: "playback:\n  track: \"[[Lake Scranton Weekend Run]]\"\n  duration: 60s" },
      { name: "showHelpWithEmptyMap", description: "Show help below an empty map. Overrides the global setting", values: { choices: ["true", "false"], default: "true" } },
      { name: "debug", description: "Diagnostics to display", values: { choices: ["false", "true", "context", "settings", "parameters"], default: "false" } }
  ]
};

export const MAIN_PLUGIN_DEFINITIONS: CodeBlockDefinition[] = [
  PLACES_BLOCK_DEFINITION,
  {
    type: "places-chart",
    description: "Elevation and track analysis charts",
    parameters: [
      ...COMMON_SIZE_PARAMS,
      { name: "chartType", description: "Which measurements to plot on each axis", values: { choices: ["elevation", "elevation-grade", "elevation-time", "speed", "speed-time", "pace", "pace-time", "grade"], default: "elevation" } },
      { name: "track1", description: "First track for comparison (or single track), as a track note or track file path", values: "[[Morning Run - Monday]]" },
      { name: "track2", description: "Second track for comparison, as a track note or track file path", values: "[[Morning Run - Tuesday]]" },
      { name: "position", description: "Coordinate to highlight on a single-track chart", values: { examples: ["{parameter.selectedPoint}"] } },
      { name: "selection", description: "Typed selection channel shared with maps and other charts", blockExample: true, values: "channel: primary" },
      { name: "title", description: "Heading above the chart", values: { examples: ["\"Elevation Profile\"", "\"My Hike\""] } },
      { name: "fillArea", description: "Shade the region below the curve", values: { choices: ["true", "false"], default: "true" } },
      { name: "colorBy", description: "Color chart fill by data", values: { choices: ["none", "elevation", "grade"], default: "none" } },
      { name: "gradeWindow", description: "Span the rolling grade is measured over", values: defaultExample("100ft") },
      { name: "speedWindow", description: "Span speed and pace are averaged over", values: defaultExample("200m") },
      { name: "legend", description: "Placement of the chart color scale", values: { choices: ["hidden", "top", "bottom"], default: "hidden" } },
      { name: "showGrid", description: "Draw reference lines across the plot", values: { choices: ["true", "false"], default: "true" } },
      { name: "showPoints", description: "Mark individual samples on the curve", values: { choices: ["false", "true"], default: "false" } },
      { name: "smoothing", description: "Smooth the curve between samples", values: { choices: ["true", "false"], default: "true" } },
      { name: "stats", description: "Track measurements to summarize below the chart", values: { examples: ["elevation", "time", "speed", "pace", "distance", "points"] } },
      { name: "axisColor", description: "Color of chart axes and tick marks", values: defaultExample("#666") },
      { name: "elevationColor", description: "Line color for the altitude profile", values: defaultExample("#2196F3") },
      { name: "speedColor", description: "Line color for the speed profile", values: defaultExample("#ff7f00") },
      { name: "paceColor", description: "Line color for the pace profile", values: defaultExample("#dc3545") },
      { name: "gradeColor", description: "Line color for the slope profile", values: defaultExample("#ff7f00") },
      { name: "fontSize", description: "Chart label size in pixels", values: defaultExample("12") },
      { name: "autorefresh", description: "Re-render when the vault index changes", values: { choices: ["true", "false"], default: "true" } }
    ]
  },
  {
    type: "places-heatmap",
    description: "Frequency analysis and route heatmaps",
    parameters: [
      MAP_NAME_PARAMETER,
      ...previewParameters(),
      { ...MAP_CONTROLS_PARAMETER, values: "export: false\nrefresh: false" },
      ...COMMON_QUERY_PARAMS.filter(param => param.name !== "places"),
      { name: "strategy", description: "How to combine overlapping tracks", values: { choices: ["track-corridor", "density-cloud", "opacity-stacking"], default: "track-corridor" } },
      { name: "gridSize", description: "Grid cell size (feet/meters)", values: defaultExample("100") },
      { name: "minFrequency", description: "Minimum number of tracks required to display a segment", values: defaultExample("2") },
      { name: "maxSegments", description: "Maximum number of rendered segments", values: defaultExample("100") },
      { name: "colorScheme", description: "Heatmap color gradient", values: `${Object.keys(HEATMAP_COLOR_PRESETS).join(', ')}, or a custom gradient`, multiValue: true },
      { name: "lineWidth", description: "Line width (pixels)", values: defaultExample("3") },
      { name: "lineStyle", description: "Line pattern", values: { examples: ["solid", "dashed", "\"2,5\"", "\"2 5\""], default: "solid" } },
      { name: "lineOpacity", description: "One opacity for every segment, overriding the frequency-driven range", values: "0.5" },
      { name: "minOpacity", description: "Opacity at the lowest track overlap", values: defaultExample("0.01") },
      { name: "maxOpacity", description: "Maximum opacity at max overlap", values: defaultExample("1.0") },
      { name: "legendLocation", description: "Where the color scale appears relative to the map", values: { choices: ["hidden", "top", "bottom"], default: "hidden" } },
      { name: "infoLocation", description: "Where the analysis summary appears relative to the map", values: { choices: ["hidden", "top", "bottom"], default: "hidden" } },
      { name: "autorefresh", description: "Re-render when the vault index changes", values: { choices: ["true", "false"], default: "true" } }
    ]
  },
  {
    type: "places-similar",
    description: "Find similar tracks",
    parameters: [
      { name: "minSimilarity", description: "Minimum Fréchet similarity (0-100 or 0-1)", values: defaultExample("70") },
      { name: "minOverlap", description: "Minimum overlap (0-100 or 0-1)", values: "50" },
      { name: "tolerance", description: "Max deviation in degrees for Frechet matching (~111 km/degree)", values: defaultExample("0.01") },
      { name: "overlapTolerance", description: "Distance tolerance in meters for overlap calculation", values: defaultExample("50") },
      { name: "maxResults", description: "Maximum number of matching tracks to display", values: "5" },
      { name: "radius", description: "Search distance. A bare number uses the configured units", values: { examples: ["2", "500yd"] } },
      { name: "location", description: "Coordinates for point-based search", values: "41.408, -75.662" },
      { name: "showPersonalBest", description: "Mark the fastest run of each matched route", values: { choices: ["false", "true"], default: "false" } },
      { name: "showSpeedTime", description: "Show speed/duration columns", values: { choices: ["false", "true"], default: "false" } },
      { name: "autorefresh", description: "Re-render when the vault index changes", values: { choices: ["true", "false"], default: "true" } }
    ]
  },
  {
    type: "places-compare",
    description: "Compare two tracks side-by-side",
    parameters: [
      { name: "track1", description: "First track to compare by note or file path", values: "[[Lake Scranton Weekend Run]]" },
      { name: "track2", description: "Second track to compare by note or file path", values: "[[Fun Run Training Route]]" },
      { name: "tolerance", description: "Overlap detection distance (m/ft)", values: defaultExample("50") },
      ...previewParameters('300px'),
      { name: "showMiniMap", description: "Display both tracks on a comparison map", values: { choices: ["true", "false"], default: "true" } },
      { name: "showMetrics", description: "Show the distance, elevation, and overlap comparison tables", values: { choices: ["true", "false"], default: "true" } },
      { name: "autorefresh", description: "Re-render when the vault index changes", values: { choices: ["true", "false"], default: "true" } }
    ]
  },
  {
    type: "places-snap",
    description: "Snap a track to the closed road or trail.",
    parameters: [
      { name: "track", description: "Path to match to nearby roads", values: "[[Morning Run - Monday]]" },
      { name: "provider", description: "Track snapping service", values: { provider: "snap" } },
      { name: "mode", description: "Travel mode for matching roads and trails", values: { choices: ["drive", "walk", "bike"], default: "drive" } },
      { name: "radius", description: "Search radius around each point. A bare number uses the units setting; an explicit unit overrides it", values: { examples: ["300m", "500m", "0.2mi"], default: "300m" } },
      { name: "costing", description: "Overrides the cost model selected by mode. See places-snap-help.", values: { examples: ["truck", "bus"] } },
      { name: "costingOptions", description: "Options for the selected cost model", blockExample: true, values: "walkway_factor: 0.5" },
      { name: "timestamps", description: "Send recorded point times to the matcher. Enabled when the track has timestamps", values: { examples: ["true", "false"], default: "true" } },
      { name: "tidy", description: "Collapse near-duplicate and stationary points", values: { examples: ["true", "false"], default: "false" } },
      { name: "exclude", description: "Way classes to avoid", values: { examples: ["motorway", "toll", "ferry"] } },
      { name: "shapeMatch", description: "Track matching strategy", values: { examples: ["map_snap", "edge_walk", "walk_or_snap"], default: "map_snap" } },
      { name: "traceOptions", description: "Options for matching track points", blockExample: true, values: "search_radius: 35\ngps_accuracy: 8" },
      { name: "wayDetails", description: "Report way names and surfaces", values: { examples: ["true", "false"], default: "false" } },
      ...previewParameters('400px'),
      { name: "autorefresh", description: "Refresh when the track changes", values: { choices: ["true", "false"] } },
    ],
  },
  {
    type: "places-elevation",
    description: "Replace or add elevation data for a track.",
    parameters: [
      { name: "track", description: "Path to populate with elevation data", values: "[[Morning Run - Monday]]" },
      { name: "provider", description: "Elevation service", values: { provider: "elevation" } },
      { name: "height", description: "Vertical space reserved for the block in CSS units", values: defaultExample("320px") },
      { name: "width", description: "Horizontal space reserved for the block in CSS units", values: defaultExample("100%") },
      { name: "title", description: "Heading above the chart", values: { examples: ["\"Elevation Replacement Preview\""] } },
      { name: "showGrid", description: "Draw reference lines across the plot", values: { choices: ["true", "false"], default: "true" } },
      { name: "showPoints", description: "Mark individual samples on the curve", values: { choices: ["false", "true"], default: "false" } },
      { name: "smoothing", description: "Smooth the curve between samples", values: { choices: ["true", "false"], default: "true" } },
      { name: "fillArea", description: "Shade the area under chart lines", values: { choices: ["false", "true"], default: "false" } },
      { name: "autorefresh", description: "Re-render when the vault index changes", values: { choices: ["true", "false"], default: "true" } }
    ],
  },
  {
    type: "places-image-align",
    description: "Interactive image overlay alignment tool",
    parameters: [
      { name: "mapProvider", description: "Source of the base map", values: { provider: "map" } },
      { name: "overlays", description: "Image and reference layers for alignment", blockExample: true, values: { examples: [] } },
      { name: "height", description: "Vertical space reserved for the block in CSS units", values: defaultExample("500px") },
      { name: "width", description: "Horizontal space reserved for the block in CSS units", values: defaultExample("100%") },
      { name: "style", description: "Base map theme from the selected provider", values: "streets" },
      { name: "initialZoom", description: "Zoom level when the map opens", values: defaultExample("2") },
      { name: "initialCenter", description: "Initial map center (lat,lng)", values: "41.408, -75.662" }
    ]
  },
  ...['places-style', 'places-overlay', 'places-bases', 'places-template'].map((type): CodeBlockDefinition => ({
    type,
    description: PLACES_BLOCK_DEFINITION.description,
    parameters: type === 'places-template'
      ? PLACES_BLOCK_DEFINITION.parameters.filter(parameter => isTemplateKey(parameter.name))
      : PLACES_BLOCK_DEFINITION.parameters,
  })),
];

// Data blocks resolve {parameter.*} too: queryParameters completes and
// highlights in them exactly as in places blocks, and BlockParameterSupport
// honors the same strip keys.
const DATA_BLOCK_PARAMETER_STRIP_KEYS = ['queryParametersPosition', 'queryParametersLayout', 'queryParametersCollapsed'];
const DATA_BLOCK_PARAMETER_KNOWN_VALUES = {
  queryParametersPosition: PLACES_BLOCK_KNOWN_VALUES.queryParametersPosition,
  queryParametersLayout: PLACES_BLOCK_KNOWN_VALUES.queryParametersLayout,
  queryParametersCollapsed: PLACES_BLOCK_KNOWN_VALUES.queryParametersCollapsed,
};

export const MAIN_PLUGIN_HIGHLIGHT_CONFIGS: CodeBlockHighlightConfig[] = [
  {
    blockType: 'places',
    validKeys: PLACES_BLOCK_KEYS,
    rootKeys: [MAP_NAME_PARAMETER.name, ...PLACES_ROOT_KEYS],
    knownValues: PLACES_BLOCK_KNOWN_VALUES,
    nestedKeys: PLACES_NESTED_KEYS,
    listItemTemplates: PLACES_LIST_ITEM_TEMPLATES
  },
  {
    blockType: 'places-snap',
    nestedKeys: PREVIEW_NESTED_KEYS,
    validKeys: [...COMMON_KEYS, 'track', 'provider', 'mode', 'radius', 'costing', 'costingOptions', 'traceOptions', 'timestamps', 'tidy', 'exclude', 'shapeMatch', 'wayDetails', ...PREVIEW_MAP_KEYS, 'autorefresh', 'queryParameters', ...DATA_BLOCK_PARAMETER_STRIP_KEYS],
    knownValues: { ...DATA_BLOCK_PARAMETER_KNOWN_VALUES, ...PREVIEW_KNOWN_VALUES },
  },
  {
    blockType: 'places-elevation',
    validKeys: [...COMMON_KEYS, 'track', 'provider', 'title', 'showGrid', 'showPoints', 'smoothing', 'fillArea', 'autorefresh', 'queryParameters', ...DATA_BLOCK_PARAMETER_STRIP_KEYS],
    knownValues: DATA_BLOCK_PARAMETER_KNOWN_VALUES,
  },
  {
    blockType: 'places-chart',
    validKeys: [...COMMON_KEYS, 'chartType', 'track1', 'track2', 'position', 'selection', 'title', 'showGrid', 'showPoints', 'smoothing', 'fillArea', 'axisColor', 'elevationColor', 'speedColor', 'paceColor', 'gradeColor', 'fontSize', 'stats', 'colorBy', 'gradeWindow', 'speedWindow', 'legend', 'autorefresh', 'queryParameters', ...DATA_BLOCK_PARAMETER_STRIP_KEYS],
    rootKeys: [...COMMON_KEYS, 'chartType', 'track1', 'track2', 'position', 'selection', 'title', 'showGrid', 'showPoints', 'smoothing', 'fillArea', 'axisColor', 'elevationColor', 'speedColor', 'paceColor', 'gradeColor', 'fontSize', 'stats', 'colorBy', 'gradeWindow', 'speedWindow', 'legend', 'autorefresh', 'queryParameters', ...DATA_BLOCK_PARAMETER_STRIP_KEYS],
    nestedKeys: { selection: PLACES_NESTED_KEYS.selection },
    knownValues: DATA_BLOCK_PARAMETER_KNOWN_VALUES
  },
  {
    blockType: 'places-heatmap',
    nestedKeys: { ...PREVIEW_NESTED_KEYS, mapControls: heatmapControls },
    validKeys: [MAP_NAME_PARAMETER.name, ...COMMON_KEYS, ...MAP_KEYS, ...QUERY_KEYS_HIGHLIGHT, 'strategy', 'gridSize', 'minFrequency', 'maxSegments', 'colorScheme', 'lineWidth', 'lineStyle', 'minOpacity', 'maxOpacity', 'lineOpacity', 'legendLocation', 'infoLocation', 'autorefresh', 'queryParameters', ...DATA_BLOCK_PARAMETER_STRIP_KEYS],
    knownValues: {
      ...DATA_BLOCK_PARAMETER_KNOWN_VALUES,
      ...controlValues(heatmapControls),
      colorScheme: Object.keys(HEATMAP_COLOR_PRESETS),
      ...PREVIEW_KNOWN_VALUES,
    }
  },
  {
    blockType: 'places-similar',
    validKeys: ['minSimilarity', 'minOverlap', 'tolerance', 'overlapTolerance', 'maxResults', 'radius', 'location', 'showPersonalBest', 'showSpeedTime', 'autorefresh', 'queryParameters', ...DATA_BLOCK_PARAMETER_STRIP_KEYS],
    knownValues: DATA_BLOCK_PARAMETER_KNOWN_VALUES
  },
  {
    blockType: 'places-compare',
    nestedKeys: PREVIEW_NESTED_KEYS,
    validKeys: ['track1', 'track2', 'tolerance', ...COMMON_KEYS, ...PREVIEW_MAP_KEYS, 'showMiniMap', 'showMetrics', 'autorefresh', 'queryParameters', ...DATA_BLOCK_PARAMETER_STRIP_KEYS],
    knownValues: {
      ...DATA_BLOCK_PARAMETER_KNOWN_VALUES,
      ...PREVIEW_KNOWN_VALUES,
    }
  },
  {
    blockType: 'places-reference',
    validKeys: []   
  },
  {
    blockType: 'places-image-align',
    validKeys: ['mapProvider', 'overlays', 'path', 'type', 'bounds', 'corners', 'height', 'width', 'style', 'opacity', 'initialZoom', 'initialCenter', 'alignment', 'fit', 'points', 'pixel', 'latlng', 'enabled', 'imageSize',
      ...GEODATA_OVERLAY_NESTED_KEYS.map(key => key.name), ...OVERLAY_STYLE_NESTED_KEYS.map(key => key.name),
      ...PLACES_NESTED_KEYS.popup.map(key => key.name), ...PLACES_NESTED_KEYS.content.map(key => key.name)],
    rootKeys: ['mapProvider', 'overlays', 'height', 'width', 'style', 'initialZoom', 'initialCenter'],
    knownValues: { type: ['image', 'geodata'], fit: ['similarity', 'affine'], enabled: ['true', 'false'] },
    valueDetails: { fit: {
      similarity: 'Preserve proportions: move, rotate, and uniformly scale using at least two point pairs',
      affine: 'Allow stretching and skew using at least three non-collinear point pairs',
    } },
    nestedKeys: {
      overlays: unionNestedKeys([
        { name: "path", description: "File to align or use as a reference" },
        { name: "type", description: "How to interpret the layer source" },
        { name: "bounds", description: "West, south, east, north (longitude first)" },
        { name: "corners", description: "Four-corner georeference, clockwise from NW: nwLat,nwLng,neLat,neLng,seLat,seLng,swLat,swLng" },
        { name: "opacity", description: "Image opacity from 0 to 1", defaultValue: "1" },
        { name: "alignment", description: "Point pairs for fitting this image" },
      ], GEODATA_OVERLAY_NESTED_KEYS),
      'overlays.alignment': [
        { name: 'fit', description: "How to fit the image to the reference points" },
        { name: 'points', description: 'Matched original-image pixels and map locations' },
        { name: 'imageSize', description: 'Image dimensions [width, height]', apply: 'imageSize: [1000, 1000]' },
      ],
      'overlays.alignment.points': [
        { name: 'pixel', description: 'Image [x, y] measured from the top-left', apply: 'pixel: [0, 0]' },
        { name: 'latlng', description: 'Map location [latitude, longitude]', apply: 'latlng: [0, 0]' },
        { name: 'enabled', description: "Include this pair when fitting", defaultValue: "true" },
      ],
      'overlays.style': OVERLAY_STYLE_NESTED_KEYS,
      'overlays.hoverStyle': OVERLAY_STYLE_NESTED_KEYS,
      popup: PLACES_NESTED_KEYS.popup,
      content: PLACES_NESTED_KEYS.content,
      'content.options': PLACES_NESTED_KEYS['content.options'],
      'content.options.place.details': PLACES_NESTED_KEYS['content.options.place.details'],
    },
    listItemTemplates: {
      'overlays.alignment.points': [{ label: 'Point pair', insert: 'pixel: [0, 0]\n  latlng: [0, 0]', description: 'Match image pixels to latitude and longitude' }],
    },
  },
  { blockType: 'places-style', validKeys: PLACES_BLOCK_KEYS, rootKeys: PLACES_ROOT_KEYS, knownValues: PLACES_BLOCK_KNOWN_VALUES, nestedKeys: PLACES_NESTED_KEYS, listItemTemplates: PLACES_LIST_ITEM_TEMPLATES },
  { blockType: 'places-overlay', validKeys: PLACES_BLOCK_KEYS, rootKeys: PLACES_ROOT_KEYS, knownValues: PLACES_BLOCK_KNOWN_VALUES, nestedKeys: PLACES_NESTED_KEYS, listItemTemplates: PLACES_LIST_ITEM_TEMPLATES },
  { blockType: 'places-bases', validKeys: PLACES_BLOCK_KEYS, rootKeys: PLACES_ROOT_KEYS, knownValues: PLACES_BLOCK_KNOWN_VALUES, nestedKeys: PLACES_NESTED_KEYS, listItemTemplates: PLACES_LIST_ITEM_TEMPLATES },
  { blockType: 'places-template', validKeys: PLACES_BLOCK_KEYS.filter(isTemplateKey), rootKeys: PLACES_ROOT_KEYS.filter(isTemplateKey), knownValues: PLACES_BLOCK_KNOWN_VALUES, nestedKeys: PLACES_NESTED_KEYS, listItemTemplates: PLACES_LIST_ITEM_TEMPLATES }
];
