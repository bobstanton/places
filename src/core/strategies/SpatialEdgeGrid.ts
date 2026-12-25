import { Coordinate, DistanceCalculator } from "places-shared/worker-safe";
import { SpatialBuckets } from "./SpatialBuckets";
import * as SpatialUtils from "./SpatialUtils";

interface IndexedEdge {
  start: Coordinate;
  end: Coordinate;
  trackIndex: number;
}

export class SpatialEdgeGrid {
  private readonly grid = new SpatialBuckets<IndexedEdge>();

  constructor(private readonly cellSizeDegrees: number) {}

  addPolyline(coordinates: Coordinate[], trackIndex: number): void {
    for (let i = 0; i < coordinates.length - 1; i++) {
      const edge: IndexedEdge = { start: coordinates[i], end: coordinates[i + 1], trackIndex };
      const x = edge.start.longitude / this.cellSizeDegrees;
      const y = edge.start.latitude / this.cellSizeDegrees;
      const endX = edge.end.longitude / this.cellSizeDegrees;
      const endY = edge.end.latitude / this.cellSizeDegrees;

      if (![x, y, endX, endY].every(Number.isFinite)) continue;

      let col = Math.floor(x);
      let row = Math.floor(y);
      const lastCol = Math.floor(endX);
      const lastRow = Math.floor(endY);
      const dx = endX - x;
      const dy = endY - y;
      const stepX = Math.sign(dx);
      const stepY = Math.sign(dy);
      let nextX = dx ? (col + (dx > 0 ? 1 : 0) - x) / dx : Infinity;
      let nextY = dy ? (row + (dy > 0 ? 1 : 0) - y) / dy : Infinity;

      while (true) {
        this.grid.add(row, col, edge);

        if (col === lastCol && row === lastRow) break;
        if (row === lastRow || (col !== lastCol && nextX < nextY)) {
          col += stepX;
          nextX += 1 / Math.abs(dx);
        } else {
          row += stepY;
          nextY += 1 / Math.abs(dy);
        }
      }
    }
  }

  findTracksNear(point: Coordinate, maxDistanceM: number, found = new Set<number>(), exclude?: number): Set<number> {
    found.clear();
    const { latSpan, lonSpan } = SpatialUtils.neighborCellSpan(point.latitude, maxDistanceM, this.cellSizeDegrees);
    const row = Math.floor(point.latitude / this.cellSizeDegrees);
    const column = Math.floor(point.longitude / this.cellSizeDegrees);

    this.grid.visit(row, column, latSpan, lonSpan, edge => {
      if (edge.trackIndex === exclude || found.has(edge.trackIndex)) return;

      if (DistanceCalculator.pointToSegmentDistanceMeters(point, edge.start, edge.end) <= maxDistanceM) {
        found.add(edge.trackIndex);
      }
    });

    return found;
  }

  clear(): void {
    this.grid.clear();
  }
}
