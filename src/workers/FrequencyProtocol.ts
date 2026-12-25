import { LoopYieldController, type FrequencyAnalysisResult, type FrequencySegment, type FrequencyStrategyName, type FrequencyTrackData, type StrategyOptions } from 'places/core/strategies';
import type { Coordinate } from 'places-shared/worker-safe';

interface PackedTracks {
  headers: { sourceFile: string; count: number }[];
  values: Float64Array<ArrayBuffer>;
}

export interface FrequencyRequest {
  id: string;
  strategy: FrequencyStrategyName;
  tracks: PackedTracks;
  options: Omit<StrategyOptions, 'onProgress'>;
}

interface IndexedPoint extends Coordinate {
  trackIndex: number;
  pointIndex: number;
}

type IndexedSegment = Omit<FrequencySegment, 'coordinates'> & { indices: [number, number][] };
export type FrequencyResult = FrequencyAnalysisResult | { bounds: FrequencyAnalysisResult['bounds']; indexedSegments: IndexedSegment[] };

export type FrequencyResponse =
  | { type: 'progress'; id: string; message: string }
  | { type: 'error'; id: string; error: string }
  | { type: 'result'; id: string; result: FrequencyResult };

export async function packFrequencyTracks(tracks: FrequencyTrackData[]): Promise<PackedTracks> {
  const controller = new LoopYieldController(6);
  const values = new Float64Array(2 * tracks.reduce((sum, track) => sum + track.coordinates.length, 0));
  const headers: PackedTracks['headers'] = [];
  let offset = 0;

  for (const { sourceFile, coordinates } of tracks) {
    headers.push({ sourceFile, count: coordinates.length });
    for (const point of coordinates) {
      values[offset++] = point.latitude;
      values[offset++] = point.longitude;
      if (offset % 2048 === 0) await controller.yieldIfNeeded();
    }
  }

  return { headers, values };
}

export function unpackFrequencyTracks({ headers, values }: PackedTracks): FrequencyTrackData[] {
  let offset = 0;

  return headers.map(({ sourceFile, count }, trackIndex) => {
    const coordinates = new Array<IndexedPoint>(count);

    for (let pointIndex = 0; pointIndex < count; pointIndex++) {
      coordinates[pointIndex] = { latitude: values[offset++], longitude: values[offset++], trackIndex, pointIndex };
    }

    return { sourceFile, coordinates };
  });
}

export function indexFrequencyLines(result: FrequencyAnalysisResult): FrequencyResult {
  return {
    bounds: result.bounds,
    indexedSegments: result.segments.map(({ coordinates, ...segment }) => ({
      ...segment,
      indices: coordinates.map((point): [number, number] => {
        if (!('trackIndex' in point) || typeof point.trackIndex !== 'number' || !Number.isSafeInteger(point.trackIndex) || point.trackIndex < 0
          || !('pointIndex' in point) || typeof point.pointIndex !== 'number' || !Number.isSafeInteger(point.pointIndex) || point.pointIndex < 0) {
          throw new Error('Heatmap line contains a non-source point');
        }

        return [point.trackIndex, point.pointIndex];
      })
    }))
  };
}

export function restoreFrequencyResult(result: FrequencyResult, tracks: FrequencyTrackData[]): FrequencyAnalysisResult {
  if (!('indexedSegments' in result)) return result;

  return {
    bounds: result.bounds,
    segments: result.indexedSegments.map(({ indices, ...segment }) => ({
      ...segment,
      coordinates: indices.map(([track, point]) => tracks[track].coordinates[point])
    }))
  };
}
