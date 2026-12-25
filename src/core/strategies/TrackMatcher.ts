import { Coordinate, PlacesBoundingBox, DistanceCalculator } from "places-shared/worker-safe";
import { Kilometers, Meters, degrees, km } from "places-shared/worker-safe";
import { getFileNameWithoutExtension } from "places-shared/worker-safe";
import * as TrackComparisonUtilities from './TrackComparisonUtilities';
import { measuredDistance } from './TrackComparisonUtilities';
import { DEFAULT_FRECHET_TOLERANCE, DEFAULT_OVERLAP_TOLERANCE_METERS, DEFAULT_MIN_SIMILARITY } from './trackMatchingDefaults';

const BOUNDING_BOX_PADDING = degrees(0.01);

export const MIN_COMPARABLE_TRACK_POINTS = 2;

const MIN_POINT_COUNT_RATIO = 0.1;

const MIN_DISTANCE_RATIO = 0.2;

export interface TrackSimilarity {
  filePath: string;
  fileName: string;
  similarity: number;  
  overlapPercent: number;  
  lengthMatchPercentage: number;  
  distance: Kilometers;
  metadata?: {
    forwardSimilarity: number;
    reverseSimilarity: number;
    forwardOverlap: number;
    reverseOverlap: number;
    pointsCompared: number;
    processingTimeMs: number;
  };
}

export interface TrackMatcherOptions {
  minSimilarity?: number;
  minOverlap?: number;
  tolerance?: number;
  overlapToleranceMeters?: Meters;
}

function calculateRatio(a: number, b: number): number {
  if (a === 0 && b === 0) return 1;

  return Math.min(a, b) / Math.max(a, b);
}

export interface MatchingTrack {
  coordinates: Coordinate[];
  segments?: Coordinate[][];
  distance?: Kilometers;
}

type MatchInput = Coordinate[] | MatchingTrack;

function coordinatesOf(input: MatchInput): Coordinate[] {
  return Array.isArray(input) ? input : input.coordinates;
}

function trackLength(track: Coordinate[]): Kilometers {
  const end = track[track.length - 1];
  const distance = end && measuredDistance(end);

  return distance === undefined ? DistanceCalculator.calculatePolylineDistanceKm(track) : km(distance);
}

const derivedByTrack = new WeakMap<MatchInput, {
  bounds: PlacesBoundingBox;
  distance: Kilometers;
  simplified: Coordinate[];
}>();

function getDerived(input: MatchInput): { bounds: PlacesBoundingBox; distance: Kilometers; simplified: Coordinate[] } {
  let derived = derivedByTrack.get(input);

  if (!derived) {
    const track = coordinatesOf(input);
    const segments = Array.isArray(input) ? undefined : input.segments;
    const distance = Array.isArray(input) ? undefined : input.distance;
    const simplified = segments?.length
      ? segments.flatMap(segment => TrackComparisonUtilities.simplifyForComparison(segment, 0.0001, Math.max(2, Math.floor(500 * segment.length / track.length))))
      : TrackComparisonUtilities.simplifyForComparison(track);

    derived = {
      bounds: PlacesBoundingBox.fromCoordinates(track, BOUNDING_BOX_PADDING),
      distance: distance ?? trackLength(track),
      simplified,
    };
    derivedByTrack.set(input, derived);
  }

  return derived;
}

export function findSimilarTracks(target: MatchInput, candidateTracks: ReadonlyMap<string, MatchInput>, options: TrackMatcherOptions = {}): TrackSimilarity[] {
  const {
    minSimilarity,
    minOverlap,
    tolerance = DEFAULT_FRECHET_TOLERANCE,
    overlapToleranceMeters = DEFAULT_OVERLAP_TOLERANCE_METERS
  } = options;

  const targetTrack = coordinatesOf(target);

  if (targetTrack.length < MIN_COMPARABLE_TRACK_POINTS) return [];

  const effectiveMinSimilarity = (minSimilarity === undefined && minOverlap === undefined)
    ? DEFAULT_MIN_SIMILARITY
    : minSimilarity;

  const { distance: targetDistance, bounds: targetBounds, simplified: targetSimplified } = getDerived(target);
  const results: TrackSimilarity[] = [];

  for (const [filePath, candidate] of candidateTracks) {
    const trackStartTime = performance.now();
    const candidateTrack = coordinatesOf(candidate);
    const candidateDerived = getDerived(candidate);
    const filterResult = applyEarlyFilters(
      targetTrack,
      candidateTrack,
      targetBounds,
      targetDistance,
      candidateDerived,
    );

    if (!filterResult.passed) continue;

    const metrics = TrackComparisonUtilities.calculateFullMetrics(
      targetSimplified,
      candidateDerived.simplified,
      tolerance,
      overlapToleranceMeters,
      true,
      true,
    );

    const passesSimilarity = effectiveMinSimilarity === undefined ||
      metrics.similarity >= effectiveMinSimilarity;
    const passesOverlap = minOverlap === undefined ||
      metrics.overlapPercent >= minOverlap * 100;

    if (passesSimilarity && passesOverlap) {
      const processingTime = performance.now() - trackStartTime;

      results.push({
        filePath,
        fileName: getFileNameWithoutExtension(filePath, 'Unknown', /\.md$/i),
        similarity: metrics.similarity,
        overlapPercent: metrics.overlapPercent,
        lengthMatchPercentage: (filterResult.distanceRatio ?? 0) * 100,
        distance: filterResult.candidateDistance ?? km(0),
        metadata: {
          forwardSimilarity: metrics.forward.similarity,
          reverseSimilarity: metrics.reverse.similarity,
          forwardOverlap: metrics.forward.overlapPercent,
          reverseOverlap: metrics.reverse.overlapPercent,
          pointsCompared: metrics.pointsCompared,
          processingTimeMs: processingTime
        }
      });
    }
  }

  if (effectiveMinSimilarity !== undefined) {
    return results.sort((a, b) => b.similarity - a.similarity);
  } else {
    return results.sort((a, b) => b.overlapPercent - a.overlapPercent);
  }
}

function applyEarlyFilters(targetTrack: Coordinate[], candidateTrack: Coordinate[], targetBounds: PlacesBoundingBox, targetDistance: Kilometers, candidateDerived: { bounds: PlacesBoundingBox; distance: Kilometers }): {
  passed: boolean;
  candidateDistance?: Kilometers;
  distanceRatio?: number;
} {
  if (candidateTrack.length < MIN_COMPARABLE_TRACK_POINTS) {
    return { passed: false };
  }

  const pointCountRatio = calculateRatio(targetTrack.length, candidateTrack.length);

  if (pointCountRatio < MIN_POINT_COUNT_RATIO) {
    return { passed: false };
  }

  if (!PlacesBoundingBox.overlaps(targetBounds, candidateDerived.bounds)) {
    return { passed: false };
  }

  const candidateDistance = candidateDerived.distance;
  const distanceRatio = calculateRatio(targetDistance, candidateDistance);

  if (distanceRatio < MIN_DISTANCE_RATIO) {
    return { passed: false };
  }

  return {
    passed: true,
    candidateDistance,
    distanceRatio
  };
}
