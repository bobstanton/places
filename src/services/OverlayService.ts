import { archiveStyleOverlays, archiveTileSize, rasterFormats, readPmtiles } from 'places-shared/obsidian/maplibre';
import { resolveArchiveOverlays } from './PmtilesMap';
import { resolveVaultLink } from './SourcePathRenames';
import { parseBoolean, placeSourcePath } from 'places-shared/settings';
import { readOverlayFields } from 'places-shared/services';
import { isManagedOverlayPreset, parseOverlayParameters, type OverlayPresetRequest, type RasterTileOverlay } from 'places-shared/overlay';
import { parseCacheSetting } from 'places-shared/settings';
import type { UnitsSystem } from 'places-shared/units';
import { logger as rootLogger } from "places-shared/utils";
import { TileJsonLayerIndex } from './TileJsonLayerIndex';
import { App, TFile, normalizePath } from "obsidian";
import { loggedRequestUrl as requestUrl, bytesToBase64 } from "places-shared/utils";
import { PlaceholderResolver } from "places-shared/obsidian/utils";
import { SimpleContextProvider } from 'placeholder-resolver/core';
import { TrackDataService } from "./TrackDataService";
import { convertOverlaySourceToGeoJson, convertCsvToGeoJson } from 'places/core';
import type * as GeoJSON from 'geojson';
import { expandVectorTileOverlayPreset, type Overlay, type OverlayResult, type GeoJSONOverlay, type ImageOverlay, type OverlayRenderStyle, type VectorTileFilter, type VectorTileLayerType, type VectorTileOverlay, type OverlayPreset, type ZoomScaledNumber } from "places-shared/overlay";
import { dispatchOverlayFormat, isTrackFileFormat, type TrackFileFormat } from 'places/core';
import { TRACK_STYLE_DEFAULTS } from "places-shared/track";
import { hasGpxWaypoints, getGeoJsonFeatures, isPmtilesPath, parseVectorTileFilter, parseVectorTileDashArray, parseZoomScaledNumber, isPmtilesUrl, pmtilesRemoteUrl, pmtilesVaultUrl, type ResolvedTileJson } from "places-shared/overlay";
import { detectOverlayFormat } from 'places/core';
import { isImageOverlayDefinition, parseImageOverlayBounds, parseImageOverlayCorners } from "places-shared/overlay";
import { DEFAULT_WAYPOINT_LABEL_TEMPLATE, parsePopupContentConfig } from "places-shared/settings";
import { waypointMappings, applyWaypointIconsToGeoJson, buildFeatureTemplateContext } from "places-shared/map";
import { StringCompressor, getFileNameWithoutExtension, getErrorMessage, readNormalizedProperty, isRecord, scalarToString, stripSurroundingQuotes } from "places-shared/utils";
import { isGeoJson } from "places-shared/geo";

const logger = rootLogger.scope('OverlayService');

function isHttpTileUrl(tile: unknown): tile is string {
  return typeof tile === 'string' && /^https?:\/\//.test(tile);
}

function isCoverageBounds(value: unknown): value is [number, number, number, number] {
  return Array.isArray(value) && value.length === 4 && value.every(item => typeof item === 'number' && Number.isFinite(item));
}

export function resolveOverlayPath(app: App, path: string, sourcePath: string): string {
  if (/^\w+:/.test(path) || (!sourcePath && !path.startsWith('[['))) return path;
  const target = path.startsWith('[[') ? placeSourcePath(path) : path;

  return resolveVaultLink(app, target, sourcePath)?.path ?? target;
}

export class OverlayService {
  private trackDataService: TrackDataService;
  private readonly rawRasterRevisions = new Map<string, string>();
  private readonly localGeoJsonCache = new Map<string, { mtime: number; size: number; geojson: GeoJSON.GeoJSON }>();
  private readonly geoJsonLoads = new Map<string, Promise<GeoJSONOverlay>>();

  constructor(private app: App, private readonly getOverlayPreset: (id: string) => OverlayPreset | undefined = () => undefined) {
    this.trackDataService = new TrackDataService(app);
  }

  async loadOverlays(overlaysSetting: unknown, waypointLabelTemplate: string | undefined, options: { sourcePath?: string; units: UnitsSystem; forceRefresh?: boolean; waypointIconMappings?: readonly string[] }): Promise<OverlayResult> {
    let definitions: ExpandedOverlayDefinition[];

    try {
      definitions = normalizeOverlayDefinitions(overlaysSetting, this.app, options.sourcePath ?? '');
    } catch (error) {
      return { overlays: [], errors: [{ path: 'overlays', error: getErrorMessage(error) }] };
    }

    const presetRequests: OverlayPresetRequest[] = [];
    const errors: Array<{ path: string; error: string }> = [];

    const batches = await Promise.all(definitions.map(async (definition, index): Promise<Overlay[]> => {
      try {
        if (!parseBoolean(definition.get('visible'), true, 'visible')) {
          return [];
        }

        const presetId = definition.get('preset');
        const preset = presetId ? this.getOverlayPreset(presetId) : undefined;

        if (preset && isManagedOverlayPreset(preset)) {
          if (['tiles', 'url', 'path'].some(key => definition.get(key) !== undefined)) throw new Error(`A preset owns its source; remove tiles, url, and path: ${definition.source}`);
          presetRequests.push({
            id: `${index}:${definition.source}`, preset: preset.id,
            selection: { parameters: parseOverlayParameters(preset.parameters, definition.getRaw('parameters')), units: options.units, cachePolicy: parseCacheSetting(definition.getRaw('cache')) },
            style: parseOverlayRenderStyle(definition, 'style'), zoom: parseZoomDefinition(definition),
            popup: parsePopupContentConfig(definition.getRaw('popup'), `${definition.source}.popup`), forceRefresh: options.forceRefresh,
          });

          return [];
        }

        const kind = inferOverlayKind(definition);

        if (kind === 'raster-tile' && !isPmtilesPath((definition.get('path') ?? definition.get('url') ?? '').split('?')[0])) {
          return [this.parseRasterTileOverlay(definition, Boolean(options.forceRefresh))];
        } else if (kind === 'vector-tile' || kind === 'raster-tile') {
          return await this.parseTileOverlays(definition, options.forceRefresh);
        } else if (kind === 'image') {
          return [await this.loadImageOverlayEntry(definition)];
        } else {
          return [await this.loadGeoDataOverlayEntry(definition, waypointLabelTemplate, options.waypointIconMappings)];
        }
      } catch (error) {
        logger.error(`Failed to load ${definition.source}`, error);
        errors.push({ path: definition.source, error: getErrorMessage(error) });
        return [];
      }
    }));

    return { overlays: batches.flat(), errors, ...(presetRequests.length ? { presetRequests } : {}) };
  }

