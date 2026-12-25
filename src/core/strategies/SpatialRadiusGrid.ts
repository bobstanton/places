import { DistanceCalculator } from "places-shared/worker-safe";
import { METERS_PER_DEGREE_LAT } from "./spatial";
import { SpatialBuckets } from "./SpatialBuckets";
import * as SpatialUtils from "./SpatialUtils";

export interface SpatialRadiusGridResult<T> {
  data: T;
  distance: number;
}

export class SpatialRadiusGrid<T> {
  private readonly grid = new SpatialBuckets<{ lat: number; lon: number; data: T }>();

  constructor(private cellSizeDegrees: number) {}

  static fromCellSizeMeters<T>(cellSizeMeters: number): SpatialRadiusGrid<T> {
    return new SpatialRadiusGrid<T>(Math.max(0.0001, cellSizeMeters / METERS_PER_DEGREE_LAT));
  }

  add(lat: number, lon: number, data: T): void {
    this.grid.add(Math.floor(lat / this.cellSizeDegrees), Math.floor(lon / this.cellSizeDegrees), { lat, lon, data });
  }

  visitNearby(lat: number, lon: number, maxDistanceM: number, visit: (data: T, distance: number) => boolean | void): boolean {
    const row = Math.floor(lat / this.cellSizeDegrees);
    const column = Math.floor(lon / this.cellSizeDegrees);
    const { latSpan, lonSpan } = SpatialUtils.neighborCellSpan(lat, maxDistanceM, this.cellSizeDegrees);

    return this.grid.visit(row, column, latSpan, lonSpan, item => {
      const distance = DistanceCalculator.haversineDistanceMeters(lat, lon, item.lat, item.lon);

      if (distance <= maxDistanceM) return visit(item.data, distance);
    });
  }

  findNearest(lat: number, lon: number, maxDistanceM: number): SpatialRadiusGridResult<T> | null {
    let nearest: SpatialRadiusGridResult<T> | null = null;

    this.visitNearby(lat, lon, maxDistanceM, (data, distance) => {
      if (!nearest || distance < nearest.distance) nearest = { data, distance };

      return distance === 0;
    });

    return nearest;
  }

  clear(): void {
    this.grid.clear();
  }
}
