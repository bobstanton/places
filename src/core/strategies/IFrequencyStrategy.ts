import { type GeoBounds, Coordinate, Meters, MapPlace } from "places-shared/worker-safe";

export interface FrequencySegment {
  coordinates: Coordinate[];
  frequency: number;
  normalizedScore: number;
  contributingFiles?: string[];
}

export interface FrequencyAnalysisResult {
  segments: FrequencySegment[];
  bounds: GeoBounds;
}

export type FrequencyStrategyName = 'density-cloud' | 'track-corridor' | 'opacity-stacking';

export interface StrategyOptions {
  gridSize: Meters;
  minFrequency: number;
  maxSegments: number;
  onProgress?: (message: string) => void;
  minOpacity: number;
  maxOpacity: number;
  isMobile: boolean;
}

export interface FrequencyTrackData {
  coordinates: Coordinate[];
  sourceFile: string;
}

export interface IFrequencyStrategy {
  analyze(tracks: FrequencyTrackData[], options: StrategyOptions): Promise<FrequencyAnalysisResult>;

  convertToMapPlaces(result: FrequencyAnalysisResult, colorScheme: string, lineWidth?: number, lineStyle?: string, fixedOpacity?: number): MapPlace[];

  readonly name: string;

  readonly outputType: 'points' | 'segments';
}
