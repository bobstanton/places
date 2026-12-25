import { scalarToString } from 'places-shared/utils';
import type { IPlaceExtensionSettings } from 'places-shared/settings';

export function normalizeExtensionSettingValue(key: string, value: unknown): unknown {
  if (key === 'apiKey' || key === 'accessToken' || key === 'baseUrl' || key === 'language') return scalarToString(value).trim();
  if (key === 'country') return scalarToString(value).split(',').map(code => code.trim().toLowerCase()).join(',');

  return value;
}

export function normalizeExtensionSettings(settings: IPlaceExtensionSettings): void {
  for (const key of ['apiKey', 'accessToken', 'baseUrl', 'language', 'country']) {
    if (settings[key] !== undefined) settings[key] = scalarToString(normalizeExtensionSettingValue(key, settings[key]));
  }
}