  private parseRasterTileOverlay(definition: ExpandedOverlayDefinition, forceRefresh: boolean): RasterTileOverlay {
    const rawTiles = definition.getRaw('tiles');
    const tiles: unknown[] = typeof rawTiles === 'string' ? [rawTiles] : Array.isArray(rawTiles) ? rawTiles : [];

    if (!tiles.length || !tiles.every(isHttpTileUrl)) throw new Error(`Raster overlay requires HTTP tiles: ${definition.source}`);
    if (definition.get('path') || definition.get('url') || definition.get('preset')) throw new Error(`Raster tiles conflict with path, url, or preset: ${definition.source}`);
    const tileSize = Number(definition.get('tilesize') ?? 256);

    if (tileSize !== 256 && tileSize !== 512) throw new Error('Raster tileSize must be 256 or 512.');
    const style = parseOverlayRenderStyle(definition, 'style');

    if (style?.opacity !== undefined && (typeof style.opacity !== 'number' || style.opacity < 0 || style.opacity > 1)) throw new Error('Raster opacity must be between 0 and 1.');
    const resampling = definition.get('resampling') ?? 'linear';

    if (resampling !== 'linear' && resampling !== 'nearest') throw new Error('Raster resampling must be linear or nearest.');
    const native = definition.getRaw('tilezoom');
    const minimum = isRecord(native) ? readNormalizedProperty(native, 'minZoom') : undefined;
    const maximum = isRecord(native) ? readNormalizedProperty(native, 'maxZoom') : undefined;
    const tileZoom = isRecord(native) ? { minZoom: minimum === undefined ? undefined : Number(minimum), maxZoom: maximum === undefined ? undefined : Number(maximum) } : undefined;

    if (native !== undefined && (!tileZoom || Object.values(tileZoom).some(value => value !== undefined && (!Number.isFinite(value) || value < 0 || value > 24)) || (tileZoom.minZoom !== undefined && tileZoom.maxZoom !== undefined && tileZoom.minZoom > tileZoom.maxZoom))) throw new Error('Invalid raster tileZoom.');
    const rawCoverage = definition.getRaw('coverage');
    const coverage = rawCoverage === undefined ? undefined : isCoverageBounds(rawCoverage) ? rawCoverage : null;

    if (coverage === null || (coverage && (coverage[0] < -180 || coverage[2] > 180 || coverage[1] < -90 || coverage[3] > 90 || coverage[0] >= coverage[2] || coverage[1] >= coverage[3]))) throw new Error('Invalid raster coverage bounds.');
    const policy = parseCacheSetting(definition.getRaw('cache'));

    if (policy.maxAgeMs !== undefined || policy.expiresAt !== undefined) throw new Error('Raw raster cache lifetimes require a preset with a verified refresh mechanism.');
    const identity = JSON.stringify(tiles);

    if (!this.rawRasterRevisions.has(identity) || (forceRefresh && !policy.enabled)) this.rawRasterRevisions.set(identity, `${Date.now()}-${this.rawRasterRevisions.size}`);

    return { type: 'raster-tile', source: definition.source, tiles, tileZoom, ...(coverage ? { coverage } : {}), revision: this.rawRasterRevisions.get(identity)!, tileSize, renderBand: 'background', cacheMode: policy.enabled ? 'default' : 'bypass', attribution: definition.get('attribution') ?? '', style: { opacity: style?.opacity }, zoom: parseZoomDefinition(definition), resampling, boundsPolicy: 'exclude' };
  }

  async prepareWaypoints(overlay: GeoJSONOverlay, template = DEFAULT_WAYPOINT_LABEL_TEMPLATE, icons?: readonly string[]): Promise<void> {
    overlay.waypointLabelTemplate = template;
    overlay.geojson = await prepareWaypointLabels(applyWaypointIconsToGeoJson(overlay.geojson, waypointMappings(icons)), overlay.source, template);
  }

  private async loadGeoDataOverlayEntry(definition: ExpandedOverlayDefinition, blockWaypointLabelTemplate?: string, icons?: readonly string[]): Promise<Overlay> {
    const path = definition.get('path');

    if (!path) throw new Error(`Overlay requires path: ${definition.source}`);

    const overlay = { ...await this.loadGeoJsonOverlayFile(path) };

    const zoom = parseZoomDefinition(definition);

    if (zoom) overlay.zoom = zoom;

    const labelTemplate = definition.get('labeltemplate');
    const entryWaypointLabelTemplate = definition.get('waypointlabeltemplate');
    await this.prepareWaypoints(overlay, entryWaypointLabelTemplate ?? blockWaypointLabelTemplate, icons);

    if (labelTemplate !== undefined) {
      overlay.labelTemplate = labelTemplate;
      overlay.geojson = await this.applyGeoJsonLabelTemplate(
        overlay.geojson,
        labelTemplate,
        overlay.source,
      );
    }

    overlay.popup = parsePopupContentConfig(definition.getRaw('popup'), `${definition.source}.popup`);
    overlay.style = parseOverlayRenderStyle(definition, 'style');
    overlay.hoverStyle = parseOverlayRenderStyle(definition, 'hoverstyle');

    return overlay;
  }

