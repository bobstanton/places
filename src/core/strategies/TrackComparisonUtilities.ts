import { Meters } from "places-shared/worker-safe";
import { Coordinate, DistanceCalculator } from "places-shared/worker-safe";
import * as CoordinateSimplifier from './CoordinateSimplifier';
import { SpatialRadiusGrid } from './SpatialRadiusGrid';

export interface OverlapResult {
  overlapPercent: number;
  overlapFlags: boolean[];
  matchedIndices: (number | null)[];
}

export interface TrackComparisonMetrics {
  similarity: number;
  overlapPercent: number;
  forward: { similarity: number; overlapPercent: number };
  reverse: { similarity: number; overlapPercent: number };
  pointsCompared: number;
}

export function measuredDistance(point: Coordinate): number | undefined {
  return 'distanceKm' in point && typeof point.distanceKm === 'number' ? point.distanceKm : undefined;
}

export function simplifyForComparison(track: Coordinate[], tolerance = 0.0001, maxPoints = 500): Coordinate[] {
  let simplified = CoordinateSimplifier.simplify(track, tolerance);

  if (simplified.length > maxPoints) {
    simplified = CoordinateSimplifier.uniformSubsample(simplified, maxPoints);
  }

  return simplified;
}

export function calculateOverlapWithIndex(track: Coordinate[], otherTrackIndex: SpatialRadiusGrid<number>, toleranceMeters: Meters): OverlapResult {
  const overlapFlags: boolean[] = [];
  const matchedIndices: (number | null)[] = [];

  for (const coord of track) {
    const closest = otherTrackIndex.findNearest(coord.latitude, coord.longitude, toleranceMeters);

    overlapFlags.push(closest !== null);
    matchedIndices.push(closest?.data ?? null);
  }

  let overlappingDistance = 0;
  let totalDistance = 0;

  for (let i = 1; i < track.length; i++) {
    const start = measuredDistance(track[i - 1]);
    const end = measuredDistance(track[i]);
    const segmentDistance = start !== undefined && end !== undefined
      ? Math.abs(end - start) * 1000
      : DistanceCalculator.haversineDistanceMeters(
        track[i - 1].latitude, track[i - 1].longitude,
        track[i].latitude, track[i].longitude
      );

    totalDistance += segmentDistance;

    if (overlapFlags[i - 1] && overlapFlags[i]) {
      overlappingDistance += segmentDistance;
    }
  }

  const overlapPercent = totalDistance > 0 ? (overlappingDistance / totalDistance) * 100 : 0;

  return { overlapPercent, overlapFlags, matchedIndices };
}

export function buildPointIndex(track: Coordinate[], toleranceMeters: Meters): SpatialRadiusGrid<number> {
  const grid = SpatialRadiusGrid.fromCellSizeMeters<number>((toleranceMeters) * 2);

  for (let i = 0; i < track.length; i++) {
    grid.add(track[i].latitude, track[i].longitude, i);
  }

  return grid;
}

export function calculateFullMetrics(track1: Coordinate[], track2: Coordinate[], frechetTolerance: number, overlapToleranceMeters: Meters, track1PreSimplified = false, track2PreSimplified = false): TrackComparisonMetrics {
  const track1Simplified = track1PreSimplified ? track1 : simplifyForComparison(track1);
  const track2Simplified = track2PreSimplified ? track2 : simplifyForComparison(track2);
  const track2Reversed = track2Simplified.slice().reverse();

  const track2Index = buildPointIndex(track2Simplified, overlapToleranceMeters);

  const forwardSimilarity = DistanceCalculator.discreteFrechetSimilarity(track1Simplified, track2Simplified, frechetTolerance);
  const reverseSimilarity = DistanceCalculator.discreteFrechetSimilarity(track1Simplified, track2Reversed, frechetTolerance);

  const overlap = calculateOverlapWithIndex(track1Simplified, track2Index, overlapToleranceMeters);

  return {
    similarity: Math.max(forwardSimilarity, reverseSimilarity),
    overlapPercent: overlap.overlapPercent,
    forward: {
      similarity: forwardSimilarity,
      overlapPercent: overlap.overlapPercent
    },
    reverse: {
      similarity: reverseSimilarity,
      overlapPercent: overlap.overlapPercent
    },
    pointsCompared: Math.max(track1Simplified.length, track2Simplified.length)
  };
}

export function analyzeDirection(track1MatchedIndices: (number | null)[]): 'same' | 'opposite' | 'mixed' {
  let forward = false;
  let backward = false;

  for (let i = 1; i < track1MatchedIndices.length; i++) {
    const prev = track1MatchedIndices[i - 1];
    const next = track1MatchedIndices[i];

    if (prev === null || next === null) continue;
    if (next > prev) forward = true;
    if (next < prev) backward = true;
    if (forward && backward) return 'mixed';
  }

  return backward ? 'opposite' : 'same';
}
