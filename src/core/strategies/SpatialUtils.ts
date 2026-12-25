import { type GeoBounds, Coordinate, DEG_TO_RAD } from "places-shared/worker-safe";
import { METERS_PER_DEGREE_LAT, MIN_COS_LATITUDE } from "./spatial";

export function metersPerDegreeLon(lat: number): number {
  return METERS_PER_DEGREE_LAT * Math.max(MIN_COS_LATITUDE, Math.cos(lat * DEG_TO_RAD));
}

export function getGridKey(lat: number, lng: number, cellSizeMeters: number): string {
  const { gridX, gridY } = getGridCoordinates(lat, lng, cellSizeMeters);

  return `${gridX},${gridY}`;
}

export function getGridCoordinates(lat: number, lng: number, cellSizeMeters: number): { gridX: number; gridY: number } {
  return {
    gridX: Math.floor((lng * metersPerDegreeLon(lat)) / cellSizeMeters),
    gridY: Math.floor((lat * METERS_PER_DEGREE_LAT) / cellSizeMeters),
  };
}

export function neighborCellSpan(lat: number, maxDistanceM: number, cellSizeDegrees: number): { latSpan: number; lonSpan: number } {
  const radiusDegLat = maxDistanceM / METERS_PER_DEGREE_LAT;
  const radiusDegLon = maxDistanceM / metersPerDegreeLon(lat);

  return {
    latSpan: Math.max(1, Math.ceil(radiusDegLat / cellSizeDegrees)),
    lonSpan: Math.max(1, Math.ceil(radiusDegLon / cellSizeDegrees)),
  };
}

export function calculateBounds(coordinates: Coordinate[]): GeoBounds {
  if (coordinates.length === 0) {
    return { minLat: 0, maxLat: 0, minLng: 0, maxLng: 0 };
  }

  let minLat = Infinity, maxLat = -Infinity;
  let minLng = Infinity, maxLng = -Infinity;

  for (const coord of coordinates) {
    minLat = Math.min(minLat, coord.latitude);
    maxLat = Math.max(maxLat, coord.latitude);
    minLng = Math.min(minLng, coord.longitude);
    maxLng = Math.max(maxLng, coord.longitude);
  }

  return { minLat, maxLat, minLng, maxLng };
}

export function calculateCentroid(coordinates: Coordinate[]): Coordinate {
  if (coordinates.length === 0) {
    return { latitude: 0, longitude: 0 };
  }

  let sumLat = 0;
  let sumLng = 0;

  for (const coord of coordinates) {
    sumLat += coord.latitude;
    sumLng += coord.longitude;
  }

  return {
    latitude: sumLat / coordinates.length,
    longitude: sumLng / coordinates.length
  };
}