  private async loadImageOverlayEntry(definition: ExpandedOverlayDefinition): Promise<Overlay> {
    const overlay = await this.loadImageOverlayDefinition(definition);
    const zoom = parseZoomDefinition(definition);

    if (zoom) overlay.zoom = zoom;

    return overlay;
  }

  private async loadGeoJsonOverlayFile(path: string): Promise<GeoJSONOverlay> {
    const file = this.resolveVaultFile(path);

    if (file) {
      const cached = this.localGeoJsonCache.get(file.path);

      if (cached?.mtime === file.stat.mtime && cached.size === file.stat.size) {
        return { type: 'geojson', geojson: cached.geojson, source: path };
      }
    }

    const workKey = file ? `file:${file.path}:${file.stat.mtime}:${file.stat.size}` : `source:${path}`;
    const active = this.geoJsonLoads.get(workKey);

    if (active) return active;
    const request = this.loadGeoJsonOverlayFileUncached(path);

    this.geoJsonLoads.set(workKey, request);

    try {
      const overlay = await request;

      if (file) {
        this.localGeoJsonCache.delete(file.path);
        this.localGeoJsonCache.set(file.path, { mtime: file.stat.mtime, size: file.stat.size, geojson: overlay.geojson });

        if (this.localGeoJsonCache.size > 200) {
          const oldest = this.localGeoJsonCache.keys().next().value;

          if (oldest !== undefined) this.localGeoJsonCache.delete(oldest);
        }
      }

      return overlay;
    } finally {
      if (this.geoJsonLoads.get(workKey) === request) this.geoJsonLoads.delete(workKey);
    }
  }

  private async loadGeoJsonOverlayFileUncached(path: string): Promise<GeoJSONOverlay> {
    const fileType = detectOverlayFormat(path, { sourceType: 'path' });

    if (fileType === 'image') {
      throw new Error(`Image files require an image overlay entry with bounds or corners: ${path}`);
    }

    const isUrl = path.startsWith('http://') || path.startsWith('https://');

    if (!isUrl && fileType === 'md') {
      const storedGeoJson = this.loadMarkdownStoredGeoJsonOverlay(path);

      if (storedGeoJson) {
        return { type: 'geojson', geojson: storedGeoJson, source: path };
      }
    }

    if (!isUrl && (isTrackFileFormat(fileType) || fileType === 'md')) {
      try {
        const trackData = await this.trackDataService.loadTrackFromPath(`"${path}"`, '');
        const geojson = this.trackDataService.trackDataToGeoJson(trackData);

        return { type: 'geojson', geojson, source: path };
      } catch (error) {
        throw new Error("Failed to load " + path + ": " + getErrorMessage(error), { cause: error });
      }
    }

    const content = await this.fetchContent(path);

    let geojson: GeoJSON.GeoJSON;

    switch (fileType) {
      case 'gpx':
      case 'fit':
        geojson = this.convertTrackFileToGeoJson(content, path, fileType);
        break;
      case 'csv':
        geojson = this.convertCsvToGeoJson(content, path);
        break;
      case 'geojson':
        geojson = this.parseAndValidateGeoJson(content, path);
        break;
      case 'md':
      case 'unknown':
        geojson = this.parseUnknownFormat(content, path);
        break;
      case 'polyline':
        throw new Error(`Unsupported overlay format for ${path}: ${fileType}`);
    }

    return { type: 'geojson', geojson, source: path };
  }

