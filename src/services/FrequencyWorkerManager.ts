import { isWorkerConstructor } from "places/core";
import { logger as rootLogger } from "places-shared/utils";

import { Platform } from "obsidian";

// @ts-expect-error esbuild-plugin-inline-worker transforms this import into a Worker constructor.
import FrequencyWorker from "../workers/frequency-analysis.worker";

import { FrequencyTrackData, FrequencyAnalysisResult, StrategyOptions, type FrequencyStrategyName } from 'places/core/strategies';

import { packFrequencyTracks, restoreFrequencyResult, type FrequencyRequest, type FrequencyResult, type FrequencyResponse } from '../workers/FrequencyProtocol';

const logger = rootLogger.scope('FrequencyWorkerManager');
const FrequencyWorkerConstructor: unknown = FrequencyWorker;

interface PendingRequest {
  resolve: (result: FrequencyResult) => void;
  reject: (error: Error) => void;
  onProgress?: (message: string) => void;
}

class FrequencyWorkerManager {
  private worker: Worker | null = null;
  private pendingRequests: Map<string, PendingRequest> = new Map();
  private requestCounter = 0;
  private isSupported: boolean;

  constructor() {
    this.isSupported = typeof Worker !== 'undefined';
  }

  private ensureWorker(): Worker {
    if (!this.isSupported || !isWorkerConstructor(FrequencyWorkerConstructor)) {
      throw new Error('Web Workers are not supported in this environment');
    }

    if (!this.worker) {
      const worker = new FrequencyWorkerConstructor();

      this.worker = worker;

      worker.onmessage = (event: MessageEvent<FrequencyResponse>) => {
        this.handleWorkerMessage(event.data);
      };

      worker.onerror = (error) => {
        logger.error('Worker error', error);

        for (const [id, pending] of this.pendingRequests) {
          pending.reject(new Error(`Worker error: ${error.message}`));
          this.pendingRequests.delete(id);
        }
      };
    }

    return this.worker;
  }

  private handleWorkerMessage(response: FrequencyResponse): void {
    const pending = this.pendingRequests.get(response.id);

    if (!pending) {
      logger.warn('Received response for unknown request', response.id);

      return;
    }

    switch (response.type) {
      case 'result':
        pending.resolve(response.result);
        this.pendingRequests.delete(response.id);
        break;

      case 'progress':
        if (pending.onProgress && response.message) {
          pending.onProgress(response.message);
        }

        break;

      case 'error':
        pending.reject(new Error(response.error || 'Unknown worker error'));
        this.pendingRequests.delete(response.id);
        break;
    }
  }

  async analyze(strategy: FrequencyStrategyName, tracks: FrequencyTrackData[], options: Omit<StrategyOptions, 'isMobile'>): Promise<FrequencyAnalysisResult> {
    const worker = this.ensureWorker();
    const id = `request-${++this.requestCounter}`;

    const packed = await packFrequencyTracks(tracks);

    if (worker !== this.worker) throw new Error('Worker terminated');

    const result = await new Promise<FrequencyResult>((resolve, reject) => {
      this.pendingRequests.set(id, {
        resolve,
        reject,
        onProgress: options.onProgress
      });

      const request: FrequencyRequest = {
        id,
        strategy,
        tracks: packed,
        options: {
          gridSize: options.gridSize,
          minFrequency: options.minFrequency,
          maxSegments: options.maxSegments,
          minOpacity: options.minOpacity,
          maxOpacity: options.maxOpacity,
          isMobile: Platform.isMobile
        }
      };

      try {
        worker.postMessage(request, [packed.values.buffer]);
      } catch (error) {
        this.pendingRequests.delete(id);
        throw error;
      }
    });

    return restoreFrequencyResult(result, tracks);
  }

  terminate(): void {
    if (this.worker) {
      for (const [id, pending] of this.pendingRequests) {
        pending.reject(new Error('Worker terminated'));
        this.pendingRequests.delete(id);
      }

      this.worker.terminate();
      this.worker = null;
    }
  }
}

let workerManagerInstance: FrequencyWorkerManager | null = null;

export function getFrequencyWorkerManager(): FrequencyWorkerManager {
  if (!workerManagerInstance) {
    workerManagerInstance = new FrequencyWorkerManager();
  }

  return workerManagerInstance;
}

export function terminateFrequencyWorker(): void {
  if (workerManagerInstance) {
    workerManagerInstance.terminate();
    workerManagerInstance = null;
  }
}
