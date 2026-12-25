import { logger as rootLogger } from "places-shared/utils";
import { App, TFile } from "obsidian";
import { Meters } from "places-shared/units";
import { TrackDataExtractor } from "./TrackDataExtractor";
import { TrackDataService } from "./TrackDataService";
import { DensityCloudStrategy, OpacityStackingStrategy, TrackCorridorStrategy, type FrequencyAnalysisResult, type FrequencyStrategyName, type FrequencyTrackData, type IFrequencyStrategy } from 'places/core/strategies';
import { getFrequencyWorkerManager, terminateFrequencyWorker } from "./FrequencyWorkerManager";

const logger = rootLogger.scope('Heatmap');

export class FrequencyAnalysisService {
  private trackExtractor: TrackDataExtractor;
  private readonly strategies: Record<FrequencyStrategyName, IFrequencyStrategy> = {
    "density-cloud": new DensityCloudStrategy(),
    "track-corridor": new TrackCorridorStrategy(),
    "opacity-stacking": new OpacityStackingStrategy(),
  };

  constructor(app: App, trackDataService: TrackDataService) {
    this.trackExtractor = new TrackDataExtractor(app, trackDataService);
  }

  cleanup(): void {
    terminateFrequencyWorker();
  }

  getStrategy(strategyName: FrequencyStrategyName): IFrequencyStrategy {
    return this.strategies[strategyName];
  }

  async analyzeVaultFrequency(files: TFile[], gridSize: Meters, minFrequency: number, maxSegments: number, onProgress: (message: string) => void, strategyName: FrequencyStrategyName, minOpacity: number, maxOpacity: number): Promise<FrequencyAnalysisResult> {
    onProgress("Extracting tracks...");
    const tracks: FrequencyTrackData[] = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];

      if (i % 5 === 0 || i === files.length - 1) {
        onProgress(`Extracting tracks... ${i + 1}/${files.length}`);
      }

      const segments = await this.trackExtractor.extractTrackSegmentsFromFile(file);

      for (const coordinates of segments) {
        if (coordinates.length) tracks.push({ coordinates, sourceFile: file.path });
      }
    }

    logger.debug(`Using web worker for ${strategyName} analysis`);
    const workerManager = getFrequencyWorkerManager();

    return workerManager.analyze(strategyName, tracks, {
      gridSize,
      minFrequency,
      maxSegments,
      onProgress,
      minOpacity,
      maxOpacity
    });
  }
}