  private async parseTileOverlays(definition: ExpandedOverlayDefinition, forceRefresh = false): Promise<(VectorTileOverlay | RasterTileOverlay)[]> {
    const presetId = definition.get('preset');

    if (presetId !== undefined) {
      const layers = this.parsePresetOverlays(definition, presetId);
      const url = layers[0]?.url;

      if (url && !isPmtilesUrl(url)) {
        const resolvedTileJson = await this.loadVectorTileJson(url, definition.source, forceRefresh);

        for (const layer of layers) {
          const maxzoom = resolvedTileJson.vectorLayers?.find(item => item.id === layer.sourceLayer)?.maxzoom;

          layer.resolvedTileJson = resolvedTileJson;
          if (maxzoom !== undefined && maxzoom >= (resolvedTileJson.minzoom ?? 0) && maxzoom < (resolvedTileJson.maxzoom ?? Infinity)) {
            layer.tileZoom = { ...layer.tileZoom, maxZoom: maxzoom };
            layer.resolvedTileJson = { ...resolvedTileJson, maxzoom };
          }
        }
      }

      return layers;
    }

    const archivePath = definition.get('path');
    if (archivePath && (definition.get('url') || definition.get('tiles'))) throw new Error('Use one archive path or URL.');
    const url = archivePath && !/^https?:/.test(archivePath) && !isPmtilesUrl(archivePath)
      ? pmtilesVaultUrl(archivePath) : pmtilesRemoteUrl(archivePath ?? definition.get('url') ?? definition.get('tiles'));

    if (!url) {
      throw new Error(`Vector tile overlay requires tiles, url, or a .pmtiles path: ${definition.source}`);
    }

    if (archivePath !== undefined && !isPmtilesPath(archivePath.split('?')[0])) {
      throw new Error(`A vector tile overlay path must be a .pmtiles archive: ${archivePath}`);
    }

    if (archivePath === undefined && !isPmtilesUrl(url) && !url.startsWith('http://') && !url.startsWith('https://')) {
      throw new Error(`Vector tile overlays require an external http(s) URL or a .pmtiles path: ${url}`);
    }

    if (definition.get('url') && definition.get('tiles')) {
      throw new Error(`Vector tile overlay must use either tiles or url, not both: ${definition.source}`);
    }

    const sourceLayer = definition.get('sourcelayer');
    const rawLayers = definition.getRaw('sourcelayers');
    const sourceLayers = Array.isArray(rawLayers) ? rawLayers.map(String) : parseStringListOption(definition.get('sourcelayers'));

    if (sourceLayer && sourceLayers.length > 0) {
      throw new Error(`Vector tile overlay must use either sourceLayer or sourceLayers, not both: ${definition.source}`);
    }

    if (isPmtilesUrl(url)) {
      const type = definition.get('layertype') ?? (definition.get('type') === 'raster-tile' ? 'raster' : undefined);
      const layerType = type === 'raster' || type === 'hillshade' ? type : type ? parseVectorLayerType(type) : undefined;
      const iconField = definition.get('iconfield');
      const icon = definition.get('icon');
      const textField = definition.get('textfield');
      const sprite = definition.get('sprite');
      const symbolPlacement = parseSymbolPlacement(definition.get('symbolplacement'));
      const heightField = definition.get('heightfield');
      const colorField = definition.get('colorfield');
      const hoverStyle = parseOverlayRenderStyle(definition, 'hoverstyle');
      const popup = parsePopupContentConfig(definition.getRaw('popup'), `${definition.source}.popup`);
      const bounds = parseBoundsOption(definition.get('bounds'));
      const symbol = iconField || icon || textField || sprite || symbolPlacement;

      if (iconField && (icon || sprite)) throw new Error('Use iconField or a sprite icon.');
      if (symbol && layerType && layerType !== 'symbol') throw new Error('Symbol fields require a symbol layer.');
      if (heightField && layerType !== 'fill-extrusion') throw new Error('heightField requires a fill-extrusion layer.');
      const archive = await readPmtiles(this.app, url);
      try {
        if (archive.layers.length) TileJsonLayerIndex.instance.record(archivePath ?? definition.get('url') ?? url, { vectorLayers: archive.layers });
        const document = definition.getRaw('style');
        if (typeof document === 'string') {
          if (!/\.json$/i.test(document)) throw new Error('Specify a local JSON style document or a style mapping.');
          if (sourceLayer || sourceLayers.length || type || symbol || heightField || colorField || bounds || parseVectorFilterDefinition(definition) || parseZoomDefinition(definition)) {
            throw new Error('Define the layers, styling and filters in the style document.');
          }
          const styled = await archiveStyleOverlays(this.app, document, definition.source, url, archive);
          return styled.map(layer => ({ ...layer, hoverStyle, popup: popup ?? layer.popup }));
        }
        const size = parseNumberOption(definition.get('tilesize'));
        return resolveArchiveOverlays(definition.source, url, archive, {
          layers: sourceLayer ? [sourceLayer] : sourceLayers, exactLayers: sourceLayers.length > 0,
          layerType: layerType ?? (symbol ? 'symbol' : undefined),
          filter: parseVectorFilterDefinition(definition), zoom: parseZoomDefinition(definition),
          encoding: definition.get('encoding'), tileSize: rasterFormats.has(archive.header.tileType) ? await archiveTileSize(archive, size) : size,
          style: parseOverlayRenderStyle(definition, 'style'), attribution: definition.get('attribution'), colorField,
          custom: symbol || heightField || colorField || hoverStyle || popup || bounds
            ? { iconField, icon, textField, sprite, symbolPlacement, heightField, colorField, hoverStyle, popup, bounds } : undefined,
        });
      } finally {
        archive.release();
      }
    }
    if (!sourceLayer && sourceLayers.length === 0) {
      throw new Error(`Vector tile overlay requires sourceLayer or sourceLayers: ${definition.source}`);
    }

    const layerType = parseVectorLayerType(definition.get('layertype'));
    const filter = parseVectorFilterDefinition(definition);

    if (layerType === 'symbol' && !definition.get('textfield') && !definition.get('icon') && !definition.get('iconfield')) {
      throw new Error(`A "symbol" vector overlay requires textField, iconField or icon: ${definition.source}.`);
    }

    if (definition.get('iconfield') && (definition.get('icon') || definition.get('sprite'))) {
      throw new Error('Use iconField or a sprite icon.');
    }

    const tileJson = archivePath === undefined
      && (Boolean(definition.get('url')) || parseBoolean(definition.get('tilejson'), false, 'tilejson') || /\.json(?:$|[?#])/i.test(url));
    const tileJsonSource = tileJson ? await this.loadVectorTileJson(url, definition.source, forceRefresh) : undefined;
    const minZoom = parseNumberOption(definition.get('minzoom'));
    const maxZoom = parseNumberOption(definition.get('maxzoom'));
    const zoom = minZoom !== undefined || maxZoom !== undefined
      ? {
        ...(minZoom !== undefined ? { minZoom } : {}),
        ...(maxZoom !== undefined ? { maxZoom } : {}),
      }
      : undefined;

    const style = parseOverlayRenderStyle(definition, 'style');
    const hoverStyle = parseOverlayRenderStyle(definition, 'hoverstyle');
    const popup = parsePopupContentConfig(definition.getRaw('popup'), `${definition.source}.popup`);
    const baseOverlay = {
      type: 'vector-tile',
      source: definition.source,
      ...(tileJsonSource ? { resolvedTileJson: tileJsonSource } : {}),
      ...(tileJson || archivePath !== undefined ? { url } : { tiles: [url] }),
      layerType,
      ...(zoom ? { zoom } : {}),
      bounds: parseBoundsOption(definition.get('bounds')),
      attribution: definition.get('attribution') ?? tileJsonSource?.attribution,
      ...(filter ? { filter } : {}),
      textField: definition.get('textfield'),
      iconField: definition.get('iconfield'),
      colorField: definition.get('colorfield'),
      heightField: definition.get('heightfield'),
      symbolPlacement: parseSymbolPlacement(definition.get('symbolplacement')),
      sprite: definition.get('sprite'),
      icon: definition.get('icon'),
      ...(style ? { style } : {}),
      ...(hoverStyle ? { hoverStyle } : {}),
      ...(popup ? { popup } : {}),
    } satisfies Omit<VectorTileOverlay, 'sourceLayer'>;

    return (sourceLayer ? [sourceLayer] : sourceLayers).map(layer => ({
      ...baseOverlay,
      sourceLayer: layer,
    }));
  }

  private parsePresetOverlays(definition: ExpandedOverlayDefinition, presetId: string): VectorTileOverlay[] {
    if (definition.get('tiles') !== undefined || definition.get('url') !== undefined || definition.get('path') !== undefined) {
      throw new Error(`An overlay preset supplies its own tiles; remove tiles, url, and path: ${definition.source}`);
    }

    const preset = this.getOverlayPreset(presetId);

    if (!preset || isManagedOverlayPreset(preset)) {
      throw new Error(`No installed Places extension supplies the overlay preset "${presetId}": ${definition.source}`);
    }

    const sourceLayer = definition.get('sourcelayer');
    const sourceLayers = sourceLayer !== undefined ? [sourceLayer] : parseStringListOption(definition.get('sourcelayers'));
    const zoom = parseZoomDefinition(definition);
    const filter = parseVectorFilterDefinition(definition);
    const style = parseOverlayRenderStyle(definition, 'style');
    const hoverStyle = parseOverlayRenderStyle(definition, 'hoverstyle');
    const popup = parsePopupContentConfig(definition.getRaw('popup'), `${definition.source}.popup`);

    return expandVectorTileOverlayPreset(preset, {
      source: definition.source,
      textField: definition.get('textfield'),
      ...(sourceLayers.length > 0 ? { sourceLayers } : {}),
      ...(zoom ? { zoom } : {}),
      ...(filter ? { filter } : {}),
      ...(style ? { style } : {}),
      ...(hoverStyle ? { hoverStyle } : {}),
      ...(popup ? { popup } : {}),
    });
  }

  private async loadVectorTileJson(url: string, source: string, forceRefresh: boolean): Promise<ResolvedTileJson> {
    try {
      const tileJson = await TileJsonLayerIndex.instance.resolve(url, forceRefresh);

      TileJsonLayerIndex.instance.record(url, tileJson);

      return tileJson;
    } catch (error) {
      throw new Error(`Failed to load TileJSON for ${source}: ${getErrorMessage(error)}`, { cause: error });
    }
  }

  private async applyGeoJsonLabelTemplate(
    geojson: GeoJSON.GeoJSON,
    template: string,
    source: string,
  ): Promise<GeoJSON.FeatureCollection> {
    const features = getGeoJsonFeatures(geojson);

    // Labels resolve independently per feature; running them in parallel and
    // flattening keeps each label point adjacent to its feature, matching the
    // ordering of the old sequential loop.
    const entries = await Promise.all(features.map(async (feature, index): Promise<GeoJSON.Feature[]> => {
      if (!feature.geometry || feature.properties?.route_label_point || feature.properties?._placesGpxWaypoint === true) {
        return [feature];
      }

      const label = await resolveGeoJsonFeatureLabel(template, feature, index, source);
      const featureWithLabel = label ? { ...feature, properties: { ...feature.properties, _placesLabel: label } } : feature;
      const coordinate = getGeoJsonLabelCoordinate(feature.geometry);

      if (!coordinate || !label) {
        return [featureWithLabel];
      }

      return [featureWithLabel, {
        type: 'Feature',
        properties: {
          route_label: label,
          route_label_point: true,
          route_label_role: 'geojson',
          _geojson_label: true,
          _overlaySource: source,
        },
        geometry: {
          type: 'Point',
          coordinates: coordinate,
        },
      }];
    }));

    return {
      type: 'FeatureCollection',
      features: entries.flat(),
    };
  }

  private loadMarkdownStoredGeoJsonOverlay(path: string): GeoJSON.GeoJSON | null {
    const file = this.resolveVaultFile(path);

    if (!file) return null;

    const source: unknown = readOverlayFields(this.app.metadataCache.getFileCache(file)?.frontmatter).source.value;

    if (typeof source !== 'string') return null;

    try {
      const decompressed = StringCompressor.decodeAndDecompress(source);

      if (detectOverlayFormat(decompressed) !== 'geojson') return null;

      return this.parseAndValidateGeoJson(decompressed, path);
    } catch {
      return null;
    }
  }

  private resolveVaultFile(path: string): TFile | null {
    if (/^\w+:/.test(path)) return null;
    const file = this.app.vault.getAbstractFileByPath(normalizePath(path));

    return file instanceof TFile ? file : null;
  }

  private async loadImageOverlayDefinition(definition: ExpandedOverlayDefinition): Promise<ImageOverlay> {
    const imagePath = definition.get('path');

    if (!imagePath) {
      throw new Error(`Image overlay requires path: ${definition.source}`);
    }

    const boundsValue = definition.get('bounds');
    const cornersValue = definition.get('corners');

    if (boundsValue && cornersValue) {
      throw new Error(`Image overlay must use either bounds or corners, not both: ${definition.source}`);
    }

    if (!boundsValue && !cornersValue) {
      throw new Error(`Image overlay requires bounds or corners: ${definition.source}`);
    }

    const styleOpacity = parseNumberOption(definition.get('styleOpacity'));
    const style = styleOpacity !== undefined ? { opacity: styleOpacity } : undefined;
    const url = await this.resolveImageUrl(imagePath);

    if (boundsValue) {
      return {
        type: 'image',
        url,
        bounds: parseImageOverlayBounds(boundsValue),
        style,
        source: imagePath
      };
    }

    return {
      type: 'image',
      url,
      corners: parseImageOverlayCorners(cornersValue ?? ''),
      style,
      source: imagePath
    };
  }

  private async resolveImageUrl(path: string): Promise<string> {
    // External URL - fetch through requestUrl (no CORS) and inline as a data
    // URL, since GL image sources cannot load cross-origin images that lack
    // CORS headers.
    if (path.startsWith('http://') || path.startsWith('https://')) {
      try {
        const response = await requestUrl({ url: path });
        const contentType = response.headers?.['content-type'] || response.headers?.['Content-Type'] || 'image/*';

        return `data:${contentType};base64,${bytesToBase64(new Uint8Array(response.arrayBuffer))}`;
      } catch (error) {
        throw new Error(`Failed to fetch image ${path}: ${getErrorMessage(error)}`, { cause: error });
      }
    }

    if (path.startsWith('data:')) {
      return path;
    }

    const file = this.resolveVaultFile(path);

    if (!file) {
      throw new Error(`Image file not found: ${path}`);
    }

    return this.app.vault.getResourcePath(file);
  }

  private async fetchContent(path: string): Promise<string> {
    const isFit = detectOverlayFormat(path, { sourceType: 'path' }) === 'fit';

    if (path.startsWith('http://') || path.startsWith('https://')) {
      try {
        const response = await requestUrl({ url: path });

        return isFit ? bytesToBase64(new Uint8Array(response.arrayBuffer)) : response.text;
      } catch (error) {
        throw new Error("Failed to fetch from URL " + path + ": " + getErrorMessage(error), { cause: error });
      }
    }

    const file = this.resolveVaultFile(path);

    if (!file) {
      throw new Error(`File not found: ${path}`);
    }

    return await this.app.vault.cachedRead(file);
  }

  private parseAndValidateGeoJson(content: string, path: string): GeoJSON.GeoJSON {
    let geojson: unknown;

    try {
      geojson = JSON.parse(content);
    } catch (error) {
      throw new Error("Invalid JSON in " + path + ": " + getErrorMessage(error), { cause: error });
    }

    const type = isRecord(geojson) ? geojson.type : undefined;

    if (!type) {
      throw new Error(`Invalid GeoJSON: missing type property in ${path}`);
    }

    if (!isGeoJson(geojson)) {
      throw new Error(`Invalid GeoJSON type: ${scalarToString(type)} in ${path}`);
    }

    return geojson;
  }

  private convertTrackFileToGeoJson(content: string, path: string, format: TrackFileFormat): GeoJSON.GeoJSON {
    try {
      return convertOverlaySourceToGeoJson(content, format, { deferTrackData: true }).geojson;
    } catch (error) {
      throw new Error(`Failed to parse ${format.toUpperCase()} file ${path}: ${getErrorMessage(error)}`, { cause: error });
    }
  }

  // Expects columns: Latitude/lat, Longitude/lng/lon, optional: name, description, icon
  private convertCsvToGeoJson(content: string, path: string): GeoJSON.GeoJSON {
    try {
      return convertCsvToGeoJson(content, { deferTrackData: true }, {
        name: getFileNameWithoutExtension(path, path, /\.csv$/i),
        stroke: TRACK_STYLE_DEFAULTS.color,
        'stroke-width': 3,
        'stroke-opacity': 0.8,
      }).geojson;
    } catch (error) {
      if (error instanceof Error && error.message.includes(path)) {
        throw error;
      }

      throw new Error("Failed to parse CSV file " + path + ": " + getErrorMessage(error), { cause: error });
    }
  }

  private parseUnknownFormat(content: string, path: string): GeoJSON.GeoJSON {
    const format = dispatchOverlayFormat({ path, content });

    switch (format) {
      case 'geojson': return this.parseAndValidateGeoJson(content, path);
      case 'gpx': return this.convertTrackFileToGeoJson(content, path, 'gpx');
      case 'fit': return this.convertTrackFileToGeoJson(content, path, 'fit');
      case 'csv': return this.convertCsvToGeoJson(content, path);
      case 'image':
      case 'md':
      case 'polyline':
      case 'unknown':
        throw new Error(`Unable to determine file format for ${path}. Supported formats: .geojson, .json, .gpx, .fit, .csv, .md`);
    }
  }
}

export async function prepareWaypointLabels(
  geojson: GeoJSON.GeoJSON, source: string, template = DEFAULT_WAYPOINT_LABEL_TEMPLATE,
): Promise<GeoJSON.FeatureCollection> {
  if (!hasGpxWaypoints(geojson)) {
    return geojson.type === 'FeatureCollection' ? geojson : { type: 'FeatureCollection', features: getGeoJsonFeatures(geojson) };
  }

  const labeled = await Promise.all(getGeoJsonFeatures(geojson).map(async (feature, index) => {
    if (feature.properties?._placesGpxWaypoint !== true) return feature;
    const label = await resolveGeoJsonFeatureLabel(template, feature, index, source);

    return { ...feature, properties: { ...feature.properties, _placesLabel: label } };
  }));

  return { type: 'FeatureCollection', features: labeled };
}

async function resolveGeoJsonFeatureLabel(template: string, feature: GeoJSON.Feature, index: number, source: string): Promise<string> {
  const trimmed = template.trim();

  if (!trimmed) return '';

  const resolver = new PlaceholderResolver(new SimpleContextProvider(buildFeatureTemplateContext(feature, index, source)), {
    escapeValue: (value) => value,
    prefix: 'this',
  });
  const result = await resolver.resolveWithDetails(trimmed);

  if (result.diagnostics.length > 0 || result.hasUnresolved) {
    const details = result.diagnostics
      .map(diagnostic => `${diagnostic.placeholder}: ${diagnostic.message ?? diagnostic.kind}`)
      .join('; ');

    throw new Error(`Label template failed for feature ${index + 1}: ${details || 'unresolved placeholder'}`);
  }

  return result.result.trim();
}

function getGeoJsonLabelCoordinate(geometry: GeoJSON.Geometry): GeoJSON.Position | null {
  switch (geometry.type) {
    case 'Point':
      return validPosition(geometry.coordinates);
    case 'MultiPoint':
      return averagePositions(geometry.coordinates);
    case 'LineString':
      return middlePosition(geometry.coordinates);
    case 'MultiLineString':
      return middlePosition(longestLine(geometry.coordinates));
    case 'Polygon':
      return averagePositions(geometry.coordinates[0] ?? []);
    case 'MultiPolygon':
      return averagePositions((geometry.coordinates[0] ?? [])[0] ?? []);
    case 'GeometryCollection':
      for (const child of geometry.geometries) {
        const coordinate = getGeoJsonLabelCoordinate(child);

        if (coordinate) return coordinate;
      }

      return null;
    default:
      return null;
  }
}

function middlePosition(coordinates: GeoJSON.Position[]): GeoJSON.Position | null {
  if (!coordinates.length) return null;

  return validPosition(coordinates[Math.floor((coordinates.length - 1) / 2)] ?? null);
}

function longestLine(lines: GeoJSON.Position[][]): GeoJSON.Position[] {
  return lines.reduce<GeoJSON.Position[]>((longest, line) =>
    line.length > longest.length ? line : longest, []);
}

function averagePositions(coordinates: GeoJSON.Position[]): GeoJSON.Position | null {
  const valid = coordinates.filter((coordinate): coordinate is GeoJSON.Position => validPosition(coordinate) !== null);

  if (!valid.length) return null;

  const sum = valid.reduce((acc, coordinate) => {
    acc[0] += coordinate[0];
    acc[1] += coordinate[1];

    return acc;
  }, [0, 0]);

  return [sum[0] / valid.length, sum[1] / valid.length];
}

function validPosition(coordinate: GeoJSON.Position | null | undefined): GeoJSON.Position | null {
  if (!coordinate || coordinate.length < 2) return null;
  const lng = Number(coordinate[0]);
  const lat = Number(coordinate[1]);

  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;

  return coordinate;
}

export interface ExpandedOverlayDefinition {
  source: string;
  get(key: string): string | undefined;
  // The un-stringified parsed value for a key, preserving YAML arrays and
  // objects (e.g. a raw MapLibre `filter` expression). `get` flattens everything
  // to a string; `getRaw` is how structured settings survive to the parser.
  getRaw(key: string): unknown;
}

export function inferOverlayKind(definition: ExpandedOverlayDefinition): 'geodata' | 'image' | 'vector-tile' | 'raster-tile' {
  const explicit = definition.get('type');

  if (explicit === 'raster-tile') return 'raster-tile';
  if (explicit === 'image') return 'image';
  if (explicit === 'vector-tile' || explicit === 'vector') return 'vector-tile';
  if (explicit === 'geojson' || explicit === 'geodata') return 'geodata';

  if (explicit === 'line' || explicit === 'fill' || explicit === 'circle') {
    throw new Error(`"${explicit}" is a vector layer type, not an overlay kind: ${definition.source}. Use "layerType: ${explicit}" (the overlay is recognized as a vector tile from its tiles/sourceLayer), or set "type: vector-tile".`);
  }

  if (explicit !== undefined) {
    throw new Error(`Unknown overlay type "${explicit}": ${definition.source}. Expected geodata, image, or vector-tile.`);
  }

  const overlayPath = definition.get('path');

  if (definition.get('preset') !== undefined) return 'vector-tile';

  if (definition.get('tiles') || definition.get('sourcelayer') || definition.get('sourcelayers') || (definition.get('url') && !overlayPath)) {
    return 'vector-tile';
  }

  if (overlayPath && isPmtilesPath(overlayPath.split('?')[0])) {
    return 'vector-tile';
  }

  return isImageOverlayDefinition({ path: overlayPath, bounds: definition.get('bounds'), corners: definition.get('corners') })
    ? 'image' : 'geodata';
}

function normalizeOverlayDefinitions(setting: unknown, app: App, sourcePath: string): ExpandedOverlayDefinition[] {
  if (!Array.isArray(setting) && !isRecord(setting)) throw new Error('overlays must be a YAML object or list, not a string.');
  const items = Array.isArray(setting) ? setting : [setting];

  if (items.length === 0) {
    throw new Error(`overlays must contain at least one overlay definition.`);
  }

  return items.map((item, index) => {
    const values = new Map<string, string>();
    const rawValues = new Map<string, unknown>();

    if (isRecord(item)) {
      for (const [key, value] of Object.entries(item)) {
        const normalizedKey = normalizeVectorOptionKey(key);

        if ((normalizedKey === 'style' || normalizedKey === 'hoverstyle') && isRecord(value)) {
          for (const [styleKey, styleValue] of Object.entries(value)) {
            values.set(`${normalizedKey}${normalizeVectorOptionKey(styleKey)}`, stringifyOverlayValue(styleValue));
          }
        } else {
          values.set(normalizedKey, stringifyOverlayValue(value));
        }

        rawValues.set(normalizedKey, value);
      }
    } else if (typeof item === 'string') {
      values.set('path', stripSurroundingQuotes(item));
      rawValues.set('path', stripSurroundingQuotes(item));
    } else {
      throw new Error(`Invalid overlays item ${index + 1}`);
    }

    const path = values.get('path');

    if (path) values.set('path', resolveOverlayPath(app, path, sourcePath));

    return {
      source: values.get('name') ?? values.get('path') ?? values.get('preset') ?? values.get('tiles') ?? values.get('url') ?? `overlays item ${index + 1}`,
      get: (key: string) => values.get(normalizeVectorOptionKey(key)),
      getRaw: (key: string) => rawValues.get(normalizeVectorOptionKey(key)),
    };
  });
}

function normalizeVectorOptionKey(key: string): string {
  return key.trim().replace(/[-_\s]/g, '').toLowerCase();
}

function stringifyOverlayValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map(item => stringifyOverlayValue(item)).filter(Boolean).join(',');
  }

  if (value === null || value === undefined) return '';

  return stripSurroundingQuotes(scalarToString(value));
}

function parseStringListOption(value: string | undefined): string[] {
  if (!value) return [];

  return value
    .split(',')
    .map(item => stripSurroundingQuotes(item).trim())
    .filter(Boolean);
}

function parseVectorLayerType(value: string | undefined): VectorTileLayerType {
  if (value === 'fill-extrusion' || value === 'heatmap' || value === 'fill' || value === 'circle' || value === 'line' || value === 'symbol') return value;
  if (!value) return 'line';

  throw new Error(`Unsupported vector tile layer type: ${value}. Expected line, fill, fill-extrusion, heatmap, circle or symbol.`);
}

function parseSymbolPlacement(value: string | undefined): 'point' | 'line' | 'line-center' | undefined {
  if (value === undefined) return undefined;
  if (value === 'point' || value === 'line' || value === 'line-center') return value;

  throw new Error(`Unsupported symbolPlacement: ${value}. Expected point, line, or line-center.`);
}

function parseNumberOption(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const parsed = Number(value);

  if (!Number.isFinite(parsed)) {
    throw new Error(`Expected number option, received: ${value}`);
  }

  return parsed;
}

function parseZoomScaledOption(value: string | undefined, label: string): ZoomScaledNumber | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const parsed = parseZoomScaledNumber(value);

