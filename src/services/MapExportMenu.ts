import { createFloatingButton } from 'places-shared/ui';
import { archiveRows } from './ArchiveFields';
import { picturePlaces } from './ArchiveThumbnails';
import { archiveGlyph, isPointStyleField, createPointProperties } from 'places-shared/maplibre';
import { trackGradientWork } from 'places-shared/track';
import { archiveLines } from './ArchiveColors';
import { Menu, Notice, type App } from 'obsidian';
import type { FeatureCollection, Feature } from 'geojson';
import { convertGeoJsonToGpx } from 'places/core';
import { collectIconZoomSizeStops, PLAIN_MARKER_IMAGE_PREFIX, resolveMarkerIcon } from 'places-shared/map';
import { getGeoJsonFeatures } from 'places-shared/overlay';
import { downloadOrCopy } from 'places-shared/obsidian/utils';
import type { MapRenderPlan } from 'places-shared/render';
import type { MapViewState } from 'places-shared/services';
import { finishWork, getErrorMessage } from 'places-shared/utils';
import { PmtilesExportModal } from '../modals/PmtilesExportModal';
import type { ArchivePoint } from '../workers/MapArchive';

interface MapExport {
  app: App;
  name: string;
  path?: string;
  camera?: MapViewState;
  data: FeatureCollection | ((format: 'GPX' | 'GeoJSON' | 'PMTiles') => Promise<FeatureCollection | undefined>);
}

const detailKeys = ['category', 'basic_category', 'top_level_category', 'address', 'attribution', 'release', 'gers_id', 'source_id'];

type ExportPlan = Pick<MapRenderPlan, 'places' | 'overlays'>;

export function archiveExportData(plan: ExportPlan & Pick<MapRenderPlan, 'config'>, signal = new AbortController().signal): Promise<FeatureCollection> {
  return trackGradientWork.run(() => exportFeatures(plan, plan.config), signal);
}

export function mapExportData(plan: ExportPlan): FeatureCollection {
  return finishWork(exportFeatures(plan));
}

function* exportFeatures(plan: ExportPlan, config?: MapRenderPlan['config']): Generator<void, FeatureCollection> {
  const features: Feature[] = [];
  const mapAlignedIcons = !!config && plan.places.some(place => place.iconRotation !== undefined);
  const zoomSizeStops = config ? collectIconZoomSizeStops(plan.places.map(place => place.iconStyle)) : [];
  let trackId = 0;
  const nextId = () => ++trackId;
  const append = (items: Feature[], name?: string, skipLines = false) => {
    for (const feature of items) {
      if (feature.properties?.route_label_point || feature.properties?._placesTrackEndpoint) continue;
      if (feature.geometry?.type === 'LineString' || feature.geometry?.type === 'MultiLineString') {
        if (skipLines) continue;
        if (config || name) {
          const label: unknown = feature.properties?.name;

          features.push({ ...feature, properties: { ...feature.properties, name: label || name,
            ...(config ? { _placesTrackId: nextId() } : {}) } });
          continue;
        }
      }
      features.push(feature);
    }
  };

  for (const place of plan.places) {
    if (place.metadata?.boundsAnchor) continue;
    if (place.overlay?.geojson) {
      if (config) {
        const lines = yield* archiveLines(place, config, nextId);

        for (const line of lines) features.push(line);
      }
      append(place.overlay.geojson.features, place.originalName ?? place.name, !!config);
    }
    if (features.length % 512 === 0) yield;
    if (place.markerEnabled === false || !Number.isFinite(place.latitude) || !Number.isFinite(place.longitude)) continue;
    const properties: ArchivePoint['fields'] = { name: place.name, icon: resolveMarkerIcon(place.icon) };

    if (config) {
      const iconImageId = archiveGlyph(place);
      const styleFields = createPointProperties({ place, iconImageId, zoomSizeStops, mapAlignedIcons });

      for (const [key, value] of Object.entries(styleFields)) {
        if (!isPointStyleField(key)) continue;

        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') properties[key] = value;
      }
      properties.name = place.originalName ?? place.name;
      properties._placesLabel = place.name;
      if (!config.showLabels) properties.labelHidden = true;
      if (iconImageId.startsWith(PLAIN_MARKER_IMAGE_PREFIX) && place.iconStyle?.scale !== undefined) properties.iconScale = place.iconStyle.scale;
    }

    for (const key of detailKeys) {
      const value = place.queryRow?.[key] ?? place.metadata?.[key];

      if ((typeof value === 'string' && value) || typeof value === 'number' || typeof value === 'boolean') properties[key] = value;
    }
    if (config && place.queryRow) archiveRows.set(properties, place.queryRow);
    if (config && place.iconImageUrl && place.iconImage) picturePlaces.set(properties, place);
    features.push({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: [place.longitude, place.latitude] } });
  }
  for (const overlay of plan.overlays) {
    if (overlay.type === 'geojson') append(getGeoJsonFeatures(overlay.geojson));
  }

  return { type: 'FeatureCollection', features };
}

