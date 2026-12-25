import type { QueryResult } from 'vaultquery/api';
import { querySettingColumns } from 'places-shared/settings';
import { getFileNameWithoutExtension, normalizePropertyName, scalarToString } from 'places-shared/utils';
import { normalizeFrontmatterTags } from 'places-shared/map';
import { compileQueryPlacePlan, createMapPlaceFromProperties, type MapPlaceFactoryOptions } from './MapPlaceFactory';

export function fullMarkerColumns(keys: string[]) {
  const settings = querySettingColumns(keys).filter(key => !normalizePropertyName(key).startsWith('popup'));

  for (const key of keys) {
    const name = normalizePropertyName(key);

    if (name === 'overlaysource' || name === 'overlaycache') settings.push(key);
  }
  return settings;
}

export class QueryRowPlan {
  private readonly fullMarkerKeys: string[];
  private readonly names: string[];
  readonly placePlan: ReturnType<typeof compileQueryPlacePlan>;

  constructor(private readonly keys: string[], private readonly numericLocation = false) {
    this.names = keys.map(key => {
      const column = key.replace(/:\d+$/, '');
      const option = column.match(/^(popup\.content(?:\.\d+)?\.options\.)(.+)$/i);

      return option ? option[1].toLowerCase() + option[2] : column.toLowerCase();
    });
    this.fullMarkerKeys = fullMarkerColumns(this.names);
    const columns = new Set(this.names);

    if (numericLocation) columns.add('location');
    this.placePlan = compileQueryPlacePlan([...columns]);
  }

  requiresFullMarker(row: Record<string, unknown>, note?: Record<string, unknown>): boolean {
    return this.fullMarkerKeys.some(key => row[key] != null)
      || !!note && fullMarkerColumns(Object.keys(note)).some(key => note[key] != null);
  }

  matches(keys: string[]): boolean {
    return keys.length === this.keys.length && keys.every((key, index) => key === this.keys[index]);
  }

  normalize(row: QueryResult): Record<string, unknown> {
    const result: Record<string, unknown> = {};

    for (let i = 0; i < this.keys.length; i++) {
      const name = this.names[i];

      if (result[name] == null) result[name] = row[this.keys[i]];
    }

    if (this.numericLocation && typeof result.latitude === 'number' && typeof result.longitude === 'number') {
      result.location = [result.latitude, result.longitude];
    }

    return result;
  }
}

export function queryPlaceId(row: Record<string, unknown>): string | undefined {
  for (const value of [row.id, row.gers_id, row._vq_row_id, row.source_id]) {
    if (typeof value === 'string' && value.trim()) return value;
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }

  return undefined;
}

export function queryName(title: unknown, path?: string): string {
  if (title) {
    return scalarToString(title, 'Unknown');
  }

  if (!path) {
    return 'Unknown';
  }

  return getFileNameWithoutExtension(path, 'Unknown', /\.[^/.]+$/);
}

export function queryTags(row: Record<string, unknown>, note?: Record<string, unknown>) {
  return normalizeFrontmatterTags(row.note_tags ?? row.tags ?? note?.tags);
}

type QueryMarkerOptions = Pick<MapPlaceFactoryOptions, 'queryPlan' | 'metrics' | 'gpxCache' | 'name' | 'filePath' | 'noteProperties'> & {
  id?: string;
  properties?: Record<string, unknown>;
};

export function createQueryMarker(row: Record<string, unknown>, { id, properties = row, ...options }: QueryMarkerOptions) {
  const place = createMapPlaceFromProperties({
    ...options, properties, queryRow: row, tags: queryTags(row, options.noteProperties),
    metadata: options.filePath ? { sourceFile: options.filePath, ...row } : undefined,
  });

  if (place && id !== undefined) place.id = id;
  return place;
}
