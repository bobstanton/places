import type { Feature, FeatureCollection } from 'geojson';
import type { ArchivePoint } from '../workers/MapArchive';
import { isPointStyleField } from 'places-shared/maplibre';
import { picturePlaces } from './ArchiveThumbnails';

export const archiveRows = new WeakMap<object, Record<string, unknown>>();

function scalar(value: unknown): value is string | boolean | number {
  return typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
}

function eligible(key: string) {
  return key && !key.startsWith('_') && !['constructor', 'prototype', 'name', 'icon', 'glyphImage', 'iconImageUrl'].includes(key) && !isPointStyleField(key);
}

export function availableFields(points: ArchivePoint[], lines: FeatureCollection) {
  const extra = new Set<string>();
  const group = new Set<string>();
  const scan = (row?: Record<string, unknown>, fields?: ArchivePoint['fields']) => {
    if (!row) return;
    for (const key of Object.keys(row)) {
      if (!scalar(row[key]) || !eligible(key)) continue;
      if (fields) group.add(key);
      if (!fields || !(key in fields)) extra.add(key);
    }
  };

  for (const point of points) {
    scan(point.fields, point.fields);
    scan(archiveRows.get(point), point.fields);
  }
  for (const feature of lines.features) {
    scan(feature.properties ?? undefined);
    scan(archiveRows.get(feature));
  }
  return { extra: [...extra].sort(), group: [...group].sort() };
}

function additional(row: object, keys: Set<string>) {
  const values = archiveRows.get(row);
  const fields: ArchivePoint['fields'] = {};

  if (values) for (const key of keys) {
    const value = values[key];

    if (eligible(key) && scalar(value)) fields[key] = value;
  }
  return fields;
}

export function prepareArchiveFields(points: ArchivePoint[], lines: FeatureCollection, selected: Set<string>, group: string) {
  if (!selected.size && !group) return { points, lines };
  const keys = new Set(selected);
  if (group) keys.add(group);
  const markers = points.map(point => {
    const fields = { ...additional(point, keys), ...point.fields };
    const layer = group ? String(fields[group] ?? '').trim() || 'places' : undefined;
    const output = { ...point, fields, layer };
    const picture = picturePlaces.get(point);

    if (picture) picturePlaces.set(output, picture);
    return output;
  });
  const features = lines.features.map((feature): Feature => {
    const fields = additional(feature, selected);
    for (const key of selected) {
      const value: unknown = feature.properties?.[key];

      if (eligible(key) && scalar(value)) fields[key] = value;
    }
    return { ...feature, properties: { ...feature.properties, ...fields } };
  });

  return { points: markers, lines: { ...lines, features } };
}
