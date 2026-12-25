import { Coordinate, DistanceCalculator, MapPlace, numericRange } from "places-shared/worker-safe";
import { SpatialBuckets } from "./SpatialBuckets";
import { IFrequencyStrategy, FrequencyTrackData, FrequencyAnalysisResult, StrategyOptions, FrequencySegment } from "./IFrequencyStrategy";
import * as SpatialUtils from "./SpatialUtils";
import { ProgressReporter } from "./ProgressReporter";
import { StrategyTimings } from "./StrategyTimings";

const logger = {
  debug: (...args: unknown[]) => {
    console.debug('[DensityCloud]', ...args);
  },
};

interface PointWithMetadata extends Coordinate {
  trackIndex: number;
  pointIndex: number;         
  sourceFile: string;
}

class DensitySpatialIndex {
  private readonly cells = new SpatialBuckets<number>();
  private readonly cellSizeMeters: number;

  constructor(points: Coordinate[], radiusMeters: number) {
    this.cellSizeMeters = radiusMeters * 2;
    for (let i = 0; i < points.length; i++) {
      const { gridX, gridY } = SpatialUtils.getGridCoordinates(points[i].latitude, points[i].longitude, this.cellSizeMeters);

      this.cells.add(gridX, gridY, i);
    }
  }

  visitCandidates(point: Coordinate, visit: (index: number) => void): void {
    const { gridX, gridY } = SpatialUtils.getGridCoordinates(point.latitude, point.longitude, this.cellSizeMeters);

    this.cells.visit(gridX, gridY, 1, 1, visit);
  }
}

export class DensityCloudStrategy implements IFrequencyStrategy {
  readonly name = "density-cloud";
  readonly outputType = "points" as const;

  analyze(tracks: FrequencyTrackData[], options: StrategyOptions): Promise<FrequencyAnalysisResult> {
    return Promise.resolve(this.analyzeSync(tracks, options));
  }

  private analyzeSync(tracks: FrequencyTrackData[], options: StrategyOptions): FrequencyAnalysisResult {
    const { onProgress, gridSize } = options;
    const progress = new ProgressReporter(onProgress);

    const overlapRadiusMeters = gridSize;
    const sampleDistanceMeters = gridSize / 2;

    if (tracks.length === 0) {
      return { segments: [], bounds: { minLat: 0, maxLat: 0, minLng: 0, maxLng: 0 } };
    }

    progress.report(0);
    const sampledPoints: PointWithMetadata[] = [];

    for (let trackIdx = 0; trackIdx < tracks.length; trackIdx++) {
      const track = tracks[trackIdx];

      if (track.coordinates.length === 0) continue;

      const trackSamples = this.sampleTrackPoints(track.coordinates, trackIdx, track.sourceFile, sampleDistanceMeters);

      sampledPoints.push(...trackSamples);

      if (trackIdx % 5 === 0) {
        progress.reportPhase(0, 20, trackIdx / tracks.length);
      }
    }

    progress.report(20);
    const spatialIndex = new DensitySpatialIndex(sampledPoints, overlapRadiusMeters);

    progress.report(25);
    const contributors: string[][] = [];

    const timings = new StrategyTimings();

    for (let i = 0; i < sampledPoints.length; i++) {
      const point = sampledPoints[i];
      const contributingTracks = new Set<string>();

      contributingTracks.add(point.sourceFile);  

      spatialIndex.visitCandidates(point, index => {
        const other = sampledPoints[index];

        if (other.trackIndex === point.trackIndex) return;

        const distMeters = DistanceCalculator.haversineDistanceMeters(
          point.latitude,
          point.longitude,
          other.latitude,
          other.longitude
        );

        if (distMeters <= overlapRadiusMeters) {
          contributingTracks.add(other.sourceFile);
        }
      });

      contributors.push(Array.from(contributingTracks));

      const now = Date.now();

      if (i % 100 === 0 || timings.shouldReportProgress('frequency-calculation', 200, now)) {
        progress.reportPhase(25, 85, i / sampledPoints.length);
      }
    }

    const mergeDistanceMeters = gridSize / 2;

    progress.report(85);

    const mergeIndex = new DensitySpatialIndex(sampledPoints, mergeDistanceMeters);
    const mergedSegments = this.mergeNearbyPointsWithIndex(sampledPoints, contributors, mergeIndex, mergeDistanceMeters);

    progress.report(95);
    const { minFrequency } = options;

    const freqDistribution = new Map<number, number>();

    for (const seg of mergedSegments) {
      freqDistribution.set(seg.frequency, (freqDistribution.get(seg.frequency) || 0) + 1);
    }

    logger.debug('Tracks:', tracks.length);
    logger.debug('Sampled points:', sampledPoints.length);
    logger.debug('Merged segments:', mergedSegments.length);
    logger.debug('Frequency distribution:', Object.fromEntries(freqDistribution));
    logger.debug('Min frequency filter:', minFrequency);

    const filteredSegments = mergedSegments.filter(seg => seg.frequency >= minFrequency);

    logger.debug('After filtering:', filteredSegments.length, 'segments');

    progress.report(98);
    const frequencyRange = numericRange(filteredSegments.map(s => s.frequency));

    if (frequencyRange) {
      const range = frequencyRange.max - frequencyRange.min;

      filteredSegments.forEach(segment => {
        segment.normalizedScore = range > 0 ? (segment.frequency - frequencyRange.min) / range : 1.0;
      });
    }

    const bounds = SpatialUtils.calculateBounds(filteredSegments.map(s => s.coordinates[0]));

    return { segments: filteredSegments, bounds };
  }

