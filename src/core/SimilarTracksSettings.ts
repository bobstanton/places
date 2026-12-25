import type { Coordinate } from 'places-shared/geo';
import { parseCoordinate } from 'places-shared/geo';
import { km, type Kilometers, type Meters, type UnitsSystem } from 'places-shared/units';
import { coordinateText, conditionalProps, normalizePercentage, parseBoolean, parseLongDistanceAsKilometers, parsePositiveFloat, parsePositiveInt } from 'places-shared/settings';
import { scalarToString } from 'places-shared/utils';
import { DEFAULT_FRECHET_TOLERANCE, DEFAULT_OVERLAP_TOLERANCE_METERS } from './strategies/trackMatchingDefaults';

export interface SimilarTracksSettings {
  minSimilarity?: number;
  minOverlap?: number;
  radius: Kilometers;
  maxResults: number;
  location?: Coordinate;
  searchType?: 'track' | 'point';
  showPersonalBest: boolean;
  showSpeedTime: boolean;
  tolerance: number;
  overlapTolerance: Meters;
}

export const DEFAULT_SIMILAR_TRACKS_SETTINGS: SimilarTracksSettings = {
  radius: km(1.0),
  maxResults: Number.MAX_SAFE_INTEGER,
  showPersonalBest: false,
  showSpeedTime: false,
  tolerance: DEFAULT_FRECHET_TOLERANCE,
  overlapTolerance: DEFAULT_OVERLAP_TOLERANCE_METERS,
};

export function shouldShowSimilarity(settings: SimilarTracksSettings): boolean {
  return settings.minSimilarity !== undefined || settings.minOverlap === undefined;
}

export function parseSimilarTracksSettings(pairs: Record<string, unknown>, units: UnitsSystem, noteDistanceKm?: Kilometers): SimilarTracksSettings {
  const settings: SimilarTracksSettings = { ...DEFAULT_SIMILAR_TRACKS_SETTINGS };

  if (pairs.radius === undefined && noteDistanceKm !== undefined) settings.radius = noteDistanceKm;
  settings.showPersonalBest = parseBoolean(pairs.showPersonalBest, settings.showPersonalBest);
  settings.showSpeedTime = parseBoolean(pairs.showSpeedTime, settings.showSpeedTime);
  const minSimilarity = parsePositiveFloat(pairs.minSimilarity);
  const minOverlap = parsePositiveFloat(pairs.minOverlap);

  Object.assign(settings, conditionalProps({
    minSimilarity: minSimilarity !== undefined ? normalizePercentage(minSimilarity) : undefined,
    minOverlap: minOverlap !== undefined ? normalizePercentage(minOverlap) : undefined,
    overlapTolerance: parsePositiveFloat(pairs.overlapTolerance),
    tolerance: parsePositiveFloat(pairs.tolerance),
    maxResults: parsePositiveInt(pairs.maxResults),
  }));

  if (pairs.radius !== undefined) {
    const radiusText = scalarToString(pairs.radius);
    const fromIndex = radiusText.toLowerCase().indexOf(' from ');
    const radiusKm = parseLongDistanceAsKilometers(fromIndex === -1 ? radiusText : radiusText.substring(0, fromIndex).trim(), units);

    if (radiusKm !== undefined) settings.radius = radiusKm;
    const center = fromIndex === -1 ? null : parseCoordinate(radiusText.substring(fromIndex + 6).trim());

    if (center) {
      settings.location = center;
      settings.searchType = 'point';
    }
  }

  const location = coordinateText(pairs, 'location');
  const parsed = location && !settings.location ? parseCoordinate(location) : null;

  if (parsed) {
    settings.location = parsed;
    settings.searchType = 'point';
  }

  return settings;
}
