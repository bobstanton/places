import { DEFAULT_SETTINGS } from 'places-shared/settings';
import type { IPlacesPluginSettings } from 'places-shared/settings';

export type PlacesSettingKey = keyof IPlacesPluginSettings;

export const LINE_LIST_KEYS = ["placeSearchExclusions", "poiFilterPatterns", "vectorLabelRenames", "newPlaceTagFilterPatterns", "markerIconRules", "waypointIconMappings"] as const;

export function isSettingKey(key: string): key is PlacesSettingKey {
  return Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key);
}
