import { DensityCloudStrategy, OpacityStackingStrategy, TrackCorridorStrategy, type FrequencyStrategyName, type IFrequencyStrategy } from 'places/core/strategies';
import { getErrorMessage } from "places-shared/worker-safe";
import { indexFrequencyLines, unpackFrequencyTracks, type FrequencyRequest, type FrequencyResponse } from './FrequencyProtocol';

function send(response: FrequencyResponse): void {
  self.postMessage(response);
}

const strategies: Record<FrequencyStrategyName, IFrequencyStrategy> = {
  'density-cloud': new DensityCloudStrategy(),
  'opacity-stacking': new OpacityStackingStrategy(),
  'track-corridor': new TrackCorridorStrategy()
};

self.onmessage = async (event: MessageEvent<FrequencyRequest>) => {
  const { id, strategy, tracks, options } = event.data;

  let lastProgress: string | undefined;
  const onProgress = (message: string) => {
    if (message === lastProgress) return;
    lastProgress = message;

    send({
      type: 'progress',
      id,
      message
    });
  };

  try {
    const analyzer = strategies[strategy];
    const result = await analyzer.analyze(unpackFrequencyTracks(tracks), {
      ...options,
      onProgress
    });

    send({
      type: 'result',
      id,
      result: analyzer.outputType === 'segments' ? indexFrequencyLines(result) : result
    });
  } catch (error) {
    send({
      type: 'error',
      id,
      error: getErrorMessage(error)
    });
  }
};