const archiveKeys = ['name', '_placesLabel', ...detailKeys, 'frequency', 'normalizedScore', 'weight'];

function isTilePoint(feature: Feature): boolean {
  if (feature.geometry?.type !== 'Point') return false;
  const [longitude, latitude] = feature.geometry.coordinates;

  return Math.abs(latitude) <= 85.05112878 && Math.abs(longitude) <= 180;
}

export function archivePoints(data: FeatureCollection): ArchivePoint[] {
  const points: ArchivePoint[] = [];

  for (const feature of data.features) {
    if (feature.geometry?.type !== 'Point' || !isTilePoint(feature)) continue;
    const [longitude, latitude] = feature.geometry.coordinates;
    const fields: ArchivePoint['fields'] = { icon: resolveMarkerIcon(feature.properties?.icon) };

    for (const [key, value] of Object.entries(feature.properties ?? {})) {
      if (!archiveKeys.includes(key) && !isPointStyleField(key)) continue;

      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') fields[key] = value;
    }
    const point = { latitude, longitude, fields };
    const row = feature.properties ? archiveRows.get(feature.properties) ?? feature.properties : {};
    archiveRows.set(point, feature.id === undefined || 'id' in row ? row : { ...row, id: feature.id });
    const picture = feature.properties && picturePlaces.get(feature.properties);

    if (picture) picturePlaces.set(point, picture);
    points.push(point);
  }

  return points;
}

export function createMapExportButton(container: HTMLElement, read: () => MapExport | undefined | Promise<MapExport | undefined>): HTMLElement {
  const button = createFloatingButton(container, 'Copy or export', 'download');

  button.setAttribute('aria-haspopup', 'menu');
  const open = async (event: MouseEvent) => {
    event.stopPropagation();
    try {
      const result = read();
      const source = result instanceof Promise ? await result : result;

      if (!source) return;

      const features = typeof source.data === 'function' ? undefined : source.data.features;
      const load = async (format: 'GPX' | 'GeoJSON' | 'PMTiles') => {
        const data = typeof source.data === 'function' ? await source.data(format) : source.data;

        if (!data) return;
        if (!data.features.length) throw new Error('No map features to export.');
        return data;
      };

      if (features && !features.length) {
        new Notice('No map features to export.');

        return;
      }
      const menu = new Menu();
      const formats: ('GeoJSON' | 'GPX')[] = ['GeoJSON'];

      if (!features || features.some(({ geometry }) => ['Point', 'LineString', 'MultiLineString'].includes(geometry?.type))) formats.push('GPX');
      const run = async (format: 'GPX' | 'GeoJSON', copy: boolean) => {
        try {
          const data = await load(format);

          if (!data) return;
          const content = format === 'GPX' ? convertGeoJsonToGpx(data, source.name) : JSON.stringify(data, null, copy ? 0 : 2);

          if (copy) {
            const clipboard = button.ownerDocument.defaultView?.navigator.clipboard;

            if (!clipboard) throw new Error('No clipboard access.');
            await clipboard.writeText(content);
            new Notice(`Copied ${format}.`);
          } else {
            await downloadOrCopy({ app: source.app, content, filename: source.name + '.' + format.toLowerCase(),
              mimeType: format === 'GPX' ? 'application/gpx+xml' : 'application/geo+json' });
          }
        } catch (error) {
          new Notice(getErrorMessage(error));
        }
      };

      for (const format of formats) menu.addItem(item => item.setSection('copy').setTitle(`Copy as ${format}`).setIcon('clipboard').onClick(() => run(format, true)));
      for (const format of formats) menu.addItem(item => item.setSection('save').setTitle(`Save as ${format}`).setIcon('download').onClick(() => run(format, false)));
      if (!features || features.some(f => isTilePoint(f) || f.geometry?.type === 'LineString' || ['MultiLineString', 'Polygon', 'MultiPolygon'].includes(f.geometry?.type))) {
        menu.addItem(item => item.setSection('save').setTitle('Save as PMTiles').setIcon('download').onClick(async () => {
          try {
            const data = await load('PMTiles');

            if (!data) return;

            new PmtilesExportModal(source.app, { data, points: archivePoints(data), camera: source.camera, path: source.path, name: source.name }).open();
          } catch (error) {
            new Notice(getErrorMessage(error));
          }
        }));
      }
      menu.showAtMouseEvent(event);
    } catch (error) {
      new Notice(getErrorMessage(error));
    }
  };
  button.addEventListener('click', event => void open(event));

  return button;
}
