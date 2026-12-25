import { TileType } from 'pmtiles';
import { rasterFormats, type VaultArchive } from 'places-shared/obsidian/maplibre';
import type { RasterTileOverlay, OverlayRenderStyle } from 'places-shared/overlay';
import { archiveMarkerStyle, archiveOverlays } from 'places-shared/maplibre';
import type { VectorTileOverlay } from 'places-shared/overlay';

export { archiveOverlays };

export { archiveCredits } from 'places-shared/overlay';

function markerGroups(archive: VaultArchive): string[][] {
  const groups = archive.metadata.ok && archive.metadata.value.markerGroups;
  if (!Array.isArray(groups)) return [archive.markerLayers];

  const remaining = new Set(archive.layers.map(l => l.id));
  const valid: string[][] = [];

  for (const group of groups) {
    if (!Array.isArray(group) || !group.length || !group.every((id): id is string => typeof id === 'string' && remaining.delete(id))) {
      throw new Error('Invalid or overlapping marker groups in PMTiles metadata.');
    }
    valid.push(group);
  }
  return valid;
}

export function logicalLayers(archive: VaultArchive) {
  const parts = new Set(markerGroups(archive).flatMap(group => group.slice(1)));

  return archive.layers.filter(layer => !parts.has(layer.id));
}

export interface ArchiveOptions {
  layers?: string[];
  exactLayers?: boolean;
  layerType?: VectorTileOverlay['layerType'] | 'raster' | 'hillshade';
  style?: OverlayRenderStyle;
  zoom?: VectorTileOverlay['zoom'];
  filter?: VectorTileOverlay['filter'];
  tileSize?: number;
  encoding?: string;
  attribution?: string;
  colorField?: string;
  custom?: Partial<VectorTileOverlay>;
}

export function resolveArchiveOverlays(source: string, url: string, archive: VaultArchive, options: ArchiveOptions = {}): (VectorTileOverlay | RasterTileOverlay)[] {
  const { reader, header, metadata } = archive;
  const { layers, layerType, style, zoom, filter, custom } = options;
  const archiveReader = () => reader;
  const attribution = options.attribution ?? archive.attribution;
  if (header.numAddressedTiles === 0 && header.tileDataLength === 0) throw new Error('This PMTiles archive contains no tiles.');
  if (!metadata.ok) throw new Error(`Cannot read PMTiles metadata. ${metadata.error}`);
  const info = metadata.value;

  if (rasterFormats.has(header.tileType)) {
    if (layers?.length || filter || custom) throw new Error('Raster PMTiles cannot use source layers, vector filters or feature styling.');
    if (layerType && layerType !== 'raster' && layerType !== 'hillshade') throw new Error('Expected raster or hillshade for an image archive.');
    const hillshade = layerType === 'hillshade' ? options.encoding ?? info.encoding : undefined;

    if (layerType === 'hillshade' && hillshade !== 'terrarium' && hillshade !== 'mapbox') {
      throw new Error('Hillshade requires elevation tiles. Set encoding to terrarium or mapbox.');
    }
    if (options.encoding && !hillshade) throw new Error('Elevation encoding requires layerType: hillshade.');
    const tileSize = Number(options.tileSize ?? info.tileSize ?? info.tile_size ?? 256);
    if (tileSize !== 256 && tileSize !== 512) throw new Error('Raster tileSize must be 256 or 512.');
    const opacity = style?.opacity;
    if (opacity !== undefined && (typeof opacity !== 'number' || opacity < 0 || opacity > 1)) throw new Error('Raster opacity must be between 0 and 1.');
    if (style && Object.entries(style).some(([key, value]) => key !== 'opacity' && value !== undefined)) throw new Error('Raster styles only support opacity.');
    return [{ type: 'raster-tile', source, tiles: [], archiveUrl: url, archiveReader, attribution, tileSize,
      hillshade: hillshade === 'mapbox' || hillshade === 'terrarium' ? hillshade : undefined,
      style: { opacity }, zoom, revision: url, renderBand: 'background', boundsPolicy: 'exclude' }];
  }
  if (header.tileType !== TileType.Mvt && header.tileType !== TileType.Mlt) throw new Error('Unsupported PMTiles tile format.');
  if (layerType === 'raster' || layerType === 'hillshade' || options.encoding || options.tileSize !== undefined) throw new Error('This archive contains vector tiles.');
  const logical = logicalLayers(archive);
  if (!logical.length) throw new Error('No source layers declared. Check vector_layers in the archive metadata.');
  if (!layers?.length && logical.length > 1 && (layerType || style || custom || filter || options.colorField)) {
    throw new Error(`Choose sourceLayer or sourceLayers to style this archive. Available layers: ${logical.map(l => l.id).join(', ')}.`);
  }
  const selected = layers?.length ? [...new Set(layers)].map(name => {
    const match = archive.layers.find(l => l.id === name);

    if (!match) throw new Error(`Unknown source layer "${name}". Available layers: ${archive.layers.map(l => l.id).join(', ')}.`);
    return match;
  }) : logical;
  const groups = options.exactLayers ? [] : markerGroups(archive);
  const { markerLayouts, markerThumbnails } = info;
  const result: VectorTileOverlay[] = [];
  for (const layer of selected) {
    const id = layer.id;
    const parts = groups.find(group => group[0] === id) ?? [id];
    const plans: VectorTileOverlay[] = layerType ? [{
      type: 'vector-tile', source, sourceLayer: id, layerType,
      ...custom,
      ...(layerType === 'symbol' && !custom?.icon && !custom?.iconField && !custom?.textField
        ? { iconField: 'icon', textField: ['name', 'title', 'label'].find(k => k in layer.fields) } : {}),
      ...(custom?.iconField === 'glyphImage' || custom?.textField === '_placesLabel'
        ? { queryStyle: archiveMarkerStyle(layer.fields, markerLayouts, markerThumbnails) } : {}),
    }] : archiveOverlays(source, [layer], options.colorField, markerLayouts, markerThumbnails,
      archive.markerLabelMinZoom, info.markerDensityField === '_placesDense');
    for (const plan of plans) {
      const minZoom = Math.max(plan.zoom?.minZoom ?? 0, zoom?.minZoom ?? 0);
      const maxZoom = Math.min(plan.zoom?.maxZoom ?? 24, zoom?.maxZoom ?? 24);
      if (maxZoom < minZoom) continue;
      for (const sourceLayer of parts) {
        result.push({ ...plan, source, url, sourceLayer, archiveReader, attribution, hitLabel: id,
          ...(header.tileType === TileType.Mlt ? { encoding: 'mlt' } : {}),
          ...(style ? { style } : {}),
          ...(zoom ? { zoom: { minZoom, maxZoom } } : {}),
          ...(filter ? { filter: plan.filter ? ['all', plan.filter, filter] : filter } : {}),
          ...(custom?.popup ? { popup: custom.popup } : {}),
          ...(custom?.hoverStyle ? { hoverStyle: custom.hoverStyle } : {}),
          ...(custom?.bounds ? { bounds: custom.bounds } : {}),
        });
      }
    }
  }
  return result;
}
