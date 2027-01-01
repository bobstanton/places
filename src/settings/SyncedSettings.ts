import { DEFAULT_SETTINGS, type IPlacesPluginSettings } from 'places-shared/settings';
import type { IPlacePluginExtension } from 'places-shared/obsidian/services';
import { isRecord, normalizeStableValue } from 'places-shared/utils';
import { isSettingKey } from './SettingKeys';

export function settingsJson(value: unknown): string {
  return JSON.stringify(normalizeStableValue(value));
}

type Extensions = ReadonlyMap<string, IPlacePluginExtension>;

export function applyExtensionDefaults(settings: IPlacesPluginSettings, pluginId: string, extension: IPlacePluginExtension): void {
  const name = pluginId.slice('places-'.length);
  const values = settings.extensionSettings[name] ??= {};

  for (const [key, value] of Object.entries(extension.settingsDefaults ?? {})) values[key] ??= value;
}

export function loadSettings(stored: Record<string, unknown>, extensions: Extensions): IPlacesPluginSettings {
  const overrides = Object.fromEntries(Object.entries(stored).filter(([key]) => isSettingKey(key)));
  if (overrides.noteNameFormat === '${name} (${city})') delete overrides.noteNameFormat;
  if (overrides.gpxNoteNameFormat === '{yyyymmdd} - {TrackName}') delete overrides.gpxNoteNameFormat;
  const settings = { ...structuredClone(DEFAULT_SETTINGS), ...overrides };

  for (const [id, extension] of extensions) applyExtensionDefaults(settings, id, extension);

  return settings;
}

export function settingsOverrides(settings: IPlacesPluginSettings, extensions: Extensions): Partial<IPlacesPluginSettings> {
  const { extensionSettings, tileCacheEnabledProviders, ...values } = settings;
  const overrides: Partial<IPlacesPluginSettings> = Object.fromEntries(Object.entries(values)
    .filter(([key, value]) => isSettingKey(key) && settingsJson(value) !== settingsJson(DEFAULT_SETTINGS[key])));
  const disabled = Object.entries(tileCacheEnabledProviders).filter(([, enabled]) => !enabled);

  if (disabled.length) overrides.tileCacheEnabledProviders = Object.fromEntries(disabled);
  const providers = extensionOverrides(extensionSettings, extensions);

  if (Object.keys(providers).length) overrides.extensionSettings = providers;

  return overrides;
}

export function extensionOverrides(extensionSettings: IPlacesPluginSettings['extensionSettings'], extensions: Extensions): IPlacesPluginSettings['extensionSettings'] {
  const overrides: IPlacesPluginSettings['extensionSettings'] = {};

  for (const [name, provider] of Object.entries(extensionSettings)) {
    const extension = extensions.get(`places-${name}`);
    const changed = Object.entries(provider).filter(([key, value]) =>
      !extension || value !== (extension.settingsDefaults?.[key] ?? ''));

    if (changed.length) overrides[name] = Object.fromEntries(changed);
  }

  return overrides;
}

export function mergePendingSettingsChanges(before: Record<string, unknown>, local: Record<string, unknown>, incoming: Record<string, unknown>): void {
  mergeRecords(before, local, incoming, 'settings');
}

const usageCounters = new Set(['calls', 'totalCalls', 'successfulCalls', 'failedCalls', 'cacheHits', 'totalTime']);

function mergeRecords(before: Record<string, unknown>, local: Record<string, unknown>, incoming: Record<string, unknown>, kind: 'settings' | 'usage' | 'values'): void {
  for (const key of new Set([...Object.keys(before), ...Object.keys(local)])) {
    if (settingsJson({ value: before[key] }) === settingsJson({ value: local[key] })) continue;

    const child = kind === 'settings' ? (key === 'apiStats' || key === 'apiOrigins' ? 'usage' : 'values') : kind;

    if (kind === 'usage' && typeof local[key] === 'number' && typeof incoming[key] === 'number') {
      const prior = typeof before[key] === 'number' ? before[key] : 0;

      if (usageCounters.has(key) && local[key] >= prior) {
        incoming[key] += local[key] - prior;
        continue;
      }
      if (key === 'firstCall' || key === 'lastCall') {
        incoming[key] = key === 'firstCall' ? Math.min(local[key], incoming[key]) : Math.max(local[key], incoming[key]);
        continue;
      }
    }

    if ((before[key] === undefined || isRecord(before[key])) && isRecord(local[key]) && isRecord(incoming[key])) {
      mergeRecords(isRecord(before[key]) ? before[key] : {}, local[key], incoming[key], child);
    } else if (incoming[key] === undefined && isRecord(before[key]) && isRecord(local[key])) {
      const edits = {};

      mergeRecords(before[key], local[key], edits, child);
      if (Object.keys(edits).length) incoming[key] = edits;
    } else if (Object.prototype.hasOwnProperty.call(local, key)) {
      incoming[key] = local[key];
    } else {
      delete incoming[key];
    }
  }
}
