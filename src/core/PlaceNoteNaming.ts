import { PlaceholderResolver, SimpleContextProvider, dateShorthands } from 'placeholder-resolver/core';
import { placeNoteName } from "./map/PlaceNoteContent";
import { type GeocodedPlaceNoteRequest, type LocationPlaceNoteRequest, type PoiPlaceNoteRequest } from "places-shared/map";
import { Utilities } from 'places-shared/utils';

export function resolveNoteName(format: string, values: Record<string, unknown>): string {
  const resolver = new PlaceholderResolver(new SimpleContextProvider(values), { escapeValue: value => Utilities.sanitizeFilename(value) });
  const resolved = resolver.resolveSyncWithDetails(format);
  let name = resolved.result;

  for (const diagnostic of resolved.diagnostics) name = name.split(diagnostic.placeholder).join('');

  return Utilities.sanitizeFilename(tidyNoteName(name));
}

function tidyNoteName(name: string): string {
  return name
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/(^|\s)([-–—_/|,])(?:\s*\2)+(\s|$)/g, '$1$2$3')
    .replace(/^[\s\-–—_/|,]+/, '')
    .replace(/[\s\-–—_/|,]+$/, '')
    .trim();
}

export function formatPlaceNoteName(name: string, values: Record<string, unknown>, format?: string): string {
  const fallback = Utilities.sanitizeFilename(name) || 'New Place';

  if (!format) return fallback;

  return resolveNoteName(format, { ...dateShorthands(new Date()), placeLabel: name, originalName: name, ...values }) || fallback;
}

export function formatPlaceNoteRequestName(request: PoiPlaceNoteRequest | LocationPlaceNoteRequest | GeocodedPlaceNoteRequest, format?: string): string {
  const coordinate = request.kind === 'location' ? request.coordinate : { latitude: request.lat, longitude: request.lng };
  const name = placeNoteName(request);

  return formatPlaceNoteName(name, { ...request, ...coordinate, name }, format);
}
