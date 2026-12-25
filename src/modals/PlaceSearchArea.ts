import { Notice } from 'obsidian';
import { isValidCoordinate, PlacesBoundingBox } from 'places-shared/geo';
import type { Place } from 'places-shared/place';
import type { MapCameraIntent } from 'places-shared/render';
import { parseNearQuery } from 'places-shared/services';
import type { PlaceSearchArea } from 'places-shared/settings';

export function searchAreaFromBounds(bounds: PlacesBoundingBox): PlaceSearchArea | null {
  const { minLng, maxLng, minLat, maxLat } = bounds;
  const south = Math.max(-90, minLat), north = Math.min(90, maxLat);

  if (![minLng, maxLng, minLat, maxLat].every(Number.isFinite) || north <= south) return null;
  if (Math.abs(maxLng - minLng) >= 360) return [-180, south, 180, north];
  const width = maxLng >= minLng ? maxLng - minLng : maxLng + 360 - minLng;

  if (width <= 0) return null;
  const west = minLng >= -180 && minLng < 180 ? minLng : ((minLng + 180) % 360 + 360) % 360 - 180;

  return [west, south, west === minLng && maxLng > minLng ? maxLng : west + width, north];
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function readSearchArea(value: unknown): PlaceSearchArea | null {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(isFiniteNumber)) return null;
  const [west, south, east, north] = value;

  return searchAreaFromBounds(new PlacesBoundingBox(south, west, north, east));
}

export function parseSearchAreaText(text: string): PlaceSearchArea | null {
  const parts = text.split(',').map(part => part.trim());

  if (parts.length !== 4 || parts.some(part => !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(part))) return null;
  const [west, south, east, north] = parts.map(Number);

  if (Math.abs(west) > 180 || Math.abs(east) > 180 || south < -90 || north > 90 || east - west === -360) return null;

  return readSearchArea([west, south, east, north]);
}

export function formatSearchAreaText(area: PlaceSearchArea | null): string {
  if (!area) return '';
  const [west, south, east, north] = area;

  return [west, south, east > 180 ? east - 360 : east, north].join(', ');
}

export function hasSearchCoordinates(place: Place): boolean {
  return !place.coordinatesPending && isValidCoordinate(place);
}

const pendingRetrievals = new WeakMap<Place, Promise<Place>>();

export async function resolveSearchResult(place: Place, area: PlaceSearchArea | null): Promise<Place | null> {
  let resolved = place;

  try {
    if (place.resolvePlace) {
      let retrieval = pendingRetrievals.get(place);

      if (!retrieval) {
        retrieval = place.resolvePlace().finally(() => pendingRetrievals.delete(place));
        pendingRetrievals.set(place, retrieval);
      }

      resolved = await retrieval;
    }
  } catch {
    new Notice('Could not retrieve coordinates for this place.');

    return null;
  }

  if (!hasSearchCoordinates(resolved)) {
    new Notice('Could not retrieve coordinates for this place.');

    return null;
  }

  if (area && !searchAreaBoxes(area).some(box => box.containsCoordinate(resolved))) {
    new Notice('This place is outside the search area.');

    return null;
  }

  return resolved;
}

export function resultsExtent(results: Place[]): PlaceSearchArea | null {
  const bounds = PlacesBoundingBox.fromPlaces(results.filter(hasSearchCoordinates));

  if (!bounds.isValid()) return null;
  const [[west, south], [east, north]] = bounds.getLngLatBounds();

  return [west, south, east, north];
}

export function searchAreaCamera(area: PlaceSearchArea, width: number, height: number, worldSize: number, maxZoom: number, padding: number): MapCameraIntent {
  const [west, south, east, north] = area;
  const radians = Math.PI / 180;
  const mercator = (lat: number) => Math.asinh(Math.tan(Math.max(-85.051129, Math.min(85.051129, lat)) * radians));
  const top = mercator(north), bottom = mercator(south);
  const latitude = Math.atan(Math.sinh((top + bottom) / 2)) / radians;
  const longitude = ((west + east) / 2 + 540) % 360 - 180;
  const xSpan = (east - west) / 360, ySpan = (top - bottom) / (2 * Math.PI);
  const scale = Math.min(Math.max(1, width - 2 * padding) / (worldSize * xSpan),
    Math.max(1, height - 2 * padding) / (worldSize * ySpan));
  const zoom = Math.max(0, Math.min(maxZoom, Math.log2(scale)));

  return { kind: 'explicit', center: [longitude, latitude], zoom: worldSize === 256 ? Math.floor(zoom) : zoom };
}

export function searchAreaBoxes([west, south, east, north]: PlaceSearchArea): PlacesBoundingBox[] {
  const boxes: PlacesBoundingBox[] = [];

  for (let start = west; start < east;) {
    const end = Math.min(east, start + 180, start < 180 ? 180 : 540);
    const offset = start >= 180 ? 360 : 0;

    boxes.push(new PlacesBoundingBox(south, start - offset, north, end - offset));
    start = end;
  }

  return boxes;
}

export function nameInSearchArea(query: string): string {
  const text = query.trim();
  const quoted = /^"([^"]+)"(?:\s+(?:near|in)\s+.+|\s*\([^)]+\))?$/i.exec(text);

  return quoted?.[1] ?? parseNearQuery(text)?.poi ?? text;
}