  private mergeNearbyPointsWithIndex(
    points: Coordinate[],
    contributors: string[][],
    grid: DensitySpatialIndex,
    mergeDistanceMeters: number
  ): FrequencySegment[] {
    if (points.length === 0) return [];

    const merged: FrequencySegment[] = [];
    const processed = new Uint8Array(points.length);

    for (let i = 0; i < points.length; i++) {
      if (processed[i]) continue;

      const seedPoint = points[i];
      const cluster = [seedPoint];
      const allFiles = new Set(contributors[i]);

      processed[i] = 1;

      grid.visitCandidates(seedPoint, j => {
        if (j <= i || processed[j]) return;

        const distMeters = DistanceCalculator.haversineDistanceMeters(
          seedPoint.latitude,
          seedPoint.longitude,
          points[j].latitude,
          points[j].longitude
        );

        if (distMeters <= mergeDistanceMeters) {
          cluster.push(points[j]);
          for (const file of contributors[j]) allFiles.add(file);
          processed[j] = 1;
        }
      });

      merged.push({
        coordinates: [SpatialUtils.calculateCentroid(cluster)],
        frequency: allFiles.size,
        normalizedScore: 0,
        contributingFiles: Array.from(allFiles)
      });
    }

    return merged;
  }

  private sampleTrackPoints(coordinates: Coordinate[], trackIndex: number, sourceFile: string, sampleDistanceMeters: number): PointWithMetadata[] {
    const samples: PointWithMetadata[] = [];

    if (coordinates.length === 0) return samples;

    samples.push({
      latitude: coordinates[0].latitude,
      longitude: coordinates[0].longitude,
      trackIndex,
      pointIndex: 0,
      sourceFile
    });

    let accumulatedDistance = 0;
    const sampleDistanceKm = sampleDistanceMeters / 1000;

    for (let i = 1; i < coordinates.length; i++) {
      const segmentDistKm = DistanceCalculator.haversineDistance(
        coordinates[i - 1].latitude,
        coordinates[i - 1].longitude,
        coordinates[i].latitude,
        coordinates[i].longitude
      );

      accumulatedDistance += segmentDistKm;

      if (accumulatedDistance >= sampleDistanceKm) {
        samples.push({
          latitude: coordinates[i].latitude,
          longitude: coordinates[i].longitude,
          trackIndex,
          pointIndex: i,
          sourceFile
        });
        accumulatedDistance -= sampleDistanceKm;  
      }
    }

    if (coordinates.length > 1) {
      samples.push({
        latitude: coordinates[coordinates.length - 1].latitude,
        longitude: coordinates[coordinates.length - 1].longitude,
        trackIndex,
        pointIndex: coordinates.length - 1,
        sourceFile
      });
    }

    return samples;
  }

  convertToMapPlaces(result: FrequencyAnalysisResult, colorScheme: string, _lineWidth?: number, _lineStyle?: string, _fixedOpacity?: number): MapPlace[] {
    const places: MapPlace[] = [];

    for (const segment of result.segments) {
      if (segment.coordinates.length === 0) continue;

      const coord = segment.coordinates[0];

      const place: MapPlace = {
        latitude: coord.latitude,
        longitude: coord.longitude,
        name: '',
        icon: '',
        metadata: {
          heatmapWeight: segment.frequency,
          normalizedWeight: segment.normalizedScore,
          colorScheme: colorScheme,
          frequency: segment.frequency,
          contributingFiles: segment.contributingFiles || []
        }
      };

      places.push(place);
    }

    return places;
  }
}