  if (parsed === undefined) {
    throw new Error(`Expected ${label} as a number or @z zoom stops (e.g. 1 @z10, 2.5 @z14), received: ${value}`);
  }

  return parsed;
}

export function parseOverlayRenderStyle(definition: ExpandedOverlayDefinition, prefix: 'style' | 'hoverstyle'): OverlayRenderStyle | undefined {
  const get = (key: string): string | undefined => definition.get(`${prefix}${key}`);
  const style: OverlayRenderStyle = {
    color: get('color'),
    opacity: parseZoomScaledOption(get('opacity'), `${prefix}.opacity`),
    width: parseZoomScaledOption(get('width'), `${prefix}.width`),
    dashArray: parseVectorTileDashArray(get('dasharray')),
    fillColor: get('fillcolor'),
    fillOpacity: parseNumberOption(get('fillopacity')),
    circleRadius: parseNumberOption(get('circleradius')),
    strokeColor: get('strokecolor'),
    strokeWidth: parseNumberOption(get('strokewidth')),
    strokeOpacity: parseNumberOption(get('strokeopacity')),
    textSize: parseZoomScaledOption(get('textsize'), `${prefix}.textSize`),
    textColor: get('textcolor'),
    textHaloColor: get('texthalocolor'),
    textHaloWidth: parseNumberOption(get('texthalowidth')),
    iconSize: parseNumberOption(get('iconsize')),
  };
  const entries = Object.entries(style).filter(([, value]) => value !== undefined);

  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function parseVectorFilterDefinition(definition: ExpandedOverlayDefinition): VectorTileFilter | undefined {
  const rawFilter = definition.getRaw('filter');

  if (Array.isArray(rawFilter)) return rawFilter as VectorTileFilter;
  if (typeof rawFilter !== 'string' || rawFilter.trim() === '') return undefined;
  const filter = parseVectorTileFilter(rawFilter);

  if (!filter) {
    throw new Error(`Invalid vector overlay filter "${rawFilter}": ${definition.source}. Use a MapLibre filter expression like ["==", ["get", "class"], "motorway"], or the shorthand "index == 1" / "ele >= 1000 AND ele <= 3000".`);
  }

  return filter;
}

function parseZoomDefinition(definition: ExpandedOverlayDefinition): { minZoom?: number; maxZoom?: number } | undefined {
  const minZoom = parseNumberOption(definition.get('minzoom'));
  const maxZoom = parseNumberOption(definition.get('maxzoom'));

  return minZoom !== undefined || maxZoom !== undefined
    ? {
      ...(minZoom !== undefined ? { minZoom } : {}),
      ...(maxZoom !== undefined ? { maxZoom } : {}),
    }
    : undefined;
}

function parseNumberList(value: string, expectedLength: number, label: string): number[] {
  const parts = value.split(',').map(part => Number(part.trim()));

  if (parts.length !== expectedLength || parts.some(part => !Number.isFinite(part))) {
    throw new Error(`${label} must contain ${expectedLength} comma-separated numbers: ${value}`);
  }

  return parts;
}

function parseBoundsOption(value: string | undefined): [number, number, number, number] | undefined {
  if (!value) return undefined;
  const parts = parseNumberList(value, 4, 'Vector tile bounds');

  return [parts[0], parts[1], parts[2], parts[3]];
}
